// What the EPUB converter's Python takes for granted, for its JavaScript port: rounding, division and
// remainder, comparisons of tuples, Python's idea of digits, letters and white space, medians and
// percentiles as numpy computes them, collections.Counter's order, and difflib.SequenceMatcher.
//
// Porting rules (see web/js/ebook/PORTING.md): a Python dict is a Map (a JS object would put keys
// that look like integers first), a set a Set, a tuple an array; Python objects are plain objects
// with the same attribute names, snake_case, and a `$type` (the class name).

/** Python's round(): half to even; with NDIGITS, on the binary value as Python does. @param {number} x @param {number} [ndigits] */
export function round(x, ndigits) {
  if (ndigits === undefined) {
    const f = Math.floor(x), d = x - f;
    if (d > 0.5) return f + 1;
    if (d < 0.5) return f;
    return f % 2 === 0 ? f : f + 1;
  }
  if (!Number.isFinite(x) || ndigits < 0 || ndigits > 60) return x;
  // Python rounds the exact (binary) value of X in decimal: read its digits, not X * 10**ndigits
  // (2.675 * 100 is 267.5 in floating point, but 2.675 is 2.67499999...)
  const neg = x < 0, s = Math.abs(x).toFixed(Math.min(100, ndigits + 40));
  const [whole, frac] = s.split('.');
  const kept = frac.slice(0, ndigits), rest = frac.slice(ndigits);
  let digits = whole + kept;
  const up = rest[0] > '5' || (rest[0] === '5' && (/[1-9]/.test(rest.slice(1)) || Number(digits[digits.length - 1]) % 2 === 1));
  if (up) { // add one in the last kept place
    const a = digits.split('').map(Number);
    let i = a.length - 1;
    while (i >= 0) { if (a[i] === 9) { a[i] = 0; i--; } else { a[i]++; break; } }
    digits = (i < 0 ? '1' : '') + a.join('');
  }
  const r = Number(`${digits.slice(0, digits.length - ndigits) || '0'}.${digits.slice(digits.length - ndigits)}`);
  return neg ? -r : r;
}

/** a // b. @param {number} a @param {number} b */
export const floordiv = (a, b) => Math.floor(a / b);
/** a % b with the sign of b, as Python. @param {number} a @param {number} b */
export const mod = (a, b) => ((a % b) + b) % b;

/** Python's comparison of two values: numbers, strings (by code point), booleans, null (None, only
 * equal to itself) and arrays (tuples and lists, element by element). @param {any} a @param {any} b @returns {number} */
export function cmp(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      const c = cmp(a[i], b[i]);
      if (c) return c;
    }
    return a.length - b.length;
  }
  if (typeof a === 'string' && typeof b === 'string') {
    if (a === b) return 0;
    // code points, not UTF-16 units (they differ only outside the BMP)
    const x = [...a], y = [...b];
    const n = Math.min(x.length, y.length);
    for (let i = 0; i < n; i++) {
      if (x[i] !== y[i]) return /** @type {number} */ (x[i].codePointAt(0)) - /** @type {number} */ (y[i].codePointAt(0));
    }
    return x.length - y.length;
  }
  if (a === b) return 0;
  if (a === null || b === null || a === undefined || b === undefined) throw new TypeError(`cannot compare ${a} and ${b}`);
  return Number(a) < Number(b) ? -1 : Number(a) > Number(b) ? 1 : 0;
}

/** sorted(items, key=key, reverse=reverse): stable, Python comparisons. @template T @param {T[]} items @param {(x: T) => any} [key] @param {boolean} [reverse] @returns {T[]} */
export function sorted(items, key = (x) => x, reverse = false) {
  const keyed = items.map((x, i) => [key(x), i, x]);
  keyed.sort((p, q) => {
    const c = cmp(p[0], q[0]);
    if (c) return reverse ? -c : c;
    return /** @type {number} */ (p[1]) - /** @type {number} */ (q[1]); // stable, also when reversed (as Python)
  });
  return keyed.map((k) => /** @type {T} */ (k[2]));
}

