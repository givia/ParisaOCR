// The pages' ink from a dump folder (web/tools/ebook_dump.py: ink/PAGE.bin, ink/index.json), for the
// stage tests: an async loader by page, as the browser's (ink kept compressed per page).

import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { unpackInk } from '../../js/ebook/ink.js';

/** @param {string} dir a book's dump folder @returns {(page: { id: string }) => Promise<import('../../js/ebook/ink.js').Ink>} */
export function inkLoader(dir) {
  const index = JSON.parse(readFileSync(`${dir}/ink/index.json`, 'utf8'));
  /** @type {Map<string, any>} */
  const cache = new Map();
  return async (page) => {
    let ink = cache.get(page.id);
    if (!ink) {
      const { width, height } = index[page.id];
      ink = unpackInk(new Uint8Array(inflateSync(readFileSync(`${dir}/ink/${page.id}.bin`))), width, height);
      cache.set(page.id, ink);
      if (cache.size > 8) cache.delete(/** @type {string} */ (cache.keys().next().value));
    }
    return ink;
  };
}
