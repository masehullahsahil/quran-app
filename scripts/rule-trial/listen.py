#!/usr/bin/env python3
"""Plays each clip to Quran Muaalem as if someone were reciting it now.

  listen.py <dir> [part of parts]

Every half second it hears the last eight seconds and nothing later, and what it
heard, and how long that took, is written to `heard-N.json`. `live.py` judges
those afterwards, so a change to the judging does not mean listening again.
"""
import json
import sys
import time
from pathlib import Path

import soundfile
import torch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services/quran-acoustic-evaluator-python"))
from muaalem_shadow import MuaalemShadowRuntime

EVERY_SECONDS, WINDOW_SECONDS = 0.5, 8


def main(folder, part=0, parts=1):
    torch.set_num_threads(max(1, torch.get_num_threads() // parts))
    runtime = MuaalemShadowRuntime(half_precision=True)
    runtime.load()
    out = {}
    for clip in json.loads((folder / "clips.json").read_text())[part::parts]:
        samples, rate = soundfile.read(folder / clip["file"], dtype="float32")
        length, looks, now = len(samples) / rate, [], EVERY_SECONDS
        while True:
            now = min(now, length)
            since = max(0, now - WINDOW_SECONDS)
            began = time.perf_counter()
            sounds = runtime.hear(samples[int(since * rate):int(now * rate)], rate)
            took = time.perf_counter() - began
            looks.append({"at": now, "took": took, "sounds": [(s, since + a, since + b) for s, a, b in sounds]})
            if now >= length:
                break
            now += EVERY_SECONDS
        whole = looks[-1]["sounds"] if length <= WINDOW_SECONDS else runtime.hear(samples, rate)
        out[clip["file"]] = {"length": length, "looks": looks, "whole": whole}
    (folder / f"heard-{part}.json").write_text(json.dumps(out))


if __name__ == "__main__":
    main(Path(sys.argv[1]), *(int(value) for value in sys.argv[2:4]))
