// "Book" mode: the pages read so far, made into an EPUB (ebook-worker.js) and shown as the converter
// sees them, for a person to correct.
//
// - On the page image every line has its role's colour; footnotes are tied to their markers in the
//   text by a line, and a note without one (or a marker without its note) shows red.
// - A click on a line opens its editor beside it: role (one key each), heading level, paragraph
//   start, note number, the text as it should read. Several lines: shift-click, or drag across.
// - Beside the page: the page as it reads in the EPUB, and its notes; a note without a marker is tied
//   by clicking it and then the word the marker follows.
// - The open issues are only those that change the book (notes and markers that do not meet, gaps in
//   a page's note numbers, contents entries no chapter matches, pages left out), counted by kind,
//   gone through with "next".
// Every change is kept (corrections in review.json's form, in the browser's storage) and the book is
// built again a moment later.

import * as review from './ebook/review.js';
import * as shelf from './edits.js';
import { markNumber } from './ebook/notenum.js';
import { latinKey } from './ux.js';

const $ = (/** @type {string} */ sel) => /** @type {HTMLElement} */ (document.querySelector(sel));
const SVG = 'http://www.w3.org/2000/svg';
const fa = new Intl.NumberFormat('fa-IR');

export const ROLES = /** @type {const} */ ([
  ['body', 'متن', 'b'], ['heading', 'عنوان', 'h'], ['note', 'پانویس', 'f'], ['verse', 'شعر', 'v'], ['quote', 'نقل‌قول', 'q'],
  ['caption', 'زیرنویس تصویر', 'c'], ['epigraph', 'سرلوحه', 'i'], ['byline', 'نام نویسنده', 'y'], ['reference', 'منبع', 'r'],
  ['endnote', 'یادداشت پایانی', 'e'], ['header', 'سرصفحه', 'k'], ['pagenum', 'شماره‌ی صفحه', 'j'], ['noise', 'حذف', 'x'],
  ['contents', 'فهرست', 'o'], ['table', 'جدول', 't'], ['figure', 'تصویر', 'g'], ['other', 'دیگر', '.'],
]);
const ROLE_NAME = Object.fromEntries(ROLES.map(([r, n]) => [r, n]));
const ROLE_OF_KEY = Object.fromEntries(ROLES.map(([r, , k]) => [k, r]));
const COMMON = ['body', 'heading', 'note', 'caption', 'verse', 'quote', 'noise']; // the roles shown at once in the menu
const PARA_ROLES = ['body', 'quote', 'reference', 'verse', 'other'];
export const PAGE_TYPES = [['text', 'متن'], ['opening', 'آغاز فصل'], ['part', 'آغاز بخش'], ['contents', 'فهرست'], ['cover', 'جلد'],
  ['title', 'صفحه‌ی عنوان'], ['imprint', 'شناسنامه'], ['dedication', 'تقدیم'], ['epigraph', 'سرلوحه'], ['endnotes', 'یادداشت‌های پایانی'],
  ['bibliography', 'کتاب‌نامه'], ['index', 'نمایه'], ['figure', 'تصویر'], ['table', 'جدول'], ['ad', 'آگهی'], ['blank', 'سفید'], ['other', 'دیگر']];
const GROUPS = { lines: 'خط‌های جامانده', notes: 'پانویس‌ها', chapters: 'فصل‌ها', pages: 'صفحه‌ها' };
const KIND_TEXT = /** @type {Record<string, (x: any) => string>} */ ({
  note: (x) => `پانویس ${fa.format(x.detail.num)} نشانه‌ای در متن ندارد`,
  marker: (x) => `نشانه‌ی «${x.detail.mark}» در متن پانویسی ندارد`,
  numbering: (x) => `شماره‌ی پانویس ${x.detail.missing.map((/** @type {number} */ k) => fa.format(k)).join('، ')} در این صفحه نیست`,
  contents: (x) => `«${x.text}» در فهرست هست ولی فصلی با این عنوان پیدا نشد`,
  unfound: (/** @type {any} */ x) => `این خط را پیش‌تر اصلاح کرده بودید، ولی پس از خواندن دوباره‌ی صفحه پیدا نشد؛ اگر لازم است دوباره اصلاحش کنید: «${x.text}»`,
  dropped: () => 'این خط بد خوانده شده و از کتاب جا مانده: متنش را درست کنید و «متن کتاب است» را بزنید',
  left: (x) => (x.detail.took ? `این صفحه در کتاب نیامده، چون نسخه‌ی دوم صفحه‌ی ${fa.format(x.detail.took[0])} دانسته شد` : 'این صفحه در کتاب نیامده'),
});

/**
 * @typedef {{
 *   docs: any[], current: () => any, show: (p: any) => void, pageImage: (p: any) => Promise<ImageData>,
 *   ocr: (msg: any, transfer?: Transferable[]) => Promise<any>, status: (text: string, error?: boolean) => void,
 * }} Host
 */

/** @type {Host} */
let host;
const worker = new Worker(new URL('./ebook-worker.js', import.meta.url), { type: 'module' });
let nextId = 1;
/** @type {Map<number, { resolve: (v: any) => void, reject: (e: Error) => void, progress?: (s: string) => void }>} */
const pending = new Map();

const S = {
  on: false,
  /** @type {any} */ view: null, // the last build's view (ebook-worker.js `view`)
  corrections: review.empty(),
  key: '', // the name the corrections are kept by (edits.js)
  /** @type {Promise<void> | null} */ loading: null, // they are being fetched
  /** How they are kept. rev: the revision last read or written; dirty: changes not written yet; blocked: why nothing is
   * written over them; aside: the time of the copy that gets this tab's changes instead; first: nothing changed in this visit yet
   * @type {{ key: string, rev: number, dirty: boolean, running: boolean, blocked: '' | 'newer' | 'tab' | 'load', aside?: number, before: string | null, fitted: boolean }} */
  kept: { key: '', rev: 0, dirty: false, running: false, blocked: '', before: null, fitted: false },
  building: false, again: false, stale: false,
  /** @type {Set<number>} */ built: new Set(), // the pages the last build had
  /** @type {number[]} */ sel: [],
  /** @type {any} */ linking: null, // a note being tied to its marker: {num}
  issue: -1, // the place in the open issues of the one looked at
  /** @type {any} */ issueAt: null, // that issue; once it is out of the list, it is solved
  more: false, // the menu shows every role
  ignored: new Set(),
  tab: 'preview',
  cut: false, // waiting for a click where the footnotes begin
  /** @type {number | 'crop' | null} */ pic: null, // the picture picked on the page: its index, or a picture page's crop
  order: false, // boxes drawn now put the page's parts in reading order
  addLine: false, // waiting for a box drawn round a line the OCR missed
  /** @type {number[] | null} */ gap: null, // a box drawn where no line was read: read it, or make it a picture?
  adding: false, // that line is being read
  drawPic: false, // waiting for a box drawn round a part of the page that is a picture
  /** @type {number | null} */ capFor: null, // the picture whose caption lines are being picked
  /** @type {number | null} */ tbl: null, // the picked table the converter found
  edits: 0, // counts the person's changes: a build is fresh only if none came after its start
  gen: 0, // which book is open: a build of one closed since is dropped
};

// the converter's own failure (it did not load, or broke off): said, not waited for
worker.onerror = (e) => {
  const why = new Error(e.message || 'بخش سازنده‌ی کتاب بار نشد؛ صفحه را تازه کنید');
  for (const p of pending.values()) p.reject(why);
  pending.clear();
  broken = true;
};
let broken = false;

/** @param {any} msg */
function call(msg, progress) {
  if (broken) return Promise.reject(new Error('بخش سازنده‌ی کتاب از کار افتاده؛ صفحه را تازه کنید (کارتان ذخیره است)'));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, progress });
    worker.postMessage({ ...msg, id });
  });
}

worker.onmessage = async (event) => {
  const msg = event.data;
  if (msg.type === 'need') {
    try {
      const value = msg.what === 'marks' ? await readMarks(msg) : await picture(msg);
      worker.postMessage({ type: 'reply', rid: msg.rid, value });
    } catch (e) {
      worker.postMessage({ type: 'reply', rid: msg.rid, error: String(e instanceof Error ? e.message : e) });
    }
    return;
  }
  const p = pending.get(msg.id);
  if (!p) return;
  if (msg.type === 'progress') { p.progress?.(msg.stage); return; }
  pending.delete(msg.id);
  if (msg.error) p.reject(new Error(msg.error)); else p.resolve(msg);
};

// ---- the page, asked by the converter ---------------------------------------------------------

/** The book's page with converter index INDEX. @param {number} index */
function pageOf(index) {
  return host.docs.flatMap((d) => d.pages).find((p) => p.index === index);
}

/** Footnote marks re-read on their own. @param {{ index: number, jobs: { key: string, box: number[] }[] }} msg */
async function readMarks(msg) {
  const p = pageOf(msg.index);
  if (!p) return {};
  const img = await host.pageImage(p);
  const r = await host.ocr({ type: 'digits', width: img.width, height: img.height, data: img.data.buffer, boxes: msg.jobs.map((j) => j.box) }, [img.data.buffer]);
  return Object.fromEntries(msg.jobs.map((j, i) => [j.key, markNumber(r.words[i])]));
}

/**
 * A picture of a page for the EPUB (epub.js ImageFn): the stamps painted out, BOX of it, turned
 * ROTATE degrees counterclockwise; a black-and-white scan as PNG, others as JPEG.
 * @param {{ index: number, box: number[] | null, rotate: number, stamps: number[][] }} msg
 */
async function picture(msg) {
  const p = pageOf(msg.index);
  const img = await host.pageImage(p);
  const src = new OffscreenCanvas(img.width, img.height);
  const sctx = /** @type {OffscreenCanvasRenderingContext2D} */ (src.getContext('2d'));
  sctx.putImageData(img, 0, 0);
  sctx.fillStyle = '#fff';
  for (const [x0, y0, x1, y1] of msg.stamps ?? []) sctx.fillRect(x0 - 2, y0 - 2, x1 - x0 + 5, y1 - y0 + 5);
  const [x0, y0, x1, y1] = msg.box ? [Math.max(0, msg.box[0]), Math.max(0, msg.box[1]), Math.min(img.width, msg.box[2]), Math.min(img.height, msg.box[3])] : [0, 0, img.width, img.height];
  const w = x1 - x0, h = y1 - y0, turn = ((msg.rotate % 360) + 360) % 360;
  const side = turn === 90 || turn === 270;
  const out = new OffscreenCanvas(side ? h : w, side ? w : h);
  const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (out.getContext('2d'));
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((-turn * Math.PI) / 180);
  ctx.drawImage(src, x0, y0, w, h, -w / 2, -h / 2, w, h);
  const px = ctx.getImageData(0, 0, out.width, out.height).data;
  let bilevel = true;
  for (let i = 0; i < px.length && bilevel; i += 4) {
    const v = px[i];
    if ((v !== 0 && v !== 255) || px[i + 1] !== v || px[i + 2] !== v) bilevel = false;
  }
  const type = bilevel ? 'image/png' : 'image/jpeg';
  const blob = await out.convertToBlob(bilevel ? { type } : { type, quality: 0.82 });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), type };
}

// ---- pages in, builds out -----------------------------------------------------------------------

/** The lines a person had read where the OCR missed them. @param {any} p @returns {any[]} */
const addedOf = (p) => S.corrections.pages[p.index]?.page?.added ?? [];
/** @type {Map<number, string>} page index -> the added lines its page has now */
const sentAdded = new Map();

/** Page P's rows: the OCR's, then the lines the person added (the converter told, if they changed). @param {any} p */
function syncAdded(p) {
  if (!p.result?.records) return;
  fitPage(p);
  const added = addedOf(p), key = JSON.stringify(added);
  if (key === (sentAdded.get(p.index) ?? '[]')) return;
  p.read ??= p.result.records; // what the reader gave; the page as kept in the browser stays that
  p.result = { ...p.result, records: [...p.read, ...added] };
  addPage(p);
}

/** Move page P's corrections to the page as it is read now, if they were made on another reading of it. @param {any} p */
function fitPage(p) {
  const stored = S.corrections.pages[p.index];
  if (!stored || !p.width) return;
  const to = review.fit(stored, [p.width, p.height], p.read ?? p.result.records);
  if (!to) return;
  const kept = S.kept;
  if (!kept.fitted && kept.key) { // the first page moved in this visit: all as they were are put aside
    kept.fitted = true;
    shelf.backup(kept.key, review.clone(S.corrections), 'fit').catch(() => {});
  }
  S.corrections.pages[p.index] = to.page;
  const names = [...S.ignored].filter((id) => id.startsWith(`dropped:${p.index}:`)); // these go by row numbers too
  for (const id of names) S.ignored.delete(id);
  for (const id of names) { const row = to.rows[Number(id.split(':')[2])]; if (row !== undefined) S.ignored.add(`dropped:${p.index}:${row}`); }
  keep();
}

/** A page read: what the converter keeps of it. @param {any} p */
export function addPage(p) {
  const r = p.result;
  if (!r?.ink) return;
  sentAdded.set(p.index, JSON.stringify(p.read ? r.records.slice(p.read.length) : [])); // `syncAdded` adds the rest
  worker.postMessage({ type: 'page', index: p.index, id: p.name, width: p.width, height: p.height, records: r.records, ink: r.ink, notenum: r.notenum ?? {} });
  if (S.on) soon();
}

let timer = 0, lastStart = 0, lastSeconds = 0;

/**
 * Build again with the pages read since, while reading goes on: not pushed back by every new page
 * (pages come faster than a build would wait), but not more often than every few seconds, nor
 * taking more than about a third of the time.
 */
function soon() {
  if (S.building) { S.again = true; return; }
  if (timer) return; // one is already planned
  const gap = Math.max(3000, 2 * lastSeconds * 1000);
  const wait = Math.max(300, lastStart + gap - Date.now());
  timer = setTimeout(() => { timer = 0; rebuild(); }, S.view ? wait : 300);
}

/** Build again in MS (sooner calls push it back). @param {number} ms */
function later(ms) {
  clearTimeout(timer);
  timer = setTimeout(() => { timer = 0; rebuild(); }, ms);
}

/** Another book opens: forget this one's pages, build and picked things (its corrections stay kept). */
export function reset() {
  S.gen += 1;
  clearTimeout(timer);
  timer = 0;
  lastStart = lastSeconds = 0;
  Object.assign(S, { view: null, built: new Set(), key: '', loading: null, corrections: review.empty(), ignored: new Set(), sel: [], linking: null, issue: -1, issueAt: null, cut: false, pic: null, drawPic: false, addLine: false, gap: null, order: false, capFor: null, tbl: null, stale: false });
  for (const url of cut.values()) URL.revokeObjectURL(url);
  cut.clear();
  sentAdded.clear();
  worker.postMessage({ type: 'reset' });
  $('#book-built').textContent = '';
  const frame = /** @type {HTMLIFrameElement} */ ($('#book-preview'));
  frame.srcdoc = '';
  frame.hidden = true;
  previewToken += 1;
}

