"""Plausible random corrections of a book, in the review panel's format (NAME.review.json, `corrections`), for testing
the JavaScript port's corrected path against the Python converter. A transitional tool, like ebook_dump.py.

    uv run python web/tools/fake_corrections.py OCR_DIR OUT_FILE [--seed N] [--labels DIR] [--pages K]

The book is converted as `parisaocr epub` converts it (with the labels when given), its decisions collected as the
panel shows them (`decisions.collect`), and K pages (default 16) are edited the way the panel's buttons edit them, each
edit through `corrections.edit_page` (so the file is what the panel writes): roles (with a heading's level and a note's
number as the panel sets them), heading levels, paragraph starts, note numbers (0: the note goes on), a footnote cut,
note markers with their words (and taken back), corrected text (and taken back), a line split in two, lines added
after or before a row (headings among them) and their fields changed, the page type, printed number, crop, rotation,
pictures drawn and removed, tables as images or HTML, a page kept, contents entries; pages accepted as right, a page
reverted; the book's data, its cover, issues ignored. Seeded: the same seed gives the same file. With --moved F, a
share F of the changed lines are stored as if the OCR had been run again since: under another row (found again by
their box), with their box moved a little, or moved away (lost).
"""
import argparse
import pathlib
import random
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from parisaocr.ebook import corrections, decisions, layout, order, refine, source, structure  # noqa: E402

ROLES = ("body", "heading", "byline", "epigraph", "quote", "verse", "note", "endnote", "reference", "caption", "table",
         "figure", "contents", "header", "pagenum", "noise", "other")
PAGE_TYPES = ("text", "opening", "part", "contents", "cover", "title", "imprint", "dedication", "epigraph", "endnotes",
              "bibliography", "index", "figure", "table", "ad", "blank", "other")
PARA_ROLES = ("body", "quote", "reference", "verse", "other")
MARKER_ROLES = ("body", "quote", "verse", "heading", "caption", "reference", "byline", "epigraph", "other")
FA = "۰۱۲۳۴۵۶۷۸۹"


def fa(n):
    return "".join(FA[int(c)] for c in str(n))


