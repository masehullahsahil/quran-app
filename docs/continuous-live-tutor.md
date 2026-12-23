# Continuous Live Tutor v1

The live path preserves the Quran authority chain:

```text
audio chunk -> server transcription -> deterministic Quran alignment
            -> stable live event -> existing Tutor correction state
```

The browser sends audio, MIME type, capture timestamps, attempt scope, and
ordering identifiers. It cannot send expected Quran text, a current word
index, a missed word, correction evidence, target recognition, or advancement.
Canonical ayah text and the active correction target are loaded on the server.

## Protocol

`recitation.startLive` binds a server-generated stream id to the current
server-owned Tutor session. `recitation.ingestLiveAudio` accepts:

- Tutor session id and expected revision
- stream, turn, and chunk ids
- one monotonically increasing sequence
- `ayah` or `word` attempt scope
- `interim` or `final` recognition stability
- whether VAD/capture has closed the utterance
- audio plus capture start/end timestamps

An open utterance is transcribed and sent only to the incremental tracker. A
completed utterance uses the same trusted full evaluator as
`recitation.evaluateWithTutor`. Focused-word turns therefore retain #53's
textual recognition rule, and only the existing full-ayah evaluator can update
`lastCompletedAyah`. The server also derives the required scope from trusted
Tutor state: an active `say-word` correction accepts only a word turn, its
`recite-ayah` stage accepts only an ayah turn, and a normal session accepts only
an ayah turn.

## Stable omission rule

The tracker aligns every server transcript with the canonical ayah using the
existing Arabic normalizer and dynamic-programming word aligner. It may expose
tentative position, but it emits `word-omitted` only when all of these are true:

1. The absent target is not Word 1, where microphone clipping cannot be
   distinguished safely from omission.
2. Every canonical word before the target is accounted for.
3. An exact later canonical word is aligned after the absent target.
4. Either the recognition is finalized, or the same target and later word
   persist through two consecutive ordered interim observations.

One interim transcript can reach only `possible-skip`; it is structurally
incapable of creating a correction. Partial text such as `الع...`, unrelated
Arabic, non-Arabic output, repetition without later progress, and silence do
not satisfy the rule. A token aligned as a different word is also not relabeled
as an omission. The tracker implements omission only in v1; speculative
substitution classification is deliberately deferred.

Live position is not ayah completion. It has no `lastCompletedAyah` field and
never advances the Tutor. A confirmed omission creates the same
`CorrectionSessionSnapshot` used by the existing correction loop, keeps the
Tutor on the current ayah, and returns `interrupt-learner`. The stream then
rejects more open-ayah chunks until the correction flow supplies a completed
focused-word turn.

## Ordering and retries

The coordinator accepts exactly the next sequence and reserves
one in-flight input per stream. It rejects sequence gaps, older arrivals, stale
Tutor revisions, and stream/session mismatches before transcription.

Chunk ids deduplicate incremental retries. Turn ids deduplicate completed
utterances. A SHA-256 digest also catches a network retry sent under a new id;
the digest is never logged or returned, and expires with the stream. Processed identifiers are bounded, and
only the latest committed response is retained for immediate retry recovery. A
duplicate of that latest input replays the original trusted event, Tutor
handoff, directive, and recitation result without invoking the provider or
state transition again. Older duplicate IDs remain no-ops rather than
resurfacing stale teaching actions. Duplicate full-ayah success therefore
cannot advance twice, and duplicate omission evidence cannot create a second
correction or strand the learner without its target.

The stored copy of that response has its transcript and heard words removed, so
a replayed result carries the same verdicts but shows no heard words.

The stream is kept in the shared store described in
[live-tutor-session.md](live-tutor-session.md). A chunk's result, the Tutor
turn it caused, and the release of the stream's lock are written together or
not at all. A stream unused for 15 minutes returns `lost-stream` and applies no
recitation result or progress. If a request dies while holding the lock, the
stream accepts chunks again after 65 seconds.

## Pacing and waiting

`startLive` returns `chunkIntervalMs`, the time between rolling chunks: 4 seconds
for a guest and 2 seconds for a signed-in learner. That is 15 and 30 chunks a
minute, under the live limits of 16 and 32. The hourly limits (120 and 300) are
reached after about 8 and 10 minutes of continuous recitation.

| The server answers | The browser |
|---|---|
| Nothing (network failure) | Sends the same request again, 3 tries in all, then finishes the lesson on completed turns |
| `TOO_MANY_REQUESTS` | Sends no chunks until `retryAfterSeconds` has passed, then carries on in the same stream |
| `SERVICE_UNAVAILABLE` | Sends the same request again every 5 seconds until the store answers |
| Any other error | Drops that chunk; 3 in a row end live chunks for the session |

## Automatic channel policy

Structured `nextChannel` values tell a future microphone controller what to do:

- `keep-listening` during normal or uncertain incremental recognition
- `interrupt-learner` when an omission is first confirmed
- `play-target-word` for trusted Qari playback
- `listen-for-target-word` for focused correction
- `listen-for-full-ayah` after target recognition
- `listen-next-ayah` only after trusted full-ayah advancement
- `wait` while a teaching/playback action owns the turn
- `do-not-listen` while paused, stopped, completed, stale, or lost

Timing events remain audio-activity observations only. They cannot create Quran
progress or a correction. The response includes capture, recognition,
confirmation, and Tutor-action timestamps for future latency measurement, but
no raw transcript or audio is logged.

## Silence, echo, and turns with no learner speech

