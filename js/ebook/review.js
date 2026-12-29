// A person's corrections of a book, as the page makes them (the editing half of
// parisaocr/ebook/corrections.py): the same review.json data, so a book corrected here converts the
// same in Python.
//
// A page the person changed is kept whole, as page labels: the converter's decision for every OCR
// line when the person first changed the page, with the person's changes on top (their fields
// listed per line in "h"). Book-level corrections sit beside the pages; every change is logged (the
// page as it was before), so it can be undone.
//
// The data outlives the version of the page that wrote it, so:
// - a new kind of correction is a new field; a field is never given another meaning. VERSION goes up only if an
//   older page would spoil the data, and a page does not write data of a higher version than its own.
// - fields this version does not know are kept as they are.
// - a page's corrections name the size of the page image they were made on ("size") and are moved to the page as it
//   is read now (`fit`); those whose line is not found are kept in "unfound".
// - test/edits/ holds data as every version wrote it: test/edits.mjs reads it all. Add a file with every new field.

export const VERSION = 1;
export const LINE_FIELDS = ['r', 'l', 'n', 'p', 'm', 'a', 'x', 't']; // role, level, note number, paragraph start,
//   markers, marker words, corrected text, heading text as printed
// captions (the port's own): for each of `figures`, the OCR rows of its caption's lines (null: not decided)
// untables (the port's own): boxes of tables the converter found that are not tables
// blocks (the port's own): boxes drawn round the parts of the page in the order they are read (columns)
// added (the port's own): records, as the OCR gives them, of lines it missed and the person had read; they are
//   rows of the page after its own
export const PAGE_FIELDS = ['type', 'pn', 'crop', 'rotate', 'tables', 'figures', 'captions', 'untables', 'keep', 'blocks', 'added'];
export const MISSING_FIELDS = ['r', 'l', 'n', 'p', 'm', 'a', 't', 'before', 'after'];
const HISTORY = 300;
const KNOWN_ITEM = ['i', 'b', 'o', 'h', 'was', ...LINE_FIELDS], KNOWN_PAGE = ['page', 'lines', 'missing', 'toc', 'h'];

