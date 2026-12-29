// Rules of the browser's converter that Python's does not have. All are on; the tests that compare the port with
// Python's output turn them off (test/ebook/stage.mjs).
//
// - underline: a rule drawn under a line of the text (a reader's pen) is not the footnote separator.
// - star: a page's only unlinked note and its only marker without a note belong together ("*" read as "۵" or "۳").
// - tables: vertical rules make a table only where horizontal rules join them; otherwise they are part of a
//   drawing, which becomes a picture, or the black edge of the scan, which is nothing.
// - body: two pages in a row of running text before any chapter begin the body (a few pages from the middle of a book
//   are not its title pages).
// - untitled: a chapter without a title has no empty heading, and the contents call it by the book's title.
// - inset: six or more indented lines in a row are a quotation set in, not entries of a list
//   with hanging indents, so the page is no bibliography.
// - quotes: three or more lines in a row set in by the same width are a quotation, though they
//   reach the left margin.
// - order: a line a marker is written into keeps the order of its words (sorted by their places, a run of Latin
//   words in a Persian line came out backwards).

import { median } from './py.js';
import { DIGITS } from './textutil.js';

export const RULES = { underline: true, star: true, tables: true, body: true, untitled: true, inset: true, quotes: true, order: true };

/** Whether the indented lines (their places on the page) hold a long run without a break. @param {number[]} places */
export function insetRun(places) {
  let run = 0;
  return places.some((p, i) => { run = i && p === places[i - 1] + 1 ? run + 1 : 1; return run >= 6; });
}

const ITEM_START = new RegExp(`^[\\s«"(\\[]*(?:[${DIGITS}]{1,3}|[آابپتجدهوزحطی]|الف)\\s*[-–.)\\]]|^\\s*[-–•●*■▪]`, 'u');

/**
 * The lines of quotations set in from the right only: runs of three or more lines whose right edges stand at one
 * place inside the margin, and that are running text: most lines reach the run's left edge and go on in the next
 * one. (The lines of a dialogue stand at a paragraph's indent too, but each ends where it ends, and so do verses.)
 * Not the rest of a numbered or bulleted entry, whose first line stands further out, nor the first line of the
 * paragraph after the quotation. LINES in reading order; L the page's layout.
 * @param {any} L @param {any[]} lines @param {(l: any) => boolean} plain running Persian text, whose role is not set
 * @returns {Set<any>}
 */
export function insetQuotes(L, lines, plain) {
  const W = Math.max(1, L.right - L.left), out = new Set();
  const ind = lines.map((l) => (L.right - l.bbox[2]) / W);
  // two boxes in one row: halves of a verse
  const beside = (/** @type {any} */ a, /** @type {any} */ b) => a && b && Math.min(a.bbox[3], b.bbox[3]) - Math.max(a.bbox[1], b.bbox[1]) > 0.5 * Math.min(height(a), height(b));
  const row = lines.map((l, k) => plain(l) && !beside(lines[k - 1], l) && !beside(l, lines[k + 1]));
  // a quotation is told against the text's margin: some lines of the page must stand at it
  if (ind.filter((v, i) => v < 0.02 && plain(lines[i])).length < 3) return out;
  for (let i = 0; i < lines.length; i++) {
    if (ind[i] <= 0.03 || !row[i]) continue;
    const from = i;
    let to = i + 1;
    while (to < lines.length && ind[to] > 0.03 && row[to]) to++;
    i = to; // where the loop goes on: the line after the run is no part of one
    const next = lines[to];
    // the run's left edge: its second furthest line, one line may stick out
    const edgeOf = () => { const x = lines.slice(from, to).map((l) => l.bbox[0]).sort((a, b) => a - b); return x[x.length >= 5 ? 1 : 0]; };
    let left = edgeOf();
    const full = (/** @type {number} */ k) => lines[k].bbox[0] < left + 0.03 * W;
    // the last line runs on into a line at the margin: it begins the paragraph after
    if (next && plain(next) && ind[to] < ind[to - 1] - 0.02 && lines[to - 1].bbox[0] < L.left + 0.03 * W && to - from > 1) {
      const edge0 = median(ind.slice(from, to - 1));
      if (!full(to - 2) || Math.abs(ind[to - 1] - edge0) > 0.01 || lines[to - 1].bbox[0] < lines[to - 2].bbox[0] - 0.02 * W) { to--; left = edgeOf(); }
    }
    // nor a last line that stands further out than the rest: the next paragraph, of one line or going on overleaf
    if (to - from > 3 && ind[to - 1] < median(ind.slice(from, to - 1)) - 0.015) { to--; left = edgeOf(); }
    if (to - from < 3) continue;
    const run = ind.slice(from, to), edge = median(run);
    // set in at a step, not little by little as on a page scanned askew; and no dialogue marked with dashes
    if (![ind[from - 1], ind[to]].some((v) => v !== undefined && v < edge - 0.025)
      && Math.max(...run) - Math.min(...run) > 0.015) continue;
    if (lines.slice(from, to).filter((l) => /^\s*[-–—ـ]/.test(l.text)).length >= 2) continue;
    let wraps = 0;
    for (let k = from; k + 1 < to; k++) if (full(k) && Math.abs(ind[k + 1] - edge) < 0.02) wraps++;
    if (edge > 0.25 || wraps < 2 || wraps < 0.6 * (to - from - 1)) continue;
    if (ITEM_START.test(lines[from].text) || (from > 0 && ind[from - 1] < edge - 0.02 && ITEM_START.test(lines[from - 1].text))) continue;
    for (let k = from; k < to; k++) out.add(lines[k]);
  }
  return out;
}

