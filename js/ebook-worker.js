// The EPUB converter (ebook/), off the page's main thread: it keeps what it needs of every page read
// (its OCR records, its ink, its re-read note numbers) and builds the book from them on request,
// again after every change a person makes.
//
// Messages in:  { type: 'page', index, id, width, height, records, ink (zlib packbits), notenum }
//               { id, type: 'build', corrections?, marks?, labels?, meta? }  -> { id, view }
//               { id, type: 'preview', index }                               -> { id, html, href }
//               { id, type: 'epub', meta? }                                  -> { id, bytes }
//               { type: 'reply', rid, value | error }    (an answer to a 'need')
// Messages out: { type: 'need', rid, what: 'marks', index, jobs: [{key, box}] }   (footnote marks to read)
//               { type: 'need', rid, what: 'image', index, box, rotate, stamps }  (a picture of a page)
//               { id, type: 'progress', stage }
//
// The page image is not kept here: what needs it (a mark's digits, a picture) is asked of the page,
// which renders the page again.

import { load } from './ebook/source.js';
import { analyzeAll } from './ebook/layout.js';
import { bundled } from './ebook/roles.js';
import { refine } from './ebook/refine.js';
import { order } from './ebook/order.js';
import { build } from './ebook/structure.js';
import { collect } from './ebook/decisions.js';
import { write } from './ebook/epub.js';
import { embedded } from './ebook/fonts.js';
import { decompress, unpackInk } from './ebook/ink.js';
import { applyPages, labelsFor, load as loadCorrections, pageRows } from './ebook/corrections.js';
import { get, or } from './ebook/pydata.js';
import { InkCache } from './ebook/inkcache.js';

/** @typedef {{ index: number, id: string, width: number, height: number, records: any[], ink: Uint8Array, notenum: Record<string, string> }} Stored */

/** @type {Map<number, Stored>} */
const pages = new Map();
/** @type {Promise<any> | null} */
let roles = null;
/** @type {Promise<any> | null} */
let fonts = null;
/** What is read of each page's ink, kept from build to build. */
const kept = new InkCache();
/** The last build: its book and the files of its preview copy. @type {any} */
let last = null;

// ---- asking the page -----------------------------------------------------------------------------

let nextRid = 1;
/** @type {Map<number, { resolve: (v: any) => void, reject: (e: Error) => void }>} */
const asked = new Map();
/** @param {Record<string, any>} msg */
function need(msg) {
  const rid = nextRid++;
  return new Promise((resolve, reject) => {
    asked.set(rid, { resolve, reject });
    self.postMessage({ type: 'need', rid, ...msg });
  });
}

// ---- ink -----------------------------------------------------------------------------------------

/** The last pages' ink, unpacked (a build goes through the pages in order, reading each a few times). */
const inkCache = new Map();
/** @param {any} page */
async function inkOf(page) {
  if (inkCache.has(page.index)) {
    const ink = inkCache.get(page.index);
    inkCache.delete(page.index);
    inkCache.set(page.index, ink);
    return ink;
  }
  const s = pages.get(page.index);
  if (!s?.ink) return null;
  const ink = unpackInk(await decompress(s.ink), s.width, s.height);
  inkCache.set(page.index, ink);
  if (inkCache.size > 6) inkCache.delete(inkCache.keys().next().value);
  return ink;
}

/** Marks re-read on their own: kept for the session, as Python keeps them in markernum.json. @type {Map<string, string | null>} */
const markReads = new Map();
/** @param {any} page @param {{ key: string, box: number[] }[]} jobs */
async function readMarks(page, jobs) {
  const todo = jobs.filter((j) => !markReads.has(j.key));
  if (todo.length) {
    const got = await need({ what: 'marks', index: page.index, jobs: todo });
    for (const j of todo) markReads.set(j.key, got[j.key] ?? null);
  }
  return new Map(jobs.map((j) => [j.key, markReads.get(j.key) ?? null]));
}

// ---- building --------------------------------------------------------------------------------------

/** The stored pages as source.load takes them, in the book's order. */
function sources() {
  return [...pages.values()].sort((a, b) => a.index - b.index)
    .map(({ index, id, width, height, records }) => ({ index, id, width, height, records }));
}

/** A grey stand-in for a picture in the preview (the page shows the picture on the page image). */
const PLACEHOLDER = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGO4AwAA0gDRx2Mb6wAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));

