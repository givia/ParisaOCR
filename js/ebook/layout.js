// Per-page layout from ParisaOCR's line boxes and the page's ink (parisaocr/ebook/layout.py).
//
// A page is `blank`, `figure` (a full-page map, photo, calligraphy, or a scan too damaged to read)
// or `text`. A text page is split into a running header (with the printed page number) or a page
// number at the foot, body lines, footnote lines below the separator rule, and regions: ruled tables
// and embedded figures.
//
// Everything here is geometry, measured relative to the page: ink (gray < 128, `Ink`), rules found
// as long straight runs of ink outside the text-line boxes, and the text block's margins and line
// pitch from the body lines. Decisions that need more than one page (header text that repeats, page
// order, chapters) are made in `order` and `structure`.
//
// Not ported: orient_figures (it runs the OCR again on turned figure pages; the browser's page does
// that itself), head_hints (an experiment, PARISAOCR_HEAD_HINTS), hemistich_gap (hemistich.js), and
// imagecache (results are computed directly). The environment variables PARISAOCR_ROLES,
// PARISAOCR_ROLES_MODE, PARISAOCR_LABELS are options (a page labeller's labels come in memory).

import { boxesKey, inkOfPage } from './inkcache.js';
import { make } from './graph.js';
import { cmp, percentile, isalpha, len, max, median, min, pyRe, SequenceMatcher, sorted, split, strip, lstrip, sum } from './py.js';
import { DIGITS, asciiDigits, isDigits } from './textutil.js';
import { line as makeLine } from './source.js';
import { attach, covered, relayout, relayoutHuman } from './labels.js';
import { annotate, describe } from './roles.js';
import { DRAWN, RULES, drawings, gridBox, innerRules, underline, withoutEdge } from './rules.js';

export const GOOD_CONF = 85; // a line ParisaOCR read with at least this confidence counts as text

/** @param {string} kind "table" | "figure" @param {number[]} bbox @param {any[]} [lines] */
export const region = (kind, bbox, lines = []) => make('Region', { kind, bbox, lines });

/** A Layout with the dataclass fields in Python's order and defaults. @param {any} page */
export function newLayout(page) {
  return make('Layout', {
    page,
    kind: 'text', // "text" | "blank" | "figure"
    header: null,
    footer: null, // a page number printed at the foot of the page
    number: null, // printed page number, chosen by `order` from the candidates
    number_candidates: [],
    body: [],
    notes: [],
    regions: [],
    rule_y: null,
    rotate: 0, // degrees (counter-clockwise) that make a figure page upright; see orient_figures
    crop: null, // figure pages: the bounding box of the picture
    left: 0,
    right: 0,
    lh: 0, // median body line height
    pitch: 0, // median distance between consecutive body lines
    top: 0, // first body line, as a fraction of the page height
    book_top: 0.08, // the same on a usual page of the book (a chapter opening starts lower)
    quality: 0, // share of confidently read lines, for choosing between duplicate scans
  });
}

/** Layout.width (a property in Python). @param {any} L */
export const layoutWidth = (L) => Math.max(1.0, L.right - L.left);

// Line's properties (Python's Line has them; here lines are plain objects)
const X0 = (/** @type {any} */ l) => l.bbox[0], Y0 = (/** @type {any} */ l) => l.bbox[1];
const X1 = (/** @type {any} */ l) => l.bbox[2], Y1 = (/** @type {any} */ l) => l.bbox[3];
const LH = (/** @type {any} */ l) => l.bbox[3] - l.bbox[1], LW = (/** @type {any} */ l) => l.bbox[2] - l.bbox[0];
const YC = (/** @type {any} */ l) => (l.bbox[1] + l.bbox[3]) / 2;

/** numpy.percentile (py.js). */
export const npPercentile = percentile;

/** Python's clipping of a slice bound to [0, n]. @param {number} v @param {number} n */
const clip = (v, n) => (v < 0 ? Math.max(0, n + v) : Math.min(v, n));

/**
 * (lines, good) of a page as `analyze` takes them: the lines without specks, top to bottom, and those
 * read with confidence. @param {any} page
 */
export function goodLines(page) {
  const lines = sorted(page.lines.filter((/** @type {any} */ l) => !isNoise(l)), (l) => [Y0(l), -X1(l)]);
  return [lines, lines.filter((l) => l.conf >= GOOD_CONF && len(l.text) >= 2)];
}

// The ink is worked on as a copy with rows padded to whole 32-bit words (and one word more), so that
// blank stretches are skipped four pixels at a time; the bytes of a word are read little-endian.
const LE = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1;

/** @param {number} o @param {number} k */
const byteOf = LE ? (o, k) => (o >>> (8 * k)) & 0xff : (o, k) => (o >>> (24 - 8 * k)) & 0xff;

