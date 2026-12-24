# Roadmap: live correction of every letter and tajweed rule

**The goal.** A learner recites, and the app corrects them as they go, the way a
teacher would: where each letter comes from (makhraj), the vowels, how long a
madd is held, ghunnah, qalqalah, heavy and light letters, and how a word ends
when they stop on it.

Catching a missing word is the first step towards that. It is not the goal.

**Where we are.** The app follows words. It does not check any letter or tajweed
rule, and nothing we have measured is good enough to show a learner. Until a rule
passes stage 4 below, the app must not say or suggest that it checks it.

Written 23 December 2026. Update the tables when a stage produces a result.

## Why today's tutor cannot get there by itself

The tutor turns the recitation into text and compares words. The text service
tends to write the word it expects, and the comparison ignores vowel marks. A
short ghunnah, a missing qalqalah or a light ص leaves no trace in that text.
Tuning it further will not change this. Letters and rules need an engine that
judges the sound itself.

Two are already in the repository, both hidden from learners:

- **Tilawa** runs on the phone while the learner recites, so it could be live.
- **Quran Muaalem** runs on a server and reports sounds plus ten letter
  qualities. It is optional, keeps only totals, and cannot create a correction.

## What we have measured

Four trials, run on recordings, not on phones.

**1. Learner clips marked correct as a whole.** Tilawa flagged 37 of 101. The flags
were mostly missing shaddah (14) and heavy/light (14), then ghunnah (7), qalqalah
(4), short vowels (4) and long vowels (1). The clips were marked by volunteers,
so some flags may be real mistakes the volunteers let pass. We do not know how
many. Only a qualified reviewer can tell us.

**2. Clips marked rule by rule.** 158 readers, one clip each, all reciting the
end of 5:109, on both engines. Full results and limits:
[rule evidence](rule-evidence.md).

| Rule, and the one place it was tested | Tilawa: caught / wrongly flagged | Muaalem: caught / wrongly flagged |
| --- | --- | --- |
| Full ghunnah, إِنَّكَ | 10 of 40 / 13 of 118 | 27 of 40 / 0 of 118 |
| Ikhfa, أَنتَ | 17 of 64 / 1 of 64 | 44 of 64 / 0 of 64 |
| Qalqalah when stopping, ٱلْغُيُوبِ | 27 of 58 / 9 of 100 | 56 of 58 / 9 of 100 |

**3. Fresh takes, marked by someone else.** 453 more recordings by the same
readers of the same words, with the marks QDAT's own authors gave.

| Rule | Tilawa: caught / wrongly flagged | Muaalem: caught / wrongly flagged |
| --- | --- | --- |
| Full ghunnah, إِنَّكَ | 29 of 95 / 36 of 358 | 82 of 95 / 3 of 358 |
| Ikhfa, أَنتَ | 46 of 222 / 0 of 229 | 128 of 222 / 0 of 229 |
| Madd before a hamza, لَنَآ إِ | does not judge it | 129 of 200 / 4 of 247 |

Tilawa misses most of these mistakes and sometimes corrects people who were
right. Muaalem did much better, now on two answer keys, one of them not its
makers' own. It still missed about two in five missed ikhfas. Neither can be
shown to learners.
Limits of both trials: one passage, one word for each rule, the same readers, and
no key a teacher of ours has checked. Tilawa's word trackers also learned from
QDAT, so trial 3 is not a blind test for it.

**4. Muaalem while the clip plays.** Judged live, it did as well on ghunnah and
ikhfa as with the whole clip, but wrongly flagged more madds (7 of 82, not 1).
Answers came about 1.4 seconds after the word, usually two words on, without
counting the internet. It needs a server: one at about $0.18 an hour follows about
two people. Details: [Muaalem live](muaalem-live.md).

## Rule by rule