def lead_number(text):
    """panel.js leadNumber: the number a note line starts with, else 0."""
    m = re.match(r"^[\s'\"(\[\-–.]*([0-9۰-۹٠-٩]{1,3})", (text or "").strip())
    if not m:
        return 0
    return int(m.group(1).translate(str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")))


def converted(ocr_dir, labels_dir):
    ps = source.load(ocr_dir)
    layouts = layout.analyze_all(ps, labels_dir=str(labels_dir) if labels_dir else None)
    for L in layouts:
        refine.refine(L)
    ordered = order.order(layouts)
    book = structure.build(ordered)
    return ps, layouts, ordered, book, decisions.collect(layouts, book, ordered)


class Faker:
    def __init__(self, ocr_dir, dec, pages, rng):
        self.ocr_dir, self.dec, self.rng = ocr_dir, dec, rng
        self.pages = {p.index: p for p in pages}
        self.data = corrections.empty()

    def view(self, pdf):
        """The page as the panel shows it: [(row, text, bbox, current reading)], its page fields, missing, toc."""
        rows = source.rows(self.ocr_dir, pdf)
        page = corrections._current(self.data["pages"].get(pdf), self.dec[pdf], rows)
        lines = [(it["i"], it.get("x") or rows[it["i"]]["text"], rows[it["i"]]["bbox"], it) for it in page["lines"]]
        return rows, page, lines

    def edit(self, pdf, edits):
        rows = source.rows(self.ocr_dir, pdf)
        corrections.edit_page(self.data, pdf, self.dec[pdf], rows, edits)

    # -- the panel's edits --
    def set_role(self, pdf, lines):
        sel = self.rng.sample(lines, min(len(lines), self.rng.choice((1, 1, 2, 3))))
        role = self.rng.choice(ROLES)
        out = {}
        for row, text, _, d in sel:
            f = {"r": role}
            if role == "heading" and not d.get("l"):
                f["l"] = 2
            if role in ("note", "endnote") and d.get("r") != role:
                f["n"] = lead_number(text)
            out[row] = f
        self.edit(pdf, {"lines": out})

    def set_level(self, pdf, lines):
        row = self.rng.choice(lines)[0]
        self.edit(pdf, {"lines": {row: {"r": "heading", "l": self.rng.choice((1, 1, 2, 3))}}})

    def toggle_para(self, pdf, lines):
        sel = [x for x in lines if x[3].get("r") in PARA_ROLES]
        if not sel:
            return
        sel = self.rng.sample(sel, min(len(sel), self.rng.choice((1, 2))))
        on = not all(x[3].get("p") for x in sel)
        self.edit(pdf, {"lines": {row: {"p": on} for row, *_ in sel}})

    def note_number(self, pdf, lines):
        notes = [x for x in lines if x[3].get("r") in ("note", "endnote")] or lines
        row, text, _, d = self.rng.choice(notes)
        n = self.rng.choice((0, 0, lead_number(text), (d.get("n") or 0) + 1, self.rng.randint(1, 40)))
        self.edit(pdf, {"lines": {row: {"n": max(0, n)}}})

    def cut_at(self, pdf, lines):
        ys = sorted(b[1] for _, _, b, _ in lines)
        y = ys[int(len(ys) * self.rng.uniform(0.55, 0.95))]
        out = {}
        for row, text, b, d in lines:
            if d.get("r") in ("header", "pagenum", "noise", "figure", "table"):
                continue
            if b[1] >= y - 2:
                out[row] = {"r": "note", "n": d["n"] if d.get("r") == "note" and d.get("n") is not None else lead_number(text)}
            elif d.get("r") == "note":
                out[row] = {"r": "body"}
        if out:
            self.edit(pdf, {"lines": out})

    def markers(self, pdf, lines):
        cands = [x for x in lines if x[3].get("r") in MARKER_ROLES and len(x[1].split()) >= 3]
        if not cands:
            return
        row, text, _, d = self.rng.choice(cands)
        words = text.split()
        if d.get("m") and self.rng.random() < 0.3:  # one taken away (panel removeMarker)
            m, a = list(d["m"]), list(d.get("a") or [])
            i = self.rng.randrange(len(m))
            m.pop(i)
            if len(a) > i:
                a.pop(i)
            self.edit(pdf, {"lines": {row: {"m": m, "a": a if len(a) == len(m) else []} if m else {"m": [], "a": []}}})
            return
        pairs = [(x, w) for x, w in zip(d.get("m") or [], d.get("a") or []) if w]
        for _ in range(self.rng.choice((1, 1, 2))):
            i = self.rng.randrange(len(words))
            last = re.split(r"[0-9۰-۹٠-٩]", words[i])[0] or words[i]
            phrase = last
            for k in range(1, min(4, i + 1) + 1):  # panel uniquePhrase: the shortest run ending at word I found once
                ph = " ".join(words[i - k + 1:i] + [last])
                if text.count(ph) == 1:
                    phrase = ph
                    break
            pairs.append((self.rng.randint(1, 30), phrase))
        pairs.sort(key=lambda p: text.find(p[1]) + len(p[1]))
        if self.rng.random() < 0.15:  # markers without their words (an older panel, a list typed in)
            self.edit(pdf, {"lines": {row: {"m": [p[0] for p in pairs], "a": []}}})
        else:
            self.edit(pdf, {"lines": {row: {"m": [p[0] for p in pairs], "a": [p[1] for p in pairs]}}})

    def text(self, pdf, lines):
        row, text, _, d = self.rng.choice(lines)
        words = text.split()
        how = self.rng.choice(("drop", "change", "add", "digits", "reset"))
        if how == "reset":
            self.edit(pdf, {"lines": {row: {"x": None}}})
            return
        if how == "drop" and len(words) > 1:
            words.pop(self.rng.randrange(len(words)))
        elif how == "change":
            i = self.rng.randrange(len(words))
            words[i] = words[i][::-1] if len(words[i]) > 1 else words[i] + "ی"
        elif how == "digits":
            words.insert(self.rng.randrange(len(words) + 1), fa(self.rng.randint(1, 300)))
        else:
            words.insert(self.rng.randrange(len(words) + 1), self.rng.choice(("و", "که", "این", "آن", "نیز", "the")))
        v = " ".join(words).strip()
        self.edit(pdf, {"lines": {row: {"x": v if v and v != text else None}}})

    def added_after(self, d, row, text):
        add = {"r": d.get("r", "body"), "t": text, "after": row, "p": False}
        if d.get("r") in ("note", "endnote"):
            add["n"] = lead_number(text)
        if d.get("r") == "heading":
            add["l"] = d.get("l") or 2
        return add

    def split_line(self, pdf, lines, page):
        cands = [x for x in lines if len(x[1].split()) >= 4]
        if not cands:
            return
        row, text, _, d = self.rng.choice(cands)
        words = text.split()
        at = self.rng.randrange(1, len(words))
        a, b = " ".join(words[:at]), " ".join(words[at:])
        self.edit(pdf, {"lines": {row: {"x": a if a != text else None}},
                        "missing": list(page.get("missing") or []) + [self.added_after(d, row, b)]})

    def add_line(self, pdf, lines, page):
        row, text, _, d = self.rng.choice(lines)
        t = self.rng.choice(("سطری که خوانده نشد", "۱۲ یادداشتی تازه", "دنبالهٔ متن", "A line in English"))
        missing = list(page.get("missing") or [])
        if self.rng.random() < 0.5:
            missing.append(self.added_after(d, row, t))
        else:  # a heading the OCR missed, above the row (panel addhead)
            missing.append({"r": "heading", "l": self.rng.choice((1, 2, 3)), "t": t, "before": row})
        self.edit(pdf, {"missing": missing})

    def change_missing(self, pdf, page):
        missing = [dict(m) for m in page.get("missing") or []]
        if not missing:
            return
        i = self.rng.randrange(len(missing))
        f = self.rng.choice(("r", "l", "n", "t", "drop"))
        if f == "drop":
            missing.pop(i)
        elif f == "r":
            v = self.rng.choice(("body", "heading", "note", "endnote", "quote", "byline"))
            missing[i]["r"] = v
            missing[i].pop("l", None)
            missing[i].pop("n", None)
            if v == "heading":
                missing[i]["l"] = 2
            if v in ("note", "endnote"):
                missing[i]["n"] = lead_number(missing[i]["t"])
        elif f == "t":
            missing[i]["t"] = missing[i]["t"] + " " + self.rng.choice(("و", "نیز"))
        else:
            missing[i][f] = self.rng.randint(0, 3)
        self.edit(pdf, {"missing": missing})

    def page_field(self, pdf, lines, page):
        p = self.pages[pdf]
        what = self.rng.choice(("type", "type", "pn", "crop", "rotate", "figures", "unfigure", "tables", "keep", "unkeep", "pn_reset"))
        if what == "type":
            self.edit(pdf, {"page": {"type": self.rng.choice(PAGE_TYPES)}})
        elif what == "pn":
            n = self.dec[pdf].get("n") or self.rng.randint(1, 300)
            self.edit(pdf, {"page": {"pn": self.rng.choice((str(n + self.rng.choice((-1, 1, 2))), fa(n + 1), f"- {fa(n)} -"))}})
        elif what == "pn_reset":
            self.edit(pdf, {"page": {"pn": None}})
        elif what in ("crop", "rotate"):
            if what == "crop" or self.rng.random() < 0.5:
                self.edit(pdf, {"page": {"type": self.rng.choice(("figure", "cover"))}})
            if what == "crop":
                x0, y0 = self.rng.randint(0, p.width // 4), self.rng.randint(0, p.height // 4)
                self.edit(pdf, {"page": {"crop": [x0, y0, self.rng.randint(p.width // 2, p.width), self.rng.randint(p.height // 2, p.height)]}})
            else:
                self.edit(pdf, {"page": {"rotate": self.rng.choice((0, 90, 180, 270))}})
        elif what == "figures":
            x0, y0 = self.rng.randint(0, p.width // 2), self.rng.randint(0, p.height // 2)
            box = [x0, y0, x0 + self.rng.randint(100, p.width // 2), y0 + self.rng.randint(100, p.height // 3)]
            figures = list((page["page"].get("figures") or [])) + [box]
            inside = [row for row, _, b, _ in lines if box[0] <= (b[0] + b[2]) / 2 <= box[2] and box[1] <= (b[1] + b[3]) / 2 <= box[3]]
            self.edit(pdf, {"page": {"figures": figures}, "lines": {r: {"r": "figure"} for r in inside}})
        elif what == "unfigure":  # every picture removed: its lines text again
            self.edit(pdf, {"page": {"figures": []}, "lines": {row: {"r": "body"} for row, _, _, d in lines if d.get("r") == "figure"}})
        elif what == "tables":
            self.edit(pdf, {"page": {"tables": self.rng.choice(("image", "html"))}})
        elif what == "keep":
            self.edit(pdf, {"page": {"keep": True}})
        else:
            self.edit(pdf, {"page": {"keep": None}})

    def toc(self, pdf, lines):
        entries = []
        for row, text, _, d in self.rng.sample(lines, min(len(lines), self.rng.randint(2, 8))):
            t = re.sub(r"[\s.…·]*[0-9۰-۹]+\s*$", "", text).strip()
            entries.append({"t": t or text, "pg": self.rng.choice((fa(self.rng.randint(1, 250)), str(self.rng.randint(1, 250)), "")),
                            "l": self.rng.choice((1, 1, 2))})
        self.edit(pdf, {"page": {"type": "contents"}})
        self.edit(pdf, {"toc": [e for e in entries if e["t"]]})

    def page(self, pdf):
        kinds = ["role", "role", "level", "para", "note", "markers", "markers", "text", "text", "split", "add", "missing",
                 "page", "page", "cut", "toc"]
        for _ in range(self.rng.randint(1, 5)):
            rows, page, lines = self.view(pdf)
            if not lines:
                self.page_field(pdf, lines, page)
                continue
            k = self.rng.choice(kinds)
            {"role": lambda: self.set_role(pdf, lines), "level": lambda: self.set_level(pdf, lines),
             "para": lambda: self.toggle_para(pdf, lines), "note": lambda: self.note_number(pdf, lines),
             "markers": lambda: self.markers(pdf, lines), "text": lambda: self.text(pdf, lines),
             "split": lambda: self.split_line(pdf, lines, page), "add": lambda: self.add_line(pdf, lines, page),
             "missing": lambda: self.change_missing(pdf, page), "page": lambda: self.page_field(pdf, lines, page),
             "cut": lambda: self.cut_at(pdf, lines), "toc": lambda: self.toc(pdf, lines)}[k]()


def move_rows(data, share, rng):
    """Some changed lines as if the OCR had been run again: another row number (their box finds them), the box a few
    pixels off, or far off (the line is lost)."""
    for page in data["pages"].values():
        for it in page.get("lines", []):
            if not it.get("h") or rng.random() >= share:
                continue
            how = rng.choice(("row", "row", "nudge", "far"))
            if how == "row":
                old = it["i"]
                it["i"] = old + 1000
                for m in page.get("missing") or []:
                    for k in ("before", "after"):
                        if m.get(k) == old:
                            m[k] = it["i"]
            elif how == "nudge":
                it["b"] = [v + rng.randint(-3, 3) for v in it["b"]]
            else:
                it["b"] = [v + 5000 for v in it["b"]]


def fake(ocr_dir, out, seed=0, labels_dir=None, n_pages=16, moved=0.0):
    ocr_dir = pathlib.Path(ocr_dir)
    rng = random.Random(seed)
    ps, layouts, ordered, book, dec = converted(ocr_dir, labels_dir)
    f = Faker(ocr_dir, dec, ps, rng)
    text_pages = [pdf for pdf, d in sorted(dec.items()) if d["lines"]]
    chosen = rng.sample(text_pages, min(len(text_pages), n_pages))
    for pdf in chosen:
        f.page(pdf)
    for pdf in rng.sample([p for p in text_pages if p not in chosen], min(3, len(text_pages) - len(chosen))):
        f.edit(pdf, {})  # looked at and found right
    if chosen:
        corrections.revert_page(f.data, rng.choice(chosen))  # one taken back
    meta = {k: v for k, v in {"title": "کتاب آزمایشی " + fa(seed), "author": rng.choice(("نویسندهٔ یک", ["نویسنده یک", "نویسنده دو"])),
                               "translator": "مترجم", "publisher": "", "subtitle": None, "language": "fa"}.items()
            if rng.random() < 0.7}
    corrections.edit_book(f.data, {"meta": meta})
    if rng.random() < 0.7:
        figs = [L.page.index for L in layouts if L.kind == "figure"] or [ps[0].index]
        corrections.edit_book(f.data, {"cover": rng.choice(figs + [rng.choice(text_pages)])})
    f.data["ignored"] = sorted({f"{k}:{rng.choice(text_pages)}" + (f":{rng.randint(0, 30)}" if k in ("role", "text", "note") else "")
                                for k in rng.sample(("role", "text", "page", "note", "numbering", "left", "chapter"), 3)})
    if moved:
        move_rows(f.data, moved, rng)
    corrections.save(out, f.data)
    return f.data


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("ocr_dir")
    ap.add_argument("out")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--labels")
    ap.add_argument("--pages", type=int, default=16)
    ap.add_argument("--moved", type=float, default=0.0)
    a = ap.parse_args()
    d = fake(a.ocr_dir, a.out, a.seed, a.labels, a.pages, a.moved)
    print(f"{a.out}: {len(d['pages'])} pages, {sum(corrections.human(p) for p in d['pages'].values())} changed")