async function rebuild() {
  if (S.building) { S.again = true; return; }
  const gen = S.gen;
  S.building = true;
  await loadCorrections();
  S.building = false;
  if (gen !== S.gen) { S.again = false; if (S.on) soon(); return; } // another book was opened meanwhile
  const changes = S.edits;
  const read = host.docs.flatMap((d) => d.pages).filter((p) => p.status === 'done' && p.result?.ink);
  if (!read.length) return;
  for (const p of read) syncAdded(p); // corrections loaded, or taken back
  S.building = true;
  lastStart = Date.now();
  setBuilding(true);
  try {
    const r = await call({ type: 'build', corrections: S.corrections, meta: { title: host.docs[0]?.stem, ...(S.corrections.book?.meta ?? {}) } },
      (stage) => setBuilding(true, stage));
    if (gen !== S.gen) { S.again = true; return; } // built for a book closed since
    const cur = host.current()?.index, old = JSON.stringify(S.view?.pages?.[cur] ?? null);
    S.view = r.view;
    S.built = new Set(read.map((p) => p.index));
    lastSeconds = r.seconds;
    for (const pdf of Object.keys(S.corrections.pages)) {
      const p = pageOf(Number(pdf));
      if (p && S.view.pages[pdf]) overlay(p, S.view.pages[pdf]);
    }
    const was = S.stale;
    S.stale = changes !== S.edits; // changed since this build began: the next one has it
    // pages read meanwhile rebuild the book every few seconds: this page is drawn again only if it changed, so
    // that its menu does not move under the pointer
    if (was !== S.stale || cur !== host.current()?.index || old !== JSON.stringify(S.view.pages[cur] ?? null)) draw();
    renderIssues();
    renderPreview();
    $('#book-built').textContent = `${fa.format(read.length)} صفحه، ${fa.format(Math.round(r.seconds * 10) / 10)} ثانیه`;
  } catch (e) {
    host.status(`کتاب ساخته نشد: ${e instanceof Error ? e.message : e}`, true);
  } finally {
    S.building = false;
    setBuilding(false);
    if (S.again || (S.stale && !timer)) { S.again = false; soon(); }
  }
}

/** Whether pages were read that the last build did not have: the next one is planned, or under way. */
const behind = () => host.docs.some((d) => d.pages.some((/** @type {any} */ p) => p.status === 'done' && p.result?.ink && !S.built.has(p.index)));

/** Wait for a build that has every change and every page read (what is saved must be what is shown). */
async function fresh() {
  while (!S.view || S.stale || S.building || behind()) {
    if (S.building) await new Promise((r) => setTimeout(r, 50));
    else { clearTimeout(timer); timer = 0; const view = S.view; await rebuild(); if (S.view === view) return; } // failed: said so already
  }
}

/** @param {boolean} on @param {string} [stage] */
function setBuilding(on, stage) {
  const el = $('#book-state');
  el.hidden = !on;
  el.textContent = on ? `در حال ساختن کتاب${stage ? ` (${{ layout: 'نقش خط‌ها', refine: 'نشانه‌های پانویس', structure: 'ساختار', preview: 'پیش‌نمایش' }[stage] ?? stage})` : ''}…` : '';
}

// ---- corrections ---------------------------------------------------------------------------------

function storageKey() {
  const d = host.docs[0];
  return d ? `parisaocr-book:${d.name}:${d.file.size}` : '';
}

/** The open book's corrections, fetched once. */
function loadCorrections() {
  const key = storageKey();
  if (key === S.key) return S.loading ?? Promise.resolve();
  S.key = key;
  S.corrections = review.empty();
  S.ignored = new Set();
  const kept = S.kept = { key, rev: 0, dirty: false, running: false, blocked: '', before: null, fitted: false };
  const loading = S.loading = (async () => {
    if (!key) return;
    try {
      const { data, rev } = await shelf.load(key);
      if (S.kept !== kept) return;
      kept.rev = rev;
      take(data ? review.checked(data) : review.empty());
      if (data && review.newer(data)) kept.blocked = 'newer';
    } catch (e) {
      console.warn('corrections not read:', e);
      if (S.kept === kept) kept.blocked = 'load'; // whatever is there is not written over
    }
    showKept();
  })();
  return loading;
}

/** DATA are the corrections now. @param {any} data */
function take(data) {
  S.corrections = data;
  S.ignored = new Set(data.ignored);
  const n = Object.keys(data.pages).length || data.history.length || data.ignored.length || Object.keys(data.book).length;
  S.kept.before = n ? JSON.stringify(data) : null; // as they were before this visit's first change
  $('#book-undo').toggleAttribute('disabled', !data.history.length);
}

/** Keep the corrections: something in them changed. */
function keep() {
  S.corrections.ignored = [...S.ignored];
  $('#book-undo').toggleAttribute('disabled', !S.corrections.history.length);
  if (!S.kept.key) return;
  S.kept.dirty = true;
  write(S.kept, S.corrections);
}

/** @param {typeof S.kept} kept @param {any} data */
async function write(kept, data) {
  if (kept.running) return; // it goes round again
  kept.running = true;
  try {
    while (kept.dirty) {
      kept.dirty = false;
      if (S.kept === kept) data = S.corrections;
      if (kept.before) {
        const before = JSON.parse(kept.before);
        kept.before = null;
        await shelf.backup(kept.key, before, 'visit');
        navigator.storage?.persist?.().catch(() => {}); // the browser is asked not to clear them when short of space
      }
      if (!kept.blocked) {
        const rev = await shelf.save(kept.key, data, kept.rev);
        if (rev === null) kept.blocked = 'tab'; else kept.rev = rev;
      }
      if (kept.blocked) kept.aside = await shelf.backup(kept.key, data, 'tab', kept.aside);
    }
    if (S.kept === kept) showKept();
  } catch (e) {
    console.warn('corrections not kept:', e);
    kept.dirty = true; // the next change tries again
    if (S.kept === kept) showKept('اصلاحات در مرورگر ذخیره نشد (شاید جا نمانده باشد). تا این صفحه را نبسته‌اید آن‌ها را در فایل ذخیره کنید.');
  } finally { kept.running = false; }
}

/** Say it as long as the corrections are not being kept as they should. @param {string} [problem] */
function showKept(problem) {
  const text = problem ?? { '': '',
    newer: 'اصلاحات این کتاب را نسخه‌ی تازه‌تری از برنامه نوشته است. صفحه را تازه کنید (Ctrl+Shift+R)؛ تا آن وقت تغییرهای شما جدا نگه داشته می‌شود، در «نسخه‌های قبلی اصلاحات».',
    tab: 'این کتاب در زبانه‌ی دیگری هم اصلاح شده است. تغییرهای این زبانه جدا نگه داشته می‌شود، در «نسخه‌های قبلی اصلاحات». برای دیدن آخرین اصلاحات صفحه را تازه کنید.',
    load: 'اصلاحات پیشین این کتاب خوانده نشد. روی آن‌ها چیزی نوشته نمی‌شود؛ صفحه را تازه کنید.' }[S.kept.blocked];
  $('#unsaved').hidden = !text || !S.on;
  $('#unsaved-text').textContent = text;
}

/** Other corrections take the place of these, which are put aside. @param {any} data @param {'load' | 'restore'} why */
async function replaceCorrections(data, why) {
  const kept = S.kept, now = JSON.parse(JSON.stringify({ ...S.corrections, ignored: [...S.ignored] }));
  await shelf.backup(kept.key, now, why);
  if (S.kept !== kept) return;
  take(review.checked(data));
  kept.before = null; // the copy just made is it
  kept.fitted = false;
  S.edits += 1;
  S.stale = true;
  S.sel = [];
  S.issueAt = null;
  keep();
  later(10);
}

/** Back in this tab: what another tab saved meanwhile is taken, if nothing here waits to be kept. */
async function catchUp() {
  const kept = S.kept;
  if (!S.on || !kept.key || kept.dirty || kept.running || kept.blocked || S.adding) return;
  await S.loading;
  const changes = S.edits;
  if (await shelf.revision(kept.key).catch(() => kept.rev) === kept.rev) return;
  const { data, rev } = await shelf.load(kept.key);
  if (S.kept !== kept || changes !== S.edits || kept.dirty || kept.running || !data) return;
  kept.rev = rev;
  take(review.checked(data));
  if (review.newer(data)) kept.blocked = 'newer';
  showKept();
  S.edits += 1;
  S.stale = true;
  S.sel = [];
  later(10);
}

const WHY = /** @type {Record<string, string>} */ ({ visit: 'هنگام باز کردن کتاب', load: 'پیش از بارگذاری فایل', restore: 'پیش از برگشت به نسخه‌ای دیگر', fit: 'پیش از خواندن دوباره‌ی صفحه‌ها', tab: 'از زبانه‌ای دیگر', agent: 'پیش از کار دستیار' });
/** The copies put aside, to go back to one. */
async function openBackups() {
  if (!S.kept.key) return;
  const box = /** @type {HTMLDialogElement} */ ($('#backups-box')), list = $('#backups-list');
  const all = await shelf.backups(S.kept.key).catch(() => []);
  list.replaceChildren(...all.map((b) => {
    const row = document.createElement('div'), what = document.createElement('span'), back = document.createElement('button');
    row.className = 'row';
    what.textContent = `${new Date(b.when).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' })}، ${WHY[b.why] ?? ''}: ${fa.format(Object.keys(b.data?.pages ?? {}).length)} صفحه‌ی اصلاح‌شده`;
    back.type = 'button';
    back.textContent = 'برگشت به این';
    back.onclick = async () => {
      box.close();
      try { await replaceCorrections(b.data, 'restore'); host.status('اصلاحات به آن نسخه برگشت. آنچه پیش از این داشتید هم در همین فهرست هست.'); } catch (e) { host.status(`برنگشت: ${e instanceof Error ? e.message : e}`, true); }
    };
    row.append(what, back);
    return row;
  }));
  if (!all.length) list.textContent = 'هنوز نسخه‌ای نیست. هر بار که کتابی را باز کنید و تغییر دهید، نسخه‌ی پیش از تغییر این‌جا می‌ماند.';
  box.showModal();
}

/** {row: {bbox, text}} of a page's OCR. @param {any} p */
function rowsOf(p) {
  /** @type {Record<number, any>} */
  const rows = {};
  (p.result?.records ?? []).forEach((/** @type {any} */ r, /** @type {number} */ k) => { if (r.text.trim()) rows[k] = { bbox: r.bbox, text: r.text }; });
  return rows;
}

/**
 * What the person set on page P, on its decisions as a build gave them: what they changed stays
 * shown whatever the converter made of the page.
 * @param {any} p @param {any} decided
 */
function overlay(p, decided) {
  const stored = S.corrections.pages[p.index];
  if (!stored || !p.result) return;
  const now = review.pageLabels(S.corrections, p.index, decided, rowsOf(p));
  for (const it of now.lines) {
    if (!it.h?.length) continue;
    const d = { ...(decided.lines[it.i] ?? {}) };
    for (const k of it.h) { if (k in it) d[k] = it[k]; else delete d[k]; }
    if (it.h.includes('m') || it.h.includes('a')) d.hm = true; // the person set this line's markers
    decided.lines[it.i] = d;
  }
  for (const k of now.h ?? []) {
    if (k === 'type' && now.page.type) decided.type = now.page.type;
    if (k === 'pn') decided.n = now.page.pn ? Number(String(now.page.pn).replace(/[۰-۹]/g, (c) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(c)))) || now.page.pn : null;
  }
  decided.reviewed = true;
}

/**
 * EDITS with the note numbers the converter only supposed (`implied`: a page's one note, its number not read) set
 * as the person's: once another note has a number the converter would no longer suppose them.
 * @param {any} decided @param {any} edits
 */
function pinned(decided, edits) {
  const lines = edits.lines ?? {};
  if (!Object.values(lines).some((/** @type {any} */ f) => 'n' in f || 'r' in f || 'm' in f)) return edits;
  const out = { ...lines };
  for (const [row, d] of Object.entries(decided.lines ?? {})) {
    if (d.implied && d.n && !('n' in (out[row] ?? {})) && !('r' in (out[row] ?? {}))) out[row] = { ...out[row], n: d.n };
  }
  return { ...edits, lines: out };
}

const NAME_OF_FIELD = /** @type {Record<string, string>} */ ({ x: 'متن خط عوض شد', n: 'شماره‌ی پانویس عوض شد', m: 'نشانه‌ی پانویس عوض شد', l: 'سطح عنوان عوض شد', p: 'آغاز بند عوض شد',
  type: 'نوع صفحه عوض شد', pn: 'شماره‌ی چاپی صفحه عوض شد', figures: 'تصویرهای صفحه عوض شد', captions: 'زیرنویس تصویر عوض شد', crop: 'برش تصویر عوض شد', rotate: 'تصویر چرخید', untables: 'جدول برداشته شد', blocks: 'ترتیب خواندن عوض شد', added: 'خط به صفحه افزوده شد', keep: 'این صفحه در کتاب می‌آید' });
let toastTimer = 0;
/** Say what EDITS did, with a way back: a key pressed by mistake must not pass unseen. @param {any} edits */
function toast(edits) {
  const lines = Object.values(edits.lines ?? {}), page = Object.keys(edits.page ?? {});
  const roles = lines.filter((/** @type {any} */ f) => f.r);
  const f = roles.length ? null : Object.keys(lines[0] ?? {})[0] ?? page[0];
  $('#toast-text').textContent = roles.length ? `${roles.length > 1 ? `${fa.format(roles.length)} خط` : 'خط'} شد: ${ROLE_NAME[/** @type {any} */ (roles[0]).r] ?? ''}` : NAME_OF_FIELD[f ?? ''] ?? 'تغییر ثبت شد';
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 6000);
}

/** Change page P: EDITS as review.editPage takes them. @param {any} p @param {any} edits */
function edit(p, edits) {
  const decided = S.view?.pages?.[p.index];
  if (!decided) return;
  S.edits += 1;
  toast(edits);
  edits = pinned(decided, edits);
  review.editPage(S.corrections, p.index, decided, rowsOf(p), edits, [p.width, p.height]);
  overlay(p, decided); // shown at once on the page, before the book is built again
  S.stale = true;
  keep();
  draw();
  later(700);
}

/** Name the book: the title is also a chapter's that has none. @param {Record<string, string>} meta */
function editBook(meta) {
  review.editBook(S.corrections, { meta });
  S.edits += 1;
  S.stale = true;
  keep();
  later(10);
}