let scratch = new Uint32Array(0); // the padded copy's memory, kept from page to page

/** A padded copy of the ink (in memory that the next copy reuses). @param {import('./ink.js').Ink} ink */
function padded(ink) {
  const W = ink.width, H = ink.height, S = (((W + 3) >> 2) + 1) << 2;
  if (scratch.length < (S >> 2) * H) scratch = new Uint32Array((S >> 2) * H);
  const m32 = scratch.subarray(0, (S >> 2) * H), m = new Uint8Array(m32.buffer, 0, S * H);
  for (let y = 0; y < H; y++) {
    m.set(ink.data.subarray(y * W, y * W + W), y * S);
    m.fill(0, y * S + W, y * S + S);
  }
  return { W, H, S, m, m32 };
}

/** mask[y0:y1, x0:x1] = False on a padded copy, the bounds clipped as Python's. @param {{ W: number, H: number, S: number, m: Uint8Array }} p @param {number} x0 @param {number} y0 @param {number} x1 @param {number} y1 */
function erase(p, x0, y0, x1, y1) {
  const xa = clip(x0, p.W), xb = clip(x1, p.W), ya = clip(y0, p.H), yb = clip(y1, p.H);
  if (xb > xa) for (let y = ya; y < yb; y++) p.m.fill(0, y * p.S + xa, y * p.S + xb);
}

/**
 * Join runs on adjacent rows into rules: (position, start, end, thickness); thicker bands are not rules.
 * RS: (row, start, end) of each row's longest run (`_runs`).
 * @param {number[][]} rs @param {number} maxThick
 */
function mergeRuns(rs, maxThick) {
  const rules = [];
  /** @type {number[] | null} */
  let cur = null;
  for (const [y, s, e] of rs) {
    if (cur && y - cur[1] <= 1 && s < cur[3] && e > cur[2]) cur = [cur[0], y, Math.min(cur[2], s), Math.max(cur[3], e)];
    else {
      if (cur) rules.push(cur);
      cur = [y, y, s, e];
    }
  }
  if (cur) rules.push(cur);
  return rules.filter(([a, b]) => b - a + 1 <= maxThick).map(([a, b, s, e]) => [Math.floor((a + b) / 2), s, e, b - a + 1]);
}

/**
 * Horizontal and vertical rules outside the text lines. Three neighbouring rows are OR-ed so a rule
 * tilted by a pixel or two over its length still forms one run; the text boxes are erased first so
 * the long kashida-joined baselines of Persian words cannot pass for rules. For each row of the OR-ed
 * rows (and each column of the OR-ed columns) its longest run, the first of the longest, counts if it
 * is at least 12% of the page width (6% of the height) long (`_runs`).
 * @param {import('./ink.js').Ink} mask @param {any[]} lines @returns {[number[][], number[][]]}
 */
export function findRules(mask, lines) {
  const p = padded(mask), { W, H, S, m32 } = p, S4 = S >> 2;
  for (const ln of lines) {
    const [x0, y0, x1, y1] = ln.bbox;
    erase(p, Math.max(0, x0 + 2), Math.max(0, y0 + 2), Math.max(0, x1 - 2), Math.max(0, y1 - 2));
  }
  // rows: m[:-2] | m[1:-1] | m[2:]
  const rowRuns = [], minRow = Math.trunc(0.12 * W);
  for (let y = 0; y < H - 2; y++) {
    const a = y * S4;
    let best = 0, bs = 0, start = -1;
    for (let j = 0; j < S4; j++) {
      const o = m32[a + j] | m32[a + S4 + j] | m32[a + 2 * S4 + j];
      if (o === 0) {
        if (start >= 0) {
          if (4 * j - start > best) { best = 4 * j - start; bs = start; }
          start = -1;
        }
        continue;
      }
      for (let k = 0; k < 4; k++) {
        const x = 4 * j + k;
        if (byteOf(o, k)) { if (start < 0) start = x; } else if (start >= 0) {
          if (x - start > best) { best = x - start; bs = start; }
          start = -1;
        }
      }
    }
    // (the last word is padding: a run has ended by then)
    if (best >= minRow) rowRuns.push([y, bs, bs + best]);
  }
  const hr = mergeRuns(rowRuns, 10);
  // columns: (m[:, :-2] | m[:, 1:-1] | m[:, 2:]).T, their runs followed down the rows all at once
  const C = Math.max(0, W - 2), minCol = Math.trunc(0.06 * H);
  const best = new Int32Array(S), bestStart = new Int32Array(S), start = new Int32Array(S).fill(-1);
  const prev = new Uint32Array(S4);
  for (let y = 0; y <= H; y++) {
    const a = y * S4;
    for (let j = 0; j < S4 - 1; j++) {
      let o = 0;
      if (y < H) {
        const w = m32[a + j], n = m32[a + j + 1];
        o = LE ? w | ((w >>> 8) | (n << 24)) | ((w >>> 16) | (n << 16))
          : w | ((w << 8) | (n >>> 24)) | ((w << 16) | (n >>> 16));
      }
      if (o === 0 && prev[j] === 0) continue;
      prev[j] = o;
      for (let k = 0; k < 4; k++) {
        const x = 4 * j + k;
        if (byteOf(o, k)) { if (start[x] < 0) start[x] = y; } else if (start[x] >= 0) {
          if (y - start[x] > best[x]) { best[x] = y - start[x]; bestStart[x] = start[x]; }
          start[x] = -1;
        }
      }
    }
  }
  const colRuns = [];
  for (let x = 0; x < C; x++) if (best[x] > 0 && best[x] >= minCol) colRuns.push([x, bestStart[x], bestStart[x] + best[x]]);
  return [hr, mergeRuns(colRuns, 10)];
}

