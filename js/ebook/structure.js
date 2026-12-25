// From ordered page layouts to a book: front matter, chapters, paragraphs, notes (parisaocr/ebook/structure.py).
//
// Everything is decided from line geometry relative to the page's text block, checked against the printed table of
// contents where the book has one:
//
// - The contents pages are parsed into (title, page, level) entries and left out of the text; a list of maps or
//   figures gives the captions of figure pages.
// - A chapter opens on a page without a running header whose text starts low. Its title block is the lines above the
//   first line of running text; the tallest of them are the title, and a label line ("فصل اول") above them joins it.
//   A contents entry on that page corrects or replaces the title.
// - A section heading is a short line of body size after a gap of a line or more, or a line that matches a contents
//   entry for that page.
// - A block quote is indented on both sides; verse is a line split by a wide gap in the middle (`l.split`, set by
//   the layout from `layout.hemistich_gap`).
// - A paragraph starts at an indented line or after a short line; a page that starts with an unindented line
//   continues the paragraph from the page before.
// - Two-column lists (bibliographies) pair each author with the lines beside and below it.
//
// Notes are read from below the separator rule, numbered as the page prints them; a line whose number does not
// continue the sequence is a continuation line ("ص ۱۱-۲۲"). Markers are the digits glued to a word ("غیره.۱") and the
// marks `markers` found in the image; a marker links to the note with its number on the same page, and an unnumbered
// mark to the next unlinked note.
//
// Python objects are plain objects (graph.js): a Line's x0, y0, x1, y1, h, w, yc and a Layout's width are the
// functions below. Start dicts ({kind, title, ...}) are plain objects; dicts that end up in the book are Maps.

import { make } from './graph.js';
import { RULES, insetQuotes, insetRun } from './rules.js';
import { metrics } from './layout.js';
import * as labels from './labels.js';
import * as marksMod from './marks.js';
import { splitNotes } from './notes.js';
import {
  SequenceMatcher, counter, floordiv, isalpha, len, max, mean, median, min, mostCommon, percentile, pyRe, round,
  sorted, split, strip, sub, sum, tupleKey,
} from './py.js';
import { DIGITS, asciiDigits, faNum, latinRatio, normalize, toInt } from './textutil.js';

// ---- copied from markers.js and source.js (being ported by others) -------------------------------------------------

/** markers.MARK: a marker whose digits are unknown. */
export const MARK = '\ue000';
/** markers.REREAD_BASE: chr(REREAD_BASE + n) is a marker read on its own as number n (1 to 999). */
export const REREAD_BASE = 0xe100;
/** markers.reread_number: the number a `reread_mark` character stands for, or null. @param {string} ch */
function rereadNumber(ch) {
  const n = ch.length === 1 ? /** @type {number} */ (ch.codePointAt(0)) - REREAD_BASE : 0;
  return n > 0 && n < 1000 ? n : null;
}
/** source.Line(text, bbox, conf, words, column=0, latin=False, split=None, row=-1). @param {Record<string, any>} f */
const Line = (f) => make('Line', { text: f.text, bbox: f.bbox, conf: f.conf, words: f.words, column: f.column ?? 0,
  latin: f.latin ?? false, split: f.split ?? null, row: f.row ?? -1 });

// ---- geometry (source.Line's and layout.Layout's properties) --------------------------------------------------------

const x0 = (/** @type {any} */ l) => l.bbox[0];
const y0 = (/** @type {any} */ l) => l.bbox[1];
const x1 = (/** @type {any} */ l) => l.bbox[2];
const y1 = (/** @type {any} */ l) => l.bbox[3];
const lh_ = (/** @type {any} */ l) => l.bbox[3] - l.bbox[1]; // Line.h

/**
 * Rule (the port's own, approved 2026-12-22): a picture of a text page whose caption no person decided takes the
 * lines read as captions (by a person or the labeller) that sit right under it, else right over it, and overlap it
 * across; a caption printed on more lines is taken whole. Caption lines the layout left inside the picture go with
 * it too. The lines leave the text for the picture's `caption`.
 * @param {any} L
 */
export function tieCaptions(L) {
  const isCap = (/** @type {any} */ l) => (l.forced ?? l.label_role ?? null) === 'caption';
  const lh = Math.max(1, L.lh || 0) || 30;
  for (const r of L.regions) {
    if (r.kind !== 'figure' || r.caption !== undefined) continue;
    const [bx0, by0, bx1, by1] = r.bbox;
    const slack = 0.1 * (bx1 - bx0);
    const across = (/** @type {any} */ l) => bx0 - slack <= (x0(l) + x1(l)) / 2 && (x0(l) + x1(l)) / 2 <= bx1 + slack;
    const pool = L.body.filter((/** @type {any} */ l) => isCap(l) && across(l));
    /** @param {number} dir 1 under the picture, -1 over it */
    const run = (dir) => {
      const near = (/** @type {any} */ l) => (dir > 0 ? y0(l) - by1 : by0 - y1(l));
      const first = sorted(pool.filter((/** @type {any} */ l) => near(l) >= -0.5 * lh && near(l) <= 2 * lh), near)[0];
      if (!first) return [];
      const got = [first];
      for (;;) { // the caption's next lines, each close to the last
        const last = got[got.length - 1];
        const gap = (/** @type {any} */ l) => (dir > 0 ? y0(l) - y1(last) : y0(last) - y1(l));
        const next = sorted(pool.filter((/** @type {any} */ l) => !got.includes(l) && gap(l) >= -0.5 * lh && gap(l) <= 1.2 * lh), gap)[0];
        if (!next) return got;
        got.push(next);
      }
    };
    let got = run(1);
    if (!got.length) got = run(-1);
    const own = r.lines.filter(isCap);
    if (!got.length && !own.length) continue;
    L.body = L.body.filter((/** @type {any} */ l) => !got.includes(l));
    r.lines = r.lines.filter((/** @type {any} */ l) => !own.includes(l));
    r.caption = sorted([...own, ...got], (/** @type {any} */ l) => [y0(l), -x1(l)]);
  }
}
const lw = (/** @type {any} */ l) => l.bbox[2] - l.bbox[0]; // Line.w
const yc = (/** @type {any} */ l) => (l.bbox[1] + l.bbox[3]) / 2;
const width = (/** @type {any} */ L) => Math.max(1.0, L.right - L.left); // Layout.width

// ---- the book model -------------------------------------------------------------------------------------------------

/** @param {string} id @param {number} page @param {number} num @param {string} text @param {{ltr?: boolean, linked?: boolean}} [o] */
const Note = (id, page, num, text, o = {}) => make('Note', { id, page, num, text, ltr: o.ltr ?? false, linked: o.linked ?? false });
const NoteRef = (/** @type {any} */ note) => make('NoteRef', { note });
const PageMark = (/** @type {number} */ number) => make('PageMark', { number });
/** Where the content of PDF page NUMBER begins: an anchor for the review panel's preview, not a page of the book. */
const PdfMark = (/** @type {number} */ number) => make('PdfMark', { number });
/** Left-to-right text inside a right-to-left paragraph. */
const Span = (/** @type {string} */ text) => make('Span', { text });
/**
 * kind: p quote verse poem h2 byline caption sep table figure gap bib lines mark sign.
 * @param {string} kind @param {any[]} [items] @param {boolean} [ltr] @param {Record<string, any>} [o]
 */
const Block = (kind, items = [], ltr = false, o = {}) => make('Block', {
  kind, items, ltr, rows: o.rows ?? [], image: o.image ?? null, anchors: o.anchors ?? [], lead: o.lead ?? '',
});
/** @param {string} title @param {number} page @param {Record<string, any>} [o] */
const Chapter = (title, page, o = {}) => make('Chapter', {
  title, page, label: o.label ?? '', heading: o.heading ?? [], blocks: o.blocks ?? [], notes: o.notes ?? [],
  kind: o.kind ?? 'chapter', part: o.part ?? '',
});
/** @param {string} title @param {number | null} page @param {number} level @param {string} [list] */
const TocEntry = (title, page, level, list = 'contents') => make('TocEntry', { title, page, level, list });
/** @param {any[]} chapters @param {any[]} toc @param {any} [cover] @param {Map<string, any>} [report] */
const Book = (chapters, toc, cover = null, report = new Map()) => make('Book', { chapters, toc, cover, report });

// ---- helpers --------------------------------------------------------------------------------------------------------

const PERSON = '\ue001', NOT_MARKER = '\ue002'; // labels.PERSON, labels.NOT_MARKER (labels imports this module)
const R1 = String.fromCharCode(REREAD_BASE + 1), R999 = String.fromCharCode(REREAD_BASE + 999);
export const MARKER = pyRe(
  `(?<=[^\\s${DIGITS}/\\-(])([${DIGITS}]{1,3})(?=[\\s.،؛:!?؟»«)\\]\\u200c]|$)`
  + `|(?<=[^\\s*])(\\*{1,3})(?=[\\s.،؛:!?؟»«)\\]]|$)|${MARK}|[${R1}-${R999}]`
  // loose: a marker the OCR set apart from its word, "کرمچاله‌ها ۱،", "گردید. ۱۵۲ مدّتی"; taken only when the page has
  // an unlinked note with that number
  + `|(?<=[^\\s${DIGITS}])\\s([${DIGITS}]{1,3})(?=[.،؛:!?؟»)\\]]|\\s*$)`
  + `|(?<=[.،؛:!؟»)])\\s([${DIGITS}]{1,3})(?=\\s)`, 'dg');
// the converter's marks, out of the text (str.translate(_UNMARK))
const UNMARK = new RegExp(`[${MARK}${PERSON}${NOT_MARKER}${R1}-${String.fromCharCode(REREAD_BASE + 999)}]`, 'gu');
const unmark = (/** @type {string} */ s) => s.replace(UNMARK, '');
const LABEL_WORDS = 'فصل|بخش|قسمت|گفتار|دفتر|پیوست|ضمیمه';
const LABEL = pyRe(`^(${LABEL_WORDS})\\s+\\S+`);
const BARE_LABEL = pyRe(`(${LABEL_WORDS})\\s+\\S+`); // fullmatch
const LEADERS = pyRe('(?:\\s*[.…·])+\\s*$|(?:\\s*[.…·]){2,}');
const END_PUNCT = ['.', '،', ':', '؛', '!', '»', ')'];
const IN_NUMBER = pyRe(`[${DIGITS}][.,،٫٬/ر]$`); // before digits that go on with a number
const FRACTION = pyRe(`[${DIGITS}]+/[${DIGITS}]+`);
const SEP_LINE = pyRe('[*٭✽✱\\s]+');
const FIGURE_LIST = /تصاویر|تصویرها|عکس|نقشه|اشکال|شکل|نمودار|جدول|جداول/u; // "فهرست نقشه‌ها" etc.

/** re.fullmatch @param {RegExp} re @param {string} s */
const fullmatch = (re, s) => new RegExp(`^(?:${re.source})$`, re.flags.replace(/[gd]/g, '')).exec(s);
/** str.endswith(tuple) @param {string} s @param {string[]} ends */
const endsWithAny = (s, ends) => ends.some((e) => s.endsWith(e));
/** Python's s[i] (a negative index counts from the end). @param {string} s @param {number} i */
const charAt = (s, i) => (i < 0 ? s[s.length + i] : s[i]) ?? '';
/** str.count(c) @param {string} s @param {string} c */
const count = (s, c) => s.split(c).length - 1;
/** How many characters of S are digits. @param {string} s */
const digitCount = (s) => [...s].filter((c) => DIGITS.includes(c)).length;

/**
 * Record what the converter made of an OCR line (`decisions` collects it for the review panel): its role, a heading's
 * level, whether it starts a paragraph. A line joined from pieces passes it on to them.
 * @param {any} l @param {string} role @param {number} [level] @param {any} [para]
 */
function decide(l, role, level = 0, para = null) {
  /** @type {[string, any][]} */
  const d = [['r', role]];
  if (level) d.push(['l', level]);
  if (para !== null) d.push(['p', Boolean(para)]);
  const parts = l.parts && l.parts.length ? l.parts : [l];
  parts.forEach((/** @type {any} */ x, /** @type {number} */ i) => {
    const m = new Map(d);
    if (i && para) m.set('p', false); // a paragraph starts at its first piece
    x.decided = m;
  });
}

/**
 * The note number a MARKER match stands for: its digits, or the count of its asterisks ("*", "**" number a page's
 * notes 1, 2); null for a mark found in the image.
 * @param {RegExpMatchArray} m
 */
export function markerNum(m) {
  if (m[1] || m[3] || m[4]) return toInt(m[1] || m[3] || m[4]);
  return m[2] ? m[2].length : null;
}

// Titles are compared with every contents entry on every page: the comparisons are kept (they are pure), and a
// threshold test first tries difflib's quick upper bounds, which rule most pairs out without the full comparison.
/** @type {Map<string, string>} */
const LETTERS = new Map();
/** @param {string} s */
function letters(s) {
  let r = LETTERS.get(s);
  if (r === undefined) {
    r = [...s].filter((c) => isalpha(c)).join('');
    if (LETTERS.size > 1 << 16) LETTERS.clear();
    LETTERS.set(s, r);
  }
  return r;
}

/** @type {Map<string, number>} */
const SIMILAR = new Map();
/** @param {string} a @param {string} b */
function similar(a, b) {
  const key = `${a}\u0000${b}`;
  let r = SIMILAR.get(key);
  if (r === undefined) {
    const la = letters(a), lb = letters(b);
    r = la && lb ? new SequenceMatcher(la, lb, false).ratio() : 0.0;
    if (SIMILAR.size > 1 << 18) SIMILAR.clear();
    SIMILAR.set(key, r);
  }
  return r;
}

/** SequenceMatcher(None, A, B).quick_ratio(): the letters in common, in any order. @param {string[]} a @param {string[]} b */
function quickRatio(a, b) {
  /** @type {Map<string, number>} */
  const full = new Map();
  for (const c of b) full.set(c, (full.get(c) ?? 0) + 1);
  /** @type {Map<string, number>} */
  const avail = new Map();
  let matches = 0;
  for (const c of a) {
    const n = avail.has(c) ? /** @type {number} */ (avail.get(c)) : (full.get(c) ?? 0);
    avail.set(c, n - 1);
    if (n > 0) matches++;
  }
  const t = a.length + b.length;
  return t ? (2.0 * matches) / t : 1.0;
}

/**
 * SequenceMatcher(None, A, B).ratio() >= T for letter strings, its quick upper bounds tried first.
 * @param {string} a @param {string} b @param {number} t
 */
