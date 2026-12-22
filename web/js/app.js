// The page: files in (images or PDFs), pages decoded here (PDFs with pdf.js), read by the worker,
// text and hOCR out. Nothing leaves the browser.

const $ = (/** @type {string} */ sel) => /** @type {HTMLElement} */ (document.querySelector(sel));
const statusEl = $('#status'), listEl = $('#pages'), input = /** @type {HTMLInputElement} */ ($('#files'));
const drop = $('#drop'), cancelBtn = /** @type {HTMLButtonElement} */ ($('#cancel')), allBtn = /** @type {HTMLButtonElement} */ ($('#all'));
const firstIn = /** @type {HTMLInputElement} */ ($('#first')), lastIn = /** @type {HTMLInputElement} */ ($('#last'));
const dpiIn = /** @type {HTMLSelectElement} */ ($('#dpi'));

const fa = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 1 });
// Up to 8 CPU threads (?threads=N in the address to change it): measured in Chromium on 32 pages, 4 threads
// were about 40% slower than 8, and 16 barely faster.
const params = new URLSearchParams(location.search);
const THREADS = Number(params.get('threads')) || Math.max(1, Math.min(8, navigator.hardwareConcurrency || 4));
// The graphics card is used when the browser offers one through WebGPU (?gpu=off to read on the CPU,
// ?gpu=on to fail rather than fall back).
const GPU = params.get('gpu') === 'off' ? 'off' : params.get('gpu') === 'on' ? 'on' : 'auto';

/** For tests and benchmarks: what was read, page by page. */
const state = /** @type {any} */ (window).parisaocr = { ready: false, busy: false, results: /** @type {any[]} */ ([]), threads: 0, gpu: false };

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let nextId = 1;
/** @type {Map<number, { resolve: (v: any) => void, reject: (e: Error) => void, progress?: (s: string) => void }>} */
const pending = new Map();
worker.onmessage = (event) => {
  const msg = event.data, p = pending.get(msg.id);
  if (!p) return;
  if (msg.type === 'progress') { p.progress?.(msg.stage); return; }
  pending.delete(msg.id);
  if (msg.error) p.reject(new Error(msg.error)); else p.resolve(msg);
};
/** @param {any} msg @param {Transferable[]} [transfer] @param {(s: string) => void} [progress] */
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

const loading = (async () => {
  status('در حال بارگذاری مدل‌ها (بار اول ۱۷ تا ۳۱ مگابایت)…');
  const threads = crossOriginIsolated ? THREADS : 1;
  const r = await call({ type: 'load', threads, gpu: GPU });
  state.threads = r.threads;
  state.gpu = r.gpu;
  state.ready = true;
  status(r.gpu
    ? 'آماده است. خواندن با کارت گرافیک (WebGPU).'
    : `آماده است. ${fa.format(r.threads)} رشته‌ی پردازشی${crossOriginIsolated ? '' : ' (این میزبان چندرشته‌ای را اجازه نمی‌دهد؛ کندتر است)'}.`);
})().catch((e) => status(`مدل‌ها بارگذاری نشدند: ${e.message}`, true));

let cancelled = false;
cancelBtn.onclick = () => { cancelled = true; };

input.onchange = () => { if (input.files?.length) run([...input.files]); };
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  if (e.dataTransfer?.files.length) run([...e.dataTransfer.files]);
});

/** @typedef {{ name: string, image: () => Promise<ImageData> }} PageSource */

/** @param {File[]} files */
async function run(files) {
  if (state.busy) return;
  await loading;
  if (!state.ready) return;
  state.busy = true;
  cancelled = false;
  cancelBtn.hidden = false;
  allBtn.hidden = true;
  listEl.replaceChildren();
  state.results = [];
  try {
    /** @type {PageSource[]} */
    const pages = [];
    for (const f of files) pages.push(...(await sources(f)));
    let done = 0, seconds = 0;
    for (const p of pages) {
      if (cancelled) break;
      status(`صفحه‌ی ${fa.format(done + 1)} از ${fa.format(pages.length)}: آماده‌سازی تصویر…`);
      const img = await p.image();
      const card = pageCard(p.name, img);
      const t = performance.now();
      const r = await call({ type: 'page', name: p.name, width: img.width, height: img.height, data: img.data.buffer.slice(0) }, [],
        (stage) => status(`صفحه‌ی ${fa.format(done + 1)} از ${fa.format(pages.length)}: ${stage === 'detect' ? 'پیدا کردن خط‌ها' : 'خواندن خط‌ها'}…`));
      const wall = (performance.now() - t) / 1000;
      seconds += wall;
      done++;
      fillCard(card, p.name, img, r.page, wall);
      state.results.push({ name: p.name, text: r.page.text, hocr: r.page.hocr, seconds: wall, detect: r.page.seconds.detect, read: r.page.seconds.read, lines: r.page.lines.length });
    }
    status(`${fa.format(done)} صفحه خوانده شد${cancelled ? ' (متوقف شد)' : ''}؛ میانگین ${fa.format(done ? seconds / done : 0)} ثانیه برای هر صفحه.`);
    allBtn.hidden = done === 0;
  } catch (e) {
    status(`خطا: ${e instanceof Error ? e.message : e}`, true);
  } finally {
    state.busy = false;
    cancelBtn.hidden = true;
    input.value = '';
  }
}

