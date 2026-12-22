// Stage test of source.js: the pages from the book's OCR folder (its path in ocr.txt), read as
// parisaocr/ebook/source.py reads them: page images pages/p-*.png (their size), jsonl/p-NNN.jsonl,
// notenum.json. Compared with 1-pages.json.

import { existsSync, readFileSync, readdirSync, openSync, readSync, closeSync, realpathSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { load } from '../../../js/ebook/source.js';

export const expected = '1-pages';

/** A PNG's width and height, from its IHDR chunk. @param {string} path */
function pngSize(path) {
  const fd = openSync(path, 'r');
  const b = Buffer.alloc(24);
  readSync(fd, b, 0, 24, 0);
  closeSync(fd);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

/** @param {string} ocrDir */
export function readOcrDir(ocrDir) {
  const names = readdirSync(`${ocrDir}/pages`).filter((f) => /^p-.*\.png$/.test(f)).sort();
  const pages = names.map((f) => {
    const id = f.slice(0, -4);
    const jl = `${ocrDir}/jsonl/${id}.jsonl`;
    const records = existsSync(jl)
      ? readFileSync(jl, 'utf8').split(/\r\n|\r|\n/).filter((r) => r.trim()).map((r) => JSON.parse(r))
      : null;
    return { index: parseInt(id.split('-')[1], 10), id, image: `${ocrDir}/pages/${f}`, ...pngSize(`${ocrDir}/pages/${f}`), records };
  });
  let notenum = null;
  try { notenum = JSON.parse(readFileSync(`${ocrDir}/notenum.json`, 'utf8')); } catch { /* none, or unreadable: as Python */ }
  return { pages, notenum };
}

/** @param {string} dir */
export function run(dir) {
  let ocrDir = readFileSync(`${dir}/ocr.txt`, 'utf8').trim();
  // ocr.txt holds the resolved path; the dump read the book through epub/BOOK/work/ocr-* (a symlink
  // for some books), and Page.image keeps the path as given: use that one when it is the same folder
  const given = `${dirname(dir)}/../epub/${basename(dir)}/work/${basename(ocrDir)}`;
  try {
    if (realpathSync(given) === realpathSync(ocrDir)) ocrDir = realpathSync(`${dirname(dir)}/../epub`) + `/${basename(dir)}/work/${basename(ocrDir)}`;
  } catch { /* not there: keep ocr.txt's */ }
  const { pages, notenum } = readOcrDir(ocrDir);
  return load(pages, { notenum, lineRepair: process.env.PARISAOCR_LINE_REPAIR !== '0' });
}