/** max(items, key=key): the first of the largest. @template T @param {T[]} items @param {(x: T) => any} [key] */
export function max(items, key = (x) => x) {
  if (!items.length) throw new Error('max() arg is an empty sequence');
  let best = items[0], bk = key(best);
  for (let i = 1; i < items.length; i++) { const k = key(items[i]); if (cmp(k, bk) > 0) { best = items[i]; bk = k; } }
  return best;
}
/** min(items, key=key): the first of the smallest. @template T @param {T[]} items @param {(x: T) => any} [key] */
export function min(items, key = (x) => x) {
  if (!items.length) throw new Error('min() arg is an empty sequence');
  let best = items[0], bk = key(best);
  for (let i = 1; i < items.length; i++) { const k = key(items[i]); if (cmp(k, bk) < 0) { best = items[i]; bk = k; } }
  return best;
}

/** sum(), with Python's float addition order. @param {number[]} xs */
export const sum = (xs) => xs.reduce((t, x) => t + x, 0);

// ---- characters ----------------------------------------------------------------------------------

/** str.isdigit() for one character or a string (Unicode decimal digits; Python also counts superscripts). @param {string} s */
export const isdigit = (s) => s.length > 0 && /^[\p{Nd}\u00B2\u00B3\u00B9\u2070\u2074-\u2079\u2080-\u2089]+$/u.test(s);
/** str.isdecimal(). @param {string} s */
export const isdecimal = (s) => s.length > 0 && /^\p{Nd}+$/u.test(s);
/** str.isalpha(): letters (L*), not marks. @param {string} s */
export const isalpha = (s) => s.length > 0 && /^\p{L}+$/u.test(s);
/** str.isalnum(). @param {string} s */
export const isalnum = (s) => s.length > 0 && /^[\p{L}\p{N}]+$/u.test(s);
/** str.isupper() / islower() for Latin text, as Python (cased letters only). @param {string} s */
export const isupper = (s) => /\p{Lu}/u.test(s) && !/\p{Ll}/u.test(s);
/** @param {string} s */
export const islower = (s) => /\p{Ll}/u.test(s) && !/\p{Lu}/u.test(s);

/** Python's white space (str.isspace, str.split(), str.strip()): not U+200C (ZWNJ), not U+FEFF. */
export const WS = '\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const WS_RUN = new RegExp(`[${WS}]+`, 'u');
const WS_LEFT = new RegExp(`^[${WS}]+`, 'u'), WS_RIGHT = new RegExp(`[${WS}]+$`, 'u');
/** @param {string} s */
export const isspace = (s) => s.length > 0 && new RegExp(`^[${WS}]+$`, 'u').test(s);
/** str.split() with no argument. @param {string} s */
export const split = (s) => s.split(WS_RUN).filter((x) => x.length > 0);
/** str.strip(chars). @param {string} s @param {string} [chars] */
export function strip(s, chars) { return rstrip(lstrip(s, chars), chars); }
/** @param {string} s @param {string} [chars] */
export function lstrip(s, chars) {
  if (chars === undefined) return s.replace(WS_LEFT, '');
  const set = new Set(chars);
  const a = [...s];
  let i = 0;
  while (i < a.length && set.has(a[i])) i++;
  return a.slice(i).join('');
}
/** @param {string} s @param {string} [chars] */
export function rstrip(s, chars) {
  if (chars === undefined) return s.replace(WS_RIGHT, '');
  const set = new Set(chars);
  const a = [...s];
  let j = a.length;
  while (j > 0 && set.has(a[j - 1])) j--;
  return a.slice(0, j).join('');
}

/**
 * Python `re` classes in JavaScript regular expressions (use the `u` flag): \d is any decimal digit
 * (Persian digits too), \w letters, digits and underscore of every script, \s Python's white space.
 * Write PY_D, PY_W, PY_S inside a character class or use pyRe for a whole pattern.
 */
