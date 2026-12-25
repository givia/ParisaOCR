// Line recognition with the ParisaOCR model (CNN + transformer, CTC) in onnxruntime-web: a port of
// parisaocr/onnx_reader.py. Lines are scaled to the model's height (Pillow bilinear), grouped by width
// into small batches, decoded greedily (best class per frame, repeats merged, blanks dropped) and
// turned from display order into reading order; each word gets a box and a confidence.

import { PLACEHOLDER, ZWNJ, toLogical } from './bidi.js';
import { canonical } from './fa-text.js';
import { crop, pyRound, resize } from './imaging.js';

/** @typedef {import('./imaging.js').Img} Img */
/** @typedef {{ text: string, bbox: number[], conf: number }} Word */

export const RAW_LINE = '13';
export const BLOCK = '6';
const MAX_WIDTH = 2400; // widest model input, as in training

export class Reader {
  /**
   * @param {any} ort the onnxruntime-web module
   * @param {any} session an InferenceSession of the recognition model
   * @param {{ alphabet: string[], config: { height?: number, stride?: number } }} meta the model's
   *   metadata (onnxruntime-web does not expose it: tools/build.py writes it next to the model)
   * @param {{ maxPixels?: number, allowed?: Iterable<string> | null }} [options] allowed: the
   *   characters decoding is restricted to (the rest of each frame's probability goes to the CTC
   *   blank, so a letter becomes "nothing here" and not its nearest digit), as OnnxReader's
   */
  constructor(ort, session, { alphabet, config }, { maxPixels = 2000, allowed = null } = {}) {
    this.ort = ort;
    this.session = session;
    this.meta = { alphabet, config };
    this.chars = alphabet; // label k (k >= 1) is chars[k - 1]; 0 is blank
    this.height = config.height ?? 64;
    this.stride = config.stride ?? 4;
    this.maxPixels = maxPixels;
    /** @type {Uint8Array | null} */
    this.keep = null;
    if (allowed != null) {
      const set = new Set(allowed);
      this.keep = new Uint8Array(alphabet.length + 1);
      this.keep[0] = 1;
      alphabet.forEach((c, k) => { this.keep[k + 1] = set.has(c) || (c === PLACEHOLDER && set.has(ZWNJ)) ? 1 : 0; });
    }
  }

  /** A reader on the same session whose decoding is restricted to ALLOWED. @param {Iterable<string>} allowed */
  restricted(allowed) {
    return new Reader(this.ort, this.session, this.meta, { maxPixels: this.maxPixels, allowed });
  }

  /**
   * Lines of words for each (grey image, mode) item, as OnnxReader.read_many.
   * @param {[Img, string][]} items
   * @returns {Promise<Word[][][]>}
   */
  async readMany(items) {
    /** @type {[number, Img, number][]} */
    const pieces = [];
    items.forEach(([g, mode], i) => {
      const spans = mode === BLOCK ? splitLines(g) : [[0, g.height]];
      for (const [y0, y1] of spans) pieces.push([i, y0 === 0 && y1 === g.height ? g : crop(g, [0, y0, g.width, y1]), y0]);
    });
    const read = await this.recognizeAll(pieces.map((p) => p[1]));
    /** @type {Word[][][]} */
    const results = items.map(() => []);
    pieces.forEach(([i, , yoff], k) => {
      const words = read[k];
      if (words.length) results[i].push(words.map((w) => ({ text: w.text, bbox: [w.bbox[0], w.bbox[1] + yoff, w.bbox[2], w.bbox[3] + yoff], conf: w.conf })));
    });
    return results;
  }

  /** Grey, scaled to the model's height with the aspect ratio kept, ink = 1. @param {Img} im */
  input(im) {
    const nw = Math.max(8, Math.min(MAX_WIDTH, pyRound((im.width * this.height) / Math.max(1, im.height))));
    const r = resize(im, nw, this.height, 'bilinear');
    const x = new Float32Array(nw * this.height);
    for (let i = 0; i < x.length; i++) x[i] = 1 - r.data[i] / 255;
    return { x, width: nw, scale: nw / Math.max(1, im.width) };
  }

