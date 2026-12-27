/**
 * Quran Muaalem beside the lesson, for staff. See docs/muaalem-live.md.
 *
 * Unlike Tilawa it cannot run on a phone, so the take is sent to our own test
 * server while it is being recited. Sound goes as soon as the last answer is
 * back, never two at once: a slow server makes answers late, not the lesson.
 * What is kept is a rule, a word number and times.
 */
import type { Rule, RuleNote } from "./ruleEvidence";
import { createResampler, MODEL_RATE, toBase64, type Resampler } from "./resample";

export type HearInput = { turnId: string; surah: number; ayah: number; fromWord: number; pcm16Base64: string; ended: boolean; dropped?: boolean };
export type HearAnswer = {
  totalWords: number;
  answers: { rule: string; word: number; right: boolean | null }[];
  words: { word: number; startMs: number; endMs: number }[];
  heardMs: number;
  computeMs: number;
};
export type Hear = (input: HearInput) => Promise<HearAnswer>;

export type MuaalemTake = {
  notes: RuleNote[];
  /** The last word it answered for. */
  throughWord: number;
  /** From the end of each word to its answer reaching this page. */
  lateMs: number[];
  /** Sending the sound and getting the answer back, and the server's share of it. */
  roundTripMs: number[];
  computeMs: number[];
};

export type MuaalemListener = {
  start: (turnId: string, at: { surah: number; ayah: number; totalWords: number; fromWord: number }, sampleRate: number) => void;
  audio: (turnId: string, samples: Float32Array) => void;
  /** Null when it could not answer for the whole take. */
  end: (turnId: string) => Promise<MuaalemTake | null>;
  /** Staff withdrew the take. Nothing more of it is sent, and the server is told to forget it unheard. */
  stop: () => void;
};

/** Its names for our rules. A madd some ways of reciting allow short is left out: it is not a mistake. */
const RULE_NAMES: Readonly<Record<string, Rule>> = {
  makhraj: "makhraj",
  vowels: "vowels",
  shaddah: "shaddah",
  ghunnah: "ghunnah",
  ikhfa: "ghunnah",
  "ikhfa, held but clear": "ghunnah",
  "ikhfa of meem": "ghunnah",
  "ikhfa of meem, held but clear": "ghunnah",
  qalqalah: "qalqalah",
  madd: "madd",
};

/** What it is asked about here. It hears heavy and light, but that is not wired up or measured. */
export const MUAALEM_RULES: readonly Rule[] = ["makhraj", "vowels", "shaddah", "madd", "ghunnah", "qalqalah"];

const SEND_EVERY_SAMPLES = MODEL_RATE / 2;
/** Most that goes at once: the server takes ten seconds. */
const SEND_AT_MOST_SAMPLES = MODEL_RATE * 9;

type Turn = {
  surah: number; ayah: number; totalWords: number; fromWord: number;
  resampler: Resampler;
  waiting: Int16Array[];
  sentMs: number;
  /** The page's clock when the take's first sample was recited. */
  beganAt: number;
  busy: Promise<void> | null;
  failed: boolean;
  stopped: boolean;
  /** Something of it has gone to the server. */
  asked: boolean;
  /** The server has been told the take is over. */
  ended: boolean;
  take: MuaalemTake;
};

