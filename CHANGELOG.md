# Changelog

## 0.8.0 (2026-12-21)

- **A new recognition model, parisaocr-fa-0.2, about 30 times faster on a CPU,
  with no PyTorch and no Kraken.** A CNN with a transformer encoder (CTC, 5.8
  million parameters, lines scaled to 64 pixels high), trained from scratch on
  the same lines as 0.1 with stronger shape augmentation (stroke weight,
  slant, elastic warping, very small print), then fine-tuned on lines with
  footnote markers; it ships quantized to 8 bits (6.1 MB) and runs with ONNX
  Runtime, which the line detector already used. On a CPU (4 threads, Ryzen 9
  7950X) a line takes about 8 ms instead of 270 ms, so recognition is about
  0.25 s for a page of 30 lines instead of 8 s; a GPU is no longer needed,
  and PyTorch is no longer installed (a fresh install with its dependencies
  is about 550 MB).
- **Footnote markers are read much better.** On 5,528 markers labelled by
  Gemini in 20 books not used for training, the line reader reads the marker
  right and attached to its word 81.8% of the time instead of 43.9% (two- and
  three-digit markers: 74.0% instead of 39.4%); with the markers re-read on
  their own as well, 86.4% of 2,597 multi-digit markers are right instead of
  69.7%.
- Accuracy elsewhere is about the same or better: on the 750 verified lines
  the character error ignoring spaces is 0.27% (0.39%), word error 5.1%
  (6.1%); 32 verified pages: 97.0% of words found (96.7%); 74 benchmark pages:
  78.7% (77.9%); lines in unseen fonts: 2.0% (2.3%). It trails 0.1 slightly
  on six held-out books labelled by Gemini (0.93% against 0.84%).
- EPUB structure, without a language model, through the whole converter: on
  8 held-out books with a human-made truth, footnotes found 63% instead of 57%,
  linked at their marker 80% instead of 78%, chapter titles right 90% instead
  of 84%, chapters found 58% instead of 57%, section headings found 60%
  instead of 63%; on the 15 development books, footnotes found 93% instead of
  92% and linked 86.2% instead of 85.5%, chapters found 94% instead of 96%. Single
  books move both ways: in one book a contents page with large light-grey
  page numbers, which the line boxes cut in half, is now read with wrong
  numbers, and 7 of its 12 chapters are missed instead of none.
- `--model kraken` reads with the earlier model, 0.1, and
  `--model kraken:PATH` with another Kraken model; both need
  `pip install 'parisaocr[kraken]'`. `--model onnx:PATH` takes another model
  exported by the training code.
- Fixed: the re-read footnote markers of a second recognition model of the
  same book (`markernum.json`) were kept in the first model's OCR directory,
  so the two models overwrote each other's readings.

## 0.7.3 (2026-11-27)

- **Every page of a multi-page TIFF is read** (#1, reported with a patch by
  @mahdihaghnegar). A TIFF with several frames, what a scanner writes for a
  stack of sheets, used to be read as its first page only. Each frame is now
  a page: `scan.tif` gives `OUT/pages/scan-001.png`, `scan-002.png`, … and
  `scan-001.txt`, … as a PDF gives `p-001`. It works for a file named on the
  command line, for files in a directory and for uploads in the app, with
  several such files in one run; `--first` and `--last` pick pages as for a
  PDF, `--format pdf` writes one searchable `OUT/pdf/scan.pdf`, and a
  reduced-resolution copy of a page stored in the file (a thumbnail) is not
  taken for a page. A TIFF with one page is read as before.

## 0.7.2 (2026-10-07)

