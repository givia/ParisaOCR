# Porting the EPUB converter to JavaScript

The Python converter in `parisaocr/ebook/` is being ported to `web/js/ebook/`, so that the web
page makes EPUBs in the browser; the Python converter will then be removed. Until then it is
the oracle: a port must give **the same result as Python on the same input**, not a result
that looks right.

## How a port is tested

`web/tools/ebook_dump.py` ran the Python converter, stage by stage, on books of
`/home/givia/Workspace/tesseract/work/epub/*/work/ocr-*`, and wrote each stage's result to
`/home/givia/Workspace/tesseract/work/webport/BOOK/`:

| file | stage (Python) | JS module |
|---|---|---|
| `1-pages.json` | `source.load(ocr_dir)` | `source.js` |
| `2-layouts.json` | `layout.analyze_all(pages)` (the bundled line-role models) | `layout.js`, `roles.js` |
| `3-refined.json` | `refine.refine(L)` for every layout (no `markernum` rereading) | `refine.js`, `markers.js` |
| `4-ordered.json` | `order.order(layouts)` | `order.js` |
| `5-book.json` | `structure.build(ordered)` | `structure.js`, `notes.js`, `decisions.js`, `labels.js` (what it needs) |
| `book.epub` | `epub.write(book, path, {"title": "test"})` | `epub.js` |
| `ink/PAGE.bin` | each page's ink (gray < 128), what the port reads instead of the page image | `ink.js` |
| `ocr.txt` | the OCR folder (`jsonl/p-NNN.jsonl`, `pages/`, `notenum.json`, `markernum.json`) | |

With `--labels DIR`, `--corrections FILE` (a review.json) or `--marks FILE` the dump runs as `convert.py` runs
with them (corrections → `analyze_all(labels, reviewed)` → `apply_pages` → `marks.apply_figures` → refine → order →
`build(marks, cover_page)`, the meta from book_meta.json and the corrections); `2-layouts.json` is then the layouts
after `apply_pages` and `apply_figures`, and the dump also holds `inputs.json` (the inputs as the files hold them:
`{"labels": {"pages": {index: p-NNN.json}, "outline", "meta"}, "corrections", "marks"}`) and `meta.json` (the meta
the EPUB was written with). The stage adapters read them (`web/test/ebook/inputs.mjs`). Dumps with inputs:
`BOOK-labels` (Gemini labels), `BOOK-marks` (a marks file), `BOOK-corrN` and `BOOK-labels-corrN` (corrections made
by `web/tools/fake_corrections.py` with seed N, kept in `webport/corrections/`), `BOOK-fakelabelsN` (labels changed
at random by `web/tools/fake_labels.py`, in `webport/fakelabels/`: what the real labels lack, such as marker words,
endnotes, bylines, joined number boxes), `BOOK-fakemarksN` (`web/tools/fake_marks.py`, in `webport/fakemarks/`).

Each stage is tested alone, from **Python's** result of the stage before it, so stages can be
ported in any order:

    node web/test/ebook/stage.mjs STAGE [BOOK...] [--max N]

