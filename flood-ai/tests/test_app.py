import base64
import sys
from pathlib import Path

import httpx
import numpy as np
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).parents[1]))
import app as web
import model
import pictures

SCENE = "S2A_43REP_20230731_0_L2A"


@pytest.fixture
def client(monkeypatch):
    web.water_map.cache_clear()
    monkeypatch.setitem(web.state, "run", lambda chip: chip[1])  # "chance" = the green band, so output can be traced to input
    return TestClient(web.app)


def test_only_reads_the_sentinel_bucket():
    assert pictures.item_url(SCENE) == f"{pictures.BUCKET}/43/R/EP/2023/7/{SCENE}/{SCENE}.json"
    for bad in ["../x", "http://evil", SCENE + "/..", SCENE + "\n", "S2A_43REP_20230731_0_L1C"]:
        with pytest.raises(pictures.BadRequest):
            pictures.item_url(bad)


@pytest.mark.parametrize("box", ["1,2,3", "a,b,c,d", "5,5,5,9", "0,0,nan,1", "0,0,20000,10"])
def test_refuses_bad_boxes(box):
    with pytest.raises(pictures.BadRequest):
        pictures.parse_box(box)


def test_small_areas_get_surroundings():
    assert pictures.grow(1000, 1050, 10980) == (768, 1280)
    assert pictures.grow(0, 50, 10980) == (0, 512)
    assert pictures.grow(10900, 10980, 10980) == (10468, 10980)
    assert pictures.grow(100, 900, 10980) == (100, 900)


def test_picks_the_newest_processing_of_the_raw_picture():
    name = "tiles/43/R/EP/S2A_MSIL1C_20210810T053641_N{}_R005_T43REP_{}.SAFE/"
    old, new = name.format("0301", "20210810T072606"), name.format("0500", "20230115T001122")
    assert pictures.pick_raw([old, new, new[:-1] + "_$folder$"]) == (new, -0.1)
    assert pictures.pick_raw([old]) == (old, 0.0)
    with pytest.raises(pictures.NotFound):
        pictures.pick_raw([])


@pytest.mark.parametrize("n", [300, 512, 513, 900, 1200])
def test_chips_cover_the_side(n):
    s = model.starts(n)
    assert s[0] == 0 and s[-1] == max(0, n - 512)
    assert all(b - a <= 512 - model.OVERLAP for a, b in zip(s, s[1:]))


@pytest.mark.parametrize("shape", [(512, 512), (700, 1200), (300, 512)])
def test_chips_join_without_seams(shape):
    bands = np.random.default_rng(1).random((6, *shape))
    bands[0, 5, 7] = np.nan
    p = model.water_probability(bands, lambda chip: chip[1])
    assert np.isnan(p[5, 7]) and np.isnan(p).sum() == 1
    ok = ~np.isnan(p)
    np.testing.assert_allclose(p[ok], bands[1][ok])


def test_answers_with_the_box_that_was_asked_for(client, monkeypatch):
    bands = np.full((6, 512, 512), 0.2, np.float32)
    bands[1, 100:102, 200:203] = 0.9
    bands[1, 101, 202] = np.nan
    monkeypatch.setattr(pictures, "read_picture", lambda s, b: pictures.Picture(bands, 500000, 3300000, (200, 100, 204, 102)))
    r = client.get("/water", params={"scene": SCENE, "box": "502000,3298980,502040,3299000"}, headers={"Origin": "https://virupakshshinde-blip.github.io"})
    j = r.json()
    assert (j["w"], j["h"], j["x0"], j["yTop"], j["cell"]) == (4, 2, 502000, 3299000, 10)
    assert list(base64.b64decode(j["water"])) == [90, 90, 90, 20, 90, 90, 255, 20]
    assert r.headers["access-control-allow-origin"] == "https://virupakshshinde-blip.github.io"
    assert "access-control-allow-origin" not in client.get("/health", headers={"Origin": "https://example.com"}).headers


def test_says_what_went_wrong(client, monkeypatch):
    assert client.get("/water", params={"scene": "x", "box": "0,0,1,1"}).status_code == 400

    def down(*_):
        raise httpx.ConnectError("no")

    monkeypatch.setattr(pictures, "read_picture", down)
    assert client.get("/water", params={"scene": SCENE, "box": "0,0,1,1"}).status_code == 502
    monkeypatch.setitem(web.state, "run", None)
    monkeypatch.setattr(web, "LOAD_WAIT_S", 0.01)
    assert client.get("/water", params={"scene": SCENE, "box": "0,0,1,1"}).status_code == 503
    assert client.get("/health").json()["ready"] is False
