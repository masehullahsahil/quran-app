"""Optional calibrated classifier and shadow-only Muaalem worker."""
import base64
import os
import secrets
from pathlib import Path
from typing import Annotated

import numpy as np
import torch
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
from transformers import AutoFeatureExtractor, Wav2Vec2Model

from live_sessions import Busy, LiveSessions
from muaalem_shadow import MuaalemShadowRuntime
from recited_words import recited_words

MODEL_NAME = os.getenv("QURAN_PHONEME_BACKBONE", "facebook/wav2vec2-xls-r-300m")
HEAD_PATH = os.getenv("QURAN_PHONEME_HEAD")
SHADOW_MODEL_ID = os.getenv("QURAN_ACOUSTIC_SHADOW_MODEL", "").strip()
SHADOW_MODEL_REVISION = os.getenv(
    "QURAN_ACOUSTIC_SHADOW_REVISION",
    "01a1ef9fbe40d144ef845101e89ff924aed3fef5",
).strip()
API_KEY = os.getenv("QURAN_ACOUSTIC_API_KEY", "")


def enabled(name: str) -> bool:
    return os.getenv(name, "").strip().lower() in {"1", "true", "yes"}


REQUIRE_CUDA = enabled("QURAN_ACOUSTIC_REQUIRE_CUDA")
HALF_PRECISION = enabled("QURAN_ACOUSTIC_HALF_PRECISION")
# Staff only. Off unless asked for, and refused without a key.
LIVE = enabled("QURAN_ACOUSTIC_LIVE")
app = FastAPI(title="Quran phoneme embedding worker")
feature_extractor = backbone = head = None
shadow = (
    MuaalemShadowRuntime(
        SHADOW_MODEL_ID,
        SHADOW_MODEL_REVISION,
        require_cuda=REQUIRE_CUDA,
        half_precision=HALF_PRECISION,
    )
    if SHADOW_MODEL_ID
    else None
)
if LIVE and not (API_KEY and shadow is not None):
    raise RuntimeError("Live shadow mode needs QURAN_ACOUSTIC_API_KEY and a shadow model")
live = LiveSessions(shadow.hear, recited_words) if LIVE and shadow is not None else None
labels: list[str] = []
temperature = 1.0
model_id = "unconfigured"


class Target(BaseModel):
    target: str
    candidates: list[str]


class Request(BaseModel):
    pcmBase64: str
    sampleRate: int
    target: Target
    features: dict


class ShadowRequest(BaseModel):
    pcmBase64: str
    sampleRate: int
    evidenceOrigin: str


class LiveRequest(BaseModel):
    turnId: str = Field(pattern=r"^[A-Za-z0-9_-]{8,64}$")
    surah: int = Field(ge=1, le=114)
    ayah: int = Field(ge=1, le=286)
    fromWord: int = Field(default=1, ge=1, le=300)
    # Only the newest sound: mono, 16 kHz, 16-bit. At most ten seconds.
    pcm16Base64: str = Field(max_length=430_000)
    ended: bool = False
    # The reciter withdrew the take: forget it without listening to it again.
    dropped: bool = False
    evidenceOrigin: str


def authorize(
    authorization: Annotated[str | None, Header()] = None,
) -> None:
    if not API_KEY:
        return
    expected = f"Bearer {API_KEY}"
    if authorization is None or not secrets.compare_digest(authorization, expected):
        raise HTTPException(401, "Unauthorized")


@app.on_event("startup")
def load_model() -> None:
    global feature_extractor, backbone, head, labels, temperature, model_id
    if HEAD_PATH and Path(HEAD_PATH).is_file():
        checkpoint = torch.load(HEAD_PATH, map_location="cpu", weights_only=True)
        labels = checkpoint["labels"]
        temperature = float(checkpoint["temperature"])
        if temperature <= 0 or not labels:
            raise RuntimeError("classifier checkpoint lacks calibration metadata")
        feature_extractor = AutoFeatureExtractor.from_pretrained(MODEL_NAME)
        backbone = Wav2Vec2Model.from_pretrained(MODEL_NAME).eval()
        head = torch.nn.Linear(backbone.config.hidden_size, len(labels))
        head.load_state_dict(checkpoint["head_state_dict"])
        head.eval()
        model_id = checkpoint.get("model_id", Path(HEAD_PATH).stem)
    if shadow is not None:
        shadow.load()


