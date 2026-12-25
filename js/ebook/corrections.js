// A person's corrections of a converted book, made on the review panel (parisaocr/ebook/corrections.py): what the
// converter needs of them (`load`, `labelsFor`, `applyPages`). Editing them (edit_page, edit_book, undo) is the panel's.
//
// A page the person changed is kept whole, as page labels in the page labeller's format (`labels`): the converter's
// decision for every OCR line when the person first changed the page, with the person's changes on top (their fields
// listed per line in "h"). Book-level corrections sit beside the pages: the book's data (title, authors ...), its
// cover, and the issues the person looked at and left as they are.
//
// The data is the review.json file's, parsed (JSON.parse); it is read as Python's json reads it (dicts as Maps).

import { overlapShare, region } from './layout.js';
import { len, mod, sorted, strip } from './py.js';
import { asciiDigits, isDigits } from './textutil.js';
import { get, isInt, or, pyInt, toPy, truthy } from './pydata.js';

export const VERSION = 1;

/** An empty corrections file. */
export const empty = () => ({ version: VERSION, pages: new Map(), book: new Map(), ignored: [], history: [] });

/**
 * The corrections (review.json's data, or null) with the pages keyed by PDF page number (a Map), every dict a Map.
 * @param {any} data @returns {{version: number, pages: Map<number, Map<string, any>>, book: any, ignored: any, history: any}}
 */
export function load(data) {
  const out = empty();
  if (!data || typeof data !== 'object' || Array.isArray(data)) return out;
  const d = /** @type {Map<string, any>} */ (toPy(data));
  for (const k of /** @type {const} */ (['book', 'ignored', 'history'])) if (d.has(k)) /** @type {any} */ (out)[k] = d.get(k);
  for (const [k, v] of or(d.get('pages') ?? null, new Map())) {
    if (/^\d+$/.test(String(k)) && v instanceof Map) out.pages.set(parseInt(String(k), 10), v);
  }
  return out;
}

/** Whether a person changed anything on PAGE (else they looked at it and found it right). @param {Map<string, any>} page */
export function human(page) {
  return truthy(page.get('h')) || (get(page, 'lines', []) ?? []).some((/** @type {Map<string, any>} */ it) => truthy(it.get('h')));
}

/** @param {number[]} a @param {number[]} b */
function iou(a, b) {
  const x0 = Math.max(a[0], b[0]), y0 = Math.max(a[1], b[1]), x1 = Math.min(a[2], b[2]), y1 = Math.min(a[3], b[3]);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
  return union > 0 ? inter / union : 0.0;
}

/**
 * The OCR rows of a page as read ({row: {bbox, text}}, in row order), from its lines as `source.load` made them: a note
 * number box joined to a line (`joinNumberBoxes`) is its own row again. What `labelsFor` needs when the JSONL records
 * are not at hand. @param {any} page @returns {Map<number, {bbox: number[], text: string}>}
 */
export function pageRows(page) {
  /** @type {[number, {bbox: number[], text: string}][]} */
  const out = [];
  for (const l of page.lines) {
    if (l.row < 0) continue;
    if (l.unjoined && l.unjoined.length) {
      const [text, , bbox, box] = l.unjoined;
      out.push([l.row, { bbox, text }]);
      out.push([box.row, { bbox: box.bbox, text: strip(box.text) }]);
    } else out.push([l.row, { bbox: l.bbox, text: l.text }]);
  }
  return new Map(out.sort((a, b) => a[0] - b[0]));
}

/**
 * {pdf page: page labels as `labels.loadPage` gives them ("lines" as {row: label})} for the reviewed pages, with every
 * line found again in the current OCR: ROWS_OF(pdf) -> {row: {bbox, ...}} (a Map in row order: `source.rows` of the
 * page's records, or `pageRows`). A row whose box moved is matched to the row its box overlaps most; a line found
 * nowhere is left out (counted in "lost").
 * @param {ReturnType<typeof load>} data @param {(pdf: number) => Map<number, {bbox: number[]}>} rowsOf
 * @returns {Map<number, Map<string, any>>}
 */
