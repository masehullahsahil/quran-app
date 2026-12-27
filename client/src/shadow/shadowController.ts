/**
 * Runs Tilawa beside the lesson, one turn at a time, and keeps the comparison.
 *
 * Everything lives in page memory: rows of word numbers and times, cleared on
 * reload. Audio passes through on its way to the worker and is not kept.
 *
 * It follows the lesson's own microphone gate. Sound is held back until the
 * detector is armed, so the teacher's voice and the reciter are never judged as
 * the learner, and it stops the moment the turn closes.
 */
import { applyTilawaEvent, startShadowTurn, type ShadowTurn } from "./tilawaAdapter";
import {
  currentOmission,
  currentVerdict,
  ruleEvidence,
  NO_VERDICT,
  tilawaVerdict,
  type ShadowRow,
  type ShadowVerdict,
  type TakePlan,
} from "./shadowComparison";
import type { MuaalemListener, MuaalemTake } from "./muaalemLive";
import type { ShadowAudioSource, ShadowEvent, ShadowTap } from "./shadowTap";
import type { TilawaRequest, TilawaResponse } from "./tilawa.worker";

export type ShadowLesson = { surah: number; ayah: number; totalWords: number; fromWord: number };

export type ShadowWorker = {
  postMessage: (message: TilawaRequest, transfer?: Transferable[]) => void;
  onmessage: ((message: MessageEvent<TilawaResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  terminate: () => void;
};

/**
 * Copies samples off the open microphone until the returned function is called.
 * That may take a moment: the last block still has to arrive.
 */
export type AttachPcm = (audio: ShadowAudioSource, onSamples: (samples: Float32Array) => void) => Promise<StopPcm>;
type StopPcm = () => Promise<void> | void;

export type ShadowStatus =
  | { kind: "idle" }
  | { kind: "loading"; fraction: number }
  | { kind: "ready"; loadMs: number; model: string; fromCache: boolean }
  | { kind: "unsupported" }
  | { kind: "failed"; stage: string };

export type ShadowState = {
  status: ShadowStatus;
  rows: ShadowRow[];
  nextPlan: TakePlan | null;
  notice: string | null;
};

export const INITIAL_SHADOW_STATE: ShadowState = { status: { kind: "idle" }, rows: [], nextPlan: null, notice: null };

export type ShadowControllerInput = {
  tap: ShadowTap;
  lesson: () => ShadowLesson | null;
  supported: boolean;
  createWorker: () => ShadowWorker;
  attachPcm: AttachPcm;
  /** Null unless staff asked for it: it sends the take to our test server. */
  muaalem?: () => MuaalemListener | null;
  onChange: (state: ShadowState) => void;
  now?: () => number;
};

export type ShadowController = {
  load: (options?: { pronunciation?: boolean }) => void;
  /** What the next take will be. Said before reciting, and used once. */
  setNextPlan: (plan: TakePlan | null) => void;
  setPlan: (turnId: string, plan: TakePlan | null) => void;
  /** Staff no longer want Muaalem to hear them, the take being recited included. */
  stopMuaalem: () => void;
  dispose: () => void;
};

/** Sound kept from before the detector armed, so a first letter is not lost. */
const LEAD_IN_MS = 200;
/** More than the longest echo wait, and all that is ever held while waiting. */
const MAX_HELD_MS = 4_000;
/** Turns the tutor never answers (abandoned, or a failed review) are let go after this many. */
const MAX_PENDING = 4;
/** Enough for a long test session without growing for ever. */
export const MAX_ROWS = 100;

type OpenTurn = {
  turnId: string;
  turn: ShadowTurn;
  sampleRate: number;
  /** Null once armed: from then on sound goes straight through. */
  held: Float32Array[] | null;
  startedAt: number;
  closed: boolean;
  current: ShadowVerdict | null;
  tilawa: ShadowVerdict | null;
  computeRatio: number | null;
  plan: TakePlan | null;
  /** Undefined while it is still answering. Null when it was not asked. */
  muaalem: MuaalemTake | "failed" | null | undefined;
  listener: MuaalemListener | null;
};

export function createShadowController(input: ShadowControllerInput): ShadowController {
  const now = input.now ?? (() => performance.now());
  let state = INITIAL_SHADOW_STATE;
  let worker: ShadowWorker | null = null;
  /** Null until the model is ready. */
  let wordCounts: Record<string, number> | null = null;
  let disposed = false;
  const turns = new Map<string, OpenTurn>();
  /** The live copy of the microphone. One at a time, as the lesson has one turn. */
  let pcm: { turnId: string; stop: StopPcm | null } | null = null;

  const update = (patch: Partial<ShadowState>) => {
    if (disposed) return;
    state = { ...state, ...patch };
    input.onChange(state);
  };

  const post = (message: TilawaRequest, transfer?: Transferable[]) => worker?.postMessage(message, transfer);
  const sendAudio = (open: OpenTurn, samples: Float32Array) => {
    open.listener?.audio(open.turnId, samples);
    // Tilawa's worker takes the samples away with it, so this comes second.
    post({ type: "audio", turnId: open.turnId, samples, sampleRate: open.sampleRate }, [samples.buffer as ArrayBuffer]);
  };

  function stopPcm(turnId?: string): Promise<void> | void {
    if (!pcm || (turnId && pcm.turnId !== turnId)) return;
    const { stop } = pcm;
    pcm = null;
    return stop?.();
  }

  function fail(stage: string) {
    stopPcm();
    turns.clear();
    worker?.terminate();
    worker = null;
    update({ status: { kind: "failed", stage } });
  }

  /** A row appears once both sides have answered, or it is clear one will not. */
  function settle(open: OpenTurn) {
    if (!open.closed || !open.tilawa || !open.current || open.muaalem === undefined) return;
    turns.delete(open.turnId);
    const row: ShadowRow = {
      turnId: open.turnId,
      surah: open.turn.surah,
      ayah: open.turn.ayah,
      totalWords: open.turn.totalWords,
      current: open.current,
      tilawa: open.tilawa,
      abstained: open.turn.abstained !== null,
      rules: ruleEvidence(open.turn),
      muaalem: open.muaalem,
      computeRatio: open.computeRatio,
      plan: open.plan,
    };
    update({ rows: [row, ...state.rows].slice(0, MAX_ROWS) });
  }

  const startTurn = (lesson: ShadowLesson) => startShadowTurn({
    ...lesson,
    tilawaWords: wordCounts ? wordCounts[`${lesson.surah}:${lesson.ayah}`] ?? null : lesson.totalWords,
  });

  function openTurn(event: Extract<ShadowEvent, { type: "turn-opened" }>) {
    stopPcm();
    // A one-word turn is judged against one word, which a passage is not.
    // While the model loads, the worker keeps the turn waiting in its queue, so
    // the first ayah of a lesson is compared too.
    if (event.scope !== "ayah" || (state.status.kind !== "ready" && state.status.kind !== "loading")) return;
    const lesson = input.lesson();
    if (!lesson || !event.audio) return;
    const listener = input.muaalem?.() ?? null;
    const open: OpenTurn = {
      turnId: event.turnId,
      turn: startTurn(lesson),
      sampleRate: event.audio.context.sampleRate,
      held: [],
      startedAt: now(),
      closed: false,
      current: null,
      tilawa: null,
      computeRatio: null,
      plan: null,
      listener,
      muaalem: listener ? undefined : null,
    };
    listener?.start(open.turnId, lesson, open.sampleRate);
    turns.set(open.turnId, open);
    for (const id of Array.from(turns.keys()).slice(0, -MAX_PENDING)) turns.delete(id);
    post({ type: "start", turnId: open.turnId, surah: lesson.surah, ayah: lesson.ayah });

    const mine = { turnId: open.turnId, stop: null as StopPcm | null };
    pcm = mine;
    const maxHeld = (MAX_HELD_MS / 1_000) * open.sampleRate;
    input.attachPcm(event.audio, (samples) => {
      if (open.closed) return;
      if (!open.held) { sendAudio(open, samples); return; }
      open.held.push(samples);
      let total = open.held.reduce((sum, block) => sum + block.length, 0);
      while (total > maxHeld) total -= open.held.shift()!.length;
    }).then(
      (stop) => { if (pcm === mine) mine.stop = stop; else void stop(); },
      () => {
        if (pcm === mine) pcm = null;
        turns.delete(open.turnId);
        post({ type: "end", turnId: open.turnId });
        update({ notice: "This browser would not share the microphone samples." });
      },
    );
  }

  function armTurn(turnId: string, replayMs: number) {
    const open = turns.get(turnId);
    if (!open?.held) return;
    open.startedAt = now() - replayMs;
    let wanted = Math.round(((replayMs + LEAD_IN_MS) / 1_000) * open.sampleRate);
    const keep: Float32Array[] = [];
    for (const block of open.held.reverse()) {
      if (wanted <= 0) break;
      keep.unshift(block.length > wanted ? block.slice(block.length - wanted) : block);
      wanted -= block.length;
    }
    open.held = null;
    for (const block of keep) sendAudio(open, block);
  }

  /**
   * The take has just ended, so what staff marked is about this one. Any later
   * and it could be the mark for the next take, made while this one was being
   * checked. Any earlier and it is missed: the microphone is often open before
   * staff have marked anything.
   */
  function claimPlan(open: OpenTurn) {
    if (!state.nextPlan) return;
    open.plan = state.nextPlan;
    update({ nextPlan: null });
  }

  function closeTurn(turnId: string, submitted: boolean) {
    const stopping = stopPcm(turnId);
    const open = turns.get(turnId);
    if (!open) return;
    // An abandoned turn was not a take, so the mark waits for the real one.
    if (submitted) claimPlan(open);
    const finish = () => {
      open.closed = true;
      post({ type: "end", turnId });
      void open.listener?.end(turnId).then((take) => {
        open.muaalem = take ?? "failed";
        if (!disposed && turns.has(turnId)) settle(open);
      });
      settle(open);
    };
    if (stopping) void stopping.then(finish);
    else finish();
  }

  const unsubscribe = input.tap.subscribe((event) => {
    if (disposed) return;
    if (event.type === "turn-opened") openTurn(event);
    else if (event.type === "turn-armed") armTurn(event.turnId, event.replayMs);
    else if (event.type === "turn-closed") closeTurn(event.turnId, event.submitted);
    else {
      const open = turns.get(event.turnId);
      if (!open) return;
      const atMs = now() - open.startedAt;
      if (event.type === "interrupted") claimPlan(open);
      open.current = event.type === "interrupted" ? currentOmission(event.omission, atMs) : currentVerdict(event.following, atMs);
      settle(open);
    }
  });

  function receive({ data }: MessageEvent<TilawaResponse>) {
    if (disposed) return;
    if (data.type === "progress") {
      if (state.status.kind === "loading") update({ status: { kind: "loading", fraction: data.fraction } });
      return;
    }
    if (data.type === "ready") {
      wordCounts = data.wordCounts;
      // Turns opened while it loaded have heard nothing back yet: check them now.
      for (const open of Array.from(turns.values())) open.turn = startTurn(open.turn);
      update({ status: { kind: "ready", loadMs: data.loadMs, model: data.model, fromCache: data.fromCache } });
      return;
    }
    if (data.type === "failed") { fail(data.stage); return; }
    const open = turns.get(data.turnId);
    if (!open) return;
    if (data.type === "rule-sites") {
      open.turn = { ...open.turn, ruleSites: data.sites };
      return;
    }
    if (data.type === "event") {
      open.turn = applyTilawaEvent(open.turn, data.event, now() - open.startedAt);
      return;
    }
    if (data.type === "turn-failed") {
      open.tilawa = NO_VERDICT;
    } else {
      open.tilawa = tilawaVerdict(open.turn, now() - open.startedAt);
      open.computeRatio = data.audioMs > 0 ? data.computeMs / data.audioMs : null;
    }
    settle(open);
  }

  if (!input.supported) queueMicrotask(() => update({ status: { kind: "unsupported" } }));

  return {
    load(options = {}) {
      if (disposed || !input.supported || worker) return;
      update({ status: { kind: "loading", fraction: 0 }, notice: null });
      try {
        worker = input.createWorker();
      } catch {
        fail("worker");
        return;
      }
      worker.onmessage = receive;
      worker.onerror = () => fail("worker");
      post({ type: "load", pronunciation: options.pronunciation ?? false });
    },
    setNextPlan(nextPlan) {
      update({ nextPlan });
    },
    setPlan(turnId, plan) {
      update({ rows: state.rows.map((row) => (row.turnId === turnId ? { ...row, plan } : row)) });
    },
    stopMuaalem() {
      for (const open of Array.from(turns.values())) {
        if (!open.listener) continue;
        open.listener.stop();
        open.listener = null;
        open.muaalem ??= "failed";
        settle(open);
      }
    },
    dispose() {
      disposed = true;
      unsubscribe();
      stopPcm();
      turns.clear();
      worker?.terminate();
      worker = null;
    },
  };
}
