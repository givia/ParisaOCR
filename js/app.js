// The page: files in (images or PDFs), their pages listed at once and read one after another by the
// worker; any page can be looked at while the others are read (a page not read yet is read next).
// Out: text, hOCR, a searchable PDF, and in "book" mode an EPUB the reader corrects (book.js).
// No file or text leaves the browser (stats.js counts visits).

import * as agent from './agent.js';
import * as book from './book.js';
import { countVisit } from './stats.js';
import * as store from './store.js';
import { initUx } from './ux.js';

const $ = (/** @type {string} */ sel) => /** @type {HTMLElement} */ (document.querySelector(sel));
const statusEl = $('#status'), barEl = /** @type {HTMLProgressElement} */ ($('#bar'));
const input = /** @type {HTMLInputElement} */ ($('#files')), work = $('#work'), drop = $('#drop');
const listEl = $('#pages'), viewEl = $('#view'), textEl = $('#text'), linesEl = $('#lines');
const sheetImg = /** @type {HTMLImageElement} */ ($('#sheet-img')), boxesEl = $('#sheet-boxes');
const cancelBtn = /** @type {HTMLButtonElement} */ ($('#cancel')), downloads = /** @type {HTMLDetailsElement} */ ($('#downloads'));
const firstIn = /** @type {HTMLInputElement} */ ($('#first')), lastIn = /** @type {HTMLInputElement} */ ($('#last'));
const dpiIn = /** @type {HTMLSelectElement} */ ($('#dpi'));
const SVG = 'http://www.w3.org/2000/svg';
countVisit();

const fa = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 1 });
// Up to 8 CPU threads (?threads=N in the address to change it): measured in Chromium on 32 pages, 4 threads
// were about 40% slower than 8, and 16 barely faster.
const params = new URLSearchParams(location.search);
// On a phone up to 4 (its other cores are slow ones), and no graphics card: WebGPU is untested there.
const PHONE = /Android|iPhone|iPad|Mobile/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const THREADS = Number(params.get('threads')) || Math.max(1, Math.min(PHONE ? 4 : 8, navigator.hardwareConcurrency || 4));
// The graphics card is used when the browser offers one through WebGPU (?gpu=off to read on the CPU,
// ?gpu=on to fail rather than fall back).
const GPU = params.get('gpu') === 'off' ? 'off' : params.get('gpu') === 'on' ? 'on' : PHONE ? 'off' : 'auto';
const PREVIEW_WIDTH = 1400, THUMB_WIDTH = 160;

/**
 * @typedef {{ name: string, stem: string, kind: 'pdf' | 'image', file: File, key: string, pdf?: any, bytes?: Uint8Array, dpi: number, pages: Page[], heading?: HTMLElement }} Doc
 * @typedef {{ doc: Doc, n: number, index: number, name: string, status: 'waiting' | 'reading' | 'done' | 'error',
 *   width?: number, height?: number, view?: number[], rotate?: number, existing?: string,
 *   thumb?: string, preview?: string, result?: any, seconds?: number, error?: string, el?: HTMLButtonElement }} Page
 */

/** For tests and benchmarks: what was read, page by page, and the documents. */
const state = /** @type {any} */ (window).parisaocr = {
  ready: false, busy: false, results: /** @type {any[]} */ ([]), threads: 0, gpu: false, docs: /** @type {Doc[]} */ ([]),
};
/** @type {Doc[]} */
const docs = state.docs;
/** @type {Page[]} */
const queue = [];
/** @type {Page | null} */
let current = null;

// ---- the worker ------------------------------------------------------------------------------

let nextId = 1;
/** @type {Map<number, { resolve: (v: any) => void, reject: (e: Error) => void, progress?: (s: string, part?: number) => void }>} */
const pending = new Map();
let worker = startWorker();

function startWorker() {
  const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  w.onmessage = (event) => {
    const msg = event.data, p = pending.get(msg.id);
    if (!p) return;
    if (msg.type === 'progress') { p.progress?.(msg.stage, msg.part); return; }
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error)); else p.resolve(msg);
  };
  // the worker could not start or died: nothing asked of it will be answered
  w.onerror = (event) => giveUp(event.message || 'worker');
  return w;
}
/** @param {string} why */
function giveUp(why) {
  const all = [...pending.values()];
  pending.clear();
  for (const p of all) p.reject(new Error(why));
}
/** @param {any} msg @param {Transferable[]} [transfer] @param {(s: string, part?: number) => void} [progress] */
function call(msg, transfer = [], progress) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, progress });
    worker.postMessage({ ...msg, id }, transfer);
  });
}

