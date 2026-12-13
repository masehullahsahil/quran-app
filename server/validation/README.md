# Validation instrumentation

Additive-only instrumentation for the real-device validation plan. This module
**observes**; it never changes Quran correctness algorithms, alignment rules,
advancement rules, correction semantics, scoring, tajweed, or trusted-audio
policy.

## Modules

- `validationRun.ts` — run/attempt ID generation, build/version capture,
  append-only `ValidationLedger`, payload sanitization, timing analysis,
  ECHO-01 playback-leak computation, safety/blocker outcomes, verdict, JSON
  export, and markdown report rendering (with provisional pilot targets).
- `attemptRecorder.ts` — records one evaluated recitation attempt into a
  ledger from a structural pipeline summary. Shared by
  `scripts/validate-real-recitation.ts` and the integration tests.
- `liveObservation.ts` — active validation-run registry plus the guarded
  observation of live-router responses (`recitation.startLive`,
  `recitation.ingestLiveAudio`): run activation/deactivation/export,
  run-ID/correlation-ID extraction from the request context, and the
  structural checkpoint/correction/playback-directive recording used by the
  `observedLiveProcedure` middleware in `server/recitationRouter.ts`.
- `index.ts` — re-exports.

## Observation points currently wired

1. **Offline harness** (`scripts/validate-real-recitation.ts`): drives the
   real server pipeline (alignment → verse following → teacher decision) and
   records `session.start`, `device.metadata`, `position.checkpoint` (from the
   server pipeline's verse-following output, `source: "harness"`),
   `correction.decided`, `attempt.completed`, plus safety outcomes. Writes the
   ledger JSON and markdown report to disk.
2. **Client validation log** (`client/src/lib/validationCapture.ts`): collects
   device/browser/network/environment metadata and records client-side events
   (`playback.started`/`playback.ended`, `mic.reopened`). Position checkpoints
   are copied verbatim from server stream snapshots (`source:
   "server-response"`) — the client never claims a Quran position of its own.
   Inert in production; opt in via `?validation=1` or the
   `quran.validationMode` localStorage flag.

## Production wiring (connected)

Live-router observation is wired in `server/recitationRouter.ts` via the
`observedLiveProcedure` middleware, which wraps `recitation.startLive` and
`recitation.ingestLiveAudio`. The observation points, implemented in
`server/validation/liveObservation.ts`:

- `recitation.startLive` response — records `position.checkpoint` with the
  initial server-held position from the returned stream snapshot
  (`source: "server"`, `evidenceSource: "none"`, `audioDerived: false`).
- `recitation.ingestLiveAudio` response — records `position.checkpoint` from
  the response's stream snapshot tracker (`evidenceSource: "learner-audio"`,
  `audioDerived: true` only when this response actually transcribed audio);
  records `correction.decided` when the response carries a confirmed
  `word-omitted` event on an **applied** input (exact surah/ayah/word index,
  evidence kind, and heard-through index — word indexes only, no Quran text,
  no transcripts); attaches the tutor action's playback directive
  (`play-target-word` / `play-current-ayah` / `trusted-word-audio` /
  `trusted-ayah-audio`) to both event types as ECHO-01 evidence.
- Correlates every record through the validation run ID (`runId`) and the
  request correlation ID (`correlationId` = `ctx.requestId`, falling back to
  the `x-request-id` header).

Guarding and safety:

- A request is observed only when it carries a well-formed
  `x-validation-run-id` header naming a run activated via
  `activateValidationRun()`. With no active run the middleware is a plain
  pass-through: no recording, no response changes, no new middleware in the
  HTTP stack.
- Only actually-committed inputs can record Quran-state mutations
  (`quranStateMutation: "advance"` on an applied turn-complete whose verse
  following advanced). Duplicate/stale/rejected/out-of-order replays return
  the same snapshot without committing, so they never fabricate a mutation
  and never double-record a correction decision.
- Observation never throws into the router: `observeLiveRouterResult` is
  best-effort and the middleware returns the untouched tRPC result envelope.

Run lifecycle (staff/ops): activate a run with `activateValidationRun(runId)`
before a real-device session; the validation client sends the run ID back on
every live-tutor request via the `x-validation-run-id` header. After the
session, `deactivateValidationRun(runId)` returns the run and
`entry.ledger.toJSON()` (or `exportValidationRun(runId)`) exports the ledger
for offline joining with the client log on `runId` / `correlationId`.

