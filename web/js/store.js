// What was read stays in the browser (IndexedDB): a book added again (after a reload, or another day)
// gets the pages already read back at once, and only the rest are read. A file is known by its name,
// size and date, and the resolution it was read at. Where the browser can (Chrome, Edge), the file's
// handle is kept too, so a recent book reopens with one click.

const DB = 'parisaocr', VERSION = 1;

/** @type {Promise<IDBDatabase> | null} */
let opening = null;
function db() {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('pages')) d.createObjectStore('pages'); // [doc key, page n] -> what was read
      if (!d.objectStoreNames.contains('docs')) d.createObjectStore('docs'); // doc key -> {name, size, pages read, when, handle?}
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return opening;
}

/** @template T @param {IDBRequest<T>} req @returns {Promise<T>} */
const done = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });

/** The key of a file read at DPI. @param {File} file @param {number} dpi */
export const docKey = (file, dpi) => `${file.name}|${file.size}|${file.lastModified}|${dpi}`;

/** {n: what was kept} for a document. @param {string} key @returns {Promise<Map<number, any>>} */
export async function pagesOf(key) {
  const d = await db();
  const store = d.transaction('pages').objectStore('pages');
  const range = IDBKeyRange.bound([key, 0], [key, Infinity]);
  const [keys, values] = await Promise.all([done(store.getAllKeys(range)), done(store.getAll(range))]);
  return new Map(keys.map((k, i) => [/** @type {any} */ (k)[1], values[i]]));
}

/** Keep a page read. @param {string} key @param {number} n @param {any} value @param {{ name: string, size: number }} doc */
export async function keepPage(key, n, value, doc) {
  const d = await db();
  const tx = d.transaction(['pages', 'docs'], 'readwrite');
  tx.objectStore('pages').put(value, [key, n]);
  const docs = tx.objectStore('docs');
  const old = (await done(docs.get(key))) ?? {};
  docs.put({ ...old, name: doc.name, size: doc.size, when: Date.now() }, key);
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
}

/** Keep the file's handle, to reopen it later. @param {string} key @param {any} handle @param {{ name: string, size: number }} doc */
export async function keepHandle(key, handle, doc) {
  const d = await db();
  const docs = d.transaction('docs', 'readwrite').objectStore('docs');
  const old = (await done(docs.get(key))) ?? {};
  await done(docs.put({ ...old, name: doc.name, size: doc.size, when: old.when ?? Date.now(), handle }, key));
}

/** The books kept, most recent first: [{key, name, size, read, when, handle?}]. */
export async function recent() {
  const d = await db();
  const store = d.transaction('docs').objectStore('docs');
  const [keys, values] = await Promise.all([done(store.getAllKeys()), done(store.getAll())]);
  const pages = d.transaction('pages').objectStore('pages');
  const read = await Promise.all(keys.map((k) => done(pages.count(IDBKeyRange.bound([k, 0], [k, Infinity])))));
  return keys.map((k, i) => ({ key: String(k), ...values[i], read: read[i] })).sort((a, b) => (b.when ?? 0) - (a.when ?? 0));
}

/** Forget a book and its pages. @param {string} key */
export async function forget(key) {
  const d = await db();
  const tx = d.transaction(['pages', 'docs'], 'readwrite');
  tx.objectStore('pages').delete(IDBKeyRange.bound([key, 0], [key, Infinity]));
  tx.objectStore('docs').delete(key);
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
}