/** @param {string} text @param {boolean} [error] */
function status(text, error = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', error);
}

let readyText = '';
const percent = new Intl.NumberFormat('fa-IR', { style: 'percent', maximumFractionDigits: 0 });
// Seconds with the page in view and no word from the worker, after which it is taken to hang.
const PATIENCE = { download: 60, prepare: 40 };
const ENGINE = 'parisaocr-engine', MONTH = 30 * 86400e3;

/** One try at loading the models; a worker that goes silent is given up. @param {{ threads: number, gpu: string }} how */
async function tryLoad(how) {
  let stage = 'prepare', silent = 0;
  const timer = setInterval(() => {
    if (document.hidden || ++silent < PATIENCE[/** @type {'download'} */ (stage)]) return;
    giveUp(stage === 'download' ? 'دریافت فایل‌ها متوقف شد' : 'آماده‌سازی مدل‌ها تمام نشد');
  }, 1000);
  try {
    return await call({ type: 'load', ...how }, [], (now, part = 0) => {
      stage = now;
      silent = 0;
      status(now === 'download' ? `در حال دریافت مدل‌ها: ${percent.format(part)}` : 'مدل‌ها رسید؛ در حال آماده‌سازی…');
    });
  } catch (e) {
    /** @type {any} */ (e).offline = stage === 'download';
    throw e;
  } finally {
    clearInterval(timer);
  }
}

/** The settings that worked here last time after others hung (kept a month), so as not to wait for them again. */
function remembered() {
  try {
    const kept = JSON.parse(localStorage.getItem(ENGINE) || 'null');
    return kept && Date.now() - kept.when < MONTH ? kept.how : null;
  } catch { return null; }
}

/** The models, with ever simpler settings when a browser fails or hangs with the better ones. */
async function loadModels() {
  const threads = crossOriginIsolated ? THREADS : 1;
  let tries = [{ threads, gpu: GPU }];
  if (GPU !== 'on') {
    if (GPU === 'auto') tries.push({ threads, gpu: 'off' });
    if (threads > 1) tries.push({ threads: 1, gpu: 'off' });
    const kept = params.has('gpu') || params.has('threads') ? null : remembered();
    const at = tries.findIndex((t) => t.threads === kept?.threads && t.gpu === kept?.gpu);
    if (at > 0) tries = tries.slice(at);
  }
  for (let i = 0; ; i++) {
    try {
      const r = await tryLoad(tries[i]);
      if (i) try { localStorage.setItem(ENGINE, JSON.stringify({ how: tries[i], when: Date.now() })); } catch { /* only slower next time */ }
      return r;
    } catch (e) {
      if (/** @type {any} */ (e).offline || i === tries.length - 1) throw e;
      console.warn('loading failed, trying simpler settings:', tries[i], e);
      worker.terminate();
      worker = startWorker();
      status('آماده‌سازی به نتیجه نرسید؛ با تنظیم ساده‌تر دوباره امتحان می‌شود…');
    }
  }
}

const loading = (async () => {
  status('در حال بارگذاری مدل‌ها (بار اول ۱۷ تا ۳۱ مگابایت)…');
  const r = await loadModels();
  state.threads = r.threads;
  state.gpu = r.gpu;
  state.ready = true;
  readyText = r.gpu
    ? 'خواندن با کارت گرافیک (WebGPU).'
    : `${fa.format(r.threads)} رشته‌ی پردازشی${crossOriginIsolated ? '' : ' (این میزبان چندرشته‌ای را اجازه نمی‌دهد؛ کندتر است)'}.`;
  if (!state.busy) status(`آماده است. ${readyText}`);
})().catch((e) => status(`مدل‌ها بارگذاری نشدند: ${e.message}. اینترنت را بررسی کنید و صفحه را دوباره باز کنید؛ اگر پیوند را داخل برنامه‌ی دیگری (مثل تلگرام) باز کرده‌اید، آن را در خود مرورگر باز کنید.`, true));

book.init({ docs, current: () => current, show: (p) => { show(p); if (p.status === 'waiting') readNext(p); }, pageImage, ocr: call, status });
initUx({ current: () => current, save });
agent.init();

// ---- files in --------------------------------------------------------------------------------