export function labelsFor(data, rowsOf) {
  const out = new Map();
  for (const [pdf, page] of data.pages) {
    if (!human(page)) continue; // looked at and found right: the converter decides it as before
    const rows = rowsOf(pdf);
    const lines = new Map(), moved = new Map();
    let lost = 0;
    const best = (/** @type {number[]} */ b) => { // max(rows, key=iou): the first of the best
      let r0 = null, v0 = -Infinity;
      for (const [r, row] of rows) {
        const v = iou(b, row.bbox);
        if (v > v0) { r0 = r; v0 = v; }
      }
      return r0;
    };
    for (const it of get(page, 'lines', []) ?? []) {
      const row = it.get('i') ?? null, b = it.get('b') ?? null;
      if (rows.has(row) && (b === null || iou(b, rows.get(row).bbox) >= 0.6)) {
        lines.set(row, new Map(it));
        moved.set(row, row);
        continue;
      }
      const r = truthy(b) ? best(b) : null;
      if (r !== null && iou(b, rows.get(r).bbox) >= 0.5 && !lines.has(r)) {
        lines.set(r, new Map(it).set('i', r));
        moved.set(row, r);
      } else {
        lost++;
      }
    }
    const missing = (or(page.get('missing') ?? null, [])).map((/** @type {Map<string, any>} */ m) => { // the rows the added lines go by, found again too
      const x = new Map(m);
      for (const k of ['before', 'after']) if ((m.get(k) ?? null) !== null) x.set(k, moved.get(m.get(k)) ?? null);
      return x;
    });
    const g = new Map(page).set('lines', lines).set('lost', lost).set('reviewed', true).set('missing', missing);
    out.set(pdf, g);
  }
  return out;
}

const yc = (/** @type {any} */ l) => (l.bbox[1] + l.bbox[3]) / 2;

/**
 * What a person set for whole pages (`labelsFor`'s page fields), on the analysed pages: a page made a figure (its crop
 * and rotation) or a blank page; the pictures of a text page, drawn by hand (replacing those found: the lines inside
 * them are the picture's); its tables as images or as HTML; a page kept in the book; its printed number.
 * @param {any[]} layouts @param {Map<number, Map<string, any>> | null} reviewed
 */
