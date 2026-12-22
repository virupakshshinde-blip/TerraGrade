"""Prithvi-EO-2.0 (IBM and NASA) fine-tuned on Sen1Floods11: water or not water for each 10 m pixel."""
import os
from collections.abc import Callable

import numpy as np

from pictures import CHIP

REPO = "ibm-nasa-geospatial/Prithvi-EO-2.0-300M-TL-Sen1Floods11"
REVISION = "91ce9d38086a80b078a192b374df758b8855b732"  # pinned, so a changed file upstream can't slip in
CHECKPOINT = "Prithvi-EO-V2-300M-TL-Sen1Floods11.pt"
BANDS = ["BLUE", "GREEN", "RED", "NIR_NARROW", "SWIR_1", "SWIR_2"]
OVERLAP = 64


def starts(n: int, chip: int = CHIP, overlap: int = OVERLAP) -> list[int]:
    """First pixel of each chip along a side: evenly spread, neighbours sharing at least `overlap` pixels."""
    if n <= chip:
        return [0]
    k = int(np.ceil((n - overlap) / (chip - overlap)))
    return [round(i * (n - chip) / (k - 1)) for i in range(k)]


def water_probability(bands: np.ndarray, run: Callable[[np.ndarray], np.ndarray]) -> np.ndarray:
    """Chance of water per pixel (NaN = no data). `run` takes one 6 x 512 x 512 chip and returns 512 x 512 chances."""
    _, h, w = bands.shape
    gap = np.isnan(bands).any(axis=0)
    full = np.nan_to_num(bands, nan=0.0)
    if h < CHIP or w < CHIP:  # a picture's edge strip
        full = np.pad(full, ((0, 0), (0, max(0, CHIP - h)), (0, max(0, CHIP - w))))
    total, weight = np.zeros(full.shape[1:]), np.zeros(full.shape[1:])
    # chips count less towards their edges, so no seams show where they meet
    ramp = np.minimum(np.arange(CHIP) + 1, CHIP - np.arange(CHIP)).clip(max=OVERLAP) / OVERLAP
    wt = np.outer(ramp, ramp)
    for r in starts(full.shape[1]):
        for c in starts(full.shape[2]):
            total[r:r + CHIP, c:c + CHIP] += run(full[:, r:r + CHIP, c:c + CHIP]) * wt
            weight[r:r + CHIP, c:c + CHIP] += wt
    p = (total / weight)[:h, :w]
    p[gap] = np.nan
    return p


def load_prithvi() -> Callable[[np.ndarray], np.ndarray]:
    """The model as a function: 6 x 512 x 512 reflectance in, 512 x 512 chance of water out. Settings are the model's own config.yaml."""
    os.environ.setdefault("LIGHTLY_DID_VERSION_CHECK", "True")  # a library terratorch loads would otherwise call home
    import torch
    from huggingface_hub import hf_hub_download
    from terratorch.datamodules.sen1floods11 import MEANS, STDS
    from terratorch.tasks import SemanticSegmentationTask

    task = SemanticSegmentationTask(
        model_factory="EncoderDecoderFactory",
        model_args=dict(
            backbone="prithvi_eo_v2_300_tl", backbone_pretrained=False, backbone_bands=BANDS,
            decoder="UperNetDecoder", decoder_channels=256, num_classes=2, rescale=True, head_dropout=0.1,
            necks=[
                dict(name="SelectIndices", indices=[5, 11, 17, 23]),
                dict(name="ReshapeTokensToImage"),
                dict(name="LearnedInterpolateToPyramidal"),
            ],
        ),
    )
    path = os.environ.get("CHECKPOINT_PATH") or hf_hub_download(REPO, CHECKPOINT, revision=REVISION)
    weights = torch.load(path, map_location="cpu", weights_only=True)["state_dict"]
    task.model.load_state_dict({k.removeprefix("model."): v for k, v in weights.items()})
    task.eval()
    mean = np.array([MEANS[b] for b in BANDS], np.float32)[:, None, None]
    std = np.array([STDS[b] for b in BANDS], np.float32)[:, None, None]

    def run(chip: np.ndarray) -> np.ndarray:
        x = torch.from_numpy(((chip - mean) / std).astype(np.float32))[None]
        with torch.inference_mode():
            return task(x).output.softmax(dim=1)[0, 1].numpy()

    return run
