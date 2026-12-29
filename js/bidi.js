// Reading order <-> display order for one text line: a line-for-line port of parisaocr/bidi.py and
// of the Unicode Bidirectional Algorithm in parisaocr/_bidi (Kraken 7.1.1, Apache-2.0, by Benjamin
// Kiessling), so that the page turns the model's output into reading order exactly as Python does.
// The model was trained on lines put into display order by that same algorithm.
//
// Strings are handled as arrays of code points, as Python indexes them.

import { BRACKETS, CLASS_ENDS, CLASS_NAMES, CLASS_STARTS, MIRRORED } from './bidi-data.js';

export const ZWNJ = '\u200c';
export const PLACEHOLDER = '\u00a6'; // a neutral that stays in place between two letters

const MAX_DEPTH = 125; // BD2
const MAX_PAIRING_DEPTH = 63; // BD16
const ISOLATE_INITIATORS = new Set(['LRI', 'RLI', 'FSI']);
const ISOLATES = new Set(['LRI', 'RLI', 'FSI', 'PDI']);
const EXPLICIT_EMBEDDINGS = new Set(['RLE', 'LRE', 'RLO', 'LRO']);
const NI = new Set(['B', 'S', 'WS', 'ON', 'LRI', 'RLI', 'FSI', 'PDI']);
const CANON_BRACKETS = new Map([[0x3008, 0x2329], [0x3009, 0x232a]]);

/** @type {Map<number, string>} */
const classCache = new Map();

/** Bidi_Class of a code point. @param {number} cp */
export function bidiClass(cp) {
  let c = classCache.get(cp);
  if (c !== undefined) return c;
  // the last range starting at or before cp (bisect_right - 1)
  let lo = 0, hi = CLASS_STARTS.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (CLASS_STARTS[mid] <= cp) lo = mid + 1; else hi = mid;
  }
  const idx = lo - 1;
  c = idx >= 0 && cp <= CLASS_ENDS[idx] ? CLASS_NAMES[idx] : 'L';
  classCache.set(cp, c);
  return c;
}

/** @param {number} level */
const direction = (level) => (level % 2 ? 'R' : 'L');

/** P2/P3. @param {string[]} types @param {number} start @param {number} end */
function firstStrongLevel(types, start, end) {
  let depth = 0;
  for (let i = start; i < end; i++) {
    const t = types[i];
    if (ISOLATE_INITIATORS.has(t)) depth++;
    else if (t === 'PDI') { if (depth > 0) depth--; }
    else if (depth === 0) {
      if (t === 'L') return 0;
      if (t === 'R' || t === 'AL') return 1;
    }
  }
  return 0;
}

/** BD9. @param {string[]} types */
function matchIsolates(types) {
  /** @type {Map<number, number | null>} */
  const matchingPdi = new Map();
  const matchedPdis = new Set();
  const stack = [];
  types.forEach((t, idx) => {
    if (ISOLATE_INITIATORS.has(t)) stack.push(idx);
    else if (t === 'PDI' && stack.length) {
      const initiator = /** @type {number} */ (stack.pop());
      matchingPdi.set(initiator, idx);
      matchedPdis.add(idx);
    }
  });
  for (const initiator of stack) matchingPdi.set(initiator, null);
  return { matchingPdi, matchedPdis };
}

/**
 * X1-X9; levels of characters removed by X9 are null. Overrides are applied to wtypes in place.
 * @param {string[]} types @param {string[]} wtypes @param {Map<number, number | null>} matchingPdi @param {number} paraLevel
 */
