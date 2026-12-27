"""Staff reciting live: a few turns at a time, held in memory and nowhere else.

Only the last few seconds of sound are kept, and they go when the turn ends or
falls silent. Answers name a rule and a word number. What was heard is never
returned, logged or stored.
"""
from __future__ import annotations

import threading
import time
from collections import OrderedDict
from typing import Callable

import numpy as np

from live_rules import LiveJudge, Sound

SAMPLE_RATE = 16_000
WINDOW_SECONDS = 8
MAX_TURNS = 4
FORGET_AFTER_SECONDS = 30
# Less than this holds no sound worth asking about.
LEAST_SAMPLES = SAMPLE_RATE // 4


class Busy(Exception):
    """As many people as it can follow are already reciting."""


class _Turn:
    def __init__(self, judge: LiveJudge, now: float) -> None:
        self.judge = judge
        self.recent = np.zeros(0, dtype=np.float32)
        self.received = 0
        self.touched = now
        self.lock = threading.Lock()


class LiveSessions:
    def __init__(
        self,
        hear: Callable[[np.ndarray, int], list[Sound]],
        words: Callable[[int, int], tuple[str, ...]],
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._hear = hear
        self._words = words
        self._clock = clock
        self._turns: OrderedDict[str, _Turn] = OrderedDict()
        self._lock = threading.Lock()
        self._forgetting = False

    def _drop_old(self) -> None:
        """Called with the lock held."""
        now = self._clock()
        for old in [key for key, turn in self._turns.items() if now - turn.touched >= FORGET_AFTER_SECONDS]:
            del self._turns[old]

    def _forget_later(self) -> None:
        """Called with the lock held. Sound must go on time even if nobody ever asks again."""
        if self._forgetting or not self._turns:
            return
        oldest = min(turn.touched for turn in self._turns.values())
        timer = threading.Timer(max(0.01, oldest + FORGET_AFTER_SECONDS - self._clock()), self._forget)
        timer.daemon = True
        self._forgetting = True
        timer.start()

    def _forget(self) -> None:
        with self._lock:
            self._forgetting = False
            self._drop_old()
            self._forget_later()

    def _turn(self, turn_id: str, surah: int, ayah: int, from_word: int, now: float) -> _Turn:
        with self._lock:
            self._drop_old()
            turn = self._turns.get(turn_id)
            if turn is None:
                if len(self._turns) >= MAX_TURNS:
                    raise Busy
                turn = self._turns[turn_id] = _Turn(
                    LiveJudge(list(self._words(surah, ayah)), from_word=from_word - 1), now
                )
            turn.touched = now
            self._forget_later()
            return turn

    def drop(self, turn_id: str) -> None:
        """The reciter withdrew: the sound goes now, and nothing more is worked out from it."""
        with self._lock:
            self._turns.pop(turn_id, None)

    def add(self, turn_id: str, surah: int, ayah: int, samples: np.ndarray, ended: bool, from_word: int = 1) -> dict:
        """Takes the newest sound and answers for any words it settled."""
        turn = self._turn(turn_id, surah, ayah, from_word, self._clock())
        try:
            with turn.lock:
                began = self._clock()
                turn.received += samples.size
                turn.recent = np.concatenate([turn.recent, samples])[-WINDOW_SECONDS * SAMPLE_RATE:]
                answers = []
                if turn.recent.size >= LEAST_SAMPLES:
                    since = (turn.received - turn.recent.size) / SAMPLE_RATE
                    sounds = [(s, since + a, since + b) for s, a, b in self._hear(turn.recent, SAMPLE_RATE)]
                    answers = turn.judge.look(sounds, since, ended)
                return {
                    "totalWords": len(turn.judge.written),
                    "answers": [{"rule": rule, "word": word + 1, "right": right} for rule, word, right in answers],
                    # When each word was last heard to start and end, to time the answers by.
                    "words": [
                        {"word": index + 1, "startMs": round(word[0][1] * 1000), "endMs": round(word[-1][2] * 1000)}
                        for index, word in enumerate(turn.judge.words) if word
                    ],
                    "heardMs": round(turn.received / SAMPLE_RATE * 1000),
                    "computeMs": round((self._clock() - began) * 1000),
                }
        finally:
            if ended:
                with self._lock:
                    self._turns.pop(turn_id, None)