function undo() {
  const entry = review.undo(S.corrections);
  if (!entry) return;
  S.edits += 1;
  S.stale = true;
  $('#toast').hidden = true;
  keep();
  S.sel = [];
  if (entry.pdf) { const p = pageOf(entry.pdf); if (p) { syncAdded(p); if (p === host.current()) draw(); } if (p && p !== host.current()) host.show(p); }
  later(10);
}

// ---- drawing the page ------------------------------------------------------------------------------

/** The current page's decisions, or null. */
function decidedNow() {
  const p = host.current();
  return p && S.view?.pages?.[p.index] ? { p, d: S.view.pages[p.index] } : null;
}

/** Draw the current page as the converter sees it. */
export function draw() {
  const layer = /** @type {SVGSVGElement} */ (/** @type {unknown} */ ($('#book-layer')));
  layer.replaceChildren();
  document.body.classList.toggle('cutting', S.cut);
  $('#book-cut').classList.toggle('on', S.cut);
  const pop = $('#pop');
  const now = decidedNow();
  document.body.classList.toggle('decided', Boolean(now)); // a page read but not built yet keeps the OCR's boxes
  renderSide(now);
  if (!S.on || !now) { pop.hidden = true; $('#hint').hidden = true; renderCard(); return; }
  const { p, d } = now;
  layer.setAttribute('viewBox', `0 0 ${p.width} ${p.height}`);
  const records = p.result.records;
  const linesOf = d.lines ?? {};
  /** @type {Map<number, SVGRectElement>} */
  const rects = new Map();
  records.forEach((/** @type {any} */ rec, /** @type {number} */ row) => {
    if (!rec.text.trim()) return;
    const dec = linesOf[row] ?? { r: 'noise' };
    const [x0, y0, x1, y1] = rec.bbox;
    const rect = document.createElementNS(SVG, 'rect');
    rect.setAttribute('x', x0); rect.setAttribute('y', y0);
    rect.setAttribute('width', String(x1 - x0)); rect.setAttribute('height', String(y1 - y0));
    rect.setAttribute('class', `r-${dec.r}${S.sel.includes(row) ? ' sel' : ''}${dec.x ? ' fixed' : ''}`);
    rect.dataset.row = String(row);
    const title = document.createElementNS(SVG, 'title');
    title.textContent = `${ROLE_NAME[dec.r] ?? dec.r}${dec.r === 'heading' ? ` ${fa.format(dec.l || 2)}` : ''}${(dec.r === 'note' || dec.r === 'endnote') && dec.n ? ` ${fa.format(dec.n)}` : ''}`;
    rect.append(title);
    layer.append(rect);
    rects.set(row, rect);
    if (dec.r === 'heading' || ((dec.r === 'note' || dec.r === 'endnote') && dec.n)) {
      const tag = document.createElementNS(SVG, 'text');
      tag.setAttribute('x', String(x1 + 6)); tag.setAttribute('y', String(y0 + (y1 - y0) * 0.8));
      tag.setAttribute('class', `tag r-${dec.r}`);
      tag.textContent = dec.r === 'heading' ? `ع${fa.format(dec.l || 2)}` : fa.format(dec.n);
      layer.append(tag);
    }
  });
  drawLinks(p, d, layer);
  drawTables(p, d, layer);
  drawPics(p, d, layer);
  drawCaptions(p, d, layer);
  drawOrder(p, d, layer);
  if (S.linking) drawWords(p, d, layer);
  const hint = $('#hint');
  hint.hidden = !S.linking && !S.cut && !S.drawPic && !S.addLine && !S.adding && !S.order && S.capFor === null;
  hint.textContent = S.linking ? `روی واژه‌ای از متن بزنید که نشانه‌ی پانویس ${fa.format(S.linking.num)} بعد از آن می‌آید. Esc: لغو`
    : S.cut ? 'روی تصویر، جایی را بزنید که پانویس‌ها از آن شروع می‌شوند. Esc: لغو'
    : S.capFor !== null ? 'روی خط(های) زیرنویس این تصویر بزنید؛ زدن دوباره پیوندش را برمی‌دارد. Esc یا Enter: پایان'
    : S.adding ? 'در حال خواندن خط…'
    : S.addLine ? 'دور خطی که جا افتاده کادر بکشید تا خوانده و به متن افزوده شود. Esc: لغو'
    : S.order ? 'دور هر ستون یا تکه کادر بکشید، به ترتیبی که خوانده می‌شود. Esc: پایان'
    : S.drawPic ? (d.kind === 'figure' ? 'دور بخشی از صفحه که تصویر است کادر بکشید (برش تصویر). Esc: لغو' : 'دور بخشی از صفحه که باید تصویر شود کادر بکشید. خط‌های درون کادر جزو تصویر می‌شوند. Esc: لغو') : '';
  $('#book-pic').classList.toggle('on', S.drawPic);
  $('#book-order').classList.toggle('on', S.order);
  $('#book-line').classList.toggle('on', S.addLine);
  if (S.gap) {
    const g = document.createElementNS(SVG, 'rect'), [x0, y0, x1, y1] = S.gap;
    g.setAttribute('x', String(x0)); g.setAttribute('y', String(y0)); g.setAttribute('width', String(x1 - x0)); g.setAttribute('height', String(y1 - y0));
    g.setAttribute('class', 'gap');
    layer.append(g);
  }
  placePop(p, d);
  renderCard();
}

/** The x where a marker stands on a line: after the word it follows, else the line's end. @param {any} rec @param {string | undefined} word */
function markerX(rec, word) {
  const ltr = /[A-Za-z]/.test(rec.text) && (rec.text.match(/[A-Za-z]/g) ?? []).length > rec.text.length / 2;
  if (word) {
    const last = word.split(/\s+/).pop() ?? '';
    const w = rec.words.find((/** @type {any} */ x) => x.text.replace(/[0-9۰-۹]/g, '').includes(last) && last);
    if (w) return ltr ? w.bbox[2] : w.bbox[0];
  }
  return ltr ? rec.bbox[2] : rec.bbox[0];
}

/** The line of a page and the x where a marker stands, from the text before it. @param {any[]} records @param {any} d @param {string} before */
function findMarker(records, d, before) {
  const key = (/** @type {string} */ t) => t.replace(/[\s\u200c\u200f\u200e]+/g, '').replace(/[0-9۰-۹٠-٩]+$/, '');
  const tail = key(before).slice(-12);
  if (!tail) return null;
  for (let row = 0; row < records.length; row++) {
    const rec = records[row], dec = d.lines?.[row];
    if (!rec?.text.trim() || dec?.r === 'note' || dec?.r === 'endnote') continue;
    const text = key(dec?.x || rec.text);
    if (!text.includes(tail)) continue;
    const word = before.trim().split(/\s+/).pop() ?? '';
    return { row, rec, x: markerX(rec, word.replace(/[0-9۰-۹]+$/, '')) };
  }
  return null;
}

/**
 * The page's markers as they stand: per line, [{num (null: a marker without its note), word: what
 * it follows, mark}]. A line whose markers the person set has those; elsewhere the converter's, but
 * not of a note the person tied somewhere else.
 * @param {any} p @param {any} d @returns {Map<number, { num: number | null, word: string, mark?: string }[]>}
 */
function pageMarks(p, d) {
  const records = p.result.records;
  /** @type {Map<number, any[]>} */
  const out = new Map();
  const claimed = new Set();
  for (const [row, dec] of Object.entries(d.lines ?? {})) {
    if (!dec.hm) continue;
    out.set(Number(row), (dec.m ?? []).map((/** @type {number} */ num, /** @type {number} */ i) => ({ num, word: dec.a?.[i] ?? '' })));
    for (const num of dec.m ?? []) claimed.add(num);
  }
  for (const m of d.marks ?? []) {
    const at = findMarker(records, d, m.before);
    if (!at || d.lines?.[at.row]?.hm || (m.num != null && claimed.has(m.num))) continue;
    const text = d.lines?.[at.row]?.x || records[at.row].text;
    const words = m.before.trim().split(/\s+/).map((/** @type {string} */ w) => w.replace(/[0-9۰-۹٠-٩]+$/, '')).filter(Boolean);
    let word = words[words.length - 1] ?? '';
    for (let k = 1; k <= Math.min(4, words.length); k++) { // the shortest run of words before it found once in the line
      const phrase = words.slice(-k).join(' ');
      const first = text.indexOf(phrase);
      if (first >= 0 && text.indexOf(phrase, first + 1) < 0) { word = phrase; break; }
    }
    if (!out.has(at.row)) out.set(at.row, []);
    out.get(at.row)?.push({ num: m.num, word, mark: m.mark });
  }
  return out;
}

/** The edit that gives line ROW the markers LIST, in the order they stand in its text. @param {any} p @param {any} d @param {number} row @param {any[]} list */
function marksEdit(p, d, row, list) {
  const text = d.lines?.[row]?.x || p.result.records[row].text;
  const at = (/** @type {any} */ x) => { const i = text.indexOf(x.word); return i < 0 ? Infinity : i + x.word.length; };
  const kept = list.filter((x) => x.num != null).sort((x, y) => at(x) - at(y));
  return { m: kept.map((x) => x.num), a: kept.map((x) => x.word) };
}

/** Lines from each marker to its note; notes and markers that do not meet, in red. @param {any} p @param {any} d @param {SVGSVGElement} layer */
function drawLinks(p, d, layer) {
  const records = p.result.records, lines = d.lines ?? {};
  /** @type {Map<number, number>} note number -> row of the note's first line */
  const noteRow = new Map();
  for (const [row, dec] of Object.entries(lines)) {
    if ((dec.r === 'note') && dec.n && !noteRow.has(dec.n)) noteRow.set(dec.n, Number(row));
  }
  const tied = new Set();
  for (const [row, list] of pageMarks(p, d)) {
    const rec = records[row];
    list.forEach((m, i) => {
      if (m.num != null) tied.add(m.num);
      const x = markerX(rec, m.word), y = rec.bbox[1];
      const moving = S.linking && S.linking.from === row && S.linking.i === i;
      const dot = document.createElementNS(SVG, 'circle');
      dot.setAttribute('cx', String(x)); dot.setAttribute('cy', String(y));
      dot.setAttribute('r', String(Math.max(8, (rec.bbox[3] - rec.bbox[1]) * 0.28)));
      dot.setAttribute('class', `${m.num == null ? 'mark bad' : 'mark'}${moving ? ' moving' : ''}`);
      const title = document.createElementNS(SVG, 'title');
      title.textContent = (m.num == null ? `نشانه‌ی «${m.mark ?? ''}» پانویسی ندارد` : `نشانه‌ی پانویس ${fa.format(m.num)}`) + '؛ برای جابه‌جا کردن یا حذف، بزنید';
      dot.append(title);
      dot.addEventListener('mousedown', (e) => e.stopPropagation());
      dot.addEventListener('mouseup', (e) => {
        e.stopPropagation();
        S.sel = [row];
        S.linking = m.num != null ? { num: m.num, from: row, i } : null;
        draw();
      });
      layer.append(dot);
      const target = m.num != null ? noteRow.get(m.num) : undefined;
      if (target === undefined) return;
      const n = records[target];
      const tx = (n.bbox[0] + n.bbox[2]) / 2 > p.width / 2 ? n.bbox[2] : n.bbox[0], ty = (n.bbox[1] + n.bbox[3]) / 2;
      const path = document.createElementNS(SVG, 'path');
      const right = tx > p.width / 2, side = right ? Math.max(x, tx) + p.width * 0.05 : Math.min(x, tx) - p.width * 0.05;
      path.setAttribute('d', `M ${x} ${y} C ${side} ${y}, ${side} ${ty}, ${tx} ${ty}`);
      path.setAttribute('class', 'link');
      layer.append(path);
    });
  }
  for (const [num, row] of noteRow) {
    if (tied.has(num)) continue;
    const rec = records[row];
    const r = document.createElementNS(SVG, 'rect');
    const [x0, y0, x1, y1] = rec.bbox;
    r.setAttribute('x', String(x0 - 4)); r.setAttribute('y', String(y0 - 4));
    r.setAttribute('width', String(x1 - x0 + 8)); r.setAttribute('height', String(y1 - y0 + 8));
    r.setAttribute('class', 'unlinked');
    const title = document.createElementNS(SVG, 'title');
    title.textContent = `پانویس ${fa.format(num)} در متن نشانه ندارد: بزنید و بعد واژه‌ی پیش از نشانه را نشان دهید`;
    r.append(title);
    // a click ties it: select the note and wait for the word its marker follows
    r.addEventListener('mousedown', (e) => e.stopPropagation());
    r.addEventListener('mouseup', (e) => { e.stopPropagation(); S.sel = [row]; S.linking = { num }; draw(); });
    layer.append(r);
  }
}

/** While a note is being tied: the words of the text, to click the one its marker follows. @param {any} p @param {any} d @param {SVGSVGElement} layer */
function drawWords(p, d, layer) {
  const records = p.result.records;
  records.forEach((/** @type {any} */ rec, /** @type {number} */ row) => {
    const dec = d.lines?.[row];
    if (!dec || ['note', 'endnote', 'header', 'pagenum', 'noise', 'figure', 'table', 'contents'].includes(dec.r)) return;
    rec.words.forEach((/** @type {any} */ w, /** @type {number} */ wi) => {
      const r = document.createElementNS(SVG, 'rect');
      const [x0, , x1] = w.bbox, [, y0, , y1] = rec.bbox;
      r.setAttribute('x', String(x0)); r.setAttribute('y', String(y0));
      r.setAttribute('width', String(Math.max(4, x1 - x0))); r.setAttribute('height', String(y1 - y0));
      r.setAttribute('class', 'word');
      const title = document.createElementNS(SVG, 'title');
      title.textContent = `نشانه‌ی پانویس ${fa.format(S.linking.num)} بعد از «${w.text}»`;
      r.append(title);
      r.addEventListener('mousedown', (e) => e.stopPropagation());
      r.addEventListener('mouseup', (e) => { e.stopPropagation(); placeMarker(p, d, row, wi); });
      layer.append(r);
    });
  });
}

/** Text for HTML. @param {string} s */
const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

// ---- pictures ----------------------------------------------------------------------------------------