/** The number of ones among the four 0/1 bytes of a word. @param {number} w */
const ones = (w) => Math.imul(w, 0x01010101) >>> 24;

/**
 * 8x8-pixel blocks that are at least 15% ink: pictures and letters, but not scattered scanner specks.
 * @param {{ W: number, H: number, S: number, m32: Uint32Array }} p a padded ink @returns {{ h: number, w: number, data: Uint8Array }}
 */
function denseBlocks({ W, H, S, m32 }) {
  const h = H >> 3, w = W >> 3, S4 = S >> 2;
  const counts = new Uint16Array(w), out = new Uint8Array(h * w);
  for (let by = 0; by < h; by++) {
    counts.fill(0);
    for (let y = by * 8; y < by * 8 + 8; y++) {
      const a = y * S4;
      for (let bx = 0; bx < w; bx++) {
        const u = m32[a + 2 * bx], v = m32[a + 2 * bx + 1];
        if (u | v) counts[bx] += ones(u) + ones(v);
      }
    }
    // mean > 0.15: count / 64 > 0.15
    for (let bx = 0; bx < w; bx++) out[by * w + bx] = counts[bx] / 64 > 0.15 ? 1 : 0;
  }
  return { h, w, data: out };
}

/**
 * (hr, vr, dense) of a page: the rules outside its GOOD lines (`findRules`) and its 8x8 ink blocks
 * without them. @param {any} page @param {any[]} good @param {import('./ink.js').Ink} ink
 */
export function pageInk(page, good, ink) {
  const [hr, vr] = good.length ? findRules(ink, good) : [[], []];
  const p = padded(ink);
  for (const [y, s, e, t] of hr) erase(p, s, Math.max(0, y - t - 2), e, y + t + 3);
  for (const [x, s, e, t] of vr) erase(p, Math.max(0, x - t - 2), s, x + t + 3, e);
  return { hr, vr, dense: denseBlocks(p) };
}

/**
 * What `analyze` reads of a page's ink, in a few numbers (so that the ink need not be kept): the rules,
 * and of the dense blocks (`pageInk`) the share of the page they cover, the share no GOOD line's box
 * covers (`outside`) and the 1st and 99th percentiles of where those lie.
 * @param {any} page @param {any[]} good @param {import('./ink.js').Ink} ink
 */
export function inkFacts(page, good, ink) {
  const { hr, vr, dense } = pageInk(page, good, ink);
  const { h, w } = dense, covered = new Uint8Array(h * w);
  for (const l of good) {
    const ya = clip(Math.floor(Y0(l) / 8), h), yb = clip(Math.floor(Y1(l) / 8) + 1, h);
    const xa = clip(Math.floor(X0(l) / 8), w), xb = clip(Math.floor(X1(l) / 8) + 1, w);
    if (xb > xa) for (let y = ya; y < yb; y++) covered.fill(1, y * w + xa, y * w + xb);
  }
  let nDense = 0;
  const ys = [], xs = [];
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      if (!dense.data[i]) continue;
      nDense++;
      if (!covered[i]) { ys.push(y); xs.push(x); }
    }
  }
  const size = h * w;
  return {
    hr, vr,
    dense_mean: nDense / size,
    outside_mean: ys.length / size,
    outside: ys.length ? [npPercentile(ys, 1), npPercentile(ys, 99), npPercentile(xs, 1), npPercentile(xs, 99)] : null,
  };
}

