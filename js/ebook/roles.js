// Per-line layout features and learned line roles (parisaocr/ebook/roles.py).
//
// Every OCR line gets a row of plain numbers computed from the line boxes, the text and the page's
// ink alone (NAMES, the version 1 features: the bundled models use only those); the models, one per
// task, are gradient-boosted tree ensembles (scikit-learn HistGradientBoostingClassifier, exported
// by the training repo and converted for the browser by web/tools/build.py into roles.json +
// roles.bin) evaluated exactly as scikit-learn would: the features as float32, the sums in float64.
// `annotate` attaches the predictions to the Line objects (role, p_note, p_head, p_start, level, and
// `model` with the role's probability); what to do with them is the consumer's decision.
//
// Not ported: the version 2 and 3 features (NAMES2, TEXT3, the text model): the bundled models do
// not use them, and a model that needs them is refused.

import { boxesKey, inkOfPage, vectorKey } from './inkcache.js';
import { median, percentile, split, lstrip } from './py.js';

export const NEIGHBOUR = ['h_book', 'n_chars', 'latin_share', 'starts_digit', 'ink'];
export const NAMES = [
  'x0', 'y0', 'x1', 'y1',
  'w', 'h_book', 'h_page', 'cx_off',
  'rank', 'rank_rev', 'n_lines',
  'gap_up', 'gap_down',
  'first_y', 'y_vs_book_top',
  'n_chars', 'n_words', 'digit_share', 'latin_share', 'starts_digit', 'starts_num_mark', 'ends_punct',
  'has_label_word', 'is_number_only', 'star_start', 'conf',
  'repeat_share',
  'ink', 'ink_core',
  'page_pos', 'aspect',
  ...NEIGHBOUR.map((n) => `prev_${n}`), ...NEIGHBOUR.map((n) => `next_${n}`),
  'rule_above', 'rule_len', 'rules_above',
  'tail_small', 'small_run_up',
];
// model -> Line attribute: the role name, P(footnote), P(heading), P(starts a note), heading level
export const MODELS = [['role', 'role'], ['note', 'p_note'], ['heading', 'p_head'], ['start', 'p_start'], ['level', 'level']];