@app.get("/health")
def health() -> dict:
    return {
        "ready": head is not None,
        "modelId": model_id,
        "shadowReady": shadow is not None and shadow.ready,
        "shadowModelId": shadow.model_id if shadow is not None else None,
    }


@app.post("/v1/classify", dependencies=[Depends(authorize)])
def classify(request: Request) -> dict:
    if head is None or backbone is None or feature_extractor is None:
        raise HTTPException(503, "A calibrated teacher-labelled classifier head is not configured")
    if request.sampleRate != 16_000:
        raise HTTPException(400, "Expected mono 16 kHz PCM")
    samples = np.frombuffer(base64.b64decode(request.pcmBase64), dtype="<f4").copy()
    if samples.size < 320 or not np.isfinite(samples).all():
        raise HTTPException(400, "Invalid segment")
    inputs = feature_extractor(samples, sampling_rate=request.sampleRate, return_tensors="pt")
    with torch.inference_mode():
        embedding = backbone(**inputs).last_hidden_state.mean(dim=1)
        probabilities = torch.softmax(head(embedding)[0] / temperature, dim=-1)
    scores = {label: float(probabilities[index]) for index, label in enumerate(labels)}
    requested = {request.target.target, *request.target.candidates}
    if not requested.issubset(scores):
        raise HTTPException(422, "Classifier does not support requested confusion set")
    # Segment confidence is a separately calibrated checkpoint output if supplied;
    # otherwise conservatively use the probability mass covered by this taxonomy.
    segment_confidence = min(1.0, sum(scores[label] for label in requested))
    return {"scores": scores, "segmentConfidence": segment_confidence, "modelId": model_id}


@app.post("/v1/shadow/analyze", dependencies=[Depends(authorize)])
def analyze_shadow(request: ShadowRequest) -> dict:
    if request.evidenceOrigin != "learner_microphone":
        raise HTTPException(422, "Shadow analysis requires learner microphone evidence")
    if shadow is None or not shadow.ready:
        raise HTTPException(503, "Muaalem shadow model is not configured")
    if request.sampleRate != 16_000:
        raise HTTPException(400, "Expected mono 16 kHz PCM")
    try:
        encoded = base64.b64decode(request.pcmBase64, validate=True)
    except ValueError as error:
        raise HTTPException(400, "Invalid PCM encoding") from error
    if len(encoded) > 16_000 * 4 * 120:
        raise HTTPException(413, "Audio exceeds the shadow duration limit")
    samples = np.frombuffer(encoded, dtype="<f4").copy()
    if samples.size < 320 or not np.isfinite(samples).all():
        raise HTTPException(400, "Invalid segment")
    levels = shadow.analyze(samples, request.sampleRate)
    phoneme_tokens = levels.get("phonemes", {}).get("tokens", [])
    if not phoneme_tokens:
        return {
            "status": "abstained",
            "provider": "muaalem-shadow",
            "modelId": shadow.model_id,
            "levels": {},
        }
    return {
        "status": "available",
        "provider": "muaalem-shadow",
        "modelId": shadow.model_id,
        "levels": levels,
    }


@app.post("/v1/shadow/live", dependencies=[Depends(authorize)])
def follow_live(request: LiveRequest) -> dict:
    """Staff only. Rule names and word numbers come back, never what was heard."""
    if live is None or shadow is None or not shadow.ready:
        raise HTTPException(503, "Live shadow mode is not configured")
    if request.evidenceOrigin != "learner_microphone":
        raise HTTPException(422, "Shadow analysis requires learner microphone evidence")
    if request.dropped:
        live.drop(request.turnId)
        return {"totalWords": 0, "answers": [], "words": [], "heardMs": 0, "computeMs": 0}
    try:
        encoded = base64.b64decode(request.pcm16Base64, validate=True)
        samples = np.frombuffer(encoded, dtype="<i2").astype(np.float32) / 32_768
    except ValueError as error:
        raise HTTPException(400, "Invalid PCM encoding") from error
    try:
        return live.add(
            request.turnId, request.surah, request.ayah, samples, request.ended, request.fromWord
        )
    except Busy as error:
        raise HTTPException(429, "Too many people reciting at once") from error
    except LookupError as error:
        raise HTTPException(404, "No such ayah") from error