function atLeast(a, b, t) {
  const ca = [...a], cb = [...b];
  const n = ca.length + cb.length;
  if (n && (2.0 * Math.min(ca.length, cb.length)) / n < t) return false; // SequenceMatcher.real_quick_ratio
  return quickRatio(ca, cb) >= t && new SequenceMatcher(ca, cb, false).ratio() >= t;
}

/** similar(A, B) >= T. @param {string} a @param {string} b @param {number} t */
function similarAtLeast(a, b, t) {
  const la = letters(a), lb = letters(b);
  if (!(la && lb)) return 0.0 >= t;
  return atLeast(la, lb, t);
}

/** @type {Map<string, boolean>} */
const TITLE_START = new Map();
/** One title is the other's beginning, letters compared (a long title cut short in the contents). @param {string} a @param {string} b */
function titleStart(a, b) {
  const key = `${a}\u0000${b}`;
  let r = TITLE_START.get(key);
  if (r === undefined) {
    const [p, q] = sorted([[...letters(a)], [...letters(b)]], (x) => x.length);
    r = p.length >= 5 && atLeast(p.join(''), q.slice(0, p.length).join(''), 0.85);
    if (TITLE_START.size > 1 << 18) TITLE_START.clear();
    TITLE_START.set(key, r);
  }
  return r;
}

/** @type {Map<string, boolean>} */
const SAME_TITLE = new Map();
/** Titles with the same number, if any, and nearly the same letters ("فصل ۱" is not "فصل ۱۰"). @param {string} a @param {string} b */
function sameTitle(a, b) {
  const key = `${a}\u0000${b}`;
  let r = SAME_TITLE.get(key);
  if (r === undefined) {
    const digits = [a, b].map((x) => asciiDigits([...x].filter((c) => DIGITS.includes(c)).join('')));
    r = digits[0] === digits[1] && similarAtLeast(a, b, 0.8);
    if (SAME_TITLE.size > 1 << 18) SAME_TITLE.clear();
    SAME_TITLE.set(key, r);
  }
  return r;
}

/** Centred on the page (not only inside the text block): both margins wide and about equal. @param {any} line @param {number} W @param {number} [tol] */
function centered(line, W, tol = 0.08) {
  const left = x0(line) / W, right = 1 - x1(line) / W;
  return left > 0.12 && right > 0.12 && Math.abs(left - right) < tol;
}

/** Lines grouped into rows by vertical centre, each row ordered right to left. @param {any[]} lines @param {number} [tol] @returns {any[][]} */
function rows(lines, tol = 0.5) {
  /** @type {any[][]} */
  const out = [];
  for (const l of sorted(lines, yc)) {
    const row = out.find((r) => Math.abs(yc(r[0]) - yc(l)) < tol * Math.max(lh_(r[0]), lh_(l)));
    if (row) row.push(l);
    else out.push([l]);
  }
  return out.map((r) => sorted(r, (l) => -x1(l)));
}

// ---- table of contents ----------------------------------------------------------------------------------------------

/** A page number in a contents line: "..۱۰۲", "- ۲۱۵", "۳.۹" (a Persian zero is a dot). @param {string} text */
function tocNumber(text) {
  const t = strip(text, ' .…-–—:');
  if (!t || len(t) > 5 || ![...t].every((c) => `${DIGITS}.`.includes(c))) return null;
  return parseInt(asciiDigits(t.replaceAll('.', '0')), 10);
}

const TRAILING = pyRe(`(?:[.…\\s\\-–|]+)([${DIGITS}][${DIGITS}.]*)\\s*$`);
/** @param {string} text @returns {[string, number | null]} */
function trailingNumber(text) {
  const m = TRAILING.exec(text);
  if (m && tocNumber(m[1]) !== null) return [text.slice(0, m.index), tocNumber(m[1])];
  return [text, null];
}

const LEADER_RUN = /[.…]{3,}|\|/u;
/**
 * A contents page: page numbers beside most entries (in a column, or after leader dots or a bar), under a heading
 * "فهرست ...", continuing a contents page, or rising down the page. Near the start of the book (EARLY), a page headed
 * "فهرست" whose lines are short entries is a contents page without page numbers, and so is a page of short entries
 * that continues one.
 * @param {any} L @param {boolean} prevIsToc @param {boolean} [early]
 */
export function isTocPage(L, prevIsToc, early = false) {
  if (L.kind !== 'text' || L.body.length < 5) return false;
  const W = L.page.width;
  if (early) {
    const lines = sorted(L.body, y0);
    const widest = Math.max(...lines.map(lw));
    const short = lines.slice(1).filter((l) => lw(l) < 0.85 * widest).length >= 0.7 * (lines.length - 1);
    const headed = strip(lines[0].text).startsWith('فهرست') && split(lines[0].text).length <= 3;
    if (short && lines.length >= 5 && (headed || prevIsToc)) return true;
  }
  const nums = L.body.filter((/** @type {any} */ l) => tocNumber(l.text) !== null && lw(l) < 0.12 * W);
  const trailing = L.body.filter((/** @type {any} */ l) => trailingNumber(l.text)[1] !== null && LEADER_RUN.test(l.text));
  if (nums.length + trailing.length < Math.max(4, (0.3 * L.body.length) / 2)) return false;
  if (prevIsToc || sorted(L.body, y0).slice(0, 3).some((l) => strip(l.text).startsWith('فهرست'))) return true;
  const pages = sorted([...nums, ...trailing], y0).map((l) => (nums.includes(l) ? tocNumber(l.text) : trailingNumber(l.text)[1]));
  let rising = 0;
  for (let i = 1; i < pages.length; i++) if (/** @type {number} */ (pages[i]) >= /** @type {number} */ (pages[i - 1])) rising++;
  return pages.length >= 5 && pages.length >= 0.5 * L.body.length && rising >= 0.8 * (pages.length - 1);
}

const LEADERS_END = /[.…]\s*$/u;
/**
 * Entries of one contents page, and the list kind in force at its end ("contents" or "figures").
 * @param {any} L @param {string} listKind @returns {[any[], string]}
 */
export function parseToc(L, listKind) {
  const W = L.page.width;
  const nums = L.body.filter((/** @type {any} */ l) => tocNumber(l.text) !== null && lw(l) < 0.12 * W);
  const joinText = (/** @type {any[]} */ r) => r.map((l) => l.text).join(' ');
  // left out: the column heading ("صفحه") and lines in another script (an imprint of the original edition printed
  // under the contents)
  const rws = rows(L.body.filter((/** @type {any} */ l) => !nums.includes(l)))
    .filter((r) => !['صفحه', 'صفحات', 'ص'].includes(strip(joinText(r))) && latinRatio(joinText(r)) <= 0.5);
  const near = (/** @type {any} */ n, /** @type {any[]} */ r) => Math.abs(yc(n) - yc(r[0])) < 0.6 * Math.max(lh_(n), lh_(r[0]));
  const numbered = (/** @type {any[]} */ r) => nums.some((/** @type {any} */ n) => near(n, r)) || trailingNumber(joinText(r))[1] !== null;
  const entryRows = rws.filter(numbered).length ? rws.filter(numbered) : rws; // the margins of the list are those of its entries
  const right = entryRows.length ? Math.max(...entryRows.map((r) => x1(r[0]))) : 0;
  const left = entryRows.length ? Math.min(...entryRows.map((r) => Math.min(...r.map(x0)))) : 0;
  // a row of a contents page set in two columns holds two entries: read right to left, each title ends at the page
  // number to its left
  /** @type {[any[], any][]} */
  let splitRows = [];
  for (const r of rws) {
    const numsIn = sorted(nums.filter((/** @type {any} */ n) => near(n, r)), (n) => -x1(n));
    if (numsIn.length >= 2) {
      /** @type {[any[], any][]} */
      const parts = [];
      /** @type {any[]} */
      let cur = [];
      for (const x of sorted([...r, ...numsIn], (l) => -x1(l))) {
        if (numsIn.includes(x)) {
          if (cur.length) parts.push([cur, x]);
          cur = [];
        } else cur.push(x);
      }
      if (cur.length) parts.push([cur, null]);
      if (parts.length >= 2) splitRows.push(...parts); // a title on each side of a page number: two entries
      else splitRows.push([r, null]);
    } else splitRows.push([r, null]);
  }
  const paired = splitRows.some(([, num]) => num !== null);
  if (paired) {
    // column by column: entries of the right column first
    splitRows = sorted(splitRows, (sn) => [-round(x1(sn[0][0]) / (0.25 * W)), yc(sn[0][0])]);
  }
  /** @type {[string, number | null, number, boolean, boolean, string, number][]} */
  let raw = [];
  const used = new Set();
  for (const [r, pairNum] of splitRows) {
    let text = strip(joinText(r));
    if (text.startsWith('فهرست') && centered(r[0], W, 0.15) && r.length === 1) {
      listKind = FIGURE_LIST.test(text) ? 'figures' : 'contents';
      continue;
    }
    let num = pairNum;
    if (!num) {
      const cands = nums.filter((/** @type {any} */ n) => !used.has(n) && near(n, r));
      num = cands.length ? min(cands, (n) => Math.abs(yc(n) - yc(r[0]))) : null;
    }
    if (num !== null) used.add(num);
    let page = num ? tocNumber(num.text) : null;
    if (page === null) [text, page] = trailingNumber(text);
    const leaders = LEADERS_END.test(text);
    const title = strip(sub(LEADERS, ' ', text), ' .…:|');
    const level = right - x1(r[0]) < 0.04 * W ? 1 : 2;
    const full = Math.min(...r.map(x0)) - left < 0.05 * W;
    raw.push([title, page, level, leaders, full, listKind, yc(r[0])]);
  }
  // a page number whose title the OCR did not read: an entry without a title, placed by its number
  for (const n of nums) if (!used.has(n)) raw.push(['', tocNumber(n.text), 1, false, false, listKind, yc(n)]);
  if (!paired) raw = sorted(raw, (x) => x[6]);
  /** @type {any[]} */
  const entries = [];
  raw.forEach(([title, page, level, , , kind], i) => {
    const last = entries[entries.length - 1];
    if (entries.length && last.page === null && last.level === level && raw[i - 1][4] && !raw[i - 1][3] && page !== null) {
      last.title += ` ${title}`; // a title wrapped onto a second row
      last.page = page;
      return;
    }
    entries.push(TocEntry(title, page, level, kind));
  });
  return [entries, listKind];
}

/**
 * A contents page number smaller than one listed before it is misread, usually cut short ("۹" for "۳۰۹" on a small
 * scan); it is dropped rather than sending a chapter to the wrong page. @param {any[]} entries
 */
function dropUnordered(entries) {
  for (const kind of ['contents', 'figures']) {
    let top = 0;
    for (const e of entries) {
      if (e.list === kind && e.page !== null) {
        if (e.page < top) e.page = null;
        else top = e.page;
      }
    }
  }
}

const BARE_ENTRY = pyRe(`(${LABEL_WORDS})(?:\\s+[${DIGITS}]{1,3})?`);
/**
 * Chapters listed by their label alone ("فصل") when the OCR lost the chapter number after it (large or bold digits):
 * numbered in the order of the list, which is the order of the chapters. @param {any[]} entries
 */
function numberBareLabels(entries) {
  /** @type {Map<string, any[]>} */
  const groups = new Map();
  for (const e of entries) {
    const m = fullmatch(BARE_ENTRY, strip(e.title));
    if (e.list === 'contents' && m) {
      if (!groups.has(m[1])) groups.set(m[1], []);
      /** @type {any[]} */ (groups.get(m[1])).push(e);
    }
  }
  for (const [label, es] of groups) {
    if (es.length >= 2 && es.some((e) => strip(e.title) === label)) es.forEach((e, i) => { e.title = `${label} ${faNum(i + 1)}`; });
  }
}

/**
 * A leader dot next to the number reads as a Persian zero: "۱۸۰۰" for 180. Such numbers are too large for the book or
 * break the order of the list. @param {any[]} entries @param {number} maxPage
 */
function fixTocNumbers(entries, maxPage) {
  for (const kind of ['contents', 'figures']) {
    const es = entries.filter((e) => e.list === kind && e.page !== null);
    es.forEach((e, i) => {
      const nx = es.slice(i + 1).find((x) => x.page <= maxPage);
      const nxt = nx ? nx.page : null;
      if (e.page % 10 === 0 && (e.page > maxPage || (nxt !== null && e.page > nxt && floordiv(e.page, 10) <= nxt))) {
        e.page = floordiv(e.page, 10);
      }
      if (e.page > maxPage) e.page = null;
    });
  }
}

// ---- chapter openings -----------------------------------------------------------------------------------------------

/**
 * (before, title, after, rest) of a chapter opening: the lines above the first line of running text, split around the
 * title (its tallest lines, with a label line such as "فصل اول" above them). @param {any} L
 * @returns {[any[], any[], any[], any[]] | null}
 */
export function titleBlock(L) {
  const body = sorted(L.body, y0).filter((l) => (lh_(l) >= 0.5 * L.lh || len(l.text) > 2) && l.conf >= 85);
  const pitch = L.pitch || 1.3 * L.lh;
  let k = body.findIndex((l, i) => lw(l) >= 0.75 * width(L) && lh_(l) < 1.3 * L.lh
    && (i + 1 === body.length || yc(body[i + 1]) - yc(l) < 1.25 * pitch));
  if (k < 0) k = body.length;
  const head = body.slice(0, k);
  if (!head.length) return null;
  const big = head.map((l) => lh_(l) >= 1.1 * L.lh);
  let a, b;
  if (big.some((x) => x)) {
    a = b = big.indexOf(true);
    if (LABEL.test(head[a].text) && a + 1 < head.length && big[a + 1]) b += 1; // a large label ("فصل ۳") and the title under it
    // further title lines follow closely; a large line after a gap is an epigraph or a subtitle
    while (b + 1 < head.length && big[b + 1] && y0(head[b + 1]) - y1(head[b]) < 0.8 * lh_(head[b])) b += 1;
  } else {
    a = head.findIndex((l) => centered(l, L.page.width, 0.15));
    if (a < 0) a = 0;
    b = a;
  }
  if (a === b && LABEL.test(head[a].text) && split(head[a].text).length <= 3 && a + 1 < head.length) {
    b += 1; // a label alone ("فصل اوّل"): the line under it is the title, in type no larger than the text
  }
  while (a > 0 && LABEL.test(head[a - 1].text) && y0(head[a]) - y1(head[a - 1]) < 4 * L.lh) a -= 1;
  return [head.slice(0, a), head.slice(a, b + 1), head.slice(b + 1), body.slice(k)];
}