export const DIGITS = '0123456789' + '۰۱۲۳۴۵۶۷۸۹' + '٠١٢٣٤٥٦٧٨٩';
const DIGIT_SET = new Set(DIGITS);
const RE_DIGIT = new RegExp(`[${DIGITS}]`, 'gu');
// Python's \s (str patterns): py.WS
const PS = '\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const RE_NUM_MARK = new RegExp(`^[${PS}(\\[«"']*[0-9۰-۹]{1,3}[${PS}]*[.\\-–)،:]`, 'u');
const RE_STAR = new RegExp(`^[${PS}]*[*٭]`, 'u');
const LEAD_STRIP = ' \t\xa0()[]{}«»"\'';
const END_PUNCT = new Set('.،؛:!؟»"');
const LABEL_WORDS = split('فصل بخش پیوست ضمیمه فهرست مقدمه پیشگفتار یادداشت گفتار درس قسمت پرده صحنه کتاب‌نامه منابع نمایه');
const W_ = '\\p{L}\\p{N}_'; // Python's \w
const RE_LABEL = new RegExp(`(?<![${W_}\u200c])(?:${LABEL_WORDS.join('|')})(?![${W_}\u200c])`, 'u');
const NUM_ONLY_STRIP = new Set(' .…-–—()');
const arabicMap = (/** @type {string} */ s) => s.replace(/ي/g, 'ی').replace(/ك/g, 'ک');
const GAP_CAP = 60.0;
const SMALL_H = 0.9; // h_book below this is "small type" (footnotes)
const RULE_MIN_LEN = 0.15; // a rule row's longest dark run, as a share of the page's text span width
const RULE_MAX_THICK = 6; // rows of ink a rule may have (max over columns)
const RULE_MAX_EXTENT = 12; // rows a group of rule rows may persist over; longer is a figure or a black bar
const RULE_MERGE_GAP = 2; // blank rows allowed inside one rule (a scan may lose a row of a thick rule)
const RULE_EDGE = 8; // a dark group starting within this many rows of the image top is the scan's border

/** Text for the running-header count: digits removed, whitespace collapsed, ي/ك -> ی/ک. @param {string} text */
export const normRepeat = (text) => split(arabicMap(text).replace(RE_DIGIT, '')).join(' ');

/** @param {string} text */
export function textFeatures(text) {
  const t = split(text ?? '').join(' ');
  const cs = [...t];
  const ns = cs.filter((c) => c !== ' ');
  const nNs = ns.length;
  let digits = 0, latin = 0;
  for (const c of ns) {
    if (DIGIT_SET.has(c)) digits++;
    if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')) latin++;
  }
  const lead = lstrip(t, LEAD_STRIP);
  const rest = cs.filter((c) => !NUM_ONLY_STRIP.has(c));
  return {
    n_chars: cs.length,
    n_words: split(t).length,
    digit_share: nNs ? digits / nNs : 0.0,
    latin_share: nNs ? latin / nNs : 0.0,
    starts_digit: lead.length && DIGIT_SET.has([...lead][0]) ? 1 : 0,
    starts_num_mark: RE_NUM_MARK.test(t) ? 1 : 0,
    ends_punct: cs.length && END_PUNCT.has(cs[cs.length - 1]) ? 1 : 0,
    has_label_word: RE_LABEL.test(arabicMap(t)) ? 1 : 0,
    is_number_only: rest.length && rest.every((c) => DIGIT_SET.has(c)) ? 1 : 0,
    star_start: RE_STAR.test(t) ? 1 : 0,
  };
}

/**
 * (ink, ink_core) of a box on the page's ink: the share of dark pixels in the box, and in the middle
 * half of its rows. @param {import('./ink.js').Ink} dark @param {number[]} bbox @param {number} W @param {number} H
 */
export function inkFeatures(dark, bbox, W, H) {
  const [x0, y0, x1, y1] = bbox;
  const X0 = Math.max(0, Math.floor(x0)), Y0 = Math.max(0, Math.floor(y0));
  const X1 = Math.min(W, Math.ceil(x1)), Y1 = Math.min(H, Math.ceil(y1));
  if (X1 <= X0 || Y1 <= Y0) return [0.0, 0.0];
  const q = Math.floor((Y1 - Y0) / 4);
  let a = Y0 + q, b = Y1 - q;
  if (b <= a) [a, b] = [Y0, Y1];
  return [boxSum(dark, X0, Y0, X1, Y1) / ((Y1 - Y0) * (X1 - X0)), boxSum(dark, X0, a, X1, b) / ((b - a) * (X1 - X0))];
}

/** dark[y0:y1, x0:x1].sum() for bounds inside the page. @param {import('./ink.js').Ink} dark @param {number} x0 @param {number} y0 @param {number} x1 @param {number} y1 */
function boxSum(dark, x0, y0, x1, y1) {
  const data = dark.data, W = dark.width;
  let s = 0;
  for (let y = y0; y < y1; y++) for (let i = y * W + x0, e = y * W + x1; i < e; i++) s += data[i];
  return s;
}

/** The longest run of 1 in data[i0:i0+n]. @param {Uint8Array} data @param {number} i0 @param {number} n */
function longestRun(data, i0, n) {
  let best = 0, run = 0;
  for (let i = i0, e = i0 + n; i < e; i++) {
    if (data[i]) { run++; if (run > best) best = run; } else run = 0;
  }
  return best;
}

/**
 * The longest dark run of each printed rule in a band of the ink (rows a..b, columns X0..X1, the text
 * span): rows whose longest dark run is >= minLen, grouped with gaps of up to RULE_MERGE_GAP rows; a
 * group is a rule when it persists over at most RULE_MAX_EXTENT rows, its ink is at most RULE_MAX_THICK
 * rows thick in every column and it starts at or below row skipTop (of the band).
 * @param {import('./ink.js').Ink} dark @param {number} a @param {number} b @param {number} X0 @param {number} X1 @param {number} minLen @param {number} skipTop
 */
function rulesInBand(dark, a, b, X0, X1, minLen, skipTop = 0) {
  const W = dark.width, data = dark.data, span = X1 - X0;
  const hit = [], lr = [];
  for (let y = a; y < b; y++) {
    const i0 = y * W + X0;
    let count = 0;
    for (let i = i0, e = i0 + span; i < e; i++) count += data[i];
    if (count < minLen) continue; // a row's longest run cannot exceed its dark count
    const r = longestRun(data, i0, span);
    if (r >= minLen) { hit.push(y - a); lr.push(r); }
  }
  const rules = [];
  let i = 0;
  while (i < hit.length) {
    let j = i;
    while (j + 1 < hit.length && hit[j + 1] - hit[j] <= RULE_MERGE_GAP + 1) j++;
    const top = hit[i], bot = hit[j];
    if (top >= skipTop && bot - top + 1 <= RULE_MAX_EXTENT) {
      let thick = 0;
      for (const v of dark.colSums(X0, a + top, X1, a + bot + 1)) if (v > thick) thick = v;
      if (thick <= RULE_MAX_THICK) {
        let m = lr[i];
        for (let k = i + 1; k <= j; k++) if (lr[k] > m) m = lr[k];
        rules.push(m);
      }
    }
    i = j + 1;
  }
  return rules;
}

/**
 * (rule_above, rule_len, rules_above) per box of BOXES (the page's lines sorted by y0): the rules in the
 * band between the lowest line bottom so far and each line's top (the first band starts at the page
 * top, where the scan's border is not a rule), within the columns of the page's text span.
 * @param {import('./ink.js').Ink} dark @param {number[][]} boxes @param {number} W @param {number} H
 */
export function ruleFeatures(dark, boxes, W, H) {
  const X0 = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b[0]))));
  const X1 = Math.min(W, Math.ceil(Math.max(...boxes.map((b) => b[2]))));
  const span = X1 - X0;
  if (span <= 0) return boxes.map(() => [0, 0.0, 0]);
  const minLen = RULE_MIN_LEN * span;
  const out = [];
  let total = 0, floorY = 0;
  for (const b of boxes) {
    const a = floorY, bot = Math.min(H, Math.floor(b[1]));
    const rules = bot > a ? rulesInBand(dark, a, bot, X0, X1, minLen, a === 0 ? RULE_EDGE : 0) : [];
    total += rules.length;
    out.push([rules.length ? 1 : 0, rules.length ? Math.max(...rules) / span : 0.0, total]);
    floorY = Math.max(floorY, Math.min(H, Math.ceil(b[3])));
  }
  return out;
}

const npPercentile = percentile;

/**
 * The features of every line of every page: { names: NAMES, X: one Float64Array a line (the values as
 * float32, as numpy's X), index: [page, line] a row }. Rows come in the pages' order and, within a page,
 * in the page's line order; a page without lines gives none. INK_OF(page) gives the page's ink (async);
 * PREFETCH(page, ink), if given, is called with it (layout's page_ink, so that it is not read twice).
 * @param {any[]} pages @param {(page: any) => Promise<import('./ink.js').Ink | null>} inkOf
 * @param {(page: any, ink: ReturnType<typeof inkOfPage>) => any} [prefetch] (`inkcache.inkOfPage`'s accessor; awaited)
 * @param {import('./inkcache.js').InkCache | null} [cache] keeps what is read of the ink for the next build
 */
export async function features(pages, inkOf, prefetch, cache = null) {
  let nPages = 0;
  for (const p of pages) if (p.index > nPages) nPages = p.index;
  // Pass 1, one ink a page: ink and rules per line, the lines sorted by y.
  const recs = [];
  for (const p of pages) {
    if (!p.lines.length) continue;
    const rows = p.lines.map((/** @type {any} */ l, /** @type {number} */ k) => (
      { line: l, idx: k, h: Math.max(1e-6, l.bbox[3] - l.bbox[1]), conf: Number(l.conf || 0.0) }));
    const srt = [...rows].sort((r, s) => r.line.bbox[1] - s.line.bbox[1]); // stable: ties keep the page's order
    // what the ink says of each line (kept for the next build: it depends on the lines' boxes alone)
    const pi = inkOfPage(p, inkOf, cache);
    const read = await pi.memo(`roles:${boxesKey(p.lines.map((/** @type {any} */ l) => l.bbox))}`, (dark) => {
      if (!dark) return null;
      const [W, H] = [dark.width, dark.height];
      return { W, H, inks: rows.map((r) => inkFeatures(dark, r.line.bbox, W, H)), rules: ruleFeatures(dark, srt.map((r) => r.line.bbox), W, H) };
    });
    let W, H;
    if (read) {
      ({ W, H } = read);
      if (prefetch) await prefetch(p, pi);
    } else [W, H] = [p.width, p.height];
    if (!read) {
      for (const r of rows) Object.assign(r, { ink: -1.0, ink_core: -1.0, rule_above: -1, rule_len: -1.0, rules_above: -1 });
    } else {
      rows.forEach((r, k) => { [r.ink, r.ink_core] = read.inks[k]; });
      read.rules.forEach(([above, length, nAbove], k) => {
        Object.assign(srt[k], { rule_above: above, rule_len: length, rules_above: nAbove });
      });
    }
    recs.push({ page: p, W, H, srt, first_y: srt[0].line.bbox[1] / H, feats: /** @type {any[]} */ ([]) });
  }
  if (!recs.length) return { names: NAMES, X: [], index: [] };
  // Book-level statistics.
  let heights = recs.flatMap((q) => q.srt.filter((r) => r.conf >= 70).map((r) => r.h));
  if (!heights.length) heights = recs.flatMap((q) => q.srt.map((r) => r.h));
  const medBook = median(heights) || 1.0;
  const q25FirstY = npPercentile(recs.map((q) => q.first_y), 25);
  /** @type {Map<string, number>} */
  const repeats = new Map();
  for (const q of recs) {
    for (const t of new Set(q.srt.slice(0, 2).map((r) => normRepeat(r.line.text)))) {
      if ([...t].length >= 3) repeats.set(t, (repeats.get(t) ?? 0) + 1);
    }
  }
  // Pass 2: the features, per page in reading order, written out in the page's line order.
  const X = [], index = [];
  for (const q of recs) {
    const { W, H, srt } = q, n = srt.length;
    const medPage = median(srt.map((r) => r.h)) || 1.0;
    /** @type {Record<string, number>[]} */
    const feats = [];
    srt.forEach((r, k) => {
      const l = r.line;
      const [x0, y0, x1, y1] = l.bbox;
      const gapUp = k ? (y0 - srt[k - 1].line.bbox[3]) / medBook : y0 / medBook;
      const gapDown = k < n - 1 ? (srt[k + 1].line.bbox[1] - y1) / medBook : (H - y1) / medBook;
      /** @type {Record<string, number>} */
      const d = {
        x0: x0 / W, y0: y0 / H, x1: x1 / W, y1: y1 / H, w: (x1 - x0) / W,
        h_book: r.h / medBook, h_page: r.h / medPage, cx_off: (x0 + x1) / 2 / W - 0.5,
        rank: k, rank_rev: n - 1 - k, n_lines: n,
        gap_up: Math.max(-GAP_CAP, Math.min(GAP_CAP, gapUp)), gap_down: Math.max(-GAP_CAP, Math.min(GAP_CAP, gapDown)),
        first_y: q.first_y, y_vs_book_top: q.first_y - q25FirstY,
        ...textFeatures(l.text),
      };
      d.conf = r.conf;
      const nt = normRepeat(l.text);
      d.repeat_share = [...nt].length >= 3 ? (repeats.get(nt) ?? 0) / recs.length : 0.0;
      d.ink = r.ink; d.ink_core = r.ink_core;
      d.page_pos = nPages ? q.page.index / nPages : 0.0;
      d.aspect = W / H;
      d.rule_above = r.rule_above; d.rule_len = r.rule_len; d.rules_above = r.rules_above;
      feats.push(d);
    });
    feats.forEach((d, k) => {
      for (const [prefix, nb] of /** @type {[string, any][]} */ ([['prev_', k ? feats[k - 1] : null], ['next_', k + 1 < n ? feats[k + 1] : null]])) {
        for (const name of NEIGHBOUR) d[prefix + name] = nb !== null ? nb[name] : -1;
      }
    });
    const small = feats.map((d) => d.h_book < SMALL_H);
    let run = 0;
    feats.forEach((d, k) => { d.small_run_up = run; run = small[k] ? run + 1 : 0; });
    let tail = 0;
    for (let k = n - 1; k >= 0; k--) {
      tail += small[k] ? 1 : 0;
      feats[k].tail_small = tail / (n - k);
    }
    q.feats = feats;
  }
  for (const q of recs) {
    const order = q.srt.map((r, k) => [r.idx, k]).sort((a, b) => a[0] - b[0]);
    for (const [, k] of order) {
      const d = q.feats[k];
      X.push(Float64Array.from(NAMES, (c) => Math.fround(d[c])));
      index.push([q.page, q.srt[k].line]);
    }
  }
  return { names: NAMES, X, index };
}

/** numpy's pairwise sum of a short float64 row (np.sum along a contiguous axis, n <= 128). @param {Float64Array} a */
function pairwiseSum(a) {
  const n = a.length;
  if (n < 8) {
    let res = 0;
    for (let i = 0; i < n; i++) res += a[i];
    return res;
  }
  const r = a.slice(0, 8);
  let i = 8;
  for (; i < n - (n % 8); i += 8) for (let j = 0; j < 8; j++) r[j] += a[i + j];
  let res = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
  for (; i < n; i++) res += a[i];
  return res;
}

/**
 * A gradient-boosted tree ensemble (roles.Forest): the trees (iteration-major, then class) with the
 * feature names, the classes, the per-class baseline and the trees per iteration `k` (1 for a binary
 * model). `raw`, `proba` and `predict` give what scikit-learn's would, a missing value (NaN) going the
 * way the node learned.
 */
export class Forest {
  /** @param {any} info a model of roles.json @param {ArrayBuffer} buffer roles.bin */
  constructor(info, buffer) {
    this.names = info.names;
    this.classes = info.classes;
    this.labels = info.labels ?? null;
    this.baseline = Float64Array.from(info.baseline);
    this.k = info.k;
    this.meta = info.meta;
    this.trees = info.trees;
    this.nodes = info.nodes;
    const n = info.trees * info.nodes;
    this.num = new Float64Array(buffer, info.offset, n);
    const at = info.offset + 8 * n;
    this.feature = new Uint8Array(buffer, at, n);
    this.left = new Uint8Array(buffer, at + n, n);
    this.right = new Uint8Array(buffer, at + 2 * n, n);
    this.missingLeft = new Uint8Array(buffer, at + 3 * n, n);
  }

  /**
   * The raw scores of one row of features (in this model's column order): baseline plus the leaf
   * values of every tree, added as numpy adds them (64 trees at a time, the trees of a chunk summed
   * one after the other, then added to the score). @param {Float64Array} x
   */
  raw(x, chunk = 64) {
    const { k, nodes, num, feature, left, right, missingLeft } = this;
    const out = Float64Array.from(this.baseline);
    const part = new Float64Array(k);
    for (let t0 = 0; t0 < this.trees; t0 += chunk) {
      part.fill(0);
      const t1 = Math.min(this.trees, t0 + chunk);
      for (let t = t0; t < t1; t++) {
        const base = t * nodes;
        let i = base;
        for (let f = feature[i]; f !== 255; f = feature[i]) {
          const v = x[f];
          const goLeft = Number.isNaN(v) ? missingLeft[i] : v <= num[i];
          i = base + (goLeft ? left[i] : right[i]);
        }
        part[t % k] += num[i];
      }
      for (let c = 0; c < k; c++) out[c] += part[c];
    }
    return out;
  }

  /** @param {Float64Array} x */
  proba(x) {
    const raw = this.raw(x);
    if (this.k === 1) { // binary: the logistic of the single score, classes [0, 1]
      const p = 1 / (1 + Math.exp(-raw[0]));
      return Float64Array.of(1 - p, p);
    }
    let m = -Infinity;
    for (const v of raw) if (v > m) m = v;
    const e = raw.map((v) => Math.exp(v - m));
    const s = pairwiseSum(e);
    return e.map((v) => v / s);
  }

  /** @param {Float64Array} x */
  predict(x) { return this.classes[argmax(this.proba(x))]; }
}

/** np.argmax: the first maximum. @param {ArrayLike<number>} a */
function argmax(a) {
  let best = 0;
  for (let i = 1; i < a.length; i++) if (a[i] > a[best]) best = i;
  return best;
}

/**
 * The models of roles.json + roles.bin (web/tools/build.py) as a Map name -> Forest.
 * @param {any} info roles.json @param {ArrayBuffer} buffer roles.bin
 */
export function loadModels(info, buffer) {
  return new Map(Object.entries(info).map(([name, m]) => [name, new Forest(m, buffer)]));
}

/** The bundled models from web/models/ (fetch; BASE: the folder's URL). @param {string | URL} [base] */
export async function bundled(base = new URL('../../models/', import.meta.url)) {
  const [info, buffer] = await Promise.all([
    fetch(new URL('roles.json', base)).then((r) => r.json()),
    fetch(new URL('roles.bin', base)).then((r) => r.arrayBuffer()),
  ]);
  return loadModels(info, buffer);
}

/** What the models are, for a report ("models 0.1, 85 books"); null without a role model. @param {Map<string, Forest>} models */
export function describe(models) {
  const m = models.get('role');
  if (!m) return null;
  return `models ${m.meta.version ?? '?'}` + (m.meta.books ? `, ${m.meta.books} books` : '');
}

/**
 * Computes the features (PAGES, INK_OF, PREFETCH as for `features`) and attaches the predictions of
 * MODELS (role, note, heading, start, level) to every Line: role (the 13-class role's name), p_note,
 * p_head, p_start (probabilities), level (1-3; 0 when there is no level model). A missing model leaves
 * its attribute unset. Every line also gets `model`, the same predictions with the role's probability;
 * with DECIDE false only that. -> lines annotated.
 * @param {any[]} pages @param {(page: any) => Promise<import('./ink.js').Ink | null>} inkOf
 * @param {Map<string, Forest>} models @param {{ decide?: boolean, prefetch?: (page: any, ink: any) => any, cache?: import('./inkcache.js').InkCache | null }} [opts]
 *   CACHE keeps the ink's features, and the models' answers to each row of features, for the next build
 */
export async function annotate(pages, inkOf, models, { decide = true, prefetch, cache = null } = {}) {
  for (const m of models.values()) {
    const missing = m.names.filter((/** @type {string} */ n) => !NAMES.includes(n));
    if (missing.length) throw new Error(`a line-role model needs features the port does not compute: ${missing}`);
  }
  const { names, X, index } = await features(pages, inkOf, prefetch, cache);
  if (!index.length) return 0;
  const answers = cache ? cache.answers : null;
  for (const [name, attr] of MODELS) {
    const m = models.get(name);
    if (!m) {
      if (name === 'level') for (const [, l] of index) l.level = 0;
      continue;
    }
    const cols = m.names.map((/** @type {string} */ n) => names.indexOf(n));
    const xm = new Float64Array(cols.length);
    index.forEach(([, l], k) => {
      const row = X[k];
      for (let j = 0; j < cols.length; j++) xm[j] = row[cols[j]];
      let v, prob = null;
      const key = answers ? `${name}:${vectorKey(xm)}` : '', known = answers?.get(key);
      if (known) [v, prob] = known;
      else {
        if (name === 'role') { // its class and how sure it is, from one run of the forest
          const p = m.proba(xm), c = argmax(p);
          v = m.labels[m.classes[c]];
          prob = p[c];
        } else if (name === 'level') v = m.predict(xm);
        else v = m.proba(xm)[m.classes.indexOf(1)];
        answers?.set(key, [v, prob]);
      }
      if (decide) l[attr] = v;
      if (l.model == null) l.model = new Map();
      l.model.set(name, v);
      if (prob !== null) l.model.set('role_p', prob);
    });
  }
  return index.length;
}
