/**
 * Tilawa, off the page's main thread so a slow phone cannot make the lesson
 * stutter. Loaded only by the staff shadow listener.
 *
 * Audio arrives, is used and is gone. What goes back is positions and mistake
 * states: the sounds Tilawa thinks it heard are dropped here.
 */
import { createTilawa, type Tilawa } from "@tilawa/core/web";
import { ruleSites, type ReferenceAyah, type RuleSites } from "./ruleEvidence";
import type { TilawaEvent } from "./tilawaAdapter";
import { ORT_ASSET_PATH, TILAWA_ASSET_PATH } from "./tilawaAssets";

export type TilawaRequest =
  | { type: "load"; pronunciation: boolean }
  | { type: "start"; turnId: string; surah: number; ayah: number }
  | { type: "audio"; turnId: string; samples: Float32Array; sampleRate: number }
  | { type: "end"; turnId: string };

export type TilawaResponse =
  | { type: "progress"; fraction: number }
  | { type: "ready"; loadMs: number; model: string; fromCache: boolean; wordCounts: Record<string, number> }
  | { type: "failed"; stage: string }
  /** Sent once at the start of a turn, and only when rules are being checked. */
  | { type: "rule-sites"; turnId: string; sites: RuleSites }
  | { type: "event"; turnId: string; event: TilawaEvent }
  | { type: "ended"; turnId: string; audioMs: number; computeMs: number }
  | { type: "turn-failed"; turnId: string };

const scope = self as unknown as {
  postMessage: (message: TilawaResponse) => void;
  onmessage: ((message: MessageEvent<TilawaRequest>) => void) | null;
  location: Location;
};
const send = (message: TilawaResponse) => scope.postMessage(message);

type Session = ReturnType<Tilawa["startMemorization"]>;
let tilawa: Tilawa | null = null;
let pronunciation = false;
let ayahs = new Map<string, ReferenceAyah>();
const turns = new Map<string, { session: Session; audioMs: number; computeMs: number }>();

async function load(): Promise<void> {
  const startedAt = performance.now();
  let fromCache = false;
  const origin = scope.location.origin;
  try {
    // Read once and used twice: for Tilawa itself, and to check its word counts.
    const reference = await loadReference(`${origin}${TILAWA_ASSET_PATH}reference/ref-v3.json`);
    if (pronunciation) ayahs = ayahsOf(reference);
    tilawa = await createTilawa({
      // Never phone home, and never load anything from tilawa.dev.
      telemetry: false,
      assetBase: `${origin}${TILAWA_ASSET_PATH}`,
      wasmPaths: `${origin}${ORT_ASSET_PATH}`,
      // The phone model everywhere, so a laptop take and a phone take compare.
      tier: "lite",
      reference,
      ...(pronunciation ? {} : { wordVerifier: false as const }),
      onProgress: (progress) => {
        if (progress.stage !== "model") return;
        fromCache = progress.fromCache;
        send({ type: "progress", fraction: progress.fraction });
      },
    });
    send({ type: "ready", loadMs: performance.now() - startedAt, model: tilawa.model.id, fromCache, wordCounts: countWords(reference) });
  } catch (error) {
    console.warn("[tilawa-shadow] could not load", error);
    send({ type: "failed", stage: error instanceof Error ? error.name : "unknown" });
  }
}

type Reference = NonNullable<NonNullable<Parameters<typeof createTilawa>[0]>["reference"]>;

async function loadReference(url: string): Promise<Reference> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("reference unavailable");
  return await response.json() as Reference;
}

/** What each ayah should sound like, to know where a rule can be checked. */
function ayahsOf(reference: Reference): Map<string, ReferenceAyah> {
  const { ayahs: all } = reference as unknown as { ayahs: (ReferenceAyah & { s: number; a: number })[] };
  return new Map(all.map((one) => [`${one.s}:${one.a}`, one]));
}

/** How many words Tilawa has in each ayah, to check ours against. */
function countWords(reference: Reference): Record<string, number> {
  const { ayahs } = reference as unknown as { ayahs: { s: number; a: number; w: string[] }[] };
  return Object.fromEntries(ayahs.map((ayah) => [`${ayah.s}:${ayah.a}`, ayah.w.length]));
}

function start(turnId: string, surah: number, ayah: number): void {
  if (!tilawa) return;
  const session = tilawa.startMemorization({ surah, fromAyah: ayah, toAyah: ayah }, pronunciation ? { pronunciation: true } : undefined);
  turns.set(turnId, { session, audioMs: 0, computeMs: 0 });
  const expected = ayahs.get(`${surah}:${ayah}`);
  if (expected) send({ type: "rule-sites", turnId, sites: ruleSites(expected) });
  session.subscribe((event) => {
    if (event.type === "position") {
      const best = event.observed[0]?.word;
      send({ type: "event", turnId, event: {
        type: "position", state: event.state, timeMs: event.timeMs,
        word: best ? { surah: best.surah, ayah: best.ayah, word: best.word } : null,
      } });
    } else if (event.type === "checker") {
      const { surah: s, ayah: a, word } = event.location;
      send({ type: "event", turnId, event: {
        type: "checker", id: event.id, state: event.state, errorClass: event.errorClass,
        timeMs: event.timeMs, location: { surah: s, ayah: a, word },
      } });
    }
  });
}

async function measured(turnId: string, work: (session: Session) => Promise<unknown>): Promise<void> {
  const turn = turns.get(turnId);
  if (!turn) return;
  const startedAt = performance.now();
  await work(turn.session);
  turn.computeMs += performance.now() - startedAt;
}

async function handle(message: TilawaRequest): Promise<void> {
  if (message.type === "load") {
    pronunciation = message.pronunciation;
    await load();
    return;
  }
  try {
    if (message.type === "start") start(message.turnId, message.surah, message.ayah);
    else if (message.type === "audio") {
      const turn = turns.get(message.turnId);
      if (turn) turn.audioMs += (message.samples.length / message.sampleRate) * 1_000;
      await measured(message.turnId, (session) => session.pushAudio(message.samples, message.sampleRate));
    } else {
      await measured(message.turnId, (session) => session.end());
      const turn = turns.get(message.turnId);
      if (turn) send({ type: "ended", turnId: message.turnId, audioMs: turn.audioMs, computeMs: turn.computeMs });
      turn?.session.dispose();
      turns.delete(message.turnId);
    }
  } catch (error) {
    console.warn("[tilawa-shadow] turn failed", error);
    turns.get(message.turnId)?.session.dispose();
    turns.delete(message.turnId);
    send({ type: "turn-failed", turnId: message.turnId });
  }
}

// One at a time, so compute time is not counted twice.
let queue: Promise<void> = Promise.resolve();
scope.onmessage = ({ data }) => { queue = queue.then(() => handle(data)); };
