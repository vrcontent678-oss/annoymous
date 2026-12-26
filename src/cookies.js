'use strict';
// Lists and deletes cookies. Values never leave this file: a login cookie works like a password.
const { site } = require('./urls');

const hostOf = (c) => c.domain.replace(/^\./, '');
const siteOf = (c) => site(`https://${hostOf(c)}/`) || hostOf(c);
const same = (a, b) => a.name === b.name && a.domain === b.domain && a.path === b.path;

async function list(ses) {
  const sites = new Map();
  for (const c of await ses.cookies.get({})) {
    const s = siteOf(c);
    if (!sites.has(s)) sites.set(s, []);
    sites.get(s).push({ name: c.name, domain: c.domain, path: c.path, expires: c.session ? 0 : Math.round(c.expirationDate * 1000) });
  }
  return [...sites].sort(([a], [b]) => a.localeCompare(b))
    .map(([name, cookies]) => ({ site: name, cookies: cookies.sort((a, b) => a.name.localeCompare(b.name) || a.domain.localeCompare(b.domain) || a.path.localeCompare(b.path)) }));
}

// Electron's cookies.remove(url, name) also deletes namesakes on other paths and domains.
// Overwriting with an expired copy hits exactly one. Chromium lets only https replace a cookie with a secure namesake.
async function expire(ses, c, scheme = 'https') {
  await ses.cookies.set({
    url: `${scheme}://${hostOf(c)}${c.path}`, name: c.name, value: '', path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite,
    ...(c.hostOnly ? {} : { domain: c.domain }), expirationDate: 1,
  }).catch(() => {}); // the check decides
  if (scheme === 'https' && !c.secure && (await ses.cookies.get({ name: c.name })).some((x) => same(x, c))) await expire(ses, c, 'http');
}

async function remove(ses, key) {
  const found = (await ses.cookies.get({})).filter((c) => same(c, key));
  for (const c of found) await expire(ses, c);
  await ses.cookies.flushStore();
  if ((await ses.cookies.get({})).some((c) => same(c, key))) throw new Error('That cookie could not be deleted. Try deleting all data of this site.');
}

// Everything a site keeps, because many sites rebuild cookies from their other storage.
async function removeSite(ses, name, openUrls = []) {
  const mine = (await ses.cookies.get({})).filter((c) => siteOf(c) === name);
  for (const c of mine) await expire(ses, c);
  const origins = new Set([name, `www.${name}`, ...mine.map(hostOf)].flatMap((h) => [`https://${h}`, `http://${h}`]));
  for (const u of openUrls) if (site(u) === name) origins.add(new URL(u).origin);
  for (const origin of origins) await ses.clearStorageData({ origin });
  await ses.cookies.flushStore();
  if ((await ses.cookies.get({})).some((c) => siteOf(c) === name)) throw new Error('Some cookies came back. Close the open pages of this site and try again.');
}

// Writes cookies into a session and reads them back. Returns the ones that really arrived.
async function put(ses, cookies) {
  const settable = cookies.filter((c) => !c.expirationDate || c.expirationDate > Date.now() / 1000);
  for (const c of settable) {
    await ses.cookies.set({
      url: `https://${hostOf(c)}${c.path}`, name: c.name, value: c.value, path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite,
      ...(c.hostOnly ? {} : { domain: c.domain }), ...(c.expirationDate ? { expirationDate: c.expirationDate } : {}),
    }).catch(() => {}); // counted below
  }
  await ses.cookies.flushStore();
  const have = new Map((await ses.cookies.get({})).map((c) => [JSON.stringify([c.name, c.domain, c.path]), c.value]));
  return settable.filter((c) => have.get(JSON.stringify([c.name, c.domain, c.path])) === c.value);
}

// Copies one site's cookies, or all of them, to another profile. The originals go only after the copies were checked.
async function transfer(from, to, name, keep) {
  const mine = (await from.cookies.get({})).filter((c) => !name || siteOf(c) === name);
  const done = await put(to, mine);
  if (!keep) { for (const c of done) await expire(from, c); await from.cookies.flushStore(); }
  return { done: done.length, total: mine.length };
}

const SAME_SITE = { none: 'no_restriction', no_restriction: 'no_restriction', lax: 'lax', strict: 'strict' };
// Understands the two usual export formats: cookies.txt (Netscape) and JSON lists.
function parseFile(text) {
  const raw = [];
  const t = text.replace(/^\uFEFF/, '').trim();
  if (/^[[{]/.test(t)) {
    let j;
    try { j = JSON.parse(t); } catch { throw new Error('That file is damaged, so nothing was read.'); }
    for (const c of Array.isArray(j) ? j : Array.isArray(j.cookies) ? j.cookies : []) {
      if (!c || typeof c !== 'object') continue;
      const domain = String(c.domain ?? c.host ?? '');
      raw.push({ domain, name: c.name, value: c.value, path: c.path, secure: c.secure === true, httpOnly: c.httpOnly === true, hostOnly: c.hostOnly ?? !domain.startsWith('.'),
        expirationDate: c.session === true ? 0 : Number(c.expirationDate ?? c.expires ?? 0), sameSite: SAME_SITE[String(c.sameSite).toLowerCase()] || 'unspecified' });
    }
  } else {
    for (const line of t.split(/\r?\n/)) {
      const httpOnly = line.startsWith('#HttpOnly_');
      const f = (httpOnly ? line.slice(10) : line).split('\t');
      if ((line.startsWith('#') && !httpOnly) || f.length < 7) continue;
      raw.push({ domain: f[0], hostOnly: f[1].toUpperCase() !== 'TRUE', path: f[2], secure: f[3].toUpperCase() === 'TRUE', expirationDate: Number(f[4]), name: f[5], value: f.slice(6).join('\t'), httpOnly, sameSite: 'unspecified' });
    }
  }
  const out = [];
  for (const c of raw) {
    const host = c.domain.replace(/^\./, '').toLowerCase();
    if (!/^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/.test(host) || typeof c.name !== 'string' || typeof c.value !== 'string') continue;
    const hostOnly = c.hostOnly === true;
    out.push({ ...c, hostOnly, domain: hostOnly ? host : `.${host}`, path: /^\//.test(c.path) ? c.path : '/', secure: c.secure || c.sameSite === 'no_restriction', expirationDate: c.expirationDate > 0 ? c.expirationDate : 0 });
  }
  return out;
}

module.exports = { list, remove, removeSite, put, transfer, parseFile, siteOf };