/** (y0, y1, x0, x1) of all the 8x8 ink blocks of a page, in blocks (a figure page's crop). @param {import('./ink.js').Ink} ink */
function inkBox(ink) {
  const { h, w, data } = denseBlocks(padded(ink));
  let y0 = Infinity, y1 = -Infinity, x0 = Infinity, x1 = -Infinity;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      if (!data[i]) continue;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
    }
  }
  if (y0 === Infinity) throw new Error('ink_box: a page without ink'); // numpy's min of an empty array
  return [y0, y1, x0, x1];
}

const DIGIT_RUN = new RegExp(`[${DIGITS}]+`, 'gu');

/**
 * Possible printed page numbers in a running header. The number sits at one end of the header next
 * to an ornament, and the recognizer often reads the ornament as a digit or a letter glued to the
 * number. The digit run at each end of the text gives three candidates (the run, and the run without
 * its first or last digit); `order` keeps the one that agrees with the neighbouring pages.
 * @param {string} text @returns {number[]}
 */
export function pageNumberCandidates(text) {
  const junk = ' -–—.:،؛BGOoا';
  const cands = [];
  const rs = [...text.matchAll(DIGIT_RUN)];
  if (!rs.length) return cands;
  const first = rs[0], last = rs[rs.length - 1];
  for (const [m, outside] of [[first, text.slice(0, first.index)], [last, text.slice(/** @type {number} */ (last.index) + last[0].length)]]) {
    const r = asciiDigits(/** @type {RegExpMatchArray} */ (m)[0]);
    if (strip(/** @type {string} */ (outside), junk) || r.length > 5) continue; // a number inside the text, not the page number
    for (const c of [r, r.slice(1), r.slice(0, -1)]) {
      if (c && parseInt(c, 10) > 0 && !cands.includes(parseInt(c, 10))) cands.push(parseInt(c, 10));
    }
  }
  return cands;
}

const ARABIC = /[\u0600-\u06FF]/gu;
const arabicCount = (/** @type {string} */ s) => (s.match(ARABIC) ?? []).length;

/** Specks and dirt the detector boxed: one or two letters read with low confidence. @param {any} line */
function isNoise(line) {
  const t = strip(line.text);
  return line.conf < 50 || (len(t) <= 2 && !isDigits(t) && line.conf < 90);
}

/**
 * TOP_ZONE, FOOT_ZONE: how far down the page (as a share of its height) a running header may start and
 * a page number at the foot may end; they depend on the scan's margins (see `analyzeAll`). FACTS: the
 * page's `inkFacts` (null: computed from INK_OF's ink). INK_OF: the page's ink, async.
 * @param {any} page @param {(text: string) => boolean} headerLike @param {number} topZone @param {number} footZone
 * @param {any} facts @param {(page: any) => Promise<import('./ink.js').Ink>} inkOf @param {string} [mode] PARISAOCR_ROLES_MODE
 */
