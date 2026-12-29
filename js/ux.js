// Help, and the report of something that went wrong: what the page was, what the person changed on it and
// the last things they did, saved as one file on their own device (nothing is sent).

const $ = (/** @type {string} */ sel) => /** @type {HTMLElement} */ (document.querySelector(sel));

/**
 * The key pressed, as its Latin letter or digit when the keyboard writes another script ("ا" is h).
 * @param {KeyboardEvent} e
 */
export function latinKey(e) {
  if (/^[\x20-\x7e]$/.test(e.key)) return e.key.toLowerCase();
  if (e.key.length !== 1) return e.key; // Escape, ArrowLeft …
  const m = /^(?:Key|Digit)([A-Z0-9])$/.exec(e.code);
  return m ? m[1].toLowerCase() : e.key;
}

/** The last things done and said. @type {{ t: string, what: string }[]} */
const log = [];
/** @param {string} what */
function note(what) {
  if (log.length && log[log.length - 1].what === what) return;
  log.push({ t: new Date().toISOString().slice(11, 23), what });
  if (log.length > 150) log.shift();
}

/** A thing on the page, shortly. @param {EventTarget | null} t */
function name(t) {
  if (!(t instanceof Element)) return '?';
  const data = Object.entries(/** @type {any} */ (t).dataset ?? {}).map(([k, v]) => `[${k}=${v}]`).join('');
  const text = t instanceof HTMLButtonElement ? ` «${(t.textContent ?? '').trim().slice(0, 30)}»` : '';
  return `${t.tagName.toLowerCase()}${t.id ? `#${t.id}` : ''}${data}${text}`;
}

/** @param {{ current: () => any, save: (name: string, content: BlobPart, type: string) => void }} host */
export function initUx({ current, save }) {
  const typing = (/** @type {EventTarget | null} */ t) => t instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName);
  addEventListener('click', (e) => note(`click ${name(e.target)}`), true);
  addEventListener('keydown', (e) => note(typing(e.target) ? `typing in ${name(e.target)}` : `key ${e.ctrlKey ? 'Ctrl+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.key} (${e.code})`), true);
  addEventListener('error', (e) => note(`ERROR ${e.message} ${e.filename}:${e.lineno}`));
  addEventListener('unhandledrejection', (e) => note(`REJECTED ${e.reason?.stack ?? e.reason}`));
  for (const [id, what] of [['#status', 'status'], ['#toast-text', 'changed'], ['#issue-now', 'issue'], ['#page-name', 'page']]) {
    new MutationObserver(() => note(`${what}: ${$(id).textContent?.slice(0, 160)}`)).observe($(id), { childList: true, characterData: true, subtree: true });
  }

  const help = /** @type {HTMLDialogElement} */ ($('#help-box')), box = /** @type {HTMLDialogElement} */ ($('#report-box'));
  const openReport = () => { if (!document.querySelector('dialog[open]')) { box.returnValue = ''; box.showModal(); } };
  $('#help').onclick = () => help.showModal();
  $('#report').onclick = openReport;
  document.addEventListener('keydown', (e) => {
    if (e.key === 'F1') { e.preventDefault(); openReport(); return; }
    if ((e.key === '?' || e.key === '؟') && !typing(e.target) && !document.querySelector('dialog[open]')) { e.preventDefault(); help.showModal(); }
  });
  box.addEventListener('close', async () => {
    if (box.returnValue !== 'go') return;
    const form = /** @type {HTMLFormElement} */ (box.querySelector('form')), data = new FormData(form);
    const S = /** @type {any} */ (window).parisaocrBook, app = /** @type {any} */ (window).parisaocr, p = current();
    let image = null;
    if (data.get('image') && p?.preview) {
      image = await fetch(p.preview).then((r) => r.blob()).then((b) => new Promise((done) => { const r = new FileReader(); r.onload = () => done(r.result); r.readAsDataURL(b); })).catch(() => null);
    }
    const { records, ...result } = p?.result ?? {};
    const when = new Date().toISOString();
    save(`parisaocr-report-${when.slice(0, 19).replace(/[:T]/g, '-')}.json`, JSON.stringify({
      note: data.get('note'), when, browser: navigator.userAgent, address: location.search, window: [innerWidth, innerHeight, devicePixelRatio], gpu: app.gpu, threads: app.threads,
      files: app.docs.map((/** @type {any} */ d) => ({ name: d.name, dpi: d.dpi, pages: d.pages.length, read: d.pages.filter((/** @type {any} */ x) => x.status === 'done').length })),
      page: p && { index: p.index, name: p.name, status: p.status, error: p.error, width: p.width, height: p.height, records, notenum: result.notenum },
      book: { on: S.on, tab: S.tab, sel: S.sel, linking: S.linking, pic: S.pic, tbl: S.tbl, cut: S.cut, building: S.building, stale: S.stale, issue: S.issueAt,
        decided: S.view?.pages?.[p?.index] ?? null, corrections: S.corrections.pages[p?.index] ?? null, corrected: Object.keys(S.corrections.pages), issues: S.view?.issues ?? null },
      log, image,
    }, null, 1), 'application/json');
    form.reset();
  });
}