// ---- two-column lists -----------------------------------------------------------------------------------------------

/** For a list set in two columns (author | entry), the x range between them; null otherwise. @param {any} L @param {any[]} lines @returns {[number, number] | null} */
function twoColumns(L, lines) {
  const W = L.page.width;
  if (lines.length < 6) return null;
  const narrow = lines.filter((l) => lw(l) < 0.65 * W); // long author lines may cross the gutter
  if (narrow.length < 0.6 * lines.length) return null;
  const n = W + 1;
  const cover = new Int32Array(n);
  for (const l of narrow) {
    const a = Math.max(0, x0(l)), b = x1(l) < 0 ? Math.max(0, n + x1(l)) : Math.min(x1(l), n);
    for (let x = a; x < b; x++) cover[x] += 1;
  }
  const limit = Math.max(1, Math.trunc(0.08 * narrow.length));
  const ok = Array.from(cover, (c) => c <= limit);
  for (let x = 0; x < Math.min(n, Math.trunc(0.15 * W)); x++) ok[x] = false;
  for (let x = Math.trunc(0.85 * W); x < n; x++) ok[x] = false;
  // runs of ok: [start, end)
  /** @type {[number, number][]} */
  const runs = [];
  let s = -1;
  for (let x = 0; x <= n; x++) {
    const v = x < n && ok[x];
    if (v && s < 0) s = x;
    else if (!v && s >= 0) { runs.push([s, x]); s = -1; }
  }
  if (!runs.length) return null;
  const [a, b] = max(runs, (r) => r[1] - r[0]);
  if (b - a < 0.04 * W) return null;
  const right = lines.filter((l) => x0(l) >= a);
  const left = lines.filter((l) => x1(l) <= b);
  if (right.length < 3 || left.length < 3) return null;
  return [a, b];
}

/**
 * Pieces of one printed line that the OCR returned separately (split around a stacked fraction), joined right to
 * left; a fraction bar read as "-" after the fraction is dropped. Pieces a person gave different roles (review panel)
 * stay apart; a line joined takes the role a person gave its pieces, and starts a paragraph where they started one.
 * @param {any[]} lines
 */
function joinRows(lines) {
  const forced = (/** @type {any} */ x) => x.forced ?? null;
  /** @type {any[][]} */
  const rws = [];
  /** @type {any[]} */
  const out = [];
  for (const l of sorted(lines, y0)) {
    const row = rws.find((r) => {
      const ry0 = Math.max(...r.map(y0)), ry1 = Math.min(...r.map(y1));
      const roles = new Set([...r, l].map(forced));
      roles.delete(null);
      return Math.min(ry1, y1(l)) - Math.max(ry0, y0(l)) > 0.5 * Math.min(lh_(l), Math.min(...r.map(lh_)))
        && r.every((x) => Math.min(x1(l), x1(x)) - Math.max(x0(l), x0(x)) < 0.2 * Math.min(lh_(l), lh_(x)))
        && roles.size <= 1;
    });
    if (row) row.push(l);
    else rws.push([l]);
  }
  for (let r of rws) {
    if (r.length === 1) {
      out.push(r[0]);
      continue;
    }
    r = sorted(r, (l) => -x1(l));
    /** @type {string[]} */
    const texts = [];
    r.forEach((l, i) => {
      let t = strip(l.text);
      if (i && fullmatch(FRACTION, texts[texts.length - 1]) && t.startsWith('-')) t = strip(t.slice(1));
      texts.push(t);
    });
    const box = [Math.min(...r.map(x0)), Math.min(...r.map(y0)), Math.max(...r.map(x1)), Math.max(...r.map(y1))];
    const words = r.flatMap((l) => sorted(l.words, (w) => -w.bbox[2]));
    const joined = Line({ text: texts.join(' '), bbox: box, conf: Math.min(...r.map((l) => l.conf)), words, latin: r.every((l) => l.latin) });
    joined.parts = r.flatMap((l) => (l.parts && l.parts.length ? l.parts : [l]));
    const mine = r.filter((x) => forced(x) !== null);
    if (mine.length) { // the role a person gave its pieces
      joined.forced = mine[0].forced;
      joined.forced_fields = new Set(r.flatMap((x) => [...(x.forced_fields ?? [])]));
      if ('level' in mine[0]) joined.level = mine[0].level;
    }
    let pf = r[0].para_forced ?? null; // a line starts a paragraph at its first piece; a later one can only start one
    if (pf === null && r.slice(1).some((x) => x.para_forced)) pf = true;
    if (pf !== null) joined.para_forced = pf;
    if ((r[0].para_snap ?? null) !== null) joined.para_snap = r[0].para_snap;
    out.push(joined);
  }
  return sorted(out, y0);
}

// ---- the assembler --------------------------------------------------------------------------------------------------

/** Python's str() of a page key: a page kept without a number has a float key ("46.0"). @param {number} n @param {Set<number>} floats */
const pageStr = (n, floats) => (floats.has(n) && Number.isInteger(n) ? `${n}.0` : String(n));

const ROLE_SKIP = ['figure', 'table', 'contents', 'noise', 'header', 'pagenum', 'note', 'endnote'];

export class Assembler {
  /**
   * @param {any[]} toc @param {Map<number, string>} figCaptions @param {[number, number][]} missing
   * @param {number} [indent] @param {boolean} [poetry] @param {Set<number>} [floats] page keys that are floats in Python
   */
  constructor(toc, figCaptions, missing, indent = 0.04, poetry = false, floats = new Set()) {
    this.toc = toc.filter((e) => e.list === 'contents');
    this.fig_captions = figCaptions;
    this.missing = missing;
    this.indent = indent; // the book's paragraph indent, as a share of the text width
    this.poetry = poetry; // a book of verse: its pages are verse unless set as justified prose
    this.floats = floats;
    /** @type {any[]} */
    this.chapters = [];
    /** @type {any} */
    this.chapter = null;
    /** @type {number[]} */
    this.pending = []; // PDF pages whose content begins with the next content placed (`anchorNext`)
    /** @type {Set<number>} */
    this.placed = new Set(); // PDF pages whose anchor is placed
    /** @type {any} */
    this._para = null; // the open paragraph Block
    this.para_lines = 0; // its number of lines; a quote: clearly indented
    this.para_strong = false;
    /** @type {any[]} */
    this.deferred = []; // figures waiting for the open paragraph to end
    /** @type {Map<number, Map<number, any>>} */
    this.notes_by_page = new Map();
    /** @type {any} */
    this.last_note = null;
    this.max_note = 0; // the highest note number read so far
    /** @type {Map<number, number>} */
    this.last_linked = new Map();
    /** @type {Map<number, Set<number | null>>} */
    this.explicit = new Map();
    /** @type {Map<number, Set<number>>} */
    this.lone = new Map(); // {page: [a marker without a note, the number of the note it belongs to]} (`pairLone`)
    this.claimed = new Map(); // {page: note numbers whose markers a person placed}
    this.prev_ended = true;
    /** @type {Map<string, any>} */
    this.report = new Map([['headings', []], ['unlinked_notes', []], ['stray_markers', []], ['toc_unmatched', []],
      ['dropped', []], ['verse', 0], ['poem', 0], ['tables', 0], ['figures', 0], ['quotes', 0], ['endnotes', 0],
      ['unlinked_endnotes', 0]]);
    /** @type {Map<any, Map<number, [string, number]>>} */
    this.endnotes = new Map(); // {unit page: {number: (text, page)}}: endnote lists a page labeller found
    /** @type {Map<number, any>} */
    this.unit_notes = new Map(); // the open unit's endnotes, {number: Note}
    /** @type {any} */
    this.quote_line = null;
  }

  /** @param {string} key @param {number} d */
  count(key, d = 1) { this.report.set(key, this.report.get(key) + d); }

  // -- output --
  closePara() {
    if (this.para !== null) {
      if (this.para.kind === 'quote' && this.para_lines === 1 && !this.para_strong) {
        // one line indented a little more than the paragraphs: a short paragraph (dialogue), as the indents of one
        // book vary by a percent or two
        this.para.kind = 'p';
        this.count('quotes', -1);
        if (this.quote_line !== null) decide(this.quote_line, 'body', 0, true); // recorded as it is shown (the review panel)
      }
      this.chapter.blocks.push(this.para);
      this.para = null;
    }
    if (this.deferred.length) {
      this.chapter.blocks.push(...this.deferred);
      this.deferred = [];
    }
  }

  /** @param {any} block */
  add(block) {
    this.closePara();
    this.anchor(block);
    this.chapter.blocks.push(block);
  }

  /** @param {string} title @param {number} page @param {string} [kind] @param {string} [label] @param {any[] | null} [heading] */
  newChapter(title, page, kind = 'chapter', label = '', heading = null) {
    this.closePara();
    this.flushEndnotes();
    this.chapter = Chapter(normalize(title), page, { label, heading: heading && heading.length ? heading : [], kind });
    this.chapters.push(this.chapter);
    const listed = this.endnotes.get(page) ?? new Map();
    this.unit_notes = new Map(sorted([...listed], (e) => e[0]).map(([k, [text, p]]) => [k,
      Note(`e${pageStr(page, this.floats)}-${k}`, p, k, text, { ltr: latinRatio(text) > 0.5 })]));
    this.count('endnotes', this.unit_notes.size);
  }

  /** The open unit's endnotes no marker linked: kept after its text, as notes without a reference. */
  flushEndnotes() {
    for (const note of this.unit_notes.values()) {
      if (!note.linked && this.chapter !== null) {
        this.chapter.notes.push(note);
        this.count('unlinked_endnotes');
      }
    }
    this.unit_notes = new Map();
  }

  // -- inline text and footnote markers --
  /** @param {string} text @param {number} pageNo @param {boolean} [ltr] @returns {any[]} */
  inline(text, pageNo, ltr = false) {
    text = normalize(text);
    if (ltr && !text.includes(PERSON)) {
      text = unmark(text);
      return text ? [Span(text)] : [];
    }
    const notes = this.notes_by_page.get(pageNo) ?? new Map();
    const claimed = this.claimed.get(pageNo) ?? new Set(); // notes whose markers a person placed: linked there alone
    /** @type {any[]} */
    let items = [];
    let pos = 0;
    const unitNotes = this.unit_notes;
    for (const m of text.matchAll(MARKER)) {
      const start = /** @type {number} */ (m.index), end = start + m[0].length;
      const idx = /** @type {any} */ (m).indices;
      const g = [1, 2, 3, 4].find((i) => m[i]);
      const at = g !== undefined ? idx[g][0] : start;
      const before = at > 0 ? text.slice(at - 1, at) : '';
      if (before === NOT_MARKER || (ltr && before !== PERSON)) continue; // digits a person left as text; in a left-to-right line, only a person's markers
      const last = this.last_linked.get(pageNo) ?? 0;
      const explicit = this.explicit.get(pageNo) ?? new Set();
      const fk = sorted([...notes.keys()]).find((k) => k > last && !notes.get(k).linked && !explicit.has(k) && !claimed.has(k));
      const following = fk !== undefined ? notes.get(fk) : null;
      const hint = rereadNumber(m[0]);
      /** @type {any} */
      let note;
      const num = markerNum(m);
      if (hint !== null) { // a raised mark read on its own: the note of its number if that one is free, else as an unread mark
        note = notes.get(hint) ?? null;
        if (note === null || note.linked || claimed.has(hint)) {
          note = following;
          if (note === null) {
            items.push(text.slice(pos, start));
            pos = end;
            continue;
          }
        }
      } else if (before === PERSON) { // a marker a person placed: the note of its number, as given
        note = notes.get(num) ?? null;
        if ((note === null || note.linked) && unitNotes.has(num) && !unitNotes.get(num).linked) {
          note = unitNotes.get(num); // an endnote of the unit
          this.chapter.notes.push(note);
        }
        if (note === null || note.linked) {
          this.report.get('stray_markers').push([pageNo, m[0], unmark(text.slice(Math.max(0, start - 25), end + 5))]);
          continue;
        }
      } else if (m[0] === MARK) {
        note = following;
        if (note === null) {
          items.push(text.slice(pos, start));
          pos = end;
          continue;
        }
      } else if (claimed.has(/** @type {number} */ (num))) {
        continue; // the OCR's digits of a note whose marker a person placed elsewhere: text
      } else if (m[3] || m[4]) {
        note = notes.get(num) ?? null;
        if (note === null || note.linked) continue; // an ordinary number in the text
      } else {
        note = notes.get(num) ?? null;
        if ((note === null || note.linked) && unitNotes.has(num) && !unitNotes.get(num).linked) {
          note = unitNotes.get(num); // an endnote of the unit
          this.chapter.notes.push(note);
        }
        if (note === null || note.linked) {
          // after closing punctuation a digit is a marker, misread ("۲" for "۴")
          note = '.»،؛:!؟)'.includes(charAt(text, start - 1)) && charAt(text, start - 1) !== '' ? following : null;
          const lone = this.lone.get(pageNo);
          if (note === null && lone && lone[0] === m[0] && !notes.get(lone[1]).linked) note = notes.get(lone[1]);
          if (note === null) {
            if (notes.size) this.report.get('stray_markers').push([pageNo, m[0], text.slice(Math.max(0, start - 25), end + 5)]);
            continue;
          }
        }
      }
      items.push(text.slice(pos, start), NoteRef(note));
      note.linked = true;
      // for the page (not Python's): where each note was linked, by the text before its marker
      (this.ui_links ??= []).push([pageNo, note.num, unmark(text.slice(Math.max(0, start - 30), start))]);
      this.last_linked.set(pageNo, note.num);
      pos = end;
    }
    items.push(text.slice(pos));
    items = items.map((x) => (typeof x === 'string' ? unmark(x) : x));
    if (ltr) items = items.map((x) => (typeof x === 'string' ? Span(x) : x));
    return items.filter((x) => x !== '' && !(x.$type === 'Span' && !x.text));
  }

  /** The open paragraph Block. One that opens takes the pending anchors (`anchorNext`). */
  get para() { return this._para; }

  set para(block) {
    this._para = block;
    if (block !== null) this.anchor(block);
  }

  /** PDF page PDF has no PageMark to stand beside: its anchor goes with the next content placed. @param {number} pdf */
  anchorNext(pdf) { this.pending.push(pdf); }