"Makers' figure" is what Tilawa's authors
[publish](https://tilawa.dev/blog/tilawa-v5) for phone audio. Most were measured
by changing which sound was expected on a correct recording, not on people's real
mistakes. On the real mistakes we could test, it caught fewer: about 3 in 10
ghunnahs rather than 8, and 27 of 58 qalqalahs rather than 6 in 10.

| What a teacher corrects | Could Tilawa report it? | Makers' figure (caught) | Our evidence | Main gap |
| --- | --- | --- | --- | --- |
| Makhraj, letter swaps | Listed pairs only, such as ص/س and ق/ك | 58.8% | No false flags in 1,255 words; no real mistakes to test | Says which letter was heard, not how to fix the tongue or throat |
| Vowels (harakat) | Yes, one slip per word | 96.2% inside a word, 83.8% at the end | 24 doubtful flags in 1,253 words | No recordings with real vowel mistakes |
| Shaddah | Missing shaddah only | 82.3% | 14 flags on "correct" clips | Unknown how many were false |
| Madd | Only required long madds held too short | 83.7% | None for Tilawa. Muaalem: trial 3 | Natural madd, optional madds and over-long madds are not judged |
| Ghunnah, ikhfa | Yes, except idgham into و and ي | 79.4% | Tables above: weak | Idgham and iqlab not measured |
| Qalqalah | Yes | 61.4% | Table above: weak | Only one letter tested |
| Heavy and light | ر and ل only | 92.8% | 14 flags on "correct" clips | The seven heavy letters are not checked; our label list has no heavy/light label |
| Waqf endings | Partly: it notices a stop | None found | Only the qalqalah word above | Whether a stop is allowed is a teacher's ruling, not a sound |

Quran Muaalem reports more letter qualities. Beyond the tables above, we have not
measured it.

## Stages

Each stage has to pass before the next one's result counts. Work on them may
overlap.

### Stage 0: follow the words on real phones (built, not yet tested)

The 16 marked takes in [tilawa-shadow.md](tilawa-shadow.md), on one iPhone and
one mid-range Android.

**Passes when** there is no false correction on a clean take, it catches at least
as many planted mistakes as today's tutor, and the lesson stays smooth. **It
proves** only that the app knows which word is being recited. Every later stage
needs that, because a rule can only be judged on the right letter.

### Stage 1: evidence for each letter and rule (staff only, started)

Progress and method: [rule evidence](rule-evidence.md).

- Record results by rule, word and letter, for both engines. Done for Tilawa in
  the staff panel, and for both on recordings. Muaalem is built into the panel but
  has no server yet.
- Add planted-mistake takes for each rule: a short ghunnah, a light ص, a madd cut
  to two counts, a clear noon where ikhfa is due.
- Have a qualified teacher listen to the 37 flagged clips and say which flags are
  right.
- Measure the delay from the sound to the answer. "Live" fails if the answer
  comes after the learner has moved on.
- Keep "not sure" as a normal answer.

**Passes, one rule at a time, when** an engine tells right from wrong clearly
enough to be worth reviewers' time. A rule neither engine can hear needs a
different model or new training data, and that becomes its own piece of work.

### Stage 2: benchmark marked by qualified reviewers

The method is already written in the
[benchmark protocol](quran-acoustic-benchmark-protocol.md) and the
[dataset specification](pronunciation-dataset-spec.md), and the labelling page
exists. **The recordings and the reviewers do not.**

- A qualified teacher approves the label list, the recitation (Hafs first), and
  which mistakes matter most. Add heavy/light as its own label.
- Reciters give consent, with a date when recordings are deleted.
- Two qualified reviewers mark each recording without seeing each other's answers
  or the engine's. A third settles disagreements.
- Measure how often the reviewers agree. Where teachers disagree with each other,
  the app should not claim to know.
- Test only on reciters the engine and our settings have never met.

**Passes, one rule at a time, when** false corrections and missed mistakes are
both within limits the teachers set beforehand. Size matters: to support "wrongly
corrects fewer than 1 in 100", a rule needs about 300 correct examples with no
false flag at all. 16 takes can never show that.

### Stage 3: children and fast recitation

Tilawa's makers say neither is supported yet, so a pass on adults reading slowly
does not carry over.

- **Children.** Design guardian consent and a separate deletion rule first. Until
  then no child is recorded for this. Then repeat stage 2 with children's voices.
- **Fast recitation (hadr).** Repeat stage 2 at speed. Madd is judged against the
  reciter's own pace, so its limits may need to be set again.
- Report each group separately. An overall average would hide a failure.

**Until a group passes,** letter and tajweed checking stays off for it, and
children stay on the current tutor. The app should say it is not checking tajweed
rather than stay silent.

### Stage 4: learners, one rule at a time

- Release a rule only to the groups it passed for.
- A qualified teacher approves the wording, and when the tutor interrupts and
  when it waits for the end of the ayah.
- The learner can say "that was right", and a rule that starts misfiring can be
  switched off without a new release.
- The app names the rules it checks and the ones it does not.

**The goal is reached** when every rule in the table has passed, for adults,
children and fast recitation. Some rules may take new models, and we have no
honest date for those.

## Who is needed

| Who | For what |
| --- | --- |
| Two qualified reviewers, plus one to settle disagreements | Stage 2. One of them can start on the 37 clips in stage 1 |
| Sahil | Finding the reviewers, the phone takes, approving consent wording, merging |
| Reciters, adults first and later children with guardians | Stages 2 and 3 |
| Engineering | Recording by rule, the engine comparison, delay measurement, the learner release |

The reviewers take the longest to arrange, so start there.

## Not to be said before stage 4

- "Checks your tajweed", "corrects your pronunciation", or any score for either.
- Any of the makers' figures as if they were ours.
- That passing the 16 takes means letters or tajweed work.
