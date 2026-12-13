/**
 * Live word-position pilot report (Slice 3).
 *
 * OFFLINE, REPORT-ONLY. Joins staff ground-truth labels (`livePilotLabels.ts`)
 * to one validation run's evidence — the Slice 1 server ledger (live stage
 * timing, acknowledgements, position checkpoints, correction decisions,
 * attempt diagnostics) and the Slice 2 browser log (interruption, VAD,
 * capture and stream events) — and computes what the pilot needs to know.
 * Nothing here runs in the app or the router, and nothing it computes can
 * change a correction, an alignment, an advancement, a threshold or the
 * trusted-audio policy: it reads saved files and writes a report.
 *
 * Join: a label names the run and the capture turn (`attemptId`). Server live
 * records carry the turn ID as their `attemptId`; browser VAD/capture and
 * interruption events carry it too, and interim chunk traces carry the chunk
 * ID `<turnId>:<n>`. A `chunk` as-of boundary keeps only evidence at or
 * before that stream sequence.
 *
 * Outcomes are computed, never labelled: "false interruption" and "missed
 * omission" are derived from a label and the joined server decision. An
 * abstention on an omission counts as a missed live interruption for omission
 * recall, and is still reported as an abstention — never as a pronunciation
 * verdict. An incorrect advance (the server advancing past a labelled
 * omission) is a separate safety outcome.
 *
 * Privacy: every value read from the evidence goes through a typed accessor
 * (finite number, integer, boolean, closed enum or token-shaped ID). The
 * report is built only from those and from the validated labels, so audio,
 * transcripts, Quran text, secrets, identity and hashes cannot appear in it.
 */
import { isRunId } from "./validationRun";
import { ledgerFromSavedFile } from "./attemptExport";
import type { LivePilotLabel, LivePilotLabelSet, LivePilotPosition, LivePilotTruth } from "./livePilotLabels";

export const LIVE_PILOT_REPORT_SCHEMA = "quran.validation.live-pilot-report.v1" as const;

/** What the system did in a sample, from the joined server decision. */
export const LIVE_PILOT_SYSTEM_OUTCOMES = [
  /** The server interrupted at the labelled word (omission samples). */
  "interrupted-at-word",
  /** The server interrupted, at another word or on a sample with no labelled word. */
  "interrupted-elsewhere",
  /** No interruption; the evaluator abstained. Never a pronunciation verdict. */
  "abstained",
  /** No interruption and no abstention. */
  "no-interruption",
] as const;
export type LivePilotSystemOutcome = (typeof LIVE_PILOT_SYSTEM_OUTCOMES)[number];

export const LIVE_PILOT_POSITION_MATCHES = [
  "exact",
  "same-ayah-behind",
  "same-ayah-ahead",
  "different-ayah",
  "no-server-position",
] as const;
export type LivePilotPositionMatch = (typeof LIVE_PILOT_POSITION_MATCHES)[number];

/** Evidence each joined sample is expected to have. */
export const LIVE_PILOT_STAGES = [
  "server.stage-timing",
  "server.acknowledgement",
  "server.position-checkpoint",
  "client.vad-turn-opened",
  "client.vad-turn-ended",
  "client.capture-settled",
  "client.interim-submission",
  /** Only expected when the server interrupted. */
  "client.tutor-interrupted",
  /** Only expected when the browser recorded an interruption. */
  "client.interruption-timing",
  /** Only expected when the browser recorded an interruption. */
  "server.correction-decided",
] as const;
export type LivePilotStage = (typeof LIVE_PILOT_STAGES)[number];

export type LivePilotRate = {
  numerator: number;
  denominator: number;
  /** null when the denominator is zero — see `warnings`. */
  rate: number | null;
};