Client propagation (Wave 0): `client/src/lib/validationCapture.ts` now
exposes `buildValidationHeaders()`, `getActiveValidationRunId()`, and
`getValidationRunId()`. `client/src/main.tsx` merges
`buildValidationHeaders()` into every tRPC request's headers, so
`recitation.startLive` and `recitation.ingestLiveAudio` (which share the same
`httpBatchLink`) both carry `x-validation-run-id` when — and only when — a
staff validation run is active (`?validation=1` or
`quran.validationMode=1` plus a well-formed `?validationRunId=run_…` or
`quran.validationRunId`). Ordinary production traffic sends no validation
header. The header carries only the run ID (no Quran text, no audio, no
transcripts, no PII); request correlation stays server-owned via
`x-request-id`/`ctx.requestId`.

Serverless concern (Vercel): the active-run registry in
`server/validation/liveObservation.ts` is process-local (`Map`). On Vercel
serverless, requests may land on different instances: a run activated on
instance A is invisible to instance B, so `activeValidationRunFromCtx`
returns null there and those requests record nothing — silent, partial loss
of server-side evidence (the client log still has the run ID, but the server
ledger is empty or split). This DOES block reliable Wave 0 testing on the
current Vercel deployment. Smallest safe Wave 0 solution (no redesign):
run the readiness rehearsal against a single-instance Node server (staff
laptop `pnpm dev`, or a single-instance preview) — activate, exercise, and
export on that same process. Do not invent a distributed store for Wave 0;
revisit only if later waves require multi-instance Vercel validation.

Human/deployment decision required: choose the Wave 0 server target —
single-instance Node (recommended, no code change) vs. Vercel serverless
(requires a shared run-registry/export design, not built).

## Per-attempt Muaalem observability

Every event a validation request records carries a non-null `attemptId`:

- `recitation.evaluate` / `recitation.evaluateWithTutor` / `recitation.startLive`
  — a fresh server `att_…` ID minted by the observation middleware. During an
  active run the finalized routes also return it as `validationAttemptId`
  next to `validationCorrelationId`, so a client log can join on it later.
- `recitation.ingestLiveAudio` — the client's own `turnId` (token-shaped IDs
  only; anything else gets a fresh `att_…`), so server checkpoints and the
  client's playback events for the same turn group together.

The app forwards the request correlation ID (`ctx.requestId`, pattern-checked)
to the acoustic evaluator as `x-correlation-id`. The RunPod service includes
it as `correlationId` in its `quran_acoustic_evaluation` log line and forwards
it to the Muaalem shadow worker, so a ledger row joins the RunPod log on
`correlationId`.

Each finalized attempt (`attempt.completed` for Study/Tutor, the new
`attempt.diagnostics` for an applied live turn-complete) records:

- `acoustic` — `evaluatorCalled`, `evaluatorStatus`, `evaluatorHttpStatus`,
  `evaluatorLatencyMs`, `primaryCorrectionsEnabled`, `shadowStatus`,
  `shadowProvider`, `shadowModelId`, `shadowDecodedLevels`,
  `shadowPhonemeTokens` (a count), `shadowAveragePosterior`,
  `shadowLatencyMs`. Attempts that never reached the evaluator record
  `shadowStatus: "not_run"`.
- `decision` — `verseFollowingReason`, `verseFollowingState`,
  `shouldAdvance`, `reviewMessageCode`, `matchedCount`, `totalWords`,
  `score`, `tutorOutcome`, `tutorActionKind`, `tutorActionReason`.

`toJSON()` exports these as `attemptDiagnostics` (one row per finalized
attempt), and the markdown report renders them as a table. The staff
evidence panel's server-ledger download and final bundle include them.

Each finalized attempt's `acoustic` block also records `evaluatedSurah` /
`evaluatedAyah` (the ayah sent to the evaluator), `alignmentConfidence`
(the service's scalar `measurements.alignmentConfidence`), `findingsCount`
(findings the app accepted after its own confidence gate) and
`abstentionReason` (`insufficient_reliable_evidence` when the review
abstained, matching the RunPod log). `decision.positionAfter` is the
server-held `{surah, ayah, wordIndex}` after the attempt, and `timing`
records `startedAt` / `evidenceReadyAt` (when the evaluator diagnostics
arrived).

### Per-attempt benchmark export

`attemptExport.ts` projects one run's ledger into flat rows (schema
`quran.validation.attempts.v1`), one per finalized attempt, with a strict
allowlist: numbers, enums, token-shaped IDs and ISO timestamps only. Only
events stamped with the ledger's own run ID are exported.

