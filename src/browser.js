'use strict';
// The window, its tabs, and the commands the interface may call.
const fs = require('node:fs');
const path = require('node:path');
const { BaseWindow, WebContentsView, Menu, MenuItem, dialog, clipboard, shell, safeStorage } = require('electron');
const { newProfile } = require('./store');
const { ProfileSession } = require('./profile-session');
const { Extensions, isId } = require('./extensions');
const cookies = require('./cookies');
const { DevTools } = require('./devtools');
const { Dialogs } = require('./dialogs');
const { UI_ORIGIN, colors, countries, searchEngines } = require('./config');
const { parse, site, isWeb, fromInput } = require('./urls');

const TITLEBAR = 40;
const GAP = 8; // between the halves of a split view
let nextTab = 1;
const isExt = (u) => /^chrome-extension:\/\/[a-p]{32}\//.test(u);
const storeId = (u) => /^https:\/\/(?:chromewebstore\.google\.com\/detail|chrome\.google\.com\/webstore\/detail)\/(?:[^/?#]+\/)?([a-p]{32})(?=[/?#]|$)/.exec(u)?.[1] || '';
const str = (v, max = 2000) => { if (typeof v !== 'string' || v.length > max) throw new Error('Bad argument'); return v; };

class Browser {
  constructor({ store, tor, shields }) {
    Object.assign(this, { store, tor, shields });
    this.sessions = new Map(); // profile id -> ProfileSession
    this.tabs = [];
    this.activeTab = {}; // profile id -> tab id
    this.byContents = new Map(); // webContents id -> tab
    this.splits = []; // { ids: [left, right], ratio }
    this.toolsLayout = { dock: 'right', right: 0.45, bottom: 0.45 };
    this.asks = [];
    this.downloads = [];
    this.area = { x: 0, y: 84, width: 0, height: 0 };
    this.createWindow();
    tor.on('change', () => this.push());
    this.switchProfile(store.data.active);
  }

  // ---- window -------------------------------------------------------------

  createWindow() {
    this.win = new BaseWindow({
      width: 1320, height: 860, minWidth: 720, minHeight: 480, title: 'Annoymous', backgroundColor: '#10201f',
      icon: path.join(__dirname, 'ui', 'icon.png'),
      titleBarStyle: 'hidden', titleBarOverlay: { color: '#10201f', symbolColor: '#dcebe6', height: TITLEBAR },
    });
    this.ui = new WebContentsView({
      webPreferences: { preload: path.join(__dirname, 'ui-preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
    });
    this.ui.setBackgroundColor('#10201f');
    this.win.contentView.addChildView(this.ui);
    const wc = this.ui.webContents;
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.uiReady = wc.loadURL(`${UI_ORIGIN}/index.html`);
    this.dialogs = new Dialogs(this);
    this.win.on('resize', () => this.layout());
    this.win.on('closed', () => { this.closed = true; });
    this.layout();
  }

  layout() {
    if (this.closed) return;
    const [width, height] = this.win.getContentSize();
    this.ui.setBounds({ x: 0, y: 0, width, height });
    const cur = this.current();
    const places = this.places();
    const full = [...places.keys()].find((t) => t.fullscreen && t.view);
    if (full) { places.clear(); places.set(full, { x: 0, y: 0, width, height }); }
    for (const t of this.tabs) {
      if (!t.view) continue;
      const place = places.get(t);
      const show = !!place && !t.error && !t.pending && !!(t.url || t.loading);
      const tools = show && !full && t.tools;
      if (show) {
        const r = tools ? tools.place(place) : place;
        t.view.setBorderRadius(full ? 0 : 10);
        t.view.setBounds(r);
      }
      if (t.view.getVisible() !== show) t.view.setVisible(show);
      if (t.tools && t.tools.view.getVisible() !== !!tools) t.tools.view.setVisible(!!tools);
    }
    this.dialogs.layout();
    if (cur?.view && this.toldActive !== cur) { this.toldActive = cur; this.session().ext.selectTab(cur.view.webContents); }
  }

  // ---- split view -----------------------------------------------------------

  splitOf(tab) { return this.splits.find((s) => s.ids.includes(tab?.id)); }

  // The tabs on screen and their share of the page area. The interface draws its divider by the same sums.
  places() {
    const cur = this.current();
    const s = this.splitOf(cur);
    if (!s) return new Map(cur ? [[cur, this.area]] : []);
    const { x, y, width, height } = this.area;
    const left = Math.round((width - GAP) * s.ratio);
    const [a, b] = s.ids.map((id) => this.tabs.find((t) => t.id === id));
    return new Map([[a, { x, y, width: left, height }], [b, { x: x + left + GAP, y, width: Math.max(0, width - left - GAP), height }]]);
  }

  split(right) {
    const cur = this.current();
    if (!cur || this.splitOf(cur)) return;
    const other = right || this.newTab(cur.profile);
    this.splits.push({ ids: [cur.id, other.id], ratio: 0.5 });
    this.activeTab[cur.profile] = other.id;
    this.push();
    this.layout();
  }

  activateHalf(tab) {
    if (this.current() === tab || !this.places().has(tab)) return;
    this.activeTab[tab.profile] = tab.id;
    this.push();
  }

  toggleTools(tab, at) {
    if (tab?.tools && !at) return tab.tools.close();
    if (!tab?.view || tab.error || !tab.url) throw new Error('Open a website first, then open the developer tools.');
    if (tab.tools) tab.tools.inspectAt(at); else tab.tools = new DevTools(this, tab, at);
    this.push();
    this.layout();
  }

  push() {
    if (this.pushing || this.closed) return;
    this.pushing = setTimeout(() => {
      this.pushing = null;
      if (this.closed) return;
      this.layout();
      this.ui.webContents.send('state', this.state());
    }, 30);
  }

  focusUi(what) { this.ui.webContents.focus(); this.ui.webContents.send('focus', what); }

  // ---- state sent to the interface ------------------------------------------

  state() {
    const { data } = this.store;
    const ps = this.session();
    const cur = this.current();
    const seen = [...this.places().keys()];
    const ask = this.asks.find((a) => seen.includes(a.tab));
    const split = this.splitOf(cur);
    return {
      profiles: data.profiles.map((p) => ({
        id: p.id, name: p.name, color: p.color, ephemeral: p.ephemeral, mode: p.mode, adblock: p.adblock,
        proxy: p.proxy && { scheme: p.proxy.scheme, host: p.proxy.host, port: p.proxy.port, user: p.proxy.user || '', hasPass: !!p.proxy.pass },
        tabs: this.tabs.filter((t) => t.profile === p.id && t.url).length,
      })),
      active: data.active,
      best: ps.best ?? ps.profile.best ?? 0,
      bookmarks: ps.profile.bookmarks, cookieChanges: ps.cookieChanges || 0,
      extensions: ps.ext.state(cur?.view?.webContents.id), extensionsWork: ps.ext.supported,
      net: { ...ps.status(), ip: ps.ip, countryName: ps.ip && regionName(ps.ip.country) },
      country: data.country, countries, search: data.search, colors,
      searchEngines: Object.fromEntries(Object.entries(searchEngines).map(([k, v]) => [k, v.name])),
      listsDate: this.shields.date,
      tabs: this.tabs.filter((t) => t.profile === data.active).map((t) => ({
        id: t.id, title: t.title, favicon: t.favicon, loading: t.loading, audible: t.view?.webContents.isCurrentlyAudible() || false, split: !!this.splitOf(t), empty: !t.url && !t.pending && !t.error,
      })),
      split: split && { ratio: split.ratio, tabs: seen.map((t) => this.tabState(t, ps)) },
      tab: cur && this.tabState(cur, ps),
      ask: ask && { id: ask.id, site: parse(ask.from)?.host || ask.from, types: ask.types },
      downloads: this.downloads.map(({ id, name, state, percent }) => ({ id, name, state, percent })),
    };
  }

  tabState(t, ps) {
    return {
      id: t.id, url: t.pending || t.error?.url || t.url, title: t.title, loading: t.loading, blocked: t.blocked,
      error: t.error, waiting: !!t.pending, home: !t.url && !t.pending && !t.error,
      back: t.view?.webContents.navigationHistory.canGoBack() || false,
      forward: t.view?.webContents.navigationHistory.canGoForward() || false,
      site: site(t.url), shields: ps.siteOn(t.url), store: storeId(t.url), page: isExt(t.url) ? ps.ext.find(new URL(t.url).host)?.name || 'Extension' : '', zoom: Math.round((t.view?.webContents.getZoomFactor() || 1) * 100),
      bookmarked: ps.profile.bookmarks.some((b) => b.url === t.url), found: t.found, tools: !!t.tools,
    };
  }

  session(id = this.store.data.active) {
    let ps = this.sessions.get(id);
    if (ps) return ps;
    ps = new ProfileSession(this.store.profile(id), { tor: this.tor, shields: this.shields });
    this.sessions.set(id, ps);
    const tabOf = (wc) => this.byContents.get(wc.id);
    ps.ext = new Extensions(ps.profile, ps.ses, {
      createTab: async ({ url, active }) => {
        const tab = this.newTab(id, { background: active === false });
        const wc = this.attach(tab);
        if (url) this.load(tab, url, true);
        return [wc, this.win];
      },
      selectTab: (wc) => { const t = tabOf(wc); if (t && this.activeTab[id] !== t.id) { this.activeTab[id] = t.id; this.push(); } },
      closeTab: (wc) => { const t = tabOf(wc); if (t && this.tabs.includes(t)) this.closeTab(t.id); },
      popup: (p) => {
        const wc = p.browserWindow.webContents;
        wc.on('will-navigate', (e) => { if (!isExt(e.url)) e.preventDefault(); });
        wc.setWindowOpenHandler(({ url }) => { this.load(this.newTab(id), url, true); return { action: 'deny' }; });
      },
      changed: () => this.push(), save: () => { this.store.save(); this.push(); },
      confirm: (...a) => this.confirm(...a),
    });
    ps.beforeOpen = () => ps.ext.loadAll();
    ps.on('change', () => this.push());
    let told;
    ps.ses.cookies.on('changed', () => { told ??= setTimeout(() => { told = null; ps.cookieChanges = (ps.cookieChanges || 0) + 1; this.push(); }, 300); });
    ps.on('armed', () => {
      for (const t of this.tabs) if (t.profile === id && t.pending) this.load(t, t.pending);
      if (ps.profile.mode !== 'direct') ps.checkIp().catch(() => {});
      if (this.shields.stale()) this.updateShields().catch(() => {});
      ps.ext.update().catch(() => {});
    });
    ps.on('blocked', (wcId) => { const t = this.byContents.get(wcId); if (t) { t.blocked++; this.push(); } });
    ps.on('upgraded', (wcId, host) => { const t = this.byContents.get(wcId); if (t) t.upgraded = host; });
    ps.on('download', (item) => this.addDownload(item));
    ps.on('ask', ({ wc, from, types, done }) => {
      const tab = this.byContents.get(wc.id);
      if (!tab) return done(false);
      this.asks.push({ id: nextTab++, tab, from, types, done });
      this.push();
    });
    ps.connect();
    return ps;
  }

  // ---- tabs -------------------------------------------------------------------

  current() { return this.tabs.find((t) => t.id === this.activeTab[this.store.data.active]); }

  newTab(profile = this.store.data.active, { background = false } = {}) {
    const tab = { id: nextTab++, profile, view: null, url: '', title: 'New tab', favicon: '', loading: false, blocked: 0 };
    const active = this.tabs.find((t) => t.id === this.activeTab[profile]);
    const last = this.splitOf(active)?.ids[1] ?? active?.id; // never between the two halves of a split view
    const after = this.tabs.findIndex((t) => t.id === last);
    this.tabs.splice(after < 0 ? this.tabs.length : after + 1, 0, tab);
    if (!background) this.activeTab[profile] = tab.id;
    this.push();
    return tab;
  }

  webPreferences(ps) {
    return {
      session: ps.ses, preload: path.join(__dirname, 'tab-preload.js'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webviewTag: false,
      // With the sandbox on, this only means the preload (shields) also covers iframes.
      nodeIntegrationInSubFrames: true,
      allowRunningInsecureContent: false, navigateOnDragDrop: false, spellcheck: false, safeDialogs: true,
      autoplayPolicy: 'document-user-activation-required',
    };
  }

  attach(tab, existing) {
    const ps = this.session(tab.profile);
    const view = new WebContentsView(existing ? { webContents: existing } : { webPreferences: this.webPreferences(ps) });
    const wc = view.webContents;
    tab.view = view;
    view.setBackgroundColor('#ffffff');
    view.setVisible(false);
    this.win.contentView.addChildView(view);
    this.byContents.set(wc.id, tab);
    const wcId = wc.id;
    // Calls may use UDP only when the real IP is meant to be visible, and never show the home network address.
    wc.setWebRTCIPHandlingPolicy(ps.profile.mode === 'direct' ? 'default_public_interface_only' : 'disable_non_proxied_udp');
    ps.ext.addTab(wc, this.win);
    this.dialogs.attach(wc, tab, (origin) => (isExt(`${origin}/`) ? ps.ext.find(new URL(origin).host)?.name : parse(origin)?.host) || 'This page');

    // Clicking the other half of a split view makes it the current tab.
    wc.on('focus', () => this.activateHalf(tab));
    wc.on('input-event', (_e, i) => { if (i.type === 'mouseDown') this.activateHalf(tab); });
    // Handled before the page sees it, so no website can block its own inspection.
    wc.on('before-input-event', (e, i) => {
      if (i.type !== 'keyDown' || !((i.control && i.shift && !i.alt && i.key.toLowerCase() === 'i') || i.key === 'F12')) return;
      e.preventDefault();
      if (!this.dialogs.modal) this.command('toggleTools');
    });

    let lastInput = 0;
    wc.on('input-event', (_e, input) => { if (/mouseDown|mouseUp|keyDown|rawKeyDown|gestureTap/i.test(input.type)) lastInput = Date.now(); });

    // No file:, data: or app-launching links. Extension pages only from that extension.
    const guard = (e) => { if (!isWeb(e.url) && !(isExt(e.url) && wc.getURL().startsWith(new URL(e.url).origin + '/') && isExt(wc.getURL()))) e.preventDefault(); };
    wc.on('will-navigate', guard);
    wc.on('will-redirect', guard);
    wc.on('will-frame-navigate', (e) => { if (!e.isMainFrame && !/^(https?|about|blob|data|chrome-extension):/.test(e.url)) e.preventDefault(); });
    wc.on('will-prevent-unload', (e) => e.preventDefault()); // pages cannot trap you
    wc.on('did-start-loading', () => { tab.loading = true; this.push(); });
    wc.on('did-stop-loading', () => { tab.loading = false; this.push(); });
    wc.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) { tab.blocked = 0; tab.favicon = ''; this.dropAsks(tab); } });
    wc.on('did-navigate', (_e, url) => { tab.url = isWeb(url) || isExt(url) ? url : ''; tab.error = null; tab.found = null; this.push(); });
    wc.on('did-navigate-in-page', (_e, url, isMain) => { if (isMain) { tab.url = url; this.push(); } });
    wc.on('page-title-updated', (_e, title) => { tab.title = title.slice(0, 200); this.push(); });
    wc.on('page-favicon-updated', (_e, urls) => this.loadFavicon(tab, ps, urls));
    wc.on('audio-state-changed', () => this.push());
    wc.on('did-fail-load', (_e, code, desc, url, isMain) => {
      if (!isMain || code === -3) return;
      const host = parse(url)?.hostname;
      const certificate = code <= -200 && code > -300;
      tab.error = { code, desc, url, kind: certificate ? 'certificate' : tab.upgraded === host && !certificate ? 'http' : 'network' };
      tab.title = host || 'Problem loading page';
      this.push();
    });
    wc.on('render-process-gone', () => { tab.error = { code: 0, desc: 'The page crashed.', url: tab.url, kind: 'crash' }; this.push(); });
    wc.on('found-in-page', (_e, r) => { tab.found = { at: r.activeMatchOrdinal, of: r.matches }; this.push(); });
    wc.on('enter-html-full-screen', () => { tab.fullscreen = true; this.win.setFullScreen(true); this.layout(); });
    wc.on('leave-html-full-screen', () => { tab.fullscreen = false; this.win.setFullScreen(false); this.layout(); });
    wc.on('context-menu', (_e, p) => this.contextMenu(tab, p));
    wc.on('destroyed', () => { this.byContents.delete(wcId); if (tab.view === view && this.tabs.includes(tab)) this.closeTab(tab.id); });

    wc.setWindowOpenHandler(({ url, disposition }) => {
      // Popups need a click or key press within the last second or so.
      if (Date.now() - lastInput > 1500) return { action: 'deny' };
      lastInput = 0;
      if (!isWeb(url) && url !== 'about:blank' && url !== '') return { action: 'deny' };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: { webPreferences: this.webPreferences(ps) },
        createWindow: (options) => {
          const child = this.newTab(tab.profile, { background: disposition === 'background-tab' });
          const made = this.attach(child, options.webContents);
          if (!options.webContents) this.load(child, url);
          this.push();
          return made;
        },
      };
    });
    return wc;
  }

  // Extension pages open only when the browser or the extension itself asks (trusted).
  load(tab, url, trusted = false) {
    if (!isWeb(url) && !(trusted && isExt(url))) return;
    const ps = this.session(tab.profile);
    tab.error = null;
    if (!ps.armed) { tab.pending = url; this.push(); return; }
    tab.pending = null;
    const wc = tab.view?.webContents || this.attach(tab);
    tab.loading = true;
    wc.loadURL(url).catch(() => {}); // failures arrive through did-fail-load
    wc.focus();
    this.push();
  }

  closeTab(id) {
    const i = this.tabs.findIndex((t) => t.id === id);
    if (i < 0) return;
    const [tab] = this.tabs.splice(i, 1);
    const split = this.splitOf(tab);
    if (split) {
      this.splits = this.splits.filter((s) => s !== split);
      if (this.activeTab[tab.profile] === id) this.activeTab[tab.profile] = split.ids.find((x) => x !== id);
    }
    this.dropAsks(tab);
    if (tab.view && !this.closed) this.dropView(tab);
    if (this.activeTab[tab.profile] === id) {
      const same = this.tabs.filter((t) => t.profile === tab.profile);
      const next = same.find((t) => this.tabs.indexOf(t) >= i) || same.at(-1);
      if (next) this.activeTab[tab.profile] = next.id;
      else if (!this.removing) this.newTab(tab.profile);
    }
    this.push();
  }

  dropView(tab) {
    const { view } = tab;
    if (!view) return;
    this.dialogs.dropTab(tab);
    tab.tools?.close();
    tab.view = null;
    this.byContents.delete(view.webContents?.id);
    if (this.toldActive === tab) this.toldActive = null;
    this.win.contentView.removeChildView(view);
    if (view.webContents && !view.webContents.isDestroyed()) view.webContents.close();
    if (tab.fullscreen) { tab.fullscreen = false; this.win.setFullScreen(false); }
  }

  // Icons are fetched through the profile's own route, never by the interface.
  async loadFavicon(tab, ps, urls) {
    const url = urls.find(isWeb);
    const page = tab.url;
    if (!url) return;
    try {
      const res = await ps.ses.fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(15000) });
      const type = (res.headers.get('content-type') || '').split(';')[0];
      if (!res.ok || !/^image\/[\w.+-]+$/.test(type)) return;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 200000 || site(tab.url) !== site(page)) return;
      tab.favicon = `data:${type};base64,${buf.toString('base64')}`;
      this.push();
    } catch { /* no icon */ }
  }

  dropAsks(tab) {
    this.asks = this.asks.filter((a) => { if (a.tab === tab) a.done(false); return a.tab !== tab; });
  }

  contextMenu(tab, p) {
    const wc = tab.view.webContents;
    const items = [];
    if (isWeb(p.linkURL)) {
      items.push({ label: 'Open link in new tab', click: () => this.load(this.newTab(tab.profile, { background: true }), p.linkURL) });
      if (tab === this.current() && !this.splitOf(tab)) items.push({ label: 'Open link in split view', click: () => { this.split(); this.load(this.current(), p.linkURL); } });
      const others = this.store.data.profiles.filter((o) => o.id !== tab.profile);
      if (others.length) items.push({ label: 'Open link in profile', submenu: others.map((o) => ({ label: o.name.replace(/&/g, '&&'), click: () => { this.switchProfile(o.id); this.load(this.newTab(o.id), p.linkURL); } })) });
      items.push({ label: 'Copy link', click: () => clipboard.writeText(p.linkURL) }, { type: 'separator' });
    }
    if (p.mediaType === 'image' && isWeb(p.srcURL)) items.push({ label: 'Save image as…', click: () => wc.downloadURL(p.srcURL) }, { type: 'separator' });
    if (p.isEditable) items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' });
    else if (p.selectionText) items.push({ role: 'copy' }, { type: 'separator' });
    items.push(
      { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: 'Reload', click: () => wc.reload() },
      { label: 'Inspect', click: () => this.toggleTools(tab, { x: p.x, y: p.y }) },
    );
    const menu = Menu.buildFromTemplate(items);
    const extra = this.session(tab.profile).ext.menu(wc, p);
    if (extra.length) { menu.append(new MenuItem({ type: 'separator' })); for (const i of extra) menu.append(i); }
    menu.popup({ window: this.win });
  }

  addDownload(item) {
    const d = { id: nextTab++, name: item.getFilename(), state: 'progressing', percent: 0, item };
    this.downloads.unshift(d);
    item.on('updated', () => { d.name = path.basename(item.getSavePath() || d.name); d.percent = item.getTotalBytes() ? Math.round((100 * item.getReceivedBytes()) / item.getTotalBytes()) : 0; this.push(); });
    item.on('done', (_e, state) => {
      d.state = state;
      d.path = item.getSavePath();
      d.name = path.basename(d.path || d.name);
      d.item = null;
      if (state === 'cancelled' && !d.path) this.downloads = this.downloads.filter((x) => x !== d);
      // Mark as "from the internet" so SmartScreen and Office checks apply. The source URL is left out.
      if (state === 'completed') fs.writeFile(`${d.path}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n', () => {});
      this.push();
    });
    this.push();
  }

  // ---- profiles ---------------------------------------------------------------

  switchProfile(id) {
    if (!this.store.profile(id)) return;
    this.store.data.active = id;
    this.store.save();
    this.session(id);
    if (!this.current()) this.newTab(id);
    this.push();
  }

  closeProfileTabs(id) {
    this.removing = true;
    for (const t of this.tabs.filter((x) => x.profile === id)) this.closeTab(t.id);
    this.removing = false;
    delete this.activeTab[id];
  }

  async confirm(title, text, button) {
    return (await this.dialogs.ask({ title, text, button, cancel: true, danger: /^(Delete|Remove|Clear|Turn off)/.test(button) })).ok;
  }

  async importCookieFile(file) {
    const ps = this.session();
    if (fs.statSync(file).size > 20e6) throw new Error('That file is too big to be a cookie export.');
    const found = cookies.parseFile(fs.readFileSync(file, 'utf8'));
    if (!found.length) throw new Error('No cookies found in that file. It should be a cookies.txt or JSON export.');
    const sites = new Set(found.map(cookies.siteOf)).size;
    if (!(await this.confirm(`Bring ${found.length} cookies into "${ps.profile.name}"?`, `They come from ${sites} ${sites === 1 ? 'site' : 'sites'}. Only continue if you exported this file yourself. Cookies with the same name are replaced.`, 'Bring in'))) return null;
    const done = (await cookies.put(ps.ses, found)).length;
    if (done && (await this.confirm('Delete the exported file now?', `Anyone who gets "${path.basename(file)}" can sign in as you on those sites. It is deleted for good, not moved to the Recycle Bin.`, 'Delete file'))) fs.rmSync(file);
    return { done, total: found.length };
  }

  async updateShields() {
    const ps = this.session();
    if (this.updating || !ps.armed) throw new Error('Not connected yet. Try again in a moment.');
    this.updating = true;
    try {
      await this.shields.update((u, o) => ps.ses.fetch(u, { ...o, credentials: 'omit' }));
      this.push();
    } finally { this.updating = false; }
  }

  // ---- commands -----------------------------------------------------------------

  async command(name, a) {
    if (!Object.hasOwn(COMMANDS, name)) throw new Error('Unknown command');
    try { return { ok: true, value: await COMMANDS[name].call(this, a) }; } catch (err) { return { ok: false, error: err.message }; }
  }

  toast(text) { this.ui.webContents.send('focus', { toast: text }); }

  destroy() { for (const s of this.sessions.values()) s.destroy(); }
}

const COMMANDS = {
  ready() { this.push(); },
  area(r) {
    const n = (v) => { if (!Number.isFinite(v)) throw new Error('Bad argument'); return Math.max(0, Math.min(20000, Math.round(v))); };
    // Pages may never cover the title bar or the address bar.
    this.area = { x: n(r.x), y: Math.max(TITLEBAR + 40, n(r.y)), width: n(r.width), height: n(r.height) };
    this.layout();
  },
  go(text) {
    const url = fromInput(str(text), searchEngines[this.store.data.search].url);
    if (url) this.load(this.current(), url);
  },
  back() { this.current()?.view?.webContents.navigationHistory.goBack(); },
  forward() { this.current()?.view?.webContents.navigationHistory.goForward(); },
  reload() {
    const t = this.current();
    if (t.error) return this.load(t, t.error.url);
    t.view?.webContents.reload();
  },
  stop() { const t = this.current(); t.pending = null; t.view?.webContents.stop(); this.push(); },
  newTab() { this.newTab(); this.focusUi('address'); },
  selectTab(id) {
    const t = this.tabs.find((x) => x.id === id && x.profile === this.store.data.active);
    if (!t) return;
    this.activeTab[t.profile] = t.id;
    this.push();
    this.layout();
    t.view?.webContents.focus();
  },
  closeTab(id) { this.closeTab(id ?? this.current()?.id); },
  toggleSplit() {
    const s = this.splitOf(this.current());
    if (s) this.splits = this.splits.filter((x) => x !== s); else this.split();
    this.push();
    this.layout();
  },
  // Puts an open tab into the empty half of the split view.
  splitWith(id) {
    const empty = this.current();
    const s = this.splitOf(empty);
    const t = this.tabs.find((x) => x.id === id && x.profile === empty.profile);
    if (!s || !t || empty.url || empty.pending || this.splitOf(t)) return;
    this.tabs = this.tabs.filter((x) => x !== t);
    this.tabs.splice(this.tabs.indexOf(empty), 1, t);
    s.ids[s.ids.indexOf(empty.id)] = t.id;
    this.dropAsks(empty);
    this.dropView(empty);
    this.activeTab[t.profile] = t.id;
    this.push();
    this.layout();
  },
  splitRatio(r) {
    const s = this.splitOf(this.current());
    if (!s || !Number.isFinite(r)) return;
    s.ratio = Math.min(0.8, Math.max(0.2, r));
    this.push();
    this.layout();
  },
  toggleTools() { this.toggleTools(this.current()); },
  allowHttp() {
    const t = this.current();
    if (t.error?.kind !== 'http') return;
    const u = parse(t.error.url);
    u.protocol = 'http:';
    this.session().httpAllowed.add(u.hostname);
    this.load(t, u.href);
  },
  find({ text, next, back }) {
    const wc = this.current()?.view?.webContents;
    if (!wc) return;
    if (!text) { wc.stopFindInPage('clearSelection'); this.current().found = null; this.push(); return; }
    wc.findInPage(str(text, 500), { forward: !back, findNext: !next });
  },
  zoom(step) {
    const wc = this.current()?.view?.webContents;
    if (wc) { wc.setZoomFactor(step === 0 ? 1 : Math.min(3, Math.max(0.3, wc.getZoomFactor() + Math.sign(step) * 0.1))); this.push(); }
  },
  bookmark() {
    const t = this.current();
    if (!t?.url) return;
    const list = this.session().profile.bookmarks;
    const i = list.findIndex((b) => b.url === t.url);
    if (i >= 0) list.splice(i, 1); else list.push({ url: t.url, title: t.title, icon: t.favicon.length < 30000 ? t.favicon : '' });
    this.store.save();
    this.push();
  },
  toggleShields() {
    const t = this.current();
    const s = site(t?.url || '');
    if (!s) return;
    const { profile } = this.session();
    profile.shieldsOff = profile.shieldsOff.includes(s) ? profile.shieldsOff.filter((x) => x !== s) : [...profile.shieldsOff, s];
    this.store.save();
    t.view?.webContents.reload();
    this.push();
  },
  setAdblock(on) {
    const { profile } = this.session();
    profile.adblock = on === true;
    this.store.save();
    for (const t of this.tabs) if (t.profile === profile.id && t.url) t.view?.webContents.reload();
    this.push();
  },
  updateShields() { return this.updateShields(); },

  cookies() { return cookies.list(this.session().ses); },
  deleteCookie({ name, domain, path: p }) { return cookies.remove(this.session().ses, { name: str(name, 5000), domain: str(domain, 300), path: str(p, 5000) }); },
  // Moves or copies one site's cookies, or all of them when no site is given, to another profile.
  async moveCookies({ site: name, to, keep }) {
    const from = this.session();
    const target = this.store.profile(str(to));
    if (!target || target.id === from.profile.id) throw new Error('Choose another profile.');
    if (name) str(name, 300);
    const ps = this.session(target.id);
    const what = name ? `the ${name} cookies` : 'all cookies';
    if (!(await this.confirm(`${keep ? 'Copy' : 'Move'} ${what} to "${target.name}"?`, `${keep ? `Sites will then know you in both profiles, so they can link the two.` : `You will be signed out in "${from.profile.name}" and signed in in "${target.name}", if the site accepts it.`} Cookies with the same name there are replaced.${target.ephemeral ? ` "${target.name}" forgets them when you close the browser.` : ''}`, keep ? 'Copy' : 'Move'))) return null;
    return { ...(await cookies.transfer(from.ses, ps.ses, name, keep === true)), to: target.name };
  },
  async importCookies() {
    const { filePaths } = await dialog.showOpenDialog(this.win, { title: 'Choose the exported cookie file', properties: ['openFile'], filters: [{ name: 'Cookie export', extensions: ['txt', 'json'] }] });
    return filePaths[0] ? this.importCookieFile(filePaths[0]) : null;
  },
  async deleteSite(name) {
    const ps = this.session();
    if (!(await this.confirm(`Delete everything ${str(name, 300)} has stored?`, `Removes its cookies and saved data in "${ps.profile.name}". You will be signed out there. Other profiles are not touched.`, 'Delete'))) return false;
    await cookies.removeSite(ps.ses, name, this.tabs.filter((t) => t.profile === ps.profile.id && isWeb(t.url)).map((t) => t.url));
    return true;
  },

  installExtension(text) {
    const id = storeId(str(text)) || text.trim();
    if (!isId(id)) throw new Error('Paste a link from the Chrome Web Store.');
    if (!this.session().armed) throw new Error('Not connected yet. Try again in a moment.');
    return this.session().ext.install(id);
  },
  async installFolder() {
    const { filePaths } = await dialog.showOpenDialog(this.win, { title: 'Choose the extension folder', properties: ['openDirectory'] });
    if (!filePaths[0]) return false;
    if (!fs.existsSync(path.join(filePaths[0], 'manifest.json'))) throw new Error('That folder has no manifest.json, so it is not an extension.');
    return this.session().ext.installFolder(filePaths[0]);
  },
  setExtension({ id, on }) { return this.session().ext.setEnabled(str(id), on === true); },
  async removeExtension(id) {
    const e = this.session().ext.find(str(id));
    if (e && (await this.confirm(`Remove "${e.name}"?`, 'Its settings are deleted too.', 'Remove'))) await this.session().ext.remove(id);
  },
  updateExtensions() { return this.session().ext.update({ force: true }); },
  extensionOptions(id) {
    const url = this.session().ext.optionsUrl(str(id));
    if (url) this.load(this.newTab(), url, true);
  },
  openStore() { this.load(this.newTab(), 'https://chromewebstore.google.com/category/extensions'); },
  extensionButton({ id, x, y, width, height }) {
    const r = Object.fromEntries(Object.entries({ x, y, width, height }).map(([k, v]) => { if (!Number.isFinite(v)) throw new Error('Bad argument'); return [k, Math.round(v)]; }));
    const t = this.current();
    const { ext } = this.session();
    if (!ext.find(id)) return;
    const wc = t.view?.webContents || this.attach(t);
    ext.selectTab(wc);
    ext.click(id, wc, r);
  },
  answer({ id, allow }) {
    const a = this.asks.find((x) => x.id === id);
    if (!a) return;
    this.asks = this.asks.filter((x) => x !== a);
    a.done(allow === true);
    this.push();
  },

  async newIp() {
    const ps = this.session();
    await ps.newIp();
    for (const t of this.tabs) if (t.profile === ps.profile.id && t.url) t.view?.webContents.reload();
  },
  async checkIp() { await this.session().checkIp(); },
  async setCountry(code) {
    if (!Object.hasOwn(countries, code)) throw new Error('Unknown country');
    this.store.data.country = code;
    this.store.save();
    await this.tor.setCountry(code);
    this.push();
    const ps = this.session();
    if (ps.profile.mode === 'tor' && ps.armed) await COMMANDS.newIp.call(this);
  },
  retry() { if (this.session().profile.mode === 'tor') this.tor.start(); else return this.session().connect(); },
  // Switches between the real IP and the last used way of hiding it.
  toggleAnonymity() {
    const p = this.session().profile;
    return COMMANDS.setMode.call(this, { mode: p.mode !== 'direct' ? 'direct' : p.hideWith === 'proxy' && p.proxy ? 'proxy' : 'tor' });
  },
  async setMode({ mode, proxy }) {
    const ps = this.session();
    const p = ps.profile;
    if (!['tor', 'proxy', 'direct'].includes(mode)) throw new Error('Unknown mode');
    if (mode === 'proxy' && (proxy || !p.proxy)) {
      const { scheme, host, port, user = '', pass = '' } = proxy || {};
      if (!['socks5', 'http', 'https'].includes(scheme)) throw new Error('Choose a proxy type.');
      if (!/^[a-z0-9.-]{1,253}$/i.test(host || '')) throw new Error('That server address does not look right.');
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('The port must be a number from 1 to 65535.');
      if (scheme === 'socks5' && user) throw new Error('SOCKS5 proxies with a password are not supported by Chromium. Use HTTP or HTTPS.');
      const keep = !pass && p.proxy?.user === user && p.proxy?.host === host ? p.proxy.pass : '';
      p.proxy = { scheme, host, port, user: str(user, 200), pass: pass ? (await safeStorage.encryptStringAsync(str(pass, 500))).toString('base64') : keep };
    }
    const open = this.tabs.filter((t) => t.profile === p.id && (t.url || t.error || t.pending));
    if (mode === 'direct' && p.mode !== 'direct' && open.length && !(await this.confirm('Turn anonymity off?', `The ${open.length === 1 ? 'open page reloads' : `${open.length} open pages reload`} and will see your real IP address.`, 'Turn off'))) return;
    // Pages are rebuilt from scratch, so no live connection (a call, for example) carries over to the new route.
    ps.armed = false;
    for (const t of open) { t.pending = t.pending || t.error?.url || t.url; t.error = null; this.dropView(t); }
    p.mode = mode;
    if (mode !== 'direct') p.hideWith = mode;
    this.store.save();
    await ps.connect();
  },

  switchProfile(id) { this.switchProfile(str(id)); },
  addProfile({ name, color, ephemeral }) {
    const clean = str(name, 40).trim();
    if (!clean) throw new Error('Give the profile a name.');
    if (this.store.data.profiles.length >= 30) throw new Error('That is a lot of profiles. Delete one first.');
    const p = newProfile({ name: clean, color: colors.includes(color) ? color : 'mint', ephemeral: ephemeral === true });
    this.store.data.profiles.push(p);
    this.switchProfile(p.id);
  },
  async deleteProfile(id) {
    const { data } = this.store;
    const p = this.store.profile(id);
    if (!p) return;
    if (data.profiles.length === 1) throw new Error('You need at least one profile.');
    if (!(await this.confirm(`Delete "${p.name}"?`, 'Its cookies, logins, bookmarks and tabs are removed from this PC. This cannot be undone.', 'Delete profile'))) return;
    const ps = this.session(id);
    this.closeProfileTabs(id);
    await ps.burn();
    for (const e of ps.profile.extensions) ps.ext.unload(e.id);
    ps.destroy();
    this.sessions.delete(id);
    data.profiles = data.profiles.filter((x) => x.id !== id);
    if (data.active === id) this.switchProfile(data.profiles[0].id);
    this.store.save(); // leftover folder is removed on next launch
    this.push();
  },
  async burn() {
    const ps = this.session();
    if (!(await this.confirm(`Clear everything in "${ps.profile.name}"?`, 'Closes its tabs and removes its cookies, logins and site data. Bookmarks stay. Other profiles are not touched.', 'Clear data'))) return;
    this.closeProfileTabs(ps.profile.id);
    await ps.burn();
    this.newTab(ps.profile.id);
    if (ps.profile.mode !== 'direct') ps.checkIp().catch(() => {});
  },
  gameBest(n) {
    const ps = this.session();
    if (!Number.isSafeInteger(n) || n <= (ps.best ?? ps.profile.best ?? 0)) return;
    if (ps.profile.ephemeral) ps.best = n; // such a profile leaves nothing on disk
    else { ps.profile.best = n; this.store.save(); }
    this.push();
  },
  setSearch(key) {
    if (!Object.hasOwn(searchEngines, key)) throw new Error('Unknown search engine');
    this.store.data.search = key;
    this.store.save();
    this.push();
  },
  showDownload(id) { const d = this.downloads.find((x) => x.id === id); if (d?.state === 'completed') shell.showItemInFolder(d.path); },
  cancelDownload(id) { this.downloads.find((x) => x.id === id)?.item?.cancel(); },
};

function regionName(code) {
  if (!code || code === '??') return '';
  try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(code.toUpperCase()); } catch { return ''; }
}

module.exports = { Browser };
