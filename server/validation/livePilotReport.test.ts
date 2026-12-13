import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LIVE_PILOT_LABELS_SCHEMA, parseLivePilotLabels, type LivePilotLabelSet } from "./livePilotLabels";
import { ECHO_PLAYBACK_WINDOW_MS, buildLivePilotReport, renderLivePilotMarkdown, type LivePilotReport } from "./livePilotReport";

const RUN_ID = "run_aaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER_RUN = "run_bbbbbbbbbbbbbbbbbbbbbbbb";
const ARABIC = "ٱلْحَمْدُ لِلَّهِ رَبِّ";
const NOW = new Date("2026-12-13T12:00:00.000Z");

/* ------------------------------------------------------------- fixtures */

type Ev = { seq: number; t: string; runId: string; attemptId: string | null; correlationId: string | null; type: string; details: Record<string, unknown> };

function builder(base: number) {
  let seq = 0;
  const events: Ev[] = [];
  const add = (type: string, attemptId: string | null, details: Record<string, unknown>, atMs: number, runId = RUN_ID) => {
    seq += 1;
    events.push({ seq, t: new Date(base + atMs).toISOString(), runId, attemptId, correlationId: null, type, details });
  };
  return { events, add };
}

const SERVER_BASE = Date.parse("2026-12-13T10:00:00.000Z");

function stageTiming(sequence: number, ack = "applied", extra: Record<string, unknown> = {}) {
  return {
    schema: "quran.validation.live-stages.v1",
    route: "live-interim",
    outcome: ack,
    acknowledgementStatus: ack,
    sequence,
    chunkId: `x:${sequence}`,
    streamId: "stream-1",
    serverTotalMs: 300 + sequence,
    captureEndToDecision: { ms: 500 + sequence, quality: "estimated", reason: null },
    ...extra,
  };
}

function checkpoint(sequence: number, wordIndex: number, extra: Record<string, unknown> = {}) {
  return { surah: 1, ayah: 2, wordIndex, source: "server", sequence, acknowledgementStatus: "applied", quranStateMutation: null, ...extra };
}

function correction(sequence: number, targetWordIndex: number, withDirective = true) {
  return {
    eventType: "word-omitted",
    surah: 1,
    ayah: 2,
    targetWordIndex,
    sequence,
    acknowledgementStatus: "applied",
    ...(withDirective ? { playbackDirective: { kind: "trusted-word-audio" } } : {}),
  };
}

/** A live turn's browser side: VAD, capture, interim submissions, optional interruption. */
function clientTurn(add: ReturnType<typeof builder>["add"], turn: string, at: number, opts: { interrupted?: boolean; timed?: boolean; vad?: boolean } = {}) {
  if (opts.vad !== false) add("client.event", turn, { kind: "vad.turnOpened", scope: "ayah" }, at);
  add("attempt.lifecycle", `${turn}:1`, { stage: "submission.started", path: "interim", sequence: 1 }, at + 100);
  add("attempt.lifecycle", `${turn}:1`, { stage: "submission.responded", path: "interim", sequence: 1 }, at + 400);
  if (opts.interrupted) {
    add("tutor.interrupted", turn, {
      source: "server-word-omitted",
      sequence: 2,
      ...(opts.timed === false ? {} : { responseReceivedAtMs: 1_000, captureClosedAtMs: 1_012, responseToCaptureClosedMs: 12 }),
    }, at + 900);
  } else if (opts.vad !== false) {
    add("client.event", turn, { kind: "vad.turnEnded", scope: "ayah", vadEndReason: "silence" }, at + 800);
  }
  add("client.event", turn, { kind: "capture.turnSettled", scope: "ayah", settledBy: "recorder-stop" }, at + 950);
}