/** What the person set of a page, or null. @param {any} p @param {string} k */
function setOf(p, k) {
  const st = S.corrections.pages?.[p.index];
  return st?.h?.includes(k) ? st.page?.[k] ?? null : undefined;
}
/** The picture boxes of a text page (the person's, else the converter's). @param {any} p @param {any} d @returns {number[][]} */
const picsOf = (p, d) => setOf(p, 'figures') ?? d.figures ?? [];
/** For each picture of a text page, the OCR rows of its caption (the person's, else as built). @param {any} p @param {any} d @returns {number[][]} */
function capsOf(p, d) {
  const mine = setOf(p, 'captions'), built = d.captions ?? [];
  return mine ? picsOf(p, d).map((_, i) => mine[i] ?? built[i] ?? []) : built;
}
/** For each picture, the caption the person decided, or null (the converter's rule finds it). @param {any} p @param {any} d @returns {(number[] | null)[]} */
const ownCaps = (p, d) => { const mine = setOf(p, 'captions'); return picsOf(p, d).map((_, i) => (mine ? mine[i] ?? null : null)); };
/** The boxes of the tables the converter found on the page. @param {any} p @param {any} d @returns {number[][]} */
const tablesOf = (p, d) => (picturePage(p, d) ? [] : d.tables ?? []);
/** A picture page's crop (the person's, else the converter's), or null. @param {any} p @param {any} d @returns {number[] | null} */
const cropOf = (p, d) => setOf(p, 'crop') ?? d.crop ?? null;
/** A picture page's turn in degrees. @param {any} p @param {any} d */
const turnOf = (p, d) => setOf(p, 'rotate') ?? d.rotate ?? 0;
/** Whether the page is a picture page (as the person set it, else as built). @param {any} p @param {any} d */
const picturePage = (p, d) => { const t = setOf(p, 'type'); return t != null ? t === 'figure' || t === 'cover' : d.kind === 'figure'; };

/** The boxes the picture tools edit on this page: [index or 'crop', box]. @param {any} p @param {any} d @returns {[number | 'crop', number[]][]} */
function picBoxes(p, d) {
  if (picturePage(p, d)) { const c = cropOf(p, d); return c ? [['crop', c]] : []; }
  return picsOf(p, d).map((b, i) => [i, b]);
}

/** Keep box BOX (null: remove it) as picture K of the page; K null: a new one. @param {any} p @param {any} d @param {number | 'crop' | null} k @param {number[] | null} box */
function setPic(p, d, k, box) {
  const clip = (/** @type {number[]} */ b) => [Math.max(0, Math.round(b[0])), Math.max(0, Math.round(b[1])), Math.min(p.width, Math.round(b[2])), Math.min(p.height, Math.round(b[3]))];
  if (picturePage(p, d)) {
    const type = setOf(p, 'type') ?? (d.type === 'cover' ? 'cover' : 'figure');
    edit(p, { page: { type, crop: box ? clip(box) : null } });
    S.pic = box ? 'crop' : null;
    return;
  }
  const list = picsOf(p, d).map((b) => [...b]);
  const caps = ownCaps(p, d); // the captions go with their pictures
  if (k === null) { if (box) { list.push(clip(box)); caps.push(null); S.pic = list.length - 1; } }
  else if (box) list[/** @type {number} */ (k)] = clip(box);
  else { list.splice(/** @type {number} */ (k), 1); caps.splice(/** @type {number} */ (k), 1); S.pic = null; S.capFor = null; }
  edit(p, { page: { figures: list, captions: caps } });
}

/** The found table K is not a table: its lines are text again, or (AS_PIC) it is a picture. @param {any} p @param {any} d @param {number} k @param {boolean} asPic */
function untable(p, d, k, asPic) {
  const box = tablesOf(p, d)[k];
  if (!box) return;
  const off = [...(setOf(p, 'untables') ?? []), box];
  /** @type {Record<string, any>} */
  const page = { untables: off };
  if (asPic) { page.figures = [...picsOf(p, d).map((b) => [...b]), [...box]]; page.captions = [...ownCaps(p, d), null]; }
  S.tbl = null;
  if (asPic) S.pic = page.figures.length - 1;
  edit(p, { page });
}

/** The tables the converter found, as boxes to pick. @param {any} p @param {any} d @param {SVGSVGElement} layer */
function drawTables(p, d, layer) {
  const unit = Math.max(p.width, p.height) / 120;
  tablesOf(p, d).forEach(([x0, y0, x1, y1], k) => {
    const r = document.createElementNS(SVG, 'rect');
    r.setAttribute('x', String(x0)); r.setAttribute('y', String(y0));
    r.setAttribute('width', String(x1 - x0)); r.setAttribute('height', String(y1 - y0));
    r.setAttribute('class', `tbl${S.tbl === k ? ' on' : ''}`);
    r.dataset.tbl = String(k);
    const title = document.createElementNS(SVG, 'title');
    title.textContent = 'جدولی که برنامه پیدا کرده: بزنید تا انتخاب شود';
    r.append(title);
    layer.append(r);
    const tag = document.createElementNS(SVG, 'text');
    tag.setAttribute('x', String(Math.max(x1, unit * 12))); tag.setAttribute('y', String(Math.max(unit * 1.4, y0 - unit * 0.4))); // just over the box, at its right
    tag.setAttribute('class', 'tbl-tag');
    tag.textContent = `جدول ${fa.format(k + 1)}`;
    tag.dataset.tbl = String(k);
    layer.append(tag);
  });
}

/** The menu of the picked table. @param {any} p @param {any} d */
function tablePop(p, d) {
  const pop = $('#pop');
  pop.dataset.rows = '';
  pop.innerHTML = `<div class="row"><b>جدول</b><span class="muted">برنامه این بخش را جدول خوانده است.</span></div>`
    + `<div class="row"><button id="tbl-text" title="خط‌هایش متن عادی شوند (Delete)">جدول نیست، متن است <kbd>Del</kbd></button>`
    + `<button id="tbl-pic" title="این بخش همان‌طور که هست تصویر شود">تصویر است</button></div>`
    + `<div class="row foot"><span class="muted">Esc: بستن</span></div>`;
  pop.hidden = false;
  const k = /** @type {number} */ (S.tbl);
  pop.querySelector('#tbl-text')?.addEventListener('click', () => untable(p, d, k, false));
  pop.querySelector('#tbl-pic')?.addEventListener('click', () => untable(p, d, k, true));
}

/** Tie line ROW to picture K as (part of) its caption, or untie it. @param {any} p @param {any} d @param {number} k @param {number} row */
function toggleCaption(p, d, k, row) {
  const list = picsOf(p, d).map((b) => [...b]);
  const shown = capsOf(p, d), own = ownCaps(p, d);
  // the line leaves another picture's caption; the others stay as they are (decided or not)
  const caps = list.map((_, i) => ((shown[i] ?? []).includes(row) && i !== k ? (shown[i] ?? []).filter((r) => r !== row) : own[i]));
  const mine = shown[k] ?? [];
  const on = !mine.includes(row);
  caps[k] = on ? [...mine, row] : mine.filter((r) => r !== row);
  /** @type {Record<string, any>} */
  const edits = { page: { figures: list, captions: caps } };
  if (on && d.lines?.[row]?.r !== 'caption') edits.lines = { [row]: { r: 'caption' } };
  edit(p, edits);
}

/** The picture boxes on the page, and the handles of the picked one. @param {any} p @param {any} d @param {SVGSVGElement} layer */
function drawPics(p, d, layer) {
  const unit = Math.max(p.width, p.height) / 120; // a handle's size, about the same on every page
  for (const [k, [x0, y0, x1, y1]] of picBoxes(p, d)) {
    const on = S.pic === k;
    const r = document.createElementNS(SVG, 'rect');
    r.setAttribute('x', String(x0)); r.setAttribute('y', String(y0));
    r.setAttribute('width', String(x1 - x0)); r.setAttribute('height', String(y1 - y0));
    r.setAttribute('class', `pic${on ? ' on' : ''}`);
    r.dataset.pic = String(k);
    r.dataset.part = 'move';
    const title = document.createElementNS(SVG, 'title');
    title.textContent = k === 'crop' ? 'برش تصویر صفحه: بزنید و بکشید' : 'تصویر: بزنید تا انتخاب شود، بکشید تا جابه‌جا شود';
    r.append(title);
    layer.append(r);
    const tag = document.createElementNS(SVG, 'text');
    tag.setAttribute('x', String(x1)); tag.setAttribute('y', String(Math.max(unit * 1.4, y0 - unit * 0.4))); // just over the box, at its right
    tag.setAttribute('class', 'pic-tag');
    tag.textContent = k === 'crop' ? 'برش' : `تصویر ${fa.format(Number(k) + 1)}`;
    layer.append(tag);
    if (!on) continue;
    for (const [part, hx, hy] of [['nw', x0, y0], ['ne', x1, y0], ['sw', x0, y1], ['se', x1, y1], ['n', (x0 + x1) / 2, y0], ['s', (x0 + x1) / 2, y1], ['w', x0, (y0 + y1) / 2], ['e', x1, (y0 + y1) / 2]]) {
      const h = document.createElementNS(SVG, 'rect');
      h.setAttribute('x', String(Number(hx) - unit / 2)); h.setAttribute('y', String(Number(hy) - unit / 2));
      h.setAttribute('width', String(unit)); h.setAttribute('height', String(unit));
      h.setAttribute('class', `handle h-${part}`);
      h.dataset.pic = String(k);
      h.dataset.part = String(part);
      layer.append(h);
    }
  }
}

/** A dashed tie from each picture's caption lines to the picture. @param {any} p @param {any} d @param {SVGSVGElement} layer */
function drawCaptions(p, d, layer) {
  if (picturePage(p, d)) return;
  const pics = picsOf(p, d), caps = capsOf(p, d), records = p.result.records;
  pics.forEach(([x0, y0, x1, y1], k) => {
    for (const row of caps[k] ?? []) {
      const rec = records[row];
      if (!rec) continue;
      const [a0, b0, a1, b1] = rec.bbox;
      const cx = (a0 + a1) / 2, cy = b0 > y1 ? b0 : b1 < y0 ? b1 : (b0 + b1) / 2;
      const px = Math.min(Math.max(cx, x0), x1), py = cy > y1 ? y1 : cy < y0 ? y0 : (y0 + y1) / 2;
      const path = document.createElementNS(SVG, 'path');
      path.setAttribute('d', `M ${cx} ${cy} L ${px} ${py}`);
      path.setAttribute('class', 'cap-tie');
      layer.append(path);
      const r = document.createElementNS(SVG, 'rect');
      r.setAttribute('x', String(a0 - 3)); r.setAttribute('y', String(b0 - 3));
      r.setAttribute('width', String(a1 - a0 + 6)); r.setAttribute('height', String(b1 - b0 + 6));
      r.setAttribute('class', `cap-of${S.capFor === k ? ' on' : ''}`);
      layer.append(r);
    }
  });
}

/** The parts of the page in reading order, as the person drew them. @param {any} p @param {any} d @returns {number[][]} */
const blocksOf = (p, d) => setOf(p, 'blocks') ?? [];

/** @param {any} p @param {any} d @param {SVGSVGElement} layer */
function drawOrder(p, d, layer) {
  const size = p.height / 30;
  blocksOf(p, d).forEach(([x0, y0, x1, y1], k) => {
    const r = document.createElementNS(SVG, 'rect');
    r.setAttribute('x', String(x0)); r.setAttribute('y', String(y0));
    r.setAttribute('width', String(x1 - x0)); r.setAttribute('height', String(y1 - y0));
    r.setAttribute('class', `order${S.order ? ' on' : ''}`);
    const t = document.createElementNS(SVG, 'text');
    t.setAttribute('x', String(x1 - size * 0.6)); t.setAttribute('y', String(y0 + size));
    t.setAttribute('class', 'order-tag');
    t.style.fontSize = `${size}px`;
    t.textContent = fa.format(k + 1);
    layer.append(r, t);
  });
}

/** The menu while the reading order is drawn. @param {any} p @param {any} d */
function orderPop(p, d) {
  const pop = $('#pop'), n = blocksOf(p, d).length;
  pop.dataset.rows = '';
  pop.innerHTML = `<div class="row"><b>ترتیب خواندن</b><span class="muted">کادر ۱ اول خوانده می‌شود، بعد کادر ۲ و… در صفحه‌ی دوستونه، اول ستون راست را بکشید. خط‌های بیرون کادرها اگر بالای همه باشند پیش از آن‌ها می‌آیند، وگرنه بعد از آن‌ها.</span></div>`
    + `<div class="row">${n ? '<button id="order-last">حذف کادر آخر</button><button id="order-none">بدون کادر</button>' : ''}<button id="order-done" class="primary">پایان</button></div>`;
  pop.hidden = false;
  const set = (/** @type {number[][] | null} */ list) => edit(p, { page: { blocks: list?.length ? list : null } });
  pop.querySelector('#order-last')?.addEventListener('click', () => set(blocksOf(p, d).slice(0, -1)));
  pop.querySelector('#order-none')?.addEventListener('click', () => set(null));
  pop.querySelector('#order-done')?.addEventListener('click', () => { S.order = false; draw(); });
}

/** The menu of a box drawn where nothing was read. @param {any} p @param {any} d */
function gapPop(p, d) {
  const pop = $('#pop'), box = /** @type {number[]} */ (S.gap);
  pop.dataset.rows = '';
  pop.innerHTML = '<div class="row"><b>این‌جا خطی خوانده نشده</b><span class="muted">اگر متنی جا افتاده، برنامه همین کادر را می‌خواند و به متن می‌افزاید.</span></div>'
    + '<div class="row"><button id="gap-read" class="primary">خواندن و افزودن این خط</button><button id="gap-pic">تصویر است</button><button id="gap-no">هیچ‌کدام</button></div>';
  pop.hidden = false;
  pop.querySelector('#gap-read')?.addEventListener('click', () => addLine(p, box));
  pop.querySelector('#gap-pic')?.addEventListener('click', () => { S.gap = null; setPic(p, d, null, box); });
  pop.querySelector('#gap-no')?.addEventListener('click', () => { S.gap = null; draw(); });
}

/** Read what stands in BOX of page P and add it to the page's lines. @param {any} p @param {number[]} box */
async function addLine(p, box) {
  if (S.adding) return;
  const gen = S.gen;
  S.adding = true;
  S.addLine = false;
  S.gap = null;
  S.sel = [];
  draw();
  try {
    const img = await host.pageImage(p);
    const others = Object.values(rowsOf(p)).map((r) => r.bbox);
    const r = await host.ocr({ type: 'box', name: p.name, width: img.width, height: img.height, data: img.data.buffer, box, others }, [img.data.buffer]);
    if (gen !== S.gen) return; // another book was opened meanwhile
    if (!r.bbox) { host.status('در این کادر متن تازه‌ای نیست: یا خالی است یا خطش از پیش خوانده شده.', true); return; }
    // the person vouches for the line, so the converter must not drop it as a bad reading; read as nothing, it is theirs to type
    const lines = (r.records.length ? r.records : [{ page: p.name, column: 0, bbox: r.bbox, text: '؟', words: [] }]).map((/** @type {any} */ x) => ({ ...x, conf: 100 }));
    const first = p.result.records.length, d = S.view?.pages?.[p.index];
    if (!d) return;
    edit(p, { page: { added: [...addedOf(p), ...lines] } });
    syncAdded(p);
    lines.forEach((/** @type {any} */ _, /** @type {number} */ k) => { d.lines[first + k] ??= { r: 'body', p: false }; }); // until the build says
    if (host.current() === p) S.sel = lines.map((/** @type {any} */ _, /** @type {number} */ k) => first + k);
  } catch (e) {
    host.status(`خط خوانده نشد: ${e instanceof Error ? e.message : e}`, true);
  } finally {
    S.adding = false;
    draw();
  }
}