input.onchange = () => { if (input.files?.length) addFiles([...input.files]); input.value = ''; };
// where the browser can, files are opened through handles, kept to reopen the book later in one click
const picker = /** @type {any} */ (window).showOpenFilePicker;
if (picker) {
  $('#add').addEventListener('click', (e) => { e.preventDefault(); pickFiles(); });
}
async function pickFiles() {
  try {
    const handles = await picker({ multiple: true, types: [{ description: 'PDF یا تصویر', accept: { 'application/pdf': ['.pdf'], 'image/*': ['.png', '.jpg', '.jpeg', '.webp', '.tif', '.tiff', '.bmp'] } }] });
    await addFiles(await Promise.all(handles.map((/** @type {any} */ h) => h.getFile())), handles);
  } catch (e) {
    if (/** @type {any} */ (e)?.name !== 'AbortError') status(`فایل باز نشد: ${e instanceof Error ? e.message : e}`, true);
  }
}
drop.onclick = () => input.click();
for (const el of [work, drop]) {
  el.addEventListener('dragover', (e) => { e.preventDefault(); work.classList.add('over'); });
  el.addEventListener('dragleave', () => work.classList.remove('over'));
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    work.classList.remove('over');
    const items = [...(e.dataTransfer?.items ?? [])].filter((i) => i.kind === 'file');
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length) return;
    const get = /** @type {any} */ (items[0])?.getAsFileSystemHandle;
    if (get) Promise.all(items.map((i) => /** @type {any} */ (i).getAsFileSystemHandle())).then((hs) => addFiles(files, hs), () => addFiles(files));
    else addFiles(files);
  });
}

/** @type {Promise<any> | null} */
let pdfjsLib = null;
function pdfjs() {
  pdfjsLib ??= import('../vendor/pdfjs/pdf.min.mjs').then((m) => {
    m.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
    return m;
  });
  return pdfjsLib;
}

/** @param {File} f */
const isPdf = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);

/** Close what is open (its work stays kept in the browser), for another book. */
async function closeAll() {
  cancelled = true;
  queue.length = 0;
  while (pumping) await new Promise((r) => setTimeout(r, 50)); // the page being read finishes first
  docs.length = 0;
  state.results.length = 0;
  current = null;
  listEl.replaceChildren();
  downloads.hidden = true;
  book.reset();
  agent.forget();
}

/** @param {File[]} files @param {any[]} [handles] the files' handles, where the browser gives them */
async function addFiles(files, handles = []) {
  // a PDF is a book of its own: it opens alone (pictures of pages, added to pictures, join them)
  if (docs.length && (files.some(isPdf) || docs.some((d) => d.kind === 'pdf'))) await closeAll();
  const pdfs = files.filter(isPdf);
  if (pdfs.length > 1 || (pdfs.length && files.length > 1)) {
    status(`یک کتاب در هر بار: فقط «${pdfs[0].name}» باز شد.`, true);
    handles = [handles[files.indexOf(pdfs[0])]];
    files = [pdfs[0]];
  }
  for (const [i, file] of files.entries()) {
    try {
      const doc = await openDoc(file);
      if (!doc.pages.length) continue;
      if (handles[i]) store.keepHandle(doc.key, handles[i], file).catch(() => {});
      // pages read before (another visit): back at once, not read again
      const kept = await store.pagesOf(doc.key).catch(() => new Map());
      for (const p of doc.pages) {
        const v = kept.get(p.n);
        if (!v) continue;
        Object.assign(p, { result: v.result, width: v.width, height: v.height, view: v.view, rotate: v.rotate, existing: v.existing, seconds: v.seconds, status: 'done' });
      }
      // the page's number in the book: a PDF's own page number, then on after the pages before
      const before = docs.flatMap((d) => d.pages).reduce((m, p) => Math.max(m, p.index), 0);
      for (const p of doc.pages) p.index = docs.length ? before + (doc.kind === 'pdf' ? p.n - doc.pages[0].n + 1 : 1) : p.n;
      docs.push(doc);
      listDoc(doc);
      for (const p of doc.pages) {
        if (p.status === 'done') {
          setStatus(p, 'done');
          state.results.push({ name: p.name, text: p.result.text, hocr: p.result.hocr, seconds: p.seconds, kept: true, lines: p.result.records.length });
          book.addPage(p);
          downloads.hidden = false;
        } else queue.push(p);
      }
      const back = doc.pages.filter((p) => p.status === 'done').length;
      if (back) status(`${file.name}: ${fa.format(back)} صفحه از پیش خوانده شده بود و از حافظه‌ی مرورگر برگشت.`);
    } catch (e) {
      status(`${file.name}: باز نشد (${/** @type {any} */ (e)?.name === 'PasswordException' ? 'این PDF رمز می‌خواهد؛ نسخه‌ی بی‌رمز آن را بدهید' : e instanceof Error ? e.message : e})`, true);
    }
  }
  if (!docs.length) return;
  $('#start').hidden = true;
  document.body.classList.add('open');
  $('#add-text').textContent = 'باز کردن فایل دیگر';
  $('#recent').hidden = true;
  listEl.hidden = viewEl.hidden = false;
  book.setMode(document.body.classList.contains('book'));
  if (!current) {
    // where the person was the last time this file was open, else its first page
    const back = docs.map((d) => d.pages.find((p) => String(p.n) === lastPage(d))).find(Boolean);
    show(back ?? docs[0].pages[0]);
    if (back) requestAnimationFrame(() => back.el?.scrollIntoView({ block: 'center' }));
  }
  pump();
}