/** @param {number} id @param {{ corrections?: any, marks?: any, labels?: any, meta?: any }} msg */
async function buildBook(id, msg) {
  const progress = (/** @type {string} */ stage) => self.postMessage({ id, type: 'progress', stage });
  roles ??= bundled(new URL('../models/', import.meta.url));
  const notenum = { version: 2, pages: Object.fromEntries([...pages.values()].filter((s) => s.notenum && Object.keys(s.notenum).length).map((s) => [String(s.index), s.notenum])) };
  const t0 = performance.now();
  progress('layout');
  const ps = load(sources(), { notenum });
  // the person's corrections: the pages they changed decide as given (convert.js's order)
  const corr = loadCorrections(msg.corrections ?? null);
  const byIndex = new Map(ps.map((p) => [p.index, p]));
  const reviewed = corr.pages.size ? labelsFor(corr, (pdf) => (byIndex.has(pdf) ? pageRows(byIndex.get(pdf)) : new Map())) : new Map();
  const layouts = await analyzeAll(ps, { inkOf, roles: await roles, reviewed, cache: kept });
  applyPages(layouts, reviewed);
  progress('refine');
  for (const L of layouts) await refine(L, inkOf, { readMarks, cache: kept });
  progress('structure');
  const ordered = order(layouts);
  const book = build(ordered, null, get(or(corr.book, new Map()), 'cover'));
  const decided = collect(layouts, book, ordered);
  progress('preview');
  fonts ??= embedded(async (f) => new Uint8Array(await (await fetch(new URL(`../fonts/${f}`, import.meta.url))).arrayBuffer()));
  /** @type {Map<string, any>} the preview's pictures, by file name: what the page is asked to cut for each */
  const pics = new Map();
  const files = await write(book, { title: msg.meta?.title || 'کتاب', ...(msg.meta ?? {}) }, {
    image: async (/** @type {any} */ L, /** @type {any} */ box, /** @type {number} */ rotate, /** @type {string} */ name) => {
      pics.set(`images/${name}.png`, { index: L.page.index, box, rotate, stamps: L.page.stamps ?? [] });
      return { bytes: PLACEHOLDER, type: 'image/png' };
    },
    fonts: await fonts, anchors: true, unzipped: true });
  last = { book, ordered, layouts, files, msg, pics };
  return { view: view(layouts, book, ordered, decided, files), seconds: (performance.now() - t0) / 1000 };
}

/** Map -> plain object, all the way down (the graph's dicts are Maps). @param {any} v @returns {any} */
function plain(v) {
  if (v instanceof Map) return Object.fromEntries([...v].map(([k, x]) => [k, plain(x)]));
  if (Array.isArray(v)) return v.map(plain);
  return v;
}

/** Give the first line of a page's note its number where the converter only supposed it. @param {Record<string, any>} lines @param {any[]} notes @param {number} pdf */
function implied(lines, notes, pdf) {
  for (const note of notes) {
    if (!note.num || note.how === 'endnote' || Object.values(lines).some((d) => d.r === 'note' && d.n === note.num)) continue;
    const start = letters(note.text).slice(0, 12);
    const at = Object.entries(lines).find(([row, d]) => d.r === 'note' && !d.n && start && letters(d.x ?? pages.get(pdf)?.records[Number(row)]?.text ?? '').startsWith(start));
    if (at) Object.assign(at[1], { n: note.num, implied: true });
  }
}

/**
 * What the page shows of the book: per PDF page its decisions (role etc. of every OCR row), its notes
 * and where they were linked; the book's chapters; its open issues.
 */
