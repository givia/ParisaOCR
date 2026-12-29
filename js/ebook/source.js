// The OCR's pages as the converter's Page and Line objects (parisaocr/ebook/source.py).
//
// Python reads them from the OCR folder (jsonl/p-NNN.jsonl, the page images' sizes, notenum.json);
// here they come in memory: per page its index, id, size and the JSONL records the reader produced,
// plus the note numbers re-read from the images (notenum.json's data). Reading files is the
// caller's (web/test/ebook/stages/source.mjs in Node).
//
// Lines that are mostly Latin letters are marked `latin`: they are typeset left to right, and are
// not searched for note markers or verse.

import { make } from './graph.js';
import { strip, len } from './py.js';
import { latinRatio } from './textutil.js';

/** @param {string} text @param {[number, number, number, number]} bbox @param {number} conf */
export const word = (text, bbox, conf) => make('Word', { text, bbox, conf });

/**
 * A Line with the dataclass fields in Python's order and defaults.
 * @param {string} text @param {number[]} bbox x0, y0, x1, y1 on the page image @param {number} conf
 * @param {any[]} words @param {{ column?: number, latin?: boolean, split?: number | null, row?: number }} [opts]
 */
export function line(text, bbox, conf, words, { column = 0, latin = false, split = null, row = -1 } = {}) {
  return make('Line', { text, bbox, conf, words, column, latin, split, row });
}

/**
 * A Page. IMAGE is the page image's path in Python; the browser has none (null).
 * @param {number} index 1-based position in the PDF @param {string} id @param {string | null} image
 * @param {number} width @param {number} height @param {any[]} [lines]
 */
export function page(index, id, image, width, height, lines = []) {
  // stamps: boxes of a stamp burned into the scan, taken out of `lines`;
  // labelled: a page labeller's labels are on its lines (`labels.attach`)
  return make('Page', { index, id, image, width, height, lines, stamps: [], labelled: false });
}

const LATIN_G = /[A-Za-z]/gu;

/** @param {string} text */
export const isLatin = (text) => (text.match(LATIN_G) ?? []).length >= 3 && latinRatio(text) >= 0.5;

