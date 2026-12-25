// Text-line detection with PP-OCRv6 small (PaddleOCR weights, Apache-2.0) in onnxruntime-web: a port
// of what parisaocr/detectors.py gets from RapidOCR (rapidocr/ch_ppocr_det: DetPreProcess and
// DBPostProcess) with ParisaOCR's settings (unclip ratio 1.3, box threshold 0.5).
//
// The probability map is thresholded at 0.3 and dilated; each connected region becomes the
// smallest rotated rectangle around it, is kept if the mean probability inside is at least the box
// threshold, and is grown by area * unclip / perimeter on every side. ParisaOCR keeps the axis-aligned
// bounding box of the result. (RapidOCR traces contours with OpenCV, holes included; here regions
// are 8-connected components, which give the same outer outlines.)
//
// One difference: a region whose rectangle scores too low is kept all the same if the region itself is
// sure text (INK_MEAN). A raised footnote number at a line's end, or a sloping line, makes the
// rectangle much larger than the text in it, and whole lines were lost for that. On 168 pages of 34
// books the lines so lost had a mean of 0.89 to 0.94 over their own pixels, the rest at most 0.71.

import { pyRound, resizeLinearCV } from './imaging.js';

/** @typedef {import('./imaging.js').Img} Img */
/** @typedef {{ bbox: number[], confidence: number, single?: boolean }} DetLine single: one line, however tall its box */

const THRESH = 0.3, MIN_SIZE = 3, MAX_CANDIDATES = 1000, INK_MEAN = 0.8;

export class Detector {
  /** @param {any} ort @param {any} session @param {{ unclipRatio?: number, boxThresh?: number }} [options] */
  constructor(ort, session, { unclipRatio = 1.3, boxThresh = 0.5 } = {}) {
    this.ort = ort;
    this.session = session;
    this.unclipRatio = unclipRatio;
    this.boxThresh = boxThresh;
  }

  /**
   * Line boxes of an RGB image (or an L one, read as grey RGB), in its own coordinates.
   * @param {Img} rgb
   * @returns {Promise<DetLine[]>}
   */
  async detect(rgb) {
    const h = rgb.height, w = rgb.width;
    // DetPreProcess with limit_type "max": RapidOCR picks the limit from the image size itself
    const maxWh = Math.max(h, w);
    const limit = maxWh < 960 ? 960 : maxWh < 1500 ? 1500 : 2000;
    const ratio = maxWh > limit ? limit / (h > w ? h : w) : 1;
    const rh = pyRound(Math.trunc(h * ratio) / 32) * 32, rw = pyRound(Math.trunc(w * ratio) / 32) * 32;
    if (rh <= 0 || rw <= 0) return [];
    const small = rw === w && rh === h ? rgb : resizeLinearCV(rgb, rw, rh);
    // BGR, (x / 255 - 0.5) / 0.5, CHW
    const plane = rw * rh, C = small.channels;
    const x = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) {
      for (let c = 0; c < 3; c++) x[c * plane + i] = (small.data[i * C + (C === 3 ? 2 - c : 0)] / 255 - 0.5) / 0.5;
    }
    const feeds = { [this.session.inputNames[0]]: new this.ort.Tensor('float32', x, [1, 3, rh, rw]) };
    const out = await this.session.run(feeds);
    const pred = /** @type {Float32Array} */ (out[this.session.outputNames[0]].data);
    return this.boxes(pred, rw, rh, w, h);
  }

  /**
   * DBPostProcess: boxes from the probability map (width x height), scaled to destW x destH.
   * @param {Float32Array} pred @param {number} width @param {number} height @param {number} destW @param {number} destH
   * @returns {DetLine[]}
   */
  boxes(pred, width, height, destW, destH) {
    const n = width * height;
    const seg = new Uint8Array(n);
    for (let i = 0; i < n; i++) seg[i] = pred[i] > THRESH ? 1 : 0;
    // cv2.dilate with a 2x2 kernel (anchor at its centre): a pixel is set if it or its left, upper
    // or upper-left neighbour is
    const mask = new Uint8Array(n);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        mask[i] = seg[i] | (x > 0 ? seg[i - 1] : 0) | (y > 0 ? seg[i - width] : 0) | (x > 0 && y > 0 ? seg[i - width - 1] : 0);
      }
    }
    /** @type {DetLine[]} */
    const out = [];
    for (const { pts, mean } of components(mask, width, height, pred).slice(0, MAX_CANDIDATES)) {
      let rect = minAreaRect(pts), single = false;
      if (Math.min(rect.w, rect.h) < MIN_SIZE) continue;
      const score = polygonMean(pred, width, height, corners(rect));
      if (score < this.boxThresh) {
        if (mean < INK_MEAN) continue;
        single = true;
        rect = uprightRect(pts); // the raised number tilts the smallest rectangle, and its bounding box would take in the next lines
      }
      const d = (rect.w * rect.h * this.unclipRatio) / (2 * (rect.w + rect.h)); // area * ratio / perimeter
      const grown = { ...rect, w: rect.w + 2 * d, h: rect.h + 2 * d };
      if (Math.min(grown.w, grown.h) < MIN_SIZE + 2) continue;
      // scale to the destination, round (numpy: halves to even) and clip as RapidOCR does
      const box = corners(grown).map(([px, py]) => [
        Math.min(Math.max(pyRound((px / width) * destW), 0), destW),
        Math.min(Math.max(pyRound((py / height) * destH), 0), destH),
      ]);
      // filter_det_res: clipped to the image, at least 4 pixels on both sides
      const c = box.map(([px, py]) => [Math.trunc(Math.min(Math.max(px, 0), destW - 1)), Math.trunc(Math.min(Math.max(py, 0), destH - 1))]);
      const ordered = clockwise(c);
      const rw = Math.trunc(Math.hypot(ordered[0][0] - ordered[1][0], ordered[0][1] - ordered[1][1]));
      const rh = Math.trunc(Math.hypot(ordered[0][0] - ordered[3][0], ordered[0][1] - ordered[3][1]));
      if (rw <= 3 || rh <= 3) continue;
      const xs = c.map((p) => p[0]), ys = c.map((p) => p[1]);
      out.push({ bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], confidence: Math.round(score * 1000) / 1000, ...(single ? { single } : {}) });
    }
    return out;
  }
}

