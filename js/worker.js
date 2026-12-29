// The models, off the page's main thread so it stays responsive while pages are read.
//
// Messages in:  { id, type: 'load', threads, gpu: 'auto' | 'on' | 'off' }
//               { id, type: 'page', name, width, height, data: ArrayBuffer (RGBA), ebook?: boolean }
//               { id, type: 'digits', width, height, data: ArrayBuffer (RGBA), boxes: [x0, y0, x1, y1][] }
//               { id, type: 'box', name, width, height, data: ArrayBuffer (RGBA), box, others: [x0, y0, x1, y1][] }
// Messages out: { id, type: 'progress', stage }
//               load: stage 'download' with part (0 to 1), then 'prepare' before each slow step; the page
//               restarts this worker with simpler settings when they stop coming (app.js)
//               page: { text, hocr, records (output.jsonl's), smallText, seconds,
//                       ink?: zlib(np.packbits(gray < 128, axis=1)), notenum?: { row: number } }
//               { id, threads, gpu, seconds }  /  { id, page }  /  { id, words }  /  { id, records, bbox }  /  { id, error }
//
// With ebook set, a page also gives what the EPUB converter needs of its image: its ink, and the
// note numbers re-read from it (ebook/notenum.js). 'digits' reads crops of a page with decoding
// restricted to digits and note signs (footnote marks, ebook/markers.js).
//
// With a WebGPU adapter that is a real GPU, both models run on it: the line detector as is and the
// recognizer as a float model (int8 operators run slowly there, on the CPU). Measured in Chromium on an
// RTX 4070 Ti, 12 pages: 0.83 s a page against 1.29 s on 8 CPU threads, words found the same. Otherwise
// both run on the CPU (WASM, int8 recognizer), and the larger WebGPU runtime is never downloaded.
// The page asks for gpu 'off' on phones: WebGPU is untested there.

import { Detector } from './detector.js';
import { hocr, pageText, readBox, readPage, records } from './pipeline.js';
import { RAW_LINE, Reader } from './reader.js';
import { crop } from './imaging.js';
import { grayFromRGBA } from './pipeline.js';
import { compress, packInk } from './ebook/ink.js';
import { ALLOWED, rereadPage } from './ebook/notenum.js';

/** @type {Detector | null} */
let detector = null;
/** @type {Reader | null} */
let reader = null;
let engine = '';
/** @type {Reader | null} */
let digits = null;

/** Requests run one after another: a session cannot run twice at the same time. */
let queue = Promise.resolve();

/** A WebGPU adapter backed by a real GPU, or null (no WebGPU, or only a software fallback). */
async function gpuAdapter() {
  const gpu = /** @type {any} */ (navigator).gpu;
  if (!gpu) return null;
  try {
    // some browsers never answer
    const late = new Promise((resolve) => setTimeout(resolve, 5000, null));
    const adapter = await Promise.race([gpu.requestAdapter({ powerPreference: 'high-performance' }), late]);
    return adapter && !(adapter.info?.isFallbackAdapter ?? adapter.isFallbackAdapter) ? adapter : null;
  } catch {
    return null;
  }
}

const ORT = new URL('../vendor/ort/', import.meta.url); // our own copy, never a CDN
/** Bytes of the files a load fetches, unpacked: only for the percentage shown. */
const SIZE = { cpu: 30.9e6, gpu: 62.1e6 };

/** Files fetched side by side, telling how much has come. @param {URL[]} urls @param {number} size @param {(stage: string, part?: number) => void} tell */
async function download(urls, size, tell) {
  let got = 0, told = 0;
  tell('download', 0);
  return Promise.all(urls.map(async (url) => {
    const response = await fetch(url);
    if (!response.ok || !response.body) throw new Error(`${url.pathname.split('/').pop()}: ${response.status} ${response.statusText}`);
    const parts = [], body = response.body.getReader();
    for (;;) {
      const { done, value } = await body.read();
      if (done) break;
      parts.push(value);
      got += value.length;
      if (performance.now() - told > 250) { told = performance.now(); tell('download', Math.min(1, got / size)); }
    }
    return new Uint8Array(await new Blob(parts).arrayBuffer());
  }));
}