export async function analyze(page, headerLike = () => false, topZone = 0.1, footZone = 0.88, facts = null, inkOf, mode = 'hybrid', cache = null) {
  const L = newLayout(page);
  const H = page.height, W = page.width;
  let [lines, good] = goodLines(page);
  L.quality = sum(good.map((l) => l.conf)) / Math.max(1, page.lines.filter((/** @type {any} */ l) => l.text.length > 0).length) / 100 * Math.min(1.0, good.length / 10);
  // Ink that no confidently read line or rule accounts for (`pageInk`): pictures, maps, calligraphy, torn scans.
  const ink = inkOfPage(page, inkOf, cache); // what is read of it kept for the next build, if there is a cache
  facts = facts ?? await ink.memo(`facts:${boxesKey(good.map((l) => l.bbox))}`, (m) => inkFacts(page, good, m));
  let { hr, vr } = facts;
  if (!good.length || facts.outside_mean > 0.04) {
    if (facts.dense_mean < 0.003) {
      L.kind = 'blank';
      return L;
    }
    const [py0, py1, px0, px1] = facts.outside;
    const y0 = py0 * 8, y1 = py1 * 8, x0 = px0 * 8, x1 = px1 * 8;
    const box = [Math.trunc(x0) - 8, Math.trunc(y0) - 8, Math.trunc(x1) + 16, Math.trunc(y1) + 16];
    const beside = good.filter((l) => !overlaps(l.bbox, box));
    // A large picture is a figure page unless the page carries running text beside it (a chapter
    // opening under an illustration); then the picture is a region of a text page.
    if (!good.length || good.length < 5 || ((y1 - y0) * (x1 - x0) > 0.35 * H * W && beside.length < 5)) {
      L.kind = 'figure';
      const [ymin, ymax, xmin, xmax] = await ink.memo('box', inkBox);
      L.crop = [Math.max(0, xmin * 8 - 8), Math.max(0, ymin * 8 - 8), Math.min(W, xmax * 8 + 16), Math.min(H, ymax * 8 + 16)];
      return L;
    }
    L.regions.push(region('figure', box));
  }

  // Running header: the top row, narrower than the text block, carrying a page number or a text that
  // repeats at the top of other pages. The detector often boxes its parts apart (a centred title and
  // the page number at the outer edge); they are joined right to left.
  const top = lines[0];
  let row = rowOf(lines, top);
  const block = npPercentile(lines.map(LW), 90); // the width of the text block
  const narrow = row.every((l) => LW(l) < 0.75 * block) || ( // a title beside the page number may be long
    row.length >= 2 && row.some((l) => isDigits(strip(l.text, ' -–—.'))) && row.every((l) => LW(l) < 0.92 * block));
  if (Y0(top) < topZone * H && lines.length > 3 && row.length <= 3 && narrow) {
    const head = joined(row);
    const cands = pageNumberCandidates(head.text);
    if (cands.length || headerLike(head.text)) {
      [L.header, L.number_candidates] = [head, cands];
      const r = new Set(row);
      lines = lines.filter((l) => !r.has(l));
    }
  }

  // Page number at the foot of the page: a bottom row of short pieces, one of them only a number;
  // the others are stamps and shelf marks, without Persian words.
  const bottom = max(lines, Y1);
  row = rowOf(lines, bottom);
  const numbers = row.map((l) => strip(l.text, ' -–—.()[]')).filter((t) => isDigits(t) && len(t) <= 4);
  if (Y1(bottom) > footZone * H && lines.length > 3 && numbers.length === 1 && row.every((l) => LW(l) < 0.3 * W)
      && sum(row.filter((l) => !isDigits(strip(l.text, ' -–—.()[]'))).map((l) => arabicCount(l.text))) <= 2) {
    L.footer = joined(row);
    const n = parseInt(asciiDigits(numbers[0]), 10);
    if (!L.number_candidates.length && n > 0) L.number_candidates = [n];
    const r = new Set(row);
    lines = lines.filter((l) => !r.has(l));
  }

  // Tables: two or more vertical rules; the table spans them and the horizontal rules they cross.
  // Straight lines inside a picture (posts, masts, frames) are not a table: when the rules lie in a
  // figure region, the region grows to take them in (they were left out of its ink).
  let ruled = vr.length >= 2, grid = true;
  if (RULES.tables && ruled) {
    vr = withoutEdge(vr, W);
    const frame = gridBox(vr, hr, W);
    grid = frame !== null && facts.outside_mean < DRAWN;
    if (!grid) {
      vr = innerRules(vr, good, W);
      const inner = vr;
      ruled = inner.length >= 2 && L.regions.length > 0; // strokes of the picture found above: it grows to take them in
      if (inner.length && !L.regions.length) {
        const boxes = await ink.memo(`drawings:${boxesKey(good.map((l) => l.bbox))}`, (m) => drawings(pageInk(page, good, m).dense, inner, frame, good, W, H));
        for (const b of boxes) L.regions.push(region('figure', [...b]));
        hr = hr.filter((/** @type {number[]} */ r) => !boxes.some((b) => r[0] > b[1] - 12 && r[0] < b[3] + 12 && r[2] > b[0] && r[1] < b[2]));
      }
    }
  }
  if (ruled) {
    const vy0 = Math.min(...vr.map((r) => r[1])), vy1 = Math.max(...vr.map((r) => r[2]));
    const vx0 = Math.min(...vr.map((r) => r[0])), vx1 = Math.max(...vr.map((r) => r[0]));
    const hs = hr.filter((/** @type {number[]} */ r) => vy0 - 12 <= r[0] && r[0] <= vy1 + 12 && r[2] > vx0 - 12 && r[1] < vx1 + 12);
    const box = [Math.min(vx0, ...hs.map((/** @type {number[]} */ r) => r[1])), vy0, Math.max(vx1, ...hs.map((/** @type {number[]} */ r) => r[2])), vy1];
    const drawing = L.regions.find((/** @type {any} */ r) => r.kind === 'figure' && overlapShare(box, r.bbox) > 0.3);
    if (drawing) {
      drawing.bbox = [Math.min(drawing.bbox[0], box[0]), Math.min(drawing.bbox[1], box[1]),
        Math.max(drawing.bbox[2], box[2]), Math.max(drawing.bbox[3], box[3])];
    } else if (grid) {
      L.regions.push(region('table', box));
      const last = L.regions[L.regions.length - 1];
      L.regions = L.regions.filter((/** @type {any} */ r) => r.kind === 'table' || !overlaps(r.bbox, last.bbox));
    }
    if (grid || drawing) hr = hr.filter((/** @type {number[]} */ r) => !hs.some((/** @type {number[]} */ h) => cmp(h, r) === 0));
  }

  // Footnote separator: the lowest remaining horizontal rule in the lower part of the page with text below it.
  let underlined = false;
  for (const [y] of sorted(hr, (r) => r, true)) {
    if (y > 0.35 * H && lines.some((l) => Y0(l) > y) && lines.some((l) => Y1(l) < y)) {
      if (RULES.underline && underline(y, lines)) { underlined = true; break; } // the text goes on below it, so no rule above it is the separator either
      L.rule_y = y;
      break;
    }
  }
  if (L.rule_y !== null) {
    L.notes = lines.filter((l) => YC(l) > L.rule_y);
    lines = lines.filter((l) => YC(l) <= L.rule_y);
  }

  for (const r of L.regions) {
    const [x0, y0, x1, y1] = r.bbox;
    r.lines = lines.filter((l) => x0 - 5 <= (X0(l) + X1(l)) / 2 && (X0(l) + X1(l)) / 2 <= x1 + 5 && y0 - 5 <= YC(l) && YC(l) <= y1 + 5);
    const inR = new Set(r.lines);
    lines = lines.filter((l) => !inR.has(l));
  }
  L.body = lines;
  if (L.rule_y === null) splitUnruledNotes(L);
  const [body, notes] = [L.body, L.notes];
  learnedNotes(L, mode);
  // on a page a reader underlined, the separator was not found: a note set apart by a gap and a star stays one
  if (underlined && !L.notes.length && notes.length && lstrip(notes[0].text, ' -–').startsWith('*')) [L.body, L.notes] = [body, notes];
  metrics(L);
  return L;
}

