// Stage test of layout.js and roles.js: Python's pages (1-pages.json) analysed with the bundled
// line-role models (web/models/roles.json + roles.bin, from web/tools/build.py) and the pages' ink
// (ink/), with the dump's labels and corrections (inputs.json: labels.attach, corrections.applyPages,
// marks.applyFigures, as convert.js runs them), compared with 2-layouts.json.

import { readFileSync } from 'node:fs';
import { revive } from '../../../js/ebook/graph.js';
import { analyzeAll } from '../../../js/ebook/layout.js';
import { loadModels } from '../../../js/ebook/roles.js';
import { inkLoader } from '../inkdir.mjs';
import { applyPages } from '../../../js/ebook/corrections.js';
import { applyFigures } from '../../../js/ebook/marks.js';
import { inputs, marksOf, reviewedOf } from '../inputs.mjs';

export const expected = '2-layouts';

const models = new URL('../../../models/', import.meta.url);
let roles = null;

/** @param {string} dir */
export async function run(dir) {
  if (!roles) {
    const bin = readFileSync(new URL('roles.bin', models));
    roles = loadModels(JSON.parse(readFileSync(new URL('roles.json', models), 'utf8')),
      bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));
  }
  const pages = revive(JSON.parse(readFileSync(`${dir}/1-pages.json`, 'utf8')));
  const { labels, corrections, marks } = inputs(dir);
  const reviewed = reviewedOf(corrections, pages);
  const layouts = await analyzeAll(pages, { inkOf: inkLoader(dir), roles, labels, reviewed });
  applyPages(layouts, reviewed);
  const marked = marksOf(marks);
  if (marked) applyFigures(marked, layouts);
  return layouts;
}