  /** The pending anchors on BLOCK, which begins the content of their pages. @param {any} block */
  anchor(block) {
    if (this.pending.length) {
      block.anchors.push(...this.pending);
      for (const p of this.pending) this.placed.add(p);
      this.pending = [];
    }
  }

  /** @param {string} text @param {number} pageNo @param {string} [kind] @param {boolean} [ltr] @param {boolean} [strong] */
  paraAppend(text, pageNo, kind = 'p', ltr = false, strong = false) {
    if (this.para === null) {
      this.para = Block(kind, [], ltr);
      this.para_lines = 0;
      this.para_strong = strong;
    } else if (this.para.items.length) {
      const last = this.para.items[this.para.items.length - 1];
      if (!(typeof last === 'string' && (last.endsWith(' ') || last.endsWith('\u200c')))) this.para.items.push(' ');
      this.para.ltr = this.para.ltr && ltr;
    }
    /** @type {any[]} */
    let nw;
    if (this.para.ltr && !text.includes(PERSON)) nw = [unmark(text)]; // a left-to-right paragraph needs no spans
    else if (this.para.ltr) nw = this.inline(text, pageNo, true).map((x) => (x.$type === 'Span' ? x.text : x)); // with a person's markers: linked, without spans
    else nw = this.inline(text, pageNo, ltr);
    if (this.pending.length && nw.length) { // a page without a PageMark that goes on with the open paragraph
      nw = [...this.pending.map(PdfMark), ...nw];
      for (const p of this.pending) this.placed.add(p);
      this.pending = [];
    }
    this.para.items.push(...nw);
    this.para_lines += 1;
  }

  // -- notes --
  /** The page's notes, split by `notes.splitNotes` (numbers per page, per chapter or through the book). @param {any} L @param {number} n */
  readNotes(L, n) {
    const lines = rows(L.notes).flat();
    let [lead, found] = (L.label_notes ?? null) !== null ? L.label_notes : splitNotes(lines, this.max_note, width(L));
    for (const l of lines) {
      const x = l.note_start ?? null;
      for (const part of l.parts && l.parts.length ? l.parts : [l]) part.decided = new Map([['r', 'note'], ['n', x !== null ? x : 0]]);
    }
    for (const l of L.endnote_lines ?? []) l.decided = new Map([['r', 'endnote'], ['n', l.note_num || 0]]);
    if (lead.length) {
      if (this.last_note !== null && this.last_note.page >= n - 2) {
        this.last_note.text += ` ${lead.join(' ')}`; // a note continued from the previous page
      } else {
        found = [[0, lead.join(' '), false], ...found];
      }
    }
    /** @type {Map<number, any>} */
    const out = new Map();
    for (const [k, text] of found) {
      if (out.has(k)) {
        out.get(k).text += ` ${text}`;
        continue;
      }
      out.set(k, Note(`n${pageStr(n, this.floats)}-${k}`, n, k, text));
    }
    if (out.has(0) && out.size === 1) {
      // a page's only note, its number not read: number 1, so a marker found in the image links to it
      const note = out.get(0);
      out.delete(0);
      note.num = 1;
      note.id = `n${pageStr(n, this.floats)}-1`;
      out.set(1, note);
    }
    const numbered = found.filter(([k, , stars]) => !stars && k).map(([k]) => k);
    if (numbered.length) this.max_note = numbered[numbered.length - 1]; // the numbering in force: it may restart
    for (const note of out.values()) note.ltr = latinRatio(note.text) > 0.5;
    if (out.size) this.last_note = out.get(Math.max(...out.keys()));
    this.notes_by_page.set(n, out);
    /** @type {Set<number | null>} */
    const explicit = new Set();
    for (const l of L.body) {
      for (const m of l.text.matchAll(MARKER)) {
        const k = markerNum(m);
        if (m[0] !== MARK && out.has(/** @type {number} */ (k))) explicit.add(k);
      }
    }
    this.explicit.set(n, explicit);
    if (RULES.star) this.pairLone(L, n, out, explicit);
    return [...out.values()];
  }

  /**
   * The page's only note without a marker and its only marker without a note belong together, whatever the marker was
   * read as: `lone` keeps them for `inline`. @param {any} L @param {number} n @param {Map<number, any>} notes @param {Set<number | null>} explicit
   */
  pairLone(L, n, notes, explicit) {
    const free = [...notes.keys()].filter((k) => !explicit.has(k));
    if (free.length !== 1 || (this.claimed.get(n) ?? new Set()).size) return;
    const strays = [], used = new Set();
    for (const l of L.body) {
      for (const m of l.text.matchAll(MARKER)) {
        if (m[0] === MARK || rereadNumber(m[0]) !== null) return; // a mark found in the image: `inline` links it
        if (m[1] && (toInt(m[1]) === 0 || IN_NUMBER.test(l.text.slice(0, m.index)))) continue; // "۳۸۰,۰۰۰", "۵ر۲"
        if (!m[1] && !m[2]) continue;
        const k = /** @type {number} */ (markerNum(m));
        if (notes.has(k) && !used.has(k)) used.add(k); // that note's own marker; a second one like it has no note
        else if (!this.unit_notes.has(k)) strays.push(m[0]);
      }
    }
    if (strays.length === 1) this.lone.set(n, [strays[0], free[0]]);
  }

  /** Notes whose marker the page lost are attached at the end of the page's text. @param {number} n */
  linkLeftovers(n) {
    for (const note of (this.notes_by_page.get(n) ?? new Map()).values()) {
      if (note.linked) continue;
      const target = this.para ?? [...this.chapter.blocks].reverse().find((b) => ['p', 'quote', 'bib'].includes(b.kind)) ?? null;
      if (target === null) continue;
      target.items.push(NoteRef(note));
      note.linked = true;
      this.report.get('unlinked_notes').push([n, note.num, note.text.slice(0, 50)]);
    }
  }

  // -- headings --
  /** @param {string} text @param {number} n */
  tocScore(text, n) {
    const es = this.toc.filter((e) => e.page !== null && Math.abs(e.page - n) <= 1);
    return es.length ? Math.max(...es.map((e) => similar(text, e.title))) : 0.0;
  }

  /**
   * A page whose parts a person put in reading order (columns): each part is read as a page of its own, a paragraph
   * going on from one to the next. What lies in no part is read before them if it stands above them all, else after.
   * @param {any} L @param {number} n @param {any[]} lines
   */
  blocksPage(L, n, lines) {
    const boxes = /** @type {number[][]} */ (L.blocks), top = Math.min(...boxes.map((b) => b[1]));
    const partOf = (/** @type {number[]} */ b) => {
      const x = (b[0] + b[2]) / 2, y = (b[1] + b[3]) / 2;
      const k = boxes.findIndex((o) => o[0] <= x && x <= o[2] && o[1] <= y && y <= o[3]);
      return k >= 0 ? k + 1 : y < top ? 0 : boxes.length + 1;
    };
    for (let k = 0; k <= boxes.length + 1; k++) {
      const mine = lines.filter((l) => partOf(l.bbox) === k), regions = L.regions.filter((/** @type {any} */ r) => partOf(r.bbox) === k);
      if (!mine.length && !regions.length) continue;
      const part = { ...L, regions };
      if (k > 0 && k <= boxes.length && mine.length) { // its own margins and pitch
        const own = { ...L, body: sorted(mine, y0) };
        metrics(own);
        [part.left, part.right, part.lh, part.pitch] = [own.left, own.right, own.lh, own.pitch];
      }
      this.textPage(part, n, mine);
    }
  }

  // -- a text page --
  /** @param {any} L @param {number} n @param {any[]} lines */
  textPage(L, n, lines) {
    if (L.labelled) {
      // when the labeller's markers (with the notes already linked) account for every note of the page, a mark the image
      // search found elsewhere is a false one (a straight quote taken for a raised digit): it goes
      const notes = this.notes_by_page.get(n) ?? new Map();
      const wanted = new Set([...L.body, ...lines].flatMap((l) => l.markers ?? []));
      for (const [k, note] of notes) if (note.linked) wanted.add(k);
      const gate = notes.size > 0 && [...notes.keys()].every((k) => wanted.has(k));
      for (const l of lines) {
        l.drop_marks = gate;
        if (gate && (l.label_role ?? null) !== null && !(l.markers && l.markers.length) && l.text.includes(MARK)) l.text = unmark(l.text);
      }
    }
    for (const l of lines) { // the note markers a page labeller saw (or a person set), written into the text
      if ((l.markers && l.markers.length) || labels.exact(l)) {
        l.text = labels.markedText(l);
        l.markers = [];
      }
    }
    const speck = (/** @type {any} */ l) => lh_(l) < 0.5 * L.lh && len(l.text) <= 2 && (l.forced ?? null) === null;
    for (const l of lines) if (speck(l)) decide(l, 'noise'); // a speck, a stray mark
    lines = sorted(lines, y0).filter((l) => !speck(l));
    const cols = twoColumns(L, lines);
    if (cols) {
      this.listPage(L, n, lines, cols);
      return;
    }
    const W = L.page.width;
    lines = joinRows(lines);
    if (hangingPage(L, lines)) {
      this.hangingPage(L, n, lines);
      return;
    }
    if (poemPage(L, lines, this.indent) || (this.poetry && lines.length >= 4 && fullShare(L, lines) < 0.4)) {
      this.poemPage(L, n, lines);
      return;
    }
    const regions = sorted(L.regions, (r) => r.bbox[1]);
    /** @type {any} */
    let prev = null;
    /** @type {number | null} */
    let prevY1 = null;
    /** @type {any} */
    let afterTable = null;
    /** @type {Set<number>} */
    const skip = new Set();
    const Lw = width(L);
    const inset = RULES.quotes ? insetQuotes(L, lines, (l) => (l.forced ?? null) === null && [null, 'body', 'other'].includes(l.label_role ?? null)
      && (l.split ?? null) === null && l.conf >= 80 && !(l.latin || latinRatio(l.text) > 0.5)) : new Set();
    for (let idx = 0; idx < lines.length; idx++) {
      if (skip.has(idx)) continue;
      const l = lines[idx];
      while (regions.length && regions[0].bbox[1] < y0(l)) {
        const r = regions.shift();
        this.region(r, L, n);
        [prev, prevY1, afterTable] = [null, r.bbox[3], r.kind === 'table' ? r : null];
      }
      const ind = (L.right - x1(l)) / Lw;
      const sl = (x0(l) - L.left) / Lw;
      // space above the line, in line heights, as it would be in a book set with tight leading (0.2 = no extra
      // space): modern books set lines far apart, and their normal spacing is not a gap
      const gap = prevY1 !== null ? ((y0(l) - prevY1) - Math.max(0.0, (L.pitch || L.lh) - L.lh)) / L.lh + 0.2 : null;
      let text = strip(l.text);
      const ltr = l.latin || latinRatio(text) > 0.5;
      const nxt = idx + 1 < lines.length ? lines[idx + 1] : null;
      prevY1 = y1(l);
      const role = l.label_role ?? null;
      const forced = l.forced ?? null; // a role a person set on the review panel: body and quote go on below as the converter's own do
      if (forced !== null && forced !== 'body' && forced !== 'quote') {
        prev = this.forcedLine(L, n, lines, idx, skip, prev);
        afterTable = null;
        continue;
      }
      if (forced === null && (role === 'byline' || role === 'epigraph')) { // an author's name under a title, a motto
        this.add(Block('byline', this.inline(text, n)));
        decide(l, role);
        prev = null;
        continue;
      }
      if (forced === null && ((fullmatch(SEP_LINE, text) && count(text, '*') + count(text, '٭') >= 2)
        || (lw(l) < 0.2 * Lw && lh_(l) < 0.7 * L.lh && (l.conf < 85 || text.includes('*'))))) {
        // a section break: asterisks, or an ornament ("❋ ❋ ❋") the recognizer made letters of
        const blocks = this.chapter.blocks;
        if (!(blocks.length && blocks[blocks.length - 1].kind === 'sep' && this.para === null)) this.add(Block('sep'));
        decide(l, 'other');
        prev = null;
        continue;
      }
      if (forced === null && l.conf < 80 && (role === null || role === 'other' || role === 'figure')) {
        this.report.get('dropped').push([n, text]); // stamps, letterheads, handwriting, map labels
        decide(l, 'noise');
        continue;
      }
      if (forced === null && ind > 0.4 && sl < 0.1 && !ltr) {
        // a short line against the left margin: a signature, a place and date
        this.add(Block('sign', this.inline(text, n)));
        decide(l, 'other');
        prev = null;
        continue;
      }
      const tableBelow = regions.some((r) => r.kind === 'table' && r.bbox[1] - y1(l) > 0 && r.bbox[1] - y1(l) < 3 * L.lh);
      const blocks = this.chapter.blocks;
      if (forced === null && afterTable !== null && gap !== null && gap < 1.5 && sl > 0.3
        && this.para === null && blocks.length && blocks[blocks.length - 1].kind === 'table') {
        blocks[blocks.length - 1].items.push('\n', ...this.inline(text, n)); // the table's source line
        decide(l, 'caption');
        prev = null;
        continue;
      }
      if (forced === null && tableBelow && centered(l, W, 0.25)) {
        this.add(Block('caption', this.inline(text, n))); // the table's number and title
        decide(l, 'caption');
        prev = null;
        continue;
      }
      afterTable = null;
      if (forced === null && l.split !== null && l.split !== undefined) {
        const [first, second] = halves(l);
        if (this.para === null || this.para.kind !== 'verse' || l.para_forced) {
          this.closePara();
          this.para = Block('verse');
        }
        if ((first + second).includes(PERSON)) { // a person's markers: linked from the half they are in
          this.para.rows.push([this.inline(first, n), this.inline(second, n)]);
        } else {
          this.para.rows.push([unmark(first), unmark(second)]);
        }
        this.count('verse');
        decide(l, 'verse');
        prev = l;
        continue;
      }
      const score = this.tocScore(text, n);
      const geo = gap !== null && gap >= 1.0 && lh_(l) >= 0.97 * L.lh && l.conf >= 95 && sl > 0.05
        && len(text) < 100 && !endsWithAny(text, END_PUNCT) && (ind < 0.07 || centered(l, W))
        && len(letters(text)) >= 3 * digitCount(text); // not a row of figures
      const learnedHead = (l.p_head ?? null) !== null && l.p_head >= 0.5 && l.conf >= 85 && len(text) < 100;
      const label = l.label_role ?? null; // a page labeller's word decides
      const head = label !== null ? label === 'heading' : (geo || learnedHead || (score >= 0.6 && sl > 0.05 && (gap === null || gap > 0.5)));
      if (forced === null && !ltr && head) {
        if (nxt !== null && lh_(nxt) >= 0.97 * L.lh && (x0(nxt) - L.left) / Lw > 0.3
          && y0(nxt) - y1(l) < 0.6 * L.lh && this.tocScore(`${text} ${nxt.text}`, n) > score + 0.1) {
          text += ` ${strip(nxt.text)}`;
          skip.add(idx + 1);
          prevY1 = y1(nxt);
          decide(nxt, 'heading', 2);
        }
        this.add(Block('h2', this.inline(text, n)));
        this.report.get('headings').push([n, text, round(score, 2)]);
        decide(l, 'heading', 2);
        prev = null;
        continue;
      }
      if (forced === 'quote' || inset.has(l) || (forced === null && sl > 0.04 && (ind > this.indent + 0.02 || (
        ind > 0.75 * this.indent && lh_(l) < 0.92 * L.lh && lw(l) > 0.5 * Lw)))) {
        // indented further than a paragraph (or as far, in smaller type: told on long lines, as the box of a short
        // line is often lower than the type), and not reaching the left margin
        let nw = this.para === null || this.para.kind !== 'quote' || (gap !== null && gap > 0.9)
          || (prev !== null && x1(l) < x1(prev) - 0.02 * Lw);
        if ((l.para_forced ?? null) !== null) { // where a person starts (or not) a paragraph
          nw = l.para_forced || this.para === null || this.para.kind !== 'quote';
        }
        if (nw) {
          this.closePara();
          this.count('quotes');
        }
        this.paraAppend(text, n, 'quote', ltr, forced === 'quote' || inset.has(l) || ind > this.indent + 0.04);
        this.quote_line = l; // (a one-line quote becomes a paragraph: `closePara`)
        decide(l, 'quote', 0, nw);
        prev = l;
        continue;
      }
      let starts = ind > Math.min(0.05, Math.max(0.015, 0.6 * this.indent)) || this.para === null || this.para.kind !== 'p'
        || (prev !== null && (x0(prev) - L.left) / Lw > 0.06)
        || (prev === null && this.prev_ended) || (gap !== null && gap > 0.9);
      if ((l.para_forced ?? null) !== null) { // where a person starts (or not) a paragraph
        starts = l.para_forced || this.para === null || this.para.kind !== 'p';
      }
      if (starts) this.closePara();
      this.paraAppend(text, n, 'p', ltr);
      decide(l, 'body', 0, starts);
      prev = l;
    }
    for (const r of regions) this.region(r, L, n);
    const last = lines.length ? lines[lines.length - 1] : null;
    this.prev_ended = last === null || (x0(last) - L.left) / Lw > 0.06
      || Boolean(L.regions.length && L.regions[L.regions.length - 1].bbox[1] > y1(last));
  }