function view(layouts, book, ordered, decided, files) {
  /** @type {Map<any, number>} printed page key -> pdf page */
  const pdfOf = new Map(ordered.pages.map((/** @type {[any, any]} */ [L, n]) => [n, L.page.index]));
  const nOf = new Map(ordered.pages.map((/** @type {[any, any]} */ [L, n]) => [L.page.index, n]));
  const unlinked = new Set((book.report.get('unlinked_notes') ?? []).map((/** @type {any[]} */ [n, num]) => `${n}|${num}`));
  /** @type {Record<number, any[]>} */
  const notes = {};
  for (const ch of book.chapters) {
    for (const note of ch.notes) {
      const pdf = pdfOf.get(note.page);
      if (pdf === undefined) continue;
      const how = note.id.startsWith('e') ? 'endnote' : unlinked.has(`${note.page}|${note.num}`) ? 'unlinked' : 'linked';
      (notes[pdf] ??= []).push({ num: note.num, text: note.text, how, id: note.id });
    }
  }
  /** @type {Record<number, string>} pdf page -> chapter file holding its anchor */
  const hrefs = {};
  for (const [path, bytes] of files) {
    if (!path.startsWith('text/')) continue;
    const text = new TextDecoder().decode(bytes);
    for (const m of text.matchAll(/id="pdf-(\d+)"/g)) hrefs[Number(m[1])] ??= path;
  }
  /** @type {Record<number, any[]>} where markers stand: {num (null: a marker without its note), before: the text before it} */
  const marks = {};
  for (const [n, num, before] of book.links ?? []) {
    const pdf = pdfOf.get(n);
    if (pdf !== undefined) (marks[pdf] ??= []).push({ num, before });
  }
  for (const [n, mark, context] of book.report.get('stray_markers') ?? []) {
    const pdf = pdfOf.get(n);
    const at = context.indexOf(mark);
    if (pdf !== undefined) (marks[pdf] ??= []).push({ num: null, mark, before: at > 0 ? context.slice(0, at) : context });
  }
  const out = {};
  for (const [pdf, d] of decided) {
    const L = layouts.find((/** @type {any} */ x) => x.page.index === pdf);
    // the pictures: on a text page their boxes, on a picture page its crop and turn
    const figs = (L?.regions ?? []).filter((/** @type {any} */ r) => r.kind === 'figure');
    const figures = figs.map((/** @type {any} */ r) => r.bbox.map(Math.round));
    const rowsOfLine = (/** @type {any} */ l) => [l.row, ...(l.parts ?? []).map((/** @type {any} */ q) => q.row)].filter((r) => r >= 0);
    const captions = figs.map((/** @type {any} */ r) => [...new Set((r.caption ?? []).flatMap(rowsOfLine))]);
    const tables = (L?.regions ?? []).filter((/** @type {any} */ r) => r.kind === 'table').map((/** @type {any} */ r) => r.bbox.map(Math.round));
    const crop = L?.kind === 'figure' && L.crop ? L.crop.map(Math.round) : null;
    const shown = plain(d);
    implied(shown.lines, notes[pdf] ?? [], pdf);
    out[pdf] = { ...shown, notes: notes[pdf] ?? [], marks: marks[pdf] ?? [], href: hrefs[pdf] ?? null, front: false, stamps: L?.page.stamps ?? [],
      figures, captions, tables, crop, rotate: L?.rotate ?? 0 };
  }
  const chapters = book.chapters.map((/** @type {any} */ ch) => ({ kind: ch.kind, title: ch.title ?? '', pdf: pdfOf.get(ch.page) ?? null }));
  return { pages: out, chapters, toc: contents(files, out, nOf, book), issues: issues(book, ordered, pdfOf, nOf, notes, out) };
}

/** Letters and digits of a title, for matching it with a line. @param {string} t */
const letters = (t) => (t || '').replace(/<[^>]*>/g, '').replace(/[^\p{L}\p{N}]+/gu, '');

/** How alike two titles are: the share of letter pairs they have in common (Dice). @param {string} a @param {string} b */
function alike(a, b) {
  a = letters(a); b = letters(b);
  if (!a || !b) return 0;
  if (a.includes(b) || b.includes(a)) return Math.min(a.length, b.length) / Math.max(a.length, b.length) * 0.5 + 0.5;
  const pairs = (/** @type {string} */ t) => { const m = new Map(); for (let i = 0; i + 1 < t.length; i++) { const k = t.slice(i, i + 2); m.set(k, (m.get(k) ?? 0) + 1); } return m; };
  const pa = pairs(a), pb = pairs(b);
  let both = 0;
  for (const [k, n] of pa) both += Math.min(n, pb.get(k) ?? 0);
  return (2 * both) / Math.max(1, a.length - 1 + b.length - 1);
}

/**
 * The EPUB's table of contents as the reader will see it (its nav.xhtml): every entry with its depth (0: a part or
 * chapter, 1: under it), the PDF page it starts on and the heading lines of that page that make its title.
 * @param {Map<string, Uint8Array>} files @param {Record<number, any>} pagesView @param {Map<number, any>} nOf @param {any} book
 */