/**
 * 8-connected components of a binary mask, each as the points that bound it: the leftmost and
 * rightmost pixel of every row (enough for its convex hull), and the mean of the map over those of
 * its pixels above the threshold.
 * @param {Uint8Array} mask @param {number} width @param {number} height @param {Float32Array} pred
 * @returns {{ pts: number[][], mean: number }[]}
 */
function components(mask, width, height, pred) {
  const label = new Int32Array(width * height);
  const stack = new Int32Array(width * height);
  /** @type {{ pts: number[][], mean: number }[]} */
  const result = [];
  let next = 0;
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || label[start]) continue;
    next++;
    let top = 0;
    stack[top++] = start;
    label[start] = next;
    let y0 = height, y1 = -1, sum = 0, count = 0;
    /** @type {Map<number, [number, number]>} */
    const rows = new Map();
    while (top) {
      const i = stack[--top];
      const x = i % width, y = (i - x) / width;
      if (pred[i] > THRESH) { sum += pred[i]; count++; }
      const r = rows.get(y);
      if (!r) rows.set(y, [x, x]);
      else { if (x < r[0]) r[0] = x; if (x > r[1]) r[1] = x; }
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width || (dx === 0 && dy === 0)) continue;
          const j = yy * width + xx;
          if (mask[j] && !label[j]) { label[j] = next; stack[top++] = j; }
        }
      }
    }
    /** @type {number[][]} */
    const pts = [];
    for (const [y, [a, b]] of rows) { pts.push([a, y]); if (b !== a) pts.push([b, y]); }
    result.push({ pts, mean: count ? sum / count : 0 });
  }
  return result;
}

