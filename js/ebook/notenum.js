// Note numbers and footnote marks re-read from the page image (parisaocr/ebook/notenum.py and the
// reading half of markernum.py).
//
// Footnote numbers are small and raised, and the line reader drops them or some of their digits. For
// every small-type line in the lower part of a page whose text starts without a number, or with one
// of one or two digits, the start of the line is read again with decoding restricted to digits and
// note signs; a number read with good confidence that fits the page's other note numbers is kept
// ({row: number}, the page's part of notenum.json), and `source.load` applies it.
//
// Python reads the candidates of a whole book in one go; here each page is read on its own, right
// after its OCR, while its image is still at hand. The choice is per page in Python too.

import { LEAD_NUMBER, load } from './source.js';
import { WS, len, strip } from './py.js';

export const ALLOWED = '0123456789۰۱۲۳۴۵۶۷۸۹*()-.[]';
const NUMBER = new RegExp(`^[${WS}(\\[]*(\\*{1,3}|[0-9۰-۹]{1,4})`, 'u');
const MIN_CONF = 80.0;

const FA = '۰۱۲۳۴۵۶۷۸۹';
/** Persian digits to ASCII. @param {string} s */
const ascii = (s) => s.replace(/[۰-۹]/gu, (c) => String(FA.indexOf(c)));

const y0 = (/** @type {any} */ l) => l.bbox[1];
const y1 = (/** @type {any} */ l) => l.bbox[3];

/**
 * (line, crop box) for the page's lines that may have lost their note number (notenum.candidates).
 * @param {any} page a source Page @returns {[any, number[]][]}
 */
export function candidates(page) {
  const lines = page.lines.filter((/** @type {any} */ l) => len(l.text) >= 6);
  if (!lines.length) return [];
  const hs = lines.map((/** @type {any} */ l) => y1(l) - y0(l)).sort((a, b) => a - b);
  const med = hs[Math.floor(hs.length / 2)];
  /** @type {[any, number[]][]} */
  const out = [];
  for (const l of lines) {
    const h = y1(l) - y0(l);
    if (h > 0.95 * med || y0(l) < 0.4 * page.height) continue;
    const m = LEAD_NUMBER.exec(strip(l.text));
    if (m && (m[1].startsWith('*') || m[1].length >= 3)) continue;
    const first = m && l.words.length ? l.words[0].bbox : null;
    const [lx0, ly0, lx1, ly1] = l.bbox;
    let box;
    if (l.latin) {
      const inner = first ? first[2] + 0.2 * h : lx0 + 0.8 * h;
      box = [lx0 - 1.2 * h, ly0 - 0.35 * h, inner, ly1 + 0.2 * h];
    } else {
      const inner = first ? first[0] - 0.2 * h : lx1 - 0.8 * h;
      box = [inner, ly0 - 0.35 * h, lx1 + 1.2 * h, ly1 + 0.2 * h];
    }
    box = [Math.max(0, Math.trunc(box[0])), Math.max(0, Math.trunc(box[1])),
      Math.min(page.width, Math.trunc(box[2])), Math.min(page.height, Math.trunc(box[3]))];
    if (box[2] - box[0] > 4 && box[3] - box[1] > 4) out.push([l, box]);
  }
  return out;
}

/**
 * Whether a re-read number fits the page's notes: between the note numbers the lines above and
 * below it start with (notenum.fits). @param {any} page @param {any} line @param {string} num
 */
export function fits(page, line, num) {
  if (num.startsWith('*')) return true;
  const n = parseInt(ascii(num), 10);
  /** @type {[number, number][]} */
  const known = [];
  for (const l of page.lines) {
    if (l === line) continue;
    const m = LEAD_NUMBER.exec(strip(l.text));
    if (m && !m[1].startsWith('*') && y0(l) >= 0.4 * page.height) known.push([y0(l), parseInt(ascii(m[1]), 10)]);
  }
  const above = known.filter(([y]) => y < y0(line)).map(([, k]) => k);
  const below = known.filter(([y]) => y > y0(line)).map(([, k]) => k);
  if (!above.length && !below.length) return false;
  const lo = above.length ? above[above.length - 1] : null, hi = below.length ? below[0] : null;
  if (lo !== null && !(lo < n && n <= lo + 3)) return false;
  if (hi !== null && !(hi - 3 <= n && n < hi)) return false;
  return true;
}

/**
 * The note numbers to keep for one page from the readings of its candidates (notenum.reread's
 * choice): {row: number}, rows as strings.
 * @param {any} page @param {[any, number[]][]} jobs `candidates(page)`
 * @param {{ text: string, conf: number }[][][]} results the reader's lines of words for each job
 */
export function choose(page, jobs, results) {
  const used = new Set();
  for (const x of page.lines) {
    const m = LEAD_NUMBER.exec(strip(x.text));
    if (m) used.add(ascii(m[1]));
  }
  const order = jobs.map((_, i) => i).sort((a, b) => y0(jobs[a][0]) - y0(jobs[b][0]) || a - b);
  /** @type {Record<string, string>} */
  const found = {};
  for (const i of order) {
    const l = jobs[i][0];
    const flat = results[i].flat();
    const got = strip(flat.map((w) => w.text).join(' '));
    const m = NUMBER.exec(got);
    if (!m || !flat.length || Math.min(...flat.map((w) => w.conf)) < MIN_CONF) continue;
    const num = m[1];
    const text = strip(l.text);
    const lead = LEAD_NUMBER.exec(text);
    if (len(num) > 1 && ascii(num).startsWith('0')) continue; // a period read as a Persian zero
    if (/[0-9]/u.test(num) && /[۰-۹]/u.test(num)) continue; // Latin and Persian digits mixed
    if (lead && ascii(num) === ascii(lead[1]) + '0' && text.slice(lead[0].length, lead[0].length + 1) === '.') continue;
    if (!num.startsWith('*') && ascii(l.text).includes(ascii(num))) continue; // digits already read in the line
    if (lead !== null && !(num !== lead[1] && ascii(num).startsWith(ascii(lead[1])) && len(num) > len(lead[1]))) continue;
    if (!fits(page, l, num) || (!num.startsWith('*') && used.has(ascii(num)))) continue;
    used.add(ascii(num));
    found[String(l.row)] = num;
  }
  return found;
}

/**
 * Re-read one page's note numbers: {row: number}.
 * @param {import('./source.js').SourcePage} source the page as the reader gave it (records, size)
 * @param {(boxes: number[][]) => Promise<{ text: string, conf: number }[][][]>} read reads crops of
 *   the page image (x0, y0, x1, y1) with decoding restricted to ALLOWED
 */
export async function rereadPage(source, read) {
  const [page] = load([source], { noteNumbers: false });
  const jobs = candidates(page);
  if (!jobs.length) return {};
  return choose(page, jobs, await read(jobs.map(([, box]) => box)));
}

const RUN = /[0-9]+|[۰-۹]+/gu;
const MARK_CONF = 50.0;

/**
 * The digits a mark's words carry (markernum._number): one run of at most three digits read with
 * confidence, not starting with 0, in Persian digits; else null.
 * @param {{ text: string, conf: number }[]} words
 */
export function markNumber(words) {
  if (!words.length) return null;
  const runs = words.map((w) => w.text).join('').match(RUN) ?? [];
  if (runs.length !== 1 || runs[0].length > 3 || Math.min(...words.map((w) => w.conf)) < MARK_CONF) return null;
  const d = runs[0].replace(/[0-9]/gu, (c) => FA[Number(c)]);
  return d.length > 1 && d.startsWith('۰') ? null : d;
}