function contents(files, pagesView, nOf, book) {
  const dec = new TextDecoder();
  const nav = files.get('nav.xhtml');
  if (!nav) return [];
  const html = dec.decode(nav);
  const toc = html.slice(html.indexOf('<nav epub:type="toc"'), html.indexOf('</nav>'));
  /** @type {Map<string, string>} */
  const texts = new Map();
  const textOf = (/** @type {string} */ path) => { if (!texts.has(path)) texts.set(path, dec.decode(files.get(path) ?? new Uint8Array())); return texts.get(path) ?? ''; };
  /** The PDF page where an anchor of a chapter file stands: the last page anchor before it, else the first after. @param {string} href */
  const pdfAt = (href) => {
    const [path, id] = href.split('#');
    const text = textOf(path);
    const at = id ? text.indexOf(`id="${id}"`) : text.indexOf('<body');
    let pdf = null;
    for (const m of text.matchAll(/id="pdf-(\d+)"/g)) {
      if (m.index > at && pdf !== null) break;
      pdf = Number(m[1]);
      if (m.index > at) break;
    }
    return pdf;
  };
  const out = [];
  let depth = -1;
  for (const m of toc.matchAll(/<ol>|<\/ol>|<li><a href="([^"]+)">([^]*?)<\/a>|<li><span>([^]*?)<\/span>/g)) {
    if (m[0] === '<ol>') { depth++; continue; }
    if (m[0] === '</ol>') { depth--; continue; }
    const title = (m[2] ?? m[3] ?? '').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
    const href = m[1] ?? null;
    let pdf = href ? pdfAt(href) : null;
    if (pdf === null && !href) { // a part without a page of its own: its first chapter's page, found below
      out.push({ title, depth: Math.max(0, depth), pdf: null, n: null, rows: [], level: 0, part: true });
      continue;
    }
    // the heading lines that make the title, on its page or the next
    /** @type {number[]} */
    let rows = [];
    let level = 0;
    for (const p of [pdf, pdf === null ? null : pdf + 1]) {
      const v = p === null ? null : pagesView[p];
      if (!v) continue;
      const stored = pages.get(p);
      let best = 0;
      for (const [row, d] of Object.entries(v.lines ?? {})) {
        if (!['heading', 'part'].includes(d.r)) continue;
        const text = d.x || stored?.records[Number(row)]?.text || '';
        const score = alike(text, title);
        if (score > 0.45) { rows.push(Number(row)); best = Math.max(best, score); level = level || d.l || 1; }
      }
      if (rows.length) { pdf = p; break; }
    }
    out.push({ title, depth: Math.max(0, depth), pdf, n: pdf === null ? null : nOf.get(pdf) ?? null, rows, level, part: false });
  }
  // a part's page: its first entry's
  out.forEach((e, k) => { if (e.part && e.pdf === null) { const next = out.slice(k + 1).find((x) => x.pdf !== null); if (next) { e.pdf = next.pdf; e.n = next.n; } } });
  return out;
}

/** OCR row ROW of PDF page PDF. @param {number} pdf @param {number} row */
function lineOf(pdf, row) {
  const page = pages.get(pdf), rec = page?.records[row];
  return rec ? { bbox: rec.bbox, text: rec.text, page } : null;
}

const norm = (/** @type {string} */ t) => (t || '').replace(/[^\p{L}\p{N}_]+/gu, '');

/**
 * The book's open issues that change the EPUB, most serious first: notes without a marker, markers
 * without a note, gaps in a page's note numbers, contents entries no heading matches, pages left out.
 * (Uncertain text is not listed: the page underlines it.)
 */
function issues(book, ordered, pdfOf, nOf, notes, pagesView) {
  /** @type {any[]} */
  const out = [];
  const report = book.report;
  const took = new Map(ordered.duplicates.map((/** @type {any[]} */ [d, k, n]) => [d, [k, n]]));
  for (const [pdf, v] of Object.entries(pagesView)) {
    const p = Number(pdf);
    if (nOf.has(p)) continue;
    const lines = Object.values(v.lines ?? {});
    if (!lines.length) continue;
    out.push({ id: `left:${p}`, kind: 'left', group: 'pages', pdf: p, text: '', detail: { took: took.get(p) ?? null } });
  }
  for (const [n, num, text] of report.get('unlinked_notes') ?? []) {
    const pdf = pdfOf.get(n);
    if (pdf !== undefined) out.push({ id: `note:${pdf}:${num}`, kind: 'note', group: 'notes', pdf, text, detail: { num } });
  }
  for (const [n, mark, context] of report.get('stray_markers') ?? []) {
    const pdf = pdfOf.get(n);
    if (pdf !== undefined) out.push({ id: `marker:${pdf}:${norm(context).slice(0, 30)}`, kind: 'marker', group: 'notes', pdf, text: context, detail: { mark } });
  }
  for (const [pdf, list] of Object.entries(notes)) {
    const nums = list.filter((x) => x.num && x.how !== 'endnote').map((x) => x.num).sort((a, b) => a - b);
    const gaps = [];
    for (let k = nums[0]; nums.length && k < nums[nums.length - 1]; k++) if (!nums.includes(k)) gaps.push(k);
    if (gaps.length) out.push({ id: `numbering:${pdf}`, kind: 'numbering', group: 'notes', pdf: Number(pdf), text: '', detail: { missing: gaps } });
  }
  for (const e of report.get('toc_unmatched') ?? []) {
    out.push({ id: `contents:${norm(e.title).slice(0, 40)}`, kind: 'contents', group: 'chapters', pdf: pdfOf.get(e.page) ?? null, text: e.title, detail: { page: e.page, level: e.level } });
  }
  // lines of the text's width the converter left out because they were read badly: text lost without a word
  for (const [pdf, v] of Object.entries(pagesView)) {
    if (!nOf.has(Number(pdf)) || v.kind !== 'text') continue;
    for (const [row, d] of Object.entries(v.lines ?? {})) {
      const l = d.r === 'noise' ? lineOf(Number(pdf), Number(row)) : null;
      if (l && l.bbox[2] - l.bbox[0] > 0.45 * l.page.width && l.text.trim().split(/\s+/).length >= 3) {
        out.push({ id: `dropped:${pdf}:${row}`, kind: 'dropped', group: 'lines', pdf: Number(pdf), text: l.text, detail: { row: Number(row) } });
      }
    }
  }
  const order = ['lines', 'notes', 'chapters', 'pages'];
  out.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || (a.pdf ?? 0) - (b.pdf ?? 0));
  return out;
}

