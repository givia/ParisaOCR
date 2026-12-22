// Image operations the pipeline needs, done the way Pillow and OpenCV do them in the Python package,
// so that line crops and the detector's input match what the models saw in training and in Python.
//
// An image is { width, height, channels, data: Uint8Array } with channels interleaved (1 = grey "L",
// 3 = RGB). Pillow's resampling is reproduced exactly (Resample.c: separable filters, 22-bit fixed
// point weights, horizontal pass first); OpenCV's bilinear resize closely (its fixed-point rounding
// may differ by one grey level).

/** @typedef {{ width: number, height: number, channels: number, data: Uint8Array }} Img */

/** Python's round(): halves go to the even neighbour. @param {number} x */
export function pyRound(x) {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/** @param {number} width @param {number} height @param {number} channels @returns {Img} */
export function newImage(width, height, channels) {
  return { width, height, channels, data: new Uint8Array(width * height * channels) };
}

/** Pillow's RGB -> L: (R * 19595 + G * 38470 + B * 7471 + 0x8000) >> 16. @param {Uint8ClampedArray | Uint8Array} rgba @param {number} width @param {number} height */
export function grayFromRGBA(rgba, width, height) {
  const out = newImage(width, height, 1);
  for (let i = 0, j = 0; j < out.data.length; i += 4, j++) {
    out.data[j] = (rgba[i] * 19595 + rgba[i + 1] * 38470 + rgba[i + 2] * 7471 + 0x8000) >> 16;
  }
  return out;
}

/** Whether every pixel has R = G = B. @param {Uint8ClampedArray | Uint8Array} rgba */
export function isGrayRGBA(rgba) {
  for (let i = 0; i < rgba.length; i += 4) if (rgba[i] !== rgba[i + 1] || rgba[i] !== rgba[i + 2]) return false;
  return true;
}

/** RGB from RGBA, alpha dropped (as Pillow's convert("RGB") of an opaque image). @param {Uint8ClampedArray | Uint8Array} rgba @param {number} width @param {number} height */
export function rgbFromRGBA(rgba, width, height) {
  const out = newImage(width, height, 3);
  for (let i = 0, j = 0; j < out.data.length; i += 4, j += 3) {
    out.data[j] = rgba[i];
    out.data[j + 1] = rgba[i + 1];
    out.data[j + 2] = rgba[i + 2];
  }
  return out;
}

const PRECISION_BITS = 32 - 8 - 2;

const FILTERS = {
  bilinear: { support: 1.0, f: (/** @type {number} */ x) => { x = Math.abs(x); return x < 1 ? 1 - x : 0; } },
  lanczos: {
    support: 3.0,
    f: (/** @type {number} */ x) => (x >= -3 && x < 3 ? sinc(x) * sinc(x / 3) : 0),
  },
};

/** @param {number} x */
function sinc(x) {
  if (x === 0) return 1;
  x *= Math.PI;
  return Math.sin(x) / x;
}

/**
 * Pillow's precompute_coeffs + normalize_coeffs_8bpc for one axis.
 * @param {number} inSize @param {number} outSize @param {{ support: number, f: (x: number) => number }} filter
 */
function coeffs(inSize, outSize, filter) {
  const scale = inSize / outSize;
  const filterscale = Math.max(scale, 1);
  const support = filter.support * filterscale;
  const ksize = Math.ceil(support) * 2 + 1;
  const kk = new Int32Array(outSize * ksize);
  const bounds = new Int32Array(outSize * 2);
  const ss = 1 / filterscale;
  const w = new Float64Array(ksize);
  for (let xx = 0; xx < outSize; xx++) {
    const center = (xx + 0.5) * scale;
    let ww = 0;
    let xmin = Math.trunc(center - support + 0.5);
    if (xmin < 0) xmin = 0;
    let xmax = Math.trunc(center + support + 0.5);
    if (xmax > inSize) xmax = inSize;
    xmax -= xmin;
    for (let x = 0; x < xmax; x++) {
      w[x] = filter.f((x + xmin - center + 0.5) * ss);
      ww += w[x];
    }
    for (let x = 0; x < xmax; x++) {
      const k = ww !== 0 ? w[x] / ww : w[x];
      kk[xx * ksize + x] = k < 0 ? Math.trunc(-0.5 + k * (1 << PRECISION_BITS)) : Math.trunc(0.5 + k * (1 << PRECISION_BITS));
    }
    bounds[xx * 2] = xmin;
    bounds[xx * 2 + 1] = xmax;
  }
  return { ksize, kk, bounds };
}

/** @param {number} v */
function clip8(v) {
  if (v >= 1 << PRECISION_BITS << 8) return 255;
  if (v <= 0) return 0;
  return v >> PRECISION_BITS;
}

/**
 * Pillow's Image.resize with BILINEAR or LANCZOS, exactly.
 * @param {Img} im @param {number} outW @param {number} outH @param {'bilinear' | 'lanczos'} filterName
 * @returns {Img}
 */
export function resize(im, outW, outH, filterName) {
  const filter = FILTERS[filterName];
  const C = im.channels;
  let src = im;
  if (outW !== im.width) {
    const { ksize, kk, bounds } = coeffs(im.width, outW, filter);
    const tmp = newImage(outW, im.height, C);
    const s = im.data, d = tmp.data, inRow = im.width * C, outRow = outW * C;
    for (let y = 0; y < im.height; y++) {
      for (let xx = 0; xx < outW; xx++) {
        const xmin = bounds[xx * 2], xmax = bounds[xx * 2 + 1], k0 = xx * ksize;
        for (let c = 0; c < C; c++) {
          let ss0 = 1 << (PRECISION_BITS - 1);
          let p = y * inRow + xmin * C + c;
          for (let x = 0; x < xmax; x++, p += C) ss0 += s[p] * kk[k0 + x];
          d[y * outRow + xx * C + c] = clip8(ss0);
        }
      }
    }
    src = tmp;
  }
  if (outH !== src.height) {
    const { ksize, kk, bounds } = coeffs(src.height, outH, filter);
    const out = newImage(outW, outH, C);
    const s = src.data, d = out.data, row = outW * C;
    for (let yy = 0; yy < outH; yy++) {
      const ymin = bounds[yy * 2], ymax = bounds[yy * 2 + 1], k0 = yy * ksize;
      for (let i = 0; i < row; i++) {
        let ss0 = 1 << (PRECISION_BITS - 1);
        let p = ymin * row + i;
        for (let y = 0; y < ymax; y++, p += row) ss0 += s[p] * kk[k0 + y];
        d[yy * row + i] = clip8(ss0);
      }
    }
    src = out;
  }
  return src === im ? { ...im, data: im.data.slice() } : src;
}

/**
 * OpenCV's cv2.resize with INTER_LINEAR (pixel centres aligned, no antialiasing), 11-bit fixed point.
 * @param {Img} im @param {number} outW @param {number} outH
 * @returns {Img}
 */
export function resizeLinearCV(im, outW, outH) {
  const C = im.channels, SCALE = 2048;
  /** @param {number} inSize @param {number} outSize */
  const axis = (inSize, outSize) => {
    const idx = new Int32Array(outSize), a = new Int32Array(outSize);
    const scale = inSize / outSize;
    for (let d = 0; d < outSize; d++) {
      let f = (d + 0.5) * scale - 0.5;
      let s = Math.floor(f);
      f -= s;
      if (s < 0) { f = 0; s = 0; }
      if (s + 1 >= inSize) { f = 0; s = inSize - 1; }
      idx[d] = s;
      a[d] = Math.min(SCALE, Math.max(0, Math.round((1 - f) * SCALE)));
    }
    return { idx, a };
  };
  const X = axis(im.width, outW), Y = axis(im.height, outH);
  const inRow = im.width * C;
  // horizontal pass into ints (scale 2048), row by row as the vertical pass needs them
  const hrow = (/** @type {number} */ y) => {
    const r = new Int32Array(outW * C);
    for (let x = 0; x < outW; x++) {
      const s0 = X.idx[x], s1 = Math.min(s0 + 1, im.width - 1), a0 = X.a[x], a1 = SCALE - a0;
      for (let c = 0; c < C; c++) r[x * C + c] = im.data[y * inRow + s0 * C + c] * a0 + im.data[y * inRow + s1 * C + c] * a1;
    }
    return r;
  };
  const out = newImage(outW, outH, C);
  /** @type {Map<number, Int32Array>} */
  const cache = new Map();
  const get = (/** @type {number} */ y) => {
    let r = cache.get(y);
    if (!r) { r = hrow(y); cache.set(y, r); if (cache.size > 4) cache.delete(/** @type {number} */ (cache.keys().next().value)); }
    return r;
  };
  for (let y = 0; y < outH; y++) {
    const s0 = Y.idx[y], s1 = Math.min(s0 + 1, im.height - 1), b0 = Y.a[y], b1 = SCALE - b0;
    const r0 = get(s0), r1 = get(s1), o = y * outW * C;
    for (let i = 0; i < outW * C; i++) {
      const v = (r0[i] * b0 + r1[i] * b1 + (1 << 21)) >> 22;
      out.data[o + i] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }
  return out;
}

/** Pillow's Image.crop for a box inside the image (no padding needed by the pipeline). @param {Img} im @param {number[]} box x0, y0, x1, y1 */
export function crop(im, [x0, y0, x1, y1]) {
  const C = im.channels, w = x1 - x0, h = y1 - y0;
  const out = newImage(w, h, C);
  for (let y = 0; y < h; y++) {
    out.data.set(im.data.subarray(((y0 + y) * im.width + x0) * C, ((y0 + y) * im.width + x1) * C), y * w * C);
  }
  return out;
}

/** ImageDraw.rectangle(box, fill) on a grey image: both corners inclusive, as Pillow draws. @param {Img} im @param {number[]} box @param {number} value */
export function fillRect(im, [x0, y0, x1, y1], value) {
  const xa = Math.max(0, Math.round(x0)), xb = Math.min(im.width - 1, Math.round(x1));
  const ya = Math.max(0, Math.round(y0)), yb = Math.min(im.height - 1, Math.round(y1));
  for (let y = ya; y <= yb; y++) im.data.fill(value, y * im.width + xa, y * im.width + xb + 1);
}