/** @param {File} file @returns {Promise<Doc>} */
async function openDoc(file) {
  const stem = file.name.replace(/\.[^.]+$/, '');
  if (isPdf(file)) {
    const lib = await pdfjs();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const vendor = new URL('../vendor/pdfjs/', import.meta.url).href;
    const pdf = await lib.getDocument({
      data: bytes.slice(), // pdf.js takes its buffer away to its worker; the searchable PDF needs the file
      // pdf.js draws the glyphs itself: with the browser's font loading, embedded Persian fonts are
      // not used on an OffscreenCanvas and the text comes out in a fallback font, letters unjoined
      disableFontFace: true,
      cMapUrl: `${vendor}cmaps/`, cMapPacked: true,
      standardFontDataUrl: `${vendor}standard_fonts/`,
      wasmUrl: `${vendor}wasm/`, // JBIG2 and JPEG 2000 decoders, common in scanned books
    }).promise;
    const first = Math.max(1, Number(firstIn.value) || 1), last = Math.min(pdf.numPages, Number(lastIn.value) || pdf.numPages);
    /** @type {Doc} */
    const dpi = Number(dpiIn.value) || 300;
    const doc = { name: file.name, stem, kind: 'pdf', file, key: store.docKey(file, dpi), pdf, bytes, dpi, pages: [] };
    for (let n = first; n <= last; n++) doc.pages.push({ doc, n, index: n, name: `${stem}-${String(n).padStart(3, '0')}`, status: 'waiting' });
    return doc;
  }
  /** @type {Doc} */
  const doc = { name: file.name, stem, kind: 'image', file, key: store.docKey(file, 0), dpi: 0, pages: [] };
  doc.pages.push({ doc, n: 1, index: 1, name: stem, status: 'waiting' });
  return doc;
}

// ---- books read before -------------------------------------------------------------------------

async function showRecent() {
  const el = $('#recent');
  const list = await store.recent().catch(() => []);
  el.replaceChildren();
  el.hidden = !list.length;
  $('#work').classList.toggle('back', list.length > 0);
  if (!list.length) return;
  const h = document.createElement('h3');
  h.textContent = 'کتاب‌هایی که پیش‌تر خوانده‌اید';
  el.append(h);
  for (const x of list.slice(0, 12)) {
    const row = document.createElement('div');
    row.className = 'recent';
    const name = document.createElement('span');
    name.textContent = x.name;
    name.dir = 'auto';
    const info = document.createElement('small');
    info.textContent = `${fa.format(x.read)} صفحه خوانده شده · ${new Date(x.when ?? 0).toLocaleDateString('fa-IR')}`;
    const go = document.createElement('button');
    go.textContent = 'ادامه';
    go.title = x.handle ? 'باز کردن همین فایل' : 'همین فایل را دوباره انتخاب کنید؛ صفحه‌های خوانده‌شده از حافظه برمی‌گردند';
    go.onclick = async (e) => {
      e.stopPropagation();
      if (x.handle) {
        try {
          if ((await x.handle.queryPermission?.({ mode: 'read' })) !== 'granted' && (await x.handle.requestPermission?.({ mode: 'read' })) !== 'granted') throw new Error('اجازه داده نشد');
          await addFiles([await x.handle.getFile()], [x.handle]);
          return;
        } catch (err) { status(`${x.name}: ${err instanceof Error ? err.message : err}؛ فایل را دوباره انتخاب کنید.`, true); }
      }
      if (picker) pickFiles(); else input.click();
    };
    const del = document.createElement('button');
    del.textContent = 'پاک کردن';
    del.title = 'آنچه از این کتاب در مرورگر مانده پاک شود';
    del.onclick = async (e) => { e.stopPropagation(); await store.forget(x.key); try { localStorage.removeItem(`parisaocr-at:${x.key}`); } catch { /* storage off */ } showRecent(); };
    row.append(name, info, go, del);
    el.append(row);
  }
}
showRecent();

