// What a dump was converted with besides its OCR (web/tools/ebook_dump.py --labels, --corrections, --marks): the
// dump's inputs.json, as the port takes them; null each when the dump has none.

import { existsSync, readFileSync } from 'node:fs';
import { labelsFor, load as loadCorrections, pageRows } from '../../js/ebook/corrections.js';
import { load as loadMarks } from '../../js/ebook/marks.js';

/** @param {string} dir @returns {{labels: any, corrections: any, marks: any, meta: any}} */
export function inputs(dir) {
  const path = `${dir}/inputs.json`;
  const d = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  const meta = existsSync(`${dir}/meta.json`) ? JSON.parse(readFileSync(`${dir}/meta.json`, 'utf8')) : null;
  return { labels: d.labels ?? null, corrections: d.corrections ?? null, marks: d.marks ?? null, meta };
}

/** Whether the dump has inputs (else it was converted from its OCR alone, the EPUB with meta {"title": "test"}). @param {string} dir */
export const hasInputs = (dir) => existsSync(`${dir}/inputs.json`);

/** The corrected pages as `labels.attach` takes them, the rows looked up in PAGES (as loaded). @param {any} corrections @param {any[]} pages */
export function reviewedOf(corrections, pages) {
  const corr = loadCorrections(corrections);
  const byIndex = new Map(pages.map((p) => [p.index, p]));
  return corr.pages.size ? labelsFor(corr, (pdf) => (byIndex.has(pdf) ? pageRows(byIndex.get(pdf)) : new Map())) : new Map();
}

/** The marks file's data, loaded. @param {any} marks */
export const marksOf = (marks) => loadMarks(marks);

/** The cover a person chose (corrections' book data), or null. @param {any} corrections */
export const coverOf = (corrections) => {
  const b = loadCorrections(corrections).book;
  return b instanceof Map ? b.get('cover') ?? null : null;
};