function fixture() {
  const server = builder(SERVER_BASE);
  const client = builder(SERVER_BASE + 50);
  const s = server.add;
  const c = client.add;
  c("client.event", null, { kind: "stream.opened", outcome: "opened", streamId: "stream-1" }, 0);

  // A: omission at word 3, interrupted at word 3, browser interrupted + timed, playback after.
  s("live.stage-timing", "turn-A", stageTiming(1), 1_000);
  s("position.checkpoint", "turn-A", checkpoint(1, 3), 1_001);
  s("live.stage-timing", "turn-A", stageTiming(2), 1_400);
  s("position.checkpoint", "turn-A", checkpoint(2, 3), 1_401);
  s("correction.decided", "turn-A", correction(2, 3), 1_402);
  clientTurn(c, "turn-A", 1_000, { interrupted: true });
  c("playback.started", null, { playbackSource: "qari" }, 2_000);
  c("playback.ended", null, { playbackSource: "qari" }, 2_600);

  // B: omission at word 4, evaluator abstained, no interruption.
  s("live.stage-timing", "turn-B", stageTiming(3), 3_000);
  s("position.checkpoint", "turn-B", checkpoint(3, 4), 3_001);
  s("attempt.diagnostics", "turn-B", { route: "live", acoustic: { evaluatorStatus: "abstained", abstentionReason: "insufficient_reliable_evidence" }, decision: { shouldAdvance: false } }, 3_002);
  clientTurn(c, "turn-B", 3_000);

  // C: omission at word 5, interrupted at word 6; no playback directive.
  s("live.stage-timing", "turn-C", stageTiming(4, "applied", { captureEndToDecision: { ms: null, quality: "unavailable", reason: "negative-skew" } }), 5_000);
  s("position.checkpoint", "turn-C", checkpoint(4, 6), 5_001);
  s("correction.decided", "turn-C", correction(4, 6, false), 5_002);
  clientTurn(c, "turn-C", 5_000, { interrupted: true, timed: false });

  // D: omission at word 2, no interruption, the server advanced (incorrect advance).
  s("live.stage-timing", "turn-D", stageTiming(5, "duplicate"), 7_000);
  s("position.checkpoint", "turn-D", { surah: 1, ayah: 3, wordIndex: 1, source: "server", sequence: 5, quranStateMutation: "advance" }, 7_001);
  clientTurn(c, "turn-D", 7_000, { vad: false });

  // E: correct, but interrupted at word 2 (false interruption).
  s("live.stage-timing", "turn-E", stageTiming(6), 9_000);
  s("position.checkpoint", "turn-E", checkpoint(6, 2), 9_001);
  s("correction.decided", "turn-E", correction(6, 2), 9_002);
  clientTurn(c, "turn-E", 9_000, { interrupted: true });

  // F: correct, no interruption, server behind the expected position.
  s("live.stage-timing", "turn-F", stageTiming(7), 11_000);
  s("position.checkpoint", "turn-F", checkpoint(7, 2), 11_001);
  clientTurn(c, "turn-F", 11_000);

  // G: uncertain/other, abstained; no checkpoint at all.
  s("live.stage-timing", "turn-G", stageTiming(8, "lost-stream"), 13_000);
  s("attempt.diagnostics", "turn-G", { route: "live", acoustic: { evaluatorStatus: "abstained" }, decision: {} }, 13_002);
  c("client.event", null, { kind: "stream.lost", streamId: "stream-1", sequence: 8 }, 13_100);

  // Another run's events for turn-A must never join.
  s("correction.decided", "turn-F", correction(7, 2), 11_500, OTHER_RUN);

  return {
    server: { runId: RUN_ID, deactivated: true, ledger: { runId: RUN_ID, events: server.events } },
    client: { runId: RUN_ID, events: client.events },
  };
}

function lbl(id: string, attemptId: string, truth: string, wordIndex: number | null, expectedWordIndex: number, extra: Record<string, unknown> = {}) {
  return {
    labelId: `lbl-${id}`,
    sampleId: `step-${id}`,
    attemptId,
    truth,
    ...(wordIndex === null ? {} : { wordIndex }),
    labelSource: "scripted-protocol",
    asOf: { boundary: "turn-end" },
    expectedPosition: { surah: 1, ayah: 2, wordIndex: expectedWordIndex },
    ...extra,
  };
}