const NOTE_START = new RegExp(`^[\\s\\-–.(\\[«]*[${DIGITS}*٭✽✱]`, 'u');
const mid = (/** @type {any} */ l) => (l.bbox[1] + l.bbox[3]) / 2;
const height = (/** @type {any} */ l) => l.bbox[3] - l.bbox[1];

/**
 * Whether the rule at Y is an underline: the text goes on below it at its usual pitch and in its usual size, and
 * the line below does not start like a note. @param {number} y @param {any[]} lines
 */
export function underline(y, lines) {
  const byY = [...lines].sort((a, b) => a.bbox[1] - b.bbox[1]);
  const above = byY.filter((l) => mid(l) <= y), below = byY.filter((l) => mid(l) > y);
  if (above.length < 3 || !below.length || NOTE_START.test(below[0].text)) return false;
  const steps = [];
  for (let i = 0; i + 1 < above.length; i++) {
    const d = above[i + 1].bbox[1] - above[i].bbox[1];
    if (d > 0.5 * height(above[i])) steps.push(d); // not two pieces of one row
  }
  if (!steps.length) return false;
  const step = (below[0].bbox[1] - above[above.length - 1].bbox[1]) / median(steps);
  return step < 1.4 && median(below.map(height)) >= 0.88 * median(above.map(height));
}

/** The vertical rules of a page without the black edge of the scan. @param {number[][]} vr [x, y0, y1, thickness] @param {number} W */
export const withoutEdge = (vr, W) => vr.filter(([x]) => x > 0.02 * W && x < 0.98 * W);

/** The rules among and beside the text, not in the margins (the edge of the paper). @param {number[][]} vr @param {any[]} good @param {number} W */
export function innerRules(vr, good, W) {
  const x0 = Math.min(...good.map((l) => l.bbox[0])), x1 = Math.max(...good.map((l) => l.bbox[2]));
  return vr.filter(([x]) => x > x0 - 0.04 * W && x < x1 + 0.04 * W);
}

/**
 * The box of the rules that make a grid: verticals apart from each other that a horizontal rule joins, or null.
 * @param {number[][]} vr @param {number[][]} hr [y, x0, x1, thickness] @param {number} W
 */
export function gridBox(vr, hr, W) {
  /** @type {number[] | null} */
  let box = null;
  for (const [y, a, b] of hr) {
    const on = vr.filter(([x, s, e]) => s - 12 <= y && y <= e + 12 && a - 12 <= x && x <= b + 12);
    const xs = on.map((r) => r[0]);
    if (on.length < 2 || Math.max(...xs) - Math.min(...xs) <= 0.05 * W) continue;
    const [x0, y0, x1, y1] = [Math.min(a, ...xs), Math.min(y, ...on.map((r) => r[1])), Math.max(b, ...xs), Math.max(y, ...on.map((r) => r[2]))];
    box = box ? [Math.min(box[0], x0), Math.min(box[1], y0), Math.max(box[2], x1), Math.max(box[3], y1)] : [x0, y0, x1, y1];
  }
  return box;
}