  /** @param {Img[]} images @returns {Promise<Word[][]>} */
  async recognizeAll(images) {
    const inputs = images.map((im) => this.input(im));
    const order = images.map((_, i) => i).sort((a, b) => inputs[a].width - inputs[b].width);
    /** @type {Word[][]} */
    const out = new Array(images.length);
    let batch = [];
    for (const i of [...order, null]) {
      if (batch.length && (i === null || (batch.length + 1) * inputs[i].width > this.maxPixels)) {
        const words = await this.run(batch.map((j) => inputs[j]), batch.map((j) => images[j]));
        batch.forEach((j, k) => { out[j] = words[k]; });
        batch = [];
      }
      if (i !== null) batch.push(i);
    }
    return out;
  }

  /** @param {{ x: Float32Array, width: number, scale: number }[]} inputs @param {Img[]} images */
  async run(inputs, images) {
    const H = /** @type {number} */ (this.height);
    const w = Math.max(...inputs.map((i) => i.width));
    const data = new Float32Array(inputs.length * H * w);
    inputs.forEach((inp, k) => {
      for (let y = 0; y < H; y++) data.set(inp.x.subarray(y * inp.width, (y + 1) * inp.width), (k * H + y) * w);
    });
    const feeds = {
      images: new this.ort.Tensor('float32', data, [inputs.length, 1, H, w]),
      widths: new this.ort.Tensor('int64', BigInt64Array.from(inputs.map((i) => BigInt(i.width))), [inputs.length]),
    };
    const res = await this.session.run(feeds);
    const logits = res.logits, frames = res.frames;
    const [, T, C] = logits.dims;
    const L = /** @type {Float32Array} */ (logits.data);
    const keep = this.keep;
    return inputs.map((inp, k) => {
      const n = Number(frames.data[k]);
      const probs = new Float32Array(n * C);
      for (let t = 0; t < n; t++) {
        const o = (k * T + t) * C;
        let m = -Infinity;
        for (let c = 0; c < C; c++) m = Math.max(m, L[o + c]);
        let s = 0;
        for (let c = 0; c < C; c++) { const e = Math.exp(L[o + c] - m); probs[t * C + c] = e; s += e; }
        for (let c = 0; c < C; c++) probs[t * C + c] /= s;
        if (keep) {
          let rest = 0;
          for (let c = 0; c < C; c++) if (!keep[c]) { rest += probs[t * C + c]; probs[t * C + c] = 0; }
          probs[t * C] += rest;
        }
      }
      return this.words(probs, n, C, inp.scale, images[k]);
    });
  }

  /**
   * Words of one line in reading order, boxes relative to the line image (as OnnxReader._words).
   * @param {Float32Array} probs @param {number} n @param {number} C @param {number} scale @param {Img} im
   * @returns {Word[]}
   */
  words(probs, n, C, scale, im) {
    const chars = /** @type {string[]} */ (this.chars);
    const best = new Int32Array(n);
    for (let t = 0; t < n; t++) {
      let b = 0, bv = -1;
      for (let c = 0; c < C; c++) if (probs[t * C + c] > bv) { bv = probs[t * C + c]; b = c; }
      best[t] = b;
    }
    /** @type {string[]} */
    const disp = [];
    const xs = [], conf = [];
    for (let t = 0; t < n; t++) {
      const c = best[t];
      if (c === 0) continue;
      if (t && best[t - 1] === c) { conf[conf.length - 1] = Math.max(conf[conf.length - 1], probs[t * C + c]); continue; }
      disp.push(chars[c - 1]);
      xs.push(((t + 0.5) * /** @type {number} */ (this.stride)) / scale);
      conf.push(probs[t * C + c]);
    }
    const display = disp.join('').replaceAll(PLACEHOLDER, ZWNJ);
    if (!display.trim()) return [];
    const dchars = Array.from(display);
    const width = im.width, height = im.height;
    const [logical, order] = toLogical(display);
    /** @type {[string, number][][]} */
    const words = [];
    /** @type {[string, number][]} */
    let cur = [];
    Array.from(logical).forEach((ch, k) => {
      if (/\s/u.test(ch)) { if (cur.length) words.push(cur); cur = []; }
      else cur.push([ch, order[k]]);
    });
    if (cur.length) words.push(cur);
    /** @param {number} i @param {number} step */
    const edge = (i, step) => {
      const j = i + step;
      if (j < 0 || j >= dchars.length) return step < 0 ? 0 : width;
      return /\s/u.test(dchars[j]) ? xs[j] : (xs[i] + xs[j]) / 2;
    };
    /** @type {Word[]} */
    const out = [];
    for (const w of words) {
      const wtext = canonical(w.map(([c]) => c).join(''));
      if (!wtext) continue;
      const idx = w.map(([, i]) => i);
      const lo = Math.min(...idx), hi = Math.max(...idx);
      const x0 = Math.max(0, edge(lo, -1)), x1 = Math.min(width, edge(hi, 1));
      const c = (100 * idx.reduce((s, i) => s + conf[i], 0)) / idx.length;
      out.push({ text: wtext, bbox: [pyRound(x0), 0, pyRound(x1), height], conf: pyRound(c * 10) / 10 });
    }
    return out;
  }
}

