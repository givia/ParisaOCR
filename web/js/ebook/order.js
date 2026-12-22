// Put the scanned pages in book order using the printed page numbers (parisaocr/ebook/order.py).
//
// Scanned PDFs are not reliably in order (pages reversed, missing, scanned twice). The printed
// number in the running header is the ground truth, once it is read reliably:
//
// 1. Each page's number is chosen among its header candidates (`layout.page_number_candidates`) by
//    agreement with the pages around it: a neighbour k PDF pages away should carry a number k
//    higher or k lower (lower inside a reversed run). A number no neighbour agrees with is dropped.
// 2. Pages without a number (chapter openings, maps, blank pages, headers the OCR missed) take one
//    from the nearest numbered pages on each side when the two agree on a run, forward or reversed;
//    otherwise they continue the run of the page before them.
// 3. Pages that end up with the same number: the number is the page's whose number was set by hand,
//    else read (not inferred), else best backed by its neighbours. Another page that reads like it,
//    or like another page of the group, is a second scan and is dropped (blank pages too). Any other
//    page stays in the book, after the page before it in the PDF, under a key between that page's
//    number and the next (no printed number of its own).
// 4. Numbers missing from the sequence are reported, and the book gets a note at that point.
//
// A page a person kept in the book on the review panel (`keep_by_hand`) is never dropped as a
// second scan.

import { make } from './graph.js';
import { findall, sorted } from './py.js';

export const WINDOW = 8;
const WORD = /[\p{L}\p{N}_\u200c]{3,}/gu; // [\w\u200c]{3,}

/**
 * @param {any[]} pages (layout, number) in book order
 * @param {any[]} [reversedRuns] (first PDF page, last PDF page, first number, last number)
 * @param {any[]} [duplicates] (dropped PDF page, kept PDF page, number)
 * @param {any[]} [missing] (first number, last number)
 * @param {any[]} [apart] (PDF page kept without a number, the number, the PDF page that has it)
 * @param {number} [inferred]
 */
export const ordered = (pages, reversedRuns = [], duplicates = [], missing = [], apart = [], inferred = 0) =>
  make('Ordered', { pages, reversed_runs: reversedRuns, duplicates, missing, apart, inferred });

/**
 * Pages A and B are one page scanned twice: their words are mostly the same (Jaccard 0.5), or
 * neither has text to tell.
 * @param {any} a @param {any} b
 */
function alike(a, b) {
  const words = (/** @type {any} */ L) => new Set(L.page.lines.flatMap((/** @type {any} */ l) => findall(WORD, l.text)));
  const ta = words(a), tb = words(b);
  if (ta.size < 8 || tb.size < 8) return ta.size < 8 && tb.size < 8;
  let both = 0;
  for (const w of ta) if (tb.has(w)) both++;
  return both / (ta.size + tb.size - both) >= 0.5;
}

/**
 * How much the pages around page i agree with number c. A neighbour's full digit run counts 1, its
 * trimmed variants count 0.5, so "332" beats "32" when the neighbours read "333" and "336".
 * @param {number[][]} nums @param {number} i @param {number} c
 */
function support(nums, i, c) {
  let total = 0.0;
  for (let j = Math.max(0, i - WINDOW); j < Math.min(nums.length, i + WINDOW + 1); j++) {
    if (j === i) continue;
    let best = 0;
    nums[j].forEach((d, k) => {
      if (Math.abs(d - c) === Math.abs(j - i)) best = Math.max(best, k === 0 ? 1.0 : 0.5);
    });
    total += best;
  }
  return total;
}

/**
 * True when the numbered pages before and after page i agree on a run (forward or reversed) that
 * page i's number does not fit: a misread digit that a distant page happened to support.
 * @param {(number | null)[]} chosen @param {number} i
 */