export const clone = (/** @type {any} */ v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export function empty() {
  return { version: VERSION, pages: {}, book: {}, ignored: [], history: [] };
}

/** Whether a person changed anything on PAGE. @param {any} page */
export function human(page) {
  return Boolean(page.h?.length) || (page.lines ?? []).some((/** @type {any} */ it) => it.h?.length);
}

/** @param {number[]} a @param {number[]} b */
function iou(a, b) {
  const x0 = Math.max(a[0], b[0]), y0 = Math.max(a[1], b[1]), x1 = Math.min(a[2], b[2]), y1 = Math.min(a[3], b[3]);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
  return union > 0 ? inter / union : 0;
}

/** {row now: item} for a page's stored line items, found again among ROWS. @param {any[]} items @param {Record<number, any>} rows */
function match(items, rows) {
  /** @type {Record<number, any>} */
  const out = {};
  for (const it of items) {
    const row = it.i, b = it.b;
    if (row in rows && !(row in out) && (b == null || iou(b, rows[row].bbox) >= 0.6)) { out[row] = it; continue; }
    if (!b) continue;
    let best = null, bv = -1;
    for (const r of Object.keys(rows)) { const v = iou(b, rows[Number(r)].bbox); if (v > bv) { bv = v; best = Number(r); } }
    if (best !== null && !(best in out) && bv >= 0.5) out[best] = it;
  }
  return out;
}

/**
 * A page's labels from the converter's decisions (corrections.snapshot): DECIDED as the build's view
 * gives a page ({lines: {row: decision}, type, n, missing, toc}), ROWS the page's OCR rows ({row: {bbox, text}}).
 * @param {any} decided @param {Record<number, any>} rows
 */
export function snapshot(decided, rows) {
  const lines = [];
  for (const r of Object.keys(rows).map(Number).sort((a, b) => a - b)) {
    const d = { ...(decided.lines?.[r] ?? { r: 'noise' }) };
    /** @type {Record<string, any>} */
    const item = { i: r, r: d.r ?? 'noise' };
    for (const k of ['l', 'n', 'p', 'm', 'a', 't']) {
      const v = d[k];
      const set = !(v == null || v === 0 || v === false || v === '' || (Array.isArray(v) && !v.length));
      if (set || (k === 'p' && 'p' in d)) item[k] = v;
    }
    item.b = rows[r].bbox.map((/** @type {number} */ v) => Math.trunc(v));
    item.o = rows[r].text;
    item.h = [];
    lines.push(item);
  }
  /** @type {Record<string, any>} */
  const page = { type: decided.type ?? 'text' };
  if (decided.n != null && decided.n >= 1) page.pn = String(decided.n);
  return { page, lines, missing: [...(decided.missing ?? [])], toc: [...(decided.toc ?? [])], h: [] };
}

/** The page as the converter reads it now, with what the person changed on it on top. @param {any} stored @param {any} decided @param {Record<number, any>} rows */
function current(stored, decided, rows) {
  const page = snapshot(decided, rows);
  if (!stored) return page;
  const items = (stored.lines ?? []).filter((/** @type {any} */ it) => it.h?.length);
  const mine = match(items, rows);
  for (const it of page.lines) {
    const old = mine[it.i];
    if (!old) continue;
    for (const k of Object.keys(old)) if (!KNOWN_ITEM.includes(k)) it[k] = clone(old[k]);
    for (const k of old.h) {
      if (k in old) it[k] = clone(old[k]);
      else delete it[k];
    }
    it.h = [...old.h];
    if (old.was) it.was = { ...old.was };
  }
  for (const k of Object.keys(stored)) if (!KNOWN_PAGE.includes(k)) page[k] = clone(stored[k]);
  const found = new Set(Object.values(mine)), lost = items.filter((/** @type {any} */ it) => !found.has(it));
  if (lost.length) page.unfound = [...(page.unfound ?? []), ...clone(lost)];
  const ph = [...(stored.h ?? [])];
  for (const k of ph) {
    if (k === 'missing' || k === 'toc') page[k] = clone(stored[k] ?? []);
    else if (k in (stored.page ?? {})) page.page[k] = clone(stored.page[k]);
  }
  page.h = ph;
  return page;
}

/** @param {any} data @param {any} entry */
function log(data, entry) {
  entry.when = new Date().toISOString().slice(0, 19);
  data.history.push(entry);
  data.history.splice(0, Math.max(0, data.history.length - HISTORY));
}

/**
 * Apply EDITS to page PDF (corrections.edit_page): {lines: {row: {field: value | null}}, page: {field:
 * value | null}, missing?: [...], toc?: [...]}; null takes the person's change back. SIZE: the page image's [width,
 * height]. -> the page's labels.
 * @param {any} data @param {number} pdf @param {any} decided @param {Record<number, any>} rows @param {any} edits @param {number[]} [size]
 */
export function editPage(data, pdf, decided, rows, edits, size) {
  const before = clone(data.pages[pdf]) ?? null;
  const page = current(data.pages[pdf], decided, rows);
  const byRow = Object.fromEntries(page.lines.map((/** @type {any} */ it) => [it.i, it]));
  const base = Object.fromEntries(snapshot(decided, rows).lines.map((it) => [it.i, it]));
  for (const [rowKey, fields] of Object.entries(edits.lines ?? {})) {
    const row = Number(rowKey), it = byRow[row];
    if (!it) continue;
    for (const [k, v] of Object.entries(/** @type {Record<string, any>} */ (fields))) {
      if (!LINE_FIELDS.includes(k)) continue;
      const h = new Set(it.h ?? []);
      const was = { ...(it.was ?? {}) };
      if (v == null || (k === 'x' && v === it.o)) { // back to the converter's reading
        if (k in (base[row] ?? {})) it[k] = clone(base[row][k]); else delete it[k];
        h.delete(k);
        delete was[k];
      } else {
        if (!h.has(k)) was[k] = it[k] ?? null;
        it[k] = clone(v);
        h.add(k);
      }
      it.h = [...h].sort();
      if (Object.keys(was).length) it.was = was; else delete it.was;
    }
  }
  const ph = new Set(page.h ?? []);
  for (const [k, v] of Object.entries(edits.page ?? {})) {
    if (!PAGE_FIELDS.includes(k)) continue;
    if (v == null) { delete page.page[k]; ph.delete(k); } else { page.page[k] = clone(v); ph.add(k); }
  }
  if (edits.missing != null) {
    page.missing = edits.missing.filter((/** @type {any} */ m) => m && String(m.t ?? '').trim())
      .map((/** @type {any} */ m) => Object.fromEntries(MISSING_FIELDS.filter((k) => k in m).map((k) => [k, m[k]])));
    ph.add('missing');
  }
  if (edits.toc != null) { page.toc = edits.toc; ph.add('toc'); }
  page.h = [...ph].sort();
  page.reviewed = true;
  if (size) page.size = [...size];
  data.pages[pdf] = page;
  log(data, { pdf, before });
  return page;
}

/** The page back to the converter's own decisions. @param {any} data @param {number} pdf */
export function revertPage(data, pdf) {
  if (pdf in data.pages) {
    log(data, { pdf, before: clone(data.pages[pdf]) });
    delete data.pages[pdf];
  }
}

/** Book-level corrections: {meta: {field: value | null}, cover: pdf page | null}. @param {any} data @param {any} edits */
export function editBook(data, edits) {
  const before = clone(data.book);
  const meta = (data.book.meta ??= {});
  for (const [k, v] of Object.entries(edits.meta ?? {})) {
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) delete meta[k]; else meta[k] = v;
  }
  if ('cover' in edits) {
    if (edits.cover == null) delete data.book.cover; else data.book.cover = Number(edits.cover);
  }
  log(data, { book: before });
}

