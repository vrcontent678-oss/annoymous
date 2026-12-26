'use strict';
// Which country an IP address belongs to, from the database that ships with Tor. Nothing is sent anywhere.
const fs = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');
const { torDir } = require('./config');

function toNumber(ip) {
  if (net.isIPv4(ip)) return ip.split('.').reduce((n, x) => n * 256n + BigInt(x), 0n);
  const [head, tail] = new URL(`http://[${ip}]/`).hostname.slice(1, -1).split('::').map((s) => (s ? s.split(':') : []));
  const parts = tail ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  return parts.reduce((n, x) => n * 65536n + BigInt(`0x${x}`), 0n);
}

async function countryOf(ip) {
  const v = net.isIP(ip);
  if (!v || ip.includes('%')) return '';
  const want = toNumber(ip);
  const num = v === 4 ? BigInt : toNumber;
  const buf = await fs.readFile(path.join(torDir, v === 4 ? 'geoip' : 'geoip6'));
  // Binary search over sorted "first,last,CC" lines.
  let lo = 0;
  while (buf[lo] === 35) lo = buf.indexOf(10, lo) + 1; // comments
  let hi = buf.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const start = Math.max(lo, buf.lastIndexOf(10, mid - 1) + 1);
    let end = buf.indexOf(10, start);
    if (end < 0) end = buf.length;
    const [first, last, cc] = buf.toString('latin1', start, end).trim().split(',');
    if (!cc) return '';
    if (want < num(first)) hi = start;
    else if (want > num(last)) lo = end + 1;
    else return /^[A-Z]{2}$/.test(cc) ? cc.toLowerCase() : '';
  }
  return '';
}

module.exports = { countryOf };
