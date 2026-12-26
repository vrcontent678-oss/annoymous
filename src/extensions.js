'use strict';
// Chrome extensions for one profile: install, update, switch on and off, and the toolbar buttons.
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { ipcMain } = require('electron');
const { ElectronChromeExtensions, setSessionPartitionResolver } = require('electron-chrome-extensions');
const { verifyCrx, unzip } = require('./crx');
const { userData } = require('./config');

const STORE = 'https://clients2.google.com/service/update2/crx';
const DAY = 864e5;
const isId = (v) => /^[a-p]{32}$/.test(v);
const storeQuery = (response, x) => `${STORE}?${new URLSearchParams({ response, os: 'win', arch: 'x64', os_arch: 'x64', prod: 'chromiumcrx', prodversion: process.versions.chrome, acceptformat: 'crx3', x })}`;
const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => String(v).split('.').map(Number));
  for (let i = 0; i < 4; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};

const MEANING = {
  tabs: 'See your open tabs', history: 'See your history', cookies: 'Read and change cookies', clipboardRead: 'Read what you copy',
  downloads: 'Manage downloads', management: 'Manage other extensions', webRequest: 'Watch network requests', declarativeNetRequest: 'Block or change requests',
  scripting: 'Run code in pages', debugger: 'Control pages completely', geolocation: 'Ask for your location', bookmarks: 'Read and change bookmarks',
};
// Chrome features this engine does not have. Better to say so before installing than to fail quietly.
const MISSING = {
  declarativeNetRequest: 'blocking requests (use the built-in ad blocker instead)', declarativeNetRequestWithHostAccess: 'blocking requests (use the built-in ad blocker instead)',
  webRequestBlocking: 'blocking requests (use the built-in ad blocker instead)', proxy: 'changing the connection (use the Anonymity switch instead)',
  nativeMessaging: 'talking to other programs on this PC', sidePanel: 'the side panel', history: 'browsing history, which is never saved here', bookmarks: 'bookmarks',
  identity: 'signing in with your Google account', sessions: 'recently closed tabs', tabCapture: 'recording tabs', desktopCapture: 'recording the screen',
};
const missing = (m) => [...new Set([...(m.permissions || [])].filter((p) => Object.hasOwn(MISSING, p)).map((p) => MISSING[p]))];
const summary = (perms, m) => {
  const list = (x) => x.map((y) => `  •  ${y}`).join('\n');
  const gaps = missing(m);
  return `It will be able to:\n${list(explain(perms)) || '  •  Nothing special'}${gaps.length ? `\n\nIt may not work fully. Not available here:\n${list(gaps)}` : ''}`;
};
function permissionsOf(m) {
  const hosts = [...(m.host_permissions || []), ...(m.content_scripts || []).flatMap((c) => c.matches || []), ...(m.permissions || []).filter((p) => /:\/\/|<all_urls>/.test(p))];
  return [...new Set([...hosts, ...(m.permissions || []).filter((p) => typeof p === 'string')])].sort();
}
function explain(perms) {
  const all = perms.some((p) => /^(<all_urls>|(\*|https?):\/\/\*\/)/.test(p));
  const sites = [...new Set(perms.filter((p) => p.includes('://')).map((p) => p.split('/')[2]))];
  const out = all ? ['Read and change everything on every website you visit'] : sites.length ? [`Read and change data on ${sites.slice(0, 5).join(', ')}${sites.length > 5 ? ` and ${sites.length - 5} more` : ''}`] : [];
  return [...out, ...perms.filter((p) => Object.hasOwn(MEANING, p)).map((p) => MEANING[p])];
}
function displayName(dir, m) {
  const key = /^__MSG_(\w+)__$/.exec(m.name)?.[1];
  if (!key) return String(m.name).slice(0, 80);
  for (const lang of ['en', 'en_US', 'en_GB', m.default_locale]) {
    try {
      const msgs = JSON.parse(fs.readFileSync(path.join(dir, '_locales', lang, 'messages.json'), 'utf8').replace(/^\uFEFF/, ''));
      const hit = Object.entries(msgs).find(([k]) => k.toLowerCase() === key.toLowerCase());
      if (hit) return String(hit[1].message).slice(0, 80);
    } catch { /* try the next language */ }
  }
  return 'Unnamed extension';
}
const readManifest = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8').replace(/^\uFEFF/, ''));