/** The menu of the picked picture. @param {any} p @param {any} d */
function picPop(p, d) {
  const pop = $('#pop');
  pop.dataset.rows = '';
  const page = picturePage(p, d);
  const turn = turnOf(p, d);
  let html = `<div class="row"><b>${page ? 'برش تصویر صفحه' : 'تصویر'}</b><span class="muted">گوشه‌ها و لبه‌ها را بکشید تا اندازه عوض شود؛ وسط را بکشید تا جابه‌جا شود.</span></div><div class="row">`;
  if (page) {
    html += `<button id="pic-left" title="۹۰ درجه پادساعتگرد">⟲ چرخش</button><button id="pic-right" title="۹۰ درجه ساعتگرد">⟳ چرخش</button>`
      + `<span class="muted">${turn ? `${fa.format(turn)} درجه` : ''}</span><button id="pic-whole" title="همه‌ی صفحه تصویر شود">همه‌ی صفحه</button>`;
  } else {
    html += `<button id="pic-del" title="این بخش تصویر نیست (Delete)">حذف تصویر <kbd>Del</kbd></button>`;
    const k = /** @type {number} */ (S.pic), rows = capsOf(p, d)[k] ?? [];
    const text = rows.map((r) => { const dec = d.lines?.[r]; return dec?.x || p.result.records[r]?.text || ''; }).join(' ');
    html += `</div><div class="row"><span>زیرنویس: ${text ? `«${esc(text)}»` : '<span class="muted">ندارد</span>'}</span>`
      + `<button id="pic-cap" class="${S.capFor === k ? 'on' : ''}" title="روی خط زیرنویس بزنید تا به این تصویر وصل شود">${S.capFor === k ? 'پایان انتخاب زیرنویس' : text ? 'تغییر زیرنویس' : 'وصل کردن زیرنویس'}</button>`;
  }
  html += `</div><div class="row foot"><span class="muted">Esc: بستن</span></div>`;
  pop.innerHTML = html;
  pop.hidden = false;
  pop.querySelector('#pic-del')?.addEventListener('click', () => setPic(p, d, S.pic, null));
  pop.querySelector('#pic-cap')?.addEventListener('click', () => { S.capFor = S.capFor === S.pic ? null : /** @type {number} */ (S.pic); draw(); });
  const rotate = (/** @type {number} */ by) => edit(p, { page: { rotate: (((turn + by) % 360) + 360) % 360 } });
  pop.querySelector('#pic-left')?.addEventListener('click', () => rotate(-90));
  pop.querySelector('#pic-right')?.addEventListener('click', () => rotate(90));
  pop.querySelector('#pic-whole')?.addEventListener('click', () => setPic(p, d, 'crop', [0, 0, p.width, p.height]));
}

/** The shortest run of words ending at word I that occurs once in the line (where the marker goes). @param {string} text @param {any[]} words @param {number} i */
function uniquePhrase(text, words, i) {
  const tok = words[i].text, cut = tok.search(/[0-9۰-۹٠-٩]/);
  const last = cut > 0 ? tok.slice(0, cut) : tok;
  for (let k = 1; k <= Math.min(4, i + 1); k++) {
    const phrase = [...words.slice(i - k + 1, i).map((w) => w.text), last].join(' ');
    const first = text.indexOf(phrase);
    if (first >= 0 && text.indexOf(phrase, first + 1) < 0) return phrase;
  }
  return last;
}

/**
 * The note being tied gets its marker after word WI of line ROW; moved there, it leaves the place it
 * had (and the OCR's digits there become text again).
 * @param {any} p @param {any} d @param {number} row @param {number} wi
 */
function placeMarker(p, d, row, wi) {
  const { num, from, i } = S.linking;
  S.linking = null;
  const marks = pageMarks(p, d);
  const rec = p.result.records[row];
  const phrase = uniquePhrase(d.lines?.[row]?.x || rec.text, rec.words, wi);
  /** @type {Record<number, any>} */
  const lines = {};
  let here = [...(marks.get(row) ?? [])];
  if (from !== undefined) {
    const there = [...(marks.get(from) ?? [])];
    there.splice(i, 1);
    if (from === row) here = there; else lines[from] = marksEdit(p, d, from, there);
  }
  here = here.filter((x) => x.num !== num);
  here.push({ num, word: phrase });
  lines[row] = marksEdit(p, d, row, here);
  S.sel = [row];
  edit(p, { lines });
}

/** Take marker I of line ROW away: its digits are text. @param {number} row @param {number} i */
function removeMark(row, i) {
  const now = decidedNow();
  if (!now) return;
  const list = [...(pageMarks(now.p, now.d).get(row) ?? [])];
  list.splice(i, 1);
  S.linking = null;
  edit(now.p, { lines: { [row]: marksEdit(now.p, now.d, row, list) } });
}

// ---- the line editor -------------------------------------------------------------------------------

/** @param {any} p @param {any} d */
function placePop(p, d) {
  const pop = $('#pop');
  if (S.order) { orderPop(p, d); return; }
  if (S.gap) { gapPop(p, d); return; }
  if (S.pic !== null && !S.drawPic) { picPop(p, d); return; }
  if (S.tbl !== null && !S.drawPic) { tablePop(p, d); return; }
  if (!S.sel.length || S.cut) { pop.hidden = true; return; }
  const typing = document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);
  if (typing && pop.contains(document.activeElement) && !pop.hidden && pop.dataset.rows === S.sel.join(',')) return; // being typed in
  pop.dataset.rows = S.sel.join(',');
  const recs = S.sel.map((r) => p.result.records[r]).filter(Boolean);
  const decs = S.sel.map((r) => d.lines?.[r] ?? { r: 'noise' });
  const one = decs.length === 1 ? decs[0] : null;
  const role = decs.every((x) => x.r === decs[0].r) ? decs[0].r : null;
  const all = S.more || (role !== null && !COMMON.includes(role));
  let html = `<div class="roles">${ROLES.slice(0, 13).filter(([r]) => all || COMMON.includes(r)).map(([r, name, k]) => `<button data-role="${r}" class="r-${r}${role === r ? ' on' : ''}" title="کلید ${k}">${name}<kbd>${k}</kbd></button>`).join('')}${all ? '' : '<button id="pop-more">نقش‌های دیگر…</button>'}</div>`;
  if (role === 'heading') {
    html += `<div class="row">سطح: ${[1, 2, 3].map((k) => `<button data-level="${k}" class="${(one?.l || decs[0].l || 2) === k ? 'on' : ''}">${fa.format(k)}<kbd>${k}</kbd></button>`).join('')}<span class="muted">۱ فصل، ۲ و ۳ زیربخش</span></div>`;
  }
  if (one && (role === 'note' || role === 'endnote')) {
    html += `<div class="row"><label>شماره‌ی پانویس <input id="pop-n" type="number" min="1" max="999" value="${one.n || ''}" placeholder="—" dir="ltr"></label>`
      + `<button id="pop-cont" class="${one.n ? '' : 'on'}" title="این خط دنباله‌ی پانویس پیشین است (در همین صفحه یا صفحه‌ی قبل)">ادامه‌ی پانویس پیشین</button></div>`;
  }
  if (one && (role === 'note' || role === 'endnote') && one.n) {
    // the note's marker in the text: tie it, or move it
    let from = null;
    for (const [row, list] of pageMarks(p, d)) list.forEach((x, i) => { if (x.num === one.n && !from) from = { from: row, i }; });
    const waiting = S.linking?.num === one.n;
    html += `<div class="row"><button id="pop-link" class="${waiting ? 'on' : ''}">${waiting ? 'روی واژه‌ی پیش از نشانه بزنید… (Esc)' : from ? 'جابه‌جا کردن نشانه‌ی این پانویس در متن' : 'پیوند به متن: جای نشانه را نشان دهید'}</button>`
      + `${from ? '' : '<span class="bad">این پانویس در متن نشانه ندارد</span>'}</div>`;
    pop.dataset.from = from ? JSON.stringify(from) : '';
  }
  if (one && role === 'caption' && !picturePage(p, d)) { // which picture this caption belongs to
    const pics = picsOf(p, d), caps = capsOf(p, d), row = S.sel[0];
    html += pics.length
      ? `<div class="row">زیرنویسِ تصویر: ${pics.map((_, k) => `<button data-capto="${k}" class="${(caps[k] ?? []).includes(row) ? 'on' : ''}" title="زدن دوباره پیوند را برمی‌دارد">${fa.format(k + 1)}</button>`).join('')}</div>`
      : '<div class="row"><span class="muted">روی این صفحه تصویری نیست: با «کادر تصویر» (g) دور تصویر کادر بکشید تا این زیرنویس را به آن وصل کنید.</span></div>';
  }
  if (role && PARA_ROLES.includes(role)) {
    html += `<div class="row"><label><input id="pop-p" type="checkbox" ${decs.every((x) => x.p) ? 'checked' : ''}> آغاز بند (پاراگراف)</label><kbd>p</kbd></div>`;
  }
  if (one) {
    const list = pageMarks(p, d).get(S.sel[0]) ?? [];
    const marks = list.map((x, i) => {
      const moving = S.linking && S.linking.from === S.sel[0] && S.linking.i === i;
      return `<span class="chip${x.num == null ? ' bad' : ''}${moving ? ' on' : ''}">${x.num == null ? `«${esc(x.mark ?? '?')}» بی‌پانویس` : `پانویس ${fa.format(x.num)}`}${x.word ? ` ← ${esc(x.word)}` : ''}`
        + (x.num != null ? `<button data-move="${i}" title="جای این نشانه را عوض کنید: بعد روی واژه‌ی تازه بزنید">${moving ? 'روی واژه‌ی تازه بزنید…' : 'جابه‌جا'}</button>` : '')
        + `<button data-unmark="${i}" title="این نشانه نیست: عدد، متن معمولی بماند">حذف</button></span>`;
    }).join('');
    if (marks) html += `<div class="row marks">نشانه‌ها: ${marks}</div>`;
    html += `<div class="row text"><input id="pop-x" value="${esc(one.x || recs[0].text)}" dir="auto" title="متن درست این خط"><button id="pop-x-ok">اصلاح متن</button></div>`;
  }
  html += `<div class="row foot"><span class="muted">${fa.format(S.sel.length)} خط · Shift+کلیک یا کشیدن کادر برای چند خط · Esc</span></div>`;
  pop.innerHTML = html;
  pop.hidden = false;
  pop.querySelector('#pop-more')?.addEventListener('click', () => { S.more = true; draw(); });
  for (const b of pop.querySelectorAll('[data-role]')) b.addEventListener('click', () => setRole(/** @type {HTMLElement} */ (b).dataset.role ?? 'body'));
  for (const b of pop.querySelectorAll('[data-level]')) b.addEventListener('click', () => setLevel(Number(/** @type {HTMLElement} */ (b).dataset.level)));
  for (const b of pop.querySelectorAll('[data-capto]')) b.addEventListener('click', () => toggleCaption(p, d, Number(/** @type {HTMLElement} */ (b).dataset.capto), S.sel[0]));
  for (const b of pop.querySelectorAll('[data-unmark]')) b.addEventListener('click', () => removeMark(S.sel[0], Number(/** @type {HTMLElement} */ (b).dataset.unmark)));
  for (const b of pop.querySelectorAll('[data-move]')) {
    b.addEventListener('click', () => {
      const i = Number(/** @type {HTMLElement} */ (b).dataset.move), x = (pageMarks(p, d).get(S.sel[0]) ?? [])[i];
      S.linking = S.linking?.from === S.sel[0] && S.linking.i === i ? null : { num: x.num, from: S.sel[0], i };
      draw();
    });
  }
  const n = /** @type {HTMLInputElement | null} */ (pop.querySelector('#pop-n'));
  n?.addEventListener('change', () => { const p2 = host.current(); edit(p2, { lines: { [S.sel[0]]: { n: Number(n.value) || 0 } } }); });
  pop.querySelector('#pop-cont')?.addEventListener('click', () => edit(host.current(), { lines: { [S.sel[0]]: { n: 0 } } }));
  pop.querySelector('#pop-link')?.addEventListener('click', () => {
    const num = one?.n;
    if (!num) return;
    S.linking = S.linking?.num === num ? null : { num, ...(pop.dataset.from ? JSON.parse(pop.dataset.from) : {}) };
    draw();
  });
  const para = /** @type {HTMLInputElement | null} */ (pop.querySelector('#pop-p'));
  para?.addEventListener('change', () => togglePara(para.checked));
  const x = /** @type {HTMLInputElement | null} */ (pop.querySelector('#pop-x'));
  // a line left out for being misread belongs to the text once it is put right
  const typed = () => ({ x: x?.value.trim() || null, ...(role === 'noise' && x?.value.trim() ? { r: 'body' } : {}) });
  const fix = () => { if (x) edit(host.current(), { lines: { [S.sel[0]]: typed() } }); };
  pop.querySelector('#pop-x-ok')?.addEventListener('click', fix);
  x?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { fix(); x.defaultValue = x.value; }
    if (e.key === 'Escape') x.value = x.defaultValue; else e.stopPropagation();
  });
  // left for elsewhere on the page: what was typed is kept (a button of the menu or the card takes it itself)
  const [page, row] = [p, S.sel[0]];
  x?.addEventListener('focusout', (e) => {
    const to = /** @type {Node | null} */ (e.relatedTarget);
    if (x.value === x.defaultValue || !x.isConnected || (to && (pop.contains(to) || $('#issue-card').contains(to)))) return;
    x.defaultValue = x.value;
    if (host.current() === page) edit(page, { lines: { [row]: typed() } });
  });
  n?.addEventListener('keydown', (e) => { if (e.key !== 'Escape') e.stopPropagation(); });
}

/** A note number from the start of a line's text (0 if none). @param {string} text */
function leadNumber(text) {
  const m = (text || '').trim().match(/^[\s'"(\[\-–.]*([0-9۰-۹٠-٩]{1,3})/);
  if (!m) return 0;
  return Number(m[1].replace(/[۰-۹]/g, (c) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(c))).replace(/[٠-٩]/g, (c) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c))));
}