  /**
   * LINES[IDX], whose role a person set on the review panel: it goes where its role says; a heading printed on two
   * lines is one heading (the next ones joined go in SKIP); a paragraph starts where the person (or, before them, the
   * converter) started one. -> the line a next one continues, if any.
   * @param {any} L @param {number} n @param {any[]} lines @param {number} idx @param {Set<number>} skip @param {any} prev
   */
  forcedLine(L, n, lines, idx, skip, prev) {
    const l = lines[idx];
    const role = l.forced;
    let text = strip(l.text);
    const ltr = l.latin || latinRatio(text) > 0.5;
    let starts = l.para_forced ?? null;
    if (starts === null) starts = l.para_snap ?? null; // the converter's start, as the panel showed it
    if (ROLE_SKIP.includes(role) || !text) {
      decide(l, role); // not running text: the picture's or table's own, or out of the book
      return prev;
    }
    if (role === 'heading') {
      const run = [l];
      let k = idx + 1;
      while (k < lines.length && (lines[k].forced ?? null) === 'heading'
        && (lines[k].level ?? 0) === (l.level ?? 0)
        && y0(lines[k]) - y1(run[run.length - 1]) < 0.8 * Math.max(1.0, L.lh || lh_(run[run.length - 1]))) {
        run.push(lines[k]);
        skip.add(k);
        k += 1;
      }
      text = run.map((x) => strip(x.text)).join(' ');
      this.add(Block('h2', this.inline(text, n)));
      this.report.get('headings').push([n, unmark(text), 1.0]);
      for (const x of run) decide(x, 'heading', Math.max(2, l.level || 2));
      return null;
    }
    if (role === 'byline' || role === 'epigraph') {
      this.add(Block('byline', this.inline(text, n)));
      decide(l, role);
      return null;
    }
    if (role === 'caption') {
      this.add(Block('caption', this.inline(text, n)));
      decide(l, 'caption');
      return null;
    }
    if (role === 'verse') {
      if (l.split !== null && l.split !== undefined) {
        const [first, second] = halves(l);
        if (this.para === null || this.para.kind !== 'verse' || starts) {
          this.closePara();
          this.para = Block('verse');
        }
        if ((first + second).includes(PERSON)) { // a person's markers: linked from the half they are in
          this.para.rows.push([this.inline(first, n), this.inline(second, n)]);
        } else {
          this.para.rows.push([unmark(first), unmark(second)]);
        }
        this.count('verse');
      } else { // a line of verse set alone: a poem's line
        if (this.para === null || this.para.kind !== 'poem') {
          this.closePara();
          this.para = Block('poem');
        } else if (starts) {
          this.para.rows.push(''); // a stanza break
        }
        this.para.rows.push(this.inline(text, n, ltr));
        this.count('poem');
      }
      decide(l, 'verse', 0, starts);
      return l;
    }
    const kind = { quote: 'quote', reference: 'bib' }[/** @type {string} */ (role)] ?? 'p';
    if (starts === null) { // as the converter would start it
      const Lw = width(L);
      starts = this.para === null || this.para.kind !== kind
        || (Lw > 1 && (L.right - x1(l)) / Lw > Math.min(0.05, Math.max(0.015, 0.6 * this.indent)))
        || (prev !== null && Lw > 1 && (x0(prev) - L.left) / Lw > 0.06)
        || (prev === null && this.prev_ended);
    }
    if (starts || this.para === null || this.para.kind !== kind) {
      this.closePara();
      if (kind === 'quote') this.count('quotes');
    }
    this.paraAppend(text, n, kind, ltr, kind === 'quote');
    decide(l, role, 0, starts);
    return l;
  }

  /**
   * A list set with hanging indents (a bibliography): an unindented line starts an entry, indented lines continue it
   * (indented on the left for an English entry); a centred line heads the list.
   * @param {any} L @param {number} n @param {any[]} lines
   */
  hangingPage(L, n, lines) {
    /** @type {Set<number>} */
    const skip = new Set();
    const Lw = width(L);
    lines.forEach((l, idx) => {
      if (skip.has(idx)) return;
      if ((l.forced ?? null) !== null) { // a role a person set on the review panel
        this.forcedLine(L, n, lines, idx, skip, null);
        return;
      }
      const text = strip(l.text);
      if (l.conf < 80) {
        this.report.get('dropped').push([n, text]);
        decide(l, 'noise');
        return;
      }
      const ltr = latinRatio(text) > 0.5;
      const ind = (L.right - x1(l)) / Lw, sl = (x0(l) - L.left) / Lw;
      if (ind > 0.1 && sl > 0.1 && Math.abs(ind - sl) < 0.08 && len(text) < 60) {
        this.add(Block('h2', this.inline(text, n)));
        this.report.get('headings').push([n, text, 0]);
        decide(l, 'heading', 2);
        return;
      }
      let nw = (ltr ? sl : ind) <= 0.02 || this.para === null || this.para.kind !== 'bib';
      if ((l.para_forced ?? null) !== null) { // where a person starts (or not) an entry
        nw = l.para_forced || this.para === null || this.para.kind !== 'bib';
      }
      if (nw) {
        this.closePara();
        this.para = Block('bib', [], ltr);
        this.para_lines = 0;
        this.para_strong = false;
      }
      this.paraAppend(text, n, 'bib', ltr);
      decide(l, 'reference', 0, nw);
    });
    for (const r of L.regions) this.region(r, L, n);
    this.prev_ended = false;
  }

  /** A page of verse set line by line: each printed line stays a line; a gap starts a new stanza. @param {any} L @param {number} n @param {any[]} lines */
  poemPage(L, n, lines) {
    /** @type {any} */
    let prev = null;
    /** @type {Set<number>} */
    const skip = new Set();
    lines.forEach((l, idx) => {
      if (skip.has(idx)) return;
      if ((l.forced ?? null) !== null) { // a role a person set on the review panel
        prev = this.forcedLine(L, n, lines, idx, skip, prev);
        return;
      }
      if (l.conf < 80) {
        this.report.get('dropped').push([n, strip(l.text)]);
        decide(l, 'noise');
        return;
      }
      const pf = l.para_forced ?? null; // a stanza a person starts (or not) here
      const stanza = pf !== null ? pf : prev !== null && y0(l) - y1(prev) > 0.9 * L.lh;
      decide(l, 'verse', 0, stanza);
      if (this.para === null || this.para.kind !== 'poem') {
        this.closePara();
        this.para = Block('poem');
      } else if (stanza) {
        this.para.rows.push(''); // a stanza break
      }
      this.para.rows.push(this.inline(strip(l.text), n, latinRatio(l.text) > 0.5));
      this.count('poem');
      prev = l;
    });
    for (const r of L.regions) this.region(r, L, n);
    this.prev_ended = true;
  }

  /**
   * A bibliography page: authors in one column, their works beside them in the other. Lines whose role a person set
   * (review panel) follow the list, in their order.
   * @param {any} L @param {number} n @param {any[]} lines @param {[number, number]} cols
   */
  listPage(L, n, lines, cols) {
    const mine = sorted(lines.filter((l) => (l.forced ?? null) !== null), (l) => [y0(l), -x1(l)]);
    lines = lines.filter((l) => (l.forced ?? null) === null);
    this.listEntries(L, n, lines, cols);
    /** @type {Set<number>} */
    const skip = new Set();
    /** @type {any} */
    let prev = null;
    for (let idx = 0; idx < mine.length; idx++) if (!skip.has(idx)) prev = this.forcedLine(L, n, mine, idx, skip, prev);
    this.prev_ended = false;
  }

  /** @param {any} L @param {number} n @param {any[]} lines @param {[number, number]} cols */
  listEntries(L, n, lines, cols) {
    if (!lines.length) return;
    const [a, b] = cols;
    const right = lines.filter((l) => x0(l) >= a);
    const left = lines.filter((l) => x1(l) <= b);
    const crossing = lines.filter((l) => !right.includes(l) && !left.includes(l));
    let [heads, texts] = median(right.map(lw)) < median(left.map(lw)) ? [right, left] : [left, right];
    const rtlText = texts === left;
    heads = sorted([...heads, ...crossing], y0);
    const firstY = heads.length ? y0(heads[0]) : 1e9;
    // centred lines above the first author are the list's headings ("فهرست منابع فارسی")
    const listHeads = texts.filter((l) => y1(l) < firstY - 0.3 * L.lh && centered(l, L.page.width, 0.2)
      && lh_(l) >= 1.05 * median(texts.map(lh_)) && !endsWithAny(strip(l.text), END_PUNCT));
    for (const l of listHeads) {
      this.add(Block('h2', this.inline(l.text, n)));
      this.report.get('headings').push([n, l.text, 0]);
      decide(l, 'heading', 2);
      texts.splice(texts.indexOf(l), 1);
    }
    const edgeL = texts.length ? percentile(texts.map(x0), 10) : 0;
    const edgeR = texts.length ? percentile(texts.map(x1), 90) : 0;
    /** @type {Map<any, any[]>} */
    const owner = new Map();
    for (const t of texts) {
      const hs = heads.filter((hd) => y0(hd) <= y0(t) + 0.5 * L.lh);
      const key = hs.length ? hs[hs.length - 1] : null;
      if (!owner.has(key)) owner.set(key, []);
      /** @type {any[]} */ (owner.get(key)).push(t);
    }
    for (const t of owner.get(null) ?? []) { // an entry continued from the previous page
      this.paraAppend(t.text, n, 'bib', latinRatio(t.text) > 0.5);
      decide(t, 'reference', 0, false);
    }
    for (const hd of heads) {
      const ltr = latinRatio(hd.text) > 0.5;
      decide(hd, 'reference', 0, true);
      this.closePara();
      const items = this.inline(strip(hd.text), n, ltr);
      if (items.some((x) => x.$type === 'NoteRef')) { // the head carries a note marker: linked, as running text
        this.para = Block('bib', [...items, ' '], ltr);
      } else {
        this.para = Block('bib', [], ltr, { lead: unmark(strip(hd.text)) }); // the converter's marks out
      }
      /** @type {any} */
      let prev = null;
      for (const t of sorted(owner.get(hd) ?? [], y0)) {
        const gap = prev !== null ? (rtlText ? x0(prev) - edgeL : edgeR - x1(prev)) : 0;
        if (gap > 0.08 * L.page.width) { // the previous line ended short: a new work by the same author
          this.closePara();
          this.para = Block('bib', [], ltr);
        }
        this.paraAppend(t.text, n, 'bib', ltr);
        decide(t, 'reference', 0, gap > 0.08 * L.page.width);
        prev = t;
      }
    }
    this.prev_ended = false;
  }

