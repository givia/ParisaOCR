// The embedded font: Vazirmatn Regular and Bold (SIL OFL 1.1, bundled) (parisaocr/ebook/fonts.py).

export const PLAIN = { normal: 'Vazirmatn-Regular.ttf', bold: 'Vazirmatn-Bold.ttf' };

/**
 * {family: {weight: [file name in the EPUB, bytes]}}. READ gives a font file's bytes by its name: in the
 * browser `(f) => fetch(`fonts/${f}`).then((r) => r.arrayBuffer())`, in Node a read from parisaocr/fonts.
 * @param {(name: string) => Promise<ArrayBuffer | Uint8Array>} read
 * @returns {Promise<Record<string, Record<string, [string, Uint8Array]>>>}
 */
export async function embedded(read) {
  /** @type {Record<string, [string, Uint8Array]>} */
  const weights = {};
  for (const [w, f] of Object.entries(PLAIN)) {
    const data = await read(f);
    weights[w] = [f, data instanceof Uint8Array ? data : new Uint8Array(data)];
  }
  return { Vazirmatn: weights };
}