function labels(raw: unknown[], runId = RUN_ID): LivePilotLabelSet {
  const result = parseLivePilotLabels({ schema: LIVE_PILOT_LABELS_SCHEMA, runId, labels: raw });
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

const FULL_LABELS = [
  lbl("A", "turn-A", "omission", 3, 3),
  lbl("B", "turn-B", "omission", 4, 4),
  lbl("C", "turn-C", "omission", 5, 5),
  lbl("D", "turn-D", "omission", 2, 2),
  lbl("E", "turn-E", "correct", null, 2),
  lbl("F", "turn-F", "correct", null, 4),
  lbl("G", "turn-G", "uncertain-other", null, 7),
  lbl("H", "turn-missing", "omission", 1, 1),
];

function fullReport(): LivePilotReport {
  const evidence = fixture();
  const report = buildLivePilotReport(labels(FULL_LABELS), { server: evidence.server, client: evidence.client }, NOW);
  if (!report) throw new Error("no report");
  return report;
}

/* ---------------------------------------------------------------- tests */

describe("joins", () => {
  it("joins each label to its turn's server and browser evidence, and excludes unjoined labels", () => {
    const report = fullReport();
    const row = (id: string) => report.rows.find((entry) => entry.labelId === `lbl-${id}`)!;
    expect(report.samples).toEqual({
      total: 8,
      joinedServer: 7,
      joinedClient: 6,
      excludedNoServer: 1,
      byTruth: { correct: 2, omission: 5, "uncertain-other": 1 },
    });
    expect(row("H")).toMatchObject({ joinedServer: false, joinedClient: false, systemOutcome: null, missedOmission: false });
    expect(row("A")).toMatchObject({
      systemOutcome: "interrupted-at-word",
      interruptedWordIndex: 3,
      clientInterrupted: true,
      playbackDirective: true,
      clientPlaybackAfterInterruption: true,
      responseToCaptureClosedMs: 12,
      acknowledgementStatuses: { applied: 2 },
      serverTotalMs: 302,
      captureEndToDecisionMs: 502,
      missingStages: [],
    });
    // Another run's correction for turn-F is never joined.
    expect(row("F").systemOutcome).toBe("no-interruption");
    expect(report.warnings).toContainEqual(expect.objectContaining({ code: "labels-without-server-evidence" }));
  });

  it("reads the browser log from the bundle itself", () => {
    const evidence = fixture();
    const bundle = { schemaVersion: 1, runId: RUN_ID, client: evidence.client, server: evidence.server };
    const report = buildLivePilotReport(labels(FULL_LABELS), { server: bundle }, NOW)!;
    expect(report.samples.joinedClient).toBe(6);
  });

  it("never joins labels or a browser log from another run", () => {
    const evidence = fixture();
    expect(buildLivePilotReport(labels(FULL_LABELS, OTHER_RUN), evidence, NOW)).toBeNull();
    const report = buildLivePilotReport(labels(FULL_LABELS), { server: evidence.server, client: { ...evidence.client, runId: OTHER_RUN } }, NOW)!;
    expect(report.samples.joinedClient).toBe(0);
    expect(report.warnings).toContainEqual(expect.objectContaining({ code: "client-log-run-mismatch" }));
  });

  it("applies a chunk as-of boundary to server and browser evidence", () => {
    const evidence = fixture();
    const report = buildLivePilotReport(
      labels([lbl("A1", "turn-A", "omission", 3, 3, { asOf: { boundary: "chunk", sequence: 1 } })]),
      evidence,
      NOW,
    )!;
    const [row] = report.rows;
    // The interruption came at sequence 2: as of sequence 1 it had not happened yet.
    expect(row).toMatchObject({
      systemOutcome: "no-interruption",
      missedOmission: true,
      clientInterrupted: false,
      acknowledgementStatuses: { applied: 1 },
      serverTotalMs: 301,
      serverPosition: { surah: 1, ayah: 2, wordIndex: 3 },
      positionMatch: "exact",
    });
  });
});

describe("confusion and computed outcomes", () => {
  it("counts truth × system outcome over joined samples only", () => {
    expect(fullReport().confusion).toEqual({
      omission: { "interrupted-at-word": 1, "interrupted-elsewhere": 1, abstained: 1, "no-interruption": 1 },
      correct: { "interrupted-at-word": 0, "interrupted-elsewhere": 1, abstained: 0, "no-interruption": 1 },
      "uncertain-other": { "interrupted-at-word": 0, "interrupted-elsewhere": 0, abstained: 1, "no-interruption": 0 },
    });
  });

  it("computes recall, misses (abstention included), false and mislocated interruptions with their denominators", () => {
    const { outcomes, safety } = fullReport();
    expect(outcomes.omissionRecall).toEqual({ numerator: 1, denominator: 4, rate: 0.25 });
    expect(outcomes.missedOmission).toEqual({ numerator: 3, denominator: 4, rate: 0.75 });
    // The abstention is a missed live interruption AND still an abstention.
    expect(outcomes.abstentionOnOmission).toEqual({ numerator: 1, denominator: 3, rate: 1 / 3 });
    expect(outcomes.falseInterruption).toEqual({ numerator: 1, denominator: 2, rate: 0.5 });
    expect(outcomes.mislocatedInterruption).toEqual({ numerator: 1, denominator: 4, rate: 0.25 });
    expect(outcomes.abstentionOnCorrect).toEqual({ numerator: 0, denominator: 2, rate: 0 });
    expect(outcomes.uncertainOther).toEqual({ total: 1, interrupted: 0, abstained: 1 });
    // Incorrect advance is its own safety outcome, not folded into misses.
    expect(safety.incorrectAdvance).toEqual({ numerator: 1, denominator: 4, rate: 0.25 });
  });

  it("an abstention is never reported as a pronunciation verdict", () => {
    const report = fullReport();
    const row = report.rows.find((entry) => entry.labelId === "lbl-B")!;
    expect(row).toMatchObject({ systemOutcome: "abstained", abstained: true, missedOmission: true, falseInterruption: false });
    expect(JSON.stringify(report)).not.toMatch(/mispronounc|pronunciation(Error|Verdict)|incorrectRecitation/i);
  });
});

describe("position and coverage", () => {
  it("categorises the server position at the as-of point", () => {
    const { position } = fullReport();
    expect(position.counts).toEqual({
      exact: 3,
      "same-ayah-behind": 1,
      "same-ayah-ahead": 1,
      "different-ayah": 1,
      "no-server-position": 1,
    });
    expect(position.counts.exact + position.counts["same-ayah-behind"] + position.counts["same-ayah-ahead"] + position.counts["different-ayah"] + position.counts["no-server-position"]).toBe(7);
    expect(position.exactMatch).toEqual({ numerator: 3, denominator: 7, rate: 3 / 7 });
  });

  it("reports timing, stream and ECHO coverage", () => {
    const { coverage } = fullReport();
    expect(coverage.timing.stageTiming).toEqual({ numerator: 7, denominator: 7, rate: 1 });
    expect(coverage.timing.captureEndToDecisionEstimated).toEqual({ numerator: 6, denominator: 7, rate: 6 / 7 });
    expect(coverage.timing.interruptionTiming).toEqual({ numerator: 2, denominator: 3, rate: 2 / 3 });
    expect(coverage.timing.medianResponseToCaptureClosedMs).toBe(12);
    expect(coverage.stream.samplesWithInterimChunks).toEqual({ numerator: 6, denominator: 7, rate: 6 / 7 });
    expect(coverage.stream.acknowledgementStatuses).toEqual({ applied: 6, duplicate: 1, "lost-stream": 1 });
    expect(coverage.stream.clientStreamOpened).toEqual({ opened: 1 });
    expect(coverage.stream.clientStreamLost).toBe(1);
    expect(coverage.echo.clientPlaybackIntervals).toBe(1);
    expect(coverage.echo.serverInterruptions).toBe(3);
    expect(coverage.echo.interruptionsWithPlaybackDirective).toEqual({ numerator: 2, denominator: 3, rate: 2 / 3 });
    // Only turn-A's interruption was followed by browser playback (same clock).
    expect(coverage.echo.interruptionsWithClientPlaybackAfter).toEqual({ numerator: 1, denominator: 3, rate: 1 / 3 });
  });

  it("counts missing stages per joined sample", () => {
    const report = fullReport();
    expect(report.missingStages).toEqual({
      "server.stage-timing": 0,
      "server.acknowledgement": 0,
      "server.position-checkpoint": 1,
      "client.vad-turn-opened": 2,
      "client.vad-turn-ended": 2,
      "client.capture-settled": 1,
      "client.interim-submission": 1,
      "client.tutor-interrupted": 0,
      "client.interruption-timing": 1,
      "server.correction-decided": 0,
    });
    expect(report.rows.find((entry) => entry.labelId === "lbl-G")!.missingStages).toEqual([
      "server.position-checkpoint",
      "client.vad-turn-opened",
      "client.vad-turn-ended",
      "client.capture-settled",
      "client.interim-submission",
    ]);
  });

  it("flags a browser interruption the server never decided", () => {
    const evidence = fixture();
    evidence.server.ledger.events = evidence.server.ledger.events.filter(
      (event) => !(event.type === "correction.decided" && event.attemptId === "turn-E"),
    );
    const report = buildLivePilotReport(labels([lbl("E", "turn-E", "correct", null, 2)]), evidence, NOW)!;
    expect(report.rows[0].missingStages).toContain("server.correction-decided");
    expect(report.rows[0].falseInterruption).toBe(false);
  });
});

describe("zero denominators", () => {
  it("reports null rates with a named warning, never 0 % or NaN", () => {
    const evidence = fixture();
    const report = buildLivePilotReport(labels([lbl("F", "turn-F", "correct", null, 2)]), evidence, NOW)!;
    expect(report.outcomes.omissionRecall).toEqual({ numerator: 0, denominator: 0, rate: null });
    expect(report.outcomes.missedOmission.rate).toBeNull();
    expect(report.safety.incorrectAdvance.rate).toBeNull();
    expect(report.coverage.timing.interruptionTiming.rate).toBeNull();
    const zero = report.warnings.filter((warning) => warning.code === "zero-denominator").map((warning) => warning.detail);
    expect(zero).toEqual(expect.arrayContaining([
      expect.stringContaining("outcomes.omissionRecall"),
      expect.stringContaining("safety.incorrectAdvance"),
      expect.stringContaining("coverage.echo.interruptionsWithPlaybackDirective"),
    ]));
    expect(zero.some((detail) => detail.includes("outcomes.falseInterruption"))).toBe(false);
    expect(JSON.stringify(report)).not.toContain("NaN");
    expect(renderLivePilotMarkdown(report)).toContain("Omission recall: n/a (0 denominator)");
  });

  it("handles a run with no labels and no browser log", () => {
    const evidence = fixture();
    const report = buildLivePilotReport(labels([]), { server: evidence.server.ledger }, NOW)!;
    expect(report.samples.total).toBe(0);
    expect(report.warnings).toContainEqual(expect.objectContaining({ code: "client-log-missing" }));
    expect(report.warnings.filter((warning) => warning.code === "zero-denominator")).toHaveLength(14);
    expect(renderLivePilotMarkdown(report)).toContain("# Live word-position pilot report");
  });

  it("counts rejected labels without joining them", () => {
    const evidence = fixture();
    const report = buildLivePilotReport(
      labels([lbl("A", "turn-A", "omission", 3, 3), { ...lbl("X", "turn-B", "omission", 4, 4), transcript: "x" }]),
      evidence,
      NOW,
    )!;
    expect(report.labels).toEqual({ accepted: 1, rejected: 1, rejectedReasons: { "unknown-field": 1 } });
    expect(report.warnings).toContainEqual(expect.objectContaining({ code: "labels-rejected" }));
  });
});

describe("privacy", () => {
  it("never serialises audio, transcripts, Quran text, secrets, identity or hashes from the evidence", () => {
    const evidence = fixture();
    const poison = {
      targetArabic: ARABIC,
      transcript: "alhamdu lillahi rabbil",
      audioBase64: "UklGRiQAAABXQVZF",
      audioHash: "sha256:deadbeef",
      apiKey: "sk-secret-123",
      email: "learner@example.com",
    };
    for (const event of [...evidence.server.ledger.events, ...evidence.client.events]) Object.assign(event.details, poison);
    evidence.server.ledger.events.push({
      seq: 999, t: new Date(SERVER_BASE + 20_000).toISOString(), runId: RUN_ID, attemptId: `turn ${ARABIC}`,
      correlationId: null, type: "correction.decided", details: { eventType: "word-omitted", targetWordIndex: 1, ...poison },
    });
    const report = buildLivePilotReport(labels(FULL_LABELS), evidence, NOW)!;
    const serialised = JSON.stringify(report) + renderLivePilotMarkdown(report);
    for (const leaked of [ARABIC, "رَبِّ", "alhamdu", "UklGRi", "sha256", "deadbeef", "sk-secret", "learner@example.com"]) {
      expect(serialised).not.toContain(leaked);
    }
    expect(serialised).not.toMatch(/transcript|audioBase64|audioHash|apiKey|targetArabic/);
    // The computation itself is unchanged by the extra fields.
    expect(report.outcomes.omissionRecall).toEqual(fullReport().outcomes.omissionRecall);
  });

  it("does not mutate its inputs", () => {
    const evidence = fixture();
    const set = labels(FULL_LABELS);
    const before = JSON.stringify({ evidence, set });
    buildLivePilotReport(set, evidence, NOW);
    expect(JSON.stringify({ evidence, set })).toBe(before);
  });
});

describe("ordinary sessions", () => {
  it("produce no report: evidence without a validation run is not a ledger", () => {
    const set = labels([lbl("A", "turn-A", "omission", 3, 3)]);
    expect(buildLivePilotReport(set, { server: null }, NOW)).toBeNull();
    expect(buildLivePilotReport(set, { server: { events: [] } }, NOW)).toBeNull();
    expect(buildLivePilotReport(set, { server: { runId: "not-a-run", events: [] } }, NOW)).toBeNull();
  });

  it("are untouched: nothing in the app or the server request path imports the pilot report", () => {
    const root = path.resolve(__dirname, "../..");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name.startsWith(".")) continue;
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && !/livePilot(Labels|Report)\.ts$/.test(name)) {
          if (/livePilot(Labels|Report)/.test(readFileSync(full, "utf8"))) offenders.push(path.relative(root, full));
        }
      }
    };
    for (const dir of ["client/src", "server", "shared"]) walk(path.join(root, dir));
    expect(offenders).toEqual([]);
  });
});

