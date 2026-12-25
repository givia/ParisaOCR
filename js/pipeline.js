// One page, from image to recognized lines: a port of parisaocr/detect.py (prepare), pipeline.py
// (crops, assemble, the short-line filter), order.py (reading order) and output.py (text, hOCR),
// with the settings `parisaocr ocr` uses for the bundled model.

import { canonical } from './fa-text.js';
import { crop, fillRect, grayFromRGBA, isGrayRGBA, pyRound, resize, rgbFromRGBA } from './imaging.js';
import { BLOCK, RAW_LINE } from './reader.js';

/** @typedef {import('./imaging.js').Img} Img */
/** @typedef {import('./reader.js').Word} Word */
/** @typedef {{ bbox: number[], text: string, words: Word[], conf: number, detConf: number, box: number }} Line */

export const OPTIONS = {
  minWidth: 1600, // narrower pages are enlarged before detection
  maxWidth: 2000, // wider pages are reduced for detection only
  pad: 6, padFrac: 0.4, // crop margin: the larger of pad and padFrac x median line height (vertical: half)
  minHeight: 40, // crops shorter than this are enlarged
  blockTall: true, // boxes > 1.8 x the median line height are read as several lines
  shortConf: 80, // lines of at most 4 characters read with less confidence are dropped (numbers kept)
};

const SMALL_TEXT_PX = 14;

/**
 * Read one page.
 * @param {{ width: number, height: number, data: Uint8ClampedArray }} rgba the page as the browser decodes it
 * @param {import('./detector.js').Detector} detector @param {import('./reader.js').Reader} reader
 * @param {(stage: string) => void} [progress]
 */
export async function readPage(rgba, detector, reader, progress = () => {}) {
  const t0 = performance.now();
  const gray = grayFromRGBA(rgba.data, rgba.width, rgba.height);
  // A grey page (R = G = B everywhere, as most scans and rendered PDFs are) is resized once, on one
  // channel: Pillow resizes channels independently and L of a grey pixel is its value, so the
  // detector sees the same numbers, and the enlarged page is the one the crops are cut from.
  const grey = isGrayRGBA(rgba.data);
  const [work, scale] = prepare(grey ? gray : rgbFromRGBA(rgba.data, rgba.width, rgba.height));
  progress('detect');
  const det = await detector.detect(work);
  const record = { width: work.width, height: work.height, scale, lines: det };
  const t1 = performance.now();
  progress('read');
  const lines = await recognize(gray, record, reader, grey && scale > 1 ? work : undefined);
  const t2 = performance.now();
  const heights = det.map((l) => (l.bbox[3] - l.bbox[1]) / scale).sort((a, b) => a - b);
  const smallText = heights.length > 0 && heights[Math.floor(heights.length / 2)] < SMALL_TEXT_PX;
  return { width: rgba.width, height: rgba.height, gray, columns: order(lines), smallText, seconds: { detect: (t1 - t0) / 1000, read: (t2 - t1) / 1000 } };
}

/** The image the detector sees and the factor it was scaled by (LineDetector.prepare). @param {Img} rgb RGB, or L for a grey page @returns {[Img, number]} */
export function prepare(rgb) {
  let f = 1;
  if (rgb.width > 0 && rgb.width < OPTIONS.minWidth) f = OPTIONS.minWidth / rgb.width;
  else if (OPTIONS.maxWidth && rgb.width > OPTIONS.maxWidth) f = OPTIONS.maxWidth / rgb.width;
  if (f === 1) return [rgb, 1];
  return [resize(rgb, pyRound(rgb.width * f), pyRound(rgb.height * f), 'lanczos'), f];
}

