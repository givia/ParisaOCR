// Book structure from a page labeller (Gemini): the labels decide, the layout rules do not
// (parisaocr/ebook/labels.py).
//
// A labeller looks at each page image with the page's numbered OCR lines and says what the page is (cover, title,
// imprint, contents, part, opening, text, endnotes, ...), its printed page number, and for every line its role (header,
// pagenum, heading, byline, body, quote, epigraph, verse, note, endnote, reference, caption, table, figure, contents,
// noise, other), a heading's level, the number of a note or endnote where one starts, the note markers a line carries,
// and a heading's text as printed when the OCR misread it; headings the OCR missed are listed apart, a contents page's
// entries too. A line's index is its row in the page's OCR jsonl (`Line.row`). Two book-level answers may sit beside
// the page labels: the outline (every heading's final level, and for units their kind, title and author) and the
// book's data (title, authors, translators, publisher ...).
//
// Python reads them from a folder (LABELS/p-NNN.json, book_outline.json, book_meta.json); here they come in memory:
//     LABELS = {pages: {index: p-NNN.json's data}, outline: book_outline.json's data | null, meta: book_meta.json's | null}
// (`pages` an object keyed by the PDF page index, or a Map). The JSON is read as Python's json reads it: dicts are Maps
// (pydata.toPy), so what goes on the pages and lines (label_toc, snap) is what Python puts there.
//
// On a labelled page the labels decide: running headers, page numbers, stamps and noise are left out of the text; the
// footnote area is the lines labelled as notes, numbered as labelled; endnotes are collected for the unit they close;
// a line's markers are written into its text where the OCR lost them; the table of contents is the pages of that type
// and their entries; a page opens a unit when the outline (or, without one, the page's own labels) puts a level-1
// heading at its head. A person's corrections (review panel, `corrections.labelsFor`) go on top (`humanLine`).
//
// Python indexes strings by code point, JS by UTF-16 unit: the marker placing below uses JS indices, the same as long
// as a line has no character outside the BMP (Persian and Latin text has none).

import { DIGITS, asciiDigits, faNum, isDigits, latinRatio } from './textutil.js';
import { SequenceMatcher, isalpha, isspace, len, lstrip, pyRe, rstrip, sorted, split as pySplit, strip, sub, tupleKey } from './py.js';
import { STARS, candidates } from './notes.js';
import { line as makeLine } from './source.js';
import { MARK } from './markers.js';
import { MARKER, markerNum } from './structure.js';
import { finditer, get, isInt, matchAt, or, pyInt, rfind, toPy, truthy, uniq } from './pydata.js';

