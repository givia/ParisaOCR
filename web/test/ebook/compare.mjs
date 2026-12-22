// Compare two stage outputs in the graph format (web/tools/ebook_dump.py, web/js/ebook/graph.js):
// the Python converter's and the port's. Objects are matched by position, so their ids may differ;
// a reference must point to the object matched with the one the other side's points to. Numbers
// agree within a relative 1e-9; a missing attribute is the same as None.
//
//     node web/test/ebook/compare.mjs EXPECTED.json ACTUAL.json [MAX_DIFFS]

import { readFileSync } from 'node:fs';

/**
 * @param {any} want @param {any} got @param {{ max?: number, tol?: number }} [opts]
 * @returns {{ diffs: string[], count: number }}
 */
export function compare(want, got, { max = 20, tol = 1e-9 } = {}) {
  /** @type {Map<number, number>} */
  const idMap = new Map(); // expected id -> actual id
  /** @type {Map<number, string>} */
  const wantPath = new Map();
  const diffs = [];
  let count = 0;
  const report = (/** @type {string} */ path, /** @type {string} */ msg) => {
    count++;
    if (diffs.length < max) diffs.push(`${path}: ${msg}`);
  };
  const show = (/** @type {any} */ v) => {
    const s = JSON.stringify(v);
    return s && s.length > 160 ? `${s.slice(0, 160)}…` : s;
  };
  const walk = (/** @type {any} */ a, /** @type {any} */ b, /** @type {string} */ path) => {
    if (a === undefined) a = null;
    if (b === undefined) b = null;
    if (typeof a === 'number' && typeof b === 'number') {
      if (a !== b && Math.abs(a - b) > tol * Math.max(1, Math.abs(a), Math.abs(b))) report(path, `${a} != ${b}`);
      return;
    }
    // a tuple used as a dict key or set member is its JSON text in the port (py.tupleKey)
    if (Array.isArray(a) && typeof b === 'string' && JSON.stringify(a) === b) return;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
      if (a !== b) report(path, `${show(a)} != ${show(b)}`);
      return;
    }
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b)) { report(path, `${show(a)} != ${show(b)}`); return; }
      if (a.length !== b.length) report(path, `length ${a.length} != ${b.length}`);
      for (let i = 0; i < Math.min(a.length, b.length); i++) walk(a[i], b[i], `${path}[${i}]`);
      return;
    }
    if ('$ref' in a || '$ref' in b) {
      const ida = a.$ref ?? a.$id, idb = b.$ref ?? b.$id;
      if (!('$ref' in a)) { report(path, `expected a new object, got a reference`); return; }
      const mapped = idMap.get(ida);
      if (mapped === undefined) report(path, `reference to ${wantPath.get(ida) ?? ida}, not matched yet`);
      else if (mapped !== idb) report(path, `refers to another object (expected the one at ${wantPath.get(ida)})`);
      return;
    }
    if ('$map' in a || '$map' in b) {
      walk(a.$map, b.$map, `${path}{map}`);
      return;
    }
    if ('$set' in a || '$set' in b) {
      walk(a.$set, b.$set, `${path}{set}`);
      return;
    }
    if ('$float' in a || '$float' in b) {
      if (a.$float !== b.$float) report(path, `${show(a)} != ${show(b)}`);
      return;
    }
    if ('$id' in a) {
      idMap.set(a.$id, b.$id);
      wantPath.set(a.$id, path);
      if (a.$type !== b.$type) report(path, `type ${a.$type} != ${b.$type}`);
    }
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) {
      if (k === '$id' || k === '$type') continue;
      walk(a[k], b[k], `${path}.${k}`);
    }
  };
  walk(want, got, '$');
  return { diffs, count };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [want, got, max] = process.argv.slice(2);
  const r = compare(JSON.parse(readFileSync(want, 'utf8')), JSON.parse(readFileSync(got, 'utf8')), { max: Number(max) || 20 });
  console.log(r.count ? `${r.count} differences:\n${r.diffs.join('\n')}` : 'the same');
  process.exit(r.count ? 1 : 0);
}