/** The page's footnotes begin at height Y: the lines below it are notes, notes above it text. @param {any} p @param {any} d @param {number} y */
function cutAt(p, d, y) {
  S.cut = false;
  $('#book-cut').classList.remove('on');
  /** @type {Record<number, any>} */
  const lines = {};
  for (const [rowKey, rec] of Object.entries(rowsOf(p))) {
    const row = Number(rowKey), dec = d.lines?.[row] ?? { r: 'noise' };
    if (['header', 'pagenum', 'noise', 'figure', 'table'].includes(dec.r)) continue;
    if (rec.bbox[1] >= y - 2) { if (dec.r !== 'note') lines[row] = { r: 'note', n: leadNumber(dec.x || rec.text) }; }
    else if (dec.r === 'note') lines[row] = { r: 'body' };
  }
  if (Object.keys(lines).length) edit(p, { lines }); else draw();
}

/** @param {string} role */
function setRole(role) {
  const now = decidedNow();
  if (!now || !S.sel.length) return;
  const { p, d } = now;
  /** @type {Record<number, any>} */
  const lines = {};
  for (const row of S.sel) {
    const dec = d.lines?.[row] ?? {};
    const f = /** @type {Record<string, any>} */ ({ r: role });
    if (role === 'heading' && !dec.l) f.l = 2;
    if ((role === 'note' || role === 'endnote') && dec.r !== role) f.n = leadNumber(dec.x || p.result.records[row].text);
    lines[row] = f;
  }
  // text typed in the menu and not saved yet goes with it
  const x = /** @type {HTMLInputElement | null} */ ($('#pop:not([hidden]) #pop-x'));
  if (x && S.sel.length === 1 && $('#pop').dataset.rows === String(S.sel[0]) && x.value !== x.defaultValue) lines[S.sel[0]].x = x.value.trim() || null;
  edit(p, { lines });
}

/** @param {number} k */
function setLevel(k) {
  const now = decidedNow();
  if (now && S.sel.length) edit(now.p, { lines: Object.fromEntries(S.sel.map((r) => [r, { r: 'heading', l: k }])) });
}

/** @param {boolean} [on] */
function togglePara(on) {
  const now = decidedNow();
  if (!now) return;
  const rows = S.sel.filter((r) => PARA_ROLES.includes(now.d.lines?.[r]?.r));
  if (!rows.length) return;
  const value = on ?? !rows.every((r) => now.d.lines[r].p);
  edit(now.p, { lines: Object.fromEntries(rows.map((r) => [r, { p: value }])) });
}


// ---- beside the page: the EPUB, the notes, the page's kind ----------------------------------------

/** @param {{ p: any, d: any } | null} now */
function renderSide(now) {
  const side = $('#book-side');
  if (!S.on) return;
  const info = $('#book-page');
  if (!now) {
    info.textContent = host.current()?.status === 'done' ? 'کتاب هنوز با این صفحه ساخته نشده…' : 'این صفحه هنوز خوانده نشده.';
    $('#book-notes').replaceChildren();
    return;
  }
  const { p, d } = now;
  if (info.contains(document.activeElement) && info.dataset.page === String(p.index)) return; // being typed in
  info.dataset.page = String(p.index);
  info.innerHTML = '';
  const type = document.createElement('select');
  type.title = 'نوع صفحه';
  for (const [v, name] of PAGE_TYPES) type.add(new Option(name, v, false, v === d.type));
  type.onchange = () => edit(p, { page: { type: type.value } });
  const pn = document.createElement('input');
  pn.type = 'text'; pn.dir = 'ltr'; pn.size = 4; pn.title = 'شماره‌ی چاپی صفحه';
  pn.value = d.n != null ? String(d.n) : '';
  pn.placeholder = '—';
  pn.onchange = () => edit(p, { page: { pn: pn.value.trim() || null } });
  pn.onkeydown = (e) => e.stopPropagation();
  const l1 = document.createElement('label'); l1.append('نوع ', type);
  const l2 = document.createElement('label'); l2.append('شماره‌ی چاپی ', pn);
  info.append(l1, l2);
  // the page's notes
  const list = $('#book-notes');
  list.replaceChildren();
  for (const n of d.notes ?? []) {
    const el = document.createElement('div');
    el.className = `note ${n.how}`;
    const num = document.createElement('b');
    num.textContent = fa.format(n.num);
    const text = document.createElement('span');
    text.textContent = n.text;
    el.append(num, text);
    el.onclick = (e) => {
      if (/** @type {HTMLElement} */ (e.target).tagName === 'BUTTON') return;
      const row = Object.entries(d.lines ?? {}).find(([, x]) => x.r === 'note' && x.n === n.num)?.[0];
      if (row !== undefined) { S.sel = [Number(row)]; draw(); }
    };
    {
      const b = document.createElement('button');
      const marks = pageMarks(p, d);
      /** @type {any} */
      let from = null;
      for (const [row, list] of marks) list.forEach((x, i) => { if (x.num === n.num && !from) from = { from: row, i }; });
      b.textContent = S.linking?.num === n.num ? 'روی واژه‌ی پیش از نشانه بزنید…' : from ? 'جابه‌جا کردن نشانه' : 'پیوند به متن';
      b.onclick = () => { S.linking = S.linking?.num === n.num ? null : { num: n.num, ...(from ?? {}) }; S.sel = []; draw(); };
      el.append(b);
    }
    list.append(el);
  }
  if (!(d.notes ?? []).length) {
    const e = document.createElement('p'); e.className = 'muted'; e.textContent = 'این صفحه پانویس ندارد.';
    list.append(e);
  }
  if (S.tab === 'toc') renderToc();
  void side;
}

/** Show PDF page PDF and select ROWS on it (a contents entry's heading lines). @param {number} pdf @param {number[]} rows */
function showLines(pdf, rows) {
  const p = pageOf(pdf);
  if (!p) return;
  if (p !== host.current()) host.show(p);
  S.sel = [...rows];
  S.linking = null;
  draw();
  const see = () => $(`#book-layer rect[data-row="${rows[0]}"]`)?.scrollIntoView({ block: 'center' });
  requestAnimationFrame(see);
  // a page just opened gets its height with its picture
  const img = /** @type {HTMLImageElement} */ ($('#sheet-img'));
  img.addEventListener('load', () => { if (host.current() === p && S.sel.includes(rows[0])) see(); }, { once: true });
}

/** The book's table of contents, as the EPUB will have it, and the printed contents' entries not found in the text. */
function renderToc() {
  const box = $('#book-toc');
  if (box.hidden || !S.view) return;
  if (box.contains(document.activeElement) && document.activeElement?.tagName === 'INPUT') return;
  const scroll = box.scrollTop;
  box.replaceChildren();
  const help = document.createElement('p');
  help.className = 'help';
  help.textContent = 'فهرست کتاب، همان‌طور که در EPUB می‌آید. روی هر سرفصل بزنید تا صفحه و خطش باز شود. ۱: فصل، ۲: زیربخش (در فهرست زیر فصل می‌آید)، ۳: عنوان کوچک (در فهرست نمی‌آید)، ✕: سرفصل نیست. '
    + 'برای افزودن سرفصل، خط را روی صفحه انتخاب کنید و h (یا ۱ و ۲) بزنید.' + (S.stale ? ' (تغییرها در حال اعمال…)' : '');
  box.append(help);
  const here = host.current()?.index;
  const toc = S.view.toc ?? [];
  if (!toc.length) {
    const e = document.createElement('p'); e.className = 'muted'; e.textContent = 'هنوز فصلی پیدا نشده: کتاب یک بخش است.';
    box.append(e);
  }
  for (const e of toc) {
    const el = document.createElement('div');
    el.className = `item d${Math.min(2, e.depth)}${e.part ? ' part' : ''}${e.pdf === here && e.pdf != null ? ' here' : ''}${e.rows.length ? '' : ' lost'}`;
    const t = document.createElement('span'); t.className = 't'; t.textContent = e.title || '(بی‌عنوان)';
    const pg = document.createElement('span'); pg.className = 'pg';
    pg.textContent = e.pdf != null ? `ص ${fa.format(e.pdf)}` : '';
    pg.title = e.n != null ? `صفحه‌ی چاپی ${e.n}` : '';
    el.append(t);
    const p = e.pdf != null ? pageOf(e.pdf) : null;
    if (p && e.rows.length) {
      const acts = document.createElement('span'); acts.className = 'acts';
      for (const [k, name] of [[1, 'فصل'], [2, 'زیربخش'], [3, 'عنوان کوچک']]) {
        const b = document.createElement('button');
        b.textContent = fa.format(k); b.title = name;
        if (e.level === k) b.className = 'on';
        b.onclick = (ev) => { ev.stopPropagation(); edit(p, { lines: Object.fromEntries(e.rows.map((r) => [r, { r: 'heading', l: k }])) }); };
        acts.append(b);
      }
      const x = document.createElement('button');
      x.textContent = '✕'; x.title = 'سرفصل نیست: متن معمولی شود';
      x.onclick = (ev) => { ev.stopPropagation(); edit(p, { lines: Object.fromEntries(e.rows.map((r) => [r, { r: 'body' }])) }); };
      acts.append(x);
      el.append(acts);
    } else if (!e.part) el.title = 'خط این سرفصل روی صفحه پیدا نشد (عنوان از فهرست چاپی آمده یا از چند خط ساخته شده)';
    el.append(pg);
    el.onclick = () => { if (e.pdf != null) showLines(e.pdf, e.rows); };
    box.append(el);
  }
  const lost = (S.view.issues ?? []).filter((/** @type {any} */ x) => x.kind === 'contents');
  if (lost.length) {
    const h = document.createElement('h4');
    h.textContent = 'در فهرست چاپی کتاب هست، ولی در متن پیدا نشد';
    box.append(h);
    for (const x of lost) {
      const el = document.createElement('div');
      el.className = 'item missing';
      const t = document.createElement('span'); t.className = 't'; t.textContent = x.text;
      const pg = document.createElement('span'); pg.className = 'pg';
      pg.textContent = x.detail?.page != null ? `ص چاپی ${fa.format(x.detail.page)}` : '';
      el.append(t, pg);
      el.title = x.pdf != null ? 'به صفحه‌ای که فهرست چاپی می‌گوید بروید و خط عنوان را با h سرفصل کنید' : 'صفحه‌ای با این شماره‌ی چاپی خوانده نشده';
      el.onclick = () => { if (x.pdf != null) showLines(x.pdf, []); };
      box.append(el);
    }
  }
  box.scrollTop = scroll;
}

let previewToken = 0;
async function renderPreview() {
  const p = host.current();
  const frame = /** @type {HTMLIFrameElement} */ ($('#book-preview'));
  const none = $('#book-preview-none');
  if (!S.on || !p || !S.view) return;
  const token = ++previewToken;
  const r = await call({ type: 'preview', index: p.index });
  if (token !== previewToken) return;
  none.hidden = Boolean(r.html);
  frame.hidden = !r.html;
  if (!r.html) return;
  const html = r.html.replace('</head>', `<style>body{margin:1rem 1.5rem} .pdf-here{background:rgba(30,110,200,.08);outline:2px solid rgba(30,110,200,.35);outline-offset:4px}</style></head>`);
  frame.onload = () => {
    const doc = frame.contentDocument;
    // keys pressed with the preview in focus work as on the page
    doc?.addEventListener('keydown', (e) => { if (e.key === 'F1') e.preventDefault(); document.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, code: e.code, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey })); });
    const a = doc?.getElementById(`pdf-${p.index}`);
    if (!doc || !a) return;
    // mark what this page holds: the blocks from its anchor up to where another page's begins
    let el = /** @type {Element | null} */ (a.parentElement && a.parentElement !== doc.body ? a.parentElement : a.nextElementSibling);
    if (el && el !== a) el.classList.add('pdf-here');
    for (el = el?.nextElementSibling ?? null; el; el = el.nextElementSibling) {
      if (el.id.startsWith('pdf-') || el.querySelector('[id^="pdf-"]')) break;
      el.classList.add('pdf-here');
    }
    a.scrollIntoView({ block: 'start' });
  };
  frame.addEventListener('load', () => showPictures(frame, token), { once: true });
  frame.srcdoc = html;
}

/** Pictures cut for the preview, by what was cut (page, box, turn): object URLs, the latest kept. @type {Map<string, string>} */
const cut = new Map();

/** Put the real pictures in the preview in place of its grey boxes. @param {HTMLIFrameElement} frame @param {number} token */
async function showPictures(frame, token) {
  const doc = frame.contentDocument;
  if (!doc) return;
  for (const img of doc.querySelectorAll('img[data-pic]')) {
    if (token !== previewToken) return;
    const spec = /** @type {HTMLElement} */ (img).dataset.pic ?? '';
    let url = cut.get(spec);
    if (!url) {
      try {
        const { bytes, type } = await picture(JSON.parse(spec));
        url = URL.createObjectURL(new Blob([bytes], { type }));
      } catch { continue; } // the page is not at hand: the grey box stays
      cut.set(spec, url);
      if (cut.size > 60) { const [k, old] = cut.entries().next().value; URL.revokeObjectURL(old); cut.delete(k); }
    } else { cut.delete(spec); cut.set(spec, url); }
    /** @type {HTMLImageElement} */ (img).src = url;
  }
}

// ---- the issues ----------------------------------------------------------------------------------------

function openIssues() {
  // a line the person left out themselves is no question
  const mine = (/** @type {any} */ x) => x.kind === 'dropped' && S.corrections.pages[x.pdf]?.lines.find((/** @type {any} */ l) => l.i === x.detail.row)?.h?.includes('r');
  // changes whose line is no longer found on the page read again
  const lost = Object.entries(S.view ? S.corrections.pages : {}).flatMap(([pdf, c]) => (pageOf(Number(pdf)) ? c.unfound ?? [] : []).map((/** @type {any} */ it) => (
    { id: `unfound:${pdf}:${it.b}:${it.o}`, kind: 'unfound', group: 'lines', pdf: Number(pdf), text: it.x ?? it.o ?? '', detail: {} })));
  return [...lost, ...(S.view?.issues ?? [])].filter((/** @type {any} */ x) => !S.ignored.has(x.id) && !mine(x));
}

const reading = () => host.docs.some((d) => d.pages.some((/** @type {any} */ p) => p.status === 'waiting' || p.status === 'reading'));

