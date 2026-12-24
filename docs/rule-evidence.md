# Evidence for each letter and tajweed rule (stage 1)

Staff only. This is stage 1 of the [roadmap](roadmap.md): can any engine hear
each rule at all? **Neither engine is ready for learners, and nothing here may be
shown to one.** Two parts: two trials on published recordings, and a staff panel
for our own takes on real phones.

## First trial, 23 December 2026: one clip a reader

158 readers, one clip each, reciting the end of 5:109, from
[qdat_bench](https://huggingface.co/datasets/obadx/qdat_bench) (Apache 2.0),
whose answer key marks each rule. Tilawa 2.5.1, phone model. Quran Muaalem at
the revision pinned in this repository.

| Rule | Tilawa caught | Tilawa wrongly flagged | Muaalem caught | Muaalem wrongly flagged |
| --- | --- | --- | --- | --- |
| Full ghunnah, إِنَّكَ | 10 of 40 | 13 of 118 | 27 of 40 | 0 of 118 |
| Ikhfa, أَنتَ | 17 of 64 | 1 of 64 | 44 of 64 | 0 of 64 |
| Ikhfa held, but with a clear noon | 0 of 29 | none to test | 0 of 29 | none to test |
| Qalqalah when stopping, ٱلْغُيُوبِ | 27 of 58 | 9 of 100 | 56 of 58 | 9 of 100 |
| Shaddah | no mistakes to test | 3 of 316 | no mistakes to test | 11 of 316 |
| Vowels | 0 of 2 | 24 of 1,253 | 2 of 2 | 24 of 1,253 |
| Letters (makhraj) | no mistakes to test | 0 of 1,255 | no mistakes to test | 23 of 1,255 |
| Madd at a stop | no mistakes to test | 0 of 157 | no mistakes to test | 0 of 157 |

Vowels, letters and shaddah are counted per word. Heavy/light was not scored.
**Corrected 24 December:** Muaalem's letters first read 0 of 1,255, but the scoring
then could not flag one. 23 comes from the [live run](muaalem-live.md) of the same
clips. 14 of them are on the last word.

**What it suggests**

- Muaalem heard these three rules much better than Tilawa. That makes it worth
  testing properly. It does not make it ready: it still missed 13 of 40 short
  ghunnahs and flagged 9 of 100 good qalqalahs.
- Both engines miss a noon that is held long enough but said clearly. A teacher
  would correct it.
- Tilawa's 24 vowel flags are mostly one word: 19 on عِلْمَ. Muaalem's are mostly a
  vowel after ع that it left out, not a wrong vowel it heard.

**Why not to trust it further than that**

- Muaalem's own makers built this benchmark, and the key is written in the sound
  spelling their model writes. That may flatter it. Tilawa's makers use it too.
- One passage, one word for each rule, and almost no letter, vowel, shaddah or
  madd mistakes. The figures for those are only about false flags.
- Six readers appear under two names, so there are 152 people here, not 158.
- 17 of the readers are 14 or younger. Far too few to say anything about children.
- Recordings, not our phones, our room or our learners. No fast recitation.
- No teacher of ours has checked the key.

## Second trial, 23 December 2026: fresh takes, another answer key

453 more recordings of the same words, from
[QDAT](https://huggingface.co/datasets/obadx/qdat) (MIT), the larger set the
first trial's clips were drawn from. None was in the first trial. Up to three
from each reader, 151 readers. This time the key is the marks QDAT's own authors
gave, not the one written by Muaalem's makers. QDAT marks only three rules.

| Rule | Tilawa caught | Tilawa wrongly flagged | Muaalem caught | Muaalem wrongly flagged |
| --- | --- | --- | --- | --- |
| Full ghunnah, إِنَّكَ | 29 of 95 | 36 of 358 | 82 of 95 | 3 of 358 |
| Ikhfa, أَنتَ | 46 of 222 | 0 of 229 | 128 of 222 | 0 of 229 |
| Madd before a hamza, لَنَآ إِ | does not judge it | does not judge it | 129 of 200 | 4 of 247 |

A reader's takes are nearly always marked alike, so the readers count for more
than the clips. Working from readers, the true rates plausibly lie here (95%):

| Rule | Tilawa caught | Tilawa wrongly flagged | Muaalem caught | Muaalem wrongly flagged |
| --- | --- | --- | --- | --- |
| Full ghunnah | 18 to 44% | 6 to 15% | 75 to 96% | 0 to 2% |
| Ikhfa | 14 to 29% | 0 to 5% | 47 to 68% | 0 to 5% |
| Madd before a hamza | | | 54 to 75% | 0 to 4% |

**What it adds**

- The first result held up on new takes and a second key. Tilawa misses most of
  these mistakes. Muaalem catches more and rarely flags a good reading.
- Muaalem hears a short madd here about two times in three. It is our first
  result on real short madds. Tilawa leaves this madd alone on purpose, because
  some ways of reciting Hafs allow it short. We must not correct it either unless
  the learner has chosen a way that holds it.
- Muaalem still misses about two in five missed ikhfas. In the first trial it
  missed every noon that was held but said clearly, and QDAT marks about half of
  those as mistakes.

**What it does not add**

- The same people and the same words as the first trial. It says nothing about
  other letters, other verses or new voices.
- **It is not a blind test for Tilawa.** QDAT is on the list of recordings its
  word trackers learned from. Its makers do not say whether these clips were held
  back, nor what its rule checker learned from. If anything that should have
  helped it. Muaalem's page does not list QDAT.
- The marks are not certain. Of 102 recordings that QDAT holds more than once, 14
  are marked both ways for madd and 7 for ikhfa. Those marks were left out where
  we found them; similar slips elsewhere cannot be seen.
- 17 readers are 14 or younger, too few to report on their own.

## Can the answer come in time?

- **Tilawa** runs on the phone during recitation. It judges a word only once the
  next word has begun, by design. Leaving out the last word of the ayah, 65 flags
  were made in the first trial: 10 while the reader was still on that word, 53 one word later
  and 2 two words later. In the second trial, 111 flags on the marked
  words: 6, 97 and 8.
- **Muaalem** can too, from a server: about 1.4 seconds after the word ends, before
  counting the internet. Method, cost and the staff trial:
  [Muaalem live](muaalem-live.md).

## What Tilawa really checks

Read from its code, narrower than the names suggest.

| Rule | Covered | Not covered |
| --- | --- | --- |
| Makhraj | Eleven groups of often-swapped letters | Any other swap; more than one slip in a word |
| Vowels | Wrong, dropped or mis-lengthened | More than one slip in a word |
| Shaddah | Missing | One added by mistake |
| Madd | Required long madds, and madd before a stop, cut short | Natural and optional madds; held too long |
| Ghunnah | A held ghunnah missing on ن or م | Idgham into و or ي |
| Qalqalah | Missing | Added by mistake |
| Heavy and light | ر and ل | The seven heavy letters ص ض ط ظ خ غ ق |
| Waqf endings | Nothing of its own | Whether the stop, or the ending, was right |

## The staff panel

Same switch, same admin check and same privacy as the
[Tilawa shadow](tilawa-shadow.md). Muaalem can be asked too, once it has a
[server](muaalem-live.md).

1. Before starting the tutor, tick **Also check letters and tajweed rules**.
2. Mark each take first. For a rule, choose **planted mistake**, the word number,
   and the rule. Say every word, and break only that rule.
3. The table counts, for each rule, planted mistakes caught, words flagged in
   clean takes, and how many words late each answer came.

A planted take counts only if the rule occurs in that word and the reciter
reached it. Many words have a madd Tilawa checks only when the reciter stops on
them. To plant one of those before the end of the ayah, stop there. In a clean
take, such a word counts if the take ended on it or Tilawa answered for it. Rule takes never count towards the 16 word-following takes. There is
no pass mark: teachers set that in stage 2. A "clean" take is only as clean as the
person reciting, so a flag on one is a question for a teacher, not proof of a
false alarm.

Rows hold the rule, the letters in question, the word number and times. No audio,
and never which sound was heard. They go on reload.

## Repeating the trial

Recordings and results stay outside the repository.

```bash
python3 scripts/rule-trial/trial.py prepare qdat.parquet /tmp/rules
```

```bash
npx tsx scripts/rule-trial/tilawa.ts /tmp/rules /tmp/tilawa-runtime
```

```bash
python3 scripts/rule-trial/trial.py muaalem /tmp/rules
```

```bash
python3 scripts/rule-trial/trial.py score /tmp/rules
```

For the second trial, replace the first step with this one, giving it QDAT's own
files as well. The other steps are the same.

```bash
python3 scripts/rule-trial/trial.py takes qdat.parquet /tmp/rules qdat-full-0.parquet qdat-full-1.parquet
```

`qdat.parquet` is the qdat_bench dataset's one data file. The other two are
QDAT's. `/tmp/tilawa-runtime` is a folder
where `npm i @tilawa/core@2.5.1 onnxruntime-node` was run. The Python steps need
ffmpeg, pyarrow, soundfile, torch and transformers.

## Still to do in stage 1

- The planted takes above, on an iPhone and an Android phone.
- A qualified teacher's verdict on the 37 volunteer-approved clips Tilawa flagged.
- Letter swaps, vowels, shaddah, heavy/light and required long madds with real
  mistakes in them. No recording we have contains enough. We looked at
  [quran-recitation-errors](https://huggingface.co/datasets/sobolev210/quran-recitation-errors)
  (MIT): 46 reviewed Hafs clips have a mistake marked, but only as "letters" or
  "tajweed", never which one, and Tilawa's trackers learned from it.
  QuranMB.v2 has planted mistakes, but its licence bars commercial use.
- Muaalem in the staff panel, on real phones and over a real network.