// ---- limits on the API library ------------------------------------------------------

setSessionPartitionResolver(() => { throw new Error('Forbidden'); }); // one profile may never address another
let guarded = false;
function guardChannel(delegate) {
  if (guarded) return;
  guarded = true;
  // Only a real page of that very extension may speak for it. Websites never can.
  const real = (e, id) => isId(id) && e.senderFrame?.url.startsWith(`chrome-extension://${id}/`);
  ipcMain.removeHandler('crx-msg');
  ipcMain.removeHandler('crx-msg-remote');
  ipcMain.handle('crx-msg', (e, id, ...rest) => { if (!real(e, id)) throw new Error('Forbidden'); return delegate.onRouterMessage(e, id, ...rest); });
  for (const [ch, fn] of [['crx-add-listener', delegate.onAddListener], ['crx-remove-listener', delegate.onRemoveListener]]) {
    ipcMain.removeListener(ch, fn);
    ipcMain.on(ch, (e, id, name) => { if (real(e, id)) fn(e, id, name); });
  }
}

class Extensions {
  // hooks: createTab, selectTab, closeTab, popup, changed, save, confirm
  constructor(profile, ses, hooks) {
    Object.assign(this, { profile, ses, hooks });
    profile.extensions ||= [];
    this.icons = new Map();
    this.supported = ses.isPersistent();
    if (!this.supported) return;
    this.api = new ElectronChromeExtensions({
      session: ses,
      createTab: (d) => hooks.createTab(d), selectTab: (wc) => hooks.selectTab(wc), removeTab: (wc) => hooks.closeTab(wc),
      createWindow: () => { throw new Error('Extensions cannot open windows here.'); },
      requestPermissions: (ext, p) => hooks.confirm(`"${ext.name}" asks for more access`, explain([...(p.origins || []), ...(p.permissions || [])]).join('\n') || 'It asks for extra permissions.', 'Allow'),
    });
    const { router } = this.api.ctx;
    guardChannel(router.delegate);
    // Native messaging would let an extension start programs outside the browser and its network rules.
    for (const n of ['runtime.connectNative', 'runtime.disconnectNative', 'runtime.sendNativeMessage']) router.handle(n, () => { throw new Error('Native messaging is turned off.'); });
    this.api.api.browserAction.observers.add({ isDestroyed: () => false, send: () => hooks.changed() });
    // A background script that crashes while starting means the extension is broken here, so show that.
    ses.serviceWorkers.on('console-message', (_e, m) => {
      const e = m.level === 3 && /^Uncaught (?!\(in promise\))/.test(m.message) && this.find(/^chrome-extension:\/\/([a-p]{32})\//.exec(m.sourceUrl || '')?.[1]);
      if (e && !e.error) { e.error = 'it needs a Chrome feature that is missing here.'; hooks.changed(); }
    });
    this.api.on('browser-action-popup-created', (p) => hooks.popup(p));
  }

  get root() { return path.join(userData, 'Extensions', this.profile.id); }
  find(id) { return this.profile.extensions.find((e) => e.id === id); }
  dir(e) { return e.source === 'folder' ? e.path : path.join(this.root, e.path); }

  loadAll() {
    return (this.loading ||= (async () => {
      if (!this.supported) return;
      for (const e of this.profile.extensions) if (e.enabled) await this.load(e).catch((err) => { e.error = err.message; });
      this.removeLeftovers();
    })());
  }

  async load(e) {
    const ext = await this.ses.extensions.loadExtension(this.dir(e), { allowFileAccess: false });
    if (e.id && ext.id !== e.id) { this.ses.extensions.removeExtension(ext.id); throw new Error('The extension files do not match.'); }
    delete e.error;
    this.hooks.changed();
    return ext;
  }

  unload(id) { if (this.ses.extensions.getExtension(id)) this.ses.extensions.removeExtension(id); }

  removeLeftovers() {
    if (!fs.existsSync(this.root)) return;
    const keep = new Set(this.profile.extensions.filter((e) => e.source === 'store').map((e) => e.path));
    for (const d of fs.readdirSync(this.root)) if (!keep.has(d)) fs.rmSync(path.join(this.root, d), { recursive: true, force: true });
  }

  // Everything is fetched through the profile's own route, so installing never reveals more than browsing.
  async fetch(url, limit) {
    const res = await this.ses.fetch(url, { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(180000) });
    if (!res.ok || res.status === 204) throw new Error('The Chrome Web Store does not offer this extension for this browser.');
    const parts = [];
    let size = 0;
    for await (const chunk of res.body) { size += chunk.length; if (size > limit) throw new Error('The package is too large.'); parts.push(chunk); }
    return Buffer.concat(parts);
  }

  async download(id) {
    const { zip, key } = verifyCrx(await this.fetch(storeQuery('redirect', `id=${id}&uc`), 150 * 1024 * 1024), id);
    const name = `${id}-${randomBytes(6).toString('hex')}`;
    const dir = path.join(this.root, name);
    try {
      fs.mkdirSync(dir, { recursive: true });
      unzip(zip, dir);
      const manifest = readManifest(dir);
      manifest.key = key; // keeps the official ID
      delete manifest.update_url;
      fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
      return { dir, entry: { id, name: displayName(dir, manifest), version: String(manifest.version), path: name, source: 'store', enabled: true, perms: permissionsOf(manifest) } };
    } catch (err) { fs.rmSync(dir, { recursive: true, force: true }); throw err; }
  }

  check() { if (!this.supported) throw new Error('Profiles that forget everything cannot hold extensions. Switch to another profile.'); }

  async install(id) {
    this.check();
    if (!isId(id)) throw new Error('That is not a Chrome Web Store extension.');
    if (this.find(id)) throw new Error('This extension is already installed.');
    const { dir, entry } = await this.download(id);
    const ok = await this.hooks.confirm(`Add "${entry.name}"?`, summary(entry.perms, readManifest(dir)), 'Add extension');
    if (!ok || this.find(id)) { fs.rmSync(dir, { recursive: true, force: true }); return false; }
    try { await this.load(entry); } catch (err) { this.unload(id); fs.rmSync(dir, { recursive: true, force: true }); throw new Error(`This extension does not work here: ${err.message}`); }
    this.profile.extensions.push(entry);
    this.hooks.save();
    return entry.name;
  }

  async installFolder(dir) {
    this.check();
    const m = readManifest(dir);
    const entry = { name: displayName(dir, m), version: String(m.version), path: dir, source: 'folder', enabled: true, perms: permissionsOf(m) };
    if (!(await this.hooks.confirm(`Add "${entry.name}" from a folder?`, `Nobody has checked this code. Only continue if you trust where it came from.\n\n${summary(entry.perms, m)}`, 'Add extension'))) return false;
    const ext = await this.load(entry);
    entry.id = ext.id;
    this.profile.extensions = [...this.profile.extensions.filter((e) => e.id !== ext.id), entry];
    this.hooks.save();
    return entry.name;
  }

  async setEnabled(id, on) {
    const e = this.find(id);
    if (!e) return;
    if (on) await this.load(e); else this.unload(id);
    e.enabled = on;
    this.hooks.save();
  }

  async remove(id) {
    const e = this.find(id);
    if (!e) return;
    this.unload(id);
    this.profile.extensions = this.profile.extensions.filter((x) => x !== e);
    this.hooks.save();
    await this.ses.clearStorageData({ origin: `chrome-extension://${id}` });
    if (e.source === 'store') fs.rmSync(this.dir(e), { recursive: true, force: true });
  }

  // Once a day. An update that wants more access waits for a yes.
  async update({ force = false } = {}) {
    const list = this.profile.extensions.filter((e) => e.source === 'store' && e.enabled);
    if (!this.supported || !list.length || this.updating || (!force && Date.now() - (this.profile.extensionsChecked || 0) < DAY)) return 0;
    this.updating = true;
    let count = 0;
    try {
      this.profile.extensionsChecked = Date.now();
      for (const e of list) {
        const xml = (await this.fetch(storeQuery('updatecheck', `id=${e.id}&v=${e.version}&uc`), 1e5)).toString();
        const version = /<updatecheck[^>]*\bversion="([\d.]+)"/.exec(xml)?.[1];
        if (!version || !newer(version, e.version)) continue;
        const { dir, entry } = await this.download(e.id);
        const extra = entry.perms.filter((p) => !e.perms.includes(p));
        const drop = () => fs.rmSync(dir, { recursive: true, force: true });
        if (!newer(entry.version, e.version)) { drop(); continue; }
        if (extra.length && !(await this.hooks.confirm(`"${e.name}" was updated and wants more access`, explain(entry.perms).join('\n'), 'Allow and update'))) { drop(); continue; }
        const old = this.dir(e);
        this.unload(e.id);
        try { await this.load(entry); } catch { this.unload(e.id); drop(); await this.load(e); continue; }
        Object.assign(e, entry);
        fs.rmSync(old, { recursive: true, force: true });
        count++;
      }
    } finally { this.updating = false; this.hooks.save(); }
    return count;
  }

  optionsUrl(id) {
    const ext = this.ses.extensions.getExtension(id);
    const page = ext?.manifest.options_ui?.page || ext?.manifest.options_page;
    return page ? new URL(page, ext.url).href : '';
  }

  // ---- toolbar ----------------------------------------------------------------------

  icon(id, tabId) {
    const a = this.api?.api.browserAction.actionMap.get(id);
    const key = `${id}|${a?.iconModified || 0}|${a?.tabs[tabId]?.iconModified || 0}`;
    if (this.icons.has(key)) return this.icons.get(key);
    this.icons.set(key, '');
    if (this.icons.size > 300) this.icons.clear();
    const res = this.api?.api.browserAction.handleCRXRequest({ url: `crx://extension-icon/${id}/32/2?tabId=${tabId}` });
    if (res?.ok) res.arrayBuffer().then((b) => { this.icons.set(key, `data:image/png;base64,${Buffer.from(b).toString('base64')}`); this.hooks.changed(); });
    return '';
  }

  state(tabId = -1) {
    const actions = this.api?.api.browserAction.actionMap;
    return this.profile.extensions.map((e) => {
      const a = actions?.get(e.id);
      const t = a ? { ...a, ...Object.fromEntries(Object.entries(a.tabs[tabId] || {}).filter(([, v]) => v != null)) } : null;
      const loaded = this.supported && !!this.ses.extensions.getExtension(e.id);
      return {
        id: e.id, name: e.name, version: e.version, enabled: e.enabled, error: e.error || '', options: loaded && !!this.optionsUrl(e.id),
        button: loaded && !!a, title: String(t?.title || e.name).slice(0, 200), badge: String(t?.text ?? '').slice(0, 5), icon: loaded ? this.icon(e.id, tabId) : '',
      };
    });
  }

  click(id, wc, r) {
    this.api.api.browserAction.activateClick({ extensionId: id, tabId: wc.id, anchorRect: r, alignment: '' });
  }

  addTab(wc, win) { this.api?.addTab(wc, win); }
  selectTab(wc) { this.api?.selectTab(wc); }
  menu(wc, params) { return this.api?.getContextMenuItems(wc, params) || []; }
}

module.exports = { Extensions, isId };
