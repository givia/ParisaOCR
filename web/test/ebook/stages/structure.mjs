// The structure stage: structure.build on the ordered pages (Python's 4-ordered.json), with the dump's marks and the
// cover a person chose (inputs.json), compared with 5-book.json.

import { readFileSync } from 'node:fs';
import { revive } from '../../../js/ebook/graph.js';
import { build } from '../../../js/ebook/structure.js';
import { coverOf, inputs, marksOf } from '../inputs.mjs';

export const expected = '5-book';

/** @param {string} dir */
export async function run(dir) {
  const ordered = revive(JSON.parse(readFileSync(`${dir}/4-ordered.json`, 'utf8')));
  const { corrections, marks } = inputs(dir);
  return build(ordered, marksOf(marks), coverOf(corrections));
}
