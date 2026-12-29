// Where a person's corrections are kept: IndexedDB, in a database of its own, so that an older version of the page
// still open in another tab goes on working. (They were in localStorage until 2026-12-23: 5 MB for all books together.
// What is there is taken over the first time a book opens, and left where it is.)
//
// - Every save names the revision it changes: a tab never writes over what another tab saved since.
// - A copy is put aside before anything replaces the corrections as a whole (see `backup`); the person can go back
//   to it ("نسخه‌های قبلی").

const DB = 'parisaocr-edits', VERSION = 1, KEEP = 8; // copies kept for a book, of each kind

/** @type {Promise<IDBDatabase> | null} */
let opening = null;
function db() {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('books')) d.createObjectStore('books'); // key -> {data, rev, when, legacy?}
      if (!d.objectStoreNames.contains('backups')) d.createObjectStore('backups'); // [key, when] -> {data, why, when}
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => { req.result.close(); opening = null; }; // a newer page may change the database
      resolve(req.result);
    };
    req.onerror = () => { opening = null; reject(req.error); };
  });
  return opening;
}

/** @template T @param {IDBRequest<T>} req @returns {Promise<T>} */
const done = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
/** @param {IDBTransaction} tx @returns {Promise<void>} */
const finished = (tx) => new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(tx.error); });

/** The time of the last change in DATA. @param {any} data */
const lastChange = (data) => String(data?.history?.at?.(-1)?.when ?? '');

/** What the page before this one kept in localStorage. @param {string} key @returns {{ data: any, mark: string } | null} */
function legacyOf(key) {
  try {
    const text = localStorage.getItem(key);
    if (!text) return null;
    const data = JSON.parse(text);
    return data && typeof data === 'object' ? { data, mark: `${text.length}:${lastChange(data)}` } : null;
  } catch { return null; }
}

/** The corrections kept for a book, and their revision (0: none). @param {string} key @returns {Promise<{ data: any, rev: number }>} */
export async function load(key) {
  const d = await db();
  const kept = await done(d.transaction('books').objectStore('books').get(key));
  const old = legacyOf(key);
  if (!old || kept?.legacy === old.mark) return { data: kept?.data ?? null, rev: kept?.rev ?? 0 };
  // not taken over yet, or an old tab has changed it since: the one changed last is used, the other put aside
  const newer = !kept || lastChange(old.data) > lastChange(kept.data);
  if (kept) await backup(key, newer ? kept.data : old.data, 'tab');
  const data = newer ? old.data : kept.data, rev = (kept?.rev ?? 0) + 1;
  const tx = d.transaction('books', 'readwrite');
  tx.objectStore('books').put({ data, rev, when: Date.now(), legacy: old.mark }, key);
  await finished(tx);
  return { data, rev };
}

/** The revision kept now. @param {string} key @returns {Promise<number>} */
export async function revision(key) {
  return (await done((await db()).transaction('books').objectStore('books').get(key)))?.rev ?? 0;
}

/**
 * Keep DATA, which was made from revision REV. -> the new revision; null, and nothing kept, if another tab saved since.
 * @param {string} key @param {any} data @param {number} rev @returns {Promise<number | null>}
 */
export async function save(key, data, rev) {
  const tx = (await db()).transaction('books', 'readwrite', { durability: 'strict' }), books = tx.objectStore('books');
  const end = finished(tx);
  const kept = await done(books.get(key));
  if ((kept?.rev ?? 0) !== rev) { await end; return null; }
  books.put({ ...kept, data, rev: rev + 1, when: Date.now() }, key);
  await end;
  return rev + 1;
}

/**
 * Put a copy of DATA aside. WHY: 'visit' (as they were when the book was opened, before the first change), 'load' (before a file took their
 * place), 'restore' (before an earlier copy did), 'fit' (before they were moved to a page read again), 'tab' (another
 * tab's), 'agent' (before an assistant's first change). The oldest beyond KEEP of a kind go. WHEN: writes over the copy of that time.
 * @param {string} key @param {any} data @param {string} why @param {number} [when] @returns {Promise<number>} its time
 */
export async function backup(key, data, why, when) {
  const tx = (await db()).transaction('backups', 'readwrite'), store = tx.objectStore('backups');
  const end = finished(tx);
  const range = IDBKeyRange.bound([key, 0], [key, Infinity]);
  const [keys, values] = await Promise.all([done(store.getAllKeys(range)), done(store.getAll(range))]);
  const taken = new Set(keys.map((k) => /** @type {any} */ (k)[1]));
  let at = when ?? Date.now();
  while (when === undefined && taken.has(at)) at++;
  store.put({ data, why, when: at }, [key, at]);
  const same = keys.filter((k, i) => values[i].why === why && /** @type {any} */ (k)[1] !== at);
  for (const k of same.slice(0, Math.max(0, same.length - KEEP + 1))) store.delete(k);
  await end;
  return at;
}

/** The copies put aside, newest first. @param {string} key @returns {Promise<{ data: any, why: string, when: number }[]>} */
export async function backups(key) {
  const store = (await db()).transaction('backups').objectStore('backups');
  return (await done(store.getAll(IDBKeyRange.bound([key, 0], [key, Infinity])))).reverse();
}