export const NUMBER_BOX = /^[(\[«]?(?:\*{1,3}|[0-9۰-۹]{1,4})[)\].\-–:]?$/u;
export const LEAD_NUMBER = /^[(\[«]?([0-9۰-۹]{1,4}|\*{1,3})/u;

/**
 * A note number the detector boxed on its own (a raised "۱۷" or "*" set apart from its line) is
 * joined to the start of the small-type line it stands beside: right of a right-to-left line, left
 * of a left-to-right one, on its height. Not on a page of number boxes (contents with the page
 * numbers boxed apart, tables).
 * @param {any[]} lines
 */
export function joinNumberBoxes(lines) {
  const used = new Set();
  // a box read with low confidence is a speck the layout drops as noise (conf < 50), not a note number
  const nums = lines.filter((l) => NUMBER_BOX.test(strip(l.text)) && /[0-9۰-۹*]/u.test(l.text) && l.conf >= 50);
  if (nums.length >= 5 && nums.length >= 0.25 * lines.length) {
    return lines; // a page of number boxes is a contents page or a table: its numbers are page numbers, not notes'
  }
  const hs = lines.filter((l) => len(l.text) >= 6).map((l) => l.bbox[3] - l.bbox[1]).sort((a, b) => a - b);
  const med = hs.length ? hs[Math.floor(hs.length / 2)] : 0;
  for (const n of nums) {
    const [nx0, ny0, nx1, ny1] = n.bbox;
    let best = null, gapBest = null;
    for (const l of lines) {
      if (l === n || used.has(l) || NUMBER_BOX.test(strip(l.text)) || len(l.text) < 6) continue;
      const [lx0, ly0, lx1, ly1] = l.bbox;
      const h = ly1 - ly0;
      if (med && h > 0.97 * med) continue; // notes are set in small type; a body-size line beside a number is something else
      if (Math.min(ny1, ly1) - Math.max(ny0, ly0) < 0.4 * (ny1 - ny0) || ny1 - ny0 > 1.15 * h) continue;
      const gap = !l.latin ? nx0 - lx1 : lx0 - nx1;
      if (-0.3 * h <= gap && gap <= 1.2 * h && (gapBest === null || gap < gapBest)) {
        best = l;
        gapBest = gap;
      }
    }
    if (best !== null) {
      used.add(best);
      // labels.attach may undo the join (dataclasses.replace(n): a new Line, the same words list)
      const copy = line(n.text, n.bbox, n.conf, n.words, { column: n.column, latin: n.latin, split: n.split, row: n.row });
      best.unjoined = [best.text, [...best.words], best.bbox, copy];
      best.text = `${strip(n.text)} ${best.text}`;
      best.words = [word(strip(n.text), n.bbox, n.conf), ...best.words];
      const [bx0, by0, bx1, by1] = best.bbox;
      best.bbox = [Math.min(bx0, nx0), Math.min(by0, ny0), Math.max(bx1, nx1), Math.max(by1, ny1)];
      best.joined = [...(best.joined ?? []), n.row]; // labels made on the rows as read refer to it
      n.text = '';
    }
  }
  return lines.filter((l) => l.text);
}

/**
 * Note numbers re-read from the image (notenum.py; {row: number}, rows as strings): put at the start
 * of a line that has none, or in place of a leading number they extend (the line reader kept "10" of
 * a raised "106").
 * @param {any[]} lines @param {Record<string, string>} found
 */
export function applyNoteNumbers(lines, found) {
  for (const l of lines) {
    const num = found[String(l.row)];
    if (!num) continue;
    const t = strip(l.text);
    const m = LEAD_NUMBER.exec(t);
    if (m === null) l.text = `${num} ${l.text}`;
    else if (m[1] !== num && num.startsWith(m[1])) l.text = num + t.slice(m[0].length);
  }
}

export const NOTENUM_VERSION = 2; // of notenum.json (notenum.py); an older file is read again, not used

/** Whether NOTENUM (notenum.json's data, or null) holds note numbers re-read by the current notenum. @param {any} notenum */
export const notenumCurrent = (notenum) => notenum != null && typeof notenum === 'object' && notenum.version === NOTENUM_VERSION;

/**
 * The OCR rows of one page as read: {row: {text, bbox, conf, words}}, empty rows left out (a Map).
 * @param {any[]} records the page's JSONL records (blank lines of the file left out)
 */
export function rows(records) {
  const out = new Map();
  records.forEach((row, k) => {
    if (strip(row.text)) {
      out.set(k, {
        text: strip(row.text), bbox: [...row.bbox], conf: row.conf,
        words: row.words.map((/** @type {any} */ w) => ({ text: w.text, bbox: [...w.bbox], conf: w.conf })),
      });
    }
  });
  return out;
}

/**
 * @typedef {{ index: number, id: string, width: number, height: number, records: any[] | null,
 *   image?: string | null }} SourcePage
 * One page of the OCR: records are its JSONL objects in file order (blank lines of the file left
 * out; null or [] when the page has no JSONL); image is a path only in Node (Python's Page.image).
 */

/**
 * The pages as Page objects, in the given order (Python: the page images sorted by name).
 * @param {SourcePage[]} pages
 * @param {{ notenum?: any, noteNumbers?: boolean, lineRepair?: boolean }} [opts]
 *   notenum: notenum.json's data; lineRepair false: the OCR lines as read (PARISAOCR_LINE_REPAIR=0)
 */
export function load(pages, { notenum = null, noteNumbers = true, lineRepair = true } = {}) {
  /** @type {Record<string, Record<string, string>>} */
  let found = {};
  if (noteNumbers && notenumCurrent(notenum)) found = notenum.pages ?? {};
  const out = [];
  for (const p of pages) {
    let lines = [];
    (p.records ?? []).forEach((row, k) => {
      const text = strip(row.text);
      if (!text) return;
      const words = row.words.map((/** @type {any} */ x) => word(x.text, [...x.bbox], x.conf));
      lines.push(line(text, [...row.bbox], row.conf, words, { column: row.column, latin: isLatin(text), row: k }));
    });
    if (lineRepair) {
      lines = joinNumberBoxes(lines);
      const f = found[String(p.index)];
      if (f && Object.keys(f).length) applyNoteNumbers(lines, f);
    }
    out.push(page(p.index, p.id, p.image ?? null, p.width, p.height, lines));
  }
  if (!out.length) throw new Error('parisaocr: no pages');
  return out;
}
