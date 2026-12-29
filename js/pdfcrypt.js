// Reading encrypted PDFs that open without a password (the standard security handler with an empty user
// password: files a publisher or a scanner's program only marked "no printing, no changes"). pdf-lib reads
// no encrypted file. Every version of the handler: RC4 of 40 to 128 bits, AES-128 (V4) and AES-256 (V5).
// ISO 32000-2, 7.6.

import { PDFArray, PDFBool, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFString } from '../vendor/pdf-lib/pdf-lib.esm.min.js';

const PAD = Uint8Array.from([0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41, 0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08,
  0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68, 0x3E, 0x80, 0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A]);

/** @param {(Uint8Array | number[])[]} parts */
function join(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
/** @param {Uint8Array} a @param {Uint8Array} b */
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

const S1 = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const K1 = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0);
/** @param {Uint8Array} data */
export function md5(data) {
  const n = ((data.length + 8) >> 6) + 1, buf = new Uint8Array(n * 64), v = new DataView(buf.buffer);
  buf.set(data);
  buf[data.length] = 0x80;
  v.setUint32(n * 64 - 8, data.length << 3, true);
  v.setUint32(n * 64 - 4, Math.floor(data.length / 2 ** 29), true);
  let a0 = 0x67452301, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476;
  for (let at = 0; at < buf.length; at += 64) {
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      const r = i >> 4;
      let f, g;
      if (r === 0) { f = (b & c) | (~b & d); g = i; }
      else if (r === 1) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
      else if (r === 2) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
      else { f = c ^ (b | ~d); g = (7 * i) & 15; }
      const x = (a + f + K1[i] + v.getInt32(at + 4 * g, true)) | 0, s = S1[4 * r + (i & 3)];
      a = d; d = c; c = b;
      b = (b + ((x << s) | (x >>> (32 - s)))) | 0;
    }
    a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
  }
  const out = new DataView(new ArrayBuffer(16));
  [a0, b0, c0, d0].forEach((x, i) => out.setInt32(4 * i, x, true));
  return new Uint8Array(out.buffer);
}

/** @param {Uint8Array} key @param {Uint8Array} data */
export function rc4(key, data) {
  const s = Uint8Array.from({ length: 256 }, (_, i) => i), out = new Uint8Array(data.length);
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    const t = s[i];
    j = (j + t) & 255;
    s[i] = s[j]; s[j] = t;
    out[k] = data[k] ^ s[(s[i] + t) & 255];
  }
  return out;
}

// AES tables: the S-box, its inverse, and the inverse cipher's InvSubBytes with InvMixColumns
const SBOX = new Uint8Array(256), INV = new Uint8Array(256), T = [0, 1, 2, 3].map(() => new Uint32Array(256));
{
  const mul = (/** @type {number} */ a, /** @type {number} */ b) => { let r = 0; for (; b; b >>= 1) { if (b & 1) r ^= a; a = (a << 1) ^ (a & 128 ? 0x11b : 0); } return r; };
  for (let p = 1, q = 1, k = 0; k < 255; k++) {
    p = p ^ ((p << 1) & 255) ^ (p & 128 ? 0x1b : 0); // times 3
    q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 255; // divided by 3
    if (q & 128) q ^= 9;
    const rot = (/** @type {number} */ n) => ((q << n) | (q >> (8 - n))) & 255;
    SBOX[p] = q ^ rot(1) ^ rot(2) ^ rot(3) ^ rot(4) ^ 0x63;
  }
  SBOX[0] = 0x63;
  SBOX.forEach((v, i) => { INV[v] = i; });
  for (let i = 0; i < 256; i++) {
    const s = INV[i], w = ((mul(s, 14) << 24) | (mul(s, 9) << 16) | (mul(s, 13) << 8) | mul(s, 11)) >>> 0;
    for (let k = 0; k < 4; k++) T[k][i] = k ? (w >>> (8 * k)) | (w << (32 - 8 * k)) : w;
  }
}

/** The inverse cipher's round keys. @param {Uint8Array} key 16 or 32 bytes */
function roundKeys(key) {
  const nk = key.length / 4, rounds = nk + 6, w = new Uint32Array(4 * (rounds + 1)), v = new DataView(key.buffer, key.byteOffset, key.length);
  const sub = (/** @type {number} */ x) => (SBOX[x >>> 24] << 24) | (SBOX[(x >>> 16) & 255] << 16) | (SBOX[(x >>> 8) & 255] << 8) | SBOX[x & 255];
  let rcon = 1;
  for (let i = 0; i < w.length; i++) {
    if (i < nk) { w[i] = v.getUint32(4 * i); continue; }
    let t = w[i - 1];
    if (i % nk === 0) { t = sub((t << 8) | (t >>> 24)) ^ (rcon << 24); rcon = (rcon << 1) ^ (rcon & 128 ? 0x11b : 0); }
    else if (nk > 6 && i % nk === 4) t = sub(t);
    w[i] = w[i - nk] ^ t;
  }
  for (let i = 4; i < 4 * rounds; i++) { const x = w[i]; w[i] = T[0][SBOX[x >>> 24]] ^ T[1][SBOX[(x >>> 16) & 255]] ^ T[2][SBOX[(x >>> 8) & 255]] ^ T[3][SBOX[x & 255]]; }
  return { w, rounds };
}

