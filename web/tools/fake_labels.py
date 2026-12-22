"""A page labeller's labels changed at random, for testing the JavaScript port's labelled path on what the real labels
of the test books do not have. A transitional tool, like ebook_dump.py.

    uv run python web/tools/fake_labels.py OCR_DIR LABELS_DIR OUT_DIR [--seed N] [--share F]

LABELS_DIR "-": labels made from the converter's own decisions (`decisions.collect`, as a labeller would give them:
for a book no labeller labelled), with an empty outline. LABELS_DIR (p-NNN.json, book_outline.json, book_meta.json),
or those, is copied to OUT_DIR with, on a seeded share F of the pages
(default 0.3): the words the markers follow ("a", with "markers_with_words"; some not on the line, some digits),
markers added where the OCR read digits after a word (read in part, misread by a digit, glued, spaced, after an image
mark), notes made endnotes (the page then an endnotes page), bylines and epigraphs under headings, a heading's text as
printed ("t"), missing headings and bylines, the labels of a note number boxed apart (a note of its own, or noise: the
join undone), page types (part, opening, cover, figure, blank, contents with entries) and printed numbers, a page
without valid labels; in the outline, headings made level 0, units made parts, titles and authors; in the book's data,
fields answered "none" or empty and lists. --no-missing: no headings the OCR missed are added (Python's labels.attach
fails on a page a person corrected that has a labeller's missing heading and no lines of the person's: `l.forced`).
"""
import argparse
import json
import pathlib
import random
import re
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from parisaocr.ebook import source  # noqa: E402

FA = "۰۱۲۳۴۵۶۷۸۹"
DIG = "0-9۰-۹٠-٩"