export const PY_D = '\\p{Nd}', PY_W = '\\p{L}\\p{N}_', PY_S = WS;
/**
 * A Python regular expression as a JS RegExp: \d, \D, \w, \W, \s, \S and \b, \B translated to their
 * Unicode meaning (Python's str patterns), `u` flag always on. Write the pattern as in Python (named
 * groups (?P<name>...) become (?<name>...)).
 * @param {string} pattern @param {string} [flags]
 */
export function pyRe(pattern, flags = '') {
  let out = '', inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\' && i + 1 < pattern.length) {
      const e = pattern[++i];
      const m = { d: PY_D, w: PY_W, s: PY_S };
      if (e in m) out += inClass ? /** @type {any} */ (m)[e] : `[${/** @type {any} */ (m)[e]}]`;
      else if (e === 'D' || e === 'W' || e === 'S') {
        const inner = /** @type {any} */ (m)[e.toLowerCase()];
        if (inClass) throw new Error(`pyRe: \\${e} inside a class is not supported: ${pattern}`);
        out += `[^${inner}]`;
      } else if (e === 'b' && !inClass) out += `(?:(?<=[${PY_W}])(?![${PY_W}])|(?<![${PY_W}])(?=[${PY_W}]))`;
      else if (e === 'B' && !inClass) out += `(?:(?<=[${PY_W}])(?=[${PY_W}])|(?<![${PY_W}])(?![${PY_W}]))`;
      else if (e === 'Z' && !inClass) out += '$(?![\\s\\S])';
      else if (e === 'A' && !inClass) out += '^';
      else out += `\\${e}`;
      continue;
    }
    if (c === '[' && !inClass) inClass = true;
    else if (c === ']' && inClass) inClass = false;
    if (c === '(' && pattern.startsWith('(?P<', i)) { out += '(?<'; i += 3; continue; }
    if (c === '(' && pattern.startsWith('(?P=', i)) {
      const end = pattern.indexOf(')', i);
      out += `\\k<${pattern.slice(i + 4, end)}>`;
      i = end;
      continue;
    }
    out += c;
  }
  return new RegExp(out, flags.includes('u') ? flags : `${flags}u`);
}

/** re.sub(pattern, repl, s) with Python's replacement syntax (\1, \g<name>) or a function of the match. @param {RegExp} re @param {string | ((m: RegExpExecArray) => string)} repl @param {string} s @param {number} [count] */
export function sub(re, repl, s, count = 0) {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  let n = 0;
  return s.replace(g, (...args) => {
    if (count && n >= count) return args[0];
    n++;
    const groups = typeof args[args.length - 1] === 'object' ? args[args.length - 1] : undefined;
    const nums = args.slice(0, groups ? -3 : -2);
    if (typeof repl === 'function') {
      const m = /** @type {any} */ (nums);
      m.index = args[groups ? args.length - 3 : args.length - 2];
      m.input = s;
      m.groups = groups;
      return repl(m);
    }
    return repl.replace(/\\(\d+)|\\g<(\w+)>|\\(.)/g, (_, d, name, other) => {
      if (d !== undefined) return nums[Number(d)] ?? '';
      if (name !== undefined) return /^\d+$/.test(name) ? (nums[Number(name)] ?? '') : (groups?.[name] ?? '');
      return { n: '\n', t: '\t', '\\': '\\' }[/** @type {string} */ (other)] ?? `\\${other}`;
    });
  });
}

/** re.findall: the whole matches, or the first group's, or the groups'. @param {RegExp} re @param {string} s */
export function findall(re, s) {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  const out = [];
  for (const m of s.matchAll(g)) out.push(m.length === 1 ? m[0] : m.length === 2 ? (m[1] ?? '') : m.slice(1).map((x) => x ?? ''));
  return out;
}