function explicitLevels(types, wtypes, matchingPdi, paraLevel) {
  /** @type {(number | null)[]} */
  const levels = new Array(types.length).fill(paraLevel);
  /** @type {[number, string, boolean][]} */
  const stack = [[paraLevel, 'N', false]];
  let overflowIsolates = 0, overflowEmbeddings = 0, validIsolates = 0;
  const top = () => stack[stack.length - 1];
  types.forEach((t, idx) => {
    if (EXPLICIT_EMBEDDINGS.has(t)) {
      levels[idx] = null;
      const newLevel = t[0] === 'R' ? (top()[0] + 1) | 1 : (top()[0] + 2) & ~1;
      if (newLevel <= MAX_DEPTH && !overflowIsolates && !overflowEmbeddings) {
        stack.push([newLevel, t === 'RLO' ? 'R' : t === 'LRO' ? 'L' : 'N', false]);
      } else if (!overflowIsolates) overflowEmbeddings++;
    } else if (ISOLATE_INITIATORS.has(t)) {
      const [level, override] = top();
      levels[idx] = level;
      if (override !== 'N') wtypes[idx] = override;
      let rtl;
      if (t === 'FSI') {
        const pdi = matchingPdi.get(idx);
        rtl = firstStrongLevel(types, idx + 1, pdi != null ? pdi : types.length) === 1;
      } else rtl = t === 'RLI';
      const newLevel = rtl ? (level + 1) | 1 : (level + 2) & ~1;
      if (newLevel <= MAX_DEPTH && !overflowIsolates && !overflowEmbeddings) {
        validIsolates++;
        stack.push([newLevel, 'N', true]);
      } else overflowIsolates++;
    } else if (t === 'PDI') {
      if (overflowIsolates) overflowIsolates--;
      else if (validIsolates) {
        overflowEmbeddings = 0;
        while (!top()[2]) stack.pop();
        stack.pop();
        validIsolates--;
      }
      const [level, override] = top();
      levels[idx] = level;
      if (override !== 'N') wtypes[idx] = override;
    } else if (t === 'PDF') {
      levels[idx] = null;
      if (!overflowIsolates) {
        if (overflowEmbeddings) overflowEmbeddings--;
        else if (!top()[2] && stack.length > 1) stack.pop();
      }
    } else if (t === 'B') {
      levels[idx] = paraLevel;
    } else if (t === 'BN') {
      levels[idx] = null;
    } else {
      const [level, override] = top();
      levels[idx] = level;
      if (override !== 'N') wtypes[idx] = override;
    }
  });
  return levels;
}

/**
 * X10/BD13: isolating run sequences with their sos/eos.
 * @param {string[]} types @param {any[]} levels @param {number[]} keep
 * @param {Map<number, number | null>} matchingPdi @param {Set<number>} matchedPdis @param {number} paraLevel
 * @returns {[number[], string, string][]}
 */
function isolatingRunSequences(types, levels, keep, matchingPdi, matchedPdis, paraLevel) {
  if (!keep.length) return [];
  /** @type {number[][]} */
  const runs = [];
  const runOf = new Map();
  for (const pos of keep) {
    const last = runs.length ? runs[runs.length - 1] : null;
    if (last && levels[pos] === levels[last[last.length - 1]]) last.push(pos);
    else runs.push([pos]);
    runOf.set(pos, runs.length - 1);
  }
  const keepIndex = new Map(keep.map((pos, k) => [pos, k]));
  /** @type {[number[], string, string][]} */
  const sequences = [];
  for (const run of runs) {
    if (types[run[0]] === 'PDI' && matchedPdis.has(run[0])) continue;
    const seq = [...run];
    while (ISOLATE_INITIATORS.has(types[seq[seq.length - 1]]) && matchingPdi.get(seq[seq.length - 1]) != null) {
      seq.push(...runs[runOf.get(matchingPdi.get(seq[seq.length - 1]))]);
    }
    const first = seq[0], last = seq[seq.length - 1];
    let k = /** @type {number} */ (keepIndex.get(first));
    const prevLevel = k > 0 ? levels[keep[k - 1]] : paraLevel;
    const sos = direction(Math.max(levels[first], prevLevel));
    let nextLevel;
    if (ISOLATE_INITIATORS.has(types[last]) && matchingPdi.get(last) == null) nextLevel = paraLevel;
    else {
      k = /** @type {number} */ (keepIndex.get(last));
      nextLevel = k + 1 < keep.length ? levels[keep[k + 1]] : paraLevel;
    }
    const eos = direction(Math.max(levels[last], nextLevel));
    sequences.push([seq, sos, eos]);
  }
  return sequences;
}

/** W1-W7. @param {number[]} seq @param {string} sos @param {string} eos @param {string[]} w */
function resolveWeak(seq, sos, eos, w) {
  let prev = sos;
  for (const pos of seq) {
    if (w[pos] === 'NSM') w[pos] = ISOLATES.has(prev) ? 'ON' : prev;
    prev = w[pos];
  }
  let strong = sos;
  for (const pos of seq) {
    if (w[pos] === 'EN' && strong === 'AL') w[pos] = 'AN';
    if (w[pos] === 'L' || w[pos] === 'R' || w[pos] === 'AL') strong = w[pos];
  }
  for (const pos of seq) if (w[pos] === 'AL') w[pos] = 'R';
  for (let k = 1; k < seq.length - 1; k++) {
    const t = w[seq[k]], p = w[seq[k - 1]], n = w[seq[k + 1]];
    if (t === 'ES' && p === 'EN' && n === 'EN') w[seq[k]] = 'EN';
    else if (t === 'CS' && p === n && (p === 'EN' || p === 'AN')) w[seq[k]] = p;
  }
  let k = 0;
  while (k < seq.length) {
    if (w[seq[k]] === 'ET') {
      let j = k;
      while (j < seq.length && w[seq[j]] === 'ET') j++;
      const before = k > 0 ? w[seq[k - 1]] : sos;
      const after = j < seq.length ? w[seq[j]] : eos;
      if (before === 'EN' || after === 'EN') for (let m = k; m < j; m++) w[seq[m]] = 'EN';
      k = j;
    } else k++;
  }
  for (const pos of seq) if (w[pos] === 'ET' || w[pos] === 'ES' || w[pos] === 'CS') w[pos] = 'ON';
  strong = sos;
  for (const pos of seq) {
    if (w[pos] === 'EN' && strong === 'L') w[pos] = 'L';
    if (w[pos] === 'L' || w[pos] === 'R') strong = w[pos];
  }
}