`web/test/ebook/stages/STAGE.mjs` exports `run(dir)` (the stage's result for the book in DIR) and
`expected` (the dump to compare with, e.g. `'2-layouts'`), or `check(dir)` for a comparison of its
own (the EPUB). The comparison (`compare.mjs`) matches objects by position, numbers within 1e-9
relative, a missing attribute the same as None. **Done means: every dumped book the same.** If a
difference cannot be removed (it would need Python's exact float formatting of something, say),
explain it precisely instead of loosening the comparison.

## The graph format

`graph.js`: `revive(json)` turns a dump into live objects, `serialize(obj)` back. A Python object is
a plain JS object with the **same attribute names (snake_case)** and `$type` (its class name); a
dict is a `Map`, a set a `Set`, a tuple an array. Shared objects stay shared (a line in
`page.lines` and in `L.body` is the same object), and the comparison checks that.

- Create objects with `make(type, fields)` (graph.js), all dataclass fields **in the Python field
  order, with their defaults**, and dynamic attributes only where Python sets them (a missing
  attribute and None compare equal, so `getattr(l, "x", None)` is `l.x ?? null`).
- Never leave `undefined` where Python has None: use `null`.
- Python `id(l)` sets of objects: a `Set` of the objects themselves.

## Naming

One JS module per Python module, same name. Functions: camelCase of the Python name
(`analyze_all` → `analyzeAll`, `_row_of` → `rowOf`, not exported unless another module uses it).
Module constants keep their Python names (`DIGITS`, `MARK`). JSDoc types where they help; keep
the Python docstrings as comments (shortened if long) and the comments that explain a rule: the
code is read by people who know the Python.

## Python semantics that JavaScript does not have (`py.js`)

- **Truthiness**: `[]`, `''`, `0`, `None`, empty dict/set are false in Python; in JS `[]`, `{}` and
  empty Maps are true. `if not L.body:` is `if (!L.body.length)`.
- **Digits**: Python's `\d`, `str.isdigit()`, `int()` take Persian and Arabic-Indic digits; JS's
  `\d` and `Number()` do not. Use `pyRe` (translates `\d \w \s \b` to their Unicode meaning) or
  `PY_D/PY_W/PY_S` in character classes, `isdigit`, `textutil.toInt`/`asciiDigits`.
- **White space**: Python's `str.split()`, `strip()`, `\s` differ from JS's (`\u200c`, the ZWNJ,
  is not white space in either; `\ufeff` is in JS only). Use `py.split`, `py.strip`.
- **Regex**: `re.match` anchors at the start (`py.match`), `re.fullmatch` at both ends
  (`py.fullmatch`), `re.sub` replacement syntax `\1`, `\g<name>` (`py.sub`), `re.findall`
  (`py.findall`). Named groups `(?P<x>...)` → `(?<x>...)` (`pyRe` does it). `re.finditer(text, pos)`:
  a `g`-flag RegExp with `lastIndex = pos`. Lookbehind works in JS.
- **Numbers**: `round()` is half-to-even (`py.round`, also `round(x, n)`); `//` floors
  (`py.floordiv`), `%` takes the divisor's sign (`py.mod`), `int(x)` truncates (`Math.trunc`).
  `str(float)` prints `1.0` where JS prints `1`: matters wherever a number becomes text.
- **Comparison and sorting**: tuples compare element by element, strings by code point
  (`py.cmp`); `sorted(key=...)` is stable, also with `reverse=True` (`py.sorted`); `max(key=...)`
  and `min` return the first best (`py.max`, `py.min`). Never use `Array.sort` with a key that can
  tie unless the Python order of ties is kept.
- **Collections**: `Counter` (`py.counter`, `py.mostCommon` keeps first-seen order among ties),
  `dict.get(k, d)`, `setdefault`; a Map keyed by a tuple needs `py.tupleKey(t)`.
- **numpy**: `np.median`, `np.percentile` (linear), `np.mean` (`py.median`, `py.percentile`,
  `py.mean`); boolean masks and slices become loops (`ink.js` has the ones on the page ink:
  `rowSums`, `colSums`, `sum`, `crop`; slice bounds clip as Python's). `np.argmax` takes the first
  maximum.
- **difflib.SequenceMatcher**: `py.SequenceMatcher(a, b, autojunk)` (same blocks and ratio as
  CPython's, tested on 800 cases).
- **Strings**: `len(s)` counts code points (`py.len`); Persian is in the BMP, so `.length` is the
  same for it, but not for every character a book has.

## The page images

The browser does not keep page images; it keeps each page's **ink** (gray < 128) as `Ink`
(`ink.js`: width, height, one byte a pixel, `at(x, y)`), loaded per page by an async loader
(`(page) => Promise<Ink>`; in the tests `web/test/ebook/inkdir.mjs`). A stage that reads the ink
is async and takes the loader; the rest stays synchronous. `imagecache` (keeping results between
rebuilds) is not needed in the port: compute directly.

## Rules

- Do not change the Python code, the dumps, or the shared files (`py.js`, `graph.js`, `ink.js`,
  `textutil.js`, `compare.mjs`, `stage.mjs`, `inkdir.mjs`). A helper they lack goes in your own
  module; say so in your report, and it will be moved to `py.js`.
- `labels.js` holds what the no-label path needs; the structure port owns it.
- No new dependencies: plain ES modules that run in the browser and in Node.
- Do not commit; do not print or copy book text anywhere but the comparison output.