/** AES-CBC, decrypted; PADDED: the padding taken off. @param {Uint8Array} key @param {Uint8Array} iv @param {Uint8Array} data @param {boolean} [padded] */
export function aesCbcDecrypt(key, iv, data, padded = true) {
  const { w, rounds } = roundKeys(key), n = data.length - (data.length % 16), out = new Uint8Array(n);
  const src = new DataView(data.buffer, data.byteOffset, data.length), dst = new DataView(out.buffer), v = new DataView(iv.buffer, iv.byteOffset, 16);
  const last = [0, 4, 8, 12].map((k) => v.getUint32(k)), [T0, T1, T2, T3] = T;
  for (let at = 0; at < n; at += 16) {
    const c0 = src.getUint32(at), c1 = src.getUint32(at + 4), c2 = src.getUint32(at + 8), c3 = src.getUint32(at + 12);
    let k = 4 * rounds, a = c0 ^ w[k], b = c1 ^ w[k + 1], c = c2 ^ w[k + 2], d = c3 ^ w[k + 3];
    for (k -= 4; k > 0; k -= 4) {
      const e = T0[a >>> 24] ^ T1[(d >>> 16) & 255] ^ T2[(c >>> 8) & 255] ^ T3[b & 255] ^ w[k];
      const f = T0[b >>> 24] ^ T1[(a >>> 16) & 255] ^ T2[(d >>> 8) & 255] ^ T3[c & 255] ^ w[k + 1];
      const g = T0[c >>> 24] ^ T1[(b >>> 16) & 255] ^ T2[(a >>> 8) & 255] ^ T3[d & 255] ^ w[k + 2];
      d = T0[d >>> 24] ^ T1[(c >>> 16) & 255] ^ T2[(b >>> 8) & 255] ^ T3[a & 255] ^ w[k + 3];
      a = e; b = f; c = g;
    }
    const s = (/** @type {number} */ p, /** @type {number} */ q, /** @type {number} */ r, /** @type {number} */ t) => (INV[p >>> 24] << 24) | (INV[(q >>> 16) & 255] << 16) | (INV[(r >>> 8) & 255] << 8) | INV[t & 255];
    dst.setUint32(at, (s(a, d, c, b) ^ w[0] ^ last[0]) >>> 0);
    dst.setUint32(at + 4, (s(b, a, d, c) ^ w[1] ^ last[1]) >>> 0);
    dst.setUint32(at + 8, (s(c, b, a, d) ^ w[2] ^ last[2]) >>> 0);
    dst.setUint32(at + 12, (s(d, c, b, a) ^ w[3] ^ last[3]) >>> 0);
    last[0] = c0; last[1] = c1; last[2] = c2; last[3] = c3;
  }
  const pad = padded && n ? out[n - 1] : 0;
  return pad >= 1 && pad <= 16 ? out.subarray(0, n - pad) : out;
}

/** @param {string} name @param {Uint8Array} data */
const sha = async (name, data) => new Uint8Array(await crypto.subtle.digest(name, /** @type {any} */ (data)));

/** The hash of revision 6 (algorithm 2.B) of the empty password; revision 5: one SHA-256. @param {Uint8Array} salt @param {number} R */
async function hash(salt, R) {
  let k = await sha('SHA-256', salt);
  if (R < 6) return k;
  for (let i = 0, e = new Uint8Array(1); i < 64 || e[e.length - 1] > i - 32; i++) {
    const block = new Uint8Array(64 * k.length);
    for (let j = 0; j < 64; j++) block.set(k, j * k.length);
    const key = await crypto.subtle.importKey('raw', k.slice(0, 16), 'AES-CBC', false, ['encrypt']);
    e = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: k.slice(16, 32) }, key, block)).subarray(0, block.length); // without the padding block
    k = await sha(['SHA-256', 'SHA-384', 'SHA-512'][e.subarray(0, 16).reduce((s, v) => s + v, 0) % 3], e);
  }
  return k.slice(0, 32);
}

/**
 * What decrypts the objects of a file: (object, number, generation) -> the object with its strings and
 * stream in the clear. Throws an Error named PasswordException if the file wants a password.
 * @param {PDFDict} enc the file's Encrypt dictionary @param {Uint8Array} id the first part of its ID
 */
