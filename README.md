# ParisaOCR (پریسا اوسی‌آر)

Open-source OCR for printed Persian. It reads scanned book pages about as well
as Google's Gemini Flash models, runs on your own machine (on the CPU, no GPU
or internet needed), and costs a few cents per thousand pages to run.

**Status: preview.** It works well on printed Persian books and
documents; see [Known limitations](#known-limitations). Feedback with example
pages is very welcome.

**[Try it in your browser](https://givia.github.io/ParisaOCR/)**: nothing to install, and your files stay on your machine.

[فارسی](#فارسی) · [Web page](#on-the-web-nothing-to-install) · [Model on Hugging Face](https://huggingface.co/givia/ParisaOCR) · [PyPI](https://pypi.org/project/parisaocr/)

## On the web, nothing to install

**<https://givia.github.io/ParisaOCR/>** runs the same models inside the
browser. Drop a PDF or page images on it and get:

- **text or hOCR**, with each page's image beside its text;
- **a searchable PDF**: the original pages with an invisible text layer.
  Encrypted PDFs work if they open without a password; the PDF you get is not
  encrypted;
- **an e-book (EPUB, experimental)**: chapters, linked footnotes, quotations,
  verse and pictures. The page takes you through the places it is unsure of,
  and you can fix the rest on the page image: a line's role or text, footnotes
  and their markers, pictures and captions, the contents, lines the OCR
  missed, and the reading order of columns.

Your files are not uploaded: the page downloads the models (about 17 MB, or
31 MB to read on the graphics card) and does the work on your machine. It uses
the graphics card through WebGPU when the browser offers it, otherwise the CPU,
and takes about a second per page on a fast desktop computer. Your work is saved in the
browser, so you can close the page and go on later. The page is in Persian, and
has been tested in Chrome and Firefox; correcting an e-book needs a computer's
screen, not a phone's. It uses no language model; for `--llm`, and for
batches from the command line, install the package. To run the page yourself,
see [web/README.md](web/README.md).

## Install

```
pip install parisaocr
```

Python 3.10 to 3.13. The two models (text-line detector and recognizer, 16 MB)
are included and run on the CPU with ONNX Runtime; no GPU and no PyTorch are
needed (under a second per page on a recent desktop CPU).
For PDF input, Poppler's command-line tools must be installed
(`poppler-utils` on Debian and Ubuntu, `poppler` on Arch, Homebrew and conda-forge).

## Use

```
parisaocr ocr page.png                        # print the text
parisaocr ocr scans/ --out out                # out/txt/*.txt and out/hocr/*.hocr
parisaocr ocr book.pdf --out out --format txt,hocr,jsonl
parisaocr ocr book.pdf --out out --first 10 --last 20
parisaocr ocr scan.tif --out out               # every page of a multi-page TIFF: out/txt/scan-001.txt, ...
parisaocr ocr book.pdf --out out --format pdf     # out/pdf/book.pdf: searchable
parisaocr epub book.pdf --out out                 # out/book.epub (experimental)
parisaocr epub book.pdf --out out --llm           # the structure decided by Gemini (API key)
parisaocr epub book.pdf --out out --review        # then check and fix the book in the browser
parisaocr app                                     # all of the above on a local page in the browser
```

Inputs are images, directories of images, or a PDF (scanned pages are
extracted losslessly — a scan set inside a larger page, or under a site's name
typed over it, is drawn from the embedded image where the page places it,
without the stamp — and born-digital pages rendered). Outputs: plain text (one
line per printed line, columns right to left), hOCR with line and word boxes on
the original page, and JSONL with text, boxes and confidences.

### In the browser: `parisaocr app`

`parisaocr app` opens a local page that does all of this without the command
line. Drop a book or scans on it (or give their paths), set the options, follow
each step's progress, then preview the EPUB, read its report, fix it in the
review panel and download the results. For OCR jobs, each page's image is shown next to its
text. Every option of `ocr`, `epub` and `pages` is on the page, and the page
shows the equivalent command. When a language model decides a book's structure,
the app stops after the OCR, shows what that book will cost, and sends nothing
until you agree. The server listens on 127.0.0.1 only. Jobs and their files are
kept in `~/ParisaOCR` (`--home` changes it): a job can be run again with other
options, resumed after a cancel, or deleted. The page is in Persian and English.

### Searchable PDFs

`--format pdf` writes PDFs you can search, select and copy text in, with the
page images exactly as they were:

- **PDF input:** `out/pdf/NAME.pdf` is the original file with an invisible text
  layer over each page that was read. The scans are not re-encoded; page
  rotation is respected. Pages that already have a text layer (born-digital
  pages, or scans someone OCRed before) are left as they are; `--pdf-text add`
  adds ours to them too, e.g. over a poor earlier OCR layer, and `--pdf-text
  replace` puts ours in place of the text of every scan page. A text layer of
  glyph codes in another script than the book's (a broken OCR, found in many
  shared scans) is replaced in any case. A site's name stamped as text over
  every page is removed, from the page images as well as from this PDF.
- **Image input:** one PDF per image in `out/pdf/`, or all of them in one file
  with `--merge-pdf NAME`. The page size follows the image's dpi.

The text layer is stored the way word processors store Persian text (one run
per line in visual order), so PDF viewers find and copy it in reading order.
Tested with Poppler (`pdftotext`, used by Okular and Evince) and pdf.js
(Firefox): words and their order come out right; pdftotext sometimes moves
punctuation at the edge of a word, and pdf.js drops half-spaces when copying.
Tools that do not reorder right-to-left text (such as pdfminer) return each
line reversed, as they do for any Persian PDF.

### E-books (EPUB), experimental

```
parisaocr epub book.pdf --out out --title "…" --author "…"
```

turns a scanned Persian book into an EPUB 3 e-book, `out/book.epub`, that
reflows on phones and e-readers. Besides reading the pages, it works out the
book from the page layout and the printed table of contents, helped by small
line-role models (gradient-boosted trees over layout features, bundled; see
[MODEL_CARD.md](MODEL_CARD.md)). By default no language model is used and
nothing leaves your machine; with a Gemini API key, `--llm` (below) does
much better. What it builds:

- chapters, with their titles and the book's table of contents; section
  headings, paragraphs joined across pages, block quotes;
- footnotes as popup notes linked to their markers (numbered per page or
  through the book, or with asterisks);
- verse: two-hemistich lines, and poems set line by line with their stanzas;
- figures and tables as images cut from the page (`--tables html` for HTML
  tables, but OCR of table numbers is not reliable enough to trust);
- the printed page numbers as the e-book's page list; pages put in book order
  by their printed numbers (reversed runs, duplicate scans and missing pages
  are found and reported);
- the book's title, author, publisher and ISBN from `--title`, `--author` etc.
  or a `--meta` JSON file; with `--llm` they, and the translators and
  editors, are read from the cover, title and copyright pages.

Footnote numbers the OCR lost or cut are re-read from the page image
(`PARISAOCR_NOTENUM=0` turns this off). `out/book.report.md` lists what was
decided and where to look first: pages
read with low confidence, notes whose marker was not found, contents entries
not found as chapters. The OCR is kept in `out/book.work`, so a second run
takes seconds. Set `EPUBCHECK_JAR` to an epubcheck jar to have the result
validated; `--roles none` uses the layout rules without the line-role models.

**With a Gemini API key, `--llm` gives the best structure.** Every page
image goes to Google's Gemini with its OCR lines numbered, and Gemini says
what each line is: a chapter or section heading, a footnote or endnote, a
running header, a byline, and so on. It then decides the book's outline from
all the headings found and reads the title, authors, translators and publisher
from the cover, title and copyright pages. On 10 test books that played no
part in the development (measured with 0.4.0):

|                              | chapters found | of those right | footnotes found | of those right |
|------------------------------|---------------:|---------------:|----------------:|---------------:|
| layout rules + line roles    | 48%            | 86%            | 65%             | 70%            |
| `--llm`                      | 86%            | 99.5%          | 89%             | 99%            |

Most chapters it misses are found as section headings instead: books where
the line between a chapter and a section is a judgement call. Put the key in
`GEMINI_API_KEY` or `~/.config/gemini/api_key`. Gemini 3.8 Flash costs about
$0.004 to $0.005 a page (more for dense pages), $1.20 to $1.50 for a 300-page
book; blank pages are not sent. Before sending anything, `--llm` prints
what this book should cost (within about 6% on the books we measured), and
`--llm-estimate` prints only that, after reading the pages locally. The
answers are kept in `out/book.work/gemini-…`, so later runs and `--review`
rebuilds cost nothing.
The page images and their OCR text are sent to Google; without `--llm`
nothing leaves your machine.

**Cheaper models through OpenRouter.** `--llm openrouter:VENDOR/MODEL`
asks the same questions to an open model served by
[OpenRouter](https://openrouter.ai) (key in `OPENROUTER_API_KEY` or
`~/.config/openrouter/api_key`). Only providers that keep no data, take none
for training and enforce the answer's format are used. On two of our
development books with many footnotes (326 pages, 64 footnotes checked):

| `--llm MODEL`                          | chapters found | extra chapters | footnotes right¹ | 300-page book |
|----------------------------------------|---------------:|---------------:|-----------------:|--------------:|
| `gemini-3.8-flash` (default)           | 17 of 17       | 0              | 92%              | about $1.25   |
| `openrouter:qwen/qwen3.8-27b`          | 17 of 17       | 0              | 79% (85%²)       | about $0.50   |
| `openrouter:google/gemma-4-31b-it`     | 17 of 17       | 2              | 88%              | about $0.15   |

¹ found with the right number and linked after the right word. ² with one
provider for every page, `PARISAOCR_OPENROUTER_PROVIDER='{"order":
["deepinfra/bf16"]}'`; by default OpenRouter spreads pages over several
providers, and their answers differ. Two books are too few to rank models
closely; the Gemini figures above for 10 test books are the measured ones.
`PARISAOCR_OPENROUTER_PROVIDER` is OpenRouter's `provider` object as JSON: it
can name providers or exclude some, and add to the privacy settings, not
weaken them. The cost estimate is calibrated on Gemini and only a rough guide
for these models. Gemma 4 31B is also free from Google with a Gemini key
(`--llm gemma-4-31b-it --llm-jobs 2`), but limited to
16,000 input tokens a minute: about 6 pages a minute, 50 minutes for a
300-page book; with more jobs Google refuses requests and the run stops after
a few dozen pages (running it again continues).

**Anything the converter got wrong can be fixed by hand,** with or without a
language model. `--review` opens a review panel (127.0.0.1, nothing leaves
your machine) that shows every page with each OCR line's role as the converter
decided it (body, heading, footnote, running head, quote, verse, caption …)
and how sure it is. You can change:

- a line's role, with one key, for one line or a dragged group, and a heading's level;
- where paragraphs start;
- the footnotes: one click sets where a page's footnotes start, notes are split
  or merged by their numbers, and a marker is placed by clicking the word it
  follows (the note then links exactly there, whatever digits the OCR read);
- a misread line's text; a line the OCR missed, of any role; a line the OCR
  read as one with another (split it at the cursor);
- a contents page's entries, the page's type and printed number, figure pages
  (crop, rotation), the pictures on a page (select, draw or remove), tables as images
  or HTML;
- the parts and chapters, the book's details and its cover.

The open issues come first, least sure first: notes without a marker,
contents entries no heading matches, chapters the contents do not list, gaps
in note numbers, lines the models doubt, lines the OCR read uncertainly. The
confidence shown is measured: the footnote and heading models' probabilities
find their own mistakes well (on books they never trained on, 0.995 and 0.98
on a scale where 0.5 is chance), the OCR's weakest word on a line only
roughly (0.74). Changes are saved as you make them in `out/book.review.json`
(chapters in `out/book.marks.json`). They can be undone, are found again if
the book is OCR'd anew, and are used by every later conversion. *Rebuild*
takes seconds. Under the page image, the page as it reads in the EPUB is
shown with its own text and footnotes marked; while it is open, a change
shows there by itself after a moment. The panel is in Persian and English, and the app shows it in
its "Review and fix" tab.

This is experimental: it was developed on 23 books (novels, a poetry
anthology, histories with many footnotes, collections, a play, a book exported
from Word) and measured on 10 others, and will meet layouts it gets wrong.
Typical errors: a chapter title with an OCR error or cut short, a footnote
linked at the end of its page instead of at its marker, an unusual heading
taken for a paragraph. Multi-column pages
(magazines) and dictionaries are not supported. Example pages of books it gets
wrong are very welcome in the issues.

From Python:

```python
from parisaocr import OCR

ocr = OCR()                         # loads the models once
print(ocr.text("page.png"))
for line in ocr.lines("page.png"):  # reading order
    print(line.bbox, line.conf, line.text)
```

## Accuracy

Measured on material the model never saw in training.

| Test set | ParisaOCR 0.2 model | ParisaOCR 0.1 model | Gemini 3.8 Flash | Tesseract fas_print¹ |
|---|---|---|---|---|
| 32 book pages from 11 books, verified text: words found | **97.0%** | 96.7% | 94.7% | 94.7% |
| 750 lines from the same books: character error, ignoring spaces | **0.27%** | 0.39% | 0.36% | 1.19% |
| same lines: word error | **5.1%** | 6.1% | 7.9% | 7.3% |
| 5,528 footnote markers in 20 books (Gemini labels): read right and attached to their word | **81.8%** | 43.9% | | |
| 74 printed pages of [PersianML/persian-ocr-benchmark](https://huggingface.co/datasets/PersianML/persian-ocr-benchmark): words found | 78.7% | 77.9% | **81.7%** | 71.1% |
| reading a line on a CPU (4 threads) | **8 ms** | 270 ms | | |

¹ Our earlier Persian Tesseract model ([tessdata_contrib](https://github.com/tesseract-ocr/tessdata_contrib/pull/19)),
reading the lines found by the Surya detector.

On the benchmark the gap to Gemini comes mostly from very small,
low-resolution scans (lines under about 16 pixels high), where Gemini reads
about 78% of the words and ParisaOCR (0.1 model) 74%. Many benchmark pages are hard even
for a human reader, and its page-level character error (about 40% for every
reader) mostly measures reading order on multi-column pages.

The verified test set is small (750 lines from 11 books), so treat the numbers
as a guide rather than a precise ranking. Details in [MODEL_CARD.md](MODEL_CARD.md).

## Known limitations

- **Printed Persian only.** Handwriting, Nastaliq calligraphy, manuscripts and
  Urdu are not supported.
- **Very small text** (lines under about 14 pixels high, i.e. low-resolution
  scans) loses accuracy; ParisaOCR prints a warning for such pages. Scan at
  300 dpi when you can.
- **Layout is simple.** Columns are read right to left and top to bottom;
  tables, captions and complex magazine layouts may come out in the wrong
  order. Text rotated sideways is not read.
- **Small ornaments** (a box, a dingbat) are sometimes read as a letter.
- **Spacing conventions.** The model follows standard Persian spelling for
  half-spaces (ZWNJ) and sometimes differs from the printed spacing.
- **Diacritics** (vowel marks) are read less reliably than letters.

## How it works

1. **Lines.** The PP-OCRv6 text detector (PaddleOCR, Apache-2.0) finds the
   text lines, run with ONNX Runtime.
2. **Crops.** Each line is cut out with a margin that keeps the dots above and
   below the letters; neighbouring lines inside the margin are painted over.
3. **Reading.** A recognition model trained for Persian print (a CNN with a
   transformer encoder and a CTC head, run with ONNX Runtime) reads each line
   whole, without cutting it into letters. ParisaOCR turns the model's
   visual-order output into reading order itself, keeping the half-space
   (ZWNJ), and with each line's own direction, so English lines and footnotes
   come out right.
4. **Order.** Lines are grouped into columns, read right to left.

The model was trained on about 83,000 lines from about 200 scanned Persian
books, labelled automatically with Gemini, plus about 90,000 synthetic lines
(Persian and English text, special characters, low-resolution copies), then
fine-tuned on about 85,000 lines with footnote markers. See
[MODEL_CARD.md](MODEL_CARD.md), and the modules in [docs/architecture.md](docs/architecture.md).

## Other models and detectors

`--model` accepts the earlier recognizer (`kraken`) or another Kraken model
(`kraken:model.safetensors`), both after `pip install parisaocr[kraken]`,
another ONNX model of ours (`onnx:model.onnx`) or a Tesseract model
(`TESSDATA_DIR:LANG`); `--detector` accepts other PP-OCR sizes
(`ppocr:v6-medium`), Kraken's segmenter (`kraken`), or Surya (`surya`, after
`pip install parisaocr[surya]`; note that Surya's weights are free only for
research, personal use and small companies). `parisaocr cut` cuts the lines of
scanned books for building training data.

## Feedback

Please [open an issue](https://github.com/givia/ParisaOCR/issues/new/choose)
with the page (only if you are allowed to share it), the command you ran, and
what came out wrong.

## License

Apache License 2.0, for the code and the models. The bundled PP-OCRv6 detector
is PaddleOCR's (Apache-2.0); see [NOTICE](NOTICE).

---

## فارسی

پریسا اوسی‌آر یک اوسی‌آر متن‌باز برای متن چاپی فارسی است. صفحه‌های اسکن‌شدهٔ کتاب را
تقریباً هم‌اندازهٔ مدل‌های Gemini Flash گوگل می‌خواند، روی رایانهٔ خودتان اجرا می‌شود
(بدون نیاز به اینترنت و GPU، با CPU) و هزینهٔ اجرایش برای هر هزار صفحه چند سنت است.

**وضعیت: پیش‌نمایش.** روی کتاب‌ها و اسناد چاپی فارسی خوب کار می‌کند. محدودیت‌ها
را پایین‌تر ببینید. بازخورد همراه با صفحهٔ نمونه بسیار ارزشمند است.

### در مرورگر، بدون نصب

**<https://givia.github.io/ParisaOCR/>** همین مدل‌ها را داخل مرورگر اجرا می‌کند. PDF یا
تصویر صفحه‌ها را روی آن رها کنید و یکی از این‌ها را بگیرید:

- **متن یا hOCR**، با تصویر هر صفحه کنار متنش؛
- **PDF جست‌وجوپذیر**: همان صفحه‌ها با یک لایهٔ متن نامرئی. PDF رمزداری که بدون رمز عبور
  باز می‌شود هم پذیرفته است و خروجی آن رمز ندارد؛
- **کتاب الکترونیکی (EPUB، آزمایشی)**: با فصل‌ها، پانویس‌های پیونددار، نقل‌قول‌ها، شعر و
  تصویرها. صفحه جاهای مشکوک را یکی‌یکی نشان می‌دهد و بقیه را هم می‌توانید روی تصویر صفحه
  درست کنید: نقش یا متن هر سطر، پانویس‌ها و نشانه‌هایشان، تصویرها و زیرنویسشان، فهرست،
  سطرهایی که خوانده نشده‌اند و ترتیب خواندن ستون‌ها.

فایل‌هایتان جایی فرستاده نمی‌شوند: صفحه مدل‌ها را دریافت می‌کند (حدود ۱۷ مگابایت، یا ۳۱
مگابایت برای خواندن با کارت گرافیک) و کار روی رایانهٔ خودتان انجام می‌شود. اگر مرورگر
WebGPU داشته باشد با کارت گرافیک می‌خواند، وگرنه با CPU؛ روی یک رایانهٔ رومیزی سریع هر
صفحه حدود یک ثانیه طول می‌کشد. کارتان در مرورگر ذخیره می‌شود و می‌توانید بعداً ادامه دهید.
این صفحه در Chrome و Firefox آزمایش شده است؛ برای اصلاح EPUB به صفحهٔ کامپیوتر نیاز
دارید، نه گوشی. صفحه از مدل زبانی استفاده نمی‌کند؛ برای `--llm` و کار با
خط فرمان، بسته را نصب کنید.

### روی رایانه

نصب:

```
pip install parisaocr
```

استفاده:

```
parisaocr ocr page.png                      # چاپ متن
parisaocr ocr book.pdf --out out            # out/txt و out/hocr
parisaocr ocr book.pdf --out out --format pdf   # out/pdf/book.pdf: پی‌دی‌اف جست‌وجوپذیر
parisaocr app                               # همهٔ کارها در مرورگر
```

با `parisaocr app` صفحه‌ای در مرورگر باز می‌شود که همهٔ این کارها را بدون خط فرمان انجام
می‌دهد: کتاب یا صفحه‌های اسکن‌شده را روی آن رها کنید (یا مسیرشان را بدهید)، گزینه‌ها را
انتخاب کنید و پیشرفت هر مرحله را ببینید؛ سپس کتاب را پیش‌نمایش کنید، گزارش را بخوانید، فصل‌ها
را علامت بزنید و نتیجه را دریافت کنید. برای اوسی‌آر، تصویر هر صفحه کنار متنش نشان داده
می‌شود. همهٔ گزینه‌های خط فرمان در صفحه هست و فرمان معادل هم نشان داده می‌شود. اگر ساختار
کتاب را مدل زبانی تعیین کند، پس از اوسی‌آر هزینهٔ همان کتاب نشان داده می‌شود و تا تأیید
نکنید چیزی فرستاده نمی‌شود. برنامه فقط روی رایانهٔ خودتان (127.0.0.1) در دسترس است و کارها
و فایل‌هایشان در پوشهٔ `~/ParisaOCR` می‌مانند. صفحه فارسی و انگلیسی است.

با `--format pdf` خروجی یک پی‌دی‌اف جست‌وجوپذیر است: تصویر صفحه‌ها همان است که بود و
یک لایهٔ متن نامرئی روی آن قرار می‌گیرد، تا بتوانید در آن جست‌وجو کنید و متن را انتخاب
و کپی کنید.

کتاب الکترونیکی (EPUB، آزمایشی):

```
parisaocr epub book.pdf --out out --title "…" --author "…"
parisaocr epub book.pdf --out out --llm         # ساختار کتاب با Gemini
parisaocr epub book.pdf --out out --review      # سپس بازبینی و اصلاح کتاب در مرورگر
```

از کتاب اسکن‌شده یک کتاب EPUB می‌سازد که روی گوشی و کتاب‌خوان خوانده می‌شود: فصل‌ها
و فهرست، پاراگراف‌ها، پانویس‌ها (با پیوند به شمارهٔ پانویس در متن)، شعر، تصویرها و
جدول‌ها، و شمارهٔ صفحه‌های چاپی. گزارشی هم (`out/book.report.md`) می‌نویسد که نشان
می‌دهد کجا را باید بررسی کرد. این قابلیت آزمایشی است؛ اگر کتابی درست تبدیل نشد، لطفاً
در بخش Issues خبر بدهید.

اگر کلید API برای Gemini دارید، با `--llm` ساختار کتاب بسیار بهتر درمی‌آید: تصویر هر
صفحه همراه با سطرهای شماره‌خوردهٔ اوسی‌آر به Gemini گوگل فرستاده می‌شود تا بگوید هر سطر
چیست (عنوان فصل یا زیربخش، پانویس، سرصفحه و …)؛ سپس ساختار کل کتاب و مشخصات آن
(عنوان، نویسنده، مترجم، ناشر) را از روی همهٔ عنوان‌ها و صفحه‌های جلد و شناسنامه تعیین
می‌کند. روی ۱۰ کتاب آزمون که در ساختن ابزار به کار نرفته بودند، ۸۶٪ فصل‌ها و ۸۹٪
پانویس‌ها را پیدا کرد، در برابر ۴۸٪ و ۶۵٪ بدون آن. کلید را در `GEMINI_API_KEY` یا در
فایل `~/.config/gemini/api_key` بگذارید. هزینه با Gemini 3.8 Flash برای هر صفحه حدود ۰٫۰۰۴
تا ۰٫۰۰۵ دلار است (۱٫۲ تا ۱٫۵ دلار برای کتابی ۳۰۰ صفحه‌ای). پیش از ارسال، هزینهٔ تقریبی همان
کتاب چاپ می‌شود، و با `--llm-estimate` فقط همین برآورد را می‌بینید و چیزی فرستاده نمی‌شود.
پاسخ‌ها نگه داشته می‌شوند، پس اجرای دوباره هزینه‌ای ندارد. با این گزینه تصویر صفحه‌ها و متن اوسی‌آر به گوگل فرستاده می‌شود؛
بدون آن هیچ چیز از رایانهٔ شما بیرون نمی‌رود.

مدل‌های ارزان‌تر از راه OpenRouter: با `--llm openrouter:qwen/qwen3.8-27b` (حدود
۰٫۵ دلار برای کتابی ۳۰۰ صفحه‌ای) یا `--llm openrouter:google/gemma-4-31b-it` (حدود ۰٫۱۵
دلار) همین پرسش‌ها از یک مدل باز پرسیده می‌شود. کلید را در `OPENROUTER_API_KEY` یا فایل
`~/.config/openrouter/api_key` بگذارید. فقط ارائه‌دهنده‌هایی به کار می‌روند که داده‌ای نگه
نمی‌دارند و برای آموزش استفاده نمی‌کنند. روی دو کتاب پرپانویس، هر دو مدل همهٔ فصل‌ها را پیدا
کردند و ۷۹ تا ۸۸ درصد پانویس‌ها را درست پیوند دادند (Gemini: ۹۲ درصد).

با `--review` صفحهٔ بازبینی در مرورگر خودتان باز می‌شود (هیچ چیز از رایانه بیرون نمی‌رود).
هر صفحه با سطرهایش نشان داده می‌شود: مبدل هر سطر را چه دانسته (متن، عنوان، پانویس،
سرصفحه، نقل‌قول، شعر و …) و چقدر به آن مطمئن است. هر چیزی را می‌توانید درست کنید:
نقش هر سطر (با یک کلید)، سطح عنوان، آغاز بند، پانویس‌ها (با یک کلیک جای شروع پانویس‌ها،
شمارهٔ هر پانویس، و جای نشانهٔ پانویس با زدن روی واژه‌ای که بعد از آن می‌آید)، متنی که
اوسی‌آر بد خوانده، سطری که نخوانده، سطری که با سطر دیگری یکی خوانده (شکستن سطر در جای
مکان‌نما)، مدخل‌های فهرست، نوع و شمارهٔ چاپی صفحه، صفحه‌های
تصویر (برش و چرخش)، تصویرهای یک صفحه، جدول‌ها، فصل‌ها و بخش‌ها، مشخصات کتاب و جلد.
موردهای مشکوک اول می‌آیند و نامطمئن‌ترین‌ها جلوتر: پانویس‌هایی که نشانه‌شان پیدا نشده،
مدخل‌های فهرستی که عنوانی برایشان نیست، سطرهایی که مدل‌ها یا اوسی‌آر به آن‌ها مطمئن نیستند.
اصلاح‌ها همان لحظه در `out/book.review.json` ذخیره می‌شوند، واگردپذیرند و در همهٔ تبدیل‌های
بعدی به کار می‌روند؛ بازسازی کتاب چند ثانیه طول می‌کشد. در برنامهٔ مرورگری (`parisaocr app`)
همین صفحه در زبانهٔ «بازبینی و اصلاح» است.

محدودیت‌ها:

- فقط متن چاپی فارسی. دست‌نوشته، خط نستعلیق، نسخهٔ خطی و اردو پشتیبانی نمی‌شوند.
- متن خیلی ریز (اسکن با وضوح پایین) دقت کمتری دارد. در صورت امکان با ۳۰۰ dpi اسکن کنید.
- چیدمان صفحه ساده خوانده می‌شود. جدول‌ها و صفحه‌های مجله‌ای پیچیده ممکن است ترتیب
  درستی نداشته باشند.
- نیم‌فاصله‌ها طبق املای استاندارد نوشته می‌شوند و گاهی با چاپ کتاب فرق دارند.
- اِعراب‌ها کمتر از حروف دقیق خوانده می‌شوند.

بازخورد: لطفاً در [بخش Issues](https://github.com/givia/ParisaOCR/issues/new/choose) صفحه
(فقط اگر اجازهٔ انتشارش را دارید)، فرمانی که اجرا کردید و خطای خروجی را بفرستید.

مجوز: Apache 2.0، برای کد و مدل‌ها.