/** The preview copy's chapter holding PDF page INDEX, with its style sheet inlined. @param {number} index */
function preview(index) {
  if (!last) return { html: null, href: null };
  const dec = new TextDecoder();
  let href = null;
  for (const [path, bytes] of last.files) {
    if (path.startsWith('text/') && dec.decode(bytes).includes(`id="pdf-${index}"`)) { href = path; break; }
  }
  if (!href) return { html: null, href: null };
  const css = dec.decode(last.files.get('style.css')).replace(/@font-face[^}]*}/g, '');
  // pictures are not cut for the preview: a grey box stands for each (the page image shows it)
  const box = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240"><rect width="400" height="240" fill="#e5e7eb"/><text x="200" y="128" font-size="22" text-anchor="middle" fill="#6b7280">تصویر</text></svg>');
  const html = dec.decode(last.files.get(href)).replace(/<link[^>]*stylesheet[^>]*>/, `<style>${css}</style>`)
    .replace(/(<img\b[^>]*\bsrc=")\.\.\/([^"]*)"/g, (_, head, path) => { // the page cuts the real picture in afterwards
      const pic = last.pics?.get(path);
      return `${head}${box}"${pic ? ` data-pic="${JSON.stringify(pic).replace(/"/g, '&quot;')}"` : ''}`;
    });
  return { html, href };
}

/** The EPUB itself, with its pictures cut from the page images. @param {any} meta */
async function epub(meta) {
  if (!last) throw new Error('no book built yet');
  const layouts = new Map(last.layouts.map((/** @type {any} */ L) => [L, L.page.index]));
  return write(last.book, { title: 'کتاب', ...(meta ?? last.msg.meta ?? {}) }, {
    fonts: await fonts,
    image: async (L, box, rotate) => need({ what: 'image', index: layouts.get(L) ?? L.page.index, box, rotate, stamps: L.page.stamps }),
  });
}

// ---- messages ------------------------------------------------------------------------------------

let queue = Promise.resolve();
self.onmessage = (/** @type {MessageEvent} */ event) => {
  const msg = event.data;
  if (msg.type === 'reply') {
    const a = asked.get(msg.rid);
    asked.delete(msg.rid);
    if (msg.error) a?.reject(new Error(msg.error)); else a?.resolve(msg.value);
    return;
  }
  if (msg.type === 'preview') { // from the last build at once: not behind a build under way
    self.postMessage({ id: msg.id, ...preview(msg.index) });
    return;
  }
  if (msg.type === 'reset') { // another book: none of this one's pages
    pages.clear();
    kept.forget();
    inkCache.clear();
    last = null;
    return;
  }
  if (msg.type === 'page') {
    if (pages.has(msg.index)) kept.forget(pages.get(msg.index)); // read again: its ink may differ
    pages.set(msg.index, msg);
    inkCache.delete(msg.index);
    return;
  }
  queue = queue.then(async () => {
    try {
      const result = msg.type === 'build' ? await buildBook(msg.id, msg)
        : msg.type === 'preview' ? preview(msg.index)
          : msg.type === 'epub' ? { bytes: await epub(msg.meta) } : {};
      self.postMessage({ id: msg.id, ...result });
    } catch (e) {
      console.error(e);
      self.postMessage({ id: msg.id, error: String(e instanceof Error ? e.message : e) });
    }
  });
};
