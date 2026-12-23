import { randomUUID } from "node:crypto";
import type {
  LiveAudioTiming,
  LiveInputAcknowledgement,
  LiveListeningDirective,
  LiveQuranTrackerState,
  LiveRecitationStreamSnapshot,
  LiveStreamPhase,
  LiveWordOmittedEvent,
} from "@shared/liveRecitation";
import type { LiveTutorSession } from "@shared/liveTutor";
import { createLiveQuranTracker } from "./liveRecitationTracker";
import { tutorSessionChange } from "./tutorRouter";
import {
  TUTOR_LOCK_TTL_SECONDS,
  TUTOR_STREAM_TTL_SECONDS,
  TutorStateUnavailableError,
  getTutorStateStore,
  resetTutorMemoryForTests,
  tutorStateKey,
  type TutorStateEntry,
} from "./tutorStateStore";

type ProcessedInput = {
  key: string;
  audioHash: string;
  sequence: number;
  replay: unknown;
};

type PendingInput = {
  key: string;
  audioHash: string;
  sequence: number;
};

/** What is stored. The input being worked on is the lock, not part of this. */
type LiveStreamRecord = {
  snapshot: LiveRecitationStreamSnapshot;
  processed: ProcessedInput[];
};

/**
 * One request's exclusive hold on a stream. The lock expires by itself, so a
 * request that died mid-turn blocks the stream for 65 seconds, not forever; and
 * a commit must still own the lock, so a request that outlived it writes nothing.
 */
export type LiveStreamClaim = {
  streamId: string;
  lockToken: string;
  streamVersion: string;
  pending: PendingInput;
  record: LiveStreamRecord;
};

export type LiveStreamReservation<TReplay = unknown> =
  | { status: "reserved"; snapshot: LiveRecitationStreamSnapshot; claim: LiveStreamClaim }
  | {
      status: "duplicate" | "out-of-order" | "rejected" | "lost-stream";
      acknowledgement: LiveInputAcknowledgement;
      snapshot: LiveRecitationStreamSnapshot | null;
      replay: TReplay | null;
    };

const MAX_PROCESSED_INPUTS = 64;

function streamEntry(record: LiveStreamRecord): TutorStateEntry {
  return { version: String(record.snapshot.lastSequence), payload: JSON.stringify(record) };
}

function acknowledgement(
  status: LiveInputAcknowledgement["status"],
  input: { turnId: string; chunkId: string; sequence: number },
  appliedSequence: number,
): LiveInputAcknowledgement {
  // Named one by one: callers pass their whole input, which also holds the audio
  // digest and the lock, and this object goes to the browser.
  return { status, turnId: input.turnId, chunkId: input.chunkId, sequence: input.sequence, appliedSequence };
}

export async function startContinuousTutorStream(session: LiveTutorSession): Promise<LiveRecitationStreamSnapshot> {
  const tracker = createLiveQuranTracker(session.surah, session.ayah);
  tracker.expectedWordIndex = session.expectedWordIndex;
  const snapshot: LiveRecitationStreamSnapshot = {
    streamId: randomUUID(),
    tutorSessionId: session.sessionId,
    tutorRevision: session.revision,
    phase: session.phase === "paused"
      ? "paused"
      : session.phase === "completed"
        ? "completed"
        : session.phase === "stopped"
          ? "stopped"
          : session.phase === "correcting-word"
            ? "interrupted"
            : "listening",
    lastSequence: 0,
    tracker,
  };
  const created = await getTutorStateStore().swap([{
    key: tutorStateKey("stream", snapshot.streamId),
    expect: null,
    action: { type: "set", entry: streamEntry({ snapshot, processed: [] }), ttlSeconds: TUTOR_STREAM_TTL_SECONDS },
  }]);
  if (!created.ok) throw new TutorStateUnavailableError();
  return snapshot;
}

function inputKey(input: { turnId: string; chunkId: string; turnComplete: boolean }): string {
  return input.turnComplete ? `turn:${input.turnId}` : `chunk:${input.chunkId}`;
}

