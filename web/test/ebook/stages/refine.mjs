// refine.refine on every layout, from Python's layouts (2-layouts.json); the marks re-read on their
// own come from the readings Python kept in the OCR folder (markernum.json), as the dumped run read them.

import { existsSync, readFileSync } from 'node:fs';
import { revive } from '../../../js/ebook/graph.js';
import { refine } from '../../../js/ebook/refine.js';
import { inkLoader } from '../inkdir.mjs';

export const expected = '3-refined';

const MARKERNUM_VERSION = 2, MODEL = 'parisaocr-fa-0.2.onnx'; // markernum.VERSION, the bundled model's file name

/** markernum._Cache: the readings kept in OCR_DIR/markernum.json for this version and model. @param {string} dir */
export function keptReadings(dir) {
  const ocrDir = readFileSync(`${dir}/ocr.txt`, 'utf8').trim();
  const path = `${ocrDir}/markernum.json`;
  /** @type {Record<string, string | null>} */
  let reads = {};
  if (existsSync(path)) {
    const d = JSON.parse(readFileSync(path, 'utf8'));
    if (d.version === MARKERNUM_VERSION && d.model === MODEL) reads = d.reads ?? {};
  }
  /** @type {import('../../../js/ebook/markers.js').ReadMarks} */
  return async (page, jobs) => {
    const missing = jobs.filter((j) => !(j.key in reads));
    // Python would read these with the model now (and keep them): the dump has nothing to compare with
    if (missing.length) throw new Error(`marks not in markernum.json: ${missing.map((j) => j.key).join(' ')}`);
    return new Map(jobs.map((j) => [j.key, reads[j.key]]));
  };
}

/** @param {string} dir */
export async function run(dir) {
  const layouts = revive(JSON.parse(readFileSync(`${dir}/2-layouts.json`, 'utf8')));
  const load = inkLoader(dir), readMarks = keptReadings(dir);
  for (const L of layouts) await refine(L, load, { readMarks });
  return layouts;
}