export const DROP = ['header', 'pagenum', 'noise'];
const LEAD_NUMBER = pyRe(`^[\\s'‘’“”"(\\[\\-–.]*[${DIGITS}]{1,3}\\s*[\\-–—.~):,،]?\\s*`);
const LEAD_DIGIT = pyRe(`^[\\s'‘’“”"(\\[\\-–.]*[${DIGITS}]`);
const LABEL = pyRe('^(فصل|بخش|قسمت|گفتار|دفتر|پیوست|ضمیمه|یادداشت|کتاب|پرده|درس)(\\s|$)');
const GLUED = pyRe(`(?<=[^\\s${DIGITS}/\\-(])([${DIGITS}]{1,3})(?=[\\s.،؛:!?؟»«)\\]\\u200c]|$)`);
const DIGIT_RUN = pyRe(`(?<=[^\\s${DIGITS}])(\\s?)([${DIGITS}]{1,3})(?![${DIGITS}])`); // digits after a word, maybe spaced
const GLUED4 = pyRe(`(?<=[^\\s${DIGITS}/\\-(])([${DIGITS}]{1,4})(?=[\\s.،؛:!?؟»«)\\]°'‘’\`\\u200c]|$)`); // glued, up to 4 digits
const LATIN_RUN = /^[A-Za-z][A-Za-z-]*/u;
export const PERSON = '\ue001'; // before a note marker a person placed on the review panel: the linker takes it as given
export const NOT_MARKER = '\ue002'; // before digits on a line whose markers a person set: text, not a marker
const JUNK_AFTER = /[°'‘’`]+/u; // what the OCR makes of the rest of a raised number
const CLOSE = '.،؛:!?؟»)]"\'”’…';
const NUMBER_JOIN = ',٫/-–—،.'; // between two digit runs: one number of the text (4,4 ۱۸۰۱-۱۸۹۰ ۱۳۹۵/۹ ۵.۲)

const x0 = (/** @type {any} */ l) => l.bbox[0], y0 = (/** @type {any} */ l) => l.bbox[1];
const x1 = (/** @type {any} */ l) => l.bbox[2], y1 = (/** @type {any} */ l) => l.bbox[3];
const yc = (/** @type {any} */ l) => (l.bbox[1] + l.bbox[3]) / 2;
const h = (/** @type {any} */ l) => l.bbox[3] - l.bbox[1];
const readingKey = (/** @type {any} */ l) => [y0(l), -x1(l)];
const toI = (/** @type {string} */ s) => parseInt(asciiDigits(s), 10);
const end0 = (/** @type {RegExpExecArray} */ m) => m.index + m[0].length;
/** @param {RegExpExecArray} m @param {number} g */
const span = (m, g) => /** @type {[number, number]} */ (/** @type {any} */ (m).indices[g]);

/** RUN is FK read with one digit dropped, one changed, or one added after it. @param {string} run @param {string} fk */
function near(run, fk) {
  if (run.length === fk.length - 1) return [...fk].some((_, i) => fk.slice(0, i) + fk.slice(i + 1) === run);
  if (run.length === fk.length && fk.length >= 2) return [...run].filter((c, i) => c !== fk[i]).length === 1;
  if (run.length === fk.length + 1) return run.startsWith(fk);
  return false;
}

/**
 * The labels of page INDEX (with "lines" as {row: label}), or null when the page has no valid labels.
 * @param {any} labels @param {number} index @returns {Map<string, any> | null}
 */
export function loadPage(labels, index) {
  const pages = labels?.pages;
  if (!pages) return null;
  const raw = pages instanceof Map ? pages.get(index) ?? pages.get(String(index)) : pages[String(index)];
  const g = toPy(raw ?? null);
  if (!(g instanceof Map) || !truthy(g) || !truthy(get(g, 'valid', true))) return null;
  g.set('lines', new Map((get(g, 'lines', []) ?? [])
    .filter((/** @type {any} */ it) => it instanceof Map && isInt(it.get('i')))
    .map((/** @type {any} */ it) => [it.get('i'), it])));
  return g;
}

/**
 * The book's bibliographic data from the labeller's book_meta.json, or {}; fields answered "none" or empty are left
 * out. @param {any} labels @returns {Map<string, any>}
 */
export function bookMeta(labels) {
  const g = or(toPy(labels?.meta ?? null), new Map());
  const out = new Map();
  const answer = or(get(g, 'answer'), new Map());
  for (let [k, v] of answer instanceof Map ? answer : []) {
    if (Array.isArray(v)) {
      v = v.filter((x) => typeof x === 'string' && strip(x) && strip(x).toLowerCase() !== 'none');
    } else if (typeof v !== 'string' || ['', 'none'].includes(strip(v).toLowerCase())) {
      v = null;
    }
    if (truthy(v)) out.set(k, v);
  }
  return out;
}

/** {(page, row, k): final heading} from the outline; row -1 with k for a heading the OCR missed. @param {any} labels */
function outlineOf(labels) {
  const g = or(toPy(labels?.outline ?? null), new Map());
  const answer = new Map();
  for (const hd of get(or(get(g, 'answer'), new Map()), 'headings', [])) if (hd instanceof Map) answer.set(hd.get('id') ?? null, hd);
  const out = new Map();
  for (const hd of get(g, 'headings', [])) {
    if (answer.has(hd.get('id'))) out.set(tupleKey([hd.get('page'), hd.get('row'), hd.get('k')]), answer.get(hd.get('id')));
  }
  return out;
}

const isNoteRole = (/** @type {any} */ r) => r === 'note' || r === 'endnote';

/**
 * Put the LABELS on the pages and their lines; a heading the OCR missed becomes a line of its own. REVIEWED: {pdf page:
 * page labels} a person corrected on the review panel (`corrections.labelsFor`): what they changed goes on top of
 * what decides the page without them — a labeller's labels, else the converter's own rules — and is followed as given
 * (`humanLine`); everything else decides as it would without them. -> the number of pages a labeller labelled.
 * @param {any[]} pages @param {any} labels @param {Map<number, Map<string, any>> | null} [reviewed]
 */
export function attach(pages, labels, reviewed = null) {
  const outline = labels ? outlineOf(labels) : new Map();
  const key = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ c) => tupleKey([a, b, c]);
  let count = 0;
  for (const p of pages) {
    const human = reviewed?.get(p.index) ?? null;
    const g = labels ? loadPage(labels, p.index) : null;
    let missing = [];
    if (g !== null) {
      p.labelled = true;
      count++;
      const page = or(g.get('page') ?? null, new Map());
      p.label_type = get(page, 'type', 'other');
      p.label_pn = get(page, 'pn', '');
      p.label_toc = or(g.get('toc') ?? null, []);
      p.label_marker_words = truthy(g.get('markers_with_words')); // the labeller named the word each marker follows
      const glines = g.get('lines');
      const restored = [];
      for (const l of p.lines) {
        let it = glines.get(l.row) ?? null;
        // a margin mark, or the number of another note than the line's own
        const foreign = (/** @type {Map<string, any>} */ jt) => DROP.includes(jt.get('r')) || (
          isNoteRole(jt.get('r')) && truthy(jt.get('n')) && truthy(it) && truthy(it.get('n')) && jt.get('n') !== it.get('n'));
        if (truthy(l.unjoined) && (l.joined ?? []).some((/** @type {number} */ jr) => foreign(glines.get(jr) ?? new Map()))) {
          let box;
          [l.text, l.words, l.bbox, box] = l.unjoined; // the box joined to it does not belong to it: both as read
          l.joined = [];
          restored.push(box);
        }
        for (const jr of l.joined ?? []) { // a note number source.joinNumberBoxes put into this line: its label
          const jt = glines.get(jr) ?? null; // (a note starting, with its number) carries over
          if (truthy(jt) && isNoteRole(jt.get('r')) && truthy(jt.get('n'))) {
            if (it === null || !isNoteRole(it.get('r'))) it = new Map(jt);
            else if (!truthy(it.get('n'))) it = new Map(it).set('n', jt.get('n'));
          }
        }
        if (it !== null) set(l, it, outline.get(key(p.index, l.row, -1)) ?? null);
      }
      for (const box of restored) { // with its own label
        p.lines.push(box);
        if ((glines.get(box.row) ?? null) !== null) set(box, glines.get(box.row), outline.get(key(p.index, box.row, -1)) ?? null);
      }
      missing = or(g.get('missing') ?? null, []);
    }
    if (human === null) {
      added(p, missing, outline, false, g !== null);
      continue;
    }
    p.reviewed = true;
    const ph = new Set(or(human.get('h') ?? null, []));
    p.human_page = ph;
    const hp = or(human.get('page') ?? null, new Map());
    if (ph.has('type')) p.label_type = or(hp.get('type') ?? null, 'other');
    if (ph.has('toc')) p.label_toc = or(human.get('toc') ?? null, []);
    p.snap = human.get('lines'); // the converter's reading as the panel showed it (note numbers, paragraph starts)
    const byRow = new Map(p.lines.map((/** @type {any} */ l) => [l.row, l]));
    let notes = false, opens = false;
    for (const [row, it] of human.get('lines')) {
      if (truthy(it.get('h')) && (byRow.get(row) ?? null) !== null) {
        humanLine(byRow.get(row), it, g !== null);
        notes = notes || changesNotes(it);
        opens = opens || changesTitle(it);
      }
    }
    if (ph.has('missing')) missing = or(human.get('missing') ?? null, []); // the person's list: the labeller's headings they kept, the lines they added
    const add = added(p, missing, outline, ph.has('missing'), g !== null);
    p.human_notes = notes || add.some((l) => isNoteRole(l.forced));
    p.title_changed = opens || add.some((l) => l.forced === 'heading' && (l.level ?? 0) === 1);
  }
  return count;
}