type ReserveInput = {
  streamId: string;
  tutorSessionId: string;
  turnId: string;
  chunkId: string;
  sequence: number;
  turnComplete: boolean;
  audioHash: string;
};

export async function reserveContinuousTutorInput<TReplay = unknown>(
  input: ReserveInput,
): Promise<LiveStreamReservation<TReplay>> {
  const store = getTutorStateStore();
  const streamKey = tutorStateKey("stream", input.streamId);
  const lockKey = tutorStateKey("lock", input.streamId);
  // Another request may commit or take the lock between the read and the
  // claim. Reading again then classifies this input against what it left.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const [stream, lock] = await store.read([streamKey, lockKey]);
    const record = stream ? JSON.parse(stream.payload) as LiveStreamRecord : null;
    const held = lock ? JSON.parse(lock.payload) as PendingInput : null;
    const refused = refuseInput<TReplay>(input, record, held);
    if (refused) return refused;

    const pending: PendingInput = { key: inputKey(input), audioHash: input.audioHash, sequence: input.sequence };
    const lockToken = randomUUID();
    const claimed = await store.swap([
      { key: streamKey, expect: stream!.version, action: { type: "touch", ttlSeconds: TUTOR_STREAM_TTL_SECONDS } },
      {
        key: lockKey,
        expect: null,
        action: {
          type: "set",
          entry: { version: lockToken, payload: JSON.stringify(pending) },
          ttlSeconds: TUTOR_LOCK_TTL_SECONDS,
        },
      },
    ]);
    if (claimed.ok) {
      return {
        status: "reserved",
        snapshot: record!.snapshot,
        claim: { streamId: input.streamId, lockToken, streamVersion: stream!.version, pending, record: record! },
      };
    }
  }
  throw new TutorStateUnavailableError();
}

/** Why this input may not be worked on now, or null when it is the next one. */
function refuseInput<TReplay>(
  input: ReserveInput,
  record: LiveStreamRecord | null,
  pending: PendingInput | null,
): Exclude<LiveStreamReservation<TReplay>, { status: "reserved" }> | null {
  if (!record) {
    return {
      status: "lost-stream",
      acknowledgement: acknowledgement("lost-stream", input, 0),
      snapshot: null,
      replay: null,
    };
  }
  const key = inputKey(input);
  const keyPrefix = input.turnComplete ? "turn:" : "chunk:";
  if (record.snapshot.tutorSessionId !== input.tutorSessionId) {
    return {
      status: "rejected",
      acknowledgement: acknowledgement("rejected", input, record.snapshot.lastSequence),
      snapshot: record.snapshot,
      replay: null,
    };
  }

  const processedDuplicate = record.processed.find((item) => (
    item.key === key || item.key.startsWith(keyPrefix) && item.audioHash === input.audioHash
  ));
  const pendingDuplicate = pending?.key === key || Boolean(
    pending?.key.startsWith(keyPrefix) && pending.audioHash === input.audioHash,
  );
  if (processedDuplicate || pendingDuplicate) {
    return {
      status: "duplicate",
      acknowledgement: acknowledgement("duplicate", input, record.snapshot.lastSequence),
      snapshot: record.snapshot,
      replay: processedDuplicate?.sequence === record.snapshot.lastSequence
        ? processedDuplicate.replay as TReplay
        : null,
    };
  }

  if (pending || input.sequence !== record.snapshot.lastSequence + 1) {
    return {
      status: "out-of-order",
      acknowledgement: acknowledgement("out-of-order", input, record.snapshot.lastSequence),
      snapshot: record.snapshot,
      replay: null,
    };
  }

  return null;
}

/**
 * Let go of the stream without changing it. Never fails the request: if the
 * store does not answer, the lock runs out on its own.
 */
export async function abortContinuousTutorInput(claim: LiveStreamClaim): Promise<void> {
  try {
    await getTutorStateStore().swap([
      { key: tutorStateKey("lock", claim.streamId), expect: claim.lockToken, action: { type: "delete" } },
    ]);
  } catch {
    // Already logged by the store.
  }
}