// ---- reading -----------------------------------------------------------------------------------

let pumping = false, cancelled = false;
cancelBtn.onclick = () => { cancelled = true; cancelBtn.disabled = true; };

async function pump() {
  if (pumping) return;
  pumping = true;
  state.busy = true;
  cancelled = false;
  cancelBtn.hidden = false;
  cancelBtn.disabled = false;
  barEl.hidden = false;
  try {
    await loading;
    if (!state.ready) return;
    while (!cancelled) {
      const p = queue.shift();
      if (!p) break;
      if (p.status !== 'waiting') continue;
      await read(p);
    }
    const all = docs.flatMap((d) => d.pages), done = all.filter((p) => p.status === 'done');
    const seconds = done.reduce((t, p) => t + (p.seconds ?? 0), 0);
    status(`${fa.format(done.length)} از ${fa.format(all.length)} صفحه خوانده شد${cancelled ? ' (متوقف شد؛ برای ادامه روی صفحه‌ای خوانده‌نشده بزنید)' : ''}؛ `
      + `میانگین ${fa.format(done.length ? seconds / done.length : 0)} ثانیه برای هر صفحه. ${readyText}`);
  } finally {
    pumping = false;
    state.busy = false;
    cancelBtn.hidden = true;
    barEl.hidden = true;
  }
}

/** @param {Page} p */
async function read(p) {
  const all = docs.flatMap((d) => d.pages), done = all.filter((q) => q.status === 'done').length;
  const where = `صفحه‌ی ${fa.format(done + 1)} از ${fa.format(all.length)}`;
  barEl.max = all.length;
  barEl.value = done;
  setStatus(p, 'reading');
  status(`${where}: آماده‌سازی تصویر…`);
  try {
    const img = await pageImage(p);
    await previews(p, img);
    if (current === p) show(p);
    const t = performance.now();
    const r = await call({ type: 'page', name: p.name, width: img.width, height: img.height, data: img.data.buffer, ebook: true }, [img.data.buffer],
      (stage) => status(`${where}: ${stage === 'detect' ? 'پیدا کردن خط‌ها' : 'خواندن خط‌ها'}…`));
    p.seconds = (performance.now() - t) / 1000;
    p.result = r.page;
    setStatus(p, 'done');
    store.keepPage(p.doc.key, p.n, { result: r.page, width: p.width, height: p.height, view: p.view, rotate: p.rotate, existing: p.existing, seconds: p.seconds }, p.doc.file)
      .catch((e) => console.warn('not kept:', e));
    book.addPage(p);
    state.results.push({ name: p.name, text: r.page.text, hocr: r.page.hocr, seconds: p.seconds, detect: r.page.seconds.detect, read: r.page.seconds.read, lines: r.page.records.length });
    downloads.hidden = false;
  } catch (e) {
    p.error = e instanceof Error ? e.message : String(e);
    setStatus(p, 'error');
    status(`${p.name}: ${p.error}`, true);
  }
  if (current === p) show(p);
}

/** The page as the reader sees it (and, for a PDF, what the searchable PDF needs of it). @param {Page} p @returns {Promise<ImageData>} */
async function pageImage(p) {
  const doc = p.doc;
  if (doc.kind === 'pdf') {
    const page = await doc.pdf.getPage(p.n);
    const viewport = page.getViewport({ scale: doc.dpi / 72 });
    const canvas = new OffscreenCanvas(Math.round(viewport.width), Math.round(viewport.height));
    const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: /** @type {any} */ (ctx), canvas: /** @type {any} */ (canvas), viewport }).promise;
    p.view = [...page.view];
    p.rotate = page.rotate;
    p.existing = (await page.getTextContent()).items.map((/** @type {any} */ i) => i.str ?? '').join(' ');
    page.cleanup();
    p.width = canvas.width;
    p.height = canvas.height;
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  }
  const bitmap = await createImageBitmap(doc.file, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
  ctx.fillStyle = '#fff'; // transparent parts read as white paper
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  p.width = canvas.width;
  p.height = canvas.height;
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

/** A smaller copy of an image as a JPEG object URL. @param {ImageBitmap | ImageData} src @param {number} w @param {number} h @param {number} width */
async function scaled(src, w, h, width) {
  const s = Math.min(1, width / w);
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s)));
  const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
  ctx.imageSmoothingQuality = 'high';
  const bitmap = src instanceof ImageData ? await createImageBitmap(src) : src;
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  if (bitmap !== src) bitmap.close();
  return URL.createObjectURL(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 }));
}

