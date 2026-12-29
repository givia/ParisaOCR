// Second look at a page once its layout is known: stacked fractions, footnote markers, verse lines
// (parisaocr/ebook/refine.py).

import { make } from './graph.js';
import { hemistichGap } from './hemistich.js';
import { addMarkers } from './markers.js';
import { inkOfPage } from './inkcache.js';
import { split } from './py.js';
import { DIGITS, isDigits } from './textutil.js';

const x0 = (/** @type {any} */ l) => l.bbox[0], y0 = (/** @type {any} */ l) => l.bbox[1];
const x1 = (/** @type {any} */ l) => l.bbox[2], y1 = (/** @type {any} */ l) => l.bbox[3];
const h = (/** @type {any} */ l) => l.bbox[3] - l.bbox[1], w = (/** @type {any} */ l) => l.bbox[2] - l.bbox[0];
const yc = (/** @type {any} */ l) => (l.bbox[1] + l.bbox[3]) / 2;
/** Layout.width @param {any} L */
const layoutWidth = (L) => Math.max(1.0, L.right - L.left);

/** source.Word @param {string} text @param {number[]} bbox @param {number} conf */
const word = (text, bbox, conf) => make('Word', { text, bbox, conf });
/** source.Line with its defaults @param {string} text @param {number[]} bbox @param {number} conf @param {any[]} words */
const line = (text, bbox, conf, words) => make('Line', { text, bbox, conf, words, column: 0, latin: false, split: null, row: -1 });

/** @param {string} num @param {string} den @param {number[]} bbox @param {number} conf */
function fraction(num, den, bbox, conf) {
  const text = `${num}/${den}`;
  return line(text, bbox, conf, [word(text, bbox, conf)]);
}

// re.match(rf"([{DIGITS}]+)\u200c?(.*)$"): Python's `.` takes all but "\n", its `$` may stand before a final "\n"
const LEAD_DIGITS = new RegExp(`^([${DIGITS}]+)\\u200c?([^\\n]*)\\n?$`, 'u');

/**
 * Stacked fractions (⅔ set as a small ۲ over a small ۳) come out of the OCR as tiny digit lines, and
 * split the text line around them. The digits are paired into one "۲/۳" line placed where they stood;
 * `structure` joins the pieces of the row back together. Returns the number of fractions found.
 * @param {any} L
 */
export function joinFractions(L) {
  const small = L.body.filter((/** @type {any} */ l) => isDigits(l.text) && [...l.text].length <= 3 && h(l) < 0.7 * L.lh);
  let found = 0;
  const bySmallY = small.map((l, i) => [l, i]).sort((p, q) => (y0(p[0]) - y0(q[0])) || (p[1] - q[1])).map((p) => p[0]);
  for (const a of bySmallY) {
    if (!L.body.includes(a)) continue;
    for (const b of small) {
      if (b === a || !L.body.includes(b)) continue;
      const overlap = Math.min(x1(a), x1(b)) - Math.max(x0(a), x0(b));
      if (y0(b) > yc(a) && y0(b) - y1(a) < 0.5 * L.lh && overlap > 0.4 * Math.min(w(a), w(b))) {
        const box = [Math.min(x0(a), x0(b)), y0(a), Math.max(x1(a), x1(b)), y1(b)];
        const frac = fraction(a.text, b.text, box, Math.min(a.conf, b.conf));
        frac.parts = [a, b]; // its OCR lines (the review panel shows them with the fraction's role)
        L.body = [...L.body.filter((/** @type {any} */ l) => l !== a && l !== b), frac];
        found++;
        break;
      }
    }
  }
  // a denominator whose numerator the recognizer joined to the words beside it ("۱‌آن را در بر")
  for (const d of small.filter((/** @type {any} */ l) => L.body.includes(l))) {
    for (const host of L.body) {
      if (host === d || !host.words.length || !(y0(host) < y0(d) && y0(d) < y1(host) + 0.3 * L.lh)) continue;
      const words = host.words.map((/** @type {any} */ wd, /** @type {number} */ i) => [wd, i])
        .sort((/** @type {any} */ p, /** @type {any} */ q) => (q[0].bbox[2] - p[0].bbox[2]) || (p[1] - q[1]))
        .map((/** @type {any} */ p) => p[0]);
      const m = LEAD_DIGITS.exec(words[0].text);
      if (Math.abs(x1(host) - x1(d)) < h(host) && m && m[2]) {
        words[0].text = m[2];
        host.words = words;
        host.text = host.forced_fields?.has('x') ? host.text.replace(LEAD_DIGITS, '$2') // as a person typed it
          : words.map((/** @type {any} */ wd) => wd.text).join(' ');
        host.bbox = [x0(host), y0(host), Math.min(x1(host), x0(d)), y1(host)]; // the numerator is no longer part of it
        L.body = [...L.body.filter((/** @type {any} */ l) => l !== d),
          fraction(m[1], d.text, [x0(d), y0(host), Math.max(x1(d), x1(host)), y1(d)], Math.min(d.conf, host.conf))];
        found++;
        break;
      }
    }
  }
  return found;
}

/**
 * Returns the number of footnote markers found in the image.
 * @param {any} layout @param {(page: any) => Promise<import('./ink.js').Ink>} loadInk the page's ink
 * @param {{ readMarks?: import('./markers.js').ReadMarks | null, cache?: import('./inkcache.js').InkCache | null }} [opts]
 *   the re-reading of marks (`markers`); CACHE keeps what is read of the ink for the next build (`inkcache`)
 */
export async function refine(layout, loadInk, { readMarks = null, cache = null } = {}) {
  const L = layout;
  if (L.kind !== 'text' || !L.body.length) return 0;
  joinFractions(L);
  const ink = inkOfPage(L.page, loadInk, cache);
  const added = await addMarkers(L, ink, readMarks);
  for (const l of L.body) {
    if (!l.latin && split(l.text).length >= 4) { // two hemistichs of two words or more
      const width = layoutWidth(L);
      l.split = await ink.memo(`gap:${l.bbox.join(',')}:${width}`, (/** @type {any} */ m) => hemistichGap(m, l, width));
    }
  }
  return added;
}