- **Footnote markers of two or three digits are read again, each on its own.**
  The line reader loses digits of small raised markers ("۱۰" for "۱۰۵"),
  mostly the thin ۱ and the dot-like ۰. Each raised mark where the line has no
  number of the page's footnotes is now cropped to its own height (so its
  digits are scaled up) and read with digits only. A number that is one of the
  page's footnotes, and not a marker the line reader read elsewhere on the
  page, then stands for the marker: it replaces a number misread there, and
  where nothing was read it links that footnote if it is free, else it is
  taken as before as a marker of unknown number; it never adds digits to the
  text (a vowel sign taken for a mark stays invisible). On the 23 books we
  score, footnotes linked after the right word went from 209 to 217 (from 199
  to 207 with the rules alone), and no book did worse; on 5,652 markers
  labelled by Gemini, the footnote is linked on the marker's own line 50.1% of
  the time instead of 48.5% (two- and three-digit markers: 56.2% instead of
  53.0%). The readings are kept next to the OCR (`markernum.json`): the first
  conversion of a book with many footnotes takes up to about 20 s longer on a
  CPU, seconds on a GPU.
- Fixed: the first words of a bibliography entry could carry an invisible
  character the converter uses for a footnote marker of unknown number into
  the EPUB, where some readers show it as a box.
- **Rebuilds in the review panel take seconds instead of a minute or two.**
  Corrections are applied after the steps that read the page images and run
  the line-role models, so those results are kept in memory and a rebuild
  redoes only what an edit changed. Rebuild times on the 24 books we test
  went from 22–160 s to 0.6–4.7 s (babi 127 → 4 s), with the same EPUB,
  report and panel, compared file by file on every book. A first conversion
  is about 40% faster too: each page image is read twice instead of three
  times, the role model runs once instead of twice, and contents titles are
  compared without the full comparison where their lengths already rule a
  match out.
- **The panel's EPUB preview shows the page itself.** It used to scroll to the
  page's printed page number, so pages without one (front matter, pages kept
  without a number) showed another page, and a chapter's first page started
  below its title. The panel now writes its own copy of the EPUB with an
  invisible anchor where each PDF page's content begins, and marks the page's
  text and its footnotes in the preview. The EPUB itself is unchanged. A page
  with no text of its own in the EPUB (a printed contents page, a blank page)
  says so. With the preview open, an edit shows there by itself after a pause
  of about a second, without pressing Rebuild.
- A picture's box on the page can be selected in the panel (a click inside it,
  off the lines): the side panel then shows it with Remove, and the Delete key
  removes it. A figure page's crop box is selected the same way (Crop again,
  Whole page). A picture drawn by hand shows on the page at once, not only
  after a rebuild.
- The review panel brings forward the lines where the footnote or heading
  model is sure and the converter decided otherwise, with the model's reading
  shown on the line and in the issue list. Measured on the 23 books we score:
  when the footnote model gives 0.8 or more to a line not taken as a footnote,
  Gemini's labels agree with the model 96.6% of the time (99% from 0.9). Such
  lines are marked unsure and come first: footnotes that went into the text.
  The models' other sure disagreements are right about three times in four and
  are marked "check". On pages a language model labelled, its label stands.
- On a page before the book's first chapter, whose footnotes are not read, the
  panel says so and how to fix it: mark where that part of the book begins as a
  chapter.

## 0.7.1 (2026-10-06)

- Fixed: a book could stop converting with `ValueError: invalid literal for
  int()` when a page kept without a printed number (new in 0.7.0) fell where a
  page number is missing. Such a page gets no page mark, as intended, and the
  numbers it may stand for are no longer reported as missing pages. In the
  report's table of chapters, a chapter that opens on such a page shows "–".

## 0.7.0 (2026-10-06)

- **Review panel: fix anything in a converted book.** `parisaocr epub --review`
  and the app's "Review and fix" tab now open a full review panel in place of
  the chapter marker. It shows every page with each OCR line's role as the
  converter decided it (body, heading, footnote, running head, quote, verse,
  caption …), a heading's level, paragraph starts and note numbers, and how
  sure the converter is. Any of it can be changed: roles (one key for a line or
  a dragged group), levels, paragraph starts, note numbers (splitting and
  merging notes), where a note's marker stands (click the word it follows), a
  misread line's text, a line the OCR missed (of any role) or read as one with
  the next (split it at the cursor), a contents page's entries, the page's type
  and printed number, figure pages (crop, rotation), the pictures on a page
  (draw or remove), tables as images or HTML, the parts and chapters, the
  book's details and cover. "Footnotes start here" fixes a page's footnote area
  in one click, and a running head can be dropped from every page at once.
