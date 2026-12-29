// Splitting a page's footnote area into numbered notes (parisaocr/ebook/notes.py).
//
// Books number their notes per page, per chapter or through the whole book, and the OCR reads the numbers in many
// forms: "۱- ...", "۱۰۸ ...", "1. ...", "۲فریره" (glued), "Jock and Day ۱ : ...", "Alexis Texas ۲" and
// "ناهمجنس خواه : Hetero 1" (next to an English run, where the line's direction moves it), "... A :۳ پایان‌نامه"
// (inside a mixed line), or not at all: a superscript number in a word processor's notes often survives only as its
// dot (". Quakers"). Note text also holds numbers that are not note numbers ("۴۷۹)." at the start of a line, page
// references, years).
//
// So every line yields candidate numbers, and the notes are the longest chain of increasing numbers in reading order
// (steps of 1, a missing number or two allowed), starting where the book's numbering expects (1, or just after the
// last note read before this page) unless the chain itself is long enough to stand on its own. Candidates outside the
// chain are text. Lines whose number was not read fill the numbers the chain skips; other lines continue the note
// above them, and lines above the first note continue the previous page's last note.

import { PY_D, PY_W, floordiv, isalnum, max, pyRe, sorted, strip } from './py.js';
import { DIGITS, isDigits, latinRatio, toInt } from './textutil.js';

// Python's [\W\d_]: what is not a letter (nor a number that is not a decimal digit)
const NOT_LETTER = new RegExp(`[^${PY_W}]|[${PY_D}_]`, 'gu');
/** @param {string} s */
const letters = (s) => s.replace(NOT_LETTER, '');

const N = `(?<![${DIGITS}])([${DIGITS}]{1,3})(?![${DIGITS}])`;
const FA = '\u0600-\u06ff';
// Python's "." (anything but a newline)
const DOT = '[^\\n]';
// the number at the start: "۱- ", "۱۰۸ ", "1. ", "(۳) ", "-1 - ", ". ۸۶ ", "۲فریره"
const START = pyRe(`^[\\s'‘’“”"(\\-–.]*${N}(?:\\s*[\\-–—.~):©]\\s*|\\s+|(?=[^\\s${DIGITS}]))(${DOT}*)$`, 'd');
// after a leading English run: "Jock and Day ۱ : ..." , "Alexis Texas ۲", "Charles Bukowski ۱"
const AFTER_LATIN = pyRe(`^([A-Za-z][^${FA}${DIGITS}]*?)\\s*${N}\\s*[:.]?\\s*(${DOT}*)$`);
// inside a mixed line, before the Persian text: "... A :۳ پایان‌نامه"
const MID = pyRe(`^(${DOT}*?[A-Za-z][^${FA}]*?)\\s*[:.]?\\s*${N}\\s*(?=[${FA}])(${DOT}*)$`);
// at the end of the line, after the English term: "ناهمجنس خواه : Hetero 1" (an English-first note's start, which
// the line's direction puts last)
const END_LATIN = pyRe(`^(${DOT}*?[A-Za-z][A-Za-z'’.\\-]*)\\s*${N}\\s*$`);
export const STARS = pyRe(`^[\\s\\-–]*(\\*{1,3})\\s*(${DOT}*)$`);
const LOST = pyRe(`^\\s*\\.\\s*(?=[A-Za-z${FA}])`); // ". Quakers": a note whose superscript number was not read
const DASH_AFTER = pyRe('^\\s*[\\-–]');

/** @param {string} s */
const unlost = (s) => s.replace(LOST, '');

/**
 * [(number, text without it, weight)] a line could start a note with, strongest first.
 * @param {string} text @returns {[number, string, number][]}
 */
export function candidates(text) {
  /** @type {[any, string, number][]} */
  const out = [];
  let m = START.exec(text);
  if (m) {
    const k = /** @type {number} */ (toInt(m[1]));
    out.push([k, strip(m[2]), 1.0]);
    const end1 = /** @type {any} */ (m).indices[1][1];
    if (k >= 10 && k % 10 === 0 && DASH_AFTER.test(text.slice(end1))) {
      out.push([floordiv(k, 10), strip(m[2]), 0.8]); // "۶۰ -همان.": a dash read as a zero
    }
  }
  for (const rx of [AFTER_LATIN, MID]) {
    m = rx.exec(text);
    if (m) out.push([toInt(m[2]), strip(`${strip(m[1])} ${strip(m[3])}`), 0.8]);
  }
  m = END_LATIN.exec(text);
  if (m && !out.length) out.push([toInt(m[2]), strip(m[1], ' :'), 0.8]);
  return out.filter((c) => c[0] !== null && c[0] > 0);
}

/**
 * cands: [(line index, number, text, weight)]. The best chain of increasing numbers in line order:
 * [(line index, number, text)].
 * @param {[number, number, string, number][]} cands @param {number} top @returns {[number, number, string][]}
 */
function bestChain(cands, top) {
  /** @type {Map<number, [number, [number, number, string][]]>} */
  const best = new Map(); // i -> (score, chain)
  cands.forEach(([li, k, text, w], i) => {
    const startBonus = k === 1 || (top && top < k && k <= top + 3) ? 0.5 : 0.0;
    /** @type {[number, [number, number, string][]][]} */
    const options = [[w + startBonus, [[li, k, text]]]];
    for (let j = 0; j < i; j++) {
      const [lj, kj] = cands[j];
      if (lj < li && k - kj >= 1 && k - kj <= 3 && best.has(j)) {
        const [s, chain] = /** @type {[number, [number, number, string][]]} */ (best.get(j));
        options.push([s + w - 0.6 * (k - kj - 1), [...chain, [li, k, text]]]);
      }
    }
    best.set(i, max(options, (o) => o[0]));
  });
  if (!best.size) return [];
  const [, chain] = max([...best.values()], (o) => [o[0], o[1].length]);
  const first = chain[0][1];
  const plausible = first === 1 || (top && top < first && first <= top + 3) || chain.length >= 2;
  return plausible ? chain : [];
}

