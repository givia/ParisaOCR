"""The web page's JavaScript against the Python package: bidi, normalization and resizing must agree
exactly, the reader line by line, the whole page within a word or two, and the searchable PDFs must
give the same text. Needs Node; skipped without it."""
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


def pdf_text(path):
    return subprocess.run(["pdftotext", "-raw", str(path), "-"], capture_output=True, text=True, check=True).stdout


LINES = [{"bbox": [100, 100, 900, 160], "text": "این یک آزمون است: ۱۲ کتاب و نیم‌فاصله."},
         {"bbox": [100, 200, 700, 250], "text": "Persian OCR (test) سال ۱۳۹۸"},
         {"bbox": [300, 300, 900, 350], "text": "«کتاب» را بخوانم!"}]


@pytest.mark.skipif(shutil.which("pdftotext") is None, reason="needs pdftotext")
def test_searchable_pdf_from_an_image(tmp_path):
    from parisaocr import pdfout
    image = tmp_path / "page.png"
    Image.new("L", (1000, 1400), 255).save(image, dpi=(200, 200))
    pdfout.images_to_pdf([(image, LINES)], tmp_path / "python.pdf")
    run(tmp_path, {"imagesPdf": {"out": str(tmp_path / "js.pdf"), "images": [
        {"file": str(image), "kind": "png", "width": 1000, "height": 1400, "dpi": [200, 200], "lines": LINES}]}})
    assert pdf_text(tmp_path / "js.pdf") == pdf_text(tmp_path / "python.pdf")


@pytest.mark.skipif(shutil.which("pdftotext") is None, reason="needs pdftotext")
def test_searchable_pdf_over_a_scan_removes_stamps(tmp_path):
    """A scanned PDF of four pages, each a page-sized image with a site's name drawn over it, one of
    them turned: our layer on pages 1, 2 and 4, the stamp gone from every page, as in Python."""
    pikepdf = pytest.importorskip("pikepdf")
    from reportlab.pdfgen.canvas import Canvas
    from parisaocr import pdfout
    scan = tmp_path / "scan.png"
    Image.new("L", (700, 1000), 230).save(scan)
    src = tmp_path / "src.pdf"
    c = Canvas(str(src), pageCompression=1)
    for k in range(4):
        c.setPageSize((350, 500))
        c.drawImage(str(scan), 0, 0, 350, 500)
        c.setFont("Helvetica", 9)
        c.drawString(20, 20, "StampSite.example")
        c.showPage()
    c.save()
    with pikepdf.open(src, allow_overwriting_input=True) as pdf:
        pdf.pages[1].obj["/Rotate"] = 90
        pdf.save(src)
    pages = {1: (700, 1000, LINES), 2: (1000, 700, LINES), 4: (700, 1000, LINES)}
    layered, replaced, stamps = pdfout.overlay_pdf(src, pages, tmp_path / "python.pdf")
    js = run(tmp_path, {"overlay": {"src": str(src), "out": str(tmp_path / "js.pdf"), "pages": [
        {"n": n, "width": w, "height": h, "view": [0, 0, 350, 500], "rotate": 90 if n == 2 else 0, "lines": lines, "existing": ""}
        for n, (w, h, lines) in pages.items()]}})["overlay"]
    assert js["layered"] == layered and js["replaced"] == replaced and js["stamps"] == stamps == {"StampSite.example": 4}
    assert "StampSite" not in pdf_text(tmp_path / "js.pdf")
    assert pdf_text(tmp_path / "js.pdf") == pdf_text(tmp_path / "python.pdf")


@pytest.mark.skipif(shutil.which("pdftotext") is None, reason="needs pdftotext")
@pytest.mark.parametrize("objects", ["disable", "generate"])
@pytest.mark.parametrize("kind", ["rc4-40", "rc4-128", "aes-128", "aes-256-r5", "aes-256"])
def test_searchable_pdf_from_an_encrypted_pdf(tmp_path, kind, objects):
    """A PDF that is encrypted but opens without a password: the text and the title come out right, and
    the output is not encrypted. One that wants a password is refused."""
    pikepdf = pytest.importorskip("pikepdf")
    from reportlab.pdfgen.canvas import Canvas
    plain = tmp_path / "plain.pdf"
    c = Canvas(str(plain), pageCompression=1)
    c.setTitle("A (title)")
    c.setPageSize((350, 500))
    c.drawString(20, 20, "Page one")
    c.showPage()
    c.drawString(20, 20, "Page two")
    c.save()
    r, aes = {"rc4-40": (2, False), "rc4-128": (3, False), "aes-128": (4, True), "aes-256-r5": (5, True), "aes-256": (6, True)}[kind]

    def encrypted(name, user):
        with pikepdf.open(plain) as pdf:
            pdf.save(tmp_path / name, object_stream_mode=getattr(pikepdf.ObjectStreamMode, objects),
                     encryption=pikepdf.Encryption(user=user, owner="owner", R=r, aes=aes, metadata=aes))
        return {"overlay": {"src": str(tmp_path / name), "out": str(tmp_path / "out.pdf"), "pages": [
            {"n": 1, "width": 1000, "height": 1400, "view": [0, 0, 350, 500], "rotate": 0, "lines": LINES, "existing": ""}]}}

    run(tmp_path, encrypted("open.pdf", ""))
    with pikepdf.open(tmp_path / "out.pdf") as pdf:
        assert not pdf.is_encrypted and len(pdf.pages) == 2
        assert str(pdf.docinfo["/Title"]) == "A (title)"
    text = pdf_text(tmp_path / "out.pdf")
    assert "Page one" in text and "Page two" in text and "OCR" in text
    with pytest.raises(subprocess.CalledProcessError) as e:
        run(tmp_path, encrypted("locked.pdf", "secret"))
    assert "PasswordException" in e.value.stderr


@pytest.mark.parametrize("script", ["edits.mjs", "agent.mjs", "ebook/rules.mjs"])
def test_scripts(script):
    """edits.mjs: a person's corrections, as every version of the page wrote them, still apply.
    agent.mjs: the assistant's commands and their help agree, and none is gone."""
    out = subprocess.run(["node", str(WEB / "test" / script)], capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