/** A person's change to a line that changes its page's notes: a note number, a role to or from a note. @param {Map<string, any>} it */
function changesNotes(it) {
  const hs = new Set(or(it.get('h') ?? null, [])), was = or(it.get('was') ?? null, new Map());
  return hs.has('n') || (hs.has('r') && [it.get('r') ?? null, get(was, 'r')].some(isNoteRole));
}

/** A person's change to a line that changes a unit's title: a level-1 heading made, or made something else. @param {Map<string, any>} it */
function changesTitle(it) {
  const hs = new Set(or(it.get('h') ?? null, [])), was = or(it.get('was') ?? null, new Map());
  if (!hs.has('r') && !hs.has('l')) return false;
  const r = it.get('r') ?? null, lv = it.get('l') ?? null;
  const oldR = hs.has('r') ? get(was, 'r', r) : r;
  const oldL = hs.has('l') ? get(was, 'l', lv) : lv;
  return (r === 'heading' && lv === 1) || (oldR === 'heading' && oldL === 1);
}

/**
 * Lines the OCR missed, as lines of their own: the headings a labeller gave; MINE, every line a person added (one the
 * OCR missed, or the part of a line they split off, after its row). -> the lines.
 * @param {any} p @param {any[]} missing @param {Map<string, any>} outline @param {boolean} mine @param {boolean} labelled
 */
function added(p, missing, outline, mine, labelled) {
  const byRow = new Map(p.lines.map((/** @type {any} */ l) => [l.row, l]));
  /** @type {any[]} */
  const out = [];
  missing.forEach((m, k) => {
    if (!strip(or(m.get('t') ?? null, '')) || (!mine && !['heading', 'byline'].includes(m.get('r')))) return;
    const above = byRow.get(m.get('after') ?? null) ?? null, below = byRow.get(m.get('before') ?? null) ?? null;
    let box;
    if (above !== null) { // right after its row (in reading order, as `structure` sorts lines)
      box = [x0(above), y0(above) + 1, x1(above), y1(above) + 1];
    } else if (below !== null) {
      const hh = Math.max(8, h(below));
      box = [x0(below), Math.max(0, y0(below) - 1.5 * hh), x1(below), Math.max(1, y0(below) - 0.3 * hh)];
    } else {
      box = [0.25 * p.width, 0.04 * p.height, 0.75 * p.width, 0.07 * p.height];
    }
    const line = makeLine(strip(m.get('t')), box.map(Math.trunc), 100.0, [], { row: -1 });
    if (mine) {
      const it = new Map(['r', 'l', 'n', 'p', 'm', 'a'].filter((f) => m.has(f)).map((f) => [f, m.get(f)]));
      if (!it.has('r')) it.set('r', 'body');
      if (!it.has('p')) it.set('p', false);
      if (it.get('r') === 'heading' && !it.has('l')) it.set('l', 1);
      it.set('h', sorted([...it.keys()])); // all of it the person's
      if (labelled) set(line, it);
      humanLine(line, it, labelled);
    } else {
      set(line, new Map([['r', m.get('r')], ['l', or(m.get('l') ?? null, 1)]]), outline.get(tupleKey([p.index, -1, k])) ?? null);
    }
    line.missing_before = m.get('before') ?? null;
    line.missing_after = m.get('after') ?? null;
    line.missing_text = strip(m.get('t'));
    p.lines.push(line);
    out.push(line);
  });
  return out;
}

/** The note markers of IT ("m"), as Python reads them. @param {Map<string, any>} it */
const markersOf = (it) => (/** @type {any[]} */ (or(it.get('m') ?? null, []))).filter(isInt);
/** The words the markers follow ("a"). @param {Map<string, any>} it */
const wordsOf = (it) => {
  const words = it.get('a') ?? null;
  return Array.isArray(words) ? words.filter((w) => typeof w === 'string') : [];
};

/**
 * A person's changes to line L on the review panel: the fields IT lists in "h", put on top of what decides the line
 * otherwise (a labeller's labels, else the converter's rules) and followed as given (`forced`, `para_forced`, the
 * level, the note number, the markers, the text); the rest is left to decide as it would. (Python's `_human`.)
 * @param {any} l @param {Map<string, any>} it @param {boolean} [labelled]
 */
function humanLine(l, it, labelled = false) {
  const hs = new Set(or(it.get('h') ?? null, []));
  l.forced_fields = hs;
  const r = or(it.get('r') ?? null, 'other');
  const x = it.get('x') ?? null;
  if (hs.has('x') && typeof x === 'string' && strip(x)) {
    l.ocr_text = l.ocr_text ?? l.text; // the text corrected by hand
    l.text = strip(x);
  }
  if (it.has('p')) l.para_snap = truthy(it.get('p')); // where the converter started a paragraph, as the panel showed it
  if (hs.has('p')) l.para_forced = truthy(it.get('p'));
  if (hs.has('r')) {
    l.forced = r;
    if (labelled) l.label_role = l.role = r;
    l.p_head = r === 'heading' ? 1.0 : 0.0;
    l.p_note = r === 'note' ? 1.0 : 0.0;
  }
  if (hs.has('l') || (hs.has('r') && r === 'heading')) l.level = pyInt(or(it.get('l') ?? null, r === 'heading' ? 2 : 0));
  if (hs.has('n') || (hs.has('r') && isNoteRole(r))) {
    const num = it.get('n') ?? null;
    l.note_num = isInt(num) ? num : null;
  }
  if (hs.has('m') || hs.has('a')) {
    l.markers = markersOf(it);
    l.marker_words = wordsOf(it);
    l.label_m = [...l.markers];
    l.label_a = [...l.marker_words];
  }
}