  /** @param {any} r @param {any} L @param {number} n */
  region(r, L, n) {
    for (const l of r.lines) decide(l, r.kind === 'table' ? 'table' : 'figure');
    if (r.kind === 'table') {
      const rws = rows(r.lines, 0.4);
      const xs = sorted(rws.flatMap((row) => row.map((l) => (x0(l) + x1(l)) / 2)));
      /** @type {number[]} */
      let cols = [];
      let cur = xs.slice(0, 1);
      for (const x of xs.slice(1)) {
        if (x - cur[cur.length - 1] > 0.05 * L.page.width) {
          cols.push(mean(cur));
          cur = [x];
        } else cur.push(x);
      }
      if (cur.length) cols.push(mean(cur));
      cols = sorted(cols, (c) => c, true); // right to left
      if (cols.length >= 2 && cols.length <= 12 && rws.length >= 2) {
        const table = [];
        for (const row of rws) {
          const cells = cols.map(() => '');
          for (const l of row) {
            const ds = cols.map((c) => Math.abs((x0(l) + x1(l)) / 2 - c));
            const k = ds.indexOf(Math.min(...ds));
            cells[k] = strip(`${cells[k]} ${unmark(l.text)}`);
          }
          table.push(cells);
        }
        this.closePara();
        /** @type {any[]} */
        let caption = [];
        /** @type {number[]} */
        let anchors = [];
        const blocks = this.chapter.blocks;
        while (blocks.length && blocks[blocks.length - 1].kind === 'caption') {
          const cap = blocks.pop();
          caption = [...cap.items, ...(caption.length ? ['\n'] : []), ...caption];
          anchors = [...cap.anchors, ...anchors]; // a page that began with the caption begins with the table
        }
        const blk = Block('table', caption, false, { rows: table, image: [L, r.bbox, 0], anchors });
        blk.mode = L.table_mode ?? null; // a person's choice for this page: "image" or "html"
        this.add(blk);
        this.count('tables');
        return;
      }
    }
    // a caption a person tied to the picture (`corrections.applyPages`)
    const cap = r.caption ?? [];
    for (const l of cap) decide(l, 'caption');
    const items = cap.length ? this.inline(cap.map((/** @type {any} */ l) => l.text).join(' '), n) : [];
    this.deferred.push(Block('figure', items, false, { image: [L, r.bbox, 0] }));
    this.count('figures');
  }

  // -- the whole book --
  /** @param {[any, number][]} pages @param {Map<number, any>} starts */
  run(pages, starts) {
    for (const [L, n] of pages) {
      /** @type {Set<number>} */
      const claimed = new Set();
      for (const l of L.page.lines) if (labels.exact(l)) for (const k of l.label_m || []) claimed.add(k);
      this.claimed.set(n, claimed);
      for (const [a, b] of this.missing) {
        if (b === n - 1 && this.chapter !== null) {
          const note = a !== b ? `[صفحات ${faNum(a)}–${faNum(b)} در نسخهٔ اسکن‌شده موجود نیست]`
            : `[صفحهٔ ${faNum(a)} در نسخهٔ اسکن‌شده موجود نیست]`;
          this.add(Block('gap', [note]));
        }
      }
      const isInt = !this.floats.has(n); // a page kept without a number (`order`) has a float key, even a whole one
      const front = !starts.has(n) && (this.chapter === null || this.chapter.kind === 'front');
      if (L.kind === 'text') tieCaptions(L);
      const notes = L.kind === 'text' && !front ? this.readNotes(L, n) : [];
      let lines = L.body;
      if (starts.has(n)) {
        const s = starts.get(n);
        const taken = new Set(s.rest || []);
        for (const l of s.after_h2 || []) {
          decide(l, 'heading', 2);
          taken.add(l);
        }
        for (const l of s.bylines || []) {
          decide(l, 'byline');
          taken.add(l);
        }
        for (const l of L.body) { // the rest of the title block: the unit's title and its label (a section's title)
          if (!taken.has(l)) decide(l, 'heading', s.kind === 'section' ? 2 : 1);
        }
      }
      const part = starts.has(n) && starts.get(n).kind === 'part';
      if (part) {
        const s = starts.get(n);
        this.newChapter(s.title, n, 'part');
        if (isInt && n >= 1) { // a page before the first printed number has none to mark, nor a page kept without one
          this.add(Block('mark', [PdfMark(L.page.index), PageMark(n)]));
        } else {
          this.anchorNext(L.page.index);
        }
        if (!((s.after_h2 && s.after_h2.length) || (s.bylines && s.bylines.length) || (s.rest && s.rest.length))) {
          continue; // the part's title page; one that prints more (a person's reading) goes on below
        }
      }
      if (starts.has(n)) {
        const s = starts.get(n);
        if (s.kind === 'chapter') {
          const heading = s.title_lines.length ? this.inline(s.title_lines.map((/** @type {any} */ l) => l.text).join(' '), n) : [s.title];
          this.newChapter(s.title, n, 'chapter', s.label, heading);
        } else if (this.chapter === null) { // a titled section before the first chapter
          this.newChapter('', n, 'front');
        }
        if (!part && (s.after_h2.length || s.bylines.length)) this.anchorNext(L.page.index); // the page begins with its title block
        for (const l of s.after_h2) {
          if (labels.exact(l)) {
            l.text = labels.markedText(l);
            l.markers = [];
          }
          if ((l.forced ?? null) !== null && l.forced !== 'heading') { // a person's role
            this.forcedLine(L, n, [l], 0, new Set(), null);
            continue;
          }
          this.add(Block('h2', this.inline(l.text, n)));
          this.report.get('headings').push([n, unmark(l.text), 1.0]);
        }
        for (const l of s.bylines) {
          if (labels.exact(l)) {
            l.text = labels.markedText(l);
            l.markers = [];
          }
          if ((l.forced ?? null) !== null && !['byline', 'epigraph'].includes(l.forced)) { // a person's role
            this.forcedLine(L, n, [l], 0, new Set(), null);
            continue;
          }
          this.add(Block('byline', this.inline(l.text, n)));
        }
        lines = s.rest;
      } else if (this.chapter === null) {
        this.newChapter('', n, 'front');
      }
      this.chapter.notes.push(...notes);
      const pdf = L.page.index;
      const at = this.pending.indexOf(pdf);
      if (at >= 0) this.pending.splice(at, 1); // its title block placed nothing: the anchor goes beside the page's mark
      if (this.chapter.kind !== 'front' && isInt && n >= 1 && !part) {
        const mark = [...(this.placed.has(pdf) ? [] : [PdfMark(pdf)]), PageMark(n)];
        if (this.para !== null && this.para.kind === 'poem') this.para.rows.push(mark);
        else if (this.para !== null) this.para.items.push(...mark);
        else this.add(Block('mark', mark));
      } else if (!part && !this.placed.has(pdf)) {
        this.anchorNext(pdf);
      }
      if (L.kind === 'figure') {
        for (const l of L.page.lines) decide(l, 'figure');
        const cap = this.fig_captions.get(n) ?? '';
        const fig = Block('figure', cap ? [cap] : [], false, { image: [L, L.crop, L.rotate] });
        this.count('figures');
        if (this.chapter.kind === 'front') this.add(fig);
        else this.deferred.push(fig);
        continue;
      }
      if (L.kind === 'blank') continue;
      if (this.chapter.kind === 'front') {
        const all = [...L.body, ...L.notes, ...L.regions.flatMap((/** @type {any} */ r) => r.lines)];
        for (const l of all) decide(l, 'other');
        this.add(Block('lines', [], false, { rows: rows(all).map((r) => unmark(r.map((l) => l.text).join(' '))) }));
        continue;
      }
      if (L.blocks) this.blocksPage(L, n, lines); else this.textPage(L, n, lines);
      this.linkLeftovers(n);
    }
    this.closePara();
    this.flushEndnotes();
  }
}

/**
 * A verse line's two halves: its words either side of the gap; its text when a person corrected it or set its
 * markers, split where they typed "/" (else after as many words as the first half has). @param {any} l
 * @returns {[string, string]}
 */
function halves(l) {
  const ws = sorted(l.words, (w) => -w.bbox[2]);
  const first = ws.filter((w) => (w.bbox[0] + w.bbox[2]) / 2 > l.split).map((w) => w.text);
  /** @type {Set<string>} */
  const fields = l.forced_fields ?? new Set();
  if (!['x', 'm', 'a'].some((f) => fields.has(f))) {
    return [first.join(' '), ws.filter((w) => (w.bbox[0] + w.bbox[2]) / 2 <= l.split).map((w) => w.text).join(' ')];
  }
  const text = strip(l.text);
  if (fields.has('x')) {
    for (const sep of ['/', '|']) {
      const i = text.indexOf(sep);
      if (i >= 0) return [strip(text.slice(0, i)), strip(text.slice(i + 1))];
    }
  }
  const tokens = split(text);
  const k = Math.min(first.length, tokens.length);
  return [tokens.slice(0, k).join(' '), tokens.slice(k).join(' ')];
}

/**
 * A list with hanging indents: many lines indented, and an indented line follows a line that runs to the far margin
 * (an entry wrapping), where in prose it follows a short line (a paragraph's end). @param {any} L @param {any[]} lines
 */
function hangingPage(L, lines) {
  const W = width(L);
  if (lines.length < 6 || W <= 1) return false;
  const indented = (/** @type {any} */ l) => {
    const ltr = latinRatio(l.text) > 0.5;
    return (ltr ? x0(l) - L.left : L.right - x1(l)) / W > 0.02;
  };
  const full = (/** @type {any} */ l) => {
    const ltr = latinRatio(l.text) > 0.5;
    return (ltr ? L.right - x1(l) : x0(l) - L.left) / W < 0.03;
  };
  const cont = [];
  for (let i = 1; i < lines.length; i++) if (indented(lines[i])) cont.push(i);
  if (RULES.inset && insetRun(cont)) return false;
  return cont.length >= 3 && cont.length >= 0.25 * lines.length && cont.filter((i) => full(lines[i - 1])).length >= 0.7 * cont.length;
}

/**
 * A page of verse set line by line, not justified: fewer than half of the lines reach both margins, many end short of
 * the left one, and a short line is followed by an unindented one (in prose a short line ends a paragraph, and the
 * next line starts indented). @param {any} L @param {any[]} lines @param {number} indent
 */
function poemPage(L, lines, indent) {
  const W = width(L);
  if (lines.length < 6 || W <= 1 || fullShare(L, lines) >= 0.5) return false;
  const aligned = (/** @type {any} */ l) => { // set against the right margin, or centred
    const ind = (L.right - x1(l)) / W, sl = (x0(l) - L.left) / W;
    return ind < 0.02 || Math.abs(sl - ind) < 0.03;
  };
  if (lines.filter(aligned).length < 0.8 * lines.length) return false;
  const short = [];
  for (let i = 0; i < lines.length - 1; i++) if ((x0(lines[i]) - L.left) / W > 0.06) short.push(i);
  if (short.length < 0.3 * (lines.length - 1)) return false;
  const indented = short.filter((i) => (L.right - x1(lines[i + 1])) / W > 0.6 * indent).length;
  return indented < 0.3 * short.length;
}

/** The share of lines that reach both margins of the text block (most lines of justified prose). @param {any} L @param {any[]} lines */
function fullShare(L, lines) {
  const W = width(L);
  return lines.filter((l) => (x0(l) - L.left) / W < 0.03 && (L.right - x1(l)) / W < 0.03).length / Math.max(1, lines.length);
}

/** A book of verse: a quarter or more of its text pages are clearly set line by line. @param {[any, number][]} pages @param {number} indent */
export function isPoetry(pages, indent) {
  const text = pages.map(([L]) => L).filter((L) => L.kind === 'text' && L.body.length >= 6);
  const verse = text.filter((L) => poemPage(L, joinRows(sorted(L.body, y0)), indent)).length;
  return Boolean(text.length) && verse >= 0.25 * text.length;
}

/** The start dict of a chapter opening. @param {Record<string, any>} f */
const chapterStart = (f) => ({ kind: 'chapter', title: f.title, label: f.label ?? '', title_lines: f.title_lines ?? [],
  after_h2: f.after_h2 ?? [], bylines: f.bylines ?? [], rest: f.rest ?? [] });

const NOTE_ON_TITLE = pyRe(`(?<=\\S)[${DIGITS}]{1,2}$`);
const HAS_DIGIT = new RegExp(`[${DIGITS}]`, 'u');

/**
 * {page: opening} for the pages that open a chapter, and for chapter-like openings the contents do not list (kind
 * "section": their title becomes a section heading). @param {[any, number][]} pages @param {any[]} contents
 * @returns {Map<number, any>}
 */
export function chapterOpenings(pages, contents) {
  contents = contents.filter((e) => e.title); // entries whose title was not read serve `bookOpenings` only
  const known = contents.filter((e) => e.page !== null).length >= 3;
  const textNs = pages.filter(([L]) => L.kind === 'text').map(([, n]) => n);
  const firstText = textNs.length ? Math.min(...textNs) : 0;
  /** @type {Map<number, any>} */
  const starts = new Map();
  /** @type {[number, any, any][]} */
  const pending = [];
  for (const [L, n] of pages) {
    if (L.kind !== 'text' || !L.body.length) continue;
    const entry = contents.find((e) => e.page === n && e.level === 1) ?? null;
    const sure = sorted(L.body, y0).filter((l) => l.conf >= 85);
    const labelFirst = Boolean(sure.length) && LABEL.test(sure[0].text) && split(sure[0].text).length <= 4
      && lh_(sure[0]) >= 1.1 * L.lh; // a large "فصل نخست" heading the page
    const learned = learnedOpen(L);
    const opening = learned || (L.header === null && (L.top > L.book_top + 0.07 || labelFirst)); // or starts lower
    const tb = opening ? ((learned ? learnedTitleBlock(L) : null) ?? titleBlock(L)) : null;
    if (tb === null) {
      if (entry !== null && L.header === null) {
        pending.push([n, L, entry]); // the contents say a chapter starts here; decided below
      } else if (entry !== null) {
        // a book that prints its running header on chapter openings too (a word processor's): the contents entry for
        // this page, found among the page's first lines, opens the chapter
        const k = sure.slice(0, 6).findIndex((l) => similar(l.text, entry.title) >= 0.7 || titleStart(l.text, entry.title));
        if (k >= 0) {
          const head = sure.slice(0, k + 1);
          starts.set(n, chapterStart({ title: entry.title, title_lines: [sure[k]], bylines: sure.slice(0, k),
            rest: L.body.filter((/** @type {any} */ l) => !head.includes(l)) }));
        }
      }
      continue;
    }
    let [before, title, after, rest] = tb;
    const text = unmark(title.map((l) => l.text).join(' '));
    const lead = LABEL.test(title[0].text) && title.length > 1 ? strip(title[0].text) : '';
    const mainText = unmark((lead ? title.slice(1) : title).map((l) => l.text).join(' '));
    const near = contents.filter((e) => e.page !== null && Math.abs(e.page - n) <= 1);
    const best = near.length ? max(near, (e) => similar(text, e.title)) : null;
    // listed in the contents: the whole title, its label ("فصل پنجم" on a row of its own there), or the start of its
    // main title (the contents may cut it short)
    const listed = contents.some((e) => similar(text, e.title) >= 0.8 || (lead && sameTitle(lead, e.title)) || titleStart(mainText, e.title));
    if (known && !near.length && !listed && !LABEL.test(text)) { // "فصل ۷" opens a chapter regardless
      // not in the contents: a titled section inside the chapter (a second bibliography, say)
      starts.set(n, { kind: 'section', after_h2: [...title, ...after], bylines: before, rest });
      continue;
    }
    if (n === firstText && entry === null && best === null) continue; // a title page, not a chapter
    if (entry !== null && similar(text, entry.title) < 0.8) {
      // the contents name this chapter differently: their title, and the page's title lines as headings
      starts.set(n, chapterStart({ title: entry.title, after_h2: [...title, ...after], bylines: before, rest }));
      continue;
    }
    let label = LABEL.test(title[0].text) && title.length > 1 ? strip(title[0].text) : '';
    if (label && best !== null && HAS_DIGIT.test(label) && LABEL.test(best.title)) {
      label = strip(best.title.split(':')[0]); // "فصل ۴" misread for "فصل ششم"
    }
    const main = label ? title.slice(1) : title;
    const name = (/** @type {any[]} */ lines) => {
      let t = unmark(lines.map((l) => l.text).join(' '));
      t = sub(NOTE_ON_TITLE, '', t); // a note marker on the title
      return label ? `${label}: ${t}` : t;
    };
    let k = main.length;
    if (best !== null && similar(text, best.title) >= 0.5) {
      // title lines past the ones the contents entry covers are a subtitle
      const js = Array.from({ length: main.length }, (_, i) => i + 1);
      k = max(js, (j) => [similar(name(main.slice(0, j)), best.title), -j]);
    }
    const h2 = after.filter((l) => near.some((e) => e.level === 2 && similar(l.text, e.title) >= 0.6));
    let titleText = name(main.slice(0, k));
    let titleLines = main.slice(0, k);
    if (entry !== null && len(titleText) < len(entry.title)) {
      // the contents say more ("فصل ۲" where the page's large "۲" was not read): their title
      [titleText, titleLines, label] = [entry.title, [], ''];
    }
    starts.set(n, chapterStart({ title: titleText, label, title_lines: titleLines, after_h2: h2,
      bylines: [...main.slice(k), ...after.filter((l) => !h2.includes(l)), ...before], rest }));
  }
  // A chapter the contents place on a page without a title block (a facsimile, a picture page), unless its title
  // opened a chapter elsewhere: then this page number was misread.
  for (const [n, L, entry] of pending) {
    const elsewhere = [...starts.values()].some((st) => st.kind === 'chapter'
      && [st.title, st.label ?? '', afterColon(st.title)].some((x) => sameTitle(entry.title, x)));
    if (!elsewhere) starts.set(n, chapterStart({ title: entry.title, rest: L.body }));
  }
  titlesFromContents(starts, contents);
  return starts;
}

