"""TerraGrade flood AI: a small web service that marks water on a Sentinel-2 picture with the Prithvi flood model."""
import base64
import logging
import os
import threading
from contextlib import asynccontextmanager
from functools import lru_cache

import httpx
import numpy as np
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from rasterio.errors import RasterioError

import model
import pictures

log = logging.getLogger("flood-ai")
ORIGINS = [o.strip() for o in os.environ.get(
    "ALLOWED_ORIGINS", "https://virupakshshinde-blip.github.io,http://localhost:5173,http://localhost:4173").split(",") if o.strip()]
NO_DATA = 255

state: dict = {"run": None, "error": ""}
loaded = threading.Event()  # set once the model is ready or has failed
LOAD_WAIT_S = 240
one_at_a_time = threading.Lock()  # the model uses every core, so pictures queue up


def load() -> None:
    try:
        state["run"] = model.load_prithvi()
    except Exception as e:
        log.exception("the model did not load")
        state["error"] = type(e).__name__
    loaded.set()


@asynccontextmanager
async def lifespan(_: FastAPI):
    if state["run"] is None:
        threading.Thread(target=load, daemon=True).start()  # /health answers while the model loads
    yield


app = FastAPI(title="TerraGrade flood AI", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=ORIGINS, allow_methods=["GET"])


@app.get("/")
@app.get("/health")
def health():
    return {"ok": not state["error"], "ready": state["run"] is not None, "model": model.REPO, "error": state["error"]}


@lru_cache(maxsize=256)
def water_map(scene: str, box: tuple[float, float, float, float]) -> dict:
    pic = pictures.read_picture(scene, box)
    with one_at_a_time:
        p = model.water_probability(pic.bands, state["run"])
    c0, r0, c1, r1 = pic.want
    p = p[r0:r1, c0:c1]
    out = np.where(np.isnan(p), NO_DATA, np.round(np.nan_to_num(p) * 100)).astype(np.uint8)
    return {
        "scene": scene, "w": c1 - c0, "h": r1 - r0, "x0": pic.x0 + c0 * 10, "yTop": pic.y_top - r0 * 10, "cell": 10,
        "water": base64.b64encode(out.tobytes()).decode(),  # one byte per pixel, rows from the north: % chance of water, 255 = no data
    }


@app.get("/water")
def water(scene: str, box: str):
    """Water chance over a box (west,south,east,north in the picture's own UTM metres)."""
    try:
        pictures.item_url(scene)
        area = pictures.parse_box(box)
        # wait here rather than answer at once: some hosts only give the server a processor while it is answering
        if state["run"] is None and not (loaded.wait(LOAD_WAIT_S) and state["run"]):
            raise HTTPException(503, "the model did not load" if state["error"] else "the model is still loading, try again in a minute")
        return water_map(scene, area)
    except pictures.BadRequest as e:
        raise HTTPException(400, str(e)) from None
    except pictures.NotFound as e:
        raise HTTPException(404, str(e)) from None
    except (httpx.HTTPError, RasterioError):
        log.exception("could not read %s", scene)
        raise HTTPException(502, "the satellite picture archive did not answer, try again") from None
