// Runs the page's modules in Node for tests/test_web.py, which compares them with the Python package.
//
//     node web/test/harness.mjs JOB.json   ->  JSON results on stdout
//
// JOB: { bidi: [text...], canonical: [text...], resize: [{ file, width, height, channels, outWidth,
// outHeight, filter }], lines: [{ file, width, height }], pages: [{ file, width, height }] }; files
// hold raw pixels (grey for lines, RGBA for pages). The models run on one thread: Node has no
// browser-style workers for onnxruntime-web's threads.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { toDisplay, toLogical } from '../js/bidi.js';
import { canonical } from '../js/fa-text.js';
import { resize } from '../js/imaging.js';

const web = fileURLToPath(new URL('../', import.meta.url));
const job = JSON.parse(readFileSync(process.argv[2], 'utf8'));
/** @type {Record<string, unknown>} */
const out = {};

out.bidi = (job.bidi ?? []).map((/** @type {string} */ t) => {
  const display = toDisplay(t);
  return { display, logical: toLogical(display) };
});
out.canonical = (job.canonical ?? []).map(canonical);
out.resize = (job.resize ?? []).map((/** @type {any} */ r) => {
  const im = { width: r.width, height: r.height, channels: r.channels, data: new Uint8Array(readFileSync(r.file)) };
  return Array.from(resize(im, r.outWidth, r.outHeight, r.filter).data);
});

if (job.lines?.length || job.pages?.length) {
  const ort = await import('../vendor/ort/ort.wasm.min.mjs');
  const { Reader, RAW_LINE } = await import('../js/reader.js');
  const { Detector } = await import('../js/detector.js');
  const { readPage, pageText } = await import('../js/pipeline.js');
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = readFileSync(`${web}vendor/ort/ort-wasm-simd-threaded.wasm`);
  const options = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
  const meta = JSON.parse(readFileSync(`${web}models/recognizer.json`, 'utf8'));
  const reader = new Reader(ort, await ort.InferenceSession.create(readFileSync(`${web}models/${meta.model}`), options), meta);
  if (job.lines?.length) {
    const items = job.lines.map((/** @type {any} */ l) => [{ width: l.width, height: l.height, channels: 1, data: new Uint8Array(readFileSync(l.file)) }, RAW_LINE]);
    out.lines = (await reader.readMany(items)).map((lines) => lines.map((words) => words.map((w) => w.text).join(' ')));
  }
  if (job.pages?.length) {
    const detector = new Detector(ort, await ort.InferenceSession.create(readFileSync(`${web}models/${meta.detector}`), options));
    out.pages = [];
    for (const p of job.pages) {
      const page = await readPage({ width: p.width, height: p.height, data: new Uint8ClampedArray(readFileSync(p.file)) }, detector, reader);
      /** @type {any[]} */ (out.pages).push(pageText(page.columns));
    }
  }
}
process.stdout.write(JSON.stringify(out));
