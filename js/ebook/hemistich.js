// The gap between the two halves of a verse line (parisaocr/ebook/layout.py: hemistich_gap), in a
// module of its own: `refine` and `structure` use it, and layout.js is ported apart.

import { Ink } from './ink.js';

/**
 * x of the gap between the two halves of a verse line: a blank run near the middle of the line at
 * least three times wider than any word space. Word boxes abut each other, so this reads the ink.
 * (Python keeps the answer in `imagecache`; the port computes it.)
 * @param {Ink} mask the page's ink @param {{ bbox: number[] }} line @param {number} width the layout's text width
 * @returns {number | null}
 */
export function hemistichGap(mask, line, width) {
  const [lx0, ly0, lx1, ly1] = line.bbox;
  // cols = mask[y0:y1, x0:x1].any(axis=0)
  const sums = mask.colSums(lx0, ly0, lx1, ly1);
  const n = sums.length;
  if (n < 20) return null;
  // blank runs of the columns, all but the first (np.diff of the columns padded with ink on both sides)
  /** @type {number[]} */ const starts = [];
  /** @type {number[]} */ const ends = [];
  let prev = 1;
  for (let i = 0; i <= n; i++) {
    const c = i < n ? (sums[i] > 0 ? 1 : 0) : 1;
    if (c - prev === -1) starts.push(i);
    else if (c - prev === 1) ends.push(i);
    prev = c;
  }
  starts.shift();
  ends.shift();
  if (starts.length < 3) return null;
  const runs = starts.map((s, k) => ends[k] - s);
  let i = 0; // np.argmax: the first largest
  for (let k = 1; k < runs.length; k++) if (runs[k] > runs[i]) i = k;
  const second = [...runs].sort((a, b) => a - b)[runs.length - 2]; // np.partition(runs, -2)[-2]
  const mid = lx0 + (starts[i] + ends[i]) / 2;
  const rel = (lx1 - mid) / Math.max(1, lx1 - lx0);
  if (runs[i] >= 0.03 * width && runs[i] >= 3 * second && rel > 0.3 && rel < 0.7) return mid;
  return null;
}