- Live run (staff API on): `GET /api/validation/runs/:runId/attempts`.
- Finished run ("Finish & download bundle" deactivates the run, so the
  endpoint then returns 404):
  `pnpm export:validation-attempts quran-validation-bundle-run_….json`
  (also accepts the `-final` server file or a raw `/ledger` export).

`verdict` is the acoustic evaluator's own verdict (`findings_reported`,
`abstained`, `unavailable`, `not_run`, `request_failed`), never a
pronunciation claim: the evaluator abstains rather than confirm a correct
recitation.

These diagnostics are collected only during an active staff validation run,
travel from the evaluator adapter to the ledger through the tRPC context
(never the response), and are copied field-by-field: decoded phoneme tokens,
word timings with Quran text, audio, transcripts, keys and learner identity
cannot enter the ledger. The shadow never changes the learner review,
correction focus, or advancement; `QURAN_EVALUATOR_PRIMARY_CORRECTIONS`
stays `0`.

### Live stage timing (word-position pilot, Slice 1)

Staff validation runs only. `liveStageTiming.ts` attaches a stage timer to
the validation attempt scope of `recitation.ingestLiveAudio` (and no other
route); the router's `beginLiveStage` / `endLiveStage` marks are no-ops
without it, so ordinary learner requests and every response are unchanged.

Every observed live request — interim or finalized, applied, replayed
(`duplicate`, `out-of-order`, `stale`, `rejected`, `lost-stream`) or failed —
records one `live.stage-timing` event (schema
`quran.validation.live-stages.v1`):

- `stages` — always the same keys: `requestReceived`, `transcription`,
  `tracker` (interim route), `alignment` (finalized route), `evaluator`
  (finalized ayah route), `decision` (tutor decision, where one is made),
  `commit` (stream commit) and `response`. Each has `outcome`,
  `startOffsetMs` (from receipt, server monotonic) and `durationMs`. Timing
  is route-specific: on the finalized route transcription and the acoustic
  evaluator run in parallel, so each keeps its own start offset rather than a
  serial slot. A stage that never started is `not-run`; one that started but
  never reported is `interrupted` with a null duration. Durations outside
  `[0, 10 min]` become null. Transcription failures carry the stable
  `errorCode` (e.g. `TRANSCRIPTION_FAILED`).
- `outcome` — the acknowledgement status, or `failed` with the tRPC
  `errorCode` when the procedure threw (message and cause never recorded).
- `clientCapture` — the client's `captureStartedAtMs` / `captureEndedAtMs`
  (client clock, verbatim) and the same-clock `captureDurationMs`.
- `captureEndToServer` / `captureEndToDecision` — cross-clock ESTIMATES
  (server wall clock minus client capture end). A negative value becomes
  `{ ms: null, quality: "unavailable", reason: "negative-skew" }`, one over
  2 minutes `reason: "implausible-delay"`; they are never clamped to zero.

Client-supplied `turnId`, `chunkId` and `streamId` are persisted only when
token-shaped (`[A-Za-z0-9_.:-]{1,80}`, the attempt-ID rule); anything else
is dropped from every ledger record (the learner response is unchanged).
Every live checkpoint, correction and diagnostics event now also carries
`acknowledgementStatus` and `appliedSequence`, and finalized
`attempt.diagnostics` carries `clientCapture`. No audio, transcripts, Quran
text, secrets or identity can enter these records: they are built from typed
numbers, closed enums and token-shaped IDs only.

### Ground-truth labels and the pilot report (word-position pilot, Slice 3)

Staff-only and report-only. Nothing in the app, the router or a learner
response reads labels or the report; ordinary sessions are unaffected.

**Labels** (`livePilotLabels.ts`, schema `quran.validation.live-labels.v1`) are
a staff member's independent judgement of each sample — one capture turn —
never read back from the server:

```json
{
  "schema": "quran.validation.live-labels.v1",
  "runId": "run_…",
  "labels": [{
    "labelId": "lbl-1", "sampleId": "step-01", "attemptId": "<turnId>",
    "truth": "omission", "wordIndex": 3,
    "labelSource": "scripted-protocol",
    "asOf": { "boundary": "chunk", "sequence": 4 },
    "expectedPosition": { "surah": 1, "ayah": 2, "wordIndex": 3 }
  }]
}
```

- `truth`: `correct`, `omission` or `uncertain-other`. `wordIndex` (1-based)
  is required for `omission`, forbidden for `correct`, optional otherwise.
- `labelSource`: `scripted-protocol`, `live-observer` or
  `post-session-review` — there is deliberately no server source.
