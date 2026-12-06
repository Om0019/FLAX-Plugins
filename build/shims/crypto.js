/**
 * Drop-in for the slice of Node's `crypto` the scrapers use, built on crypto-js
 * (which Nuvio injects) so a plugin needs neither Node nor WebCrypto.
 *
 *   createHash(sha1|sha256|sha512|md5).update().digest(hex|base64|buffer)
 *   createDecipheriv(aes-128/192/256-cbc | aes-128/192/256-gcm)
 *   pbkdf2Sync, randomBytes, randomUUID
 *
 * AES-GCM is decrypt-only and does NOT verify the auth tag (crypto-js has no GCM;
 * this is CTR keystream XOR). Callers feed the result to JSON.parse, so a bad key
 * still fails there.
 */
const CryptoJS = require('crypto-js');
const { Buffer } = require('buffer');

const HASHERS = {
  md5: CryptoJS.MD5,
  sha1: CryptoJS.SHA1,
  sha256: CryptoJS.SHA256,
  sha512: CryptoJS.SHA512
};
const HASHER_ALGOS = {
  sha1: CryptoJS.algo.SHA1,
  sha256: CryptoJS.algo.SHA256,
  sha512: CryptoJS.algo.SHA512
};

function toWordArray(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const words = [];
  for (let i = 0; i < b.length; i += 1) words[i >>> 2] |= b[i] << (24 - (i % 4) * 8);
  return CryptoJS.lib.WordArray.create(words, b.length);
}

function fromWordArray(wa) {
  const out = Buffer.alloc(wa.sigBytes);
  for (let i = 0; i < wa.sigBytes; i += 1) out[i] = (wa.words[i >>> 2] >>> (24 - (i % 4) * 8)) & 0xff;
  return out;
}

function toBuffer(data, enc) {
  if (typeof data === 'string') return Buffer.from(data, enc);
  return Buffer.isBuffer(data) ? data : Buffer.from(data);
}

function createHash(algorithm) {
  const name = String(algorithm).toLowerCase().replace('-', '');
  const hasher = HASHERS[name];
  if (!hasher) throw new Error(`Digest method not supported: ${algorithm}`);
  // Strings are hashed as-is: the proof-of-work loops call this thousands of times.
  let text = '';
  let chunks = null;

  return {
    update(data, enc) {
      if (typeof data === 'string' && (!enc || enc === 'utf8') && !chunks) {
        text += data;
      } else {
        if (!chunks) chunks = text ? [Buffer.from(text, 'utf8')] : [];
        chunks.push(toBuffer(data, enc));
      }
      return this;
    },
    digest(encoding) {
      const wa = chunks ? hasher(toWordArray(Buffer.concat(chunks))) : hasher(text);
      if (encoding === 'hex') return wa.toString(CryptoJS.enc.Hex);
      if (encoding === 'base64') return wa.toString(CryptoJS.enc.Base64);
      const out = fromWordArray(wa);
      return encoding ? out.toString(encoding) : out;
    }
  };
}

function stripPkcs7(buf) {
  const pad = buf[buf.length - 1];
  if (!buf.length || pad < 1 || pad > 16 || pad > buf.length) throw new Error('bad decrypt');
  for (let i = buf.length - pad; i < buf.length; i += 1) if (buf[i] !== pad) throw new Error('bad decrypt');
  return buf.subarray(0, buf.length - pad);
}

function decryptCbc(key, iv, data, autoPadding) {
  if (data.length % 16 !== 0) throw new Error('wrong final block length');
  const out = CryptoJS.AES.decrypt(
    { ciphertext: toWordArray(data) },
    toWordArray(key),
    { iv: toWordArray(iv), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.NoPadding }
  );
  const plain = fromWordArray(out);
  return autoPadding ? stripPkcs7(plain) : plain;
}

function decryptGcm(key, iv, data) {
  if (iv.length !== 12) throw new Error('Only 12-byte AES-GCM IVs are supported');
  const blocks = Math.ceil(data.length / 16);
  const counters = Buffer.alloc(blocks * 16);
  for (let i = 0; i < blocks; i += 1) {
    iv.copy(counters, i * 16);
    counters.writeUInt32BE(i + 2, i * 16 + 12); // J0 is counter 1; data starts at 2
  }
  const stream = fromWordArray(CryptoJS.AES.encrypt(
    toWordArray(counters),
    toWordArray(key),
    { mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.NoPadding }
  ).ciphertext);
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i += 1) out[i] = data[i] ^ stream[i];
  return out;
}

function createDecipheriv(algorithm, key, iv) {
  const match = /^aes-(128|192|256)-(cbc|gcm)$/i.exec(String(algorithm));
  if (!match) throw new Error(`Unsupported cipher: ${algorithm}`);
  const mode = match[2].toLowerCase();
  const keyBuf = toBuffer(key);
  const ivBuf = toBuffer(iv);
  if (keyBuf.length * 8 !== Number(match[1])) throw new Error('Invalid key length');
  const chunks = [];
  let autoPadding = true;

  return {
    setAutoPadding(value) { autoPadding = value !== false; return this; },
    setAuthTag() { return this; },
    setAAD() { return this; },
    // Everything is decrypted in final(): block ciphers need the whole input to know
    // where the padding is, and these payloads are small.
    update(data, inEnc, outEnc) {
      chunks.push(toBuffer(data, inEnc));
      return outEnc ? '' : Buffer.alloc(0);
    },
    final(outEnc) {
      const input = Buffer.concat(chunks);
      const out = mode === 'gcm' ? decryptGcm(keyBuf, ivBuf, input) : decryptCbc(keyBuf, ivBuf, input, autoPadding);
      return outEnc ? out.toString(outEnc) : out;
    }
  };
}

function pbkdf2Sync(password, salt, iterations, keylen, digest = 'sha1') {
  const Hasher = HASHER_ALGOS[String(digest).toLowerCase().replace('-', '')];
  if (!Hasher) throw new Error(`Invalid digest: ${digest}`);
  const wa = CryptoJS.PBKDF2(toWordArray(toBuffer(password)), toWordArray(toBuffer(salt)), {
    keySize: Math.ceil(keylen / 4),
    iterations,
    hasher: Hasher
  });
  return fromWordArray(wa).subarray(0, keylen);
}

function randomBytes(size) {
  const out = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1) out[i] = Math.floor(Math.random() * 256);
  return out;
}

function randomUUID() {
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

module.exports = { createHash, createDecipheriv, pbkdf2Sync, randomBytes, randomUUID };