/** How far the reading is: the first step. */
export function progress() {
  if (!S.on) return;
  const pages = host.docs.flatMap((d) => d.pages);
  const left = pages.filter((p) => p.status === 'waiting' || p.status === 'reading').length;
  const open = openIssues().length;
  const el = $('#step-read');
  el.classList.toggle('done', !left);
  $('#step-read small').textContent = left ? `${fa.format(pages.length - left)} از ${fa.format(pages.length)}` : '✓';
  $('#step-check small').textContent = !S.view ? '' : open ? `${fa.format(open)} مورد` : left ? '' : '✓';
  $('#step-check').classList.toggle('done', Boolean(S.view) && !left && !open);
  $('#step-check').classList.toggle('now', Boolean(S.view) && open > 0);
  $('#step-out').classList.toggle('now', Boolean(S.view) && !left && !open);
  el.classList.toggle('now', Boolean(left) && !(S.view && open));
}

function renderIssues() {
  const bar = $('#issues');
  bar.hidden = !S.on || !host.docs.length;
  if (bar.hidden) return;
  const all = openIssues();
  progress();
  const counts = $('#issue-counts');
  counts.replaceChildren();
  for (const id of ['#issue-prev', '#issue-next']) $(id).hidden = !all.length;
  if (!S.view) counts.textContent = 'کتاب با اولین صفحه‌ها ساخته می‌شود…';
  else if (!all.length) counts.textContent = reading() ? 'تا این‌جا موردی نیست.' : 'موردی نمانده؛ می‌توانید EPUB را بگیرید.';
  for (const [g, name] of Object.entries(GROUPS)) {
    const n = all.filter((/** @type {any} */ x) => x.group === g).length;
    if (!n) continue;
    const b = document.createElement('button');
    b.className = 'chip';
    b.textContent = `${name} ${fa.format(n)}`;
    b.onclick = () => go(all.findIndex((/** @type {any} */ x) => x.group === g));
    counts.append(b);
  }
  // the issue looked at keeps its place: solved ones before it left the list
  if (S.issueAt) {
    const k = all.findIndex((/** @type {any} */ x) => x.id === S.issueAt.id);
    if (k >= 0) { S.issue = k; S.issueAt = all[k]; }
  }
  $('#book-tabs [data-tab=issues]').textContent = `موارد${all.length ? ` (${fa.format(all.length)})` : ''}`;
  // a dot on every page with something open
  const per = new Map();
  for (const x of all) if (x.pdf != null) per.set(x.pdf, (per.get(x.pdf) ?? 0) + 1);
  for (const p of host.docs.flatMap((d) => d.pages)) p.el?.toggleAttribute('data-issues', per.has(p.index));
  renderCard();
  if (S.tab === 'issues') renderIssueList();
}

const solved = () => S.issueAt && !openIssues().some((/** @type {any} */ x) => x.id === S.issueAt.id);

/** The next (BY 1) or previous issue; one solved left the list, and the next has its place. @param {number} by */
function goBy(by) { go(solved() && by > 0 ? S.issue : S.issue + by); }

/** This issue is no error: not shown again, and on to the next. @param {any[]} list */
function accept(list) {
  for (const x of list) S.ignored.add(x.id);
  keep();
  const next = S.issue;
  renderIssues();
  if (openIssues().length) go(Math.max(0, next)); else { S.issueAt = null; renderCard(); }
}

/** The rows of the note NUM on a page: its first line and those that go on with it. @param {any} p @param {any} d @param {number} num */
function noteRows(p, d, num) {
  const rows = Object.entries(d.lines).filter(([, l]) => l.r === 'note').map(([k, l]) => ({ k: Number(k), n: l.n || 0, y: p.result.records[k]?.bbox[1] ?? 0 })).sort((a, b) => a.y - b.y);
  const at = rows.findIndex((x) => x.n === num);
  if (at < 0) return [];
  let end = at + 1;
  while (end < rows.length && !rows[end].n) end++;
  return rows.slice(at, end).map((x) => x.k);
}

/** What can be done about issue X on its page: [label, what it does, main]. @param {any} x @returns {[string, () => void, boolean?][]} */
function waysOut(x) {
  const now = decidedNow();
  /** @type {[string, () => void, boolean?][]} */
  const out = [];
  if (now && now.p.index === x.pdf) {
    const { p, d } = now;
    if (x.kind === 'note') {
      const rows = noteRows(p, d, x.detail.num);
      out.push(['جای نشانه را در متن نشان می‌دهم', () => { S.sel = []; S.linking = { num: x.detail.num }; draw(); }, true]);
      if (rows.length) out.push(['این پانویس نیست، متن است', () => { S.sel = rows; setRole('body'); }]);
    } else if (x.kind === 'marker') {
      for (const [row, list] of pageMarks(p, d)) {
        const i = list.findIndex((m) => m.num == null && m.mark === x.detail.mark);
        if (i < 0) continue;
        const free = (d.notes ?? []).filter((/** @type {any} */ n) => n.how !== 'linked');
        free.slice(0, 3).forEach((/** @type {any} */ n, /** @type {number} */ k) => out.push([`نشانه‌ی پانویس ${fa.format(n.num)} است`, () => {
          const next = list.map((m, j) => (j === i ? { ...m, num: n.num } : m));
          edit(p, { lines: { [row]: marksEdit(p, d, row, next) } });
        }, !k]));
        out.push(['نشانه نیست، عدد معمولی است', () => removeMark(row, i)]);
        break;
      }
    } else if (x.kind === 'dropped') {
      out.push(['متن کتاب است', () => { S.sel = [x.detail.row]; setRole('body'); }, true]);
      out.push(['لازم نیست، نیاید', () => accept([x])]);
      return out;
    }
  }
  if (x.kind === 'left') {
    const p = pageOf(x.pdf);
    if (p && now?.p === p) out.push(['این صفحه هم در کتاب بیاید', () => edit(p, { page: { keep: true } })]);
    out.unshift(['تکراری است، نیاید', () => accept([x]), true]);
    const dup = openIssues().filter((/** @type {any} */ y) => y.kind === 'left');
    if (dup.length > 1) out.push([`همه‌ی ${fa.format(dup.length)} صفحه تکراری‌اند`, () => accept(dup)]);
    return out;
  }
  if (x.kind === 'contents') out.push(['دیدن فهرست کتاب', () => $('#book-tabs [data-tab=toc]').click(), true]);
  out.push(['درست است، رد شو', () => accept([x]), !out.length]);
  return out;
}

/** The card beside the page: what is wrong here and the ways out. */
function renderCard() {
  const card = $('#issue-card'), x = S.issueAt, cur = host.current();
  card.hidden = !S.on || !x || (x.pdf != null && x.pdf !== cur?.index);
  if (card.hidden) return;
  const all = openIssues(), gone = solved();
  card.classList.toggle('solved', Boolean(gone));
  $('#issue-pos').textContent = gone ? '✓' : `${fa.format(S.issue + 1)} از ${fa.format(all.length)}:`;
  $('#issue-now').textContent = gone ? (all.length ? 'این مورد حل شد.' : 'همه‌ی موردها حل شد.') : KIND_TEXT[x.kind]?.(x) ?? x.kind;
  const acts = $('#issue-acts');
  acts.replaceChildren();
  /** @type {[string, () => void, boolean?][]} */
  const ways = gone ? (all.length ? [['مورد بعدی', () => goBy(1), true]] : [['گرفتن EPUB', () => openExport(), true]]) : waysOut(x);
  for (const [label, act, main] of ways) {
    const b = document.createElement('button');
    b.textContent = label;
    if (main) b.className = 'primary';
    b.onclick = act;
    acts.append(b);
  }
}

/** Every open issue, by kind; the pages left out as second copies in one row. */
function renderIssueList() {
  const box = $('#book-issues'), all = openIssues(), top = box.scrollTop;
  const shut = new Map([...box.querySelectorAll('details')].map((d) => [d.dataset.group, !d.open]));
  box.replaceChildren();
  if (!all.length) {
    const e = document.createElement('p');
    e.className = 'muted';
    e.textContent = S.view ? 'مورد بازی نمانده.' : 'کتاب هنوز ساخته نشده.';
    box.append(e);
  }
  for (const [g, name] of Object.entries(GROUPS)) {
    const list = all.map((/** @type {any} */ x, /** @type {number} */ k) => ({ x, k })).filter(({ x }) => x.group === g);
    if (!list.length) continue;
    const group = document.createElement('details'), head = document.createElement('summary');
    group.dataset.group = g;
    group.open = shut.has(g) ? !shut.get(g) : g !== 'pages';
    head.textContent = `${name} (${fa.format(list.length)})`;
    group.append(head);
    for (const { x } of list) {
      const b = document.createElement('button');
      b.className = `item${S.issueAt?.id === x.id ? ' here' : ''}`;
      const pg = document.createElement('small');
      pg.textContent = x.pdf != null ? `ص ${fa.format(x.pdf)}` : '';
      b.append(pg, ` ${x.kind === 'dropped' ? x.text : KIND_TEXT[x.kind]?.(x) ?? x.kind}`);
      b.onclick = () => { const k = openIssues().findIndex((/** @type {any} */ y) => y.id === x.id); if (k >= 0) go(k); };
      group.append(b);
    }
    box.append(group);
  }
  box.scrollTop = top;
  box.querySelector('.here')?.scrollIntoView({ block: 'nearest' });
}

/** @param {number} k */
function go(k) {
  const all = openIssues();
  if (!all.length) return;
  S.issue = ((k % all.length) + all.length) % all.length;
  const x = S.issueAt = all[S.issue], p = x.pdf != null ? pageOf(x.pdf) : null;
  if (p) { host.show(p); p.el?.scrollIntoView({ block: 'nearest' }); }
  const d = p && S.view.pages[p.index];
  if (d) {
    const row = x.kind === 'dropped' ? x.detail.row
      : x.kind === 'note' ? Object.entries(d.lines).find(([, l]) => l.r === 'note' && (l.n || 0) === x.detail.num)?.[0]
        : x.kind === 'marker' ? findMarker(p.result.records, d, x.text)?.row : undefined;
    if (row !== undefined) showLines(p.index, [Number(row)]);
  }
  renderIssues();
}

// ---- the EPUB -------------------------------------------------------------------------------------------

/** The last step: the book's names, what is still open, and the file. */
function openExport() {
  const box = /** @type {HTMLDialogElement} */ ($('#export')), form = /** @type {HTMLFormElement} */ (box.querySelector('form'));
  const meta = S.corrections.book?.meta ?? {};
  for (const k of ['title', 'author', 'translator']) /** @type {any} */ (form.elements.namedItem(k)).value = meta[k] ?? (k === 'title' ? host.docs[0]?.stem ?? '' : '');
  const pages = host.docs.flatMap((d) => d.pages), left = pages.filter((p) => p.status !== 'done').length, open = openIssues().length;
  $('#export-note').textContent = [left ? `${fa.format(left)} صفحه هنوز خوانده نشده و در کتاب نخواهد بود.` : '', open ? `${fa.format(open)} مورد بررسی نشده. می‌توانید همین حالا EPUB را بگیرید و بعد برگردید.` : ''].join(' ');
  /** @type {HTMLButtonElement} */ ($('#export-go')).disabled = left === pages.length;
  box.returnValue = '';
  box.showModal();
}

async function saveEpub() {
  try {
    await fresh();
    host.status('ساختن EPUB (با تصویرها)…');
    const r = await call({ type: 'epub', meta: { title: host.docs[0]?.stem, ...(S.corrections.book?.meta ?? {}) } });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([r.bytes], { type: 'application/epub+zip' }));
    a.download = `${host.docs[0]?.stem ?? 'book'}.epub`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    host.status('EPUB آماده شد.');
    return r.bytes.length;
  } catch (e) {
    host.status(`EPUB ساخته نشد: ${e instanceof Error ? e.message : e}`, true);
  }
}

// ---- for an assistant -------------------------------------------------------------------------------

/** What agent.js works with: the page's own ways to look and change. */
export const tools = {
  S, KIND_TEXT, host: () => host, setMode, pageOf, rowsOf, openIssues, pageMarks, marksEdit, leadNumber, picsOf, capsOf, ownCaps, tablesOf, cropOf, turnOf, picturePage,
  behind, edit, editBook, undo, setPic, untable, addLine, cutAt, showLines, saveEpub, openBackups,
  preview: (/** @type {number} */ index) => call({ type: 'preview', index }),
  /** The corrections as they are, put aside before an assistant's first change. */
  async putAside() {
    await loadCorrections();
    if (S.kept.key) await shelf.backup(S.kept.key, review.clone({ ...S.corrections, ignored: [...S.ignored] }), 'agent');
  },
  /** Issue X is no error. @param {any} x */
  skip(x) { S.ignored.add(x.id); keep(); renderIssues(); },
};

// ---- mode, keys, setup -----------------------------------------------------------------------------

/** @param {boolean} on */
export function setMode(on) {
  S.on = on;
  try { localStorage.setItem('parisaocr-mode', on ? 'book' : 'text'); } catch { /* storage off */ }
  document.body.classList.toggle('book', on);
  for (const b of document.querySelectorAll('[data-mode]')) b.classList.toggle('on', (/** @type {HTMLElement} */ (b).dataset.mode === 'book') === on);
  $('#text').hidden = on || !host.docs.length;
  $('#book-side').hidden = !on || !host.docs.length;
  if (on) {
    loadCorrections();
    if (!S.view) later(10);
  }
  showKept();
  S.sel = [];
  renderIssues();
  draw();
  renderPreview();
}

/** The current page changed. */
export function pageShown() {
  if (!S.on) return;
  S.sel = [];
  S.linking = null;
  S.pic = null;
  S.tbl = null;
  S.drawPic = false;
  S.addLine = false;
  S.gap = null;
  S.order = false;
  S.capFor = null;
  draw();
  renderPreview();
}

/** The page without the converter's marks over it (again: with them). */
function bare() {
  const on = document.body.classList.toggle('bare');
  $('#book-bare').classList.toggle('on', on);
  if (on) $('#pop').hidden = true; else draw();
}