export async function decryptor(enc, id) {
  const get = (/** @type {PDFDict} */ d, /** @type {string} */ k) => d.lookup(PDFName.of(k));
  const num = (/** @type {string} */ k, /** @type {number} */ or) => { const v = get(enc, k); return v instanceof PDFNumber ? v.asNumber() : or; };
  const bytes = (/** @type {string} */ k) => /** @type {any} */ (get(enc, k))?.asBytes() ?? new Uint8Array();
  const name = (/** @type {any} */ v) => (v instanceof PDFName ? v.asString().slice(1) : null);
  const V = num('V', 0), R = num('R', 2), O = bytes('O'), U = bytes('U'), meta = get(enc, 'EncryptMetadata') !== PDFBool.False;
  if (name(get(enc, 'Filter')) !== 'Standard' || ![1, 2, 4, 5].includes(V)) throw new Error(`رمزگذاری ناشناخته‌ی PDF (${name(get(enc, 'Filter'))}, V${V})`);
  const locked = () => Object.assign(new Error('این PDF رمز می‌خواهد'), { name: 'PasswordException' });

  /** @type {Uint8Array} */
  let key;
  if (V === 5) {
    if (!same(await hash(U.slice(32, 40), R), U.slice(0, 32))) throw locked();
    key = aesCbcDecrypt(await hash(U.slice(40, 48), R), new Uint8Array(16), bytes('UE').slice(0, 32), false);
  } else {
    const n = V === 1 ? 5 : V === 4 ? 16 : num('Length', 40) / 8, P = num('P', 0) | 0;
    key = md5(join(PAD, O.subarray(0, 32), [P & 255, (P >> 8) & 255, (P >> 16) & 255, (P >> 24) & 255], id, R >= 4 && !meta ? [255, 255, 255, 255] : []));
    if (R >= 3) for (let i = 0; i < 50; i++) key = md5(key.subarray(0, n));
    key = key.slice(0, n);
    let u = R === 2 ? PAD : md5(join(PAD, id));
    for (let i = 0; i < (R === 2 ? 1 : 20); i++) u = rc4(key.map((v) => v ^ i), u);
    if (!same(u, U.subarray(0, u.length))) throw locked();
  }

  /** How a crypt filter works. @param {string | null} filter */
  const method = (filter) => {
    if (V < 4) return 'V2';
    if (!filter || filter === 'Identity') return 'None';
    const cf = get(enc, 'CF'), f = cf instanceof PDFDict ? get(cf, filter) : null;
    return (f instanceof PDFDict && name(get(f, 'CFM'))) || 'None';
  };
  const ofStrings = method(name(get(enc, 'StrF'))), ofStreams = method(name(get(enc, 'StmF')));

  /** @param {Uint8Array} data @param {string} how @param {number} n @param {number} g */
  const clear = (data, how, n, g) => {
    if (how === 'None') return data;
    const own = how === 'AESV3' ? key
      : md5(join(key, [n & 255, (n >> 8) & 255, (n >> 16) & 255, g & 255, (g >> 8) & 255], how === 'AESV2' ? [0x73, 0x41, 0x6C, 0x54] : [])).subarray(0, Math.min(16, key.length + 5));
    if (how === 'V2') return rc4(own, data);
    return data.length < 32 ? new Uint8Array() : aesCbcDecrypt(own.slice(), data.subarray(0, 16), data.subarray(16));
  };

  /** @param {any} o @param {number} n @param {number} g @returns {any} */
  const walk = (o, n, g) => {
    if (o instanceof PDFString || o instanceof PDFHexString) {
      return PDFHexString.of(Array.from(clear(o.asBytes(), ofStrings, n, g), (v) => v.toString(16).padStart(2, '0')).join(''));
    }
    if (o instanceof PDFArray) for (let i = 0; i < o.size(); i++) o.set(i, walk(o.get(i), n, g));
    else if (o instanceof PDFDict) for (const [k, v] of o.entries()) o.set(k, walk(v, n, g));
    return o;
  };
  return (/** @type {any} */ o, /** @type {number} */ n, /** @type {number} */ g, /** @type {(() => Uint8Array) | undefined} */ whole) => {
    if (!(o instanceof PDFRawStream)) return walk(o, n, g);
    const type = name(o.dict.get(PDFName.of('Type')));
    if (type === 'XRef') return o;
    walk(o.dict, n, g);
    let how = ofStreams;
    if (type === 'Metadata' && !meta) how = 'None';
    const f = o.dict.get(PDFName.of('Filter')), first = f instanceof PDFArray ? f.get(0) : f;
    if (name(first) === 'Crypt') { // a filter of its own, Identity unless named
      let p = o.dict.get(PDFName.of('DecodeParms'));
      if (p instanceof PDFArray) p = p.get(0);
      how = method(p instanceof PDFDict ? name(p.get(PDFName.of('Name'))) : null);
      if (f instanceof PDFArray) { f.remove(0); const q = o.dict.get(PDFName.of('DecodeParms')); if (q instanceof PDFArray) q.remove(0); }
      else { o.dict.delete(PDFName.of('Filter')); o.dict.delete(PDFName.of('DecodeParms')); }
    }
    /** @type {any} */ (o).contents = clear(how.startsWith('AES') && o.contents.length % 16 && whole ? whole() : o.contents, how, n, g);
    return o;
  };
}