function offRun(chosen, i) {
  let a = null, b = null;
  for (let k = i - 1; k > Math.max(-1, i - WINDOW - 1); k--) if (chosen[k] !== null) { a = k; break; }
  for (let k = i + 1; k < Math.min(chosen.length, i + WINDOW + 1); k++) if (chosen[k] !== null) { b = k; break; }
  if (a === null || b === null) return false;
  const ca = /** @type {number} */ (chosen[a]), cb = /** @type {number} */ (chosen[b]);
  for (const step of [1, -1]) {
    if (cb - ca === step * (b - a)) return chosen[i] !== ca + step * (i - a);
  }
  return false;
}

/** @param {any[]} layouts */
export function order(layouts) {
  /** @type {number[][]} */
  const cands = layouts.map((l) => (l.kind === 'text' ? l.number_candidates : []));
  /** @type {(number | null)[]} */
  let chosen = [];
  cands.forEach((cs, i) => {
    // The full digit run gets a bonus of one agreeing neighbour over the trimmed variants; a variant
    // wins only when clearly more neighbours back it. max() of (score, number) tuples.
    let best = null;
    cs.forEach((c, k) => {
      const s = support(cands, i, c) + (k === 0 ? 1.0 : 0.0);
      if (best === null || s > best[0] || (s === best[0] && c > best[1])) best = [s, c];
    });
    chosen.push(best && support(cands, i, best[1]) >= 1 ? best[1] : null);
  });
  // second pass with only the chosen numbers, so a wrong candidate on a neighbour cannot vouch for an outlier
  const nums = chosen.map((c) => (c !== null ? [c] : []));
  chosen = chosen.map((c, i) => (c !== null && support(nums, i, c) > 0 ? c : null));
  chosen = chosen.map((c, i) => (c !== null && offRun(chosen, i) ? null : c));
  layouts.forEach((l, i) => { // a number a person set on the review panel is the page's, whatever the others say
    if (l.number_by_hand != null) chosen[i] = l.number_by_hand;
  });

  const known = [];
  chosen.forEach((c, i) => { if (c !== null) known.push(i); });
  if (!known.length) return ordered(layouts.map((l, i) => [l, i + 1]));
  const ch = /** @type {number[]} */ (chosen); // read only where known
  /** @type {(number | null)[]} */
  const final = [...chosen];
  let inferred = 0;
  /** @type {Map<number, number>} pages left without a number: the number the run before them would have given */
  const wanted = new Map();
  const taken = new Set(chosen.filter((c) => c !== null));

  /** +1 or -1: whether the run through known page k goes up or down, judged from its nearest known neighbour. @param {number} k @param {number} side */
  const direction = (k, side) => {
    const near = known.filter((m) => (side < 0 ? m < k : m > k));
    if (!near.length) return 1;
    const m = side < 0 ? Math.max(...near) : Math.min(...near);
    return (ch[k] - ch[m]) * (k - m) < 0 ? -1 : 1;
  };

  for (let i = 0; i < chosen.length; i++) {
    if (chosen[i] !== null) continue;
    let a = null, b = null;
    for (const k of known) {
      if (k < i) a = k;
      else if (k > i && b === null) b = k;
    }
    if (a !== null && b !== null && Math.abs(ch[b] - ch[a]) === b - a) {
      const step = ch[b] > ch[a] ? 1 : -1;
      final[i] = ch[a] + step * (i - a);
    } else {
      // The two sides disagree (a gap, or a run boundary): continue the run before the page, or the
      // run after it, whichever gives a number no read page carries.
      const options = [];
      if (a !== null) options.push(ch[a] + direction(a, -1) * (i - a));
      if (b !== null) options.push(ch[b] - direction(b, +1) * (b - i));
      if (a !== null && taken.has(options[0])) {
        // a read page carries the number the run before it would give: no number of its own; it
        // follows the page before it in the PDF unless it reads like that page (a second scan of it)
        final[i] = null;
        wanted.set(i, options[0]);
        inferred++;
        continue;
      }
      final[i] = options.find((n) => !taken.has(n)) ?? options[0];
    }
    taken.add(final[i]);
    inferred++;
  }

  const runs = [];
  let start = null;
  for (let i = 1; i < final.length + 1; i++) {
    const down = i < final.length && final[i] !== null && final[i - 1] !== null
      && final[i] === /** @type {number} */ (final[i - 1]) - 1;
    if (down && start === null) start = i - 1;
    else if (!down && start !== null) {
      runs.push([layouts[start].page.index, layouts[i - 1].page.index, final[start], final[i - 1]]);
      start = null;
    }
  }

  /** @type {Map<number, any[]>} */
  const byNum = new Map();
  layouts.forEach((l, i) => {
    const n = final[i];
    if (n === null) return;
    if (!byNum.has(n)) byNum.set(n, []);
    /** @type {any[]} */ (byNum.get(n)).push(l);
  });
  const pos = new Map(layouts.map((l, i) => [l, i]));
  /** @type {[any, number][]} */
  const out = [];
  const dups = [], kept = [], apart = [];
  layouts.forEach((l, i) => { // pages with no number of their own
    if (final[i] !== null) return;
    const w = wanted.get(i);
    const twin = (w === undefined ? [] : byNum.get(w) ?? []).find((x) => alike(l, x));
    if (twin !== undefined && !l.keep_by_hand) {
      dups.push([l.page.index, twin.page.index, w]); // a second scan of the page with that number
    } else {
      kept.push(l);
      apart.push([l.page.index, null, null]);
    }
  });
  const numsSorted = [...byNum.keys()].sort((x, y) => x - y);
  for (const n of numsSorted) {
    const rank = (/** @type {any} */ l) => {
      const i = /** @type {number} */ (pos.get(l));
      return [l.number_by_hand != null, chosen[i] === n, support(cands, i, n), l.kind === 'text', l.quality];
    };
    const group = sorted(/** @type {any[]} */ (byNum.get(n)), rank, true);
    out.push([group[0], n]);
    const seen = [group[0]];
    for (const d of group.slice(1)) {
      const twin = seen.find((k) => alike(d, k));
      if (twin === undefined || d.keep_by_hand) {
        kept.push(d); // another page: it stays, without the number
        apart.push([d.page.index, n, group[0].page.index]);
      } else {
        dups.push([d.page.index, twin.page.index, n]); // the same page scanned again
      }
      seen.push(d);
    }
  }
  /** keys of the pages kept without a number (floats in Python: `not isinstance(n, int)`) */
  const loose = [];
  if (kept.length) { // after the page before them in the PDF, between its key and the next one's
    /** @type {Map<any, number>} */
    const keyOf = new Map(out.map(([l, n]) => [l, n]));
    for (const d of sorted(kept, (l) => l.page.index)) {
      const i = layouts.indexOf(d);
      let before = null;
      for (let j = i - 1; j >= 0; j--) if (keyOf.has(layouts[j])) { before = /** @type {number} */ (keyOf.get(layouts[j])); break; }
      const higher = [...keyOf.values()].filter((k) => before === null || k > before).sort((x, y) => x - y);
      const key = before !== null && higher.length ? (before + higher[0]) / 2
        : before !== null ? before + 0.5 : higher.length ? higher[0] - 0.5 : 0.5;
      keyOf.set(d, key);
      out.push([d, key]);
      loose.push(key);
    }
    out.sort((x, y) => x[1] - y[1]); // stable, as list.sort
  }
  // a gap one of the loose pages sits in may not be missing at all
  const missing = [];
  for (let k = 0; k + 1 < numsSorted.length; k++) {
    const a = numsSorted[k], b = numsSorted[k + 1];
    if (b - a > 1 && !loose.some((x) => a < x && x < b)) missing.push([a + 1, b - 1]);
  }
  return ordered(out, runs, dups, missing, apart, inferred);
}
