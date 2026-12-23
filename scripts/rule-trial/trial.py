#!/usr/bin/env python3
"""Offline evidence by tajweed rule, on published recordings. Staff only.

  prepare <qdat.parquet> <dir>   recordings and the answer key, rule by rule
  muaalem <dir> [part of parts]  what Quran Muaalem claims about each
  score   <dir>                  the table in docs/rule-evidence.md

`tilawa.ts` beside this file writes Tilawa's claims. The recordings and every
output stay outside the repository. See docs/rule-evidence.md.
"""
import collections
import json
import re
import subprocess
import sys
from pathlib import Path

# The end of 5:109, correctly recited, in the answer key's own sound spelling.
# Repeats are length: four ن is a full ghunnah, ں is ikhfa, ڇ is qalqalah.
FIRST_WORD = 8
WRITTEN = ["قَاالُۥۥ", "لَاا", "عِلمَ", "لَنَاا", "ءِننننَكَ", "ءَںںںتَ", "عَللَاامُ", "لغُيُۥۥبڇ"]
INNA, ANTA, ALLAM, GHUYUB = 4, 5, 6, 7


def letters(word):
    """The consonants alone, so length and vowels do not count as a letter swap."""
    word = re.sub("[َُِاۥۦڇ]", "", word).replace("ں", "ن")
    return re.sub(r"(.)\1+", r"\1", word)


def facts(words):
    """Each rule in each word as (rule, word, right?). None means it cannot be said."""
    out = []
    for index, (said, written) in enumerate(zip(words, WRITTEN)):
        def add(rule, ok, at=FIRST_WORD + index):
            out.append((rule, at, ok))
        same_letters = letters(said) == letters(written)
        add("makhraj", same_letters or None)
        add("vowels", re.findall("[َُِ]", said) == re.findall("[َُِ]", written) if same_letters else None)
        if index in (INNA, ALLAM):
            add("shaddah", True if re.search("نن|لل", said) else False)
        if index == INNA:
            add("ghunnah", "نننن" in said)
        if index == ANTA:
            clear, held = "ں" not in said, "ننن" in said
            add("ikhfa, noon held but clear" if clear and held else "ikhfa", not clear if "ںںں" in said or clear else None)
        if index == GHUYUB:
            add("qalqalah", "ڇ" in said)
            # Two, four or six counts are all allowed at this stop.
            add("madd", True if said.count("ۥ") >= 2 else None)
    return out


def prepare(parquet, folder):
    import pyarrow.parquet as pq

    folder.mkdir(parents=True, exist_ok=True)
    clips = []
    for number, row in enumerate(pq.read_table(parquet).to_pylist()):
        words = row["phonetic_transcript"].split()
        if len(words) != len(WRITTEN):
            continue  # one reader repeated a sound; its words cannot be matched up
        wav = folder / f"{number}.wav"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", "pipe:0", "-ac", "1", "-ar", "16000", str(wav)],
                       input=row["audio"]["bytes"], check=True)
        clips.append({"file": wav.name, "surah": 5, "ayah": 109, "age": row["age"], "key": facts(words)})
    (folder / "clips.json").write_text(json.dumps(clips))
    print(len(clips), "clips")


def split_words(heard):
    """Cuts one run of sounds into the written words, by the cheapest alignment."""
    target = [(char, index) for index, word in enumerate(WRITTEN) for char in word]
    rows, columns = len(heard) + 1, len(target) + 1
    cost = [[0] * columns for _ in range(rows)]
    for i in range(rows):
        for j in range(columns):
            if i and j:
                cost[i][j] = min(cost[i - 1][j - 1] + (heard[i - 1] != target[j - 1][0]) * 1.5,
                                 cost[i - 1][j] + 1, cost[i][j - 1] + 1)
            else:
                cost[i][j] = i + j
    words = [""] * len(WRITTEN)
    i, j = len(heard), len(target)
    while i:
        if j and cost[i][j] == cost[i - 1][j - 1] + (heard[i - 1] != target[j - 1][0]) * 1.5:
            i, j = i - 1, j - 1
            words[target[j][1]] = heard[i] + words[target[j][1]]
        elif cost[i][j] == cost[i - 1][j] + 1:
            i -= 1
            at = target[max(0, j - 1)][1]
            words[at] = heard[i] + words[at]
        else:
            j -= 1
    return words


def muaalem(folder, part, parts):
    import soundfile
    import torch

    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services/quran-acoustic-evaluator-python"))
    from muaalem_shadow import MuaalemShadowRuntime

    torch.set_num_threads(max(1, torch.get_num_threads() // parts))
    runtime = MuaalemShadowRuntime()
    runtime.load()
    claims = {}
    for clip in json.loads((folder / "clips.json").read_text())[part::parts]:
        samples, rate = soundfile.read(folder / clip["file"], dtype="float32")
        heard = "".join(runtime.analyze(samples, rate)["phonemes"]["tokens"])
        claims[clip["file"]] = [
            {"rule": rule.split(",")[0].replace("ikhfa", "ghunnah"), "word": word}
            for rule, word, ok in facts(split_words(heard)) if ok is False
        ]
    (folder / f"claims-muaalem-{part}.json").write_text(json.dumps(claims))


def score(folder):
    clips = json.loads((folder / "clips.json").read_text())
    for engine in ("tilawa", "muaalem"):
        claims = {}
        for path in sorted(folder.glob(f"claims-{engine}-*.json")):
            claims.update(json.loads(path.read_text()))
        if not claims:
            continue
        count, late = collections.Counter(), []
        for clip in clips:
            made = {(claim["rule"], claim["word"]): claim for claim in claims[clip["file"]]}
            for rule, word, ok in clip["key"]:
                if ok is None:
                    continue
                claim = made.get(("ghunnah" if rule.startswith("ikhfa") else rule, word))
                count[rule, bool(ok), claim is not None] += 1
                if claim and "wordsLater" in claim:
                    late.append(claim["wordsLater"])
        print(f"\n{engine}, {len(claims)} clips\n\n| Rule | Mistakes caught | Correct readings flagged |\n| --- | --- | --- |")
        for rule in dict.fromkeys(rule for rule, _, _ in sorted(count)):
            wrong, right = (sum(count[rule, ok, flagged] for flagged in (True, False)) for ok in (False, True))
            print(f"| {rule} | {count[rule, False, True]} of {wrong} | {count[rule, True, True]} of {right} |")
        if late:
            print("\nwords later:", sorted(collections.Counter(late).items()))


if __name__ == "__main__":
    command, *rest = sys.argv[1:] or [""]
    if command == "prepare":
        prepare(rest[0], Path(rest[1]))
    elif command == "muaalem":
        muaalem(Path(rest[0]), *(int(value) for value in rest[1:3] or (0, 1)))
    elif command == "score":
        score(Path(rest[0]))
    else:
        sys.exit(__doc__)