/** The pages of one file. @param {File} file @returns {Promise<PageSource[]>} */
async function sources(file) {
  const stem = file.name.replace(/\.[^.]+$/, '');
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    const pdfjs = await import('../vendor/pdfjs/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
    const vendor = new URL('../vendor/pdfjs/', import.meta.url).href;
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      // pdf.js draws the glyphs itself: with the browser's font loading, embedded Persian fonts are
      // not used on an OffscreenCanvas and the text comes out in a fallback font, letters unjoined
      disableFontFace: true,
      cMapUrl: `${vendor}cmaps/`, cMapPacked: true,
      standardFontDataUrl: `${vendor}standard_fonts/`,
      wasmUrl: `${vendor}wasm/`, // JBIG2 and JPEG 2000 decoders, common in scanned books
    }).promise;
    const first = Math.max(1, Number(firstIn.value) || 1), last = Math.min(doc.numPages, Number(lastIn.value) || doc.numPages);
    const dpi = Number(dpiIn.value) || 300;
    const out = [];
    for (let n = first; n <= last; n++) {
      out.push({
        name: `${stem}-${String(n).padStart(3, '0')}`,
        image: async () => {
          const page = await doc.getPage(n);
          const viewport = page.getViewport({ scale: dpi / 72 });
          const canvas = new OffscreenCanvas(Math.round(viewport.width), Math.round(viewport.height));
          const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvasContext: /** @type {any} */ (ctx), canvas: /** @type {any} */ (canvas), viewport }).promise;
          page.cleanup();
          return ctx.getImageData(0, 0, canvas.width, canvas.height);
        },
      });
    }
    return out;
  }
  return [{
    name: stem,
    image: async () => {
      const bitmap = await createImageBitmap(file, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
      ctx.fillStyle = '#fff'; // transparent parts read as white paper
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      return ctx.getImageData(0, 0, canvas.width, canvas.height);
    },
  }];
}

/** @param {string} name @param {ImageData} img */
function pageCard(name, img) {
  const card = document.createElement('article');
  card.className = 'page busy';
  const h = document.createElement('h2');
  h.textContent = name;
  const canvas = document.createElement('canvas');
  const s = Math.min(1, 560 / img.width);
  canvas.width = Math.round(img.width * s);
  canvas.height = Math.round(img.height * s);
  createImageBitmap(img).then((b) => { canvas.getContext('2d')?.drawImage(b, 0, 0, canvas.width, canvas.height); b.close(); });
  const text = document.createElement('textarea');
  text.readOnly = true;
  text.dir = 'rtl';
  text.placeholder = 'در حال خواندن…';
  const bar = document.createElement('div');
  bar.className = 'bar';
  card.append(h, canvas, text, bar);
  listEl.append(card);
  return card;
}

/** @param {HTMLElement} card @param {string} name @param {ImageData} img @param {any} page @param {number} wall */
function fillCard(card, name, img, page, wall) {
  card.classList.remove('busy');
  const canvas = /** @type {HTMLCanvasElement} */ (card.querySelector('canvas'));
  const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
  const s = canvas.width / img.width;
  ctx.lineWidth = 1;
  for (const l of page.lines) {
    ctx.strokeStyle = l.conf < 80 ? 'rgba(200, 60, 40, 0.9)' : 'rgba(30, 110, 200, 0.7)';
    ctx.strokeRect(l.bbox[0] * s, l.bbox[1] * s, (l.bbox[2] - l.bbox[0]) * s, (l.bbox[3] - l.bbox[1]) * s);
  }
  const text = /** @type {HTMLTextAreaElement} */ (card.querySelector('textarea'));
  text.value = page.text;
  const bar = /** @type {HTMLElement} */ (card.querySelector('.bar'));
  const info = document.createElement('span');
  info.textContent = `${fa.format(page.lines.length)} خط، ${fa.format(wall)} ثانیه`;
  bar.append(info,
    button('رونوشت', () => navigator.clipboard.writeText(page.text)),
    button('متن (txt)', () => save(`${name}.txt`, page.text, 'text/plain')),
    button('hOCR', () => save(`${name}.hocr`, page.hocr, 'text/html')));
  if (page.smallText) {
    const warn = document.createElement('p');
    warn.className = 'warn';
    warn.textContent = 'خط‌های این صفحه خیلی کوچک‌اند و دقت پایین می‌آید؛ اسکن ۳۰۰ dpi بهتر است.';
    card.append(warn);
  }
}

/** @param {string} label @param {() => void} onclick */
function button(label, onclick) {
  const b = document.createElement('button');
  b.textContent = label;
  b.onclick = onclick;
  return b;
}

/** @param {string} name @param {string} content @param {string} type */
function save(name, content, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type: `${type};charset=utf-8` }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

allBtn.onclick = () => save('parisaocr.txt', state.results.map((r) => r.text).join('\n\f\n'), 'text/plain');