/** A grid is a table on a page with less ink than this outside the text: a drawing's strokes are ink no line accounts for. */
export const DRAWN = 0.02;

/**
 * The drawings of a page, as boxes: the clusters of ink no GOOD line accounts for, with the vertical rules VR (their
 * ink is not in DENSE), and the short labels beside and inside them.
 * @param {{ h: number, w: number, data: Uint8Array }} dense 8x8 ink blocks without the rules
 * @param {number[][]} vr @param {number[] | null} frame the box of a drawing's own grid or frame (`gridBox`)
 * @param {any[]} good @param {number} W @param {number} H @returns {number[][]}
 */
export function drawings(dense, vr, frame, good, W, H) {
  const { h, w } = dense, free = Uint8Array.from(dense.data);
  /** @param {number} x0 @param {number} y0 @param {number} x1 @param {number} y1 @param {number} v */
  const fill = (x0, y0, x1, y1, v) => {
    for (let y = Math.max(0, y0 >> 3); y <= Math.min(h - 1, y1 >> 3); y++) {
      for (let x = Math.max(0, x0 >> 3); x <= Math.min(w - 1, x1 >> 3); x++) free[y * w + x] = v;
    }
  };
  for (const l of good) { const [x0, y0, x1, y1] = l.bbox; fill(x0, y0, x1, y1, 0); }
  for (const [x, s, e] of vr) fill(x, s, x, e, 2);
  const REACH = 4; // blocks of white a drawing's strokes may be apart
  /** @type {number[][]} */
  const boxes = frame ? [[...frame]] : [];
  for (let i = 0; i < free.length; i++) {
    if (!free[i]) continue;
    const stack = [i];
    let n = 0, ruled = free[i] === 2, x0 = w, y0 = h, x1 = 0, y1 = 0;
    free[i] = 0;
    while (stack.length) {
      const j = /** @type {number} */ (stack.pop()), y = (j / w) | 0, x = j - y * w;
      n++;
      [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
      for (let v = Math.max(0, y - REACH); v <= Math.min(h - 1, y + REACH); v++) {
        for (let u = Math.max(0, x - REACH); u <= Math.min(w - 1, x + REACH); u++) {
          const k = v * w + u;
          if (!free[k]) continue;
          if (free[k] === 2) ruled = true;
          free[k] = 0;
          stack.push(k);
        }
      }
    }
    const box = [x0 * 8, y0 * 8, x1 * 8 + 8, y1 * 8 + 8];
    const bw = box[2] - box[0], bh = box[3] - box[1];
    if ((ruled || n >= 40) && bw * bh > 0.01 * W * H && bw > 0.04 * W && bh > 0.03 * H) boxes.push(box);
  }
  const wide = 0.45 * W;
  for (const b of boxes) { // the labels of a drawing: short lines level with it
    const [top, foot] = [b[1], b[3]];
    if (good.some((l) => l.bbox[2] - l.bbox[0] > wide && mid(l) > top && mid(l) < foot)) continue;
    for (const l of good) {
      if (l.bbox[2] - l.bbox[0] > 0.3 * W || mid(l) < top || mid(l) > foot) continue;
      if (boxes.some((o) => o !== b && mid(l) > o[1] && mid(l) < o[3])) continue; // between two drawings: whose is it?
      [b[0], b[1], b[2], b[3]] = [Math.min(b[0], l.bbox[0]), Math.min(b[1], l.bbox[1]), Math.max(b[2], l.bbox[2]), Math.max(b[3], l.bbox[3])];
    }
  }
  for (let i = 0; i < boxes.length; i++) { // the ones that lie over each other, or close side by side, are one drawing
    for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i], boxes[j]];
      const level = Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > 0.5 * Math.min(a[3] - a[1], b[3] - b[1]);
      const reach = level ? 0.04 * W : 0; // side by side: the axis of a graph and its curve
      if (a[0] >= b[2] + reach || b[0] >= a[2] + reach || a[1] >= b[3] || b[1] >= a[3]) continue;
      boxes[i] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
      boxes.splice(j, 1);
      [i, j] = [-1, boxes.length];
    }
  }
  return boxes.sort((a, b) => a[1] - b[1]);
}