/** @param {string} t */
const n0Strong = (t) => (t === 'L' ? 'L' : t === 'R' || t === 'EN' || t === 'AN' ? 'R' : null);

/**
 * N0 with BD14-BD16.
 * @param {number[]} seq @param {string} sos @param {string[]} types @param {string[]} w @param {number[]} cps @param {string} embeddingDir
 */
function resolveBrackets(seq, sos, types, w, cps, embeddingDir) {
  /** @type {[number, number][]} */
  const stack = [];
  /** @type {[number, number][]} */
  const pairs = [];
  for (let k = 0; k < seq.length; k++) {
    const pos = seq[k];
    if (w[pos] !== 'ON') continue;
    const bracket = BRACKETS.get(cps[pos]);
    if (bracket === undefined) continue;
    if (bracket[1] === 'o') {
      if (stack.length === MAX_PAIRING_DEPTH) break;
      stack.push([CANON_BRACKETS.get(cps[pos]) ?? cps[pos], k]);
    } else {
      const opener = CANON_BRACKETS.get(bracket[0]) ?? bracket[0];
      for (let si = stack.length - 1; si >= 0; si--) {
        if (stack[si][0] === opener) {
          pairs.push([stack[si][1], k]);
          stack.length = si;
          break;
        }
      }
    }
  }
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const opposite = embeddingDir === 'R' ? 'L' : 'R';
  for (const [openK, closeK] of pairs) {
    let foundOpposite = false;
    let newType = null;
    for (let k = openK + 1; k < closeK; k++) {
      const strong = n0Strong(w[seq[k]]);
      if (strong === embeddingDir) { newType = embeddingDir; break; }
      else if (strong !== null) foundOpposite = true;
    }
    if (newType === null) {
      if (!foundOpposite) continue; // N0 d
      let context = sos;
      for (let k = openK - 1; k >= 0; k--) {
        const strong = n0Strong(w[seq[k]]);
        if (strong !== null) { context = strong; break; }
      }
      newType = context === opposite ? opposite : embeddingDir;
    }
    w[seq[openK]] = newType;
    w[seq[closeK]] = newType;
    for (const bracketK of [openK, closeK]) {
      for (let k = bracketK + 1; k < seq.length; k++) {
        if (types[seq[k]] !== 'NSM') break;
        w[seq[k]] = newType;
      }
    }
  }
}

/** N1/N2. @param {number[]} seq @param {string} sos @param {string} eos @param {string[]} w @param {string} embeddingDir */
function resolveNeutrals(seq, sos, eos, w, embeddingDir) {
  let k = 0;
  const n = seq.length;
  while (k < n) {
    if (NI.has(w[seq[k]])) {
      let j = k;
      while (j < n && NI.has(w[seq[j]])) j++;
      let before = k > 0 ? w[seq[k - 1]] : sos;
      let after = j < n ? w[seq[j]] : eos;
      if (before === 'EN' || before === 'AN') before = 'R';
      if (after === 'EN' || after === 'AN') after = 'R';
      const fill = before === after ? before : embeddingDir;
      for (let m = k; m < j; m++) w[seq[m]] = fill;
      k = j;
    } else k++;
  }
}

/**
 * X1-L2 over one paragraph: the resolved levels and the visual order (left to right) of the kept indices.
 * @param {string[]} types @param {number[]} cps @param {number} paraLevel
 */