- `asOf`: `{ "boundary": "turn-end" }` or `{ "boundary": "chunk", "sequence": n }`.
  For a chunk boundary, evidence with a later stream sequence is ignored, and
  evidence without a sequence (VAD, capture, diagnostics) counts only if it
  precedes that side's first later-sequence record. Joins use the same cut:
  a turn whose only records come after the chunk is excluded, not scored.
- `expectedPosition`: where the server's held position should be at `asOf`.

Strict runtime allowlist: any other key (notes, transcripts, the word's
Quran text, audio, hashes, names) rejects that label. Rejections list field
names and reason codes only, never values. A file naming another run is
rejected outright.

**Report** (`livePilotReport.ts`, schema `quran.validation.live-pilot-report.v1`):

```bash
pnpm report:live-pilot quran-validation-bundle-run_….json labels.json [out-dir]
```

It joins labels by run and turn ID (`attemptId`; interim chunk traces by
`<turnId>:<n>`) to the Slice 1 server records (stage timing,
acknowledgements, checkpoints, corrections, diagnostics) and the Slice 2
browser events (interruption, VAD, capture, stream), and reports:

- truth × system-outcome confusion counts (`interrupted-at-word`,
  `interrupted-elsewhere`, `abstained`, `no-interruption`) with denominators;
- computed outcomes: omission recall, missed omission, false interruption,
  wrong-word interruption, abstention rates. An abstention on an omission is
  a missed live interruption for recall and is still reported as an
  abstention — never a pronunciation verdict. `uncertain-other` is reported
  but never scored;
- incorrect advance past a labelled omission, as a separate safety outcome;
- position match at the as-of point (`exact`, `same-ayah-behind`,
  `same-ayah-ahead`, `different-ayah`, `no-server-position`);
- timing, stream and ECHO-01 coverage, and per-stage missing-evidence counts.
  Browser playback counts as an interruption's ECHO-01 evidence only if it
  starts in that interruption's interval, which ends at the next microphone
  reopen, turn opening or interruption, or after 30 s — and, for a `chunk`
  label, before the same as-of browser boundary used for the turn's own
  browser events, so playback after the labelled chunk cannot count;
- warnings: labels without server evidence (excluded from every rate),
  rejected labels, a missing or other-run browser log, and every rate whose
  denominator is zero (reported as null, never 0 %).

Every value read from the evidence goes through a typed accessor (number,
integer, closed enum or token-shaped ID), so audio, transcripts, Quran text,
secrets, identity and hashes cannot reach the report.

### Persisted ledger files

The server ledger also survives a server restart. Ledger mutations
rewrite `.validation-ledgers/<runId>/quran-validation-server-<runId>.json`
(the live file, raw ledger export) in batches: the first event after a
write schedules one rewrite `LIVE_LEDGER_FLUSH_DELAY_MS` (250 ms) later and
every event recorded meanwhile rides along, so no synchronous full-ledger
write sits inside a measured live response. Run activation writes
immediately; deactivation flushes any pending batch synchronously before
the final file, and a natural process exit flushes too, so no event is lost
on deactivation (a hard kill can lose at most the last 250 ms of the live
file). Deactivation also writes
`.validation-ledgers/<runId>/quran-validation-server-<runId>-final.json`
(the `{ runId, deactivated: true, ledger }` envelope — the same object
`POST /deactivate` returns) once, never overwritten. The directory is
`QURAN_VALIDATION_LEDGER_DIR` when set, else `<repo-root>/.validation-ledgers`,
and only when the staff API is enabled; with the staff API off (including
every production deployment) nothing is written. The persisted `-final`
file is the durable artifact to keep beside the downloaded bundle. There
is no automatic deletion: delete a run's directory when its evidence is
no longer needed. A restart mid-run cannot be resumed — start a new run;
the partial live file remains on disk for inspection. The bundle itself
stays a client download (it needs the client log, which only the browser
holds).

## Safety rules

- No audio bytes, no raw transcripts (word indexes only), no tokens/secrets,
  no PII in the ledger — enforced by `sanitizeDetails()`.
- Numeric thresholds appear only in the markdown report, labeled
  `PROVISIONAL PILOT TARGET`. They are never release gates and never claims
  about current performance. `computeVerdict()` fails only on recorded
  blockers.
- Any Tutor/Qari playback that mutates Quran state (advance, satisfied
  correction, learner-attributed position change) must be recorded as a
  blocker via `recordSafetyOutcome({ severity: "blocker", ... })`.