/** re.fullmatch. @param {RegExp} re @param {string} s */
export function fullmatch(re, s) {
  const r = new RegExp(`^(?:${re.source})$`, re.flags.replace('g', ''));
  return r.exec(s);
}
/** re.match: at the start. @param {RegExp} re @param {string} s */
export function match(re, s) {
  const r = new RegExp(`^(?:${re.source})`, re.flags.replace('g', ''));
  return r.exec(s);
}

/** len(s) in code points (Python's len of a str). @param {string} s */
export const len = (s) => { let n = 0; for (const _ of s) n++; return n; };
/** s[a:b] in code points. @param {string} s @param {number} [a] @param {number} [b] */
export function slice(s, a, b) { return [...s].slice(a, b).join(''); }

// ---- numbers ---------------------------------------------------------------------------------------

/** numpy.median / statistics.median: the middle value, the mean of the two middle ones. @param {number[]} xs */
export function median(xs) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b), n = s.length, h = Math.floor(n / 2);
  return n % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}

/**
 * numpy.percentile (linear, the default) exactly as numpy 2 computes it: index (n-1)*(q/100), and
 * numpy's _lerp, which takes b - d*(1-t) from t >= 0.5. @param {number[]} xs @param {number} q 0..100
 */
export function percentile(xs, q) {
  const s = Float64Array.from(xs).sort(), n = s.length;
  if (!n) return NaN;
  const v = (n - 1) * (q / 100);
  if (v >= n - 1) return s[n - 1];
  const lo = Math.floor(v), t = v - lo, a = s[lo], b = s[lo + 1], d = b - a;
  return t >= 0.5 ? b - d * (1 - t) : a + d * t;
}

/** numpy.mean. @param {number[]} xs */
export const mean = (xs) => (xs.length ? sum(xs) / xs.length : NaN);

// ---- collections -----------------------------------------------------------------------------------

/** collections.Counter of ITEMS: a Map from item to count, in first-seen order. @template T @param {Iterable<T>} items @returns {Map<T, number>} */
export function counter(items) {
  /** @type {Map<T, number>} */
  const m = new Map();
  for (const x of items) m.set(x, (m.get(x) ?? 0) + 1);
  return m;
}
/** Counter.most_common(n): by count, ties in first-seen order. @template T @param {Map<T, number>} c @param {number} [n] @returns {[T, number][]} */
export function mostCommon(c, n) {
  const all = [...c].map((e, i) => /** @type {[T, number, number]} */ ([e[0], e[1], i]));
  all.sort((a, b) => b[1] - a[1] || a[2] - b[2]);
  return all.slice(0, n ?? all.length).map(([k, v]) => [k, v]);
}

/** A Map key for a tuple: Maps compare arrays by identity, so tuples used as keys are joined. @param {any[]} t */
export const tupleKey = (t) => JSON.stringify(t);

// ---- difflib.SequenceMatcher -------------------------------------------------------------------------

/**
 * difflib.SequenceMatcher(None, a, b, autojunk=AUTOJUNK) on strings (by code point) or arrays (by
 * ===, or by a key: elements are compared as Python would compare them for equality).
 */
export class SequenceMatcher {
  /** @param {string | any[]} a @param {string | any[]} b @param {boolean} [autojunk] */
  constructor(a, b, autojunk = true) {
    this.a = typeof a === 'string' ? [...a] : a;
    this.b = typeof b === 'string' ? [...b] : b;
    this.autojunk = autojunk;
    /** @type {[number, number, number][] | null} */
    this.matching = null;
    this.chainB();
  }

  /** @param {any} x */
  static key(x) { return typeof x === 'object' && x !== null ? JSON.stringify(x) : x; }