def to_int(s):
    return int(s.translate(str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")))


def fake(ocr_dir, labels_dir, out_dir, seed=0, share=0.3, missing=True):
    rng = random.Random(seed)
    ocr_dir, labels_dir, out_dir = pathlib.Path(ocr_dir), pathlib.Path(labels_dir), pathlib.Path(out_dir)
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True)
    joined = {}  # {pdf: [(line row, joined rows)]}: note numbers source.load joined to a line
    for p in source.load(ocr_dir):
        joined[p.index] = [(l.row, list(getattr(l, "joined", ()))) for l in p.lines if getattr(l, "joined", ())]
    if str(labels_dir) == "-":  # a labeller's labels made from the converter's own decisions
        labels_dir = out_dir.with_name(out_dir.name + ".decisions")
        from_decisions(ocr_dir, labels_dir)
    files = sorted(labels_dir.glob("p-*.json"))
    invalid = rng.choice(files).name
    for f in files:
        g = json.loads(f.read_text(encoding="utf-8"))
        pdf = int(f.stem[2:])
        if f.name == invalid:
            g["valid"] = False
        elif rng.random() < share:
            change(g, source.rows(ocr_dir, pdf), joined.get(pdf, []), rng, missing)
        (out_dir / f.name).write_text(json.dumps(g, ensure_ascii=False), encoding="utf-8")
    o = json.loads((labels_dir / "book_outline.json").read_text(encoding="utf-8"))
    for h in o.get("answer", {}).get("headings", []):
        x = rng.random()
        if x < 0.1:
            h["level"] = 0
        elif x < 0.15 and h.get("level") == 1:
            h["kind"] = "part"
        elif x < 0.2:
            h["kind"] = "none"
        if h.get("level") == 1 and rng.random() < 0.3:
            h["title"] = (h.get("title") or "عنوان") + " " + FA[rng.randrange(10)]
            h["author"] = rng.choice(("نویسنده", "none", ""))
    (out_dir / "book_outline.json").write_text(json.dumps(o, ensure_ascii=False), encoding="utf-8")
    m = json.loads((labels_dir / "book_meta.json").read_text(encoding="utf-8")) if (labels_dir / "book_meta.json").exists() else {}
    a = m.setdefault("answer", {})
    a["translators"] = rng.choice((["مترجم یک", "None", " ", "مترجم دو"], "none", []))
    a["editors"] = rng.choice((["ویراستار"], ""))
    a["year"] = rng.choice(("۱۳۹۹", "none"))
    if rng.random() < 0.5:
        a["subtitle"] = "زیرعنوان"
    (out_dir / "book_meta.json").write_text(json.dumps(m, ensure_ascii=False), encoding="utf-8")


def from_decisions(ocr_dir, out):
    from fake_corrections import converted
    *_, dec = converted(ocr_dir, None)
    out.mkdir(parents=True, exist_ok=True)
    for pdf, d in dec.items():
        lines = [{"i": r, **{k: it[k] for k in ("r", "l", "n", "p", "m", "a", "t") if k in it}} for r, it in sorted(d["lines"].items())]
        g = {"page": {"type": d["type"], "pn": str(d["n"]) if d.get("n") else ""}, "lines": lines,
             "missing": d.get("missing") or [], "toc": d.get("toc") or [], "valid": True}
        (out / f"p-{pdf:03d}.json").write_text(json.dumps(g, ensure_ascii=False), encoding="utf-8")
    (out / "book_outline.json").write_text(json.dumps({"headings": [], "answer": {"headings": []}}), encoding="utf-8")
    (out / "book_meta.json").write_text(json.dumps({"answer": {"title": "عنوان کتاب", "authors": ["نویسنده"]}}, ensure_ascii=False), encoding="utf-8")


GLUED = re.compile(rf"(?<=[^\s{DIG}/\-(])([{DIG}]{{1,3}})(?=[\s.،؛:!?؟»«)\]\u200c]|$)")
SPACED = re.compile(rf"(?<=[^\s{DIG}])(\s?)([{DIG}]{{1,3}})(?![{DIG}])")


def change(g, rows, joined, rng, missing=True):
    lines = {it["i"]: it for it in g.get("lines", []) if isinstance(it, dict) and isinstance(it.get("i"), int)}
    words_page = rng.random() < 0.6
    if words_page:
        g["markers_with_words"] = True
    for i, it in lines.items():
        text = rows.get(i, {}).get("text", "")
        words = text.split()
        if not words:
            continue
        r = it.get("r")
        x = rng.random()
        if r in ("body", "quote", "verse", "reference") and x < 0.25:  # a marker where the OCR read digits, or anywhere
            runs = list(SPACED.finditer(text))
            if runs and rng.random() < 0.8:
                k = to_int(rng.choice(runs).group(2))
                k = rng.choice((k, k + 1, k * 10 + rng.randrange(10), max(1, k - 1), int(str(k)[:-1] or 1)))
            else:
                k = rng.randint(1, 60)
            it["m"] = sorted(set((it.get("m") or []) + [k]))
        if it.get("m") and words_page:
            pick = []
            for k in it["m"]:
                hit = next((m for m in GLUED.finditer(text) if to_int(m.group(1)) == k), None)
                y = rng.random()
                if hit is not None and y < 0.5:
                    pick.append(text[:hit.start()].split()[-1] if text[:hit.start()].split() else words[0])
                elif y < 0.8:
                    w = rng.choice(words)
                    pick.append(rng.choice((w, w + "،", "«" + w, w.replace("ی", "ي"))))
                elif y < 0.9:
                    pick.append(rng.choice(("واژه‌ای‌نیست", FA[k % 10])))
                else:
                    pick.append(" ".join(words[:2]))
            if rng.random() < 0.9:
                it["a"] = pick
        if r == "note" and x < 0.4:
            it["r"] = "endnote"
            g.setdefault("page", {})["type"] = "endnotes"
        elif r == "heading" and x < 0.3:
            it["t"] = text + rng.choice(("", " (تصحیح)", "۱"))
        elif r == "body" and x > 0.97:
            it["r"] = rng.choice(("byline", "epigraph", "heading"))
            it["l"] = rng.choice((1, 2, 3))
        elif r == "note" and x > 0.9:
            it["n"] = rng.choice((0, None, it.get("n", 1)))
    for row, jrows in joined:  # a note number boxed apart and joined to its line: its own label
        for jr in jrows:
            if rng.random() < 0.7:
                lines.setdefault(jr, {"i": jr})
                lines[jr].update(rng.choice(({"r": "noise"}, {"r": "note", "n": rng.randint(1, 30)}, {"r": "pagenum"})))
                if lines[jr] not in g["lines"]:
                    g["lines"].append(lines[jr])
                if row in lines and rng.random() < 0.5:
                    lines[row].update({"r": "note", "n": rng.choice((0, None, rng.randint(1, 30)))})
    page = g.setdefault("page", {})
    y = rng.random()
    if y < 0.15:
        page["type"] = rng.choice(("part", "opening", "cover", "figure", "blank", "ad", "title"))
    elif y < 0.2:
        page["type"] = "contents"
        g["toc"] = [{"t": rows[i]["text"][:40], "pg": rng.choice((FA[rng.randrange(1, 10)], "", "۱۲.", "x")), "l": rng.choice((1, 2, None))}
                    for i in sorted(rows)[:5]] + [{"t": "  ", "pg": "1"}]
    if rng.random() < 0.3:
        page["pn"] = rng.choice(("- ۱۲ -", "۱۲۳۴۵", "", "ب", "(" + FA[rng.randrange(10)] + ")"))
    if rng.random() < 0.3 and rows and missing:
        first = min(rows)
        g.setdefault("missing", []).append({"r": rng.choice(("heading", "byline", "body")), "l": rng.choice((1, 2, None)),
                                            "t": rng.choice(("عنوانی که خوانده نشد", " ", "نام نویسنده")),
                                            rng.choice(("before", "after")): rng.choice((first, 9999))})


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("ocr_dir")
    ap.add_argument("labels_dir")
    ap.add_argument("out_dir")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--share", type=float, default=0.3)
    ap.add_argument("--no-missing", action="store_true")
    a = ap.parse_args()
    fake(a.ocr_dir, a.labels_dir, a.out_dir, a.seed, a.share, not a.no_missing)
