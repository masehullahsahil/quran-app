# Quran-Aware Acoustic Evaluator Contract

The web application has two separate review paths. The standard path uses Arabic speech transcription to help learners keep their place and compare recalled words. The optional path defined here accepts a **specialised Quran-aware acoustic service** that can return a limited, confidence-gated practice observation. It is designed for a separately deployed model service and is not run inside the Vercel application.

> **Instructional boundary.** An `available` response is a practice observation, not a certification of tajwid, makharij, melody, religious correctness, or a replacement for a qualified teacher. The evaluator must abstain whenever its confidence is insufficient.

## Configuration

Set the following server-side variables in the app environment. Do not expose them through `VITE_` variables.

| Variable | Purpose |
|---|---|
| `QURAN_EVALUATOR_URL` | Base URL of the specialised evaluator service. The app calls its `/v1/evaluate` route. |
| `QURAN_EVALUATOR_API_KEY` | Optional bearer token for that service. |
| `QURAN_EVALUATOR_TIMEOUT_MS` | Optional deadline; defaults to 8 seconds and is clamped between 1 and 20 seconds. |
| `QURAN_EVALUATOR_PRIMARY_CORRECTIONS` | Optional explicit opt-in. Set to `1`/`true` only after the evaluator has been validated on held-out, teacher-labelled Quran recitation recordings for the target learner group. |

Without `QURAN_EVALUATOR_URL`, the existing transcript-based word-recall review continues unchanged.

By default, even an `available` acoustic response is non-blocking evidence. It may be shown as bounded practice context, but it cannot choose the primary `repeat-word` action or stop a correctly aligned text recitation from advancing. This keeps prototype or unvalidated services from turning nominal confidence into a false learner-facing pronunciation correction.

## Request

The app makes a server-to-server `POST` request to:

```text
{QURAN_EVALUATOR_URL}/v1/evaluate
```

with JSON content and, when configured, an `Authorization: Bearer <QURAN_EVALUATOR_API_KEY>` header. It also sends `x-correlation-id: <app request ID>` (the same opaque ID the app returns as `x-request-id`, matching `^[A-Za-z0-9_-]{8,64}$`). The bundled service logs it as `correlationId` in its `quran_acoustic_evaluation` line and forwards it to the Muaalem shadow worker, so a staff validation ledger row can be joined to the evaluator log. The ID carries no learner identity.

If the response includes `measurements.shadow`, the app reads only its aggregate fields (`status`, `provider`, `modelId`, `decodedLevelCount`, `phonemeTokenCount`, `averagePosterior`, `latencyMs`) for the staff validation ledger during an active validation run. Those diagnostics never enter the learner response and never influence findings, correction focus, or advancement.

```json
{
  "audioBase64": "raw base64 without a data-URL prefix",
  "mimeType": "audio/webm",
  "expectedArabic": "بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ",
  "surah": 1,
  "ayah": 1,
  "learningLevel": "beginner"
}
```

The input recording is already limited by the app to 3 MB. The service must treat the audio as sensitive learner data, avoid logging raw audio or credentials, and apply its own size validation.

## Response

The service may return `available` only when it has a grounded, confidence-gated observation. The app rejects values outside `0–1`, filters unknown finding kinds, limits output to three findings, and converts confidence lower than `0.75` to `abstained`.

```json
{
  "status": "available",
  "provider": "quran-phoneme-service",
  "confidence": 0.89,
  "summary": "Repeat the marked word slowly with the reference reciter.",
  "findings": [
    {
      "kind": "phoneme",
      "wordIndex": 2,
      "expectedArabic": "اللَّهِ",
      "guidance": "Listen to the reference once, then repeat this word slowly."
    }
  ]
}
```

The allowed `kind` values are `phoneme`, `vowel_length`, `pause`, and `tajweed`. Guidance must be short, respectful, and limited to the evidence produced by the service. For any ambiguous recording, return the following shape instead of guessing.

```json
{
  "status": "abstained",
  "provider": "quran-phoneme-service",
  "confidence": 0.54,
  "summary": null,
  "findings": []
}
```

## Recommended service architecture

A credible implementation uses a Quran-aware canonical phoneme representation, a specialised acoustic or phoneme-recognition model, target-to-prediction alignment, and a confidence/abstention layer. A pause segmenter can identify recitation boundaries but is not, by itself, a pronunciation evaluator. Any advanced tajwid rule should be added only after a qualified teacher has approved the error taxonomy, acceptance criteria, and test recordings.

The open-source research ecosystem includes Quran-specific phonemizers and phoneme-recognition models, but these need independent evaluation on the product’s target learner population. The Vercel app is intentionally only the secure client of the service: a model deployment should run where its GPU/runtime requirements and data-protection controls can be managed separately.

## Learner-decision trace

Study mode exposes a safe developer/test trace in non-production or when `VITE_RECITATION_DIAGNOSTICS=1` is set. It includes the teacher action kind, reason code, evidence level, focus source, focus word index, whether Arabic focus exists, match count, and acoustic status. It does not expose raw learner transcripts, audio, secrets, provider headers, or acoustic service prose.

One staff-only addition sits inside that panel: the last five transcripts with each word's status, the verse-following reason, and whether the turn was judged as a word or an ayah. It needs `VITE_RECITATION_DIAGNOSTICS=1` (a development build alone is not enough) **and** a signed-in admin. It shows only the signed-in person's own attempts, from responses their browser already received. The attempts are held in page memory, cleared on reload or sign-out, and never logged, stored or sent. The flag is read at build time, so set it for the Preview environment only and redeploy.

For phone tests, a Vercel **Preview** build also shows the last three transcripts, the reason for each decision, the lesson's phase and the microphone's level in the diagnostic box at the bottom of the screen, with no flag and no admin role. The build turns this on only when Vercel reports a Preview deployment (`VITE_PREVIEW_DIAGNOSTICS` in `vite.config.ts`), so a production build cannot show it. The same limits hold: the person's own attempts, page memory only, nothing logged, stored or sent.