export type LivePilotSampleRow = {
  labelId: string;
  sampleId: string;
  attemptId: string;
  truth: LivePilotTruth;
  labelWordIndex: number | null;
  labelSource: LivePilotLabel["labelSource"];
  asOf: LivePilotLabel["asOf"];
  /** False when the run's server ledger has nothing for this turn. */
  joinedServer: boolean;
  joinedClient: boolean;
  systemOutcome: LivePilotSystemOutcome | null;
  /** The word the server interrupted at, when it did. */
  interruptedWordIndex: number | null;
  falseInterruption: boolean;
  missedOmission: boolean;
  abstained: boolean;
  incorrectAdvance: boolean;
  expectedPosition: LivePilotPosition;
  serverPosition: LivePilotPosition | null;
  positionMatch: LivePilotPositionMatch;
  acknowledgementStatuses: Record<string, number>;
  /** Same-clock server total from receipt to decision, last live request. */
  serverTotalMs: number | null;
  /** Cross-clock estimate, client capture end to server decision. */
  captureEndToDecisionMs: number | null;
  /** Client clock, response received to capture closed (interruptions). */
  responseToCaptureClosedMs: number | null;
  /** The browser recorded a `tutor.interrupted` for this turn. */
  clientInterrupted: boolean;
  /** The server's correction named what to play (ECHO-01 evidence). */
  playbackDirective: boolean;
  /** The browser recorded app playback starting at or after its interruption (same clock). */
  clientPlaybackAfterInterruption: boolean;
  missingStages: LivePilotStage[];
};

export type LivePilotWarning = { code: string; detail: string };

export type LivePilotReport = {
  schema: typeof LIVE_PILOT_REPORT_SCHEMA;
  runId: string;
  generatedAt: string;
  labels: { accepted: number; rejected: number; rejectedReasons: Record<string, number> };
  samples: {
    total: number;
    joinedServer: number;
    joinedClient: number;
    /** Labels with no server evidence: excluded from every rate below. */
    excludedNoServer: number;
    byTruth: Record<LivePilotTruth, number>;
  };
  /** Joined samples, truth × computed system outcome. */
  confusion: Record<LivePilotTruth, Record<LivePilotSystemOutcome, number>>;
  outcomes: {
    /** Omission samples interrupted at the labelled word ÷ joined omission samples. */
    omissionRecall: LivePilotRate;
    /** Omission samples not interrupted at the labelled word (abstentions included). */
    missedOmission: LivePilotRate;
    /** Of the missed omissions, how many were abstentions. */
    abstentionOnOmission: LivePilotRate;
    /** Correct samples the server interrupted ÷ joined correct samples. */
    falseInterruption: LivePilotRate;
    /** Omission samples interrupted at a different word ÷ joined omission samples. */
    mislocatedInterruption: LivePilotRate;
    /** Abstentions on correct samples ÷ joined correct samples (not a verdict). */
    abstentionOnCorrect: LivePilotRate;
    /** Uncertain/other samples: reported, never scored. */
    uncertainOther: { total: number; interrupted: number; abstained: number };
  };
  safety: {
    /** Server advanced past a labelled omission ÷ joined omission samples. */
    incorrectAdvance: LivePilotRate;
  };
  position: {
    counts: Record<LivePilotPositionMatch, number>;
    exactMatch: LivePilotRate;
  };
  coverage: {
    timing: {
      stageTiming: LivePilotRate;
      captureEndToDecisionEstimated: LivePilotRate;
      interruptionTiming: LivePilotRate;
      medianServerTotalMs: number | null;
      medianCaptureEndToDecisionMs: number | null;
      medianResponseToCaptureClosedMs: number | null;
    };
    stream: {
      samplesWithInterimChunks: LivePilotRate;
      acknowledgementStatuses: Record<string, number>;
      clientStreamOpened: Record<string, number>;
      clientStreamLost: number;
      clientInterimAbandoned: number;
    };
    echo: {
      clientPlaybackIntervals: number;
      serverInterruptions: number;
      interruptionsWithPlaybackDirective: LivePilotRate;
      /** Browser interruptions followed by browser-recorded playback (same clock). */
      interruptionsWithClientPlaybackAfter: LivePilotRate;
    };
  };
  missingStages: Record<LivePilotStage, number>;
  warnings: LivePilotWarning[];
  rows: LivePilotSampleRow[];
};

/* ------------------------------------------------------- typed accessors */

type UnknownRecord = Record<string, unknown>;
type Event = { seq: number; t: number; attemptId: string | null; type: string; details: UnknownRecord };

const TOKEN = /^[A-Za-z0-9_.:-]{1,80}$/;
const ACK_STATUSES = ["applied", "duplicate", "out-of-order", "stale", "rejected", "lost-stream"] as const;
const STREAM_OPEN_OUTCOMES = ["opened", "no-stream", "failed"] as const;