  chainB() {
    const b = this.b;
    /** @type {Map<any, number[]>} */
    const b2j = new Map();
    b.forEach((elt, i) => {
      const k = SequenceMatcher.key(elt);
      let idx = b2j.get(k);
      if (!idx) { idx = []; b2j.set(k, idx); }
      idx.push(i);
    });
    this.bpopular = new Set();
    const n = b.length;
    if (this.autojunk && n >= 200) {
      const ntest = Math.floor(n / 100) + 1;
      for (const [elt, idxs] of [...b2j]) {
        if (idxs.length > ntest) { this.bpopular.add(elt); b2j.delete(elt); }
      }
    }
    this.b2j = b2j;
  }

  /** @param {number} alo @param {number} ahi @param {number} blo @param {number} bhi @returns {[number, number, number]} */
  findLongestMatch(alo, ahi, blo, bhi) {
    const a = this.a, b = this.b, b2j = /** @type {Map<any, number[]>} */ (this.b2j);
    let besti = alo, bestj = blo, bestsize = 0;
    /** @type {Map<number, number>} */
    let j2len = new Map();
    for (let i = alo; i < ahi; i++) {
      /** @type {Map<number, number>} */
      const newj2len = new Map();
      for (const j of b2j.get(SequenceMatcher.key(a[i])) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        newj2len.set(j, k);
        if (k > bestsize) { besti = i - k + 1; bestj = j - k + 1; bestsize = k; }
      }
      j2len = newj2len;
    }
    const eq = (/** @type {number} */ i, /** @type {number} */ j) => SequenceMatcher.key(a[i]) === SequenceMatcher.key(b[j]);
    // extend the match by equal elements on both sides: with no junk function (isjunk=None), CPython's
    // "non-junk" extension takes every equal element, popular ones too, and its "junk" one none
    while (besti > alo && bestj > blo && eq(besti - 1, bestj - 1)) { besti--; bestj--; bestsize++; }
    while (besti + bestsize < ahi && bestj + bestsize < bhi && eq(besti + bestsize, bestj + bestsize)) bestsize++;
    return [besti, bestj, bestsize];
  }

  /** @returns {[number, number, number][]} */
  getMatchingBlocks() {
    if (this.matching) return this.matching;
    const la = this.a.length, lb = this.b.length;
    const queue = [[0, la, 0, lb]];
    /** @type {[number, number, number][]} */
    const blocks = [];
    while (queue.length) {
      const [alo, ahi, blo, bhi] = /** @type {number[]} */ (queue.pop());
      const x = this.findLongestMatch(alo, ahi, blo, bhi);
      const [i, j, k] = x;
      if (k) {
        blocks.push(x);
        if (alo < i && blo < j) queue.push([alo, i, blo, j]);
        if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
      }
    }
    blocks.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
    /** @type {[number, number, number][]} */
    const out = [];
    let i1 = 0, j1 = 0, k1 = 0;
    for (const [i2, j2, k2] of blocks) {
      if (i1 + k1 === i2 && j1 + k1 === j2) k1 += k2;
      else {
        if (k1) out.push([i1, j1, k1]);
        [i1, j1, k1] = [i2, j2, k2];
      }
    }
    if (k1) out.push([i1, j1, k1]);
    out.push([la, lb, 0]);
    this.matching = out;
    return out;
  }

  ratio() {
    const matches = sum(this.getMatchingBlocks().map((m) => m[2]));
    const t = this.a.length + this.b.length;
    return t ? (2 * matches) / t : 1;
  }

  /** @returns {[string, number, number, number, number][]} */
  getOpcodes() {
    let i = 0, j = 0;
    /** @type {[string, number, number, number, number][]} */
    const out = [];
    for (const [ai, bj, size] of this.getMatchingBlocks()) {
      const tag = i < ai && j < bj ? 'replace' : i < ai ? 'delete' : j < bj ? 'insert' : '';
      if (tag) out.push([tag, i, ai, j, bj]);
      i = ai + size; j = bj + size;
      if (size) out.push(['equal', ai, i, bj, j]);
    }
    return out;
  }
}