/** The PDF pages a labeller labelled. @param {any[]} pages @param {any} labels @returns {Set<number>} */
export function covered(pages, labels) {
  return labels ? new Set(pages.filter((p) => loadPage(labels, p.index) !== null).map((p) => p.index)) : new Set();
}

/** A labeller's label IT on line L; FINAL: the outline's word on a heading. @param {any} l @param {Map<string, any>} it @param {Map<string, any> | null} [final] */
function set(l, it, final = null) {
  const r = or(it.get('r') ?? null, 'other');
  const num = it.get('n') ?? null;
  l.label_role = l.role = r;
  l.level = r === 'heading' ? pyInt(or(it.get('l') ?? null, 0)) : 0;
  if (final !== null && r === 'heading') {
    l.level = pyInt(or(final.get('level') ?? null, 0));
    if (l.level === 0) l.label_role = l.role = 'header'; // not a heading of the book (a running header taken for one, a title's later lines)
    l.unit_kind = String(or(final.get('kind') ?? null, '')).replaceAll('none', '');
    l.unit_title = or(final.get('title') ?? null, '');
    l.unit_author = or(final.get('author') ?? null, '');
  }
  l.note_num = isNoteRole(r) && isInt(num) ? num : null;
  l.para = truthy(it.get('p'));
  l.markers = markersOf(it);
  l.marker_words = wordsOf(it);
  l.label_m = [...l.markers]; // as labelled (structure writes them into the text)
  l.label_a = [...l.marker_words];
  const t = it.get('t') ?? null;
  if ((r === 'heading' || r === 'byline') && strip(or(t, ''))) {
    l.ocr_text = l.ocr_text ?? l.text; // the labeller read the line as printed
    l.text = strip(t);
    l.label_t = strip(t);
  }
  l.p_head = l.label_role === 'heading' ? 1.0 : 0.0;
  l.p_note = r === 'note' ? 1.0 : 0.0;
  l.p_start = r === 'note' ? (num === null ? 0.5 : truthy(num) && num > 0 ? 1.0 : 0.0) : 0.0;
}

const role = (/** @type {any} */ l) => l.label_role ?? null;

/** @param {number[]} a @param {number[]} b */
const inside = (a, b, tol = 4) => a[0] >= b[0] - tol && a[1] >= b[1] - tol && a[2] <= b[2] + tol && a[3] <= b[3] + tol;

/** Header, page number, body, footnotes and endnotes of a labelled text page from its labels. @param {any} L @param {(L: any) => void} metrics */
export function relayout(L, metrics) {
  const p = L.page;
  if (!p.labelled) return;
  if (L.kind !== 'text') {
    const person = truthy(p.reviewed) && !['figure', 'blank', 'cover'].includes(p.label_type ?? '')
      && p.lines.some((/** @type {any} */ l) => ![null, 'figure', 'table', 'contents', ...DROP].includes(l.forced ?? null)); // a person read it as a page of text
    if (person || p.lines.some((/** @type {any} */ l) => role(l) === 'heading')) { // a title page the layout took for a picture
      L.kind = 'text';
      L.body = p.lines.filter((/** @type {any} */ l) => !DROP.includes(role(l)));
    } else {
      return;
    }
  }
  if (L.header !== null) {
    const parts = p.lines.filter((/** @type {any} */ l) => inside(l.bbox, L.header.bbox));
    if (parts.length && parts.some((/** @type {any} */ l) => ![null, ...DROP].includes(role(l)))) {
      L.body.push(...parts.filter((/** @type {any} */ l) => !DROP.includes(role(l))));
      L.header = null;
      L.number_candidates = [];
    }
  }
  for (const r of L.regions) { // lines the layout put in a picture or table that the labeller reads as text
    const back = r.lines.filter((/** @type {any} */ l) => ![null, 'figure', 'table', 'caption'].includes(role(l)));
    r.lines = r.lines.filter((/** @type {any} */ l) => !back.includes(l));
    L.body.push(...back);
  }
  const seen = new Set([...L.body, ...L.notes]);
  const extra = p.lines.filter((/** @type {any} */ l) => l.row === -1 && !seen.has(l)); // headings the OCR missed
  const keep = [], notes = [], endnotes = [];
  for (const l of [...L.body, ...L.notes, ...extra]) {
    const r = role(l);
    if (DROP.includes(r)) continue;
    (r === 'note' ? notes : r === 'endnote' ? endnotes : keep).push(l);
  }
  const pn = strip(or(p.label_pn ?? null, ''), ' -–—.()[]');
  if (isDigits(pn) && len(pn) <= 4) L.number_candidates = [toI(pn)];
  L.body = sorted(keep, readingKey);
  L.notes = sorted(notes, readingKey);
  L.endnote_lines = sorted(endnotes, readingKey);
  if (L.body.length) metrics(L);
  L.label_notes = split(L.notes);
  L.labelled = true;
}

/**
 * A page a person corrected that no labeller labelled: the lines whose role they set (and those they added) go where
 * the role says, the others stay where the layout put them; a page the layout took for a picture that they read as
 * text becomes text; its notes are split by their numbers as the panel showed them, where they changed the page's notes.
 * @param {any} L @param {(L: any) => void} metrics
 */