- A correction changes only what was corrected. A page someone changed is
  still converted as before (by the rules, or by a language model's labels),
  with their changes on top; everything else on the page comes out exactly as
  it did. "Page is right" marks a page as checked and changes nothing. (Checked
  on the 23 books we score: setting every line's paragraph start to the value
  it already had leaves all 32,393 blocks unchanged.)
- **No more pages lost to page numbers.** Two pages that end up with the same
  printed number used to be taken for two scans of one page, and one was
  dropped: in the 23 books we score and one more, 45 pages were dropped this
  way, and only 7 of them had really been scanned twice. Now a page is dropped only if it reads like the
  page it collides with. Any other page stays in the book, after the page
  before it in the PDF, without a printed number of its own. This covers a
  misread number, front matter numbered with letters, and a second run of
  numbers. The number goes to the page whose number was read rather than
  inferred, else to the one its neighbours back. In the scored books, 3 more
  chapters are found and no book got worse in any setup. The report lists the
  pages kept without a number. On the review panel, a page still left out
  comes first among the issues, and "Keep this page in the book" puts it back.
- A note marker placed by hand is followed exactly: the note links after the
  chosen word even where the OCR glued its number to another word, and digits
  the person left on a line are not taken for markers. Markers placed by hand
  also link in English lines and in the halves of a verse line.
- A part's opening page keeps what it prints under the part's title (a
  section's title, the text), whether a person marked it or a language
  model's labels opened the part; that text used to be dropped.
- The open issues come first, least sure first: notes without a marker,
  contents entries no heading matches, chapters the contents do not list, gaps
  in note numbers, lines the models doubt, lines the OCR read uncertainly. The
  confidence is shown as sure / check / unsure, from measured sources: the
  footnote and heading models (AUROC 0.995 and 0.98 against Gemini's labels on
  books they never trained on), the role model (0.90, too sure below 0.99), and
  the OCR's weakest word (0.74 on 750 hand-checked lines).
- Corrections are saved as they are made in `OUT/NAME.review.json`, can be
  undone, are found again after a new OCR (by their lines' boxes), and are used
  by every later conversion. Rebuilding takes seconds. Persian and English.
- When only some pages have a language model's labels, the line-role models
  now decide the others (they used to be switched off for the whole book).
- Fixed: on the pages before the first chapter, the marks the footnote-marker
  search found in the image were left in the text as private-use characters.

## 0.6.0 (2026-10-05)

- **`parisaocr app`: the whole process in the browser.** A local page
  (127.0.0.1 only) for books to EPUB, OCR to text, hOCR, JSONL and searchable
  PDF, and page images. Drop the files or give their paths, set any option of
  `ocr`, `epub` and `pages` (the form is built from the command line's own
  options and shows the equivalent command), and follow each step's progress.
  Then preview the EPUB, read its report, open the chapter review, see each
  page's image next to its text, and download the results. A book whose
  structure a language model decides stops after the OCR with the expected
  cost and sends nothing until that is agreed to. API keys can be saved from
  the page. Jobs are kept in `~/ParisaOCR` (`--home`), run one at a time, can
  be cancelled and resumed, and run the same commands as the command line.
  Persian and English.
- With `PARISAOCR_PROGRESS=1` the commands also print `@progress` JSON lines
  on stderr, which the app reads; without it their output is unchanged.
- The review page answers only requests addressed to 127.0.0.1 or localhost.

## 0.5.1 (2026-10-04)

- **The labeller's options are renamed:** `--llm` (Gemini 3.8 Flash) or
  `--llm MODEL` (a Gemini model, or `openrouter:VENDOR/NAME`) in place of
  `--gemini` and `--gemini-model`, and `--llm-estimate`, `--llm-jobs` in place
  of `--gemini-estimate`, `--gemini-jobs`. The old names still work. A book
  path put right after `--llm` (`--llm book.pdf`) is refused with a message,
  not taken for a model.

## 0.5.0 (2026-10-04)

- **Cheaper labellers through OpenRouter:** `--gemini --gemini-model
  openrouter:VENDOR/MODEL` asks an open model the same questions as Gemini,
  for example `openrouter:qwen/qwen3.8-27b` or
  `openrouter:google/gemma-4-31b-it` (key in `OPENROUTER_API_KEY` or
  `~/.config/openrouter/api_key`). Requests go only to providers that keep no
  data, take none for training and enforce the answer's format
  (`PARISAOCR_OPENROUTER_PROVIDER` can name providers; it cannot weaken those
  settings). Reasoning is switched off where it is optional, as for Gemini.
- **Footnotes linked at their markers more often:** a marker the OCR read one
  digit off ("۳۳" for ۳۲) is replaced instead of doubled (a number of the text
  is left alone unless it is one digit off the marker and stands where a
  marker stands), digits glued to the next word
  are split, markers in list heads and chapter titles are linked, a raised
  number boxed as its own line is joined to its line, and a false image mark
  (a straight quote taken for a raised digit) no longer takes a note on a
  labelled page. On 23 development books with Gemini labels: 325 of 343
  footnotes linked after the right word, against 290 without these changes.
- **Note numbers re-read from the image:** in the default path, footnote
  numbers the line reader lost or cut ("10" for a raised "106") are re-read
  from the image with the same model, its decoding limited to digits; a page
  without numbered notes gets none. Cached with the OCR; `PARISAOCR_NOTENUM=0`
  turns it off; if it fails, the book is converted without it. Plain OCR output
  (`parisaocr ocr`) is unchanged from 0.4.0.
- **The page labeller's prompt** says more sharply what a footnote, an endnote
  and a reference are (models had called a page's own footnotes endnotes, and
  citation footnotes references); `--gemini` answers are checked more strictly.
- `parisaocr epub --gemini` prints what the book should cost before sending
  anything (calibrated on Gemini, within about 6% on the books measured; a
  rough guide for OpenRouter models), and `--gemini-estimate` prints only that.
- Fixes: the EPUB's navigation has no empty lists and lists a part's sections
  under the part; a part's page number is no longer negative.

## 0.4.0 (2026-10-03)

- `parisaocr epub --gemini`: Gemini decides the book's structure. Every page
  image goes to Gemini with its OCR lines numbered; it says what each line is
  (heading and level, footnote or endnote and its number, running header,
  page number, byline, quote, verse, …), the page's type and printed number,
  and the entries of a contents page. Two questions about the whole book
  follow: the outline (which headings open a part or chapter, which are
  sections, the titles as the reader should see them) and the bibliographic
  data from the cover, title and copyright pages (title, authors, translators,
  editors, publisher, year, ISBN). On 10 test books not used in development:
  chapters found 86% (precision 99.5%), footnotes found 89% (precision 99%),
  against 48% (86%) and 65% (70%) for the layout rules with the line-role
  models. Needs a Gemini API key (`GEMINI_API_KEY` or
  `~/.config/gemini/api_key`); about $0.004 a page with Gemini 3.8 Flash. The
  answers are kept in the work directory, so later runs ask nothing; pages
  Gemini blocks are read by the layout rules. `--gemini-model`,
  `--gemini-jobs`.
- `parisaocr epub --labels DIR`: the same structure from labels made
  elsewhere (the files `--gemini` writes).
- `parisaocr epub --review`: a local page to mark a book's parts, chapters,
  sections and figure pages by hand — thumbnails of every page in reading
  order with the converter's decisions on them, titles prefilled from the OCR,
  a live table of contents, Rebuild. The marks (`OUT/NAME.marks.json`, with
  the converter's own decisions beside them) are the truth about openings for
  every later run of the book. Where the rules and models fail on a book, three
  minutes of marking make its chapters right.
- Translators and editors are written to the EPUB as contributors (MARC roles
  `trl`, `edt`); a part with text of its own keeps its notes.

## 0.3.0 (2026-10-02)

- EPUB 3 from a scanned book, experimental (`parisaocr epub book.pdf --out
  DIR`): chapters from the printed contents and the page layout, footnotes as
  popup notes linked to their markers (numbered per page or through the book,
  or with asterisks), paragraphs joined across pages, block quotes, verse
  (two hemistichs, and poems set line by line), figures and tables as images,
  the printed page numbers as the book's page list, pages put in order by
  their printed numbers (reversed runs, duplicate scans, missing pages). A
  report lists what was decided and where to check. Embeds Vazirmatn.
- Chapter openings are decided for the whole book: the contents are aligned
  with the pages (by title, page number or both), their entries told apart as
  chapters or sections, and the book's own opening template learned from the
  confirmed ones. Footnote areas are split by the chain of note numbers
  (numbering per page, per chapter or through the book; numbers next to an
  English term or lost by the OCR). Measured on 15 modern books.
- `parisaocr ocr`: short lines that are only a number (a page number, "...۲"
  in a table of contents) are kept even when read with less confidence.
- Learned line roles for the EPUB structure, bundled (`models/roles`, 5 MB):
  gradient-boosted trees over 46 layout features of each OCR line, trained
  on 4,018 sampled pages of 85 scanned Persian books whose lines were labelled
  by Gemini 3.8 Flash (role, footnote, heading, note start, heading level; see
  MODEL_CARD.md). The layout rules consult them: a footnote area on pages
  without a separator rule, chapter openings and their title blocks, heading
  evidence. On eight held-out books, against rules alone: chapters recall
  57 → 64, footnotes found 44 → 54 (pooled), linked 62 → 76, section headings
  46 → 63. `--roles DIR` swaps the models, `--roles none` keeps to the rules.
- Watermarks. A scan placed inside a larger page, or with a site's name typed
  over it, used to be rendered with the stamp burned in; the page is now drawn
  from its embedded images where the page places them (lossless, without the
  stamp), and a stamp found as text repeated over the scans is stripped from
  any page that still has to be rendered, and from the searchable PDF. A text
  layer of glyph codes (a broken earlier OCR) is replaced by ours there;
  `--pdf-text replace` does the same for every scan page. In `parisaocr epub`,
  a site's name burned into the scans (the same line at the same place in a
  margin of two or more pages) is left out of the text and whited out in figure
  crops; the report says so.

## 0.2.0 (2026-10-01)

- Searchable PDF output (`--format pdf`): the input PDF with an invisible text
  layer over each read page (scans untouched, page rotation respected, pages
  that already have text left alone unless `--pdf-text add`), or PDFs made
  from input images (`--merge-pdf NAME` for one file). The layer is stored as
  word processors store Persian text, so viewers search and copy it in reading
  order. Bundles the Vazirmatn font (SIL OFL 1.1) for it.

## 0.1.0 (2026-10-01), preview

First public release.

- Page OCR for printed Persian: PP-OCRv6 small line detection (bundled, ONNX
  Runtime) and a Kraken recognizer trained on about 200 scanned Persian books
  plus synthetic Persian, English and special-character lines (bundled).
- Command line `parisaocr ocr` (images, directories, PDFs; text, hOCR, JSONL)
  and Python interface `parisaocr.OCR`.
- Own reading-order handling: half-spaces (ZWNJ) kept, English lines and
  footnotes in their own direction.
- Warning for pages whose text is too small to read reliably.
- Alternative engines for comparison: Tesseract models, Surya and Kraken
  segmenters, other PP-OCR detector sizes.