/** @param {Host} h */
export function init(h) {
  host = h;
  // the mode the person used last
  let mode = null;
  try { mode = localStorage.getItem('parisaocr-mode'); } catch { /* storage off */ }
  document.body.classList.toggle('book', mode === 'book');
  for (const b of document.querySelectorAll('[data-mode]')) b.classList.toggle('on', (/** @type {HTMLElement} */ (b).dataset.mode === 'book') === (mode === 'book'));
  for (const b of document.querySelectorAll('[data-mode]')) {
    b.addEventListener('click', () => setMode(/** @type {HTMLElement} */ (b).dataset.mode === 'book'));
  }
  const layer = $('#book-layer');
  // a click picks a line (Shift: adds it, or takes it out); a drag draws a box and picks every line
  // it touches (Shift: adds them)
  /** @type {{ x: number, y: number, cx: number, cy: number, row: number | null, box: SVGRectElement | null } | null} */
  let drag = null;
  const at = (/** @type {MouseEvent} */ e) => {
    const p = host.current(), r = layer.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * (p?.width ?? 1), ((e.clientY - r.top) / r.height) * (p?.height ?? 1)];
  };
  // a picture's box: drawn anew, moved, or resized by a handle
  /** @type {{ k: number | 'crop' | null, part: string, x: number, y: number, box: number[], now: number[], el: SVGRectElement | null, moved: boolean } | null} */
  let pic = null;
  let picDone = false; // the mouseup that ended a picture's drag is not a click on a line
  layer.addEventListener('mousedown', (e) => {
    picDone = false;
    if (e.button !== 0 || S.cut || S.linking) return;
    const now = decidedNow();
    if (!now) return;
    const t = /** @type {SVGElement} */ (e.target);
    const [x, y] = at(e);
    if (S.gap) { S.gap = null; draw(); }
    if (t.dataset?.tbl && !S.drawPic && !S.addLine && !S.order && S.capFor === null) { // a table the converter found
      e.preventDefault();
      e.stopImmediatePropagation();
      picDone = true;
      S.tbl = Number(t.dataset.tbl); S.pic = null; S.sel = [];
      draw();
      return;
    }
    if (S.tbl !== null) { S.tbl = null; draw(); }
    const fresh = S.drawPic || S.addLine || S.order; // a new box, whatever lies under the pointer
    if (fresh || t.dataset?.pic) {
      e.preventDefault();
      e.stopImmediatePropagation();
      const k = fresh ? null : t.dataset.pic === 'crop' ? 'crop' : Number(t.dataset.pic);
      const box = k === null ? [x, y, x, y] : [...(picBoxes(now.p, now.d).find(([j]) => j === k)?.[1] ?? [x, y, x, y])];
      pic = { k, part: fresh ? 'se' : t.dataset.part ?? 'move', x, y, box, now: [...box], el: null, moved: false };
      if (k !== null && S.pic !== k) { S.pic = k; S.sel = []; draw(); }
      return;
    }
    if (S.pic !== null && S.capFor === null) { S.pic = null; draw(); }
    if (S.capFor !== null) { e.stopImmediatePropagation(); e.preventDefault(); } // a click on a line picks a caption, no box
  });
  window.addEventListener('mousemove', (e) => {
    if (!pic) return;
    const [x, y] = at(e), dx = x - pic.x, dy = y - pic.y;
    const b = [...pic.box];
    if (pic.part === 'move') { b[0] += dx; b[2] += dx; b[1] += dy; b[3] += dy; }
    else {
      if (pic.part.includes('w')) b[0] += dx;
      if (pic.part.includes('e')) b[2] += dx;
      if (pic.part.includes('n')) b[1] += dy;
      if (pic.part.includes('s')) b[3] += dy;
    }
    pic.now = [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])];
    pic.moved = pic.moved || Math.abs(dx) + Math.abs(dy) > 3;
    if (!pic.el) {
      pic.el = /** @type {SVGRectElement} */ (document.createElementNS(SVG, 'rect'));
      pic.el.setAttribute('class', 'pic on drag');
      layer.append(pic.el);
    }
    pic.el.setAttribute('x', String(pic.now[0])); pic.el.setAttribute('y', String(pic.now[1]));
    pic.el.setAttribute('width', String(pic.now[2] - pic.now[0])); pic.el.setAttribute('height', String(pic.now[3] - pic.now[1]));
  });
  window.addEventListener('mouseup', () => {
    if (!pic) return;
    const done = pic, now = decidedNow();
    pic = null;
    picDone = true;
    const line = S.addLine;
    if (done.k === null) S.drawPic = S.addLine = false;
    if (!now || !done.moved) { draw(); return; }
    const [x0, y0, x1, y1] = done.now;
    if (x1 - x0 < 10 || y1 - y0 < 10) { draw(); return; } // a click, not a box
    if (line) { addLine(now.p, done.now); return; }
    if (S.order) { edit(now.p, { page: { blocks: [...blocksOf(now.p, now.d), done.now.map(Math.round)] } }); return; }
    setPic(now.p, now.d, done.k, done.now);
  }, true);
  layer.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || S.cut || S.linking || !decidedNow()) return;
    e.preventDefault(); // no dragging of the image, no text selection
    // a field left focused would take the keys meant for the lines (h, f, x …)
    const f = /** @type {HTMLElement | null} */ (document.activeElement);
    if (f && f !== document.body && ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'IFRAME'].includes(f.tagName)) f.blur();
    const t = /** @type {SVGElement} */ (e.target);
    const [x, y] = at(e);
    drag = { x, y, cx: e.clientX, cy: e.clientY, row: t.dataset?.row ? Number(t.dataset.row) : null, box: null };
  });
  window.addEventListener('mousemove', (e) => {
    if (!drag) return;
    if (!drag.box && Math.hypot(e.clientX - drag.cx, e.clientY - drag.cy) < 6) return;
    if (!drag.box) {
      drag.box = /** @type {SVGRectElement} */ (document.createElementNS(SVG, 'rect'));
      drag.box.setAttribute('class', 'marquee');
      layer.append(drag.box);
    }
    const [x, y] = at(e);
    drag.box.setAttribute('x', String(Math.min(x, drag.x))); drag.box.setAttribute('y', String(Math.min(y, drag.y)));
    drag.box.setAttribute('width', String(Math.abs(x - drag.x))); drag.box.setAttribute('height', String(Math.abs(y - drag.y)));
  });
  window.addEventListener('mouseup', (e) => {
    if (!drag?.box) { drag = null; return; }
    const now = decidedNow(), [x, y] = at(e);
    const [x0, x1] = [Math.min(x, drag.x), Math.max(x, drag.x)], [y0, y1] = [Math.min(y, drag.y), Math.max(y, drag.y)];
    drag = null;
    if (!now) return;
    const hit = Object.entries(rowsOf(now.p)).filter(([, r]) => r.bbox[0] < x1 && r.bbox[2] > x0 && r.bbox[1] < y1 && r.bbox[3] > y0).map(([k]) => Number(k));
    S.sel = e.shiftKey ? [...new Set([...S.sel, ...hit])] : hit;
    // a box that only brushes the lines beside it, on ink nothing was read from: a line is missing there
    const rows = rowsOf(now.p), over = (/** @type {number} */ k) => Math.min(y1, rows[k].bbox[3]) - Math.max(y0, rows[k].bbox[1]);
    if (!e.shiftKey && x1 - x0 > 40 && y1 - y0 > 15 && !hit.some((k) => over(k) > 0.5 * Math.min(y1 - y0, rows[k].bbox[3] - rows[k].bbox[1]))
      && !picsOf(now.p, now.d).length && !(now.d.tables ?? []).length) { S.sel = []; S.gap = [x0, y0, x1, y1]; }
    draw();
  });
  layer.addEventListener('mouseup', (e) => {
    const t = /** @type {SVGElement} */ (e.target);
    const now = decidedNow();
    if (!now || pic || picDone || t.dataset?.pic) { picDone = false; return; }
    if (S.cut) { // the footnotes begin where the person clicked
      cutAt(now.p, now.d, at(e)[1]);
      return;
    }
    if (drag?.box) return; // a box: the window's handler picks the lines
    drag = null;
    if (!t.dataset?.row) { if (!S.linking) { S.sel = []; draw(); } return; }
    const row = Number(t.dataset.row);
    if (S.capFor !== null) { toggleCaption(now.p, now.d, S.capFor, row); return; } // a caption line of the picture
    S.pic = null;
    if (e.shiftKey) S.sel = S.sel.includes(row) ? S.sel.filter((r) => r !== row) : [...S.sel, row];
    else S.sel = S.sel.length === 1 && S.sel[0] === row ? [] : [row];
    draw();
  });
  $('#issue-next').onclick = () => goBy(1);
  $('#issue-prev').onclick = () => goBy(-1);
  $('#step-check button').onclick = () => { if (openIssues().length) goBy(S.issueAt ? 0 : 1); };
  $('#step-out button').onclick = openExport;
  $('#export').addEventListener('close', () => {
    const box = /** @type {HTMLDialogElement} */ ($('#export'));
    if (box.returnValue !== 'go') return;
    const data = new FormData(/** @type {HTMLFormElement} */ (box.querySelector('form')));
    editBook(Object.fromEntries(['title', 'author', 'translator'].map((k) => [k, String(data.get(k) ?? '').trim()])));
    saveEpub();
  });
  let tipped = false;
  try { tipped = localStorage.getItem('parisaocr-tip') === '1'; } catch { /* storage off */ }
  $('#tip').hidden = tipped;
  $('#tip-ok').onclick = () => { $('#tip').hidden = true; try { localStorage.setItem('parisaocr-tip', '1'); } catch { /* storage off */ } };
  $('#help-roles').innerHTML = ROLES.slice(0, 13).map(([r, name, k]) => `<span class="r-${r}"><kbd>${k}</kbd> ${name}</span>`).join('');
  $('#book-undo').onclick = undo;
  $('#book-bare').onclick = bare;
  $('#book-line').onclick = () => { S.addLine = !S.addLine; S.gap = null; S.drawPic = false; S.order = false; S.cut = false; S.linking = null; S.sel = []; S.pic = null; S.tbl = null; draw(); };
  $('#book-order').onclick = () => { S.order = !S.order; S.addLine = false; S.gap = null; S.drawPic = false; S.cut = false; S.linking = null; S.sel = []; S.pic = null; S.tbl = null; draw(); };
  $('#book-pic').onclick = () => { S.drawPic = !S.drawPic; S.addLine = false; S.gap = null; S.order = false; S.sel = []; S.pic = null; draw(); };
  $('#book-cut').onclick = () => { S.cut = !S.cut; S.addLine = false; S.gap = null; S.order = false; S.sel = []; $('#book-cut').classList.toggle('on', S.cut); document.body.classList.toggle('cutting', S.cut); draw(); };
  $('#book-revert').onclick = () => {
    const p = host.current();
    if (!p || !S.corrections.pages[p.index]) return;
    review.revertPage(S.corrections, p.index);
    S.edits += 1;
    S.stale = true;
    S.sel = [];
    syncAdded(p);
    keep();
    draw();
    later(10);
  };
  for (const b of document.querySelectorAll('#book-tabs button')) {
    b.addEventListener('click', () => {
      S.tab = /** @type {HTMLElement} */ (b).dataset.tab ?? 'preview';
      for (const x of document.querySelectorAll('#book-tabs button')) x.classList.toggle('on', x === b);
      $('#book-preview-pane').hidden = S.tab !== 'preview';
      $('#book-notes').hidden = S.tab !== 'notes';
      $('#book-toc').hidden = S.tab !== 'toc';
      $('#book-issues').hidden = S.tab !== 'issues';
      if (S.tab === 'issues') renderIssueList();
      if (S.tab === 'toc') renderToc();
    });
  }
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    const key = latinKey(e); // the shortcut's letter on a Persian keyboard too
    if (!S.on || e.ctrlKey || e.metaKey || e.altKey) {
      if (S.on && (e.ctrlKey || e.metaKey) && key === 'z') { e.preventDefault(); undo(); }
      return;
    }
    const target = /** @type {HTMLElement} */ (e.target);
    const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName);
    if (typing && key !== 'Escape') return;
    if (typing) target.blur();
    if (key === 'm') { bare(); return; }
    if (S.capFor !== null && (key === 'Escape' || key === 'Enter')) { S.capFor = null; draw(); return; }
    if (key === 'Escape') { S.sel = []; S.linking = null; S.cut = false; S.pic = null; S.tbl = null; S.drawPic = false; S.addLine = false; S.gap = null; S.order = false; $('#book-cut').classList.remove('on'); draw(); return; }
    if (key === 'l') { $('#book-line').click(); return; }
    if (key === 'g') { S.drawPic = !S.drawPic; S.addLine = false; S.gap = null; S.order = false; S.sel = []; S.pic = null; draw(); return; }
    if ((key === 'Delete' || key === 'Backspace') && S.tbl !== null) {
      const now = decidedNow();
      if (now) { e.preventDefault(); untable(now.p, now.d, S.tbl, false); }
      return;
    }
    if ((key === 'Delete' || key === 'Backspace') && S.pic !== null && S.pic !== 'crop') {
      const now = decidedNow();
      if (now) { e.preventDefault(); setPic(now.p, now.d, S.pic, null); }
      return;
    }
    if (key === 'n') { goBy(1); return; }
    if (!S.sel.length) return;
    if (ROLE_OF_KEY[key]) { e.preventDefault(); setRole(ROLE_OF_KEY[key]); return; }
    if (['1', '2', '3'].includes(key)) { setLevel(Number(key)); return; }
    if (key === 'p') togglePara();
  });
  $('#get-epub').onclick = () => { /** @type {HTMLDetailsElement} */ ($('#downloads')).open = false; saveEpub(); };
  $('#toast-undo').onclick = () => undo();
  const saveFile = async () => {
    await loadCorrections();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(S.corrections, null, 1)], { type: 'application/json' }));
    a.download = `${host.docs[0]?.stem ?? 'book'}.review.json`;
    a.click();
  };
  $('#save-corrections').onclick = $('#unsaved-save').onclick = saveFile;
  $('#show-backups').onclick = () => { /** @type {HTMLDetailsElement} */ ($('#downloads')).open = false; openBackups(); };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) catchUp(); });
  window.addEventListener('beforeunload', (e) => { if (S.kept.dirty) e.preventDefault(); }); // not written, or could not be
  const loadIn = /** @type {HTMLInputElement} */ ($('#load-corrections'));
  loadIn.onchange = async () => {
    const f = loadIn.files?.[0];
    if (!f) return;
    try {
      const data = review.checked(JSON.parse(await f.text()));
      if (review.newer(data)) throw new Error('نسخه‌ی تازه‌تری از برنامه آن را نوشته است؛ صفحه را تازه کنید');
      await loadCorrections();
      const { same, all } = review.likeness(data, (pdf) => { const q = pageOf(pdf); return q?.result?.records ? q.result.records.map((/** @type {any} */ r) => r.text) : null; });
      if (all >= 10 && same < all * 0.2 && !confirm('خط‌های این فایل به این کتاب نمی‌خورد؛ شاید مال کتاب دیگری باشد. باز هم بارگذاری شود؟')) return;
      await replaceCorrections(data, 'load');
      host.status('اصلاحات بارگذاری شد. آنچه پیش از این داشتید در «نسخه‌های قبلی اصلاحات» ماند.');
    } catch (e) { host.status(`فایل اصلاحات خوانده نشد: ${e instanceof Error ? e.message : e}`, true); } finally { loadIn.value = ''; }
  };
  /** @type {any} */ (window).parisaocrBook = S; // for tests
}
