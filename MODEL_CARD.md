---
license: apache-2.0
language:
- fa
- en
library_name: onnx
pipeline_tag: image-to-text
tags:
- ocr
- persian
- farsi
- text-recognition
- onnx
- ctc
- transformer
---

# ParisaOCR recognition model 0.2

A text-line recognizer for printed Persian, the reading model of
[ParisaOCR](https://github.com/givia/ParisaOCR). It reads one cropped line
image at a time; ParisaOCR adds line detection (PP-OCRv6), cropping and reading
order, and is the intended way to use it:

```
pip install parisaocr
parisaocr ocr page.png
```

## Model

- Architecture: a convolutional network (four stages of residual blocks, 48 to
  192 channels) that turns every 4-pixel-wide column of the line into one
  frame, a transformer encoder (4 layers, width 256, 4 heads; a depthwise
  convolution gives the positions) that lets every frame see the whole line,
  and a CTC head. 5.8 million parameters; input lines are scaled to 64 pixels
  high. Written and trained from scratch in PyTorch.
- Output: Persian and Latin letters, Persian and Latin digits, punctuation,
  common symbols (٪ % ٫ ٬ × ÷ ° ± $ € £ and more), diacritics and the
  zero-width non-joiner (ZWNJ, half-space); 182 classes.
- File: `parisaocr-fa-0.2.onnx`, 6.1 MB: ONNX, BatchNorm folded into the
  convolutions, weights and activations quantized to 8 bits (static, calibrated
  on 300 training lines). The 8-bit model reads the same as the float one
  within noise (character error 0.93% against 0.93% on 3,088 validation lines;
  81.9% against 82.1% of 5,652 footnote markers). The alphabet and configuration are
  in the file's metadata.
- Speed: about 8 ms per line on a CPU with 4 threads (Ryzen 9 7950X), with
  ONNX Runtime; more threads are slower, the work of one batch being too small
  to share.

The model was trained on labels in visual (left-to-right) order, made by
ParisaOCR's own reordering (`parisaocr/bidi.py`, with each line's own base
direction and the ZWNJ kept), which ParisaOCR also applies to its output.

## Training data

| Part | Lines per epoch |
|---|---|
| Real lines from 195 scanned Persian books, each seen twice | 83,016 × 2 |
| Low-resolution copies of a third of those lines (as on 60-100 dpi scans) | 27,395 |
| Synthetic lines rendered from Persian Wikipedia text in about 45 fonts | 39,859 |
| Synthetic English, mixed Persian-English, special-character and diacritic lines (Persian and English Wikipedia text) | 51,070 |

- **Books.** About 200 scanned Persian books, mostly 20th-century and modern
  print, from 60 to over 600 dpi, from a public online collection whose
  copyright status varies and is unknown to us. Twelve pages per book were
  used. The scans, line images and labels are not redistributed; only the
  trained model is.
- **Labels.** Each real line was transcribed once, automatically, by Google
  Gemini (3.8 Flash for most books, 3.7 Flash for 40), reading line images in
  sheets of eight, in standard Persian spelling. Labels were not checked by
  people. On a human-verified test set the teacher's character error, ignoring
  spaces, is 0.25-0.36%, a rough measure of the label noise.
- **Synthetic lines** were rendered with Tesseract's text2image and degraded to
  look like scans (blur, noise, resolution loss, JPEG, binarization). Wikipedia
  text is licensed CC BY-SA 4.0.
- **Augmentation.** Besides scan damage (blur, resolution loss, horizontal
  stretch), the letter shapes themselves were varied: strokes made bolder or
  thinner, slant, a smooth random elastic warp of 1 to 2.5 pixels, and very
  small print (lines shrunk to 16-28 pixels and enlarged again). This was the
  largest single gain: the character error on lines in unseen fonts went from
  2.95% to 1.84%, and in one decorative font from 13% to 6.6%.
- **Training.** From scratch for 6 epochs on the set above (AdamW, learning rate
  1e-3 with warmup and cosine decay, bf16), then fine-tuned for 3 epochs
  (learning rate 3e-4) on 85,289 lines with footnote markers from other books
  of the same collection. One RTX 4070 Ti, about 1.2 GPU hours in all.
  Validation used 6 whole books held out of training.
- **The 0.1 model** (`parisaocr-fa-0.1.safetensors`, `--model kraken`) is
  Kraken 7.1's `ppocrv6` recognizer (PP-OCR-style, SVTR neck, CTC, about 3
  million parameters, 96 pixels high), trained on the same lines for 12 + 4 + 4
  epochs with Kraken, about 15 GPU hours.

