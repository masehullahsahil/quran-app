/**
 * Regression tests for the two Codex P2 findings on the live stage-timing
 * slice (PR #142):
 * 1. Client acknowledgement IDs (turnId, chunkId, streamId) are persisted
 *    into ledger records only when token-shaped.
 * 2. Staff ledger persistence is batched off the measured live response
 *    path, and deactivation still writes every event.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as persistence from "./ledgerPersistence";
import { LEDGER_DIR_ENV_VAR, finalLedgerFileName, liveLedgerFileName } from "./ledgerPersistence";
import {
  LIVE_LEDGER_FLUSH_DELAY_MS,
  activateValidationRun,
  deactivateValidationRun,
  flushPendingValidationLedgers,
  observeLiveRouterFailure,
  observeLiveRouterResult,
  pendingValidationLedgerFlushCount,
  resetValidationRunsForTests,
  safeClientId,
} from "./liveObservation";
import { createLiveStageTimer } from "./liveStageTiming";
import { createRunId } from "./validationRun";

const savedEnv = { ...process.env };
let dir = "";

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "ledger-batching-"));
  process.env = { ...savedEnv, LOG_LEVEL: "error", [LEDGER_DIR_ENV_VAR]: dir };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetValidationRunsForTests();
  process.env = { ...savedEnv };
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

function liveResponse(ids: { turnId: unknown; chunkId: unknown; streamId?: unknown }, sequence = 1) {
  return {
    acknowledgement: { status: "applied", turnId: ids.turnId, chunkId: ids.chunkId, sequence, appliedSequence: sequence },
    stream: { streamId: ids.streamId ?? "0f8e2c1a-3b4d-4e5f-8a9b-0c1d2e3f4a5b", tracker: { surah: 1, ayah: 2, expectedWordIndex: 2 } },
    recognitionStatus: "transcribed",
    event: { type: "word-omitted", surah: 1, ayah: 2, targetWordIndex: 3, heardThroughWordIndex: 4, evidence: "finalized-later-word" },
    recitation: { attemptScope: "ayah", reviewStatus: "available", verseFollowing: {} },
    tutor: null,
  };
}

function readEvents(file: string): Array<{ type: string; details: Record<string, unknown> }> {
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  return (parsed.events ?? parsed.ledger.events) as Array<{ type: string; details: Record<string, unknown> }>;
}

describe("client acknowledgement IDs are token-validated before persisting (Codex P2)", () => {
  it("accepts token-shaped IDs and rejects free text, Quran text, identity and overlong values", () => {
    expect(safeClientId("turn-1")).toBe("turn-1");
    expect(safeClientId("turn-1:chunk_2.a")).toBe("turn-1:chunk_2.a");
    expect(safeClientId("0f8e2c1a-3b4d-4e5f-8a9b-0c1d2e3f4a5b")).toBe("0f8e2c1a-3b4d-4e5f-8a9b-0c1d2e3f4a5b");
    for (const bad of ["Aisha Khan turn", "ٱلْحَمْدُ", "a@b.com", "x".repeat(81), "", 42, null, undefined]) {
      expect(safeClientId(bad)).toBeNull();
    }
  });

  it("drops non-token turnId, chunkId and streamId from every live ledger record", () => {
    const run = activateValidationRun(createRunId());
    observeLiveRouterResult(
      run,
      "recitation.ingestLiveAudio",
      liveResponse({ turnId: "learner Aisha Khan aisha@example.com", chunkId: "ٱلْحَمْدُ لِلَّهِ", streamId: "stream with spaces" }),
      { liveStages: createLiveStageTimer({ turnComplete: false }) },
    );
    const recorded = run.ledger.events.filter((event) => event.type !== "session.start");
    expect(recorded.map((event) => event.type).sort()).toEqual(
      ["attempt.diagnostics", "correction.decided", "live.stage-timing", "position.checkpoint"],
    );
    for (const event of recorded) {
      expect(event.details).not.toHaveProperty("turnId");
      expect(event.details).not.toHaveProperty("chunkId");
      expect(event.details).not.toHaveProperty("streamId");
      // The rest of the acknowledgement context is still recorded.
      expect(event.details).toMatchObject({ acknowledgementStatus: "applied", appliedSequence: 1, sequence: 1 });
    }
    const serialized = JSON.stringify(run.ledger.toJSON());
    for (const forbidden of ["Aisha", "aisha@example.com", "stream with spaces"]) {
      expect(serialized).not.toContain(forbidden);
    }
    expect(serialized).not.toMatch(/[؀-ۿ]/);
  });

  it("keeps token-shaped IDs on every live ledger record", () => {
    const run = activateValidationRun(createRunId());
    observeLiveRouterResult(
      run,
      "recitation.ingestLiveAudio",
      liveResponse({ turnId: "turn-7", chunkId: "turn-7:3" }),
      { liveStages: createLiveStageTimer({}) },
    );
    for (const event of run.ledger.events.filter((e) => e.type !== "session.start")) {
      expect(event.details).toMatchObject({
        turnId: "turn-7",
        chunkId: "turn-7:3",
        streamId: "0f8e2c1a-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
      });
    }
  });

  it("drops a non-token streamId from the startLive checkpoint", () => {
    const run = activateValidationRun(createRunId());
    observeLiveRouterResult(run, "recitation.startLive", {
      stream: { streamId: "my name is Aisha", tracker: { surah: 1, ayah: 1, expectedWordIndex: 1 } },
    });
    const [checkpoint] = run.ledger.eventsOfType("position.checkpoint");
    expect(checkpoint.details).not.toHaveProperty("streamId");
  });
});

describe("staff ledger persistence is batched off the live response path (Codex P2)", () => {
  it("does not write the live file synchronously while observing; one batched write follows", () => {
    vi.useFakeTimers();
    const runId = createRunId();
    const run = activateValidationRun(runId);
    const livePath = path.join(dir, runId, liveLedgerFileName(runId));
    // Activation (a staff endpoint) still writes immediately.
    expect(readEvents(livePath).map((e) => e.type)).toEqual(["session.start"]);

    const writes = vi.spyOn(persistence, "persistLiveLedger");
    for (let sequence = 1; sequence <= 5; sequence++) {
      observeLiveRouterResult(run, "recitation.ingestLiveAudio", liveResponse({ turnId: "turn-1", chunkId: `c-${sequence}` }, sequence), {
        liveStages: createLiveStageTimer({}),
      });
    }
    observeLiveRouterFailure(run, "recitation.ingestLiveAudio", { code: "BAD_GATEWAY" }, {
      liveStages: createLiveStageTimer({}),
    });
    // Nothing written on the observation path.
    expect(writes).not.toHaveBeenCalled();
    expect(readEvents(livePath).map((e) => e.type)).toEqual(["session.start"]);
    expect(pendingValidationLedgerFlushCount()).toBe(1);

    vi.advanceTimersByTime(LIVE_LEDGER_FLUSH_DELAY_MS);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(pendingValidationLedgerFlushCount()).toBe(0);
    const events = readEvents(livePath);
    expect(events).toHaveLength(run.ledger.events.length);
    expect(events.filter((e) => e.type === "live.stage-timing")).toHaveLength(6);
  });

  it("loses no events on deactivation: pending batch is flushed, final holds the full ledger", () => {
    vi.useFakeTimers();
    const runId = createRunId();
    const run = activateValidationRun(runId);
    observeLiveRouterResult(run, "recitation.ingestLiveAudio", liveResponse({ turnId: "turn-1", chunkId: "c-1" }), {
      liveStages: createLiveStageTimer({}),
    });
    expect(pendingValidationLedgerFlushCount()).toBe(1);
    const total = run.ledger.events.length;

    const removed = deactivateValidationRun(runId);
    expect(pendingValidationLedgerFlushCount()).toBe(0);
    const livePath = path.join(dir, runId, liveLedgerFileName(runId));
    const finalPath = path.join(dir, runId, finalLedgerFileName(runId));
    expect(readEvents(livePath)).toHaveLength(total);
    expect(readEvents(finalPath)).toHaveLength(total);
    expect(removed?.deactivationExport?.ledger.eventCount).toBe(total);

    // The cancelled timer never fires a stale extra write.
    const writes = vi.spyOn(persistence, "persistLiveLedger");
    vi.advanceTimersByTime(LIVE_LEDGER_FLUSH_DELAY_MS * 4);
    expect(writes).not.toHaveBeenCalled();
  });

  it("flushPendingValidationLedgers writes every pending run at once (exit path)", () => {
    vi.useFakeTimers();
    const a = activateValidationRun(createRunId());
    const b = activateValidationRun(createRunId());
    for (const run of [a, b]) {
      observeLiveRouterResult(run, "recitation.ingestLiveAudio", liveResponse({ turnId: "t", chunkId: "c" }), {
        liveStages: createLiveStageTimer({}),
      });
    }
    expect(flushPendingValidationLedgers()).toBe(2);
    for (const run of [a, b]) {
      expect(readEvents(path.join(dir, run.runId, liveLedgerFileName(run.runId)))).toHaveLength(run.ledger.events.length);
    }
  });

  it("schedules nothing when persistence is disabled", () => {
    process.env = { ...savedEnv, LOG_LEVEL: "error", [LEDGER_DIR_ENV_VAR]: "", QURAN_VALIDATION_STAFF_API: "" };
    const run = activateValidationRun(createRunId());
    observeLiveRouterResult(run, "recitation.ingestLiveAudio", liveResponse({ turnId: "t", chunkId: "c" }), {
      liveStages: createLiveStageTimer({}),
    });
    expect(pendingValidationLedgerFlushCount()).toBe(0);
    expect(existsSync(path.join(dir, run.runId))).toBe(false);
  });
});
