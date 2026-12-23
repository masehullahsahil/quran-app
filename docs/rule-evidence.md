# Evidence for each letter and tajweed rule (stage 1)

Staff only. This is stage 1 of the [roadmap](roadmap.md): can any engine hear
each rule at all? **Neither engine is ready for learners, and nothing here may be
shown to one.** Two parts: a trial on published recordings, and a staff panel for
our own takes on real phones.

## Trial on recordings, 23 December 2026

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
| Letters (makhraj) | no mistakes to test | 0 of 1,255 | no mistakes to test | 0 of 1,255 |
| Madd at a stop | no mistakes to test | 0 of 157 | no mistakes to test | 0 of 157 |

Vowels, letters and shaddah are counted per word. Heavy/light was not scored.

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
  madd mistakes. The zeros for those are only about false flags.
- 17 of the readers are 14 or younger. Far too few to say anything about children.
- Recordings, not our phones, our room or our learners. No fast recitation.
- No teacher of ours has checked the key.

## Can the answer come in time?

- **Tilawa** runs on the phone during recitation. It judges a word only once the
  next word has begun, by design. Leaving out the last word of the ayah, 65 flags
  were made here: 10 while the reader was still on that word, 53 one word later
  and 2 two words later.
- **Muaalem** was given each finished clip. On a four-core server without a
  graphics card it took roughly a quarter of the clip's length. It has not been
  tried while someone is still reciting, and it needs audio sent to a server.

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
[Tilawa shadow](tilawa-shadow.md). Only Tilawa is in the panel.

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

`qdat.parquet` is the dataset's one data file. `/tmp/tilawa-runtime` is a folder
where `npm i @tilawa/core@2.5.1 onnxruntime-node` was run. The Python steps need
ffmpeg, pyarrow, soundfile, torch and transformers.

## Still to do in stage 1

- The planted takes above, on an iPhone and an Android phone.
- A qualified teacher's verdict on the 37 volunteer-approved clips Tilawa flagged.
- Letter swaps, vowels, shaddah, madd and heavy/light with real mistakes in them.
  No recording we have contains enough.
- Muaalem during recitation, not after it, and the cost of running it.