## Evaluation

All test material is from books and fonts that were not used for training.

| Test set | This model (0.2) | 0.1 model | Gemini 3.8 Flash | Gemini 3.7 Flash | Tesseract fas_print |
|---|---|---|---|---|---|
| 750 human-verified lines, 11 books: character error, ignoring spaces | 0.27% | 0.39% | 0.36% | 0.25% | 1.19% |
| same: character error | 1.04% | 1.28% | 1.62% | 1.34% | 1.67% |
| same: word error | 5.1% | 6.1% | 7.9% | 6.8% | 7.3% |
| 32 pages of those books (ParisaOCR pipeline): words found | 97.0% | 96.7% | 94.7% (whole page) | | 94.7% |
| 3,088 lines of 6 held-out books (Gemini labels): character error, ignoring spaces | 0.93% | 0.84% | | | |
| 5,528 footnote markers on 20 books (Gemini labels): read right and attached to their word | 81.8% | 43.9% | | | |
| same, two- and three-digit markers | 74.0% | 39.4% | | | |
| 1,999 Persian lines in 5 unseen fonts: character error, ignoring spaces | 2.0%¹ | 2.3% | | | |
| 946 English lines, unseen fonts: character error | 0.18%¹ | 0.24% | | | |
| 1,000 mixed Persian-English lines, unseen fonts: character error | 4.8%¹ | 4.8% | | | |
| 992 lines dense in special characters, unseen fonts: character error | 6.0%¹ | 6.0% | | | |
| 74 printed pages, PersianML/persian-ocr-benchmark: words found | 78.7% | 77.9% | 81.7% | | 71.1% |

¹ Measured with the model before 8-bit quantization, which reads the same
within noise on the sets measured both ways.

The verified lines keep the spacing of the print; the model and Gemini write
standard spelling, so measures that count spaces penalize both slightly. The
verified set is small, so differences of a few tenths of a percent are within
noise. The three synthetic line sets are rendered, not scanned.

## Limitations

- Printed Persian only: not handwriting, Nastaliq, manuscripts or Urdu.
- Accuracy drops on very small text (lines under about 14 pixels high).
- Diacritics and rare symbols are less reliable than letters.
- Half-spaces follow standard spelling, which can differ from the print.
- A label noise floor from the automatic teacher.

## Line-role models (EPUB structure)

`parisaocr epub` also bundles five small models (`parisaocr/models/roles/`,
3.7 MB) that give each OCR line a role, which the converter's layout rules
consult when they work out a book's chapters and footnotes.

- **Model.** Gradient-boosted decision trees (scikit-learn
  HistGradientBoostingClassifier, 300 iterations, 31 leaves; exported as plain
  node arrays and evaluated with numpy) over 46 features of a line: its box and
  size relative to the page and the book, position among the page's lines,
  gaps to its neighbours, text shape (length, digits, Latin letters, a leading
  number, a label word such as فصل), OCR confidence, how often its text repeats
  at the top of pages, ink density, printed rules above it, and the small type
  below it. Tasks: the line role (13 classes: running header, page number,
  heading, body, quote, verse, footnote, endnote, caption, table, figure,
  contents, other), footnote or not, heading or not, whether a footnote line
  starts a note, and the heading level (1-3).
- **Training data.** 121,222 lines on 4,018 sampled pages of 85 scanned
  Persian books (the books of the recognizer's collection, OCRed by ParisaOCR;
  the pages were chosen to include footnotes and chapter openings). The roles
  were labelled automatically by Google Gemini 3.8 Flash from the page image
  and the OCR lines; on 518 pages with a human-made structure truth the labels
  found 97% of chapter openings and footnote lines with precision 92% / recall
  95%. The pages, lines and labels are not redistributed.
- **Evaluation.** Through the whole converter on 8 held-out books with a
  human-made truth (chapters, footnotes, section headings), against the layout
  rules alone: chapter recall 57% → 64% (precision 60% → 67%), footnotes found
  44% → 54% (pooled), footnotes linked at their marker 62% → 76%, section
  headings 46% → 63%. Leave-one-book-out on the 15 development books:
  footnote-line F1 85%, chapter-opening F1 86%.
- **Limitations.** Trained on books of the same collection as the recognizer
  (20th-century and modern print, Persian); titles set in display type that
  the OCR does not read, and footnotes without a separator rule, remain the
  main losses.

## License

Apache License 2.0.
