// Footnote markers the recognizer did not read (parisaocr/ebook/markers.py).
//
// Note markers are small raised digits. ParisaOCR reads some of them glued to the word before
// ("آمد.۲"), boxes some as a line of their own (a 15 px "۶"), and drops the rest. The dropped ones are
// found in the page ink: a connected component of the size of a small digit, at the top of a text
// line, with no ink under it down to the baseline (dots and marks above letters have the letter
// beneath them). A found marker is written into the line's text after the word it follows, as `MARK`
// for a marker whose digits are unknown, or as its digits for a marker line; `structure` numbers the
// unknown ones in order.
//
// A mark where the line has no number of the page's notes is also read on its own (`markernum`:
// cropped to its own height, so its digits are scaled up). A number one of the page's notes has then
// stands for the marker: in place of a number the line reader got wrong there, or of a raised number
// read apart; in place of an unread marker, as one character (`rereadMark`) that `structure` links to
// the note of its number or else takes as an unread mark. Lines with a labeller's or a person's markers
// keep theirs.
//
// The re-reading itself is the caller's (`ReadMarks`): in the browser the page's reader, in the tests
// the readings Python kept in OCR_DIR/markernum.json. Without one, no mark is re-read (Python with
// PARISAOCR_MARKERNUM=0).

import { WS, strip } from './py.js';
import { RULES } from './rules.js';
import { DIGITS, isDigits, toInt } from './textutil.js';

export const MARK = '\ue000';
export const REREAD_BASE = 0xe100; // chr(REREAD_BASE + n): a marker read on its own as number n (1 to 999), one character

/**
 * A mark to read on its own: KEY (`markernumKey`) and BOX, the crop (x0, y0, x1, y1) of the page image.
 * @typedef {{ key: string, box: number[] }} MarkJob
 * The re-reading of marks: their digits (Persian) or null, by key, for JOBS on PAGE (Python's
 * markernum.read). A key it leaves out counts as not read.
 * @typedef {(page: any, jobs: MarkJob[]) => Promise<Map<string, string | null> | Record<string, string | null>>} ReadMarks
 */

/** The one character that stands for a marker read on its own as DIGITS (never shown). @param {string} digits */
export function rereadMark(digits) {
  const n = toInt(digits);
  if (n === null) throw new TypeError(`rereadMark: not a number: ${digits}`); // Python: 0 < None raises
  return n > 0 && n < 1000 ? String.fromCharCode(REREAD_BASE + n) : MARK;
}

/** The number a `rereadMark` character stands for, or null. @param {string} ch */
export function rereadNumber(ch) {
  const n = [...ch].length === 1 ? /** @type {number} */ (ch.codePointAt(0)) - REREAD_BASE : 0;
  return n > 0 && n < 1000 ? n : null;
}