describe("chunk as-of cutoff on joins (Codex P2)", () => {
  function run(build: (s: ReturnType<typeof builder>["add"], c: ReturnType<typeof builder>["add"]) => void) {
    const server = builder(SERVER_BASE);
    const client = builder(SERVER_BASE + 50);
    build(server.add, client.add);
    return {
      server: { runId: RUN_ID, ledger: { runId: RUN_ID, events: server.events } },
      client: { runId: RUN_ID, events: client.events },
    };
  }
  const chunkLabel = (sequence: number) =>
    lbl("K", "turn-K", "omission", 3, 3, { asOf: { boundary: "chunk", sequence } });

  it("does not join a turn whose only evidence comes after the as-of chunk", () => {
    const evidence = run((s, c) => {
      s("live.stage-timing", "turn-K", stageTiming(3), 1_000);
      s("correction.decided", "turn-K", correction(3, 3), 1_001);
      c("attempt.lifecycle", "turn-K:3", { stage: "submission.started", path: "interim", sequence: 3 }, 900);
      c("tutor.interrupted", "turn-K", { sequence: 3, responseReceivedAtMs: 1, captureClosedAtMs: 2 }, 1_100);
      c("client.event", "turn-K", { kind: "capture.turnSettled", settledBy: "recorder-stop" }, 1_200);
    });
    const report = buildLivePilotReport(labels([chunkLabel(1)]), evidence, NOW)!;
    expect(report.rows[0]).toMatchObject({ joinedServer: false, joinedClient: false, systemOutcome: null, missedOmission: false });
    expect(report.samples.excludedNoServer).toBe(1);
    expect(report.outcomes.missedOmission).toEqual({ numerator: 0, denominator: 0, rate: null });
    // The same evidence scores a label whose boundary includes it.
    const later = buildLivePilotReport(labels([chunkLabel(3)]), evidence, NOW)!;
    expect(later.rows[0]).toMatchObject({ joinedServer: true, systemOutcome: "interrupted-at-word" });
  });

  it("drops sequence-less evidence recorded after a later chunk", () => {
    const evidence = run((s, c) => {
      s("live.stage-timing", "turn-K", stageTiming(1), 1_000);
      s("position.checkpoint", "turn-K", checkpoint(1, 3), 1_001);
      s("live.stage-timing", "turn-K", stageTiming(2), 2_000);
      // No sequence, and after chunk 2: not evidence as of chunk 1.
      s("attempt.diagnostics", "turn-K", { route: "live", acoustic: { evaluatorStatus: "abstained" }, decision: { shouldAdvance: true } }, 2_500);
      c("client.event", "turn-K", { kind: "vad.turnOpened", scope: "ayah" }, 500);
      c("attempt.lifecycle", "turn-K:1", { stage: "submission.started", path: "interim", sequence: 1 }, 900);
      c("attempt.lifecycle", "turn-K:2", { stage: "submission.started", path: "interim", sequence: 2 }, 1_900);
      c("client.event", "turn-K", { kind: "vad.turnEnded", vadEndReason: "silence" }, 2_400);
      c("client.event", "turn-K", { kind: "capture.turnSettled", settledBy: "recorder-stop" }, 2_450);
    });
    const [row] = buildLivePilotReport(labels([chunkLabel(1)]), evidence, NOW)!.rows;
    expect(row).toMatchObject({
      joinedServer: true,
      joinedClient: true,
      systemOutcome: "no-interruption",
      abstained: false,
      incorrectAdvance: false,
      acknowledgementStatuses: { applied: 1 },
      serverTotalMs: 301,
    });
    // VAD opened before chunk 1 is kept; turn-end stages are not expected of a chunk sample.
    expect(row.missingStages).toEqual([]);

    const [whole] = buildLivePilotReport(labels([lbl("W", "turn-K", "omission", 3, 3)]), evidence, NOW)!.rows;
    expect(whole).toMatchObject({ systemOutcome: "abstained", incorrectAdvance: true, acknowledgementStatuses: { applied: 2 } });
  });
});