function asRecord(value: unknown): UnknownRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as UnknownRecord) : null;
}
function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function int(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}
function token(value: unknown): string | null {
  return typeof value === "string" && TOKEN.test(value) ? value : null;
}
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}
function position(value: unknown): LivePilotPosition | null {
  const record = asRecord(value);
  const surah = int(record?.surah);
  const ayah = int(record?.ayah);
  const wordIndex = int(record?.wordIndex);
  return surah !== null && ayah !== null && wordIndex !== null ? { surah, ayah, wordIndex } : null;
}

/** Only events of this run, with a parseable time and a token (or null) attempt ID. */
function eventsOf(raw: unknown, runId: string): Event[] {
  if (!Array.isArray(raw)) return [];
  const out: Event[] = [];
  for (const item of raw) {
    const event = asRecord(item);
    if (!event || event.runId !== runId || typeof event.type !== "string") continue;
    const t = typeof event.t === "string" ? Date.parse(event.t) : Number.NaN;
    const seq = int(event.seq);
    if (!Number.isFinite(t) || seq === null) continue;
    out.push({
      seq,
      t,
      attemptId: token(event.attemptId),
      type: event.type,
      details: asRecord(event.details) ?? {},
    });
  }
  return out.sort((a, b) => a.seq - b.seq);
}

function rate(numerator: number, denominator: number): LivePilotRate {
  return { numerator, denominator, rate: denominator === 0 ? null : numerator / denominator };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function increment<K extends string>(counts: Record<K, number>, key: K): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

function zeroCounts<K extends string>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;
}

/* ------------------------------------------------------------- the join */

/**
 * One side's (server or browser) evidence for a turn, cut at the label's
 * as-of point. For a `chunk` boundary an event with a stream sequence is kept
 * when it is at or before that sequence; an event without one (VAD, capture)
 * is kept only when it precedes the turn's first later-sequence event on the
 * same clock. Joins and every outcome use only this bounded evidence, so a
 * later chunk can never score an earlier one.
 */
function boundedTurnEvents(turnEvents: Event[], label: LivePilotLabel): Event[] {
  const within = asOfBoundary(turnEvents, label);
  return turnEvents.filter(within);
}

/**
 * The label's as-of boundary on one side's clock, as a predicate. Derived
 * from that side's turn events: a sequenced event is inside when it is at or
 * before the as-of sequence; any other event — including one that is not the
 * turn's own, such as browser playback — only when it precedes the turn's
 * first later-sequence event. A `turn-end` boundary admits everything.
 */
function asOfBoundary(turnEvents: Event[], label: LivePilotLabel): (event: Event) => boolean {
  if (label.asOf.boundary === "turn-end") return () => true;
  const cutoff = label.asOf.sequence;
  let laterAt = Number.POSITIVE_INFINITY;
  for (const event of turnEvents) {
    const sequence = int(event.details.sequence);
    if (sequence !== null && sequence > cutoff && event.t < laterAt) laterAt = event.t;
  }
  return (event) => {
    const sequence = int(event.details.sequence);
    return sequence !== null ? sequence <= cutoff : event.t < laterAt;
  };
}

/**
 * How long after an interruption browser playback may start and still count
 * as that interruption's ECHO-01 evidence, at most. The interval also ends at
 * the next microphone reopen, turn opening or interruption, whichever is first.
 */
export const ECHO_PLAYBACK_WINDOW_MS = 30_000;

/** The end of an interruption's playback interval, on the browser clock. */
function interruptionIntervalEnd(interruption: Event, client: Event[]): number {
  let end = interruption.t + ECHO_PLAYBACK_WINDOW_MS;
  for (const event of client) {
    if (event === interruption || event.t < interruption.t || event.t >= end) continue;
    const closes =
      event.type === "mic.reopened" ||
      event.type === "tutor.interrupted" ||
      (event.type === "client.event" && event.details.kind === "vad.turnOpened" && event.attemptId !== interruption.attemptId);
    if (closes) end = event.t;
  }
  return end;
}

function isAbstention(diagnostics: Event): boolean {
  const acoustic = asRecord(diagnostics.details.acoustic);
  return (
    acoustic?.abstentionReason === "insufficient_reliable_evidence" ||
    acoustic?.evaluatorStatus === "abstained"
  );
}

function positionMatch(expected: LivePilotPosition, server: LivePilotPosition | null): LivePilotPositionMatch {
  if (!server) return "no-server-position";
  if (server.surah !== expected.surah || server.ayah !== expected.ayah) return "different-ayah";
  if (server.wordIndex === expected.wordIndex) return "exact";
  return server.wordIndex < expected.wordIndex ? "same-ayah-behind" : "same-ayah-ahead";
}