/** @param {Page} p @param {ImageData} img */
async function previews(p, img) {
  const bitmap = await createImageBitmap(img);
  const preview = await scaled(bitmap, img.width, img.height, PREVIEW_WIDTH);
  const thumb = await scaled(bitmap, img.width, img.height, THUMB_WIDTH);
  bitmap.close();
  if (p.preview) URL.revokeObjectURL(p.preview);
  if (p.thumb) URL.revokeObjectURL(p.thumb);
  p.preview = preview;
  p.thumb = thumb;
  setThumb(p);
}

/** A first look at a page not read yet. @param {Page} p @param {number} width */
async function quickLook(p, width) {
  if (p.doc.kind === 'pdf') {
    const page = await p.doc.pdf.getPage(p.n);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: width / base.width });
    const canvas = new OffscreenCanvas(Math.round(viewport.width), Math.round(viewport.height));
    const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: /** @type {any} */ (ctx), canvas: /** @type {any} */ (canvas), viewport }).promise;
    return URL.createObjectURL(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 }));
  }
  const bitmap = await createImageBitmap(p.doc.file);
  return scaled(bitmap, bitmap.width, bitmap.height, width);
}

// ---- the page list -----------------------------------------------------------------------------

const lazyThumbs = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    lazyThumbs.unobserve(e.target);
    const p = /** @type {any} */ (e.target).page;
    if (!p.thumb) quickLook(p, THUMB_WIDTH).then((url) => { if (!p.thumb) { p.thumb = url; setThumb(p); } }).catch(() => {});
  }
}, { root: listEl, rootMargin: '400px' });

/** @param {Doc} doc */
function listDoc(doc) {
  if (docs.length > 1 || doc.kind === 'pdf') {
    const h = document.createElement('h3');
    h.textContent = doc.name;
    h.title = doc.name;
    listEl.append(h);
  }
  for (const p of doc.pages) {
    const b = document.createElement('button');
    b.className = 'thumb waiting';
    b.title = p.name;
    const img = document.createElement('img');
    img.alt = '';
    const label = document.createElement('span');
    label.textContent = doc.kind === 'pdf' ? fa.format(p.n) : doc.stem;
    b.append(img, label);
    b.onclick = () => {
      show(p);
      if (p.status === 'waiting') readNext(p);
    };
    /** @type {any} */ (b).page = p;
    p.el = b;
    listEl.append(b);
    lazyThumbs.observe(b);
  }
}

/** Read page P next. @param {Page} p */
function readNext(p) {
  const k = queue.indexOf(p);
  if (k > 0) { queue.splice(k, 1); queue.unshift(p); } else if (k < 0) queue.unshift(p);
  pump();
}

/** @param {Page} p */
function setThumb(p) {
  if (!p.el || !p.thumb) return;
  const img = /** @type {HTMLImageElement} */ (p.el.querySelector('img'));
  img.src = p.thumb;
  img.onload = () => p.el?.style.setProperty('--ratio', String(img.naturalWidth / img.naturalHeight));
}

/** @param {Page} p @param {Page['status']} s */
function setStatus(p, s) {
  p.status = s;
  if (p.el) p.el.className = `thumb ${s}${p === current ? ' current' : ''}`;
  book.progress();
}

// ---- one page: image, boxes, text --------------------------------------------------------------

let shown = 0;
/** The page shown last of a file (its number), kept in the browser. @param {Doc} d */
function lastPage(d) {
  try { return localStorage.getItem(`parisaocr-at:${d.key}`); } catch { return null; }
}

/** @param {Page} p */
/** The page BY pages on from the one shown (in the list's order), or null. @param {number} by */
function pageBeside(by) {
  const all = docs.flatMap((d) => d.pages), k = current ? all.indexOf(current) : -1;
  return k < 0 ? null : all[k + by] ?? null;
}
/** Show the page BY pages on (read it next if it is not read yet). @param {number} by */
function step(by) {
  const p = pageBeside(by);
  if (!p) return;
  show(p);
  if (p.status === 'waiting') readNext(p);
  p.el?.scrollIntoView({ block: 'nearest' });
}
$('#page-prev').onclick = () => step(-1);
$('#page-next').onclick = () => step(1);
document.addEventListener('keydown', (e) => {
  const t = /** @type {HTMLElement} */ (e.target);
  if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]') || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable) return;
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  e.preventDefault();
  step(e.key === 'ArrowLeft' ? 1 : -1); // a right-to-left book: the next page is to the left
});