describe("ECHO playback bounded to its interruption (Codex P2)", () => {
  function echoRun(extra: (c: ReturnType<typeof builder>["add"]) => void) {
    const server = builder(SERVER_BASE);
    const client = builder(SERVER_BASE + 50);
    for (const [turn, at] of [["turn-P", 1_000], ["turn-Q", 10_000]] as const) {
      server.add("live.stage-timing", turn, stageTiming(1), at);
      server.add("correction.decided", turn, correction(1, 3), at + 1);
      client.add("client.event", turn, { kind: "vad.turnOpened", scope: "ayah" }, at - 500);
      client.add("tutor.interrupted", turn, { sequence: 1, responseReceivedAtMs: 1, captureClosedAtMs: 2 }, at + 100);
    }
    extra(client.add);
    return {
      server: { runId: RUN_ID, ledger: { runId: RUN_ID, events: server.events } },
      client: { runId: RUN_ID, events: client.events },
    };
  }
  const echoLabels = () => labels([lbl("P", "turn-P", "omission", 3, 3), lbl("Q", "turn-Q", "omission", 3, 3)]);
  const credited = (report: LivePilotReport) =>
    report.rows.filter((row) => row.clientPlaybackAfterInterruption).map((row) => row.attemptId);

  it("credits playback only to the interruption whose interval it starts in", () => {
    // One playback, after turn-Q's interruption: it belongs to Q, not to P.
    const report = buildLivePilotReport(echoLabels(), echoRun((c) => {
      c("playback.started", null, { playbackSource: "qari" }, 10_400);
    }), NOW)!;
    expect(credited(report)).toEqual(["turn-Q"]);
    expect(report.coverage.echo.interruptionsWithClientPlaybackAfter).toEqual({ numerator: 1, denominator: 2, rate: 0.5 });
  });

  it("ends the interval at the microphone reopening", () => {
    const report = buildLivePilotReport(echoLabels(), echoRun((c) => {
      c("mic.reopened", null, { scope: "word" }, 1_300);
      c("playback.started", null, { playbackSource: "tutor" }, 1_600);
    }), NOW)!;
    expect(credited(report)).toEqual([]);
  });

  it("caps the interval when nothing else closes it", () => {
    const server = builder(SERVER_BASE);
    const client = builder(SERVER_BASE + 50);
    server.add("live.stage-timing", "turn-P", stageTiming(1), 1_000);
    server.add("correction.decided", "turn-P", correction(1, 3), 1_001);
    client.add("tutor.interrupted", "turn-P", { sequence: 1 }, 1_100);
    client.add("playback.started", null, { playbackSource: "qari" }, 1_100 + ECHO_PLAYBACK_WINDOW_MS + 1);
    const evidence = { server: { runId: RUN_ID, ledger: { runId: RUN_ID, events: server.events } }, client: { runId: RUN_ID, events: client.events } };
    const report = buildLivePilotReport(labels([lbl("P", "turn-P", "omission", 3, 3)]), evidence, NOW)!;
    expect(report.rows[0].clientPlaybackAfterInterruption).toBe(false);
  });

  it("still credits playback inside the interval", () => {
    const report = buildLivePilotReport(echoLabels(), echoRun((c) => {
      c("playback.started", null, { playbackSource: "qari" }, 1_500);
      c("mic.reopened", null, { scope: "word" }, 2_500);
    }), NOW)!;
    expect(credited(report)).toEqual(["turn-P"]);
  });

  it("caps chunk-label playback at the as-of client boundary, inside the interruption window", () => {
    const server = builder(SERVER_BASE);
    const client = builder(SERVER_BASE + 50);
    server.add("live.stage-timing", "turn-K", stageTiming(1), 1_000);
    server.add("correction.decided", "turn-K", correction(1, 3), 1_001);
    client.add("client.event", "turn-K", { kind: "vad.turnOpened", scope: "ayah" }, 500);
    client.add("attempt.lifecycle", "turn-K:1", { stage: "submission.started", path: "interim", sequence: 1 }, 900);
    client.add("tutor.interrupted", "turn-K", { sequence: 1, responseReceivedAtMs: 1, captureClosedAtMs: 2 }, 1_100);
    // The next chunk is the as-of cutoff for a label at chunk 1…
    client.add("attempt.lifecycle", "turn-K:2", { stage: "submission.started", path: "interim", sequence: 2 }, 1_900);
    // …and playback starts after it, still well inside the interruption window
    // (nothing reopened the microphone or interrupted again).
    client.add("playback.started", null, { playbackSource: "qari" }, 2_200);
    const evidence = {
      server: { runId: RUN_ID, ledger: { runId: RUN_ID, events: server.events } },
      client: { runId: RUN_ID, events: client.events },
    };
    expect(2_200 - 1_100).toBeLessThan(ECHO_PLAYBACK_WINDOW_MS);

    const chunk = buildLivePilotReport(
      labels([lbl("K", "turn-K", "omission", 3, 3, { asOf: { boundary: "chunk", sequence: 1 } })]), evidence, NOW,
    )!;
    expect(chunk.rows[0]).toMatchObject({ clientInterrupted: true, clientPlaybackAfterInterruption: false });
    expect(chunk.coverage.echo.interruptionsWithClientPlaybackAfter).toEqual({ numerator: 0, denominator: 1, rate: 0 });

    // A label whose boundary includes that playback still credits it.
    const later = buildLivePilotReport(
      labels([lbl("K", "turn-K", "omission", 3, 3, { asOf: { boundary: "chunk", sequence: 2 } })]), evidence, NOW,
    )!;
    expect(later.rows[0].clientPlaybackAfterInterruption).toBe(true);
    const whole = buildLivePilotReport(labels([lbl("W", "turn-K", "omission", 3, 3)]), evidence, NOW)!;
    expect(whole.rows[0].clientPlaybackAfterInterruption).toBe(true);
  });
});
