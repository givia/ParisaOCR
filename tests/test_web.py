"""The web page's JavaScript against the Python package: bidi, normalization and resizing must agree
exactly, the reader line by line, the whole page within a word or two. Needs Node; skipped without it."""
import collections
import importlib.util
import json
import pathlib
import shutil
import subprocess

import numpy as np
import pytest
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
DATA = pathlib.Path(__file__).parent / "data"
PAGE = DATA / "sahel-200dpi.png"

pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="needs Node")


def run(tmp_path, job):
    if not (WEB / "models" / "recognizer.json").exists():
        spec = importlib.util.spec_from_file_location("web_build", WEB / "tools" / "build.py")
        build = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(build)
        build.main()
    path = tmp_path / "job.json"
    path.write_text(json.dumps(job, ensure_ascii=False), encoding="utf-8")
    out = subprocess.run(["node", str(WEB / "test" / "harness.mjs"), str(path)], capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


BIDI = [
    "این یک آزمون است.", "سال ۱۳۹۸ (۲۰۱۹ میلادی) بود.", "نمی‌خواهم «کتاب» را بخوانم!", "1. Vercingétorix",
    "Persian OCR: پارسا ۱۲٪ (test) [x]", "صفحه‌ی ۴۵–۴۷، بخش ۳.۲", "او گفت: «hello world» و رفت؟", "۱۲) نکته‌ها",
    "(abc) [def] {ghi} ‹›", "خانه‌ها, cats & dogs ۱,۲۰۰", "‌آغاز با نیم‌فاصله", "a‌b c", "",
]

CANONICAL = [
    "كتاب علي", "١٢٣ ۴۵۶", "ﺳﻼﻡ", "خانه‌ٔ ما", "خانهٔ", "می‌‌روم", "نیم‌ فاصله ‌", "ـ چای میخوری؟", "۱۳۹۸ـ۱۴۰۰",
    "کـــتاب", "a – b — c", "سه نقطه…", "\u200fمتن\u200e", "  دو   فاصله  \n\n خط دوم ",
]


def test_bidi_and_normalization(tmp_path):
    from parisaocr.bidi import to_display, to_logical
    from parisaocr.fa_text import canonical
    out = run(tmp_path, {"bidi": BIDI, "canonical": CANONICAL})
    for text, js in zip(BIDI, out["bidi"]):
        display = to_display(text)
        assert js["display"] == display, text
        assert js["logical"] == list(to_logical(display)), text
    assert out["canonical"] == [canonical(t) for t in CANONICAL]


def test_resizing_is_pillows(tmp_path):
    rng = np.random.default_rng(0)
    cases, expected = [], []
    for k, (w, h, c, ow, oh, f) in enumerate([(37, 23, 1, 80, 64, "bilinear"), (300, 50, 1, 77, 64, "bilinear"),
                                               (41, 29, 3, 90, 61, "lanczos"), (200, 40, 1, 31, 7, "lanczos")]):
        a = rng.integers(0, 256, (h, w, c) if c > 1 else (h, w), dtype=np.uint8)
        path = tmp_path / f"im{k}.raw"
        a.tofile(path)
        cases.append({"file": str(path), "width": w, "height": h, "channels": c, "outWidth": ow, "outHeight": oh, "filter": f})
        im = Image.fromarray(a).resize((ow, oh), Image.BILINEAR if f == "bilinear" else Image.LANCZOS)
        expected.append(np.asarray(im).reshape(-1).tolist())
    assert run(tmp_path, {"resize": cases})["resize"] == expected


@pytest.fixture(scope="module")
def ocr():
    from parisaocr import OCR
    return OCR(cpu=True)


def test_reader_reads_lines_as_python(tmp_path, ocr):
    from parisaocr.onnx_reader import OnnxReader
    from parisaocr.reader import line_text
    page = Image.open(PAGE).convert("L")
    lines, crops = [], []
    for k, line in enumerate(ocr.lines(PAGE)):
        x0, y0, x1, y1 = line.bbox
        crop = page.crop((max(0, x0 - 8), max(0, y0 - 4), min(page.width, x1 + 8), min(page.height, y1 + 4)))
        path = tmp_path / f"line{k}.png"
        crop.save(path)
        raw = tmp_path / f"line{k}.raw"
        np.asarray(crop).tofile(raw)
        crops.append(path)
        lines.append({"file": str(raw), "width": crop.width, "height": crop.height})
    reader = OnnxReader(ROOT / "parisaocr" / "models" / "parisaocr-fa-0.2.onnx")
    python = [[line_text(ws) for ws in res] for res in reader.read_many([(p, reader.RAW_LINE) for p in crops])]
    js = run(tmp_path, {"lines": lines})["lines"]
    same = sum(a == b for a, b in zip(python, js))
    # 8-bit arithmetic in WebAssembly is not bit for bit that of the native build: rarely a line differs
    assert same >= len(python) - 1, [(a, b) for a, b in zip(python, js) if a != b]


def test_page_reads_as_python(tmp_path, ocr):
    rgba = np.asarray(Image.open(PAGE).convert("RGBA"))
    raw = tmp_path / "page.raw"
    rgba.tofile(raw)
    js = run(tmp_path, {"pages": [{"file": str(raw), "width": rgba.shape[1], "height": rgba.shape[0]}]})["pages"][0]
    python = ocr.text(PAGE)
    assert len(js.splitlines()) == len(python.splitlines())
    p, j = collections.Counter(python.split()), collections.Counter(js.split())
    assert sum((p & j).values()) / sum(p.values()) > 0.98
