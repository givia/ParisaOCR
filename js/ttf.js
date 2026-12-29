// The little of a TrueType font the PDF text layer needs: character -> glyph (cmap), glyph advance
// widths (hmtx) and the font's box. Like reportlab's TTFont, no shaping: one glyph per character.

/**
 * @typedef {{ unitsPerEm: number, bbox: number[], ascent: number, descent: number, capHeight: number,
 *   numGlyphs: number, glyph: (cp: number) => number, advance: (gid: number) => number, bytes: Uint8Array }} Font
 */

/** @param {Uint8Array} bytes @returns {Font} */
export function parseTTF(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  /** @type {Record<string, number>} */
  const tables = {};
  const n = v.getUint16(4);
  for (let i = 0; i < n; i++) {
    const r = 12 + 16 * i;
    tables[String.fromCharCode(bytes[r], bytes[r + 1], bytes[r + 2], bytes[r + 3])] = v.getUint32(r + 8);
  }
  for (const t of ['head', 'hhea', 'hmtx', 'cmap', 'maxp']) if (!(t in tables)) throw new Error(`font without ${t}`);
  const head = tables.head, hhea = tables.hhea, hmtx = tables.hmtx;
  const unitsPerEm = v.getUint16(head + 18);
  const bbox = [v.getInt16(head + 36), v.getInt16(head + 38), v.getInt16(head + 40), v.getInt16(head + 42)];
  const ascent = v.getInt16(hhea + 4), descent = v.getInt16(hhea + 6);
  const nMetrics = v.getUint16(hhea + 34);
  const numGlyphs = v.getUint16(tables.maxp + 4);
  const os2 = tables['OS/2'];
  const capHeight = os2 !== undefined && v.getUint16(os2) >= 2 ? v.getInt16(os2 + 88) : ascent;

  /** @type {Map<number, number>} */
  const map = new Map();
  const cmap = tables.cmap;
  // the best Unicode subtable: format 12 (all planes) over format 4 (BMP)
  let best = -1, bestFormat = 0;
  for (let i = 0, k = v.getUint16(cmap + 2); i < k; i++) {
    const r = cmap + 4 + 8 * i;
    const platform = v.getUint16(r), encoding = v.getUint16(r + 2), off = cmap + v.getUint32(r + 4);
    const format = v.getUint16(off);
    const unicode = platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10));
    if (unicode && (format === 12 || (format === 4 && bestFormat !== 12))) { best = off; bestFormat = format; }
  }
  if (best < 0) throw new Error('font without a Unicode cmap');
  if (bestFormat === 4) {
    const segX2 = v.getUint16(best + 6), ends = best + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
    for (let s = 0; s < segX2; s += 2) {
      const end = v.getUint16(ends + s), start = v.getUint16(starts + s), delta = v.getInt16(deltas + s), ro = v.getUint16(ranges + s);
      for (let c = start; c <= end && c !== 0xffff; c++) {
        let g;
        if (ro === 0) g = (c + delta) & 0xffff;
        else {
          g = v.getUint16(ranges + s + ro + 2 * (c - start));
          if (g) g = (g + delta) & 0xffff;
        }
        if (g) map.set(c, g);
      }
    }
  } else {
    for (let i = 0, k = v.getUint32(best + 12); i < k; i++) {
      const r = best + 16 + 12 * i;
      const start = v.getUint32(r), end = v.getUint32(r + 4), g0 = v.getUint32(r + 8);
      for (let c = start; c <= end; c++) map.set(c, g0 + c - start);
    }
  }
  return {
    unitsPerEm, bbox, ascent, descent, capHeight, numGlyphs, bytes,
    glyph: (cp) => map.get(cp) ?? 0,
    advance: (gid) => v.getUint16(hmtx + 4 * Math.min(gid, nMetrics - 1)),
  };
}