export function createMuaalemListener(hear: Hear, now: () => number = () => performance.now()): MuaalemListener {
  const turns = new Map<string, Turn>();
  /** Still known after it ends, while the last of it is being sent. */
  let latest: { turnId: string; turn: Turn } | null = null;

  const waitingSamples = (turn: Turn) => turn.waiting.reduce((sum, block) => sum + block.length, 0);

  function takeWaiting(turn: Turn): Int16Array[] {
    const blocks: Int16Array[] = [];
    let total = 0;
    while (turn.waiting.length && total + turn.waiting[0].length <= SEND_AT_MOST_SAMPLES) {
      const block = turn.waiting.shift()!;
      blocks.push(block);
      total += block.length;
    }
    return blocks;
  }

  async function send(turnId: string, turn: Turn, ending: boolean): Promise<void> {
    const blocks = takeWaiting(turn);
    const askedAt = now();
    turn.asked = true;
    turn.ended = ending && !turn.waiting.length;
    try {
      const answer = await hear({
        turnId, surah: turn.surah, ayah: turn.ayah, fromWord: turn.fromWord,
        pcm16Base64: toBase64(blocks), ended: turn.ended,
      });
      const at = now();
      // It numbers this ayah's words differently, so its answers would be about other words.
      if (answer.totalWords !== turn.totalWords) { turn.failed = true; return; }
      turn.take.roundTripMs.push(at - askedAt);
      turn.take.computeMs.push(answer.computeMs);
      record(turn, answer, at);
    } catch {
      // The server has lost its place by now, and half a take would look like a whole one.
      turn.failed = true;
    }
  }

  function record(turn: Turn, answer: HearAnswer, at: number) {
    const times = new Map(answer.words.map((word) => [word.word, word]));
    const recitedMs = at - turn.beganAt;
    const timed = new Set<number>();
    for (const { rule: name, word, right } of answer.answers) {
      if (word < turn.fromWord) continue;
      turn.take.throughWord = Math.max(turn.take.throughWord, word);
      const time = times.get(word);
      if (time && !timed.has(word)) {
        timed.add(word);
        turn.take.lateMs.push(Math.max(0, recitedMs - time.endMs));
      }
      const rule = Object.hasOwn(RULE_NAMES, name) ? RULE_NAMES[name] : null;
      if (!rule || right !== false) continue;
      turn.take.notes.push({
        id: `${name}:${word}`, rule, detail: name === rule ? null : name, wordIndex: word, state: "confirmed", atMs: recitedMs,
        wordsLater: answer.words.filter((other) => other.word > word).length,
      });
    }
  }

  function pump(turnId: string, turn: Turn) {
    if (turn.busy || turn.failed || waitingSamples(turn) < SEND_EVERY_SAMPLES) return;
    turn.busy = send(turnId, turn, false).then(() => {
      turn.busy = null;
      pump(turnId, turn);
    });
  }

  /** Unlike an ending, the server does not listen to what it has once more. */
  async function drop(turnId: string, { surah, ayah, fromWord }: Turn) {
    try {
      await hear({ turnId, surah, ayah, fromWord, pcm16Base64: "", ended: false, dropped: true });
    } catch { /* It lets go of a silent take by itself. */ }
  }

  async function finish(turnId: string, turn: Turn) {
    while (turn.busy) await turn.busy;
    if (!turn.stopped) do await send(turnId, turn, true); while (!turn.failed && turn.waiting.length);
    if (turn.stopped && turn.asked && !turn.ended) await drop(turnId, turn);
  }

  return {
    start(turnId, { surah, ayah, totalWords, fromWord }, sampleRate) {
      turns.clear();
      const turn: Turn = {
        surah, ayah, totalWords, fromWord,
        resampler: createResampler(sampleRate), waiting: [], sentMs: 0, beganAt: Infinity, busy: null, failed: false, stopped: false, asked: false, ended: false,
        take: { notes: [], throughWord: 0, lateMs: [], roundTripMs: [], computeMs: [] },
      };
      turns.set(turnId, turn);
      latest = { turnId, turn };
    },
    audio(turnId, samples) {
      const turn = turns.get(turnId);
      if (!turn || turn.failed) return;
      const block = turn.resampler.add(samples);
      turn.sentMs += (block.length / MODEL_RATE) * 1_000;
      // Sound held back is handed over in a rush, so the earliest reckoning is the true one.
      turn.beganAt = Math.min(turn.beganAt, now() - turn.sentMs);
      if (block.length) turn.waiting.push(block);
      pump(turnId, turn);
    },
    async end(turnId) {
      const turn = turns.get(turnId);
      if (!turn) return null;
      turns.delete(turnId);
      await finish(turnId, turn);
      return turn.failed ? null : turn.take;
    },
    stop() {
      if (!latest) return;
      const { turnId, turn } = latest;
      latest = null;
      turn.failed = true;
      turn.stopped = true;
      turn.waiting = [];
      // If it was ending, that is already being finished.
      if (turns.delete(turnId)) void finish(turnId, turn);
    },
  };
}