function resolveLevels(types, cps, paraLevel) {
  const w = [...types];
  const { matchingPdi, matchedPdis } = matchIsolates(types);
  const levels = explicitLevels(types, w, matchingPdi, paraLevel);
  const keep = [];
  levels.forEach((l, i) => { if (l !== null) keep.push(i); });
  for (const [seq, sos, eos] of isolatingRunSequences(types, levels, keep, matchingPdi, matchedPdis, paraLevel)) {
    const embeddingDir = direction(/** @type {number} */ (levels[seq[0]]));
    resolveWeak(seq, sos, eos, w);
    resolveBrackets(seq, sos, types, w, cps, embeddingDir);
    resolveNeutrals(seq, sos, eos, w, embeddingDir);
  }
  const lv = /** @type {number[]} */ (levels);
  for (const pos of keep) { // I1/I2
    if (lv[pos] % 2) { if (w[pos] !== 'R') lv[pos] += 1; }
    else if (w[pos] === 'R') lv[pos] += 1;
    else if (w[pos] === 'EN' || w[pos] === 'AN') lv[pos] += 2;
  }
  let reset = true; // L1, with the original types
  for (let i = keep.length - 1; i >= 0; i--) {
    const pos = keep[i], t = types[pos];
    if (t === 'B' || t === 'S') { lv[pos] = paraLevel; reset = true; }
    else if (t === 'WS' || ISOLATES.has(t)) { if (reset) lv[pos] = paraLevel; }
    else reset = false;
  }
  const visual = [...keep]; // L2
  if (visual.length) {
    let highest = -1, lowestOdd = Infinity;
    for (const pos of visual) {
      highest = Math.max(highest, lv[pos]);
      if (lv[pos] % 2) lowestOdd = Math.min(lowestOdd, lv[pos]);
    }
    if (lowestOdd !== Infinity) {
      for (let level = highest; level >= lowestOdd; level--) {
        let k = 0;
        while (k < visual.length) {
          if (lv[visual[k]] >= level) {
            let j = k;
            while (j < visual.length && lv[visual[j]] >= level) j++;
            const rev = visual.slice(k, j).reverse();
            for (let m = k; m < j; m++) visual[m] = rev[m - k];
            k = j;
          } else k++;
        }
      }
    }
  }
  return { levels: lv, visual };
}

/**
 * The text reordered by the bidi algorithm (one paragraph), and for each of its characters the index
 * (in code points) of the character of `text` it came from. Mirrored characters are mirrored;
 * explicit formatting and BN characters are removed.
 * @param {string} text @param {'L' | 'R' | null} [baseDir]
 * @returns {[string, number[]]}
 */
export function getDisplayMap(text, baseDir = null) {
  const cps = Array.from(text, (ch) => /** @type {number} */ (ch.codePointAt(0)));
  const types = cps.map(bidiClass);
  const paraLevel = baseDir === null ? firstStrongLevel(types, 0, types.length) : baseDir === 'L' ? 0 : 1;
  const { levels, visual } = resolveLevels(types, cps, paraLevel);
  let display = '';
  const order = [];
  for (const k of visual) {
    if (ISOLATES.has(types[k])) continue;
    let cp = cps[k];
    if (levels[k] % 2 && MIRRORED.has(cp)) cp = /** @type {number} */ (MIRRORED.get(cp)); // L4
    display += String.fromCodePoint(cp);
    order.push(k);
  }
  return [display, order];
}

const LETTER = /\p{L}/u;

/** "L" for a line with more Latin than Arabic-script letters, else "R" (as parisaocr.bidi.base_direction). @param {string} text */
export function baseDirection(text) {
  let latin = 0, arabic = 0;
  for (const ch of text) {
    const c = bidiClass(/** @type {number} */ (ch.codePointAt(0)));
    if (c === 'L' && LETTER.test(ch)) latin++;
    if (c === 'R' || c === 'AL') arabic++;
  }
  return latin > arabic ? 'L' : 'R';
}

/**
 * Reading order of a line given in display order, with each character's index in the display string
 * (ZWNJ protected, base direction from the line itself), as parisaocr.bidi.to_logical.
 * @param {string} display @param {'L' | 'R' | null} [base]
 * @returns {[string, number[]]}
 */
export function toLogical(display, base = null) {
  const b = base ?? baseDirection(display);
  const [text, order] = getDisplayMap(display.replaceAll(ZWNJ, PLACEHOLDER), b);
  return [text.replaceAll(PLACEHOLDER, ZWNJ), order];
}

/** Display order of a line in reading order, as parisaocr.bidi.to_display. @param {string} text @param {'L' | 'R' | null} [base] */
export function toDisplay(text, base = null) {
  const b = base ?? baseDirection(text);
  return getDisplayMap(text.replaceAll(ZWNJ, PLACEHOLDER), b)[0].replaceAll(PLACEHOLDER, ZWNJ);
}