async function show(p) {
  const token = ++shown;
  try { localStorage.setItem(`parisaocr-at:${p.doc.key}`, String(p.n)); } catch { /* storage full or off */ }
  if (current?.el) current.el.classList.remove('current');
  current = p;
  p.el?.classList.add('current');
  $('#page-name').textContent = p.name;
  const [before, after] = [pageBeside(-1), pageBeside(1)];
  /** @type {HTMLButtonElement} */ ($('#page-prev')).disabled = !before;
  /** @type {HTMLButtonElement} */ ($('#page-next')).disabled = !after;
  $('#page-prev').title = before ? `صفحه‌ی قبلی: ${before.name} (→)` : '';
  $('#page-next').title = after ? `صفحه‌ی بعدی: ${after.name} (←)` : '';
  book.pageShown();
  if (!p.preview) {
    sheetImg.removeAttribute('src');
    const url = await quickLook(p, PREVIEW_WIDTH).catch(() => '');
    if (token !== shown) { if (url) URL.revokeObjectURL(url); return; }
    if (!p.preview && url) p.preview = url;
  }
  if (p.preview) sheetImg.src = p.preview;
  boxesEl.replaceChildren();
  linesEl.replaceChildren();
  const r = p.result;
  $('#page-warn').hidden = !r?.smallText;
  for (const id of ['#copy', '#get-txt', '#get-hocr']) /** @type {HTMLButtonElement} */ ($(id)).disabled = !r;
  if (!r) {
    $('#page-info').textContent = '';
    const msg = document.createElement('p');
    msg.className = 'empty';
    msg.textContent = p.status === 'reading' ? 'در حال خواندن…' : p.status === 'error' ? `خطا: ${p.error}` : 'هنوز خوانده نشده؛ بعد از صفحه‌ی در حال خواندن، همین خوانده می‌شود.';
    linesEl.append(msg);
    return;
  }
  $('#page-info').textContent = `${fa.format(r.records.length)} خط، ${fa.format(p.seconds ?? 0)} ثانیه`;
  boxesEl.setAttribute('viewBox', `0 0 ${p.width} ${p.height}`);
  let column = 0;
  r.records.forEach((/** @type {any} */ rec, /** @type {number} */ i) => {
    const [x0, y0, x1, y1] = rec.bbox;
    const rect = document.createElementNS(SVG, 'rect');
    rect.setAttribute('x', x0); rect.setAttribute('y', y0);
    rect.setAttribute('width', String(x1 - x0)); rect.setAttribute('height', String(y1 - y0));
    if (rec.conf < 80) rect.classList.add('bad');
    const line = document.createElement('p');
    line.textContent = rec.text;
    if (rec.conf < 80) { line.classList.add('bad'); line.title = `اطمینان ${fa.format(rec.conf)}٪`; }
    if (i > 0 && rec.column !== column) line.classList.add('col');
    column = rec.column;
    const on = (/** @type {boolean} */ scroll, /** @type {'line' | 'box'} */ from) => {
      for (const el of [...boxesEl.querySelectorAll('.on'), ...linesEl.querySelectorAll('.on')]) el.classList.remove('on');
      rect.classList.add('on');
      line.classList.add('on');
      if (scroll) (from === 'line' ? rect : line).scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };
    rect.onclick = () => on(true, 'box');
    line.onclick = () => on(true, 'line');
    boxesEl.append(rect);
    linesEl.append(line);
  });
}

$('#copy').onclick = () => { if (current?.result) navigator.clipboard.writeText(current.result.text); };
$('#get-txt').onclick = () => { if (current?.result) save(`${current.name}.txt`, current.result.text, 'text/plain;charset=utf-8'); };
$('#get-hocr').onclick = () => { if (current?.result) save(`${current.name}.hocr`, current.result.hocr, 'text/html;charset=utf-8'); };

// ---- downloads ---------------------------------------------------------------------------------