function sampleRow(label: LivePilotLabel, server: Event[], client: Event[], playbackStarts: Event[]): LivePilotSampleRow {
  const turn = label.attemptId;
  const chunkPrefix = `${turn}:`;
  const serverEvents = boundedTurnEvents(server.filter((event) => event.attemptId === turn), label);
  const clientTurnEvents = client.filter(
    (event) => event.attemptId !== null && (event.attemptId === turn || event.attemptId.startsWith(chunkPrefix)),
  );
  // One browser-side as-of boundary for everything read off the browser:
  // the turn's own events and the playback credited to its interruption.
  const withinClientAsOf = asOfBoundary(clientTurnEvents, label);
  const clientEvents = clientTurnEvents.filter(withinClientAsOf);
  // Joined only by evidence inside the boundary: a turn whose only records
  // come after the as-of chunk is excluded, not scored as "no interruption".
  const joinedServer = serverEvents.length > 0;
  const joinedClient = clientEvents.length > 0;

  const stageTimings = serverEvents.filter((event) => event.type === "live.stage-timing");
  const checkpoints = serverEvents.filter((event) => event.type === "position.checkpoint");
  const corrections = serverEvents.filter(
    (event) => event.type === "correction.decided" && event.details.eventType === "word-omitted",
  );
  const diagnostics = serverEvents.filter((event) => event.type === "attempt.diagnostics");

  const acknowledgementStatuses: Record<string, number> = {};
  for (const event of stageTimings) {
    const status = oneOf(event.details.acknowledgementStatus, ACK_STATUSES);
    if (status) increment(acknowledgementStatuses, status);
  }

  const interruptedWordIndex = corrections.length > 0 ? int(corrections[0].details.targetWordIndex) : null;
  const interrupted = corrections.length > 0;
  const abstained = !interrupted && diagnostics.some(isAbstention);
  const advanced =
    checkpoints.some((event) => event.details.quranStateMutation === "advance") ||
    diagnostics.some((event) => asRecord(event.details.decision)?.shouldAdvance === true);

  let systemOutcome: LivePilotSystemOutcome | null = null;
  if (joinedServer) {
    if (interrupted) {
      systemOutcome =
        label.truth === "omission" && interruptedWordIndex === label.wordIndex ? "interrupted-at-word" : "interrupted-elsewhere";
    } else {
      systemOutcome = abstained ? "abstained" : "no-interruption";
    }
  }

  const lastCheckpoint = checkpoints.at(-1);
  const serverPosition = lastCheckpoint ? position(lastCheckpoint.details) : null;

  const lastTiming = stageTimings.at(-1);
  const captureEndToDecision = asRecord(lastTiming?.details.captureEndToDecision);
  const interruptions = clientEvents.filter((event) => event.type === "tutor.interrupted");
  const firstInterruption = interruptions[0];
  const responseToCaptureClosedMs = num(firstInterruption?.details.responseToCaptureClosedMs);
  const intervalEnd = firstInterruption ? interruptionIntervalEnd(firstInterruption, client) : null;

  const kinds = new Set(
    clientEvents.filter((event) => event.type === "client.event").map((event) => token(event.details.kind)),
  );
  const interimSubmitted = clientEvents.some(
    (event) =>
      event.type === "attempt.lifecycle" &&
      event.details.stage === "submission.started" &&
      event.details.path === "interim",
  );

  const missingStages: LivePilotStage[] = [];
  if (joinedServer) {
    if (stageTimings.length === 0) missingStages.push("server.stage-timing");
    if (Object.keys(acknowledgementStatuses).length === 0) missingStages.push("server.acknowledgement");
    if (checkpoints.length === 0) missingStages.push("server.position-checkpoint");
  }
  if (!kinds.has("vad.turnOpened")) missingStages.push("client.vad-turn-opened");
  // Turn-end stages are only expected of a sample that runs to the turn end.
  if (label.asOf.boundary === "turn-end") {
    if (!kinds.has("vad.turnEnded") && interruptions.length === 0) missingStages.push("client.vad-turn-ended");
    if (!kinds.has("capture.turnSettled")) missingStages.push("client.capture-settled");
  }
  if (!interimSubmitted) missingStages.push("client.interim-submission");
  if (interrupted && interruptions.length === 0) missingStages.push("client.tutor-interrupted");
  if (firstInterruption) {
    const timed =
      num(firstInterruption.details.responseReceivedAtMs) !== null &&
      num(firstInterruption.details.captureClosedAtMs) !== null;
    if (!timed) missingStages.push("client.interruption-timing");
    if (!interrupted && joinedServer) missingStages.push("server.correction-decided");
  }

  return {
    labelId: label.labelId,
    sampleId: label.sampleId,
    attemptId: label.attemptId,
    truth: label.truth,
    labelWordIndex: label.wordIndex,
    labelSource: label.labelSource,
    asOf: label.asOf,
    joinedServer,
    joinedClient,
    systemOutcome,
    interruptedWordIndex,
    falseInterruption: joinedServer && label.truth === "correct" && interrupted,
    missedOmission: joinedServer && label.truth === "omission" && systemOutcome !== "interrupted-at-word",
    abstained,
    incorrectAdvance: joinedServer && label.truth === "omission" && advanced,
    expectedPosition: label.expectedPosition,
    serverPosition,
    positionMatch: positionMatch(label.expectedPosition, serverPosition),
    acknowledgementStatuses,
    serverTotalMs: num(lastTiming?.details.serverTotalMs),
    captureEndToDecisionMs: captureEndToDecision?.quality === "estimated" ? num(captureEndToDecision.ms) : null,
    responseToCaptureClosedMs,
    clientInterrupted: firstInterruption !== undefined,
    playbackDirective: corrections.some((event) => asRecord(event.details.playbackDirective) !== null),
    clientPlaybackAfterInterruption:
      intervalEnd !== null &&
      // Inside the matching interruption interval *and* the label's as-of
      // boundary: playback after the labelled chunk is not that chunk's echo.
      playbackStarts.some(
        (event) => event.t >= firstInterruption!.t && event.t < intervalEnd && withinClientAsOf(event),
      ),
    missingStages,
  };
}

