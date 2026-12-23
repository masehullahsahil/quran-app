# Third-party notices: Tilawa shadow listener

Used only by the staff-only test in `client/src/shadow`. Builds made with
`VITE_TILAWA_SHADOW=1` serve copies of these files from our own site, with this
page, Tilawa's `LICENSE.txt` and its full `NOTICE.md` beside them.

| What | Version | Licence |
| --- | --- | --- |
| `@tilawa/core` code | 2.5.1, pinned | MIT, © 2026 yazinsai |
| Listener weights `tilawa-v3-lite-c16-l256-int8` | 1 | MIT (NOTICE, "Tilawa v5") |
| Word check weights `tilawa-v5-word-microscope-int8` | 1 | MIT (same) |
| `onnxruntime-web` | 1.30.0, pinned | MIT, © Microsoft Corporation |

Credits Tilawa's notices ask to be passed on:

- **Quran text:** the reference data is derived from the Uthmani text of the
  [Tanzil Project](https://tanzil.net), reproduced verbatim.
- **tlog** (`tarteel-ai/tlog`) by Tarteel, CC BY 4.0: training audio.
- **quran-transcript** (`obadx/quran-transcript`), MIT: the phonemization.
- Other training sources, with their licences, are listed in `NOTICE.md`.

Checked on 23 December 2026 against the published 2.5.1 package. Its older 1.0
and 0.x models have other terms (CC BY 4.0, NPL-1.2). We use neither.