/** Python's s.split(": ", 1)[-1]. @param {string} s */
const afterColon = (s) => { const i = s.indexOf(': '); return i >= 0 ? s.slice(i + 2) : s; };

/**
 * A chapter opening whose title the OCR could not read (display type) shows only its label ("فصل ۷"): its title is
 * the one contents entry between those of the chapters before and after it.
 * @param {Map<number, any>} starts @param {any[]} contents
 */
function titlesFromContents(starts, contents) {
  const entryIndex = (/** @type {any} */ st) => {
    const main = afterColon(st.title);
    const i = contents.findIndex((e) => sameTitle(main, e.title) || titleStart(main, e.title));
    return i >= 0 ? i : null;
  };
  const chapters = sorted([...starts], (x) => x[0]).map(([, st]) => st).filter((st) => st.kind === 'chapter');
  chapters.forEach((st, i) => {
    if (!fullmatch(BARE_LABEL, strip(st.title))) return;
    const before = i > 0 ? entryIndex(chapters[i - 1]) : -1;
    const after = i + 1 < chapters.length ? entryIndex(chapters[i + 1]) : contents.length;
    if (before !== null && after !== null && after - before === 2) {
      st.title = `${st.title}: ${contents[before + 1].title}`;
      st.title_lines = [];
    }
  });
}

// ---- book-level openings --------------------------------------------------------------------------------------------

const NUMBERED_ENTRY = pyRe(`^\\s*[${DIGITS}]{1,2}(?:\\s*[\\-–.]|\\s+|(?=[^\\s${DIGITS}/]))`); // "1-خطرات", "2خیریه": numbered chapters

/** @param {any} L */
const sureLines = (L) => sorted(L.body, y0).filter((l) => l.conf >= 85 && len(letters(l.text)) >= 2);

/** @param {any} L */
function firstWord(L) {
  const sure = sureLines(L);
  const words = sure.length ? split(sure[0].text) : [];
  return words.length && len(letters(words[0])) >= 2 ? letters(words[0]) : '';
}

/** Binary observations of a page that say how a chapter opening looks in a given book. @param {any} L @returns {Record<string, boolean>} */
function pageFeatures(L) {
  const sure = sureLines(L);
  const first = sure.length ? sure[0] : null;
  return {
    no_header: L.header === null,
    low: L.top > L.book_top + 0.07,
    big: Boolean(first) && lh_(first) >= 1.15 * L.lh,
    short: sure.length > 0 && sure.length <= 3,
    open: learnedOpen(L),
  };
}

// ---- learned line roles (roles.annotate), consulted when the lines carry them -----------------------------------

/** @param {any} L */
const learned = (L) => Boolean(L.body.length) && L.body.every((/** @type {any} */ l) => (l.p_head ?? null) !== null);

/** The learned roles say the page opens a unit: a heading of level 1 among its first three sure lines. @param {any} L */
function learnedOpen(L) {
  return learned(L) && sureLines(L).slice(0, 3).some((l) => l.p_head >= 0.65 && (l.level ?? 0) === 1);
}

/**
 * (before, title, after, rest) from the learned roles: the heading lines heading the page, the level-1 ones as the
 * title and the others (sub-headings under it) after it; null when the page does not start with a level-1 heading.
 * @param {any} L @returns {[any[], any[], any[], any[]] | null}
 */
function learnedTitleBlock(L) {
  if (!learned(L)) return null;
  const body = sorted(L.body, y0).filter((l) => (lh_(l) >= 0.5 * L.lh || len(l.text) > 2) && l.conf >= 85);
  let k = 0;
  while (k < body.length && body[k].p_head >= 0.5) k += 1;
  let head = body.slice(0, k);
  if (!head.some((l) => (l.level ?? 0) === 1)) return null;
  let title = head.filter((l) => l.level === 1);
  if (title.length === 1 && LABEL.test(title[0].text) && split(title[0].text).length <= 3 && head[0] === title[0]
    && body.length > 1 && !(lw(body[1]) >= 0.75 * width(L) && lh_(body[1]) < 1.3 * L.lh)) {
    // a label alone ("فصل سوم"): the line under it is the title, whatever the model made of it, unless it is a line
    // of running text (then the title was display type the OCR lost; the contents may supply it)
    title = body.slice(0, 2);
    k = Math.max(k, 2);
    head = body.slice(0, k);
  }
  return [[], title, head.filter((l) => !title.includes(l)), body.slice(k)];
}

/** @type {Map<string, number | null>} */
const TITLE_AT = new Map(); // (title, the texts it was looked for in) -> `titleAt`

/**
 * Index of the line among the page's first sure lines that carries TITLE (alone or joined with the next line), or
 * null. SURE: the page's `sureLines`, when the caller has them.
 * @param {any} L @param {string} title @param {number} [depth] @param {any[] | null} [sure]
 */
function titleAt(L, title, depth = 4, sure = null) {
  const s = (sure === null ? sureLines(L) : sure).slice(0, depth);
  const key = JSON.stringify([title, s.map((l) => l.text)]);
  if (TITLE_AT.has(key)) return /** @type {number | null} */ (TITLE_AT.get(key));
  if (TITLE_AT.size > 1_000_000) TITLE_AT.clear();
  const found = findTitle(s, title);
  TITLE_AT.set(key, found);
  return found;
}

/** @param {any[]} sure @param {string} title */
function findTitle(sure, title) {
  const bareLabel = fullmatch(BARE_LABEL, strip(title));
  for (let i = 0; i < sure.length; i++) {
    const l = sure[i];
    if (bareLabel) { // "فصل هشتم" must not match "فصل هفتم": the label and its number word exactly
      if (letters(l.text).startsWith(letters(title)) && sameTitle(split(l.text).slice(0, 2).join(' '), title)) return i;
      continue;
    }
    const texts = [l.text, ...(i + 1 < sure.length ? [`${l.text} ${sure[i + 1].text}`] : [])];
    if (texts.some((t) => similarAtLeast(t, title, 0.8) || titleStart(t, title) || sameTitle(t, title))) return i;
  }
  return null;
}

/**
 * {entry index: page number}: each contents entry on the page whose first lines carry its title, keeping the order of
 * the list. The printed page number decides between candidates. A title found on a run of pages counts at the run's
 * first page. @param {[any, number][]} pages @param {any[]} contents @returns {Map<number, number>}
 */
function alignContents(pages, contents) {
  /** @type {Map<number, any>} */
  const byN = new Map();
  for (const [L, n] of pages) if (L.kind === 'text' && L.body.length) byN.set(n, L);
  const order = sorted([...byN.keys()]);
  const pos = new Map(order.map((n, i) => [n, i]));
  const sure = new Map([...byN].map(([n, L]) => [n, sureLines(L)])); // each page's, once: every entry looks at every page
  /** @type {number[][]} */
  const cands = [];
  contents.forEach((e) => {
    if (!e.title && byN.has(e.page)) {
      cands.push([e.page]); // an entry whose title was not read: its page number
      return;
    }
    if (len(letters(e.title)) < 3) {
      cands.push([]);
      return;
    }
    const hits = order.filter((n) => titleAt(byN.get(n), e.title, 4, sure.get(n)) !== null);
    const runs = hits.filter((n, k) => k === 0 || /** @type {number} */ (pos.get(n)) - /** @type {number} */ (pos.get(hits[k - 1])) > 1);
    if (e.page !== null && byN.has(e.page) && !runs.includes(e.page) && titleAt(byN.get(e.page), e.title, 8, sure.get(e.page)) !== null) {
      runs.push(e.page);
    }
    cands.push(sorted([...new Set(runs)]));
  });
  // longest chain of entries with non-decreasing pages; ties: closer to the printed page numbers
  /** @type {Map<string, [[number, number], [number, number, [number, number][]]]>} */
  const best = new Map();
  cands.forEach((cs, i) => {
    for (const n of cs) {
      const cost = contents[i].page !== null ? Math.abs(n - contents[i].page) : 0;
      const prevs = [...best.values()].filter(([j]) => j[0] < i && j[1] <= n).map(([, v]) => v);
      const prev = prevs.length ? max(prevs, (t) => [t[0], -t[1]]) : [0, 0, []];
      best.set(tupleKey([i, n]), [[i, n], [prev[0] + 1, prev[1] + Math.min(cost, 50), [...prev[2], [i, n]]]]);
    }
  });
  if (!best.size) return new Map();
  const [, , chain] = max([...best.values()].map(([, v]) => v), (t) => [t[0], -t[1]]);
  return new Map(chain);
}

/**
 * 'unit' or 'section' for each aligned entry. With labelled chapters in the contents ("فصل ...", "1- ..."), the entries
 * between the first and the last labelled one are sections; a book whose aligned entries mostly sit inside the page
 * (not at its top) lists sections, not chapters.
 * @param {any[]} contents @param {Map<number, number>} aligned @param {Map<number, any>} byN @returns {Map<number, string>}
 */
function entryRoles(contents, aligned, byN) {
  const labelled = [];
  contents.forEach((e, i) => {
    if (LABEL.test(e.title) || NUMBERED_ENTRY.test(e.title) || fullmatch(BARE_LABEL, strip(e.title))) labelled.push(i);
  });
  /** @type {Map<number, string>} */
  let roles = new Map();
  for (const [i, n] of aligned) {
    if (!contents[i].title) { // no title to find: a unit where the page opens like one
      const L = byN.get(n);
      roles.set(i, (L.header === null && titleBlock(L) !== null) || pageFeatures(L).low || learnedOpen(L) ? 'unit' : 'section');
      continue;
    }
    const at = titleAt(byN.get(n), contents[i].title);
    roles.set(i, at !== null && at <= 1 ? 'unit' : 'section');
    const pageLabel = at !== null && LABEL.test(sureLines(byN.get(n))[at].text); // the page says "فصل سوم"
    if (labelled.length >= 2 && labelled[0] < i && i < labelled[labelled.length - 1] && !labelled.includes(i) && !pageLabel) {
      roles.set(i, 'section');
    }
  }
  const tops = [...roles.values()].filter((r) => r === 'unit').length;
  if (roles.size >= 10 && tops < 0.5 * roles.size && labelled.length < 2) roles = new Map([...roles.keys()].map((i) => [i, 'section']));
  return roles;
}

/** A section start from a page-by-page chapter start. @param {any} st @param {number} n @param {Map<number, any>} byN */
const asSection = (st, n, byN) => ({ kind: 'section', after_h2: st.title_lines || [], bylines: 'bylines' in st ? st.bylines : [],
  rest: 'rest' in st ? st.rest : (byN.has(n) ? byN.get(n).body : []) });

/**
 * The chapter openings of the whole book: the page-by-page `starts` checked against the contents and against the way
 * this book's own openings look (see structure.py's book_openings for the steps).
 * @param {[any, number][]} pages @param {any[]} contents @param {Map<number, any>} starts @returns {Map<number, any>}
 */
