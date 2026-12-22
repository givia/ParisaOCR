"""A marks file made at random (NAME.marks.json, `marks`), for testing the JavaScript port's marks path. A transitional
tool, like ebook_dump.py.

    uv run python web/tools/fake_marks.py OCR_DIR OUT_FILE [--seed N] [--pages K]

K pages (default 12) are marked as parts, chapters, sections or figures, titled by their first lines (as printed, cut,
or with a word changed), by other text, or not at all; a few entries the loader must skip (a key that is no number, a
kind it does not know), and the converter's own openings beside them ("auto"), as the review page saves them.
"""
import argparse
import json
import pathlib
import random
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from parisaocr.ebook import source  # noqa: E402


def fake(ocr_dir, out, seed=0, k=12):
    rng = random.Random(seed)
    ocr_dir = pathlib.Path(ocr_dir)
    pdfs = sorted(int(f.stem[2:]) for f in (ocr_dir / "jsonl").glob("p-*.jsonl"))
    pages = {}
    for pdf in sorted(rng.sample(pdfs, min(k, len(pdfs)))):
        rows = source.rows(ocr_dir, pdf)
        texts = [rows[r]["text"] for r in sorted(rows)]
        kind = rng.choice(("part", "chapter", "chapter", "section", "section", "figure"))
        how = rng.random()
        if not texts or how < 0.2:
            title = ""
        elif how < 0.5:
            title = texts[0]
        elif how < 0.65:
            title = " ".join(texts[:2])
        elif how < 0.8:
            title = " ".join(texts[0].split()[:2]) + "  "
        else:
            title = rng.choice(("عنوانی دیگر", "فصل یکم", "بخش دوم: آغاز"))
        pages[str(pdf)] = {"kind": kind, "title": title}
    pages["x"] = {"kind": "chapter", "title": "no page"}
    pages[str(rng.choice(pdfs))] = {"kind": "appendix", "title": "unknown kind"}
    d = {"version": 1, "when": "2026-01-01T00:00:00", "reviewed": True,
         "pages": dict(sorted(pages.items(), key=lambda kv: (not kv[0].isdigit(), int(kv[0]) if kv[0].isdigit() else 0))),
         "auto": {}}
    pathlib.Path(out).write_text(json.dumps(d, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("ocr_dir")
    ap.add_argument("out")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--pages", type=int, default=12)
    a = ap.parse_args()
    fake(a.ocr_dir, a.out, a.seed, a.pages)