/* --------------------------------------------------------------- inputs */

export type LivePilotEvidence = {
  /** A ledger export, a `/deactivate` response, or a staff evidence bundle. */
  server: unknown;
  /** A client log export (`{ runId, events }`), or a staff evidence bundle. */
  client?: unknown;
};

/**
 * The browser log: given explicitly, or the `client` part of a staff bundle.
 * A bare server ledger also has `events`, so it is never read as a browser log.
 */
function clientLogFrom(evidence: LivePilotEvidence): UnknownRecord | null {
  if (evidence.client !== undefined) {
    const explicit = asRecord(evidence.client);
    return explicit && Array.isArray(explicit.events) ? explicit : asRecord(explicit?.client);
  }
  return asRecord(asRecord(evidence.server)?.client);
}

/**
 * Builds the report. Returns null when the server evidence is not a ledger
 * export with a well-formed run ID, or when the labels name another run —
 * labels are never joined across runs.
 */
export function buildLivePilotReport(
  labelSet: LivePilotLabelSet,
  evidence: LivePilotEvidence,
  now: Date = new Date(),
): LivePilotReport | null {
  const ledger = asRecord(ledgerFromSavedFile(evidence.server));
  const runId = typeof ledger?.runId === "string" && isRunId(ledger.runId) ? ledger.runId : null;
  if (!runId || labelSet.runId !== runId) return null;
  const warnings: LivePilotWarning[] = [];

  const server = eventsOf(ledger?.events, runId);
  const clientLog = clientLogFrom(evidence);
  let client: Event[] = [];
  if (!clientLog) {
    warnings.push({ code: "client-log-missing", detail: "No browser log: client stages are reported missing." });
  } else if (clientLog.runId !== runId) {
    warnings.push({ code: "client-log-run-mismatch", detail: "The browser log names another run and was not joined." });
  } else {
    client = eventsOf(clientLog.events, runId);
  }

  // Playback events carry no turn ID; they are matched by time on the browser's own clock.
  const playbackStarts = client.filter((event) => event.type === "playback.started");
  const rows = labelSet.labels.map((label) => sampleRow(label, server, client, playbackStarts));
  const joined = rows.filter((row) => row.joinedServer);

  const confusion = Object.fromEntries(
    (["correct", "omission", "uncertain-other"] as const).map((truth) => [truth, zeroCounts(LIVE_PILOT_SYSTEM_OUTCOMES)]),
  ) as LivePilotReport["confusion"];
  for (const row of joined) if (row.systemOutcome) increment(confusion[row.truth], row.systemOutcome);

  const omission = joined.filter((row) => row.truth === "omission");
  const correct = joined.filter((row) => row.truth === "correct");
  const uncertain = joined.filter((row) => row.truth === "uncertain-other");
  const missed = omission.filter((row) => row.missedOmission);

  const byTruth = zeroCounts(["correct", "omission", "uncertain-other"] as const);
  for (const row of rows) increment(byTruth, row.truth);

  const positionCounts = zeroCounts(LIVE_PILOT_POSITION_MATCHES);
  for (const row of joined) increment(positionCounts, row.positionMatch);

  const missingStages = zeroCounts(LIVE_PILOT_STAGES);
  for (const row of joined) for (const stage of row.missingStages) increment(missingStages, stage);

  const acknowledgementStatuses: Record<string, number> = {};
  for (const row of joined) {
    for (const [status, count] of Object.entries(row.acknowledgementStatuses)) {
      acknowledgementStatuses[status] = (acknowledgementStatuses[status] ?? 0) + count;
    }
  }
  const clientStreamOpened: Record<string, number> = {};
  let clientStreamLost = 0;
  let clientInterimAbandoned = 0;
  for (const event of client) {
    if (event.type !== "client.event") continue;
    if (event.details.kind === "stream.opened") {
      const outcome = oneOf(event.details.outcome, STREAM_OPEN_OUTCOMES);
      if (outcome) increment(clientStreamOpened, outcome);
    } else if (event.details.kind === "stream.lost") clientStreamLost += 1;
    else if (event.details.kind === "interim.abandoned") clientInterimAbandoned += 1;
  }

  // ECHO-01 coverage: did the server name what to play for each interruption
  // it decided, and did the browser record app playback after it interrupted?
  const interruptedRows = joined.filter(
    (row) => row.systemOutcome === "interrupted-at-word" || row.systemOutcome === "interrupted-elsewhere",
  );
  const clientInterrupted = joined.filter((row) => row.clientInterrupted);

  const report: LivePilotReport = {
    schema: LIVE_PILOT_REPORT_SCHEMA,
    runId,
    generatedAt: now.toISOString(),
    labels: {
      accepted: labelSet.labels.length,
      rejected: labelSet.rejected.length,
      rejectedReasons: labelSet.rejected.reduce<Record<string, number>>((counts, rejection) => {
        for (const reason of rejection.reasons) counts[reason] = (counts[reason] ?? 0) + 1;
        return counts;
      }, {}),
    },
    samples: {
      total: rows.length,
      joinedServer: joined.length,
      joinedClient: rows.filter((row) => row.joinedClient).length,
      excludedNoServer: rows.length - joined.length,
      byTruth,
    },
    confusion,
    outcomes: {
      omissionRecall: rate(omission.length - missed.length, omission.length),
      missedOmission: rate(missed.length, omission.length),
      abstentionOnOmission: rate(missed.filter((row) => row.abstained).length, missed.length),
      falseInterruption: rate(correct.filter((row) => row.falseInterruption).length, correct.length),
      mislocatedInterruption: rate(
        omission.filter((row) => row.systemOutcome === "interrupted-elsewhere").length,
        omission.length,
      ),
      abstentionOnCorrect: rate(correct.filter((row) => row.abstained).length, correct.length),
      uncertainOther: {
        total: uncertain.length,
        interrupted: uncertain.filter((row) => row.systemOutcome === "interrupted-elsewhere").length,
        abstained: uncertain.filter((row) => row.abstained).length,
      },
    },
    safety: {
      incorrectAdvance: rate(omission.filter((row) => row.incorrectAdvance).length, omission.length),
    },
    position: {
      counts: positionCounts,
      exactMatch: rate(positionCounts.exact, joined.length),
    },
    coverage: {
      timing: {
        stageTiming: rate(joined.filter((row) => !row.missingStages.includes("server.stage-timing")).length, joined.length),
        captureEndToDecisionEstimated: rate(
          joined.filter((row) => row.captureEndToDecisionMs !== null).length,
          joined.length,
        ),
        interruptionTiming: rate(
          clientInterrupted.filter((row) => !row.missingStages.includes("client.interruption-timing")).length,
          clientInterrupted.length,
        ),
        medianServerTotalMs: median(joined.flatMap((row) => (row.serverTotalMs === null ? [] : [row.serverTotalMs]))),
        medianCaptureEndToDecisionMs: median(
          joined.flatMap((row) => (row.captureEndToDecisionMs === null ? [] : [row.captureEndToDecisionMs])),
        ),
        medianResponseToCaptureClosedMs: median(
          joined.flatMap((row) => (row.responseToCaptureClosedMs === null ? [] : [row.responseToCaptureClosedMs])),
        ),
      },
      stream: {
        samplesWithInterimChunks: rate(
          joined.filter((row) => !row.missingStages.includes("client.interim-submission")).length,
          joined.length,
        ),
        acknowledgementStatuses,
        clientStreamOpened,
        clientStreamLost,
        clientInterimAbandoned,
      },
      echo: {
        clientPlaybackIntervals: playbackStarts.length,
        serverInterruptions: interruptedRows.length,
        interruptionsWithPlaybackDirective: rate(
          interruptedRows.filter((row) => row.playbackDirective).length,
          interruptedRows.length,
        ),
        interruptionsWithClientPlaybackAfter: rate(
          clientInterrupted.filter((row) => row.clientPlaybackAfterInterruption).length,
          clientInterrupted.length,
        ),
      },
    },
    missingStages,
    warnings,
    rows,
  };

  if (report.samples.excludedNoServer > 0) {
    warnings.push({
      code: "labels-without-server-evidence",
      detail: `${report.samples.excludedNoServer} label(s) matched no server record for their turn and are excluded from every rate.`,
    });
  }
  if (labelSet.rejected.length > 0) {
    warnings.push({ code: "labels-rejected", detail: `${labelSet.rejected.length} label(s) failed validation and were not joined.` });
  }
  warnZeroDenominators(report, warnings);
  return report;
}