/**
 * lines: the footnote area's lines in reading order (objects with .text, .w). top: the last note number read before
 * this page (0 if none). Returns (lead, notes): lead = texts continuing the previous page's last note; notes =
 * [(number, text, stars)] in order (stars: numbered by asterisks, "*", "**").
 * @param {any[]} lines @param {number} top @param {number} areaWidth
 * @returns {[string[], [number, string, boolean][]]}
 */
export function splitNotes(lines, top, areaWidth) {
  const texts = lines.map((l) => strip(l.text));
  const stars = texts.map((t) => STARS.exec(t));
  if (stars.some((s) => s)) {
    /** @type {[number, string, boolean][]} */
    const notes = [];
    /** @type {string[]} */
    const lead = [];
    lines.forEach((l, i) => { const s = stars[i]; l.note_start = s ? s[1].length : 0; });
    texts.forEach((t, i) => {
      const s = stars[i];
      if (s) notes.push([s[1].length, strip(s[2]), true]);
      else if (notes.length) notes[notes.length - 1][1] += ` ${t}`;
      else lead.push(t);
    });
    return [lead, notes];
  }

  /** @type {[number, number, string, number][]} */
  let cands = [];
  texts.forEach((t, i) => { for (const [k, rest, w] of candidates(t)) cands.push([i, k, rest, w]); });
  // a note number the detector boxed apart from its text ("۴۴" on a line of its own, the note on the next)
  texts.slice(0, -1).forEach((t, i) => {
    const k = toInt(strip(t, ' .-–)('));
    if (k && isDigits(strip(t, ' .-–)(')) && !candidates(texts[i + 1]).length) {
      cands.push([i + 1, k, strip(unlost(texts[i + 1])), 0.9]);
    }
  });
  cands = sorted(cands);
  const lost = new Set(texts.map((t, i) => (LOST.test(t) ? i : -1)).filter((i) => i >= 0));
  if (lines.every((l) => l.p_start != null)) {
    // learned note starts (roles.annotate): a line the model is sure starts a note, that begins with the punctuation
    // a lost number leaves behind, counts as a lost number; a numbered candidate the model doubts weighs less
    const numbered = new Set(cands.map((c) => c[0]));
    lines.forEach((l, i) => {
      const t = texts[i];
      if (l.p_start >= 0.5 && !numbered.has(i) && t && !isalnum([...t][0]) && [...letters(t)].length >= 3) lost.add(i);
    });
    cands = cands.map(([i, k, rest, w]) => [i, k, rest, w * (lines[i].p_start < 0.15 ? 0.5 : 1.0)]);
  }
  const chain = bestChain(cands, top);
  const shortLatin = new Set();
  texts.forEach((t, i) => { if (latinRatio(t) > 0.5 && lines[i].bbox[2] - lines[i].bbox[0] < 0.6 * areaWidth) shortLatin.add(i); });

  /** @type {Map<number, [number, string]>} */
  const starts = new Map(chain.map(([li, k, rest]) => [li, [k, rest]]));
  // numbers the chain skips, filled by lines whose number was not read, in order
  const expectedFirst = !chain.length ? 1 : top && top < chain[0][1] && chain[0][1] <= top + 3 ? top + 1
    : chain[0][1] <= 3 ? 1 : chain[0][1];
  /** @type {[number, number | null][]} */
  const bounds = [[-1, expectedFirst - 1], ...chain.map(([li, k]) => /** @type {[number, number]} */ ([li, k]))];
  const nexts = [...bounds.slice(1), [texts.length, null]];
  bounds.forEach(([la, ka], b) => {
    const [lb, kb] = nexts[b];
    let missing = kb !== null ? kb - /** @type {number} */ (ka) - 1 : 0;
    let fillers = [];
    for (let i = la + 1; i < lb; i++) if (lost.has(i) || (kb !== null && shortLatin.has(i))) fillers.push(i);
    if (kb === null) {
      fillers = []; // after the last note only a lost number starts one
      for (let i = la + 1; i < lb; i++) if (lost.has(i)) fillers.push(i);
      missing = fillers.length;
    }
    (missing > 0 ? fillers.slice(-missing) : []).forEach((i, n) => {
      starts.set(i, [/** @type {number} */ (ka) + 1 + n, strip(unlost(texts[i]))]);
    });
  });
  if (!chain.length && !starts.size) {
    // no number anywhere: lines starting with a lost number are notes numbered on from top or 1
    const k0 = top ? top + 1 : 1;
    sorted([...lost]).forEach((i, n) => { starts.set(i, [k0 + n, strip(unlost(texts[i]))]); });
  }

  /** @type {string[]} */
  const lead = [];
  /** @type {[number, string, boolean][]} */
  const notes = [];
  // for the review panel: the number of the note a line starts, 0 where it continues one
  lines.forEach((l, i) => { l.note_start = starts.has(i) ? /** @type {[number, string]} */ (starts.get(i))[0] : 0; });
  texts.forEach((t, i) => {
    const s = starts.get(i);
    if (s) notes.push([s[0], s[1], false]);
    else if (notes.length) notes[notes.length - 1][1] += ` ${t}`;
    else lead.push(t);
  });
  return [lead, notes];
}