export function relayoutHuman(L, metrics) {
  const p = L.page;
  if (!truthy(p.reviewed) || p.labelled) return;
  const moved = p.lines.filter((/** @type {any} */ l) => (l.forced ?? null) !== null);
  const outRoles = [...DROP, 'figure', 'table', 'contents'];
  if (L.kind !== 'text' && !['figure', 'blank', 'cover'].includes(p.label_type ?? '')
    && moved.some((/** @type {any} */ l) => !outRoles.includes(l.forced))) {
    L.kind = 'text'; // a picture (or blank) to the layout, text to the person: the page's lines are its text
    L.body = p.lines.filter((/** @type {any} */ l) => (l.forced ?? null) === null && l.row >= 0 && strip(l.text));
    L.regions = [];
    if (L.body.length) metrics(L);
  }
  const gone = new Set(moved);
  const keep = (/** @type {any[]} */ seq) => seq.filter((l) => !gone.has(l));
  L.body = keep(L.body);
  L.notes = keep(L.notes);
  L.endnote_lines = keep(L.endnote_lines ?? []);
  for (const r of L.regions) r.lines = keep(r.lines);
  for (const attr of ['header', 'footer']) {
    const x = L[attr] ?? null;
    if (x !== null && (truthy(x.parts) ? x.parts : [x]).some((/** @type {any} */ y) => gone.has(y))) L[attr] = null;
  }
  for (const l of moved) {
    if (l.forced === 'note') L.notes.push(l);
    else if (l.forced === 'endnote') L.endnote_lines.push(l);
    else if (!outRoles.includes(l.forced)) L.body.push(l);
  }
  L.body = sorted(L.body, readingKey);
  L.notes = sorted(L.notes, readingKey);
  L.endnote_lines = sorted(L.endnote_lines, readingKey);
  if (truthy(p.human_notes)) {
    const snap = p.snap ?? new Map();
    for (const l of [...L.notes, ...L.endnote_lines]) { // the numbers as the panel showed them, the person's where they set one
      if (!(l.forced_fields ?? new Set()).has('n') && !isNoteRole(l.forced ?? null)) {
        const num = get(or(snap.get(l.row) ?? null, new Map()), 'n');
        l.note_num = isInt(num) ? num : null;
      }
    }
    L.label_notes = split(L.notes);
  }
}

/**
 * {book page: start} for PAGES [(layout, book page)] where a person changed a unit's title line and no labeller
 * labelled the page: read as `openings` reads a labelled page, from the lines' roles and levels as they are now (the
 * person's, else the converter's as the panel showed them). A page with no unit's title at its head is left out.
 * @param {[any, number][]} pages @returns {Map<number, any>}
 */
export function humanOpenings(pages) {
  const out = new Map();
  for (const [L, n] of pages) {
    const snap = L.page.snap ?? new Map();
    const saved = L.body.map((/** @type {any} */ l) => [l, l.label_role ?? null, l.level ?? null]);
    for (const l of L.body) {
      const it = or(snap.get(l.row) ?? null, new Map());
      l.label_role = or(l.forced ?? null, it.get('r') ?? null, 'body');
      const ff = l.forced_fields ?? new Set();
      if (!ff.has('r') && !ff.has('l')) l.level = l.label_role === 'heading' ? pyInt(or(it.get('l') ?? null, 0)) : 0;
    }
    const was = L.labelled ?? false;
    L.labelled = true;
    try {
      for (const [k, v] of openings([[L, n]])) out.set(k, v);
    } finally {
      L.labelled = was;
      for (const [l, r, lv] of saved) {
        for (const [attr, v] of [['label_role', r], ['level', lv]]) {
          if (v === null) delete l[attr];
          else l[attr] = v;
        }
      }
    }
  }
  return out;
}

/** @param {any[]} lines */
function rows(lines) {
  /** @type {any[][]} */
  const out = [];
  for (const l of sorted(lines, yc)) {
    const row = out.find((r) => Math.abs(yc(r[0]) - yc(l)) < 0.5 * Math.max(h(r[0]), h(l)));
    if (row) row.push(l);
    else out.push([l]);
  }
  return out;
}

/**
 * (lead, notes) as `notes.splitNotes` gives them, from the labeller's note numbers: a line with a number starts that
 * note, other lines continue the note before them (or, before the first, the previous page's).
 * @param {any[]} lines @returns {[string[], [number, string, boolean][]]}
 */
export function split(lines) {
  /** @type {any[]} */
  const ordered = [];
  for (const row of rows(lines)) {
    const ltr = latinRatio(row.map((l) => l.text).join(' ')) > 0.5;
    ordered.push(...sorted(row, ltr ? (l) => l.bbox[0] : (l) => -l.bbox[2]));
  }
  /** @type {string[]} */
  const lead = [];
  /** @type {[number, string, boolean][]} */
  const found = [];
  for (const l of ordered) {
    const text = strip(l.text);
    const k = l.note_num ?? null;
    const star = STARS.exec(text);
    l.note_start = k && k > 0 ? k : star && !k ? star[1].length : 0;
    if (k && k > 0) {
      let rest = candidates(text).find(([num]) => num === k)?.[1] ?? null;
      if (rest === null) rest = LEAD_DIGIT.test(text) ? sub(LEAD_NUMBER, '', text, 1) : text;
      found.push([k, strip(rest), false]);
    } else if (star && !k) found.push([star[1].length, strip(star[2]), true]);
    else if (found.length) found[found.length - 1][1] = strip(`${found[found.length - 1][1]} ${text}`);
    else lead.push(text);
  }
  return [lead, found];
}

/**
 * The digit run TEXT[a:b] stands alone: not after ":" (a page or verse reference), ص, ج, ٪ or %, and not tied to other
 * digits by , ٫ / or -. @param {string} text @param {number} a @param {number} b
 */
function freeNumber(text, a, b) {
  const before = rstrip(text.slice(0, a), ' '), after = lstrip(text.slice(b), ' ');
  if ([':', 'ص', 'ج', '٪', '%'].includes(before.slice(-1))) return false;
  const tiedBefore = before.length >= 2 && NUMBER_JOIN.includes(before[before.length - 1]) && DIGITS.includes(before[before.length - 2]);
  const tiedAfter = after.length >= 2 && NUMBER_JOIN.includes(after[0]) && DIGITS.includes(after[1]);
  return !(tiedBefore || tiedAfter);
}

/**
 * The line's text with the note markers the labeller saw on it, as digits glued to the word they follow: a marker the
 * OCR read is left as it is; one it read in part is completed, and split from a next word glued to it; one it misread
 * is replaced, not doubled; a marker the image search found (MARK) takes the next number; the rest go at the end of the
 * line. Image marks left over go when the page's labels account for all its notes (l.drop_marks).
 * @param {any} l @returns {string}
 */