/**
 * Row ranges [y0, y1) of the text lines in a tall crop, cut at the rows with least ink (as
 * kraken_reader.split_lines).
 * @param {Img} im
 * @returns {[number, number][]}
 */
export function splitLines(im, minShare = 0.03) {
  const H = im.height, W = im.width;
  const sorted = Float64Array.from(im.data).sort();
  const lo = percentile(sorted, 1), bg = percentile(sorted, 60);
  if (bg - lo < 30) return [[0, H]];
  const thr = (lo + bg) / 2;
  const ink = new Float64Array(H);
  for (let y = 0; y < H; y++) {
    let s = 0;
    for (let x = 0; x < W; x++) if (im.data[y * W + x] < thr) s++;
    ink[y] = s;
  }
  const k = Math.max(1, Math.floor(H / 80));
  // np.convolve(ink, ones(k) / k, mode="same")
  const smooth = new Float64Array(H);
  const off = Math.floor((k - 1) / 2);
  for (let i = 0; i < H; i++) {
    let s = 0;
    const c = i + off;
    for (let j = 0; j < k; j++) { const a = c - j; if (a >= 0 && a < H) s += ink[a] / k; }
    smooth[i] = s;
  }
  const typical = percentile(Float64Array.from(smooth).sort(), 90);
  if (typical <= 0) return [[0, H]];
  const low = Array.from(smooth, (v) => v < 0.15 * typical);
  const edge = Math.max(2, Math.floor(H / 20));
  const cuts = [];
  let y = edge;
  while (y < H - edge) {
    if (low[y]) {
      let y1 = y;
      while (y1 < H - edge && low[y1]) y1++;
      let m = y;
      for (let t = y; t < y1; t++) if (smooth[t] < smooth[m]) m = t;
      cuts.push(m);
      y = y1;
    }
    y++;
  }
  const bounds = [0, ...cuts, H];
  /** @type {[number, number][]} */
  const pieces = [];
  for (let i = 0; i < bounds.length - 1; i++) pieces.push([bounds[i], bounds[i + 1]]);
  const total = ink.reduce((a, b) => a + b, 0) || 1;
  const share = (/** @type {[number, number]} */ p) => { let s = 0; for (let t = p[0]; t < p[1]; t++) s += ink[t]; return s / total; };
  /** @type {[number, number][]} */
  const merged = [];
  for (const p of pieces) {
    if (merged.length && (share(p) < minShare || share(merged[merged.length - 1]) < minShare)) merged[merged.length - 1] = [merged[merged.length - 1][0], p[1]];
    else merged.push(p);
  }
  return merged;
}

/** numpy.percentile (linear interpolation) of sorted values. @param {Float64Array} sorted @param {number} q */
function percentile(sorted, q) {
  const pos = ((sorted.length - 1) * q) / 100;
  const i = Math.floor(pos), f = pos - i;
  return i + 1 < sorted.length ? sorted[i] + f * (sorted[i + 1] - sorted[i]) : sorted[i];
}
