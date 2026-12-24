#!/usr/bin/env python3
"""How soon, and how well, Quran Muaalem judges a rule while the ayah is still being recited.

  live.py <dir>...    after `listen.py <dir>` and, to compare, `tilawa.ts <dir> ...`

"Late by" runs from the end of the word to the answer, on the recording's own
clock. The time the model took to work is added, the network is not.
"""
import collections
import json
import statistics
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
sys.path[:0] = [str(HERE.parent), str(HERE.parents[2] / "services/quran-acoustic-evaluator-python")]
from live_rules import LiveJudge, follow
from trial import FIRST_WORD, claimed_as, interval

WRITTEN = ["قَاالُۥۥ", "لَاا", "عِلمَ", "لَنَاااا", "ءِننننَكَ", "ءَںںںتَ", "عَللَاامُ", "لغُيُۥۥبڇ"]


def load(folder, pattern):
    out = {}
    for path in sorted(folder.glob(pattern)):
        out.update(json.loads(path.read_text()))
    return out


def judge(clip, settle):
    """Every answer as {(rule, word): (right?, when, how long the model took)}."""
    live, answers = LiveJudge(WRITTEN, settle), {}
    for look in clip["looks"]:
        now = look["at"]
        for rule, word, ok in live.look(look["sounds"], max(0, now - 8), now >= clip["length"]):
            answers[claimed_as(rule), FIRST_WORD + word] = (ok, now, look["took"])
    return answers


def spread(values):
    values = sorted(values)
    return f"{statistics.median(values):.1f} s, 9 in 10 within {values[int(len(values) * 0.9)]:.1f} s" if values else "none"


def report(folder):
    clips = json.loads((folder / "clips.json").read_text())
    heard = load(folder, "heard-*.json")
    clips = [clip for clip in clips if clip["file"] in heard]
    ends = {file: [word[-1][2] if word else None for word in follow(clip["whole"], WRITTEN)[0]] for file, clip in heard.items()}
    starts = {file: [word[0][1] if word else None for word in follow(clip["whole"], WRITTEN)[0]] for file, clip in heard.items()}
    print(f"\n{folder}: {len(clips)} clips")
    took = [look["took"] for clip in heard.values() for look in clip["looks"]]
    print("one look:", spread(took), "| work for each second recited:", round(sum(took) / sum(c["length"] for c in heard.values()), 2))

    def table(name, answers_of):
        count, late, on, silent = collections.defaultdict(list), [], [], 0
        for clip in clips:
            answers = answers_of(clip["file"])
            for rule, word, ok in clip["key"]:
                if ok is None or claimed_as(rule) in ("makhraj", "vowels", "shaddah"):
                    continue
                claim = answers.get((claimed_as(rule), word))
                silent += claim is None
                count[rule, bool(ok)].append((clip.get("reader", clip["file"]), bool(claim) and claim[0] is False))
                end = ends[clip["file"]][word - FIRST_WORD]
                if claim and claim[0] is False and end:
                    late.append(claim[1] + claim[2] - end)
                    on.append(sum(1 for start in starts[clip["file"]][word - FIRST_WORD + 1:] if start and start < claim[1] + claim[2]))
        print(f"\n{name}; no answer for {silent}\n\n| Rule | Mistakes caught | Correct readings flagged |\n| --- | --- | --- |")
        for rule in sorted({rule for rule, _ in count}):
            cells = [f"{sum(f for _, f in marks)} of {len(marks)}" + (f" ({interval(marks)})" if marks else "") for marks in (count[rule, False], count[rule, True])]
            print(f"| {rule} | {cells[0]} | {cells[1]} |")
        print("late by:", spread(late), "| words begun since:", sorted(collections.Counter(on).items()))

    for settle in (1, 2, 4, 6):
        table(f"Muaalem live, {settle} sounds later", lambda file: judge(heard[file], settle))

    def whole(file):
        live = LiveJudge(WRITTEN)
        return {(claimed_as(rule), FIRST_WORD + word): (ok, heard[file]["length"], 0) for rule, word, ok in live.look(heard[file]["whole"], ended=True)}
    table("Muaalem, whole clip", whole)

    tilawa = load(folder, "claims-tilawa-*.json")
    if tilawa:
        table("Tilawa live", lambda file: {(claim["rule"], claim["word"]): (False, claim["at"], 0) for claim in tilawa[file]})


for name in sys.argv[1:]:
    report(Path(name))