/** @param {number[]} values */
function median(values) {
  const s = [...values].sort((a, b) => a - b), n = s.length;
  if (!n) return 0;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

/** (horizontal, vertical) crop margin. @param {number} lineHeight */
function margins(lineHeight) {
  const px = Math.max(OPTIONS.pad, pyRound(OPTIONS.padFrac * lineHeight));
  return [px, Math.max(2, Math.floor(px / 2))];
}

/**
 * Crop RECT from the grey page with every other line box painted over in the background colour
 * (pipeline.line_crop): our dots in the margin stay, the neighbours' letter bodies go.
 * @param {Img} im @param {number[]} rect @param {number[]} own @param {number[][]} boxes
 */
function lineCrop(im, rect, own, boxes) {
  const c = crop(im, rect);
  const [cx, cy] = rect;
  const fills = [];
  for (const other of boxes) {
    if (other === own) continue;
    let u0 = Math.max(other[0], rect[0]), v0 = Math.max(other[1], rect[1]), u1 = Math.min(other[2], rect[2]), v1 = Math.min(other[3], rect[3]);
    if (u1 <= u0 || v1 <= v0) continue;
    const oy = (other[1] + other[3]) / 2, ox = (other[0] + other[2]) / 2;
    if (oy < own[1]) v1 = Math.min(v1, own[1]);
    else if (oy > own[3]) v0 = Math.max(v0, own[3]);
    else if (ox < own[0]) u1 = Math.min(u1, own[0]);
    else u0 = Math.max(u0, own[2]);
    if (u1 > u0 && v1 > v0) fills.push([u0 - cx, v0 - cy, u1 - cx, v1 - cy]);
  }
  if (fills.length) {
    const border = [...c.data.subarray(0, c.width), ...c.data.subarray((c.height - 1) * c.width, c.height * c.width)].sort((a, b) => a - b);
    const background = border[Math.floor(border.length / 2)];
    for (const f of fills) fillRect(c, f, background);
  }
  return c;
}

/**
 * Recognized lines of a page in page coordinates, in detection order (crops_for + assemble).
 * @param {Img} gray the page, grey, at its own size
 * @param {{ width: number, height: number, scale: number, lines: import('./detector.js').DetLine[] }} record
 * @param {import('./reader.js').Reader} reader
 * @param {Img} [enlarged] gray already resized to record.width x record.height, when the page was enlarged
 * @param {number} [only] read this line alone, the others being there as its neighbours
 * @returns {Promise<Line[]>}
 */
export async function recognize(gray, record, reader, enlarged, only) {
  const scale = record.scale;
  const work = scale > 1 ? scale : 1;
  const im = work === 1 ? gray : enlarged ?? resize(gray, record.width, record.height, 'lanczos');
  const boxes = record.lines.map((l) => l.bbox.map((v) => pyRound((v * work) / scale)));
  const medianH = median(boxes.map((b) => b[3] - b[1]));
  const [px, py] = margins(medianH);
  const crops = [];
  boxes.forEach((b, k) => {
    const [x0, y0, x1, y1] = b;
    if (x1 - x0 < 8 || y1 - y0 < 6 || (only !== undefined && k !== only)) return;
    const rect = [Math.max(0, x0 - px), Math.max(0, y0 - py), Math.min(im.width, x1 + px), Math.min(im.height, y1 + py)];
    const tall = OPTIONS.blockTall && !record.lines[k].single && y1 - y0 > 1.8 * medianH && y1 - y0 > Math.floor((2 * OPTIONS.minHeight) / 3);
    let c = lineCrop(im, rect, b, boxes);
    let zoom = 1;
    if (c.height < OPTIONS.minHeight) {
      zoom = OPTIONS.minHeight / c.height;
      c = resize(c, pyRound(c.width * zoom), OPTIONS.minHeight, 'lanczos');
    }
    crops.push({ index: k, image: c, mode: tall ? BLOCK : RAW_LINE, origin: rect, zoom, scale: work });
  });
  const results = await reader.readMany(crops.map((c) => [c.image, c.mode]));
  /** @type {Line[]} */
  const out = [];
  crops.forEach((c, n) => {
    const det = record.lines[c.index];
    const [bx0, by0, bx1, by1] = det.bbox.map((v) => pyRound(v / scale));
    const toPage = (/** @type {number} */ x, /** @type {number} */ y) => [pyRound((x / c.zoom + c.origin[0]) / c.scale), pyRound((y / c.zoom + c.origin[1]) / c.scale)];
    const lines = results[n];
    for (const words of lines) {
      const text = canonical(words.map((w) => w.text).join(' '));
      if (!text) continue;
      const mapped = words.map((w) => ({ text: w.text, bbox: [...toPage(w.bbox[0], w.bbox[1]), ...toPage(w.bbox[2], w.bbox[3])], conf: w.conf }));
      const bbox = c.mode === BLOCK && lines.length > 1
        ? [Math.min(...mapped.map((w) => w.bbox[0])), Math.min(...mapped.map((w) => w.bbox[1])), Math.max(...mapped.map((w) => w.bbox[2])), Math.max(...mapped.map((w) => w.bbox[3]))]
        : [bx0, by0, bx1, by1];
      const conf = mapped.length ? mapped.reduce((s, w) => s + w.conf, 0) / mapped.length : 0;
      out.push({ bbox, text, words: mapped, conf: pyRound(conf * 10) / 10, detConf: det.confidence, box: c.index });
    }
  });
  return out.filter((l) => Array.from(l.text).length > 4 || l.conf >= OPTIONS.shortConf || isNumber(l.text));
}

/**
 * The lines in a box a person drew round text the detector missed: the box shrunk to its ink (what
 * lies in the lines already read left out), then read as any other.
 * @param {Img} gray the page @param {number[]} box @param {number[][]} others the page's line boxes
 * @param {import('./reader.js').Reader} reader @returns {Promise<{ lines: Line[], bbox: number[] | null }>} bbox: the ink's
 */
export async function readBox(gray, box, others, reader) {
  const [bx0, by0, bx1, by1] = [Math.max(0, Math.floor(box[0])), Math.max(0, Math.floor(box[1])), Math.min(gray.width, Math.ceil(box[2])), Math.min(gray.height, Math.ceil(box[3]))];
  const near = others.filter((o) => o[0] < bx1 && o[2] > bx0 && o[1] < by1 && o[3] > by0);
  let x0 = bx1, y0 = by1, x1 = -1, y1 = -1;
  for (let y = by0; y < by1; y++) {
    const row = near.filter((o) => y >= o[1] && y < o[3]);
    for (let x = bx0; x < bx1; x++) {
      if (gray.data[y * gray.width + x] >= 128 || row.some((o) => x >= o[0] && x < o[2])) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 - x0 < 8 || y1 - y0 < 6) return { lines: [], bbox: null };
  const bbox = [x0, y0, x1 + 1, y1 + 1];
  const record = { width: gray.width, height: gray.height, scale: 1, lines: [bbox, ...others].map((b) => ({ bbox: b, confidence: 1 })) };
  return { lines: await recognize(gray, record, reader, undefined, 0), bbox };
}

/** Only a number, maybe with leader dots or dashes around it ("۱۲", "...۲", "- ۳ -"). @param {string} text */
function isNumber(text) {
  const t = text.replace(/^[ .…\-–—()]+|[ .…\-–—()]+$/gu, '');
  return t.length > 0 && /^\p{Nd}+$/u.test(t);
}

/**
 * Reading order (order.columns_rtl): lines grouped into columns by horizontal overlap, columns read
 * right to left, lines top to bottom.
 * @param {Line[]} lines
 * @returns {Line[][]}
 */
export function order(lines) {
  /** @type {[number, number, Line[]][]} */
  const columns = [];
  const width = (/** @type {Line} */ l) => l.bbox[2] - l.bbox[0];
  for (const ln of [...lines].sort((a, b) => width(b) - width(a))) {
    const [x0, , x1] = ln.bbox;
    const col = columns.find((c) => Math.min(x1, c[1]) - Math.max(x0, c[0]) > 0.5 * Math.min(x1 - x0, c[1] - c[0]));
    if (col) { col[0] = Math.min(col[0], x0); col[1] = Math.max(col[1], x1); col[2].push(ln); }
    else columns.push([x0, x1, [ln]]);
  }
  columns.sort((a, b) => b[1] - a[1]);
  return columns.map((c) => c[2].sort((a, b) => a.bbox[1] - b.bbox[1]));
}

/** @param {Line[][]} columns */
export function pageText(columns) {
  return columns.flat().map((l) => l.text + '\n').join('');
}

/** @param {string} s */
const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#x27;');

/**
 * The page's lines as `parisaocr ocr --format jsonl` writes them (output.jsonl), one record a line.
 * @param {string} pageId @param {Line[][]} columns
 */
export function records(pageId, columns) {
  return columns.flatMap((col, c) => col.map((l) => ({
    page: pageId, column: c, bbox: [...l.bbox], text: l.text, conf: l.conf,
    words: l.words.map((w) => ({ text: w.text, bbox: [...w.bbox], conf: Math.round(w.conf * 10) / 10 })),
  })));
}

/**
 * hOCR in Tesseract's layout, as output.hocr.
 * @param {string} pageId @param {string} imageName @param {number} width @param {number} height @param {Line[][]} columns @param {string} engine
 */
export function hocr(pageId, imageName, width, height, columns, engine) {
  /** @param {{ bbox: number[] }[]} items */
  const bbox = (items) => `bbox ${Math.min(...items.map((i) => i.bbox[0]))} ${Math.min(...items.map((i) => i.bbox[1]))} ${Math.max(...items.map((i) => i.bbox[2]))} ${Math.max(...items.map((i) => i.bbox[3]))}`;
  const out = ['<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN"',
    '    "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">',
    '<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="fa" lang="fa">',
    ' <head>', `  <title>${esc(pageId)}</title>`,
    '  <meta http-equiv="Content-Type" content="text/html;charset=utf-8"/>',
    `  <meta name='ocr-system' content='${esc(engine)}'/>`,
    "  <meta name='ocr-capabilities' content='ocr_page ocr_carea ocr_par ocr_line ocrx_word'/>",
    ' </head>', ' <body>',
    `  <div class='ocr_page' id='page_1' title='image "${esc(imageName)}"; bbox 0 0 ${width} ${height}; ppageno 0'>`];
  let nLine = 0, nWord = 0;
  columns.forEach((col, i) => {
    if (!col.length) return;
    const c = i + 1;
    out.push(`   <div class='ocr_carea' id='block_1_${c}' title="${bbox(col)}">`);
    out.push(`    <p class='ocr_par' id='par_1_${c}' lang='fas' dir='rtl' title="${bbox(col)}">`);
    for (const line of col) {
      nLine++;
      const words = line.words.map((w) => { nWord++; return `<span class='ocrx_word' id='word_1_${nWord}' title='bbox ${w.bbox.join(' ')}; x_wconf ${pyRound(w.conf)}'>${esc(w.text)}</span>`; });
      out.push(`     <span class='ocr_line' id='line_1_${nLine}' title="bbox ${line.bbox.join(' ')}; x_conf ${line.conf}">${words.join(' ')}</span>`);
    }
    out.push('    </p>', '   </div>');
  });
  out.push('  </div>', ' </body>', '</html>', '');
  return out.join('\n');
}

export { grayFromRGBA };
