// The object graph of the EPUB converter's stages as JSON, in the format of web/tools/ebook_dump.py:
// an object is {"$id": n, "$type": class, ...attributes} the first time and {"$ref": n} after; a
// Python dict is {"$map": [[key, value]...]} (a Map here), a set {"$set": [...]} (a Set), a float
// that is not finite {"$float": "nan" | "inf" | "-inf"}. Used to test the port against the Python
// converter, and to keep a conversion's state (the review keeps the pages between rebuilds).

/** JSON data in the graph format as live objects. @param {any} data */
export function revive(data) {
  /** @type {Map<number, any>} */
  const byId = new Map();
  /** @type {[any, string | number, number][]} */
  const pendingRefs = [];
  const walk = (/** @type {any} */ v, /** @type {any} */ holder, /** @type {string | number} */ key) => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) {
      const out = new Array(v.length);
      v.forEach((x, i) => { out[i] = walk(x, out, i); });
      return out;
    }
    if ('$ref' in v) {
      if (byId.has(v.$ref)) return byId.get(v.$ref);
      pendingRefs.push([holder, key, v.$ref]);
      return null;
    }
    if ('$float' in v) return v.$float === 'nan' ? NaN : v.$float === 'inf' ? Infinity : -Infinity;
    if ('$map' in v) {
      const m = new Map();
      for (const [k, x] of v.$map) {
        const kk = walk(k, null, 0);
        // a Map holder for a later ref: keep it simple, refs inside maps are revived now if known
        m.set(Array.isArray(kk) ? JSON.stringify(kk) : kk, walk(x, null, 0));
      }
      return m;
    }
    if ('$set' in v) return new Set(v.$set.map((/** @type {any} */ x) => { const y = walk(x, null, 0); return Array.isArray(y) ? JSON.stringify(y) : y; }));
    const obj = { $type: v.$type };
    if ('$id' in v) byId.set(v.$id, obj);
    for (const [k, x] of Object.entries(v)) {
      if (k === '$id' || k === '$type') continue;
      /** @type {any} */ (obj)[k] = walk(x, obj, k);
    }
    return obj;
  };
  const out = walk(data, null, 0);
  for (const [holder, key, id] of pendingRefs) if (holder) holder[key] = byId.get(id);
  return out;
}

/**
 * Live objects as JSON data in the graph format: objects with a `$type` are graph nodes (written once,
 * referred to after), Maps and Sets as Python's dicts and sets, arrays as lists.
 * @param {any} root
 */
export function serialize(root) {
  /** @type {Map<object, number>} */
  const ids = new Map();
  const walk = (/** @type {any} */ o) => {
    if (o === null || o === undefined) return null;
    if (typeof o === 'number') return Number.isFinite(o) ? o : { $float: Number.isNaN(o) ? 'nan' : o > 0 ? 'inf' : '-inf' };
    if (typeof o !== 'object') return o;
    if (Array.isArray(o)) return o.map(walk);
    if (o instanceof Map) return { $map: [...o].map(([k, v]) => [walk(k), walk(v)]) };
    if (o instanceof Set) {
      const items = [...o].map(walk);
      return { $set: items.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)) };
    }
    if (ids.has(o)) return { $ref: ids.get(o) };
    const id = ids.size;
    ids.set(o, id);
    /** @type {Record<string, any>} */
    const out = { $id: id, $type: o.$type ?? 'object' };
    for (const [k, v] of Object.entries(o)) {
      if (k === '$type' || k.startsWith('_') || v === undefined || typeof v === 'function') continue;
      out[k] = walk(v);
    }
    return out;
  };
  return walk(root);
}

/** A new Python-like object of class TYPE with FIELDS (dataclass fields with their defaults first). @param {string} type @param {Record<string, any>} fields */
export const make = (type, fields) => ({ $type: type, ...fields });