export function markedText(l) {
  let text = l.text;
  const want = l.markers ?? null;
  if (exact(l)) return exactMarkers(text, want ?? [], l.marker_words ?? []);
  if (!truthy(want) || (isDigits(strip(text)) && want.length === 1 && toI(strip(text)) === want[0])) {
    return text; // no markers, or a marker the OCR boxed apart as a line of its own
  }
  const words = or(l.marker_words ?? null, []);
  if (words.length === want.length) {
    const placed = placeAfterWords(text, want, words);
    if (placed !== null) return placed;
  }
  let pos = 0;
  /** @type {string[]} */
  const tail = [];
  for (const k of want) {
    const fk = faNum(k);
    const glued = finditer(GLUED, text, pos).find((m) => toI(m[1]) === k);
    if (glued !== undefined) {
      pos = end0(glued);
      continue;
    }
    const part = finditer(DIGIT_RUN, text, pos).filter((m) => fk.startsWith(m[2]) || fk.endsWith(m[2]));
    if (part.length) { // read in part
      const m = want.length === 1 ? part[part.length - 1] : part[0];
      let a = m.index, end = end0(m);
      if (a >= 1 && text[a - 1] === '(' && !lstrip(text.slice(end), DIGITS).startsWith(')')) {
        a -= 1; // a "(" the OCR read before the raised digits
        while (a > 0 && text[a - 1] === ' ') a -= 1;
      }
      const j = matchAt(JUNK_AFTER, text, end);
      end = j ? end0(j) : end;
      const after = text.slice(end);
      const lat = LATIN_RUN.exec(after);
      if (lat) { // "واژه۲M": the marker follows the Latin word glued to it
        text = text.slice(0, a) + m[1] + lat[0] + fk + after.slice(lat[0].length);
        pos = a + m[1].length + lat[0].length + fk.length;
        continue;
      }
      const sep = isalpha(after.slice(0, 1)) ? ' ' : ''; // "نام۲سپس": the next word glued to the marker
      text = text.slice(0, a) + fk + sep + after;
      pos = a + fk.length + sep.length;
      continue;
    }
    // misread: a run one digit off the marker, glued to its word or set apart after closing punctuation or an image
    // mark, and not part of a number of the text; nothing once a marker of the line had to be appended at its end
    /** @type {number[] | null} */
    let cand = null;
    if (!tail.length) {
      /** @type {number[][]} */
      let runs = finditer(GLUED4, text, pos).filter((m) => !want.includes(toI(m[1])) && near(m[1], fk)).map((m) => span(m, 1));
      runs.push(...finditer(DIGIT_RUN, text, pos) // with its space: glued back
        .filter((m) => m[1] && (CLOSE + MARK).includes(rstrip(text.slice(0, m.index)).slice(-1))
          && !want.includes(toI(m[2])) && near(m[2], fk))
        .map((m) => [span(m, 1)[0], span(m, 2)[1]]));
      runs = sorted(runs.filter(([a, b]) => freeNumber(text, a, b)));
      if (runs.length) cand = runs[0];
    }
    if (cand !== null && text.slice(pos).includes(MARK)) {
      // the image search found a mark on the line: a misread candidate wins only where a marker stands (after closing
      // punctuation or the mark, or in the mark's word); a number of the running text does not
      const [a, end] = cand;
      const lead = rstrip(text.slice(0, a), ' ').slice(-1);
      const w0 = rfind(text, ' ', a + (text[a] === ' ' ? 1 : 0)) + 1, w1 = text.indexOf(' ', end);
      if (!(CLOSE + MARK).includes(lead) && !text.slice(w0, w1 >= 0 ? w1 : undefined).includes(MARK)) cand = null;
    }
    if (cand !== null) {
      let [a, end] = cand;
      const j = matchAt(JUNK_AFTER, text, end);
      end = j ? end0(j) : end;
      let b = a;
      while (b > 0 && text[b - 1] === ' ') b -= 1;
      if (b > 0 && text[b - 1] === MARK) { // the image search's mark for this same marker, just before it
        a = b - 1;
        b = b - 1;
        text = text.slice(0, a) + text.slice(cand[0]);
        end -= cand[0] - a;
      }
      const sep = isalpha(text.slice(end, end + 1)) ? ' ' : ''; // the next word glued to the misread marker
      text = text.slice(0, a) + fk + sep + text.slice(end);
      pos = a + fk.length + sep.length;
      continue;
    }
    if (text.slice(pos).includes(MARK)) {
      const i = text.indexOf(MARK, pos);
      text = text.slice(0, i) + fk + text.slice(i + 1);
      pos = i + fk.length;
      continue;
    }
    tail.push(fk); // written at the line's end after the loop: a later marker may still be where the OCR read it
  }
  for (const fk of tail) {
    text = rstrip(text);
    if (text && DIGITS.includes(text[text.length - 1])) text += '\u200c'; // never glue a marker onto other digits
    text += fk;
  }
  if (l.drop_marks) {
    // the page's labels account for its notes: image marks left over are false, but only once every labelled marker of
    // the line is one the linker will find (else a mark may be how it links)
    const found = new Set(finditer(MARKER, text.replaceAll(MARK, '')).map(markerNum));
    if (want.every((/** @type {number} */ k) => found.has(k))) text = text.replaceAll(MARK, '');
  }
  return text;
}

// ZWNJ, tatweel, letter variants, short vowels
const NORM = new Map([['\u200c', ''], ['\u0640', ''], ['ي', 'ی'], ['ى', 'ی'], ['ك', 'ک'], ['ة', 'ه'], ['أ', 'ا'], ['إ', 'ا'], ['آ', 'ا'],
  ...Array.from({ length: 0x0653 - 0x064b }, (_, i) => /** @type {[string, string]} */ ([String.fromCharCode(0x064b + i), '']))]);