/** Take the last change back. -> what it was about, or null. @param {any} data */
export function undo(data) {
  const entry = data.history.pop();
  if (!entry) return null;
  if ('pdf' in entry) {
    if (entry.before == null) delete data.pages[entry.pdf]; else data.pages[entry.pdf] = entry.before;
  } else if ('book' in entry) data.book = entry.book;
  return entry;
}

/** The page's labels as they stand (the converter's, with the person's on top). @param {any} data @param {number} pdf @param {any} decided @param {Record<number, any>} rows */
export function pageLabels(data, pdf, decided, rows) {
  return current(data.pages[pdf], decided, rows);
}

/** @param {number[]} b @param {number} sx @param {number} sy */
const scaleBox = (b, sx, sy) => [b[0] * sx, b[1] * sy, b[2] * sx, b[3] * sy].map(Math.round);
/** V with every box in it (its "bbox" fields) scaled. @param {any} v @param {number} sx @param {number} sy @returns {any} */
function scaleAll(v, sx, sy) {
  if (Array.isArray(v)) return v.map((x) => scaleAll(x, sx, sy));
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'bbox' && Array.isArray(x) ? scaleBox(x, sx, sy) : scaleAll(x, sx, sy)]));
}
/** @param {string} t */
const letters = (t) => String(t ?? '').replace(/[\s\u200c]+/g, '');

/**
 * The size of the page image corrections without a "size" (made before 2026-12-23) belong to: this one, or the one
 * at the page's other resolution (300 and 200 dpi), whichever more of their lines are found on.
 * @param {any[]} items @param {number[]} size @param {any[]} rows
 */
function sizeOf(items, size, rows) {
  const boxes = items.filter((it) => it.b).map((it) => it.b);
  const hits = (/** @type {number} */ s) => boxes.filter((b) => rows.some((r) => iou(scaleBox(b, s, s), r.bbox) >= 0.5)).length;
  let best = 1, most = hits(1);
  if (most < boxes.length / 2) for (const s of [2 / 3, 3 / 2]) { const n = hits(s); if (n > most) { best = s; most = n; } }
  return best === 1 ? size : size.map((v) => v / best);
}

/**
 * A page's corrections moved to the page as it is read now: SIZE its image's [width, height], RECORDS the reader's rows
 * ({bbox, text}), without the lines the person added. Boxes are scaled, and every changed line and what goes by row
 * numbers (captions, added lines, marks of place) is given the row its line has now. A changed line not found is kept in "unfound".
 * -> null if they fit as they are, else {page, rows: {row before: row now}}. STORED is not changed.
 * @param {any} stored @param {number[]} size @param {any[]} records
 */
