#!/usr/bin/env python3
"""Offline evidence by tajweed rule, on published recordings. Staff only.

  prepare <bench.parquet> <dir>  recordings and the answer key, rule by rule
  takes <bench.parquet> <dir> <qdat.parquet>...
                                 fresh takes and QDAT's own marks instead
  muaalem <dir> [part of parts]  what Quran Muaalem claims about each
  score   <dir>                  the table in docs/rule-evidence.md

`tilawa.ts` beside this file writes Tilawa's claims. The recordings and every
output stay outside the repository. See docs/rule-evidence.md.
"""
import collections
import hashlib
import json
import random
import re
import subprocess
import sys
from pathlib import Path

# The end of 5:109, correctly recited, in the answer key's own sound spelling.
# Repeats are length: four ن is a full ghunnah, ں is ikhfa, ڇ is qalqalah.
FIRST_WORD = 8
WRITTEN = ["قَاالُۥۥ", "لَاا", "عِلمَ", "لَنَاا", "ءِننننَكَ", "ءَںںںتَ", "عَللَاامُ", "لغُيُۥۥبڇ"]
LANA, INNA, ANTA, ALLAM, GHUYUB = 3, 4, 5, 6, 7

# QDAT marks three things, 1 for done and 0 for not: the rule and word each is about.
QDAT_MARKS = {
    "separate_tide": ("madd, before a hamza", LANA),
    "the_tight_noon": ("ghunnah", INNA),
    "concealment": ("ikhfa", ANTA),
}
TAKES_PER_READER = 3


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
        if index == LANA:
            # Some ways of reciting Hafs keep this madd short. These readers were asked to hold it.
            add("madd, before a hamza", said.count("ا") >= 4)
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


def claimed_as(rule):
    """The name an engine's claim about this rule goes by. Ikhfa is a kind of ghunnah."""
    return rule.split(",")[0].replace("ikhfa", "ghunnah")


def write_wav(path, audio):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", "pipe:0", "-ac", "1", "-ar", "16000", str(path)],
                   input=audio, check=True)


def takes(bench, folder, parquets):
    """A few takes from every reader, none of them in the benchmark, with QDAT's own marks.

    Readers repeat the ayah up to ten times and are marked almost the same each
    time, so more takes would look like more evidence than they are. Some
    recordings are in QDAT twice, even under two readers. Those readers count as
    one, and a rule the two copies are marked differently for is left out.
    """
    import pyarrow.parquet as pq

    folder.mkdir(parents=True, exist_ok=True)
    used = set(pq.read_table(bench, columns=["id"])["id"].to_pylist())
    copies = collections.defaultdict(list)
    for parquet in parquets:
        for row in pq.read_table(parquet).to_pylist():
            copies[hashlib.sha256(row["audio"]["bytes"]).hexdigest()].append(row)

    same = {}

    def reader(name):
        while same.setdefault(name, name) != name:
            name = same[name]
        return name

    for rows in copies.values():
        for row in rows:
            same[reader(row["original_id"].split("_")[0])] = reader(rows[0]["original_id"].split("_")[0])

    by_reader = collections.defaultdict(list)
    for digest, rows in sorted(copies.items()):
        if not any(row["id"] in used for row in rows):
            by_reader[reader(rows[0]["original_id"].split("_")[0])].append(rows)
    clips = []
    for name, recordings in sorted(by_reader.items()):
        for rows in recordings[:TAKES_PER_READER]:
            key = []
            for column, (rule, index) in QDAT_MARKS.items():
                marks = {row[column] for row in rows}
                key.append((rule, FIRST_WORD + index, bool(marks.pop()) if len(marks) == 1 and None not in marks else None))
            wav = f"{rows[0]['id']}.wav"
            write_wav(folder / wav, rows[0]["audio"]["bytes"])
            clips.append({"file": wav, "surah": 5, "ayah": 109, "age": rows[0]["age"], "reader": name, "key": key})
    (folder / "clips.json").write_text(json.dumps(clips))
    print(len(clips), "clips from", len(by_reader), "readers")


def prepare(parquet, folder):
    import pyarrow.parquet as pq

    folder.mkdir(parents=True, exist_ok=True)
    clips = []
    for number, row in enumerate(pq.read_table(parquet).to_pylist()):
        words = row["phonetic_transcript"].split()
        if len(words) != len(WRITTEN):
            continue  # one reader repeated a sound; its words cannot be matched up
        wav = folder / f"{number}.wav"
        write_wav(wav, row["audio"]["bytes"])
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
            {"rule": claimed_as(rule), "word": word}
            for rule, word, ok in facts(split_words(heard)) if ok is False
        ]
    (folder / f"claims-muaalem-{part}.json").write_text(json.dumps(claims))


def interval(marks):
    """Where the true rate plausibly lies (95%), by drawing whole readers again and again, never single clips."""
    readers = collections.defaultdict(list)
    for name, flagged in marks:
        readers[name].append(flagged)
    groups, draw, rates = list(readers.values()), random.Random(0), []
    flags = sum(flagged for _, flagged in marks)
    if flags in (0, len(marks)):
        # Drawing again can only repeat a perfect result. This is what that many readers can rule out.
        edge = 0.025 ** (1 / len(groups))
        return f"{'0% to ' if not flags else ''}{1 - edge if not flags else edge:.0%}{'' if not flags else ' to 100%'}, {len(groups)} readers"
    for _ in range(2000):
        picked = [flagged for group in draw.choices(groups, k=len(groups)) for flagged in group]
        rates.append(sum(picked) / len(picked))
    rates.sort()
    return f"{rates[50]:.0%} to {rates[1949]:.0%}, {len(groups)} readers"


def score(folder):
    clips = json.loads((folder / "clips.json").read_text())
    for engine in ("tilawa", "muaalem"):
        claims = {}
        for path in sorted(folder.glob(f"claims-{engine}-*.json")):
            claims.update(json.loads(path.read_text()))
        if not claims:
            continue
        count, late = collections.defaultdict(list), []
        for clip in clips:
            made = {(claim["rule"], claim["word"]): claim for claim in claims[clip["file"]]}
            for rule, word, ok in clip["key"]:
                if ok is None:
                    continue
                claim = made.get((claimed_as(rule), word))
                count[rule, bool(ok)].append((clip.get("reader", clip["file"]), claim is not None))
                if claim and "wordsLater" in claim:
                    late.append(claim["wordsLater"])
        print(f"\n{engine}, {len(claims)} clips\n\n| Rule | Mistakes caught | Correct readings flagged |\n| --- | --- | --- |")
        for rule in sorted({rule for rule, _ in count}):
            cells = []
            for ok in (False, True):
                marks = count[rule, ok]
                rate = f" ({interval(marks)})" if marks else ""
                cells.append(f"{sum(flagged for _, flagged in marks)} of {len(marks)}{rate}")
            print(f"| {rule} | {cells[0]} | {cells[1]} |")
        if late:
            print("\nwords later:", sorted(collections.Counter(late).items()))


if __name__ == "__main__":
    command, *rest = sys.argv[1:] or [""]
    if command == "prepare":
        prepare(rest[0], Path(rest[1]))
    elif command == "takes":
        takes(rest[0], Path(rest[1]), rest[2:])
    elif command == "muaalem":
        muaalem(Path(rest[0]), *(int(value) for value in rest[1:3] or (0, 1)))
    elif command == "score":
        score(Path(rest[0]))
    else:
        sys.exit(__doc__)