export function applyPages(layouts, reviewed) {
  for (const L of layouts) {
    const g = reviewed?.get(L.page.index) ?? null;
    if (!truthy(g)) continue;
    const hs = or(g.get('h') ?? null, []);
    const page = new Map([...or(g.get('page') ?? null, new Map())].filter(([k]) => hs.includes(k))); // what the person set
    const kind = page.get('type') ?? null;
    const rotate = page.get('rotate') ?? null;
    if (kind === 'figure' || kind === 'cover') {
      L.kind = 'figure';
      if (truthy(page.get('crop'))) L.crop = page.get('crop').map(pyInt);
      if (rotate !== null) {
        L.rotate = mod(pyInt(rotate), 360);
        L.rotate_by_hand = true;
      }
    } else if (kind === 'blank') {
      L.kind = 'blank';
    } else if (L.kind === 'figure' && rotate !== null) {
      L.rotate = mod(pyInt(rotate), 360);
      L.rotate_by_hand = true;
    }
    const figures = page.get('figures') ?? null;
    const untables = page.get('untables') ?? null;
    if (L.kind === 'text') { // tables the person says are not (their lines are text again), or that a drawn picture covers
      const off = (/** @type {any} */ r) => r.kind === 'table' && (
        (Array.isArray(untables) && untables.some((/** @type {any} */ b) => overlapShare(r.bbox, b.map(pyInt)) > 0.5))
        || (Array.isArray(figures) && figures.some((/** @type {any} */ b) => overlapShare(r.bbox, b.map(pyInt)) > 0.3 || overlapShare(b.map(pyInt), r.bbox) > 0.3)));
      for (const r of L.regions.filter(off)) {
        L.body.push(...r.lines);
        L.regions.splice(L.regions.indexOf(r), 1);
      }
    }
    if (L.kind === 'text' && Array.isArray(figures)) {
      for (const r of L.regions.filter((/** @type {any} */ r) => r.kind === 'figure')) {
        L.body.push(...r.lines); // what the found picture held is text again, unless a drawn picture holds it
        L.regions.splice(L.regions.indexOf(r), 1);
      }
      for (const box of figures) {
        const [x0, y0, x1, y1] = box.map(pyInt);
        const inside = L.body.filter((/** @type {any} */ l) => x0 - 5 <= (l.bbox[0] + l.bbox[2]) / 2 && (l.bbox[0] + l.bbox[2]) / 2 <= x1 + 5
          && y0 - 5 <= yc(l) && yc(l) <= y1 + 5);
        // lines taken for notes too: a rule of the drawing may have passed for the notes' separator
        const low = L.notes.filter((/** @type {any} */ l) => x0 - 5 <= (l.bbox[0] + l.bbox[2]) / 2 && (l.bbox[0] + l.bbox[2]) / 2 <= x1 + 5
          && y0 - 5 <= yc(l) && yc(l) <= y1 + 5);
        L.body = L.body.filter((/** @type {any} */ l) => !inside.includes(l));
        L.notes = L.notes.filter((/** @type {any} */ l) => !low.includes(l));
        L.regions.push(region('figure', [x0, y0, x1, y1], [...inside, ...low]));
      }
      // the captions a person tied to the pictures (the port's own field): their lines leave the text, and the
      // picture's own lines, for its caption
      const captions = page.get('captions') ?? null;
      if (Array.isArray(captions)) {
        const pics = L.regions.filter((/** @type {any} */ r) => r.kind === 'figure').slice(-figures.length);
        const at = (/** @type {any} */ l, /** @type {number} */ r) => l.row === r || (l.parts ?? []).some((/** @type {any} */ q) => q.row === r);
        pics.forEach((/** @type {any} */ reg, /** @type {number} */ k) => {
          if (!Array.isArray(captions[k])) return; // not decided: `structure.tieCaptions` may find it
          const want = captions[k].map(pyInt);
          const take = (/** @type {any[]} */ list) => {
            const got = list.filter((l) => want.some((r) => at(l, r)));
            for (const l of got) list.splice(list.indexOf(l), 1);
            return got;
          };
          const lines = [...take(L.body), ...take(reg.lines), ...L.regions.filter((/** @type {any} */ r) => r !== reg).flatMap((/** @type {any} */ r) => take(r.lines))];
          reg.caption = sorted(lines, (/** @type {any} */ l) => [l.bbox[1], -l.bbox[2]]);
        });
      }
      const s = sorted(L.body, (/** @type {any} */ l) => [l.bbox[1], -l.bbox[2]]);
      L.body.splice(0, L.body.length, ...s);
    }
    const blocks = page.get('blocks') ?? null; // the parts of the page in the order they are read (the port's own field)
    if (L.kind === 'text' && Array.isArray(blocks) && blocks.length) L.blocks = blocks.map((/** @type {any} */ b) => b.map(pyInt));
    const tables = page.get('tables') ?? null;
    if (tables === 'image' || tables === 'html') L.table_mode = tables;
    if (truthy(page.get('keep'))) L.keep_by_hand = true; // `order` keeps it in the book
    const pnv = or(page.get('pn') ?? null, '');
    const pn = strip(isInt(pnv) ? String(pnv) : String(pnv), ' -–—.()[]');
    if (hs.includes('pn') && pn && isDigits(pn) && len(pn) <= 4) L.number_by_hand = parseInt(asciiDigits(pn), 10); // the printed number as the person read it
  }
}
