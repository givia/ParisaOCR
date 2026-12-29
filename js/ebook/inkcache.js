// What the converter reads of a page's ink, kept between builds of the same book (Python's imagecache):
// the ink of a page does not change from one build to the next, and the line boxes seldom do, so a
// rebuild after an edit reads again only what the edit changed. Every result is kept under the page
// and a key naming the function and the boxes it read; a page's ink itself is unpacked only when a
// result is not kept yet.
//
// The cache is the caller's (`convert`/`analyzeAll`/`refine` take it as `cache`): without one nothing
// is kept, and every build reads the ink as before. Kept results are shared between builds: whoever
// takes one must not change it.

export class InkCache {
  constructor() {
    /** @type {Map<string, Map<string, any>>} */
    this.pages = new Map();
    /** The line-role models' answers, by model and row of features (`roles.annotate`). @type {Map<string, any>} */
    this.answers = new Map();
  }

  /** What is kept of PAGE (a page is its id and size). @param {any} page */
  of(page) {
    const id = `${page.id}|${page.width}x${page.height}`;
    let kept = this.pages.get(id);
    if (!kept) this.pages.set(id, (kept = new Map()));
    return kept;
  }

  /** Forget one page (it was read again) or, with no page, all. @param {any} [page] */
  forget(page) {
    if (page) this.pages.delete(`${page.id}|${page.width}x${page.height}`);
    else { this.pages.clear(); this.answers.clear(); }
  }
}

/**
 * PAGE's ink as one build reads it: `ink()` loads it once (INK_OF), `memo(key, f)` gives f(ink),
 * kept in CACHE under KEY when there is a cache.
 * @param {any} page @param {(page: any) => Promise<any>} inkOf @param {InkCache | null | undefined} cache
 */
export function inkOfPage(page, inkOf, cache) {
  /** @type {Promise<any> | null} */
  let ink = null;
  const kept = cache ? cache.of(page) : null;
  const load = () => (ink ??= inkOf(page));
  return {
    ink: load,
    /** @template T @param {string} key @param {(ink: any) => T} f @returns {Promise<T>} */
    async memo(key, f) {
      if (kept?.has(key)) return kept.get(key);
      const v = f(await load());
      kept?.set(key, v);
      return v;
    },
  };
}

/** A key for a list of boxes. @param {number[][]} boxes */
export const boxesKey = (boxes) => boxes.map((b) => b.join(',')).join(';');

/** A key for a row of numbers: two 32-bit hashes of its bytes (FNV-1a and another multiplier). @param {Float64Array} x */
export function vectorKey(x) {
  const u = new Uint32Array(x.buffer, x.byteOffset, x.length * 2);
  let a = 0x811c9dc5, b = 0x9747b28c;
  for (let i = 0; i < u.length; i++) {
    a = Math.imul(a ^ u[i], 0x01000193);
    b = Math.imul(b ^ u[i], 0x5bd1e995) ^ (b >>> 15);
  }
  return `${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}.${x.length}`;
}
