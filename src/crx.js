'use strict';
// Reads Chrome Web Store packages (CRX3): checks who signed them, then unpacks them safely.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { createHash, createPublicKey, verify } = require('node:crypto');

// SHA-256 of the key Google signs every Web Store package with (Chromium: crx_verifier.cc).
const STORE_KEY = '61f7f2a6bfcf74cd0bc1fe2497cc9b04254c658f79f2145392867ea8366367cf';
const LIMITS = { files: 20000, bytes: 400 * 1024 * 1024 };

const sha256 = (b) => createHash('sha256').update(b).digest();
const toId = (hash) => hash.subarray(0, 16).toString('hex').replace(/./g, (c) => String.fromCharCode(97 + parseInt(c, 16)));

// Minimal protobuf reader for length-delimited fields, which is all a CRX header contains.
function fields(buf) {
  const out = [];
  let i = 0;
  const varint = () => {
    let v = 0;
    for (let shift = 1; ; shift *= 128) {
      if (i >= buf.length || shift > 2 ** 35) throw new Error('Damaged package header.');
      const b = buf[i++];
      v += (b & 127) * shift;
      if (b < 128) return v;
    }
  };
  while (i < buf.length) {
    const key = varint();
    if (key % 8 !== 2) throw new Error('Damaged package header.');
    const len = varint();
    if (i + len > buf.length) throw new Error('Damaged package header.');
    out.push([Math.floor(key / 8), buf.subarray(i, i + len)]);
    i += len;
  }
  return out;
}

// Returns the zip part and the developer's key, or throws. Nothing is written before this passes.
function verifyCrx(crx, expectedId) {
  if (crx.length < 12 || crx.toString('latin1', 0, 4) !== 'Cr24' || crx.readUInt32LE(4) !== 3) throw new Error('This is not a Chrome extension package.');
  const headerEnd = 12 + crx.readUInt32LE(8);
  if (headerEnd > crx.length) throw new Error('Damaged package header.');
  const header = fields(crx.subarray(12, headerEnd));
  const zip = crx.subarray(headerEnd);
  const signed = header.find(([n]) => n === 10000)?.[1];
  const id = signed && fields(signed).find(([n]) => n === 1)?.[1];
  if (!id || toId(id) !== expectedId) throw new Error('The package belongs to a different extension.');
  const len = Buffer.alloc(4);
  len.writeUInt32LE(signed.length);
  const message = Buffer.concat([Buffer.from('CRX3 SignedData\0'), len, signed, zip]);

  let developerKey = null;
  let store = false;
  for (const [n, proof] of header) {
    if (n !== 2 && n !== 3) continue; // 2 = RSA, 3 = ECDSA, both over SHA-256
    const p = Object.fromEntries(fields(proof));
    const key = createPublicKey({ key: p[1], format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== (n === 2 ? 'rsa' : 'ec') || !verify('sha256', message, key, p[2])) throw new Error('The signature is wrong. The package was changed on its way here.');
    const hash = sha256(p[1]);
    if (toId(hash) === expectedId) developerKey = p[1];
    if (hash.toString('hex') === STORE_KEY) store = true;
  }
  if (!developerKey) throw new Error('The developer signature is missing.');
  if (!store) throw new Error('The Chrome Web Store signature is missing.');
  return { zip, key: Buffer.from(developerKey).toString('base64') };
}

// Unpacks only plain files, only below dest, and only up to a fixed size.
function unzip(zip, dest) {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('Damaged package.');
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (count > LIMITS.files) throw new Error('The package has too many files.');
  const base = path.resolve(dest) + path.sep;
  const seen = new Set();
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('Damaged package.');
    const method = zip.readUInt16LE(at + 10);
    const packed = zip.readUInt32LE(at + 20);
    const nameLen = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLen);
    at += 46 + nameLen + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    if (name.endsWith('/') || name.startsWith('_metadata/')) continue;
    const file = path.resolve(dest, name);
    // No absolute paths, "..", drive letters, streams, reserved device names or duplicates.
    if (!file.startsWith(base) || /[\\:*?"<>|\0-\x1f]|(^|\/)(con|prn|aux|nul|com\d|lpt\d)(\.|\/|$)|[. ](\/|$)/i.test(name) || seen.has(file.toLowerCase())) throw new Error('The package contains an unsafe file name.');
    seen.add(file.toLowerCase());
    if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error('Damaged package.');
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + packed);
    if (method !== 0 && method !== 8) throw new Error('The package uses an unknown compression.');
    const data = method === 0 ? raw : raw.length ? zlib.inflateRawSync(raw, { maxOutputLength: LIMITS.bytes - total + 1 }) : raw;
    total += data.length;
    if (total > LIMITS.bytes) throw new Error('The package is too large.');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data, { flag: 'wx' });
  }
}

module.exports = { verifyCrx, unzip };
