"""What the Python EPUB converter makes of a book at each stage, for checking the JavaScript port
against it (web/test/ebook/compare.mjs). A transitional tool: it goes with the Python converter.

    uv run python web/tools/ebook_dump.py OCR_DIR OUT_DIR [--labels DIR] [--corrections FILE] [--marks FILE]

OCR_DIR is a book's OCR folder (jsonl/, pages/, as `parisaocr ocr` writes it, with notenum.json and
markernum.json when the converter made them). The stages run as `parisaocr epub` runs them (convert.py,
without re-reading the figures' orientation): without a language model, corrections or marks by default;
with --labels, a page labeller's labels (LABELS/p-NNN.json, book_outline.json, book_meta.json); with
--corrections, a person's corrections from the review panel (NAME.review.json); with --marks, a marks file
(NAME.marks.json). After each stage its result is written to OUT_DIR:

    1-pages.json     source.load
    2-layouts.json   layout.analyze_all, then corrections.apply_pages and marks.apply_figures
    3-refined.json   refine.refine on every layout
    4-ordered.json   order.order
    5-book.json      structure.build (with the marks and the cover a person chose)
    book.epub        epub.write: meta {"title": "test"} without inputs; with them, the meta convert.py
                     makes (book_meta.json, then the corrections' book data; the title else the front
                     matter's first line, else "test")
    inputs.json      with inputs: {"labels": {"pages": {index: p-NNN.json}, "outline": book_outline.json,
                     "meta": book_meta.json} or null, "corrections": the review.json data or null,
                     "marks": the marks file's data or null}, as the files hold them
    meta.json        with inputs: the meta the EPUB was written with
    ocr.txt          OCR_DIR
    ink/p-NNN.bin    each page's ink (gray < 128) as zlib-compressed np.packbits rows, with
    ink/index.json   the pages' sizes: what the port reads instead of the page images

The JSON keeps the object graph: an object is {"$id": n, "$type": class, ...its attributes} the
first time and {"$ref": n} after; a dict is {"$map": [[key, value]...]} (keys keep their types), a
set {"$set": [...]}, a tuple a list, a float that is not finite {"$float": "nan"}.
"""
import json
import math
import pathlib
import sys
import zlib

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from parisaocr.ebook import corrections as corr_mod, epub, imagecache, labels, layout, marks as marks_mod, order, refine, source, structure  # noqa: E402


def graph(obj):
    """OBJ as JSON-ready data, shared objects written once."""
    ids = {}

    def walk(o):
        if o is None or isinstance(o, (bool, str, int)):
            return o
        if isinstance(o, float):
            return o if math.isfinite(o) else {"$float": str(o)}
        if isinstance(o, np.generic):
            return walk(o.item())
        if isinstance(o, np.ndarray):
            return walk(o.tolist())
        if isinstance(o, pathlib.PurePath):
            return str(o)
        if isinstance(o, (list, tuple)):
            return [walk(x) for x in o]
        if isinstance(o, (set, frozenset)):
            items = [walk(x) for x in o]
            return {"$set": sorted(items, key=lambda x: json.dumps(x, sort_keys=True, ensure_ascii=False))}
        if isinstance(o, dict):
            return {"$map": [[walk(k), walk(v)] for k, v in o.items()]}
        if hasattr(o, "__dict__"):
            if id(o) in ids:
                return {"$ref": ids[id(o)][0]}
            ids[id(o)] = (len(ids), o)  # keep O alive: its id must not be reused while walking
            out = {"$id": ids[id(o)][0], "$type": type(o).__name__}
            for k, v in vars(o).items():
                out[k] = walk(v)
            return out
        raise TypeError(f"cannot write {type(o).__name__}")

    return walk(obj)