/** Convex hull (Andrew's monotone chain). @param {number[][]} pts */
function hull(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  /** @param {number[]} o @param {number[]} a @param {number[]} b */
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  /** @type {number[][]} */
  const lower = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  /** @type {number[][]} */
  const upper = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/**
 * The smallest rotated rectangle around points (cv2.minAreaRect): centre, unit axis (ux, uy) of
 * side w, and sides w, h.
 * @param {number[][]} pts
 */
function minAreaRect(pts) {
  const hp = hull(pts);
  if (hp.length === 1) return { cx: hp[0][0], cy: hp[0][1], ux: 1, uy: 0, w: 0, h: 0 };
  if (hp.length === 2) {
    const dx = hp[1][0] - hp[0][0], dy = hp[1][1] - hp[0][1], len = Math.hypot(dx, dy);
    return { cx: (hp[0][0] + hp[1][0]) / 2, cy: (hp[0][1] + hp[1][1]) / 2, ux: dx / len, uy: dy / len, w: len, h: 0 };
  }
  let best = null;
  for (let i = 0; i < hp.length; i++) {
    const a = hp[i], b = hp[(i + 1) % hp.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!len) continue;
    const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const q of hp) {
      const u = q[0] * ux + q[1] * uy, v = -q[0] * uy + q[1] * ux;
      if (u < u0) u0 = u;
      if (u > u1) u1 = u;
      if (v < v0) v0 = v;
      if (v > v1) v1 = v;
    }
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area) {
      const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
      best = { area, cx: cu * ux - cv * uy, cy: cu * uy + cv * ux, ux, uy, w: u1 - u0, h: v1 - v0 };
    }
  }
  return /** @type {{ cx: number, cy: number, ux: number, uy: number, w: number, h: number }} */ (best);
}

/** The upright rectangle around points, as minAreaRect gives one. @param {number[][]} pts */
function uprightRect(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, ux: 1, uy: 0, w: x1 - x0, h: y1 - y0 };
}

/** The four corners of a rotated rectangle. @param {{ cx: number, cy: number, ux: number, uy: number, w: number, h: number }} r */
function corners(r) {
  const ax = (r.ux * r.w) / 2, ay = (r.uy * r.w) / 2; // half of side w
  const bx = (-r.uy * r.h) / 2, by = (r.ux * r.h) / 2; // half of side h
  return [[r.cx - ax - bx, r.cy - ay - by], [r.cx + ax - bx, r.cy + ay - by], [r.cx + ax + bx, r.cy + ay + by], [r.cx - ax + bx, r.cy - ay + by]];
}

/** Top-left, top-right, bottom-right, bottom-left (order_points_clockwise). @param {number[][]} pts */
function clockwise(pts) {
  const xs = [...pts].sort((a, b) => a[0] - b[0]);
  const left = xs.slice(0, 2).sort((a, b) => a[1] - b[1]);
  const right = xs.slice(2).sort((a, b) => a[1] - b[1]);
  return [left[0], right[0], right[1], left[1]];
}

/**
 * box_score_fast: the mean of the map inside a quadrilateral (pixel centres inside or on it), after
 * its corners are truncated to whole pixels relative to its bounding box, as RapidOCR does.
 * @param {Float32Array} pred @param {number} width @param {number} height @param {number[][]} quad
 */
function polygonMean(pred, width, height, quad) {
  const clip = (/** @type {number} */ v, /** @type {number} */ hi) => Math.min(Math.max(v, 0), hi);
  const xmin = clip(Math.floor(Math.min(...quad.map((p) => p[0]))), width - 1);
  const xmax = clip(Math.ceil(Math.max(...quad.map((p) => p[0]))), width - 1);
  const ymin = clip(Math.floor(Math.min(...quad.map((p) => p[1]))), height - 1);
  const ymax = clip(Math.ceil(Math.max(...quad.map((p) => p[1]))), height - 1);
  const q = quad.map(([x, y]) => [Math.trunc(x - xmin), Math.trunc(y - ymin)]);
  let sum = 0, count = 0;
  for (let y = 0; y <= ymax - ymin; y++) {
    // the polygon's extent on this row (it is convex)
    let lo = Infinity, hi = -Infinity;
    for (let k = 0; k < 4; k++) {
      const [x0, y0] = q[k], [x1, y1] = q[(k + 1) % 4];
      if ((y0 <= y && y <= y1) || (y1 <= y && y <= y0)) {
        if (y0 === y1) { lo = Math.min(lo, x0, x1); hi = Math.max(hi, x0, x1); }
        else { const x = x0 + ((y - y0) * (x1 - x0)) / (y1 - y0); lo = Math.min(lo, x); hi = Math.max(hi, x); }
      }
    }
    if (lo > hi) continue;
    const a = Math.max(0, Math.ceil(lo - 1e-9)), b = Math.min(xmax - xmin, Math.floor(hi + 1e-9));
    for (let x = a; x <= b; x++) { sum += pred[(y + ymin) * width + x + xmin]; count++; }
  }
  return count ? sum / count : 0;
}
