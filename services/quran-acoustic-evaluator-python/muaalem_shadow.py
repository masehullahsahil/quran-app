"""Shadow-only inference helpers for the Muaalem Quran acoustic model."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Iterable

import numpy as np

DEFAULT_MODEL_ID = "obadx/muaalem-model-v3_2"
DEFAULT_MODEL_REVISION = "01a1ef9fbe40d144ef845101e89ff924aed3fef5"
PAD_TOKEN_ID = 0
# The model answers once for every 40 ms of sound.
FRAME_SECONDS = 0.04


def select_device(cuda_available: bool, require_cuda: bool) -> str:
    if require_cuda and not cuda_available:
        raise RuntimeError("CUDA is required for the Muaalem shadow deployment")
    return "cuda" if cuda_available else "cpu"


def collapse_ctc_frames(
    token_ids: Iterable[int],
    posteriors: Iterable[float],
    blank_id: int = PAD_TOKEN_ID,
) -> tuple[list[int], list[float]]:
    """Greedily collapse CTC frames and retain one posterior per emitted token."""
    collapsed_ids: list[int] = []
    collapsed_posteriors: list[float] = []
    previous: int | None = None
    run_posterior = 0.0
    for raw_token_id, raw_posterior in zip(token_ids, posteriors, strict=True):
        token_id = int(raw_token_id)
        posterior = float(raw_posterior)
        if previous is not None and token_id != previous:
            if previous != blank_id:
                collapsed_ids.append(previous)
                collapsed_posteriors.append(run_posterior)
            run_posterior = 0.0
        previous = token_id
        run_posterior = max(run_posterior, posterior)
    if previous is not None and previous != blank_id:
        collapsed_ids.append(previous)
        collapsed_posteriors.append(run_posterior)
    return collapsed_ids, collapsed_posteriors


def heard_sounds(
    token_ids: Iterable[int],
    id_to_token: dict[int, str],
    blank_id: int = PAD_TOKEN_ID,
) -> list[tuple[str, float, float]]:
    """The same greedy collapse, with when each sound began and ended, in seconds."""
    sounds: list[tuple[str, float, float]] = []
    previous = blank_id
    for frame, token_id in enumerate(token_ids):
        end = (frame + 1) * FRAME_SECONDS
        if token_id != blank_id and token_id == previous:
            sounds[-1] = (*sounds[-1][:2], end)
        elif token_id != blank_id:
            sounds.append((id_to_token[token_id], frame * FRAME_SECONDS, end))
        previous = token_id
    return sounds


def decode_level(
    token_ids: Iterable[int],
    posteriors: Iterable[float],
    id_to_token: dict[int, str],
) -> dict[str, Any]:
    collapsed_ids, collapsed_posteriors = collapse_ctc_frames(
        token_ids, posteriors
    )
    tokens = [id_to_token[token_id] for token_id in collapsed_ids]
    return {
        "tokens": tokens,
        # These are raw greedy CTC posteriors, not calibrated correctness scores.
        # tokenPosteriors is parallel to tokens (one collapsed posterior per
        # emitted token). The Node service discards it unless the
        # consent-gated research retention path is active.
        "tokenPosteriors": collapsed_posteriors,
        "meanPosterior": (
            sum(collapsed_posteriors) / len(collapsed_posteriors)
            if collapsed_posteriors
            else 0.0
        ),
    }


class MuaalemShadowRuntime:
    """Loads Muaalem only when the explicitly configured shadow mode is enabled."""

    def __init__(
        self,
        model_id: str = DEFAULT_MODEL_ID,
        revision: str = DEFAULT_MODEL_REVISION,
        require_cuda: bool = False,
        half_precision: bool = False,
    ) -> None:
        self.model_id = model_id
        self.revision = revision
        self.require_cuda = require_cuda
        self.half_precision = half_precision
        self.feature_extractor = None
        self.model = None
        self.device = None
        self.vocabulary: dict[str, dict[int, str]] = {}

    @property
    def ready(self) -> bool:
        return self.model is not None

    def load(self) -> None:
        import torch
        from huggingface_hub import hf_hub_download
        from transformers import AutoFeatureExtractor

        from muaalem_model import MuaalemConfig, MuaalemForMultiLevelCTC

        config = MuaalemConfig.from_pretrained(
            self.model_id, revision=self.revision
        )
        self.feature_extractor = AutoFeatureExtractor.from_pretrained(
            self.model_id, revision=self.revision
        )
        self.model = MuaalemForMultiLevelCTC.from_pretrained(
            self.model_id, config=config, revision=self.revision
        ).eval()
        self.device = torch.device(
            select_device(torch.cuda.is_available(), self.require_cuda)
        )
        self.model.to(self.device)
        if self.half_precision:
            # The same pinned weights, rounded to 16 bits: about three times
            # faster on a server processor that has AMX.
            self.model.to(torch.bfloat16)
        vocabulary_path = Path(
            hf_hub_download(
                self.model_id, "vocab.json", revision=self.revision
            )
        )
        raw_vocabulary = json.loads(vocabulary_path.read_text(encoding="utf-8"))
        self.vocabulary = {
            level: {int(token_id): token for token, token_id in tokens.items()}
            for level, tokens in raw_vocabulary.items()
        }

    def _logits(self, samples: np.ndarray, sample_rate: int) -> dict[str, Any]:
        if not self.ready or self.feature_extractor is None or self.device is None:
            raise RuntimeError("Muaalem shadow model is not loaded")
        import torch

        inputs = self.feature_extractor(
            samples, sampling_rate=sample_rate, return_tensors="pt"
        )
        model_inputs = {
            key: value.to(
                self.device,
                self.model.dtype if value.is_floating_point() else None,
            )
            for key, value in inputs.items()
        }
        with torch.inference_mode():
            return self.model(**model_inputs).logits

    def hear(
        self, samples: np.ndarray, sample_rate: int
    ) -> list[tuple[str, float, float]]:
        """The sounds alone, with their times. For following someone live."""
        best = self._logits(samples, sample_rate)["phonemes"][0].argmax(dim=-1)
        return heard_sounds(best.cpu().tolist(), self.vocabulary["phonemes"])

    def analyze(self, samples: np.ndarray, sample_rate: int) -> dict[str, Any]:
        import torch

        levels: dict[str, dict[str, Any]] = {}
        for level, logits in self._logits(samples, sample_rate).items():
            if level not in self.vocabulary:
                continue
            probabilities = torch.softmax(logits[0].float(), dim=-1)
            frame_posteriors, frame_ids = probabilities.max(dim=-1)
            levels[level] = decode_level(
                frame_ids.detach().cpu().tolist(),
                frame_posteriors.detach().cpu().tolist(),
                self.vocabulary[level],
            )
        return levels
