// Python semantics the label and correction paths need beyond py.js: JSON data as Python's json gives it (dicts as
// Maps), truthiness of any value, `a or b`, re.finditer from a position, str.rfind, isinstance(x, int).
// Candidates for py.js.

/**
 * JSON data as Python's json.loads gives it: objects become Maps (string keys, in order), arrays stay arrays.
 * @param {any} v
 */
export function toPy(v) {
  if (v === null || v === undefined || typeof v !== 'object') return v ?? null;
  if (Array.isArray(v)) return v.map(toPy);
  if (v instanceof Map) return new Map([...v].map(([k, x]) => [k, toPy(x)]));
  return new Map(Object.entries(v).map(([k, x]) => [k, toPy(x)]));
}

/** Python data (Maps, arrays) as JSON data. @param {any} v @returns {any} */
export function toJson(v) {
  if (v === null || v === undefined || typeof v !== 'object') return v ?? null;
  if (Array.isArray(v)) return v.map(toJson);
  if (v instanceof Map) return Object.fromEntries([...v].map(([k, x]) => [String(k), toJson(x)]));
  if (v instanceof Set) return [...v].map(toJson);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toJson(x)]));
}

/** Python's bool(v): None, False, 0, '', and empty lists, dicts and sets are false. @param {any} v */
export function truthy(v) {
  if (v === null || v === undefined || v === false || v === 0 || v === '' || Number.isNaN(v)) return false;
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof Map || v instanceof Set) return v.size > 0;
  return true;
}

/** Python's `a or b or ...`: the first true value, else the last. @param {...any} vs */
export function or(...vs) {
  for (let i = 0; i < vs.length - 1; i++) if (truthy(vs[i])) return vs[i];
  return vs[vs.length - 1] ?? null;
}

/** dict.get(k, d) on a Map (a missing Map: d). @param {any} m @param {any} k @param {any} [d] */
export const get = (m, k, d = null) => (m instanceof Map && m.has(k) ? m.get(k) : d);

/** isinstance(v, int) and not a bool. @param {any} v */
export const isInt = (v) => typeof v === 'number' && Number.isInteger(v);

/** int(v) of a number or a numeric string (truncating). @param {any} v */
export function pyInt(v) {
  if (typeof v === 'boolean') return v ? 1 : 0;
  const x = typeof v === 'string' ? Number(v.trim()) : Number(v);
  if (!Number.isFinite(x)) throw new Error(`int(): ${JSON.stringify(v)}`);
  return Math.trunc(x);
}

/**
 * re.finditer(text, pos): every match from POS on (lookbehind sees the text before POS, as in Python), with their
 * group spans (`m.indices`).
 * @param {RegExp} re @param {string} text @param {number} [pos] @returns {RegExpExecArray[]}
 */
export function finditer(re, text, pos = 0) {
  let flags = re.flags;
  if (!flags.includes('g')) flags += 'g';
  if (!flags.includes('d')) flags += 'd';
  const g = new RegExp(re.source, flags.replace('y', ''));
  g.lastIndex = pos;
  const out = [];
  for (let m = g.exec(text); m !== null; m = g.exec(text)) {
    out.push(m);
    if (m[0] === '') g.lastIndex++;
  }
  return out;
}

/** pattern.match(text, pos): a match starting at POS, or null. @param {RegExp} re @param {string} text @param {number} pos */
export function matchAt(re, text, pos) {
  const y = new RegExp(re.source, `${re.flags.replace('g', '')}y`);
  y.lastIndex = pos;
  return y.exec(text);
}

/** str.rfind(sub, 0, end): the last index of SUB wholly before END, or -1. @param {string} s @param {string} sub @param {number} end */
export function rfind(s, sub, end) {
  const from = end - sub.length;
  return from < 0 ? -1 : s.lastIndexOf(sub, from);
}

/** Unique items in order (list(dict.fromkeys(xs))). @template T @param {T[]} xs @returns {T[]} */
export const uniq = (xs) => [...new Set(xs)];