/** Every rate with a zero denominator is null and named here, never reported as 0 %. */
function warnZeroDenominators(report: LivePilotReport, warnings: LivePilotWarning[]): void {
  const rates: Array<[string, LivePilotRate]> = [
    ["outcomes.omissionRecall", report.outcomes.omissionRecall],
    ["outcomes.missedOmission", report.outcomes.missedOmission],
    ["outcomes.abstentionOnOmission", report.outcomes.abstentionOnOmission],
    ["outcomes.falseInterruption", report.outcomes.falseInterruption],
    ["outcomes.mislocatedInterruption", report.outcomes.mislocatedInterruption],
    ["outcomes.abstentionOnCorrect", report.outcomes.abstentionOnCorrect],
    ["safety.incorrectAdvance", report.safety.incorrectAdvance],
    ["position.exactMatch", report.position.exactMatch],
    ["coverage.timing.stageTiming", report.coverage.timing.stageTiming],
    ["coverage.timing.captureEndToDecisionEstimated", report.coverage.timing.captureEndToDecisionEstimated],
    ["coverage.timing.interruptionTiming", report.coverage.timing.interruptionTiming],
    ["coverage.stream.samplesWithInterimChunks", report.coverage.stream.samplesWithInterimChunks],
    ["coverage.echo.interruptionsWithPlaybackDirective", report.coverage.echo.interruptionsWithPlaybackDirective],
    ["coverage.echo.interruptionsWithClientPlaybackAfter", report.coverage.echo.interruptionsWithClientPlaybackAfter],
  ];
  for (const [name, value] of rates) {
    if (value.denominator === 0) {
      warnings.push({ code: "zero-denominator", detail: `${name}: denominator is 0; rate not computed.` });
    }
  }
}