/**
 * When the lines carry learned roles (`roles.annotate`), the footnote area is the tail of the page the
 * note model marks: from the first line it is sure of (p >= 0.5) down, as long as every line below
 * keeps some probability. The rules' area is kept where a separator rule was found and the model asked
 * only on pages without one; MODE "learned" asks it on every page.
 * @param {any} L @param {string} [mode]
 */
export function learnedNotes(L, mode = 'hybrid') {
  const allLines = sorted([...L.body, ...L.notes], Y0);
  if (!allLines.length || allLines.some((l) => l.p_note == null)) return;
  if (mode === 'hybrid' && L.rule_y !== null) return;
  // a page number the rules did not take as the footer sits under the notes; it is not part of the tail
  const lines = allLines.filter((l) => (l.role ?? '') !== 'pagenum' && !isDigits(strip(l.text, ' -–—.()[]')));
  let start = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], tail = lines.slice(i);
    if (l.p_note >= 0.5 && tail.length < lines.length && tail.every((x) => x.p_note >= 0.3)
        && sum(tail.map((x) => x.p_note)) / tail.length >= 0.6 && (tail.length > 1 || l.p_note >= 0.85)) {
      start = i;
      break;
    }
  }
  L.notes = start !== null ? lines.slice(start) : [];
  const notes = new Set(L.notes);
  L.body = allLines.filter((l) => !notes.has(l));
}

/**
 * Margins, line height and pitch of the text block. The margins are taken at the 80th percentile of
 * the wide lines' ends, so indented first lines and block quotes do not pull them inwards. @param {any} L
 */
export function metrics(L) {
  const lines = L.body;
  let wide = lines.filter((/** @type {any} */ l) => LW(l) > 0.5 * L.page.width);
  if (!wide.length) wide = lines;
  if (wide.length) {
    L.right = npPercentile(wide.map(X1), 80);
    L.left = npPercentile(wide.map(X0), 20);
    L.lh = median(wide.map(LH));
    const steps = [];
    for (let i = 0; i + 1 < lines.length; i++) {
      const d = YC(lines[i + 1]) - YC(lines[i]);
      if (d > 0 && d < 2.5 * L.lh) steps.push(d);
    }
    L.pitch = steps.length ? median(steps) : 1.3 * L.lh;
    let sure = lines.filter((/** @type {any} */ l) => l.conf >= 80); // not a watermark or a stamp read as a word
    if (!sure.length) sure = lines;
    L.top = Math.min(...sure.map(Y0)) / L.page.height;
  }
}

const NOTE_LINE = pyRe(`^[\\s\\-–]*(?:[${DIGITS}]{1,2}\\s*[-–—.~]|\\*{1,3})`); // "۱- …", "*…"

/**
 * Footnotes on a page whose separator rule did not survive the scan: the lines below a gap in the lower
 * part of the page, starting with a note number set smaller or tighter than the text above, or
 * starting with asterisks. @param {any} L
 */