Real-device testing on 2026-12-12 found that, after an ayah advance, the app
said "I couldn't match that to this ayah confidently" while the learner was
silent. The cause was the app hearing itself: the microphone re-opened 350ms
after the teacher's "Good, continue", the detector's noise floor had not been
learning during playback (it is gated), and the tail of that sentence — speaker
output latency, echo, or a synthesiser reporting `onend` early — opened a
learner turn. The turn held no learner speech, came back uncertain, and the
uncertain line's own tail opened the next turn. Four layers now stop this:

1. **Echo drain (capture).** For `postPlaybackWindowMs` after any app playback
   ends, a new turn starts recording at once but keeps the detector gated.
   Only sound already in progress on the first frame can be the app's tail,
   and it is dropped when it fades within `postPlaybackEchoMaxMs` and is
   followed by `postPlaybackQuietMs` of quiet. Everything else is the learner,
   and every frame from its onset is replayed into the detector so nothing is
   clipped: sound that starts after a quiet gap (`ECHO_ONSET_GAP_MS`) — however
   short, so a one-word answer after "Now you say it" is heard — an opening
   sound that rises from its first frame like a spoken onset
   (`ECHO_ONSET_RISE_RATIO`), and an opening sound that outlasts
   `postPlaybackEchoMaxMs`. The room is also sampled in the beat between
   playback ending and the microphone opening: a tail is the app's sound still
   going through that beat, so when the room was quiet just before the open, a
   sound on the very first frame — even a steady, short word — is the learner.
   The room samples and the drain clock are forgotten whenever the microphone
   or the lesson is released (stop, unmount, session loss, Restart), so a quick
   restart never treats the new session's first sounds as an old tail.

   The one case volume cannot separate is a steady word that begins while a
   tail is still sounding and merges with it under the cap: "tail, then word"
   has the same level trace as a slightly longer tail, so any rule that kept
   the word would keep the tail too, and submitting a tail is the silence loop.
   It is deliberately not counted, and the behaviour is bounded and safe,
   pinned by tests at hook and page level: **no submission**, therefore **no
   uncertain speech** and **no position move**; the turn stays open in its
   scope; the **recording keeps every byte** from the moment the mic opened;
   and the learner's **repeat is heard and submitted** with that recording.
2. **No speech, no submission (capture).** Silence and the safety cap already
   required detected speech; a manual close now requires it too.
3. **Superseded audio is silenced (playback).** A newer plan, or disabling,
   cancels a sentence or recording the previous plan is still playing before
   the microphone can re-open. Page audio started from the reciter or word
   buttons during a hands-free lesson holds capture the same way. The
   orchestrator's hold and the page-audio hold are tracked separately, so when
   they overlap, capture resumes only after both have ended, whichever stops
   first.
   This also covers audio that has not started yet. Each coach sentence is
   requested with a per-run abort signal. Superseding, disabling or unmounting
   aborts the neural fetch. A response, blob or decode that arrives later is
   discarded *before* playback, the composite does not fall back to the
   browser voice, and a superseded run never loads its trusted recording. So
   a late network answer cannot sound once capture has re-opened.
4. **A no-speech turn is not an attempt (engine).** A trusted turn whose
   evidence is the server's own "nothing transcribed" marker (`no_transcript`
   for an ayah, `no_arabic_returned`/`transcription_failed` for a focused word)
   becomes a quiet `listen` with reason `no-learner-speech`: nothing is spoken,
   `attemptsOnCurrentAyah` is unchanged, the phase, correction and position are
   unchanged, and the microphone re-opens in the same scope. A turn with some
   heard words keeps the existing `hold-uncertain` handling.

Uncertain evidence never advances position: only a validated `ayah_completed`
moves the ayah. No correction threshold or alignment rule changed.

## A running lesson keeps listening

Phone test, 22 December: 1:2 recited without `العالمين` was held correctly, but
the tutor said nothing, and later the screen showed "Stopped for now", "Waiting
for you" and Pause / Finish while the microphone was closed. The position rules
were right; the conversation around them was not.

- **An ayah left one or two words short is asked for.** The server still answers
  `continue-recitation` / `partial-recitation`. The page now says "Almost there.
  Finish the ayah." and listens. It does not call the missing words a mistake,
  and it stays quiet when more than two words are left, because that is usually
  a breath. Only the missing ending is needed to complete the ayah, as before.
- **Start after Finish opens a new lesson at the same ayah.** The server never
  restarts a stopped or completed lesson, and the page used to treat its
  "this is over" answer as a started one.
- **Learner requests are sent one at a time, in order.** Pause and Carry on
  pressed together used to name the same revision, so Carry on was refused as
  stale. A stale intent is asked once more against the current revision.
- **A stale or refused request does not end a running lesson.** The microphone
  reopens in the scope the lesson is in.
- **The microphone never stays closed in a running lesson.** If no new turn
  opens it within `relistenMs` (a failed review, a refused turn, 45 seconds of
  silence), the page reopens it in the scope the tutor last named, after any
  wait the server asked for. If Carry on was lost, it is sent again.

None of this changes alignment, evidence thresholds, rate limits or the server's
decisions.

## Current limitations

This PR supplies the shared/server contract and deterministic orchestration;
browser VAD, rolling audio capture, automatic playback, and UI mounting are
separate work. Each open chunk currently uses a normal Whisper transcription
request, not a persistent streaming ASR connection. That establishes the
authority and stability baseline but still needs real-provider latency and
revision testing before claiming genuinely low-latency production streaming.