const norm = (/** @type {string} */ s) => [...s].map((c) => NORM.get(c) ?? c).join('');

/**
 * (start, end) of WORD in TEXT at or after POS: as written, else with ZWNJ, short vowels and letter variants ignored;
 * null when it is not there. @param {string} text @param {string} word @param {number} pos @returns {[number, number] | null}
 */
function findWord(text, word, pos) {
  const i = pos <= text.length ? text.indexOf(word, pos) : -1;
  if (i >= 0) return [i, i + word.length];
  const target = norm(word);
  if (!target) return null;
  let normed = '';
  /** @type {number[]} */
  const where = []; // for each character of the normalized text, its index in TEXT
  for (let k = pos; k < text.length; k++) {
    const c = norm(text[k]);
    normed += c;
    for (let q = 0; q < c.length; q++) where.push(k);
  }
  const j = normed.indexOf(target);
  return j >= 0 ? [where[j], where[j + target.length - 1] + 1] : null;
}

/** The line's note markers are a person's (review panel): the ones it has are all it has. @param {any} l */
export function exact(l) {
  const f = l.forced_fields;
  return Boolean(f && (f.has('m') || f.has('a')));
}

/**
 * Where a marker goes after words ending at P: in place of the OCR's digits right after them, else after their closing
 * punctuation (taking a spaced run of digits there). -> [p, q], the span the marker replaces.
 * @param {string} text @param {number} p @returns {[number, number]}
 */
function markerSpan(text, p) {
  let q = p;
  while (q < text.length && DIGITS.includes(text[q])) q++; // the OCR's digits right after the words: the marker as read
  if (q === p) {
    while (p < text.length && CLOSE.includes(text[p])) p++;
    q = p;
    if (text.slice(q, q + 1) === ' ' && q + 1 < text.length && DIGITS.includes(text[q + 1])) { // "گفت. ۱۷": spaced
      let r = q + 1;
      while (r < text.length && DIGITS.includes(text[r])) r++;
      if (r - q - 1 <= 4 && (r === text.length || !isalpha(text[r]))) q = r;
    }
    while (q < text.length && DIGITS.includes(text[q])) q++;
  }
  return [p, q];
}

/**
 * TEXT with the note markers a person set on the review panel (WANT, each after its words in WORDS): each right after
 * its words and their closing punctuation, in place of digits the OCR read there, or at the line's end when its words
 * are no longer on the line, written after PERSON so the linker takes it as given. Copies of these numbers glued
 * elsewhere go, and so do the image search's marks; other digits a marker could be read from stay as text (NOT_MARKER).
 * @param {string} text @param {number[]} want @param {string[]} words
 */
function exactMarkers(text, want, words) {
  text = text.replaceAll(MARK, '');
  let pos = 0;
  /** @type {[number, number, string][]} */
  const spans = [];
  want.forEach((k, i) => {
    const fk = faNum(k);
    const raw = strip(i < words.length ? words[i] : '');
    /** @type {[number, number] | null} */
    let hit = null;
    for (const w of uniq([raw, strip(raw, `${CLOSE}«(“‘[ `)])) { // as the panel gives them, then the words alone
      if (w && !isDigits(w)) {
        hit = findWord(text, w, pos) ?? findWord(text, w, 0);
        if (hit !== null) break;
      }
    }
    let p, q;
    if (hit === null) {
      p = q = rstrip(text).length;
      text = text.slice(0, p);
    } else {
      [p, q] = markerSpan(text, hit[1]);
    }
    text = text.slice(0, p) + PERSON + fk + text.slice(q);
    const end = p + 1 + fk.length;
    if (end < text.length && isalpha(text[end])) text = `${text.slice(0, end)} ${text.slice(end)}`; // the next word glued to the marker
    spans.push([p, end, fk]);
    pos = end;
  });
  const placed = new Set(spans.map((s) => s[2]));
  const cut = finditer(GLUED, text).filter((m) => placed.has(m[1]) && text[m.index - 1] !== PERSON).map((m) => [m.index, end0(m)]); // copies the OCR put elsewhere
  for (const [a, b] of cut.reverse()) text = text.slice(0, a) + text.slice(b);
  const keep = [];
  for (const m of finditer(MARKER, text)) {
    for (const g of [1, 2, 3, 4]) {
      if (m[g]) {
        const s = span(m, g)[0];
        if (text.slice(Math.max(0, s - 1), s) !== PERSON) keep.push(s);
      }
    }
  }
  for (const a of keep.reverse()) text = text.slice(0, a) + NOT_MARKER + text.slice(a);
  return text;
}

/**
 * TEXT with each marker of WANT written right after the word the labeller said it follows (WORDS, in order); null when
 * a word is not found (the caller then falls back on the OCR's digits).
 * @param {string} text @param {number[]} want @param {string[]} words @returns {string | null}
 */
function placeAfterWords(text, want, words) {
  let pos = 0;
  /** @type {[number, number, string][]} */
  const spans = [];
  for (let i = 0; i < Math.min(want.length, words.length); i++) {
    const k = want[i];
    let fk = faNum(k);
    const glued = finditer(GLUED, text, pos).find((m) => toI(m[1]) === k);
    if (glued !== undefined) { // the OCR read the marker glued to its word: more precise than a named word
      spans.push([glued.index, end0(glued), fk]);
      pos = end0(glued);
      continue;
    }
    const w = strip(strip(words[i]), `${CLOSE}«(“‘[ `); // the word alone: labellers often add its punctuation, in another form
    if (!w || isDigits(w)) return null; // no word, or the marker itself given as the word
    const hit = findWord(text, w, pos);
    if (hit === null) return null;
    const e = hit[1];
    let tEnd = e;
    while (tEnd < text.length && !isspace(text[tEnd])) tEnd++;
    if (text.slice(e, tEnd).includes(MARK)) { // the image search found this same marker after the word
      text = text.slice(0, e) + text.slice(e, tEnd).replaceAll(MARK, '') + text.slice(tEnd);
    }
    fk = faNum(k);
    const [p, q] = markerSpan(text, hit[1]);
    text = text.slice(0, p) + fk + text.slice(q);
    const end = p + fk.length;
    if (end < text.length && isalpha(text[end])) text = `${text.slice(0, end)} ${text.slice(end)}`; // "گفت.»۱۰۸سپس"
    spans.push([p, end, fk]);
    pos = end;
  }
  const placed = new Set(spans.map((s) => s[2]));
  const cut = finditer(GLUED, text) // the same numbers glued elsewhere on the line: copies the OCR misplaced
    .filter((m) => placed.has(m[1]) && !spans.some(([a, b]) => a <= m.index && m.index < b)).map((m) => [m.index, end0(m)]);
  for (const [a, b] of cut.reverse()) text = text.slice(0, a) + text.slice(b);
  return text;
}