/** @param {number} threads @param {'auto' | 'on' | 'off'} gpu @param {(stage: string, part?: number) => void} tell */
async function load(threads, gpu, tell) {
  const started = performance.now();
  const models = new URL('../models/', import.meta.url);
  const meta = await (await fetch(new URL('recognizer.json', models))).json();
  const adapter = gpu === 'off' ? null : await gpuAdapter();
  if (adapter) {
    try {
      const ort = await import('../vendor/ort/ort.webgpu.min.mjs');
      const [wasm, detBytes, recBytes] = await download([new URL('ort-wasm-simd-threaded.asyncify.wasm', ORT), new URL(meta.detector, models), new URL(meta.gpuModel, models)], SIZE.gpu, tell);
      setup(ort, threads, wasm);
      ort.env.webgpu.adapter = adapter;
      const options = { executionProviders: ['webgpu'], graphOptimizationLevel: 'all' };
      // one after the other: onnxruntime-web refuses to create two WebGPU sessions at once
      tell('prepare');
      const det = await ort.InferenceSession.create(detBytes, options);
      tell('prepare');
      const rec = await ort.InferenceSession.create(recBytes, options);
      detector = new Detector(ort, det);
      // all lines of a page in one batch: the GPU is not slower with long batches, and fewer runs are faster
      reader = new Reader(ort, rec, meta, { maxPixels: 20000 });
      digits = reader.restricted(ALLOWED);
      engine = `parisaocr web; ${meta.gpuModel}; onnxruntime-web ${ort.env.versions.common} webgpu`;
      return { threads: ort.env.wasm.numThreads, gpu: true, seconds: (performance.now() - started) / 1000 };
    } catch (e) {
      if (gpu === 'on') throw e;
      console.warn('WebGPU failed, reading on the CPU:', e);
    }
  }
  const ort = await import('../vendor/ort/ort.wasm.min.mjs');
  const [wasm, detBytes, recBytes] = await download([new URL('ort-wasm-simd-threaded.wasm', ORT), new URL(meta.detector, models), new URL(meta.model, models)], SIZE.cpu, tell);
  setup(ort, threads, wasm);
  const options = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
  tell('prepare');
  const det = await ort.InferenceSession.create(detBytes, options);
  tell('prepare');
  const rec = await ort.InferenceSession.create(recBytes, options);
  detector = new Detector(ort, det);
  reader = new Reader(ort, rec, meta);
  digits = reader.restricted(ALLOWED);
  engine = `parisaocr web; ${meta.model}; onnxruntime-web ${ort.env.versions.common}`;
  return { threads: ort.env.wasm.numThreads, gpu: false, seconds: (performance.now() - started) / 1000 };
}

/** @param {any} ort @param {number} threads @param {Uint8Array} wasm */
function setup(ort, threads, wasm) {
  ort.env.wasm.wasmPaths = ORT.href;
  ort.env.wasm.wasmBinary = wasm.buffer;
  ort.env.wasm.numThreads = threads;
  ort.env.wasm.proxy = false; // already in a worker
}

/** @param {{ id: number, name: string, width: number, height: number, data: ArrayBuffer }} msg */
async function page(msg) {
  if (!detector || !reader) throw new Error('the models are not loaded');
  const rgba = { width: msg.width, height: msg.height, data: new Uint8ClampedArray(msg.data) };
  const p = await readPage(rgba, detector, reader, (stage) => self.postMessage({ id: msg.id, type: 'progress', stage }));
  const rows = records(msg.name, p.columns);
  /** @type {Record<string, any>} */
  const out = {
    text: pageText(p.columns),
    hocr: hocr(msg.name, msg.name, p.width, p.height, p.columns, engine),
    records: rows,
    smallText: p.smallText,
    seconds: p.seconds,
  };
  if (msg.ebook) {
    const gray = { width: p.width, height: p.height, channels: 1, data: p.gray.data };
    out.ink = await compress(packInk(gray.data, p.width, p.height));
    out.notenum = await rereadPage({ index: 1, id: msg.name, width: p.width, height: p.height, records: rows },
      (boxes) => readCrops(gray, boxes));
  }
  return { page: out };
}

/** Crops of a grey page read with decoding restricted to digits and note signs. @param {any} gray @param {number[][]} boxes */
async function readCrops(gray, boxes) {
  if (!digits) throw new Error('the models are not loaded');
  return digits.readMany(boxes.map((b) => [crop(gray, /** @type {any} */ (b)), RAW_LINE]));
}

/** @param {{ width: number, height: number, data: ArrayBuffer, boxes: number[][] }} msg */
async function readDigits(msg) {
  const gray = grayFromRGBA(new Uint8ClampedArray(msg.data), msg.width, msg.height);
  return { words: (await readCrops(gray, msg.boxes)).map((lines) => lines.flat()) };
}

/** A box a person drew round lines the detector missed. @param {{ name: string, width: number, height: number, data: ArrayBuffer, box: number[], others: number[][] }} msg */
async function readDrawn(msg) {
  if (!reader) throw new Error('the models are not loaded');
  const gray = grayFromRGBA(new Uint8ClampedArray(msg.data), msg.width, msg.height);
  const { lines, bbox } = await readBox(gray, msg.box, msg.others, reader);
  return { records: records(msg.name, [lines]), bbox };
}

self.onmessage = (/** @type {MessageEvent} */ event) => {
  const msg = event.data;
  queue = queue.then(async () => {
    try {
      const result = msg.type === 'load' ? await load(msg.threads, msg.gpu, (stage, part) => self.postMessage({ id: msg.id, type: 'progress', stage, part })) : msg.type === 'digits' ? await readDigits(msg) : msg.type === 'box' ? await readDrawn(msg) : await page(msg);
      self.postMessage({ id: msg.id, ...result });
    } catch (e) {
      self.postMessage({ id: msg.id, error: String(e instanceof Error ? e.message : e) });
    }
  });
};
