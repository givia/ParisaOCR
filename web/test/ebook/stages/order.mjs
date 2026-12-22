// Stage test of order.js: Python's refined layouts (3-refined.json) put in book order, compared
// with 4-ordered.json.

import { readFileSync } from 'node:fs';
import { revive } from '../../../js/ebook/graph.js';
import { order } from '../../../js/ebook/order.js';

export const expected = '4-ordered';

/** @param {string} dir */
export function run(dir) {
  return order(revive(JSON.parse(readFileSync(`${dir}/3-refined.json`, 'utf8'))));
}
