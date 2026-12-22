"""
Reads one Sentinel-2 picture over a box, as the six bands Prithvi wants.

The app names pictures by their processed (L2A) copy on AWS. The model was trained on the raw (L1C) version: on 20
hand-labelled flood pictures from the USA and Spain it found 85-90% of the water on L1C but only 61-73% on L2A. So the
same pass is read from Google's public L1C archive instead. No login needed.
"""
import re
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from math import ceil, floor

import httpx
import numpy as np
import rasterio
from rasterio.windows import Window

BUCKET = "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs"
RAW = "https://storage.googleapis.com/gcp-public-data-sentinel-2"
RAW_LIST = "https://storage.googleapis.com/storage/v1/b/gcp-public-data-sentinel-2/o"
BANDS = ("B02", "B03", "B04", "B8A", "B11", "B12")  # blue, green, red, near infrared, 2 x short-wave infrared: the order Prithvi was trained on
CHIP = 512  # px at 10 m; the model sees 5.12 km at a time
MAX_SIDE_M = 12_000
SCENE = re.compile(r"(S2[ABC])_(\d{1,2})([C-HJ-NP-X])([A-HJ-NP-Z]{2})_(\d{4})(\d{2})(\d{2})_(\d{1,2})_L2A")

GDAL = dict(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".jp2", GDAL_HTTP_MAX_RETRY="3", GDAL_HTTP_RETRY_DELAY="1", GDAL_HTTP_TIMEOUT="30")


class BadRequest(ValueError):
    pass


class NotFound(LookupError):
    pass


@dataclass
class Picture:
    bands: np.ndarray  # 6 x h x w reflectance, NaN where the picture has no data
    x0: float  # west edge, UTM metres
    y_top: float  # north edge
    # the part that was asked for, in pixels of `bands` (the rest is surroundings for the model)
    want: tuple[int, int, int, int]  # col0, row0, col1, row1


def item_url(scene: str) -> str:
    """Address of a picture's description. The name is checked strictly, so this server only ever reads the two picture archives."""
    m = SCENE.fullmatch(scene)
    if not m:
        raise BadRequest("not a Sentinel-2 L2A picture name")
    _, zone, band, square, y, mo, _, _ = m.groups()
    return f"{BUCKET}/{int(zone)}/{band}/{square}/{y}/{int(mo)}/{scene}/{scene}.json"


def parse_box(text: str) -> tuple[float, float, float, float]:
    try:
        x0, y0, x1, y1 = (float(v) for v in text.split(","))
    except ValueError:
        raise BadRequest("box must be four numbers: west,south,east,north in the picture's UTM metres") from None
    if not all(np.isfinite([x0, y0, x1, y1])) or x1 <= x0 or y1 <= y0:
        raise BadRequest("the box is empty")
    if max(x1 - x0, y1 - y0) > MAX_SIDE_M:
        raise BadRequest(f"the area is too big: at most {MAX_SIDE_M // 1000} km on a side")
    return x0, y0, x1, y1


def grow(a: int, b: int, size: int, least: int = CHIP) -> tuple[int, int]:
    """Widen a..b to at least `least` pixels around its middle, kept inside 0..size."""
    if b - a >= least:
        return a, b
    lo = min(max(0, (a + b - least) // 2), max(0, size - least)) // 2 * 2  # even, to stay on whole 20 m pixels
    return lo, min(size, lo + least)


def pick_raw(folders: list[str]) -> tuple[str, float]:
    """Newest processing of a raw picture, and what to add to its reflectance (since baseline 04.00 pixels are stored 0.1 too high)."""
    found = [(int(m[1]), m[2], f) for f in folders if (m := re.search(r"_N(\d{4})_R\d{3}_T\w{5}_(\w+)\.SAFE/$", f))]
    if not found:
        raise NotFound("the raw version of this picture is not in the public archive")
    baseline, _, folder = max(found)
    return folder, (-0.1 if baseline >= 400 else 0.0)


def find_raw(scene: str, item: dict) -> tuple[dict[str, str], float]:
    """Addresses of the six raw (L1C) bands that belong to an L2A picture, and their offset."""
    sat, zone, band, square, y, mo, d, _ = SCENE.fullmatch(scene).groups()
    m = re.search(r"_(\d{8}T\d{6})_", str(item["properties"].get("s2:datatake_id", "")))
    taken = m[1] if m else f"{y}{mo}{d}T"  # the pass; without it, the day
    with httpx.Client(timeout=30) as web:
        def folders(prefix: str) -> list[str]:
            r = web.get(RAW_LIST, params={"prefix": prefix, "delimiter": "/"})
            r.raise_for_status()
            j = r.json()
            return [*j.get("prefixes", []), *(o["name"] for o in j.get("items", []))]

        safe, offset = pick_raw(folders(f"tiles/{int(zone):02d}/{band}/{square}/{sat}_MSIL1C_{taken}"))
        granule = next((f for f in folders(f"{safe}GRANULE/") if f.endswith("/")), None)
        files = folders(f"{granule}IMG_DATA/") if granule else []
    urls = {b: f"/vsicurl/{RAW}/{f}" for b in BANDS for f in files if f.endswith(f"_{b}.jp2")}
    if len(urls) != len(BANDS):
        raise NotFound("the raw version of this picture is incomplete in the public archive")
    return urls, offset


def read_picture(scene: str, box: tuple[float, float, float, float]) -> Picture:
    r = httpx.get(item_url(scene), timeout=30)
    if r.status_code in (403, 404):
        raise NotFound("no such picture")
    r.raise_for_status()
    urls, offset = find_raw(scene, r.json())

    with rasterio.Env(**GDAL), rasterio.open(urls["B03"]) as d:
        ox, oy, res, W, H = d.transform.c, d.transform.f, d.res[0], d.width, d.height
    # whole 20 m pixels, so the short-wave infrared bands line up with the 10 m ones
    c0, c1 = max(0, floor((box[0] - ox) / 20) * 2), min(W, ceil((box[2] - ox) / 20) * 2)
    r0, r1 = max(0, floor((oy - box[3]) / 20) * 2), min(H, ceil((oy - box[1]) / 20) * 2)
    if c1 <= c0 or r1 <= r0:
        raise BadRequest("the box is outside this picture")
    C0, C1 = grow(c0, c1, W)
    R0, R1 = grow(r0, r1, H)
    w, h = C1 - C0, R1 - R0

    def read(band: str) -> np.ndarray:
        with rasterio.Env(**GDAL), rasterio.open(urls[band]) as d:
            f = d.res[0] / res
            dn = d.read(1, window=Window(C0 / f, R0 / f, w / f, h / f), out_shape=(h, w)).astype(np.float32)
        return np.where(dn == 0, np.nan, dn * 1e-4 + offset)

    with ThreadPoolExecutor(len(BANDS)) as ex:
        bands = np.stack(list(ex.map(read, BANDS)))
    return Picture(bands, ox + C0 * res, oy - R0 * res, (c0 - C0, r0 - R0, c1 - C0, r1 - R0))