export function fit(stored, size, records) {
  const lines = stored.lines ?? [], oldAdded = stored.page?.added ?? [];
  const at = (/** @type {any} */ it, /** @type {any[]} */ rows) => rows[it.i] && String(rows[it.i].text ?? '').trim() && (!it.b || iou(it.b, rows[it.i].bbox) >= 0.6);
  const now = [...records, ...oldAdded];
  const sized = !stored.size || (stored.size[0] === size[0] && stored.size[1] === size[1]);
  if (sized && lines.every((/** @type {any} */ it) => at(it, now))) return null;

  const from = stored.size ?? sizeOf(lines, size, now), sx = size[0] / from[0], sy = size[1] / from[1];
  const page = clone(stored);
  page.size = [...size];
  page.page ??= {};
  const items = [...page.lines ?? [], ...page.unfound ?? []].map((it, k) => ({ ...it, b: it.b && scaleBox(it.b, sx, sy), back: k >= (page.lines ?? []).length }));
  for (const k of ['figures', 'untables', 'blocks']) if (Array.isArray(page.page[k])) page.page[k] = page.page[k].map((/** @type {number[]} */ b) => scaleBox(b, sx, sy));
  if (Array.isArray(page.page.crop)) page.page.crop = scaleBox(page.page.crop, sx, sy);
  if (oldAdded.length) { // a line added by hand that the reader finds by itself now is not there twice
    page.page.added = scaleAll(oldAdded, sx, sy).filter((/** @type {any} */ a) => !records.some((r) => r.text.trim() && iou(a.bbox, r.bbox) >= 0.5));
  }
  const rows = [...records, ...page.page.added ?? []];

  // the best pairs first, whatever their order: by place, or a little less so if the text is the same
  const pairs = [];
  items.forEach((it, k) => {
    rows.forEach((r, row) => {
      if (!String(r.text ?? '').trim()) return;
      const v = it.b ? iou(it.b, r.bbox) : it.i === row ? 1 : 0;
      const alike = v > 0.25 && letters(it.o).length > 3 && letters(it.o) === letters(r.text);
      if (v >= 0.5 || alike) pairs.push({ k, row, v: v + (alike ? 1 : 0) });
    });
  });
  pairs.sort((a, b) => b.v - a.v);
  /** @type {Map<number, number>} */
  const rowOf = new Map();
  const taken = new Set();
  for (const { k, row } of pairs) if (!rowOf.has(k) && !taken.has(row)) { rowOf.set(k, row); taken.add(row); }

  /** @type {Record<number, number>} */
  const moved = {};
  const kept = [], unfound = [];
  items.forEach(({ back, ...it }, k) => {
    const row = rowOf.get(k);
    if (row !== undefined) {
      if (!back) moved[it.i] = row;
      kept.push({ ...it, i: row, b: rows[row].bbox.map(Math.trunc), o: rows[row].text });
    } else if (it.h?.length) unfound.push(it);
  });
  page.lines = kept.sort((a, b) => a.i - b.i);
  if (unfound.length) page.unfound = unfound; else delete page.unfound;
  if (Array.isArray(page.page.captions)) page.page.captions = page.page.captions.map((/** @type {any} */ c) => (Array.isArray(c) ? c.map((r) => moved[r]).filter((r) => r !== undefined) : c));
  for (const m of page.missing ?? []) for (const k of ['before', 'after']) if (m[k] != null) m[k] = moved[m[k]] ?? null;
  return { page, rows: moved };
}

/** DATA read from somewhere, whole enough to use. Throws if it is not corrections. @param {any} data */
export function checked(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !data.pages || typeof data.pages !== 'object' || Array.isArray(data.pages)) throw new Error('این فایل، فایل اصلاحات نیست');
  const out = { ...empty(), ...data };
  if (!Array.isArray(out.history)) out.history = [];
  if (!Array.isArray(out.ignored)) out.ignored = [];
  if (!out.book || typeof out.book !== 'object') out.book = {};
  return out;
}

/** Whether a later version of the page wrote DATA, in a way this one would spoil. @param {any} data */
export const newer = (data) => Number(data?.version ?? 1) > VERSION;

/**
 * How much of DATA's lines are this book's: {same, all} over the pages at hand. TEXTS_OF(pdf) -> the texts of a page's
 * rows, or null if it is not read. @param {any} data @param {(pdf: number) => string[] | null} textsOf
 */
export function likeness(data, textsOf) {
  let same = 0, all = 0;
  for (const [pdf, page] of Object.entries(data.pages)) {
    const texts = textsOf(Number(pdf));
    if (!texts) continue;
    const have = new Set(texts.map(letters));
    for (const it of /** @type {any} */ (page).lines ?? []) if (letters(it.o).length > 5) { all++; if (have.has(letters(it.o))) same++; }
  }
  return { same, all };
}