// Python's `$` (no MULTILINE): the end, or before a newline that ends the text
const END = '(?=\\n?$)';
const READ = new RegExp(`[${DIGITS}${MARK}*][.،؛:»)\\]]*${END}`, 'u'); // a word that ends in a marker already
const QUOTE_MARK = new RegExp(`(?<=[\\u0600-\\u06FF])['‘’\`]+(?=[.،؛:»)]*${END})`, 'u'); // a raised "۱" read as an apostrophe
const BARE = new RegExp(`[^\\p{L}]+`, 'gu'); // all but letters
const TRAILING = new RegExp(`([${DIGITS}]+)[.،؛:»)\\]]*${END}`, 'u'); // the number a word ends in
const GLUED = new RegExp(`(?<=[^${WS}${DIGITS}/\\-(])([${DIGITS}]{1,3})(?=[${WS}.،؛:!?؟»«)\\]\\u200c]|${END})`, 'gu'); // a marker read in the text
const LEAD_NUMBER = /^[(\[«]?([0-9۰-۹]{1,4}|\*{1,3})/u; // source.LEAD_NUMBER

// a line's box (source.Line's properties)
const x0 = (/** @type {any} */ l) => l.bbox[0], y0 = (/** @type {any} */ l) => l.bbox[1];
const x1 = (/** @type {any} */ l) => l.bbox[2], y1 = (/** @type {any} */ l) => l.bbox[3];
const h = (/** @type {any} */ l) => l.bbox[3] - l.bbox[1], w = (/** @type {any} */ l) => l.bbox[2] - l.bbox[0];
const yc = (/** @type {any} */ l) => (l.bbox[1] + l.bbox[3]) / 2;

/** The line's words right to left (sorted by -x1, stable). @param {any} line @returns {any[]} */
function rtlWords(line) {
  return line.words.map((/** @type {any} */ wd, /** @type {number} */ i) => [wd, i])
    .sort((/** @type {any} */ a, /** @type {any} */ b) => (b[0].bbox[2] - a[0].bbox[2]) || (a[1] - b[1]))
    .map((/** @type {any} */ p) => p[0]);
}

/** @param {any[]} words @param {number} x */
function wordAt(words, x) {
  for (let k = 0; k < words.length; k++) if (words[k].bbox[0] <= x && x <= words[k].bbox[2]) return k;
  let right = -1;
  for (let k = 0; k < words.length; k++) if (words[k].bbox[0] > x) right = k;
  return right >= 0 ? right : words.length - 1;
}

/** The index of a raised number read as a word of its own next to word K (at most 2 digits), or null. @param {any[]} words @param {number} k */
function loose(words, k) {
  for (const j of [k, k + 1, k - 1]) {
    const t = j > 0 && j < words.length ? strip(words[j].text, '.،؛:') : '';
    if (j > 0 && j < words.length && isDigits(t) && [...t].length <= 2) return j;
  }
  return null;
}

/** The number the line has where the mark at X is (a raised number read apart, or the end of the word), or null. @param {any} line @param {number} x */
function numberAt(line, x) {
  const words = rtlWords(line);
  if (!words.length) return null;
  const k = wordAt(words, x);
  const j = loose(words, k);
  if (j !== null) return toInt(strip(words[j].text, '.،؛:'));
  const m = TRAILING.exec(words[k].text);
  return m ? toInt(m[1]) : null;
}

/** s.replace(old, new, 1) @param {string} s @param {string} a @param {string} b */
function replaceOnce(s, a, b) {
  const i = s.indexOf(a);
  return i < 0 ? s : s.slice(0, i) + b + s.slice(i + a.length);
}

/**
 * The mark at x written into a line whose text a person typed: their text stays, with PUT after the word they typed
 * where the OCR has the one the mark stands over, unless they typed a marker there themselves. Not sure which word that
 * is: the text stays as it is (the note is then an open issue).
 * @param {any} line @param {number} x @param {string} put
 */
function insertTyped(line, x, put) {
  const ff = line.forced_fields;
  if (ff.has('m') || ff.has('a')) return; // they set its markers too
  const words = rtlWords(line);
  if (!words.length) return;
  const word = words[wordAt(words, x)], at = line.words.indexOf(word);
  const typed = line.text.split(' ');
  const bare = (/** @type {string} */ t) => t.replace(BARE, '');
  let k = typed.length === line.words.length ? at : -1;
  if (k < 0 && bare(word.text)) {
    const same = typed.flatMap((/** @type {string} */ t, /** @type {number} */ i) => (bare(t) === bare(word.text) ? [i] : []));
    if (same.length === 1) k = same[0];
  }
  if (k < 0 || typed.slice(Math.max(0, k - 1), k + 2).some((/** @type {string} */ t) => READ.test(t))) return;
  typed[k] += put;
  line.text = typed.join(' ');
}

/**
 * Put a marker found at x after the word it follows (the word it sits over, or the nearest to its right).
 * A raised digit the recognizer read as a word of its own next to the mark is the marker, and is joined to
 * the word before it. REREAD: the mark's number read on its own, one of the page's NOTES: it takes the place
 * of a number there that is not one of them, or of the unread marker.
 * @param {any} line @param {number} x @param {string} mark @param {string | null} [reread] @param {Set<number | null>} [notes]
 */
export function insert(line, x, mark, reread = null, notes = new Set()) {
  if (line.forced_fields?.has('x')) { insertTyped(line, x, reread ? rereadMark(reread) : mark); return; }
  const words = rtlWords(line);
  if (!words.length) return;
  const k = wordAt(words, x);
  const j = loose(words, k);
  if (j !== null) {
    const t = strip(words[j].text, '.،؛:');
    if (reread && !notes.has(toInt(t))) words[j].text = replaceOnce(words[j].text, t, reread);
    words[j - 1].text += words[j].text;
    words.splice(j, 1);
  } else {
    const wd = words[k];
    if (READ.test(wd.text)) {
      const m = TRAILING.exec(wd.text);
      if (!(reread && m && !notes.has(toInt(m[1])))) return; // the recognizer read this marker already
      wd.text = wd.text.slice(0, m.index) + reread + wd.text.slice(m.index + m[1].length);
    } else {
      const m = QUOTE_MARK.exec(wd.text);
      const put = reread ? rereadMark(reread) : mark;
      wd.text = m ? wd.text.slice(0, m.index) + put + wd.text.slice(m.index + m[0].length) : wd.text + put;
    }
  }
  // the words in the order they are read: right to left by their places would turn round a run of Latin words
  const read = RULES.order ? line.words.filter((/** @type {any} */ wd) => words.includes(wd)) : words;
  line.words = words;
  line.text = read.map((/** @type {any} */ wd) => wd.text).join(' ');
}

/** The Persian baseline: the densest row of the line's box. @param {import('./ink.js').Ink} mask @param {any} line */
function baseline(mask, line) {
  const rows = mask.rowSums(x0(line), y0(line), x1(line), y1(line));
  const cols = mask.colSums(x0(line), y0(line), x1(line), y0(line)).length; // the box's width, as numpy slices it
  if (!rows.length || !cols) return y1(line);
  let best = 0;
  for (let i = 1; i < rows.length; i++) if (rows[i] > rows[best]) best = i;
  return y0(line) + best;
}

/**
 * The connected components of a box of the ink (scipy.ndimage.label with a 3x3 structure, then
 * find_objects), in label order (raster order of their first pixel): box (y0, y1, x0, x1, ends
 * exclusive, in the box) and pixel count.
 * @param {import('./ink.js').Ink} strip @returns {{ y0: number, y1: number, x0: number, x1: number, n: number }[]}
 */
export function components(strip) {
  const W = strip.width, H = strip.height, lab = new Int32Array(W * H);
  const out = [];
  const stack = [];
  for (let start = 0; start < W * H; start++) {
    if (!strip.data[start] || lab[start]) continue;
    const id = out.length + 1;
    const c = { y0: H, y1: 0, x0: W, x1: 0, n: 0 };
    lab[start] = id;
    stack.push(start);
    while (stack.length) {
      const p = /** @type {number} */ (stack.pop());
      const py = Math.floor(p / W), px = p - py * W;
      c.n++;
      if (py < c.y0) c.y0 = py;
      if (py + 1 > c.y1) c.y1 = py + 1;
      if (px < c.x0) c.x0 = px;
      if (px + 1 > c.x1) c.x1 = px + 1;
      for (let dy = -1; dy <= 1; dy++) {
        const qy = py + dy;
        if (qy < 0 || qy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const qx = px + dx;
          if (qx < 0 || qx >= W) continue;
          const q = qy * W + qx;
          if (strip.data[q] && !lab[q]) { lab[q] = id; stack.push(q); }
        }
      }
    }
    out.push(c);
  }
  return out;
}

/** Python's mask[y0:y1, x0:x1].any() @param {import('./ink.js').Ink} mask @param {number} a0 @param {number} b0 @param {number} a1 @param {number} b1 */
function anyInk(mask, a0, b0, a1, b1) {
  for (const s of mask.rowSums(a0, b0, a1, b1)) if (s) return true;
  return false;
}

/**
 * (x0, x1, x centre, y centre) of the raised digit-sized marks at the top of LINE with nothing under them,
 * the lines around it not yet considered.
 * @param {import('./ink.js').Ink} mask @param {any} line @returns {number[][]}
 */
function raised(mask, line) {
  const lh = h(line);
  const H = mask.height, W = mask.width;
  const X0 = Math.max(0, x0(line) - lh), X1 = Math.min(W, x1(line) + 4);
  const Y0 = Math.max(0, Math.trunc(y0(line) - 0.5 * lh)), Y1 = Math.min(H, y1(line) + 2);
  if (w(line) <= 0 || lh <= 0) return [];
  const base = baseline(mask, line);
  const strip = mask.crop(X0, Y0, X1, Y1);
  const found = [];
  for (const c of components(strip)) {
    const cy0 = c.y0 + Y0, cy1 = c.y1 + Y0, cx0 = c.x0 + X0, cx1 = c.x1 + X0;
    const ch = cy1 - cy0, cw = cx1 - cx0;
    if (!(0.2 * lh <= ch && ch <= 0.6 * lh && cw <= 0.5 * lh && c.n >= 10)) continue;
    const cyc = (cy0 + cy1) / 2, cxc = (cx0 + cx1) / 2;
    if (cy1 > base - 0.15 * lh || !(y0(line) - 0.3 * lh <= cyc && cyc <= y0(line) + 0.5 * lh)) continue;
    if (anyInk(mask, Math.max(0, cx0 - 1), cy1 + 1, cx1 + 1, Math.trunc(base + 0.2 * lh))) continue; // a dot or a stroke over a letter
    found.push([cx0, cx1, cxc, cyc]);
  }
  return found;
}

/**
 * (x0, x1, y centre) of each raised digit-sized mark at the top of LINE with nothing under it, the digits
 * of one marker ("۱۲") together. MASK: the page's ink.
 * MARKS: `raised(mask, line)`, if already known.
 * @param {import('./ink.js').Ink | null} mask @param {any} line @param {any[]} others @param {number[][]} [marks] @returns {number[][]}
 */
export function raisedGroups(mask, line, others, marks = raised(mask, line)) {
  // the ink of the line above or below is not a mark of this line
  const found = marks
    .filter(([, , xc, y]) => !others.some((o) => x0(o) <= xc && xc <= x1(o) && y0(o) <= y && y <= y1(o)))
    .map(([a, b, , y]) => [a, b, y])
    .sort((p, q) => (p[0] - q[0]) || (p[1] - q[1]) || (p[2] - q[2]));
  // digits of one marker ("۱۲") are neighbouring components
  /** @type {[number, number, number[]][]} */
  const groups = [];
  for (const [a, b, y] of found) {
    const last = groups[groups.length - 1];
    if (last && a - last[1] < 0.3 * h(line)) {
      last[1] = Math.max(last[1], b);
      last[2].push(y);
    } else groups.push([a, b, [y]]);
  }
  return groups.map(([a, b, ys]) => [a, b, ys.reduce((t, v) => t + v, 0) / ys.length]);
}

/** A mark's key: the page, the line's box, the crop's sides (markernum.key). @param {any} page @param {any} line @param {number[]} box */
export function markernumKey(page, line, box) {
  return `${page.index}:${line.bbox.map((/** @type {number} */ v) => String(Math.trunc(v))).join(',')}:${box[0]}:${box[2]}`;
}

/**
 * [{index in MARKS: digits}, the page's note numbers]: the marks where the line has no number of the
 * page's notes, read on their own (READMARKS), where that reading is one of the page's note numbers and
 * not a marker the line reader read elsewhere on the page.
 * @param {any} L @param {[any, number[]][]} marks @param {ReadMarks | null} readMarks
 * @returns {Promise<[Map<number, string>, Set<number | null>]>}
 */
async function reread(L, marks, readMarks) {
  /** @type {Set<number | null>} */
  const notes = new Set();
  for (const l of L.notes) {
    const m = LEAD_NUMBER.exec(strip(l.text));
    if (m && !m[1].startsWith('*')) notes.add(toInt(m[1]));
  }
  if (!notes.size || !readMarks || L.page.labelled) return [new Map(), notes];
  /** @type {[number, string, number[]][]} */
  const jobs = [];
  marks.forEach(([line, [mx0, mx1, myc]], i) => {
    const ff = line.forced_fields;
    if (line.markers?.length || (ff && (ff.has('m') || ff.has('a')))) return; // a labeller's or a person's markers decide this line
    if (notes.has(numberAt(line, (mx0 + mx1) / 2))) return; // the line reader has the marker's number
    const lh = h(line);
    const box = [Math.max(0, Math.trunc(mx0 - 0.2 * lh)), Math.max(0, Math.trunc(myc - 0.35 * lh)),
      Math.min(L.page.width, Math.trunc(mx1 + 0.2 * lh)), Math.min(L.page.height, Math.trunc(myc + 0.35 * lh))];
    jobs.push([i, markernumKey(L.page, line, box), box]);
  });
  if (!jobs.length) return [new Map(), notes];
  let got;
  try {
    got = await readMarks(L.page, jobs.map(([, key, box]) => ({ key, box })));
  } catch (e) { // a help, not a step the book needs
    console.warn(`markers not re-read (${e})`);
    return [new Map(), notes];
  }
  const get = (/** @type {string} */ k) => (got instanceof Map ? got.get(k) : got[k]) ?? null;
  const read = new Set();
  for (const l of L.body) for (const m of l.text.matchAll(GLUED)) read.add(toInt(m[1]));
  /** @type {Map<number, string>} */
  const out = new Map();
  for (const [i, k] of jobs) {
    const d = get(k);
    if (d && notes.has(toInt(d)) && !read.has(toInt(d))) out.set(i, d);
  }
  return [out, notes];
}

/**
 * Write the markers on a page with footnotes into its body lines. Returns how many were added.
 * @param {any} L a layout @param {any} mask the page's ink, or `inkcache.inkOfPage`'s accessor of it @param {ReadMarks | null} [readMarks]
 */
export async function addMarkers(L, mask, readMarks = null) {
  if (L.kind !== 'text' || !L.notes.length || !L.body.length) return 0;
  let added = 0;
  // marker lines: a raised number boxed on its own, joined to the text line it sits on: a low one of up to 2
  // digits, or the very marker the page labeller saw there (up to 3 digits). Not 3-digit numbers on the rules'
  // word alone: glued to line ends they make a text page look like a contents page
  const markerLine = (/** @type {any} */ l) => {
    const t = strip(l.text);
    if (!isDigits(t) || [...t].length > 3) return false;
    const m = l.markers;
    return (Array.isArray(m) && m.length === 1 && m[0] === toInt(t)) || ([...t].length <= 2 && h(l) < 0.6 * L.lh);
  };
  const small = L.body.filter(markerLine);
  for (const s of small) {
    const host = L.body.filter((/** @type {any} */ l) => l !== s && y0(l) - 0.5 * h(l) <= yc(s) && yc(s) <= y0(l) + 0.5 * h(l)
      && x0(l) - h(l) <= x0(s) && x0(s) <= x1(l));
    if (host.length) {
      insert(host[0], (x0(s) + x1(s)) / 2, strip(s.text));
      const first = (host[0].parts?.length ? host[0].parts : [host[0]])[0]; // an OCR line of the page: the review panel
      first.marker_rows = [...(first.marker_rows ?? []), s.row]; // shows the number with it
      if (s.markers?.length) { // the labeller's marker moves with it
        const hm = host[0].markers?.length ? host[0].markers : [];
        host[0].markers = [...hm, ...s.markers.filter((/** @type {number} */ k) => !hm.includes(k))];
      }
      L.body.splice(L.body.indexOf(s), 1);
      added++;
    }
  }
  const lines = L.header != null ? [...L.body, L.header] : L.body;
  /** @type {[any, number[]][]} */
  const marks = [];
  for (const line of L.body) {
    if (line.latin) continue;
    const others = lines.filter((/** @type {any} */ o) => o !== line);
    const found = typeof mask?.memo === 'function' // a page's ink as `inkcache.inkOfPage` gives it: the marks may be kept
      ? await mask.memo(`raised:${line.bbox.join(',')}`, (/** @type {any} */ m) => raised(m, line)) : raised(mask, line);
    for (const g of raisedGroups(null, line, others, found)) marks.push([line, g]);
  }
  const [reads, notes] = marks.length ? await reread(L, marks, readMarks) : [new Map(), new Set()];
  marks.forEach(([line, [mx0, mx1]], i) => {
    const before = line.text;
    insert(line, (mx0 + mx1) / 2, MARK, reads.get(i) ?? null, notes);
    if (line.text !== before) added++;
  });
  return added;
}