/** The book pages the labeller calls the table of contents (or a list of figures). @param {[any, number][]} pages */
export function contentsPages(pages) {
  return new Set(pages.filter(([L]) => (L.page.label_type ?? null) === 'contents').map(([, n]) => n));
}

/** The contents entries the labeller read on a contents page: (title, printed page or null, level). @param {any} L @returns {[string, number | null, number][]} */
export function tocEntries(L) {
  /** @type {[string, number | null, number][]} */
  const out = [];
  for (const e of or(L.page.label_toc ?? null, [])) {
    const title = pySplit(or(get(e, 't'), '')).join(' ');
    if (!title) continue;
    const pg = strip(or(get(e, 'pg'), ''), ' .-–');
    out.push([title, isDigits(pg) ? toI(pg) : null, pyInt(or(get(e, 'l'), 1))]);
  }
  return out;
}

const TRAILING_MARKER = pyRe(`(?<=\\S)[${DIGITS}]{1,2}$`);
/** @param {string} text */
const clean = (text) => sub(TRAILING_MARKER, '', pySplit(text.replaceAll(MARK, '')).join(' ')); // a note marker on the title

/**
 * {page number: start} (as `structure.chapterOpenings` gives them) for the labelled pages headed by a unit's title (a
 * level-1 heading among their first three lines, after the outline): its title, the label above it, the bylines and
 * sub-headings under it, the rest of the page. A part's title page opens a part.
 * @param {[any, number][]} pages @returns {Map<number, any>}
 */
export function openings(pages) {
  const starts = new Map();
  for (const [L, n] of pages) {
    if (L.kind !== 'text' || !L.labelled || !L.body.length) continue;
    const body = sorted(L.body, readingKey);
    const first = body.slice(0, 3).findIndex((l) => role(l) === 'heading' && l.level === 1);
    if (first < 0) continue;
    const run = [];
    for (const l of body.slice(first)) {
      if (!['heading', 'byline', 'epigraph'].includes(role(l))) break;
      run.push(l);
    }
    const titleLines = run.filter((l) => role(l) === 'heading' && l.level === 1);
    const head = titleLines[0];
    const after = run.filter((l) => role(l) === 'heading' && l.level !== 1);
    const bylines = run.filter((l) => ['byline', 'epigraph'].includes(role(l)));
    const title = clean(or(head.unit_title ?? null, '') || titleLines.map((l) => l.text).join(' '));
    let label = '';
    if (titleLines.length >= 2 && LABEL.test(strip(titleLines[0].text)) && pySplit(titleLines[0].text).length <= 3) {
      label = clean(titleLines[0].text);
    }
    // the outline's kind when there is one (a chapter's opening page that lists its sections looks like a part's page
    // to a reader of one page), else the page's
    let kind = head.unit_kind !== undefined ? head.unit_kind : ((L.page.label_type ?? '') === 'part' ? 'part' : '');
    kind = kind === 'part' ? 'part' : 'chapter';
    if (kind === 'part') { // what the part's page prints under its title (a section's title, text) stays its text
      starts.set(n, { kind: 'part', title, after_h2: after, bylines: [...body.slice(0, first), ...bylines],
        rest: body.slice(first + run.length) });
      continue;
    }
    // a note marker on the unit's title: kept, so the displayed heading links the note, when the title lines are the
    // whole title (a line the outline set to level 0 is gone from them: then the outline's title is shown)
    let marked = titleLines.filter((l) => truthy(l.markers));
    if (marked.length && new SequenceMatcher(clean(titleLines.map((l) => l.text).join(' ')), title).ratio() < 0.8) marked = [];
    for (const l of marked) {
      l.text = markedText(l);
      l.markers = [];
    }
    starts.set(n, { kind: 'chapter', title, label, title_lines: marked.length ? titleLines : [], after_h2: after,
      bylines: [...body.slice(0, first), ...bylines], rest: body.slice(first + run.length) });
  }
  return starts;
}

/**
 * {unit page: {number: (text, page)}}: the endnotes on the labelled pages, each list given to the unit it closes (the
 * last unit opened before it). @param {[any, number][]} pages @param {Map<number, any>} starts
 * @returns {Map<number | null, Map<number, [string, number]>>}
 */
export function endnotes(pages, starts) {
  /** @type {Map<number | null, Map<number, [string, number]>>} */
  const out = new Map();
  /** @type {number | null} */
  let unit = null;
  /** @type {number | null} */
  let last = null;
  for (const [L, n] of pages) {
    if (starts.has(n)) unit = n;
    const lines = L.endnote_lines ?? null;
    if (!lines || !lines.length) continue;
    const [lead, found] = split(lines);
    if (!out.has(unit)) out.set(unit, new Map());
    const notes = /** @type {Map<number, [string, number]>} */ (out.get(unit));
    if (lead.length && last !== null && notes.has(last)) {
      const [text, page] = /** @type {[string, number]} */ (notes.get(last));
      notes.set(last, [`${text} ${lead.join(' ')}`, page]);
    }
    for (const [k, text] of found) {
      if (!notes.has(k)) notes.set(k, [text, n]);
      last = k;
    }
  }
  return out;
}