function phaseForDirective(directive: LiveListeningDirective, tutorPhase: LiveTutorSession["phase"]): LiveStreamPhase {
  if (tutorPhase === "paused") return "paused";
  if (tutorPhase === "completed") return "completed";
  if (tutorPhase === "stopped") return "stopped";
  if (directive === "interrupt-learner" || directive === "play-target-word") return "interrupted";
  return "listening";
}

/**
 * Record one processed input, and with it the tutor decision it produced.
 *
 * The lesson, the stream and the lock are written as one: a correction can never
 * be saved without the reply that announces it, and nothing is saved if the
 * lesson moved while the audio was being transcribed. `session-moved` leaves the
 * lock held for the caller to release.
 */
export async function commitContinuousTutorInput<TReplay = unknown>(input: {
  claim: LiveStreamClaim;
  turnId: string;
  chunkId: string;
  sequence: number;
  /** The lesson as it was read for this input, and as this input leaves it. */
  previousSession: LiveTutorSession;
  tutorSession: LiveTutorSession;
  directive: LiveListeningDirective;
  tracker?: LiveQuranTrackerState;
  /** Kept to answer a repeat of this input. Must hold nothing the learner said. */
  replay?: TReplay;
}): Promise<
  | { status: "committed"; snapshot: LiveRecitationStreamSnapshot; acknowledgement: LiveInputAcknowledgement }
  | { status: "session-moved" | "claim-lost" }
> {
  const { claim } = input;
  const { record, pending } = claim;

  let tracker = input.tracker ?? record.snapshot.tracker;
  if (tracker.surah !== input.tutorSession.surah || tracker.ayah !== input.tutorSession.ayah) {
    tracker = createLiveQuranTracker(input.tutorSession.surah, input.tutorSession.ayah);
  }
  tracker = { ...tracker, lastSequence: input.sequence };
  const next: LiveStreamRecord = {
    snapshot: {
      ...record.snapshot,
      tutorRevision: input.tutorSession.revision,
      phase: phaseForDirective(input.directive, input.tutorSession.phase),
      lastSequence: input.sequence,
      tracker,
    },
    processed: [
      ...record.processed.slice(-(MAX_PROCESSED_INPUTS - 1)).map((processed) => ({ ...processed, replay: null })),
      { ...pending, replay: input.replay ?? null },
    ],
  };
  const sessionChange = tutorSessionChange(input.previousSession, input.tutorSession);
  const saved = await getTutorStateStore().swap([
    sessionChange,
    {
      key: tutorStateKey("stream", claim.streamId),
      expect: claim.streamVersion,
      action: { type: "set", entry: streamEntry(next), ttlSeconds: TUTOR_STREAM_TTL_SECONDS },
    },
    { key: tutorStateKey("lock", claim.streamId), expect: claim.lockToken, action: { type: "delete" } },
  ]);
  if (!saved.ok) return { status: saved.conflictKey === sessionChange.key ? "session-moved" : "claim-lost" };
  return {
    status: "committed",
    snapshot: next.snapshot,
    acknowledgement: acknowledgement("applied", input, input.sequence),
  };
}

export function liveTiming(input: {
  captureStartedAtMs: number;
  captureEndedAtMs: number;
  recognitionResultAtMs?: number | null;
  omission?: LiveWordOmittedEvent | null;
  tutorActionAtMs?: number | null;
}): LiveAudioTiming {
  return {
    captureStartedAtMs: input.captureStartedAtMs,
    captureEndedAtMs: input.captureEndedAtMs,
    recognitionResultAtMs: input.recognitionResultAtMs ?? null,
    omissionConfirmedAtMs: input.omission ? input.recognitionResultAtMs ?? Date.now() : null,
    tutorActionAtMs: input.tutorActionAtMs ?? null,
  };
}

export function resetContinuousTutorStreamsForTests() {
  resetTutorMemoryForTests("stream", "lock");
}