/** @param {string} name @param {BlobPart} content @param {string} type */
function save(name, content, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

$('#all').onclick = () => {
  downloads.open = false;
  const done = docs.flatMap((d) => d.pages).filter((p) => p.status === 'done');
  save(docs.length === 1 ? `${docs[0].stem}.txt` : 'parisaocr.txt', done.map((p) => p.result.text).join('\n\f\n'), 'text/plain;charset=utf-8');
};

/** @type {Promise<import('./ttf.js').Font> | null} */
let layerFont = null;
$('#get-pdf').onclick = async () => {
  downloads.open = false;
  const btn = /** @type {HTMLButtonElement} */ ($('#get-pdf'));
  btn.disabled = true;
  try {
    const [{ parseTTF }, { imagesToPdf, overlayPdf }] = await Promise.all([import('./ttf.js'), import('./pdfout.js')]);
    layerFont ??= fetch(new URL('../fonts/Vazirmatn-Regular.ttf', import.meta.url)).then(async (r) => parseTTF(new Uint8Array(await r.arrayBuffer())));
    const font = await layerFont;
    const notes = [];
    for (const doc of docs.filter((d) => d.kind === 'pdf')) {
      const done = doc.pages.filter((p) => p.status === 'done');
      if (!done.length) continue;
      status(`ساختن PDF قابل جستجوی ${doc.name}…`);
      const pages = new Map(done.map((p) => [p.n, { width: /** @type {number} */ (p.width), height: /** @type {number} */ (p.height), view: /** @type {number[]} */ (p.view), rotate: p.rotate ?? 0, lines: p.result.records, existing: p.existing }]));
      const r = await overlayPdf(font, /** @type {Uint8Array} */ (doc.bytes), pages);
      save(`${doc.stem}.ocr.pdf`, r.pdf, 'application/pdf');
      const skipped = done.length - r.layered.length;
      notes.push(`${doc.name}: لایه‌ی متن روی ${fa.format(r.layered.length)} صفحه`
        + (skipped ? `؛ ${fa.format(skipped)} صفحه از پیش متن داشت و دست نخورد` : '')
        + (r.replaced.length ? `؛ متن نادرست ${fa.format(r.replaced.length)} صفحه جایگزین شد` : '')
        + (r.stamps.size ? `؛ مهر متنی ${[...r.stamps.keys()].map((s) => `«${s}»`).join('، ')} برداشته شد` : ''));
    }
    const images = docs.filter((d) => d.kind === 'image').flatMap((d) => d.pages).filter((p) => p.status === 'done');
    if (images.length) {
      status('ساختن PDF قابل جستجو از تصویرها…');
      const items = [];
      for (const p of images) items.push({ ...(await imageForPdf(p.doc.file)), width: /** @type {number} */ (p.width), height: /** @type {number} */ (p.height), lines: p.result.records });
      save(`${images.length === 1 ? images[0].doc.stem : 'parisaocr'}.pdf`, await imagesToPdf(font, items), 'application/pdf');
      notes.push(`${fa.format(images.length)} تصویر در یک PDF`);
    }
    status(notes.join('. ') || 'هنوز صفحه‌ای خوانده نشده.');
  } catch (e) {
    status(`PDF ساخته نشد: ${e instanceof Error ? e.message : e}`, true);
  } finally {
    btn.disabled = false;
  }
};

/**
 * An image file as the PDF embeds it: JPEG and PNG as they are (with the resolution their header
 * gives), anything else as PNG.
 * @param {File} file @returns {Promise<{ image: Uint8Array, kind: 'jpg' | 'png', dpi?: number[] }>}
 */
async function imageForPdf(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return { image: bytes, kind: 'jpg', dpi: jpegDpi(bytes) };
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return { image: bytes, kind: 'png', dpi: pngDpi(bytes) };
  const bitmap = await createImageBitmap(file);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return { image: new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()), kind: 'png' };
}

/** JFIF density. @param {Uint8Array} b */
function jpegDpi(b) {
  for (let i = 2; i + 4 < b.length && b[i] === 0xff;) {
    const marker = b[i + 1], len = (b[i + 2] << 8) | b[i + 3];
    if (marker === 0xe0 && String.fromCharCode(...b.subarray(i + 4, i + 9)) === 'JFIF\0') {
      const unit = b[i + 11], x = (b[i + 12] << 8) | b[i + 13], y = (b[i + 14] << 8) | b[i + 15];
      if (unit === 1) return [x, y];
      if (unit === 2) return [x * 2.54, y * 2.54];
      return undefined;
    }
    if (marker === 0xda) break;
    i += 2 + len;
  }
  return undefined;
}

/** pHYs, in dots per inch. @param {Uint8Array} b */
function pngDpi(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 8; i + 8 < b.length;) {
    const len = v.getUint32(i), type = String.fromCharCode(...b.subarray(i + 4, i + 8));
    if (type === 'pHYs' && b[i + 16] === 1) return [v.getUint32(i + 8) * 0.0254, v.getUint32(i + 12) * 0.0254];
    if (type === 'IDAT') break;
    i += 12 + len;
  }
  return undefined;
}
