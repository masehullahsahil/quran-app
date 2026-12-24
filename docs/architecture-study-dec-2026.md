# Architecture study: comparable Quran recitation apps, and what we should copy

Dec 22, 2026. Compared against our code, `main` @ `d76928d`.

> **Checked and corrected on 23 December 2026**, when Phase 1 was built. The study below is unchanged.
>
> - **Word counts.** Tilawa and the verse text the tutor counts from agree on all 6,236 ayahs. Quran.com's separate word list differs in four (2:181, 8:6, 13:37, 37:130), where it joins two words. `pnpm check:tilawa-words` repeats both checks.
> - **Lost lessons.** The passages about lessons lost between servers predate pull request 153, which keeps the lesson in shared Redis.
> - **Models.** They have since been downloaded and tried; see [the shadow listener](tilawa-shadow.md).

## The decision

**Move the listening step from our server onto the learner's device, using the open-source engine Tilawa. Keep our teacher logic, lessons and languages.**

- Our Live Tutor re-uploads the ayah every 1.4 seconds and asks a general speech-to-text model what it heard.
- The strongest open project streams the audio once, through a small model trained only on Quran recitation, and reports sounds rather than text.
- That engine, [Tilawa](https://github.com/yazinsai/tilawa), is TypeScript like our app, runs in the browser, and is MIT licensed, including the current models.
- **Not proven yet:** I read its code and installed the package, but could not download its models here. Its accuracy figures are the project's own. Test it silently beside our current system before learners see it.

## Who is closest to us

| App | Where it listens | What it checks | Relevance |
|---|---|---|---|
| **Tilawa** (engine, open source) | On device | Wrong, missing, added and skipped words; vowels, shadda, madd, some tajweed | **Best match. Use it.** |
| **Tarteel** | Cloud GPUs | Word mistakes. Its help centre says no tajweed detection yet | Market leader. Copy the experience, not the servers |
| **QariAI** | Device + cloud (its claim) | Tajweed rules (its claim) | Closest promise to ours; no accuracy figures on the page I read |
| **QuranCast** | Cloud, live AI voice teacher | Tajweed rules (its claim) | Closest to our tutor and course idea; needs internet |
| **TajweedMate** | On device (per QuranCast) | Record, then review | Simple lesson loop |
| **Quran Lab / TajweedFormer** (engine) | On device | Sounds, plus tajweed signals | Strong, but its licence forbids selling any feature it powers |
| **Quran Muaalem** (model) | Server GPU | Phonemes and 10 letter qualities | We already run it in shadow mode |

QuranCast's comparison page is written by its founder and QariAI's pages are marketing. Treat claims about rivals with care.

## How they are built

### Tarteel: cloud streaming
Phone microphone -> streaming audio -> Quran-tuned speech model (NVIDIA NeMo, served by Riva and Triton on GPUs) -> word matching -> colours on the page.

- Its host reports more than 40 GPUs on average and a median request latency of 423.5 ms.
- It shows the latest word in green and mistakes in red.
- **Lesson:** excellent product, but a GPU fleet is the wrong cost for us.

### Tilawa: everything on the device
1. **Listener:** a small streaming model turns audio into Quran sounds every 40 ms. 25 MB on phones, 68 MB on desktop.
2. **Tracker:** matches the sounds to the known Quran text and finds the word being recited.
3. **Checker:** a separate step. A mistake starts as *suspected*, then becomes *confirmed*, *resolved* (the learner fixed it) or *uncertain*.
4. **Word verifier:** a 2.2 MB model checks pronunciation after each word ends.

**Lesson:** following, checking and pronunciation are separate jobs, and "uncertain" is a normal answer. Our tutor already thinks this way, so the fit is natural.

### Quran Muaalem: tajweed as 11 parallel outputs
One audio encoder feeds 11 outputs: the sounds, plus 10 letter qualities such as heavy/light, ghunna and qalqalah. It has no language model, so it reports what was said instead of correcting it.

**Lesson:** general speech-to-text tends to "repair" a mistake into the correct ayah. That is a basic weakness of our current approach.

## Us against the best design

| Part | Ours today | Best practice | Action |
|---|---|---|---|
| Hearing | OpenAI transcription (`whisper-1` by default) | Quran-only sound model | **Replace** |
| Live audio | Whole ayah so far, re-sent every 1.4 s | One continuous stream | **Replace** |
| Skipped word | Needs two updates in a row mid-ayah, or the end of the turn | Confirmed as evidence builds | **Replace** |
| Wrong word, live | Not attempted in v1 | Supported | **Add** |
| Vowels and tajweed | Shadow mode only | Verifier after each word | **Add carefully** |
| Live session | In one server's memory; can be lost | Lives on the device | **Fixed by the move** |
| Uncertainty rules | Strong | Same idea | **Keep** |
| Correction loop, five languages, 12-level Qaida | Built | Few rivals combine these | **Keep: our advantage** |
| Memorization review | Built | QuranCast organises it as Sabaq, Sabqi, Manzil | **Extend** |

**Why the live audio matters:** in a 20-second ayah we send about 14 growing recordings, roughly 147 seconds of audio to transcribe 20 seconds of recitation. That is about 7 times the work, and it gets worse on long ayahs. (My calculation from the 1.4 s setting, before the final review.)

## Target design

```text
Microphone
  -> Listener + tracker + checker   (on device, Tilawa)
  -> Adapter: Tilawa events -> our live events   (new, small)
  -> Tutor decisions and correction loop   (ours, kept)
  -> Coach voice, reciter audio, five languages   (ours, kept)
  -> Progress and review history   (our server, kept)

OpenAI transcription stays as the fallback for unsupported devices.
```

**One rule changes.** Today the browser may not tell the server what it heard. With on-device listening, it must. For self-study the risk is small: a tampered app fools only its owner. The server should still check that the surah, ayah and word are valid. If teachers later rely on scores, add a server check for those.

## Build plan

> **Replaced as the plan by the [roadmap](roadmap.md).** Word following is the first step, not the
> goal, and pronunciation does not start with a learner-facing "listen closely" note. Nothing about
> letters or tajweed reaches a learner until it has passed a qualified-reviewer benchmark. The text
> below is kept as the study wrote it.

### Phase 1: silent test
- Add Tilawa behind a staff-only switch. It listens beside the current tutor and changes nothing on screen.
- Record both answers for each attempt.
- Use the 16 planned benchmark takes plus clean recitations on real phones.
- **Move on only if:** no false corrections on the clean takes, at least as many planted mistakes caught as today, and it runs smoothly on one iPhone and one mid-range Android.

### Phase 2: live following
- Tilawa drives word position and missing, wrong and skipped words.
- Our tutor still decides what to say and when.

### Phase 3: pronunciation, narrow first
- Start with vowels and heavy/light letters. Show them as "listen closely", never as a ruling.
- Leave letter swaps and qalqalah off. The hafiz reviews a sample before launch.

### Phase 4: product
- Hidden-text memorization test, Sabaq/Sabqi/Manzil review, offline use.

## Tilawa's own accuracy figures

| Check, on phone audio | Caught |
|---|---|
| Wrong vowel inside a word | 96.2% |
| Heavy or light letter | 92.8% |
| Qalqalah | 61.4% |
| Letter swaps (makhraj) | 58.8% |
| Real learner mistakes | 9 of 15, with none of 15 correct ones flagged |

For memorization mistakes on held-out learner clips, it reports that 98.3% of warnings were real, and that the phone model caught 82.9% of mistakes.

## Risks

1. **Children's voices are not supported yet**, and our app is meant for kids. Keep the current path for them.
2. **iPhone Safari and Android Chrome are listed as untested on real devices** in its support document. This is the first thing to check.
3. **Hafs only**, and fast recitation is not supported.
4. **First download is about 25 MB on phones**, plus an 8.5 MB reference file and the runtime. Load it only when the learner opens the tutor.
5. **Young project, changing fast.** Pin the version and host the files ourselves.
6. **Word numbering:** Tilawa's reference has 77,433 words. Check every ayah against our Quran.com numbering, or a highlight could land one word off.

## Licences

- **Tilawa:** MIT for the code and current models. Keep its notices and credit Tanzil for the text. Turn off its usage reporting (`telemetry: false`).
- **Quran Lab:** cannot power a paid feature. Avoid it if we may ever charge. Checked again on 23 December 2026: its licence is now NPL-1.3, which also needs approval for batch use, so we do not test with it either without written permission.
- **Quran Muaalem:** newer package releases (0.3.0 on) use a new licence. It requires an AI notice to users, bans adverts, and requires free access for people who cannot pay. We use a pinned model revision and our own loader based on MIT code, so **do not upgrade without reading it.** Checked on 23 December 2026: the model page at our pinned revision says MIT. The model page itself moved to the new licence on 11 December, in later revisions.

This is a reading of the licence texts, not legal advice.

## Prompt for Claude Code (Phase 1)

```text
Read docs/continuous-live-tutor.md, docs/ai-teacher-decisions.md and
docs/live-tutor-session.md first.

Add @tilawa/core (pin 2.5.1) and onnxruntime-web as a staff-only SHADOW
listener for the hands-free tutor. It must not change any learner-visible
behaviour, correction, position or saved progress.

1. Lazy-load it only when the tutor opens and the staff flag is on.
   telemetry: false. Use the lite tier on phones. Self-host the assets
   through assetBase; do not load them from tilawa.dev.
2. Start a memorization session for the current ayah from the same
   microphone stream. Respect the existing playback and echo gating.
3. Write a pure adapter from Tilawa position/checker events to our
   LiveRecognitionState and word indexes. "suspected" and "uncertain"
   must never become a correction.
4. Write a script that compares word counts per ayah between Tilawa's
   ref-v3.json and our Quran.com words. List every mismatch. The adapter
   abstains on mismatched ayahs until they are mapped.
5. Show shadow result vs current result in the staff diagnostics panel:
   missing/wrong word, time to detect, model load time. Never log audio
   or transcripts.
6. Update the CSP (wasm-unsafe-eval, asset host) in both
   server/_core/securityHeaders.ts and vercel.json.
7. Tests for the adapter, the flag being off, load failure, and
   unsupported browsers. Existing tests must stay green.

Open a PR. Do not enable it for learners.
```

## Sources

- Tilawa: [code](https://github.com/yazinsai/tilawa), [v5 results](https://tilawa.dev/blog/tilawa-v5)
- Tarteel: [NVIDIA article](https://developer.nvidia.com/blog/exploring-unique-applications-of-automatic-speech-recognition-technology/), [CoreWeave case study](https://wf.coreweave.com/blog/tarteel-migrates-cloud-infrastructure-to-coreweave-with-help-from-zeet), [help centre](https://support.tarteel.ai/en/articles/12267535-can-i-use-tarteel-for-free)
- Quran Muaalem: [paper](https://arxiv.org/abs/2509.00094), [code](https://github.com/obadx/quran-muaalem)
- Quran Lab: [SDK page](https://sdk.quranlab.ai/)
- QariAI: [how it works](https://qariai.app/how-qari-ai-works)
- QuranCast: [comparison](https://www.qurancast.co/blogs/qurancast-vs-tarteel-qari-ai-tajweedmate-comparison)
- Our code: `docs/continuous-live-tutor.md`, `client/src/lib/handsFreePlan.ts`, `server/_core/env.ts`
