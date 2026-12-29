// A page's ink: the pixels darker than 128 (imagecache.ink: gray < 128), one byte a pixel (0 or 1),
// row by row. Python's numpy operations on the mask (sums of rows and columns of a box, the box of
// the ink) have their loops here.

export class Ink {
  /** @param {number} width @param {number} height @param {Uint8Array} data */
  constructor(width, height, data) {
    this.width = width;
    this.height = height;
    this.data = data;
  }

  /** mask[y, x] @param {number} x @param {number} y */
  at(x, y) { return this.data[y * this.width + x]; }

  /** Python's clipping of a slice bound to [0, n]. @param {number} v @param {number} n */
  static clip(v, n) { return v < 0 ? Math.max(0, n + v) : Math.min(v, n); }

  /** mask[y0:y1, x0:x1].sum(axis=1): ink in each row of the box. @param {number} x0 @param {number} y0 @param {number} x1 @param {number} y1 */
  rowSums(x0, y0, x1, y1) {
    [x0, x1] = [Ink.clip(x0, this.width), Ink.clip(x1, this.width)];
    [y0, y1] = [Ink.clip(y0, this.height), Ink.clip(y1, this.height)];
    const out = new Float64Array(Math.max(0, y1 - y0));
    for (let y = y0; y < y1; y++) {
      let s = 0;
      for (let x = x0, i = y * this.width + x0; x < x1; x++, i++) s += this.data[i];
      out[y - y0] = s;
    }
    return out;
  }

  /** mask[y0:y1, x0:x1].sum(axis=0): ink in each column of the box. @param {number} x0 @param {number} y0 @param {number} x1 @param {number} y1 */
  colSums(x0, y0, x1, y1) {
    [x0, x1] = [Ink.clip(x0, this.width), Ink.clip(x1, this.width)];
    [y0, y1] = [Ink.clip(y0, this.height), Ink.clip(y1, this.height)];
    const out = new Float64Array(Math.max(0, x1 - x0));
    for (let y = y0; y < y1; y++) {
      for (let x = x0, i = y * this.width + x0; x < x1; x++, i++) out[x - x0] += this.data[i];
    }
    return out;
  }

  /** mask[y0:y1, x0:x1].sum() @param {number} x0 @param {number} y0 @param {number} x1 @param {number} y1 */
  sum(x0 = 0, y0 = 0, x1 = this.width, y1 = this.height) {
    let s = 0;
    for (const v of this.rowSums(x0, y0, x1, y1)) s += v;
    return s;
  }

  /** The box of a part of the mask (a copy). @param {number} x0 @param {number} y0 @param {number} x1 @param {number} y1 */
  crop(x0, y0, x1, y1) {
    [x0, x1] = [Ink.clip(x0, this.width), Ink.clip(x1, this.width)];
    [y0, y1] = [Ink.clip(y0, this.height), Ink.clip(y1, this.height)];
    const w = Math.max(0, x1 - x0), h = Math.max(0, y1 - y0), out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) out.set(this.data.subarray((y0 + y) * this.width + x0, (y0 + y) * this.width + x0 + w), y * w);
    return new Ink(w, h, out);
  }
}

/** Ink from np.packbits(mask, axis=1) bytes (rows padded to whole bytes). @param {Uint8Array} packed @param {number} width @param {number} height */
export function unpackInk(packed, width, height) {
  const data = new Uint8Array(width * height), rowBytes = Math.ceil(width / 8), full = width >> 3;
  for (let y = 0; y < height; y++) {
    const o = y * width, r = y * rowBytes;
    for (let k = 0, i = o; k < full; k++, i += 8) {
      const b = packed[r + k];
      if (b === 0) continue; // most of a page is paper (the array starts as zeros)
      data[i] = b >> 7; data[i + 1] = (b >> 6) & 1; data[i + 2] = (b >> 5) & 1; data[i + 3] = (b >> 4) & 1;
      data[i + 4] = (b >> 3) & 1; data[i + 5] = (b >> 2) & 1; data[i + 6] = (b >> 1) & 1; data[i + 7] = b & 1;
    }
    for (let x = 8 * full; x < width; x++) data[o + x] = (packed[r + (x >> 3)] >> (7 - (x & 7))) & 1;
  }
  return new Ink(width, height, data);
}

/** The ink of a grey image (Uint8Array, one byte a pixel): gray < 128. @param {Uint8Array} gray @param {number} width @param {number} height */
export function inkOfGray(gray, width, height) {
  const data = new Uint8Array(width * height);
  for (let i = 0; i < data.length; i++) data[i] = gray[i] < 128 ? 1 : 0;
  return new Ink(width, height, data);
}

/** np.packbits(gray < 128, axis=1): one bit a pixel, rows padded to whole bytes. @param {Uint8Array} gray @param {number} width @param {number} height */
export function packInk(gray, width, height) {
  const rowBytes = Math.ceil(width / 8), out = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const o = y * rowBytes, g = y * width;
    for (let x = 0; x < width; x++) if (gray[g + x] < 128) out[o + (x >> 3)] |= 0x80 >> (x & 7);
  }
  return out;
}

/** zlib-compressed bytes (as Python's zlib.compress) @param {Uint8Array} bytes @param {'deflate' | 'deflate-raw' | 'gzip'} [format] */
export async function compress(bytes, format = 'deflate') {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream(format))).arrayBuffer());
}

/** @param {Uint8Array} bytes @param {'deflate' | 'deflate-raw' | 'gzip'} [format] */
export async function decompress(bytes, format = 'deflate') {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format))).arrayBuffer());
}