export function bookOpenings(pages, contents, starts) {
  /** @type {Map<number, any>} */
  const byN = new Map();
  for (const [L, n] of pages) if (L.kind === 'text' && L.body.length) byN.set(n, L);
  const aligned = alignContents(pages, contents);
  const roles = entryRoles(contents, aligned, byN);
  const lineHeight = (/** @type {number} */ i, /** @type {number} */ n) => { // the title over its byline when both are listed
    const k = contents[i].title ? titleAt(byN.get(n), contents[i].title) : null;
    return k !== null ? lh_(sureLines(byN.get(n))[k]) : 0;
  };
  /** @type {Map<number, number>} */
  const unitPages = new Map();
  for (const [i, n] of sorted([...aligned])) {
    if (roles.get(i) === 'unit' && (!unitPages.has(n) || lineHeight(i, n) > lineHeight(/** @type {number} */ (unitPages.get(n)), n))) {
      unitPages.set(n, i);
    }
  }
  const sectionPages = new Set([...aligned].filter(([i]) => roles.get(i) === 'section').map(([, n]) => n).filter((n) => !unitPages.has(n)));
  const anchors = sorted([...unitPages.keys()]);
  if (anchors.length < 3) {
    // too few openings to learn from; a page-by-page opening the contents list as a section is one
    const out = new Map([...starts].map(([n, st]) => [n, st.kind === 'chapter' && sectionPages.has(n) ? asSection(st, n, byN) : st]));
    return bodyStart(out, aligned, contents, byN);
  }
  /** @type {Map<number, Record<string, boolean>>} */
  const feats = new Map([...byN].map(([n, L]) => [n, pageFeatures(L)]));
  const fe = (/** @type {number} */ n) => /** @type {Record<string, boolean>} */ (feats.get(n));
  const shared = Object.keys(fe(anchors[0])).filter((k) => anchors.filter((n) => fe(n)[k]).length >= 0.8 * anchors.length);
  const words = counter(anchors.map((n) => firstWord(byN.get(n))));
  let [word, cnt] = words.size ? mostCommon(words, 1)[0] : ['', 0];
  const elsewhere = [...byN.keys()].filter((n) => !unitPages.has(n) && firstWord(byN.get(n)) === word).length;
  if (!word || cnt < 3 || cnt < 0.5 * anchors.length || elsewhere > 0.05 * byN.size) word = '';

  const others = [...byN.keys()].filter((n) => !unitPages.has(n));
  // the learned "open" adds openings (`fits`) but never demotes one: a title the model misses is still a title
  const telling = shared.filter((k) => k !== 'open' && others.filter((n) => fe(n)[k]).length <= 0.3 * Math.max(1, others.length));

  const fits = (/** @type {number} */ n) => // looks like this book's openings (to add a page the contents leave out)
    Boolean(shared.length || word) && shared.every((k) => fe(n)[k]) && (!word || firstWord(byN.get(n)) === word);

  const plausible = (/** @type {number} */ n) => { // does not differ from them in what sets them apart from other pages
    const inside = anchors[0] < n && n < anchors[anchors.length - 1];
    return telling.every((k) => fe(n)[k]) && (!word || !inside || firstWord(byN.get(n)) === word);
  };

  // contents that list (almost) every entry they hold on its page are taken as complete: an opening they do not
  // confirm is a section (a table caption, a numbered heading set large)
  const titled = [];
  contents.forEach((e, i) => { if (len(letters(e.title)) >= 3) titled.push(i); });
  const complete = titled.length >= 5 && titled.filter((i) => aligned.has(i)).length >= 0.9 * titled.length;
  // an entry whose title was not found on its page (a facsimile, an OCR slip) still confirms the opening the
  // page-by-page pass found on the page its number gives
  const byNumber = new Set(contents.filter((e, i) => !aligned.has(i) && e.page !== null).map((e) => e.page));
  /** @type {Map<number, any>} */
  const out = new Map();
  for (const [n, st] of starts) {
    const labelled = LABEL.test(st.title ?? '') || LABEL.test(`${st.label ?? ''} x`);
    if (st.kind !== 'chapter' || unitPages.has(n) || labelled || byNumber.has(n)) { // "بخش سوم: ..." opens a part
      out.set(n, st);
    } else if (plausible(n) && !sectionPages.has(n) && !complete) {
      out.set(n, st);
    } else { // not an opening of this book: its title is a section heading
      out.set(n, asSection(st, n, byN));
    }
  }
  for (const [n, i] of unitPages) {
    if (out.has(n) && out.get(n).kind === 'chapter') continue;
    const L = byN.get(n);
    const sure = sureLines(L);
    const k = contents[i].title ? titleAt(L, contents[i].title) : null;
    if (k === null) { // the contents entry has no title we could read: the page's own title block
      const tb = titleBlock(L);
      if (tb === null) continue;
      const [before, title, after, rest] = tb;
      out.set(n, chapterStart({ title: unmark(title.map((l) => l.text).join(' ')), title_lines: title,
        bylines: [...after, ...before], rest }));
      continue;
    }
    const head = sure.slice(0, k + 1);
    out.set(n, chapterStart({ title: contents[i].title, title_lines: [sure[k]], bylines: sure.slice(0, k),
      rest: L.body.filter((/** @type {any} */ l) => !head.includes(l)) }));
  }
  if (word) {
    for (const [n, L] of byN) {
      if (out.has(n) || !fits(n)) continue;
      const tb = titleBlock(L);
      if (tb === null) continue;
      const [before, title, after, rest] = tb;
      out.set(n, chapterStart({ title: unmark(title.map((l) => l.text).join(' ')), title_lines: title,
        bylines: [...after, ...before], rest }));
    }
  }
  return bodyStart(out, aligned, contents, byN);
}

/**
 * A book whose contents list only sections still has a body: it starts at the first contents entry, which opens it as
 * a chapter (otherwise the whole book would be front matter).
 * @param {Map<number, any>} out @param {Map<number, number>} aligned @param {any[]} contents @param {Map<number, any>} byN
 */
function bodyStart(out, aligned, contents, byN) {
  if ([...out.values()].some((st) => st.kind === 'chapter') || !aligned.size) return out;
  const [i, n] = min([...aligned], (x) => [x[1], x[0]]);
  const L = byN.get(n);
  const sure = sureLines(L);
  const k = contents[i].title ? titleAt(L, contents[i].title) : null;
  if (k === null) return out;
  const head = sure.slice(0, k + 1);
  out.set(n, chapterStart({ title: contents[i].title, title_lines: [sure[k]], bylines: sure.slice(0, k),
    rest: L.body.filter((/** @type {any} */ l) => !head.includes(l)) }));
  return out;
}

/** Whether a page is running text: many lines, most of them the full width of a wide block. @param {any} L */
function runningText(L) {
  if (L.kind !== 'text' || L.body.length < 8 || width(L) < 0.5 * L.page.width) return false;
  const full = L.body.filter((/** @type {any} */ l) => l.conf >= 85 && lw(l) > 0.85 * width(L)).length;
  return full >= 0.6 * L.body.length;
}

/**
 * Pages of running text before the first chapter found (or with none found: a part of a book) are no title pages:
 * the body begins with the first two of them in a row. @param {Map<number, any>} starts @param {[any, number][]} pages
 */
function bodyFromText(starts, pages) {
  const k = pages.findIndex(([L], i) => runningText(L) && (i + 1 >= pages.length || runningText(pages[i + 1][0])));
  if (k < 0) return;
  const [L, n] = pages[k];
  if (pages.slice(0, k + 1).some(([, m]) => ['chapter', 'part'].includes(starts.get(m)?.kind))) return;
  const s = starts.get(n);
  if (s) s.kind = 'chapter';
  else starts.set(n, chapterStart({ title: '', title_lines: [], bylines: [], rest: L.body }));
}

/**
 * The book's paragraph indent as a share of the text width: the most common right indent of a line that follows a
 * line ending short (4% when the book shows too few). @param {[any, number][]} pages
 */
export function paragraphIndent(pages) {
  /** @type {Map<number, number>} */
  const bins = new Map();
  for (const [L] of pages) {
    const W = width(L);
    if (L.kind !== 'text' || W <= 1 || !L.lh) continue;
    const lines = sorted(L.body, y0);
    for (let i = 1; i < lines.length; i++) {
      const a = lines[i - 1], b = lines[i];
      const ind = (L.right - x1(b)) / W;
      if ((x0(a) - L.left) / W > 0.06 && y0(b) - y1(a) >= 0 && y0(b) - y1(a) < L.lh && ind >= 0.015 && ind <= 0.15) {
        const k = round(ind * 200); // bins of 0.5%
        bins.set(k, (bins.get(k) ?? 0) + 1);
      }
    }
  }
  if (sum([...bins.values()]) < 20) return 0.04;
  const at = (/** @type {number} */ k) => bins.get(k) ?? 0;
  return max([...bins.keys()], (k) => at(k - 1) + 2 * at(k) + at(k + 1)) / 200;
}

/**
 * The Book of the ordered pages. MARKS, a reviewed marks file, replaces the openings the rules find with the reader's;
 * the rules' own are kept in the report as "starts", for the review page. COVER_PAGE: the PDF page a person chose as
 * the cover (else a first page that is a picture).
 * @param {any} ordered @param {any} [marks] @param {number | null} [coverPage]
 */
export function build(ordered, marks = null, coverPage = null) {
  let pages = /** @type {[any, number][]} */ ([...ordered.pages]);
  // page keys that are floats in Python: the pages `order` kept without a number
  const apart = new Set(ordered.apart.map((/** @type {any[]} */ a) => a[0]));
  const floats = new Set(pages.filter(([L]) => apart.has(L.page.index)).map(([, n]) => n));
  const maxPage = pages.length ? Math.max(...pages.map(([, n]) => n)) : 0;

  // the printed contents: parsed, then left out of the text
  /** @type {any[]} */
  let toc = [];
  /** @type {Set<number>} */
  const tocPages = new Set();
  let prev = false, kind = 'contents';
  const labelToc = labels.contentsPages(pages);
  pages.forEach(([L, n], k) => {
    const mine = L.page.human_page ?? []; // what a person set for the page (review panel)
    const has = (/** @type {string} */ x) => (mine instanceof Set || mine instanceof Map ? mine.has(x) : mine.includes(x));
    const isToc = has('type') ? L.page.label_type === 'contents' : L.labelled ? labelToc.has(n) : isTocPage(L, prev, k < 15);
    if (isToc) {
      tocPages.add(n);
      const entries = L.labelled || has('toc') ? labels.tocEntries(L) : [];
      if (entries.length) {
        toc.push(...entries.map(([title, pg, level]) => TocEntry(title, pg, level)));
      } else { // no labels, or labels without the page's entries (a local labeller): the rules read them
        const [es, kd] = parseToc(L, kind);
        kind = kd;
        toc.push(...es);
      }
    }
    prev = isToc;
  });
  fixTocNumbers(toc, maxPage);
  dropUnordered(toc);
  numberBareLabels(toc);
  const contents = toc.filter((e) => e.list === 'contents');
  /** @type {Map<number, string>} */
  const figCaptions = new Map(toc.filter((e) => e.list === 'figures' && e.page !== null).map((e) => [e.page, e.title]));
  pages = pages.filter(([L, n]) => !tocPages.has(n) && (L.page.label_type ?? '') !== 'ad');
  const chosen = coverPage ? pages.find(([L]) => L.page.index === coverPage) ?? null : null;
  // Python builds the chosen cover as a new (L, n) tuple, so `x is not cover` keeps it among the pages: only a first
  // page that is a picture leaves them
  const cover = chosen ? [chosen[0], chosen[1]] : (pages.length && pages[0][0].kind === 'figure' ? pages[0] : null);
  if (cover) pages = pages.filter((x) => x !== cover);

  /** @type {Map<number, any>} */
  let starts;
  if (pages.some(([L]) => L.labelled)) {
    // a page labeller's openings; the rules' only on the pages it did not label
    starts = labels.openings(pages);
    if (!pages.filter(([L]) => L.kind === 'text').every(([L]) => L.labelled)) {
      const rules = bookOpenings(pages, contents, chapterOpenings(pages, contents));
      const byN = new Map(pages.map(([L, m]) => [m, L]));
      for (const [n, st] of rules) if (!byN.get(n).labelled) starts.set(n, st);
    }
  } else {
    starts = bookOpenings(pages, contents, chapterOpenings(pages, contents));
  }
  // where a person changed a unit's title line (review panel) on a page no labeller labelled: the page opens what its
  // lines say now
  const mine = pages.filter(([L]) => L.page.title_changed && !L.labelled);
  for (const [, n] of mine) starts.delete(n);
  if (mine.length) for (const [n, st] of labels.humanOpenings(mine)) starts.set(n, st);
  if (RULES.body) bodyFromText(starts, pages);
  const auto = marksMod.snapshot(starts, pages);
  if (marks && marks.reviewed) starts = marksMod.apply(marks, pages, starts);

  // a top-level contents entry without a page number groups the chapters listed under it ("ضمایم چاپ دوم")
  /** @type {Map<number, string>} */
  const parts = new Map();
  contents.forEach((e, i) => {
    if (e.level === 1 && e.page === null) {
      const under = [];
      for (const x of contents.slice(i + 1)) {
        if (x.level === 1) break;
        under.push(x);
      }
      const pagesUnder = under.filter((x) => x.page !== null).map((x) => x.page);
      if (pagesUnder.length >= 2 && pagesUnder.every((p) => starts.has(p) && starts.get(p).kind === 'chapter')) {
        for (const p of pagesUnder) parts.set(p, e.title);
        // its title page: a page before the first chapter of the part with little more than the title
        const first = Math.min(...pagesUnder);
        const bare = e.title.split('(')[0];
        for (const [L, n] of pages) {
          if (n < first && !starts.has(n) && L.kind === 'text' && L.body.length > 0 && L.body.length <= 2
            && L.body.some((/** @type {any} */ l) => similar(l.text, e.title) >= 0.6 || similar(l.text, bare) >= 0.8)) {
            starts.set(n, { kind: 'part', title: e.title, after_h2: [], bylines: [], rest: [] });
          }
        }
      }
    }
  });

  const indent = paragraphIndent(pages);
  const asm = new Assembler(toc, figCaptions, ordered.missing, indent, isPoetry(pages, indent), floats);
  asm.endnotes = labels.endnotes(pages, starts);
  asm.run(pages, starts);
  for (const ch of asm.chapters) ch.part = parts.get(ch.page) ?? '';
  if (marks && marks.reviewed) { // a marked part groups the chapters that follow it
    const partPages = sorted([...starts].filter(([, st]) => st.kind === 'part').map(([n, st]) => [n, st.title]));
    for (const ch of asm.chapters) {
      if (ch.kind === 'chapter') {
        const p = [...partPages].reverse().find(([pn]) => pn < ch.page);
        ch.part = p ? p[1] : ch.part;
      }
    }
  }
  asm.report.set('starts', auto);
  const found = [...asm.report.get('headings').map((/** @type {any[]} */ h) => h[1]), ...asm.chapters.map((ch) => ch.title)];
  asm.report.set('toc_unmatched', contents.filter((e) => e.page !== null && !found.some((t) => similar(e.title, t) > 0.6)));
  asm.report.set('toc_pages', sorted([...tocPages]));
  const book = Book(asm.chapters, toc, cover, asm.report);
  // where notes were linked (page key, note number, the text before the marker), for the page's
  // review; not enumerable, so the book's graph stays Python's
  Object.defineProperty(book, 'links', { value: asm.ui_links ?? [], enumerable: false });
  return book;
}

