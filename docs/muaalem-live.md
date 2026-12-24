# Quran Muaalem while someone recites (staff only)

Stage 1 of the [roadmap](roadmap.md). Muaalem caught far more mistakes than Tilawa
in our [trials](rule-evidence.md), but only after each clip had finished. Can it
answer during recitation, and what would that cost? **Nothing here is for
learners, and nothing here means the app checks tajweed.**

Only the revision pinned in this repository is used, which its page marks MIT.
Later revisions have stricter terms. Do not move the pin. Expected sounds come
from `quran-transcript` 0.6.4, also MIT; read the licence before moving that too.

## Results on recordings, 24 December 2026

The clips from both trials, with the model never given sound that had not been
recited yet. It listened every half second to the last eight seconds, judged each
word once two sounds of the next had come, and could not change its mind.

**First trial's clips: 158 clips, 152 people**

| Rule | Muaalem live: caught / wrongly flagged | Tilawa live: caught / wrongly flagged |
| --- | --- | --- |
| Full ghunnah | 26 of 40 / 0 of 118 | 10 of 40 / 13 of 118 |
| Ikhfa | 41 of 64 / 0 of 64 | 17 of 64 / 1 of 64 |
| Ikhfa held, but with a clear noon | 0 of 29 | 0 of 29 |
| Qalqalah when stopping | 48 of 58 / 8 of 100 | 27 of 58 / 9 of 100 |

**Second trial's: one clip from each of 151 readers**

| Rule | Muaalem live: caught / wrongly flagged | Tilawa live: caught / wrongly flagged |
| --- | --- | --- |
| Full ghunnah | 22 of 32 / 1 of 119 | 13 of 32 / 12 of 119 |
| Ikhfa | 38 of 76 / 0 of 74 | 15 of 76 / 0 of 74 |
| Madd before a hamza | 51 of 67 / 7 of 82 | does not judge it |

- **Ghunnah and ikhfa lose almost nothing by being judged live.**
- **Madd does.** With the whole clip Muaalem wrongly flagged 1 of 82, live 7 of 82.
  It judges length against the reciter's pace, which it has not heard yet. Madd
  should wait for the end of the ayah.
- Seven of the ten qalqalahs it missed were recordings that stop before the
  letter. It gave no answer for those, which is right.
- **Letters, vowels and shaddah** (first trial's clips, correct words only): it
  wrongly flagged 23, 15 and 11 of 1,255, 1,253 and 316, and would not say for 50,
  84 and 4 more. There were almost no real mistakes of these kinds, so whether it
  catches them is unknown.

## How long after the word

Clips played at the speed they were recited, through the app's own listener and
the real worker, on one server with four processor cores and no graphics card.

| Reciting at once | Middle answer after the word ends | 9 in 10 within | Model's share |
| --- | --- | --- | --- |
| 1 | 1.4 s | 1.9 s | 0.4 s |
| 2 | 1.9 s | 2.8 s | 0.7 s |
| 3 | 2.2 s | 3.1 s | 0.8 s |

By then the reciter has usually begun two more words. **So it can answer during
the ayah, but not on the letter.** Most of the wait is not the model: the next word
has to begin, and sound goes up every half second. A faster machine could save at
most about 0.4 s. Tilawa on the same clips answered in 0.6 to 0.7 s, before counting
the phone's own work.

Not included: the internet between the phone, our server and the worker. The panel
measures that. Rows 1 and 2 use the exact versions in `requirements.txt`; row 3 used
newer ones.

## Cost and hosting

Rounding the same weights to 16 bits made the model about three times faster here
and changed four of about 400 flags. It needs a processor with Intel's AMX. With that,
**no graphics card is needed for staff testing.**

| Machine | Price | Measured? |
| --- | --- | --- |
| [AWS c7i.xlarge](https://www.doit.com/compute/spot/us-east-1/c7i.xlarge): 4 vCPU, 8 GB, [has AMX](https://aws.amazon.com/ec2/instance-types/c7i/) | $0.1785 an hour, about $130 a month if never switched off | On a similar 4-core machine, not on AWS |
| [RunPod RTX 4090](https://www.runpod.io/gpu-models/rtx-4090) | $0.89 an hour | No |
| [RunPod L4](https://hackceleration.com/labs/runpod-pricing) | about $0.69 an hour | No |

Prices were looked up on 24 December 2026 and move. Taxes, storage and traffic are
extra. The model used 4.4 GB of memory at its peak.

- **Staff testing:** a few hours on the first machine costs about a dollar,
  if it is switched off afterwards.
- **Learners:** one such machine follows about two people. A hundred reciting at
  once would need about fifty, near $9 an hour. A graphics card should be far
  cheaper for each person, but that has not been measured. Tilawa costs nothing to
  run, because it is on the phone.
- It cannot run on Vercel.

## The staff trial in the app

Same build flag and admin check as the [Tilawa shadow](tilawa-shadow.md), and off
until the server has somewhere to send the sound.

1. On the machine, run the container described in the
   [worker's README](../services/quran-acoustic-evaluator-python/README.md) with
   `QURAN_ACOUSTIC_LIVE=1`, `QURAN_ACOUSTIC_HALF_PRECISION=1`, a long random
   `QURAN_EVALUATOR_API_KEY`, and `QURAN_ACOUSTIC_REQUIRE_CUDA=0` if it has no
   graphics card. Put HTTPS in front: it carries voices and the key.
2. In Vercel, for **Preview only**, set `MUAALEM_LIVE_URL` to
   `https://<host>/v1/shadow/live` and `MUAALEM_LIVE_API_KEY` to the same key.
3. In the panel, tick **Also check letters and tajweed rules**, then **Also ask
   Quran Muaalem**, before starting the tutor.
4. Mark each take first, as for Tilawa. Both are scored on the same takes and the
   same words. **Copy results** includes the times.

**Privacy.** The recitation leaves the phone, so it is for adult staff who have
ticked the box, on their own voice. It passes through our server to the worker,
which keeps the last eight seconds in memory and drops them when the take ends, or
30 seconds after losing contact.
Nothing is written down or logged. Back come rule names, word numbers and times,
never what was heard. Learners and children are never sent.

**The lesson is not touched.** The trial has its own connection, so a slow answer
cannot hold up the tutor's. If the worker fails, the row says "no answer".

## What this does not show

- One passage of eight words, the same readers as before, and marks no teacher of
  ours has checked.
- A reciter who goes back, fast recitation, children, or a real phone.
- Much about long ayahs. It kept its place through 2:255, 36:12 and the first 75
  seconds of 24:35, read by one well-known reciter. It still flagged 8 of 269
  judgements, 3 of them madds in 2:255. Taking that reading as correct, all 8 are
  false.
- Heavy and light. Muaalem hears it, but we have not wired it up or measured it.
- "Correct text raised no flag in any of the 6,236 ayahs" checks our rules, not
  anyone's voice.

## Repeating it

```bash
python3 scripts/rule-trial/listen.py /tmp/rules
```

```bash
python3 scripts/rule-trial/live.py /tmp/rules
```

```bash
MUAALEM_LIVE_API_KEY=key npx tsx scripts/rule-trial/realtime.ts /tmp/rules http://127.0.0.1:4318/v1/shadow/live 1 6
```

`/tmp/rules` is made as in [rule evidence](rule-evidence.md). The last step needs
the worker running.