export function splitUnruledNotes(L) {
  const lines = sorted(L.body, Y0);
  if (lines.length < 4) return;
  const pitch = (/** @type {any[]} */ ls) => {
    const steps = [];
    for (let i = 0; i + 1 < ls.length; i++) if (YC(ls[i + 1]) > YC(ls[i])) steps.push(YC(ls[i + 1]) - YC(ls[i]));
    return steps.length ? median(steps) : null;
  };
  for (let j = 2; j < lines.length; j++) {
    const above = lines.slice(0, j), below = lines.slice(j);
    const lh = median(above.map(LH));
    if (Y0(lines[j]) < 0.5 * L.page.height || !NOTE_LINE.test(lines[j].text) || Y0(lines[j]) - Y1(lines[j - 1]) < 0.6 * lh) continue;
    const smaller = median(below.map(LH)) < 0.88 * lh;
    const pAbove = pitch(above), pBelow = pitch(below);
    const tighter = pAbove !== null && pBelow !== null && pBelow < 0.85 * pAbove;
    const stars = lstrip(lines[j].text, ' -–').startsWith('*'); // a note even in text-size type
    if (smaller || tighter || stars) {
      L.notes = below;
      L.body = above;
      return;
    }
  }
}

/** The lines beside FIRST (overlapping it vertically by half the smaller height), right to left. @param {any[]} lines @param {any} first */
function rowOf(lines, first) {
  return sorted(lines.filter((l) => Math.min(Y1(l), Y1(first)) - Math.max(Y0(l), Y0(first)) > 0.5 * Math.min(LH(l), LH(first))), (l) => -X1(l));
}

/** The pieces of one printed row as one line, read right to left. @param {any[]} row */
function joined(row) {
  if (row.length === 1) return row[0];
  const box = [Math.min(...row.map(X0)), Math.min(...row.map(Y0)), Math.max(...row.map(X1)), Math.max(...row.map(Y1))];
  const j = makeLine(row.map((l) => l.text).join(' '), box, Math.min(...row.map((l) => l.conf)), row.flatMap((l) => l.words));
  j.parts = row.flatMap((l) => (l.parts?.length ? l.parts : [l])); // the OCR lines it joins
  return j;
}

/** @param {number[]} a @param {number[]} b */
const overlaps = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** The share of box A's area that box B covers. @param {number[]} a @param {number[]} b */
export function overlapShare(a, b) {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  const area = (a[2] - a[0]) * (a[3] - a[1]);
  return w > 0 && h > 0 && area > 0 ? (w * h) / area : 0.0;
}

/** @param {string} text */
const normHeader = (text) => [...text].filter((c) => isalpha(c) && c.codePointAt(0) > 127).join('');

export const STAMP_TEXT = pyRe('www\\.|https?://|\\.(?:com|net|org|ir|me|info|co)\\b|@\\w{3,}|t\\.me/|telegram', 'i');

/**
 * A stamp burned into the scans (a site, e-mail or channel name of up to 60 characters in a margin of
 * the page, at the same place on two or more pages) is taken out of the pages' lines and its boxes
 * noted in Page.stamps. Returns {text: [PDF pages]} (a Map). @param {any[]} pages
 */
export function burnedStamps(pages) {
  /** @type {[string, [number, number], [any, any][]][]} */
  const groups = []; // [text key, (y, x) as shares of the page, [(page, line)]]
  for (const p of pages) {
    for (const l of p.lines) {
      const t = strip(l.text);
      const margin = Y1(l) <= 0.12 * p.height || Y0(l) >= 0.88 * p.height || X1(l) <= 0.1 * p.width || X0(l) >= 0.9 * p.width;
      if (!(margin && len(t) >= 3 && len(t) <= 60 && STAMP_TEXT.test(t))) continue;
      const key = split(t.toLowerCase()).join(''), pos = [Y0(l) / p.height, X0(l) / p.width];
      const g = groups.find((g) => Math.abs(g[1][0] - pos[0]) <= 0.02 && Math.abs(g[1][1] - pos[1]) <= 0.05
        && new SequenceMatcher(g[0], key).ratio() >= 0.8);
      if (g) g[2].push([p, l]);
      else groups.push([key, /** @type {[number, number]} */ (pos), [[p, l]]]);
    }
  }
  /** @type {Map<string, number[]>} */
  const found = new Map();
  for (const [, , hits] of groups) {
    if (new Set(hits.map(([p]) => p.index)).size < 2) continue;
    for (const [p, l] of hits) {
      p.lines.splice(p.lines.indexOf(l), 1);
      p.stamps.push(l.bbox);
    }
    const text = max(hits.map(([, l]) => strip(l.text)), (s) => len(s));
    const idx = [...new Set(hits.map(([p]) => p.index))].sort((a, b) => a - b);
    found.set(text, [...(found.get(text) ?? []), ...idx]);
  }
  return found;
}

