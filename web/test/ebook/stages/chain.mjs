// The whole converter in JavaScript (convert.js), from the book's OCR folder to the EPUB, with no Python stage output
// in between: source -> layout (line-role models, ink, the dump's labels and corrections) -> refine (marks re-read as
// kept in markernum.json) -> order -> structure (marks, cover) -> epub (the meta convert.py makes), compared with
// Python's book.epub (images taken from it by name, as in the epub stage).

import { readFileSync } from 'node:fs';
import { convert } from '../../../js/ebook/convert.js';
import { loadModels } from '../../../js/ebook/roles.js';
import { inkLoader } from '../inkdir.mjs';
import { hasInputs, inputs } from '../inputs.mjs';
import { run as source } from './source.mjs';
import { keptReadings } from './refine.mjs';
import { compareEpubWith } from './epub.mjs';

const models = new URL('../../../models/', import.meta.url);
let roles = null;

/** @param {string} dir */
export async function check(dir, { max = 8 } = {}) {
  if (!roles) {
    const bin = readFileSync(new URL('roles.bin', models));
    roles = loadModels(JSON.parse(readFileSync(new URL('roles.json', models), 'utf8')), bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));
  }
  const { labels, corrections, marks } = inputs(dir);
  const pages = source(dir);
  // the dump's EPUB: meta {"title": "test"} without inputs; with them, convert.py's meta with "test" as the PDF's name
  const meta = hasInputs(dir) ? {} : { title: 'test' };
  return compareEpubWith(dir, async ({ image, fonts }) => (await convert(pages, {
    inkOf: inkLoader(dir), roles, readMarks: keptReadings(dir), labels, corrections, marks, meta, name: 'test', image, fonts,
  })).epub, { max });
}