/* ------------------------------------------------------------- markdown */

function pct(value: LivePilotRate): string {
  return value.rate === null
    ? `n/a (0 denominator)`
    : `${(value.rate * 100).toFixed(1)}% (${value.numerator}/${value.denominator})`;
}

export function renderLivePilotMarkdown(report: LivePilotReport): string {
  const lines: string[] = [];
  lines.push(`# Live word-position pilot report — ${report.runId}`);
  lines.push("");
  lines.push(`Generated ${report.generatedAt}. Report-only: nothing here changes the app.`);
  lines.push("");
  lines.push("## Samples");
  lines.push(`- Labels accepted: ${report.labels.accepted}; rejected: ${report.labels.rejected}`);
  lines.push(`- Joined to server: ${report.samples.joinedServer}/${report.samples.total}; joined to browser: ${report.samples.joinedClient}/${report.samples.total}`);
  lines.push(`- Excluded (no server record): ${report.samples.excludedNoServer}`);
  lines.push(`- By truth: correct ${report.samples.byTruth.correct}, omission ${report.samples.byTruth.omission}, uncertain/other ${report.samples.byTruth["uncertain-other"]}`);
  lines.push("");
  lines.push("## Omission confusion (joined samples)");
  lines.push("");
  lines.push(`| Truth | ${LIVE_PILOT_SYSTEM_OUTCOMES.join(" | ")} | Total |`);
  lines.push(`| --- | ${LIVE_PILOT_SYSTEM_OUTCOMES.map(() => "---:").join(" | ")} | ---: |`);
  for (const truth of ["omission", "correct", "uncertain-other"] as const) {
    const row = report.confusion[truth];
    const total = LIVE_PILOT_SYSTEM_OUTCOMES.reduce((sum, outcome) => sum + row[outcome], 0);
    lines.push(`| ${truth} | ${LIVE_PILOT_SYSTEM_OUTCOMES.map((outcome) => row[outcome]).join(" | ")} | ${total} |`);
  }
  lines.push("");
  lines.push("## Computed outcomes");
  lines.push(`- Omission recall: ${pct(report.outcomes.omissionRecall)}`);
  lines.push(`- Missed omission: ${pct(report.outcomes.missedOmission)} — abstentions among them: ${pct(report.outcomes.abstentionOnOmission)} (an abstention is a missed live interruption, not a pronunciation verdict)`);
  lines.push(`- False interruption (correct samples): ${pct(report.outcomes.falseInterruption)}`);
  lines.push(`- Interrupted at the wrong word (omission samples): ${pct(report.outcomes.mislocatedInterruption)}`);
  lines.push(`- Abstention on correct samples: ${pct(report.outcomes.abstentionOnCorrect)}`);
  lines.push(`- Uncertain/other (not scored): ${report.outcomes.uncertainOther.total} — interrupted ${report.outcomes.uncertainOther.interrupted}, abstained ${report.outcomes.uncertainOther.abstained}`);
  lines.push("");
  lines.push("## Safety");
  lines.push(`- Incorrect advance past a labelled omission: ${pct(report.safety.incorrectAdvance)}`);
  lines.push("");
  lines.push("## Position match at the as-of point");
  for (const match of LIVE_PILOT_POSITION_MATCHES) lines.push(`- ${match}: ${report.position.counts[match]}`);
  lines.push(`- Exact: ${pct(report.position.exactMatch)}`);
  lines.push("");
  lines.push("## Coverage");
  const { timing, stream, echo } = report.coverage;
  lines.push(`- Stage timing: ${pct(timing.stageTiming)}; capture-end→decision estimated: ${pct(timing.captureEndToDecisionEstimated)}; interruption timing: ${pct(timing.interruptionTiming)}`);
  lines.push(`- Median server total: ${timing.medianServerTotalMs ?? "n/a"} ms; median capture-end→decision: ${timing.medianCaptureEndToDecisionMs ?? "n/a"} ms; median response→capture closed: ${timing.medianResponseToCaptureClosedMs ?? "n/a"} ms`);
  lines.push(`- Samples with interim chunks: ${pct(stream.samplesWithInterimChunks)}`);
  lines.push(`- Acknowledgements: ${Object.entries(stream.acknowledgementStatuses).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}`);
  lines.push(`- Browser stream opens: ${Object.entries(stream.clientStreamOpened).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}; lost ${stream.clientStreamLost}; interim abandoned ${stream.clientInterimAbandoned}`);
  lines.push(`- ECHO-01: playback intervals ${echo.clientPlaybackIntervals}; interruptions ${echo.serverInterruptions}; with playback directive ${pct(echo.interruptionsWithPlaybackDirective)}; with browser playback after ${pct(echo.interruptionsWithClientPlaybackAfter)}`);
  lines.push("");
  lines.push("## Missing stages (joined samples)");
  for (const stage of LIVE_PILOT_STAGES) lines.push(`- ${stage}: ${report.missingStages[stage]}`);
  lines.push("");
  lines.push("## Warnings");
  if (report.warnings.length === 0) lines.push("- none");
  for (const warning of report.warnings) lines.push(`- ${warning.code}: ${warning.detail}`);
  lines.push("");
  return lines.join("\n");
}