def write(path, obj):
    path.write_text(json.dumps(graph(obj), ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def _json(path):
    try:
        return json.loads(pathlib.Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def inputs(labels_dir, corr_path, marks_path):
    """The inputs as the port takes them, read from their files as they are."""
    lab = None
    if labels_dir:
        d = pathlib.Path(labels_dir)
        lab = {"pages": {str(int(f.stem[2:])): _json(f) for f in sorted(d.glob("p-*.json"))},
               "outline": _json(d / "book_outline.json"), "meta": _json(d / "book_meta.json")}
    return {"labels": lab, "corrections": _json(corr_path) if corr_path else None,
            "marks": _json(marks_path) if marks_path else None}


def dump(ocr_dir, out, labels_dir=None, corr_path=None, marks_path=None, name="test"):
    ocr_dir, out = pathlib.Path(ocr_dir), pathlib.Path(out)
    given = bool(labels_dir or corr_path or marks_path)
    (out / "ink").mkdir(parents=True, exist_ok=True)
    ps = source.load(ocr_dir)
    write(out / "1-pages.json", ps)
    index = {}
    for p in ps:
        ink = imagecache.ink(p.image)
        (out / "ink" / f"{p.id}.bin").write_bytes(zlib.compress(np.packbits(ink, axis=1).tobytes(), 6))
        index[p.id] = {"width": int(ink.shape[1]), "height": int(ink.shape[0])}
    (out / "ink" / "index.json").write_text(json.dumps(index), encoding="utf-8")
    # as convert.convert: the corrections, the marks, the layout with the labels and the pages a person corrected
    corr = corr_mod.load(corr_path) if corr_path else corr_mod.empty()
    reviewed = corr_mod.labels_for(corr, lambda pdf: source.rows(ocr_dir, pdf)) if corr["pages"] else {}
    marks = marks_mod.load(marks_path) if marks_path else None
    layouts = layout.analyze_all(ps, labels_dir=str(labels_dir) if labels_dir else None, reviewed=reviewed)
    corr_mod.apply_pages(layouts, reviewed)
    if marks:
        marks_mod.apply_figures(marks, layouts)
    write(out / "2-layouts.json", layouts)
    for L in layouts:
        refine.refine(L)
    write(out / "3-refined.json", layouts)
    ordered = order.order(layouts)
    write(out / "4-ordered.json", ordered)
    book = structure.build(ordered, marks, cover_page=(corr["book"] or {}).get("cover"))
    write(out / "5-book.json", book)
    if given:
        meta = {}
        if labels_dir:  # convert.py's merging: the labeller's book data, then the person's
            found = labels.book_meta(str(labels_dir))
            people = {"author": found.get("authors"), "translator": found.get("translators"), "editor": found.get("editors")}
            for k, v in list(people.items()) + [(k, found.get(k)) for k in ("title", "subtitle", "publisher", "isbn", "year")]:
                v = "، ".join(x for x in v if x) if isinstance(v, list) else v
                if v and not meta.get(k):
                    meta[k] = v
        for k, v in ((corr["book"] or {}).get("meta") or {}).items():
            if v:
                meta[k] = "، ".join(v) if isinstance(v, list) else v
        if not meta.get("title"):
            front = next((b.rows[0] for ch in book.chapters if ch.kind == "front" for b in ch.blocks if b.kind == "lines" and b.rows), None)
            meta["title"] = front or name
        (out / "inputs.json").write_text(json.dumps(inputs(labels_dir, corr_path, marks_path), ensure_ascii=False), encoding="utf-8")
        (out / "meta.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    else:
        meta = {"title": "test"}
    epub.write(book, out / "book.epub", meta)
    (out / "ocr.txt").write_text(str(ocr_dir.resolve()) + "\n", encoding="utf-8")


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("ocr_dir")
    ap.add_argument("out")
    ap.add_argument("--labels")
    ap.add_argument("--corrections")
    ap.add_argument("--marks")
    a = ap.parse_args()
    dump(a.ocr_dir, a.out, a.labels, a.corrections, a.marks)
