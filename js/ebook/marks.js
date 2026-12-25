// Hand marks for a book's structure (parisaocr/ebook/marks.py): the pages that open parts, chapters and sections, with
// their titles, and the pages that are figures, keyed by PDF page number. A reviewed marks file is the whole truth
// about openings: it replaces what the rules and models decided.
//
// The marks file comes as its parsed JSON (`load`). Its pages are taken in the order JSON.parse gives them, ascending
// page numbers (Python keeps the file's order; marks.save writes them sorted, so the two are the same).

import { line as makeLine } from './source.js';
import { SequenceMatcher, isalnum, sorted, split } from './py.js';

export const KINDS = ['part', 'chapter', 'section', 'figure'];

/**
 * The marks file (its JSON data, or null) with "pages" as {pdf page: {kind, title}} (a Map), or null when there is none.
 * @param {any} data @returns {any}
 */
export function load(data) {
  if (data === null || data === undefined) return null;
  const pages = new Map();
  for (const [k, v] of Object.entries(data.pages ?? {})) {
    if (!/^\s*[+-]?\d+\s*$/.test(k)) continue;
    if (v && typeof v === 'object' && !Array.isArray(v) && KINDS.includes(v.kind)) {
      pages.set(parseInt(k, 10), { kind: v.kind, title: split(v.title || '').join(' ') });
    }
  }
  return { ...data, pages, reviewed: true }; // a marks file, however it was written, is the reader's word
}

/** @param {string} s */
const key = (s) => [...s].filter((c) => isalnum(c)).join('');
/** @param {string} a @param {string} b */
const similar = (a, b) => new SequenceMatcher(key(a), key(b)).ratio();

/** The title of a start dict. @param {any} start */
function titleOf(start) {
  if (!start) return '';
  return start.title || (start.after_h2 || []).map((/** @type {any} */ l) => l.text).join(' ');
}

/**
 * The page's first lines that print TITLE (to leave them out of the body); without a good match, the lines the rules
 * took as the title block, if any. @param {any} L @param {string} title @param {any} auto
 */
function titleLines(L, title, auto) {
  const fallback = [...((auto || {}).title_lines || [])];
  if (!title) return fallback;
  const lines = sorted(L.body, (/** @type {any} */ l) => l.bbox[1]);
  /** @type {any[]} */
  let found = [];
  let best = 0.0;
  for (const l of lines.slice(0, 8)) {
    const cand = [...found, l];
    const s = similar(cand.map((x) => x.text).join(' '), title);
    if (s > best) {
      found = cand;
      best = s;
    } else if (found.length) break;
  }
  return best >= 0.5 ? found : fallback;
}

/**
 * The openings STARTS ({book page: start}, the rules' result) replaced by the reviewed MARKS. PAGES: [(layout, book
 * page)] in reading order. A marked page the rules also opened, with the same kind and title, keeps the rules' analysis
 * of its lines; otherwise the mark decides, and the page's lines that print the title are left out of the body.
 * @param {any} marks @param {[any, number][]} pages @param {Map<number, any>} starts @returns {Map<number, any>}
 */
export function apply(marks, pages, starts) {
  const byPdf = new Map(pages.map(([L, n]) => [L.page.index, [L, n]]));
  const out = new Map();
  for (const [pdf, m] of marks.pages) {
    if (!byPdf.has(pdf) || m.kind === 'figure') continue;
    const [L, n] = byPdf.get(pdf);
    const title = m.title, auto = starts.get(n) ?? null;
    if (m.kind === 'part') {
      // the part's title page; what a page prints under the title (a section's title, text) stays its text
      if (auto !== null && auto.kind === 'part' && (!title || similar(title, titleOf(auto)) >= 0.95)) {
        out.set(n, auto);
        continue;
      }
      const found = titleLines(L, title || titleOf(auto), auto);
      out.set(n, { kind: 'part', title: title || (auto && 'title' in auto ? auto.title : ''), after_h2: [], bylines: [],
        rest: found.length ? L.body.filter((/** @type {any} */ l) => !found.includes(l)) : [] });
      continue;
    }
    if (auto !== null && auto.kind === m.kind && (!title || similar(title, titleOf(auto)) >= 0.95)) {
      out.set(n, auto);
      continue;
    }
    const found = titleLines(L, title, auto);
    const rest = L.body.filter((/** @type {any} */ l) => !found.includes(l));
    if (m.kind === 'chapter') {
      out.set(n, { kind: 'chapter', title: title || titleOf(auto) || found.map((l) => l.text).join(' '),
        label: '', title_lines: [], after_h2: [], bylines: [], rest });
    } else {
      const box = found.length ? found[0].bbox : [L.left, 0, L.right, L.lh || 1];
      const head = title ? [makeLine(title, box, 100.0, [])] : found;
      out.set(n, { kind: 'section', after_h2: head, bylines: [], rest });
    }
  }
  return out;
}

/**
 * {pdf page: {"kind", "title"}} of the rules' openings, for the review page and the marks file.
 * @param {Map<number, any>} starts @param {[any, number][]} pages @returns {Map<number, Map<string, string>>}
 */
export function snapshot(starts, pages) {
  const byN = new Map(pages.map(([L, n]) => [n, L]));
  const out = new Map();
  for (const [n, st] of starts) {
    if (byN.has(n)) out.set(byN.get(n).page.index, new Map([['kind', st.kind], ['title', titleOf(st)]]));
  }
  return out;
}

/** Pages marked as figures are figures (the whole page as the picture), whatever the layout rules saw. @param {any} marks @param {any[]} layouts */
export function applyFigures(marks, layouts) {
  for (const L of layouts) {
    const m = marks.pages.get(L.page.index);
    if (m && m.kind === 'figure' && L.kind !== 'figure') {
      L.kind = 'figure';
      L.crop = null;
      L.rotate = 0;
    }
  }
}
