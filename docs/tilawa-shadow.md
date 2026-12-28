# Tilawa shadow listener (Phase 1)

A staff-only silent test. [Tilawa](https://github.com/yazinsai/tilawa) listens to
the same turns as the hands-free tutor, on the device, and its answers appear in
one staff panel beside the tutor's. It decides nothing.

**What it measures: word following only.** A pass here says nothing about letters or
tajweed. It is stage 0 of the [roadmap](roadmap.md), whose goal is live correction of
every letter and tajweed rule.

Background: [architecture study](architecture-study-dec-2026.md). Licences and
credits: [third-party notices](third-party/tilawa.md).

## What learners get

Nothing changes for them, children included. Two things must both be true before
any of it runs:

1. the build was made with `VITE_TILAWA_SHADOW=1` (Preview only), and
2. the server says the signed-in person is an admin.

On a Preview, when either is missing, a line where the panel would be says which.
Production says nothing. The transcript diagnostics box is not a sign that you are
an admin: a Preview shows it to everyone.

Without the flag the build contains no Tilawa code, model or worker. With the
flag but without an admin, nothing is downloaded and the capture hook is not
given a listener.

The lesson writes to the shadow through `shadowTap.ts` and never reads from it.
Tilawa's answers cannot reach a correction, the position, saved progress or the
server.

## How it works

| Part | File |
| --- | --- |
| Who may see it, and the one-way wire | `client/src/shadow/shadowTap.ts` |
| Copies samples from the microphone already open | `pcmTap.ts`, `public/audio-worklets/pcm-tap.js` |
| Runs Tilawa in its own worker | `tilawa.worker.ts` |
| Turns its events into our words and states | `tilawaAdapter.ts` |
| Compares and scores | `shadowComparison.ts` |
| Letters and tajweed rules | `ruleEvidence.ts` |
| One turn at a time, in page memory | `shadowController.ts`, `TilawaShadowPanel.tsx` |

- **Loading.** The model loads when an admin starts the tutor, never before.
  First load is about 48 MB before compression: 25 MB listener, 14 MB runtime,
  9 MB word data. The model is then kept on the device. Everyone gets the lite
  model, so a laptop take and a phone take compare.
- **Own copy.** `scripts/fetch-tilawa-assets.mjs` runs before the client build
  and does nothing without the flag. It downloads the two models, copies the rest
  from the pinned packages, and checks the models and word data against the
  published checksums. The page never contacts tilawa.dev. Telemetry is off.
- **Echo.** Sound is held back until the tutor's own detector is armed, then the
  stretch it gave back to the learner is sent, plus 200 ms. The teacher's voice
  and the reciter are not judged as the learner.
- **Only `confirmed` counts.** `suspected`, `uncertain` and `resolved` can never
  become a finding.
- **Word numbers.** The tutor and Tilawa agree on all 6,236 ayahs. If a count
  ever differs, the panel says so and gives no answer. Quran.com's word list, used
  for word recordings, joins two words in 2:181, 8:6, 13:37 and 37:130;
  `quranComWordPosition` maps those. Check with `pnpm check:tilawa-words`.
- **Letters and rules.** Off unless staff tick the box. Counted for each rule and
  kept apart from the word results: see [rule evidence](rule-evidence.md). In our
  trials it missed most mistakes and flagged 37 of 101 recitations labelled
  correct. It is not for learners.
- **Privacy.** Audio is used and dropped. No audio, transcript or heard sound is
  stored, logged or sent. Rows hold word numbers and times and go on reload.
- **CSP.** `script-src` gains `'wasm-unsafe-eval'`, in `securityHeaders.ts` and
  `vercel.json`. It allows WebAssembly to compile, not script `eval`. No outside
  host is added.

## Running the test

1. In Vercel set `VITE_TILAWA_SHADOW=1` for **Preview only**, and redeploy. It is
   read at build time.
2. Open the preview signed in as an admin, go to Study, open an ayah and start
   the hands-free tutor. The admin is the account whose ID is in `OWNER_OPEN_ID`:
   sign in with it once, copy the ID shown at the bottom of the page, set it for
   **Preview**, redeploy and reload. An email address does not work there.
3. Open **Tilawa shadow** at the bottom of the page and wait for "Ready".
4. Before each take choose **clean**, or **planted mistake** and the word number.
   Then recite. Marking it first keeps the score honest. A planted take without
   its word number is not scored; you can add the number to its row afterwards.
5. After the takes press **Copy results** and paste them into the test notes.
   Add the phone model by hand.

### Pass or fail

- 16 marked takes, clean and planted.
- No false correction from Tilawa on a clean take.
- At least one planted mistake caught, and at least as many as the tutor caught.
  Naming a different word does not count.
- Smooth on one iPhone and one mid-range Android: no stutter in the lesson, no
  lost microphone, and "load" under 1. Only a person can judge this.

The panel works out the second and third. Limits to keep in mind:

- When the tutor interrupts for a skipped word, Tilawa's audio stops there too,
  so it may have had less to go on.
- "Time" runs from the learner's microphone opening. Tilawa's includes the wait
  for the model on a take recited before "Ready".
- 16 takes can rule Tilawa out. They cannot show it is accurate for every voice.

## When it cannot run

Unsupported browser, blocked worker, missing model or a failed turn: the panel
says so and the lesson carries on. If the build could not download the model, it
still succeeds and the panel reports the failure.