/**
 * Analyze every page. Headers are recognized by a page number or by text repeated on 3+ other pages.
 * Where a header or a page number may sit depends on the scan's margins: the zones are set from where
 * the first and the last line of a usual page of this book lie.
 *
 * INK_OF(page): the page's ink (async). ROLES: the line-role models (`roles.loadModels`, `roles.bundled`)
 * the layout and structure rules consult, or null for the rules alone (PARISAOCR_ROLES=none). MODE:
 * PARISAOCR_ROLES_MODE ("hybrid", or "learned": the note model decides on pages with a rule too).
 * REPORT, a Map, gets "stamps" (`burnedStamps`) and "roles" (which models were used). LABELS: a page
 * labeller's labels (`labels`: {pages, outline, meta}), which then decide the structure of the pages they
 * cover; the line-role models decide the others. REVIEWED: the pages a person corrected
 * (`corrections.labelsFor`): what the person changed, on top of what decides them otherwise. CONFIDENCE:
 * the models also run on labelled pages, without deciding, for the review panel's confidence.
 * @param {any[]} pages @param {{ inkOf: (page: any) => Promise<import('./ink.js').Ink>, roles?: Map<string, import('./roles.js').Forest> | null, mode?: string, report?: Map<string, any>, labels?: any, reviewed?: Map<number, any> | null, confidence?: boolean }} opts
 */
export async function analyzeAll(pages, { inkOf, roles = null, mode = 'hybrid', report, labels = null, reviewed = null, confidence = false, cache = null } = /** @type {any} */ ({})) {
  const found = burnedStamps(pages);
  const have = labels ? covered(pages, labels) : new Set(); // a person's corrections leave the rest to decide
  const allLabelled = have.size > 0 && pages.every((p) => !p.lines.length || have.has(p.index));
  /** @type {Map<any, any>} */
  const facts = new Map();
  let used = null;
  if (roles && (!allLabelled || confidence)) {
    // the models first: they decide the pages without labels; labels then take over the pages they cover. What
    // analyze needs of each page's ink is worked out while the models' features read it
    await annotate(pages, inkOf, roles, { decide: !allLabelled, cache, prefetch: async (p, ink) => {
      const good = goodLines(p)[1];
      facts.set(p, await ink.memo(`facts:${boxesKey(good.map((/** @type {any} */ l) => l.bbox))}`, (m) => inkFacts(p, good, m)));
    } });
    if (!allLabelled) used = describe(roles);
  }
  const labelled = have.size || (reviewed && reviewed.size) ? attach(pages, labels, reviewed) : 0;
  // the labels may change a page's lines (boxes joined back apart, lines added, text corrected): its ink facts anew
  for (const p of pages) if (p.labelled || p.reviewed) facts.delete(p);
  if (labelled) {
    const others = used && !allLabelled ? `; line-role models elsewhere (${used})` : '';
    used = `page labels (${labelled} of ${pages.length} pages)${others}`;
  }
  if (report) { report.set('stamps', found); report.set('roles', used); }
  // quartiles rather than medians: in a short book chapter openings (starting low) can be half the pages
  const full = pages.filter((p) => p.lines.filter((/** @type {any} */ l) => !isNoise(l)).length >= 8);
  const clean = (/** @type {any} */ p) => p.lines.filter((/** @type {any} */ l) => !isNoise(l));
  const first = full.length ? npPercentile(full.map((p) => Math.min(...clean(p).map(Y0)) / p.height), 25) : 0.06;
  const last = full.length ? npPercentile(full.map((p) => Math.max(...clean(p).map(Y1)) / p.height), 75) : 0.92;
  const topZone = first + 0.04, footZone = last - 0.04;
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const p of pages) {
    if (p.lines.length) {
      const top = min(p.lines, Y0);
      if (Y0(top) < topZone * p.height) {
        const k = normHeader(joined(rowOf(p.lines, top)).text);
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }
    }
  }
  const frequent = [...counts].filter(([k, n]) => n >= 4 && len(k) >= 4).map(([k]) => k);
  const headerLike = (/** @type {string} */ text) => {
    const k = normHeader(text);
    return len(k) >= 4 && frequent.some((f) => new SequenceMatcher(k, f).ratio() >= 0.8);
  };
  const layouts = [];
  for (const p of pages) {
    layouts.push(await analyze(p, headerLike, topZone, footZone, facts.get(p) ?? null, inkOf, mode, cache));
    facts.delete(p);
  }
  for (const L of layouts) {
    relayout(L, metrics);
    relayoutHuman(L, metrics);
  }
  const tops = layouts.filter((L) => L.kind === 'text' && L.body.length >= 8).map((L) => L.top);
  const bookTop = tops.length ? npPercentile(tops, 25) : 0.08;
  for (const L of layouts) L.book_top = bookTop;
  return layouts;
}
