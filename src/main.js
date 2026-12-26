'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { app, protocol, session, ipcMain, Menu, dialog } = require('electron');
const { userData, userAgent, UI_ORIGIN } = require('./config');
const dns = require('./dns');
const { noSpellcheck } = require('./profile-session');

// ---- before Chromium starts ------------------------------------------------------

// Flags that would let another program spy on or reroute the browser.
const HOSTILE = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'proxy-server', 'proxy-pac-url', 'host-rules', 'host-resolver-rules',
  'ignore-certificate-errors', 'ignore-certificate-errors-spki-list', 'disable-web-security', 'no-sandbox', 'load-extension', 'ssl-key-log-file', 'log-net-log', 'user-data-dir', 'js-flags', 'inspect', 'inspect-brk'];
if (app.isPackaged && HOSTILE.some((f) => app.commandLine.hasSwitch(f))) { console.error('Refusing to start with unsafe flags.'); process.exit(1); }
delete process.env.SSLKEYLOGFILE;
process.env.TZ = 'UTC'; // inherited by every page process, whose clock would otherwise reveal your region

fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
app.setPath('sessionData', userData);
app.enableSandbox();
app.userAgentFallback = userAgent;
const flag = (k, v) => app.commandLine.appendSwitch(k, v);
// Every session, including ones Chromium makes for itself, starts on a route that goes nowhere.
// Only a profile session that passed its route check gets a working one.
flag('proxy-server', 'socks5://127.0.0.1:9');
flag('proxy-bypass-list', '<-loopback>');
flag('lang', 'en-US');
flag('enable-features', 'ReduceAcceptLanguage'); // hides the other languages installed in Windows
flag('disable-quic'); // UDP does not go through proxies
flag('dns-prefetch-disable');
flag('no-pings');
flag('disable-background-networking');
flag('disable-component-update');
flag('disable-domain-reliability');
flag('disk-cache-size', String(200 * 1024 * 1024));
flag('site-per-process');

protocol.registerSchemesAsPrivileged([{ scheme: 'annoymous', privileges: { standard: true, secure: true } }]);

if (!app.requestSingleInstanceLock()) app.exit(0);
else app.whenReady().then(start).catch((err) => { dialog.showErrorBox('Annoymous could not start', err.message); app.exit(1); });

let browser;
let tor;

app.on('second-instance', () => { if (browser && !browser.closed) { if (browser.win.isMinimized()) browser.win.restore(); browser.win.focus(); } });
app.on('window-all-closed', () => app.quit());
let flushed = false;
app.on('before-quit', async (e) => {
  if (flushed || !browser) return;
  e.preventDefault();
  flushed = true;
  await Promise.allSettled([browser.store.saving, ...[...browser.sessions.values()].map((s) => s.ses.cookies.flushStore())]);
  app.quit();
});
app.on('will-quit', () => { browser?.destroy(); tor?.stop(); });

// Defaults for every page, including any this code did not create itself.
app.on('web-contents-created', (_e, wc) => {
  wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); // strict until a tab is known to use the real IP
  wc.on('will-attach-webview', (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
});
app.on('login', async (e, _wc, _details, auth, done) => {
  e.preventDefault();
  const owner = auth.isProxy && [...(browser?.sessions.values() || [])].find((s) => {
    const { mode, proxy } = s.profile;
    return mode === 'proxy' && proxy?.user && proxy.host === auth.host && proxy.port === auth.port;
  });
  const p = await owner?.proxyLogin?.().catch(() => null);
  if (p) done(p.user, p.pass); else done();
});

async function start() {
  lockFolder();
  dns.init();
  serveUi();

  const { Store } = require('./store');
  const { Tor } = require('./tor');
  const { Shields } = require('./shields');
  const { Browser } = require('./browser');
  const store = await Store.open();
  if (!store.unreadable) removeOrphans(store);
  tor = new Tor();
  tor.country = store.data.country;
  browser = new Browser({ store, tor, shields: new Shields() });
  registerIpc();
  buildMenu();
  return browser;
}

// Only this Windows account may read the data folder. Drives other than C: are often open to all users.
function lockFolder() {
  if (!app.isPackaged) return;
  const { execFileSync } = require('node:child_process');
  const sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const sid = /S-1-[\d-]+/.exec(execFileSync(path.join(sys, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { windowsHide: true }).toString())[0];
  execFileSync(path.join(sys, 'icacls.exe'), [userData, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F'], { windowsHide: true, stdio: 'ignore' });
}

// The interface comes from a fixed list of bundled files, and its session has no network at all.
function serveUi() {
  noSpellcheck(session.defaultSession);
  const dir = path.join(__dirname, 'ui');
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
  const files = new Map(fs.readdirSync(dir).filter((f) => types[path.extname(f)]).map((f) => [`/${f}`, f]));
  session.defaultSession.protocol.handle('annoymous', (req) => {
    const u = new URL(req.url);
    const f = u.host === 'ui' && files.get(u.pathname);
    if (!f) return new Response('Not found', { status: 404 });
    return new Response(fs.readFileSync(path.join(dir, f)), {
      headers: {
        'content-type': types[path.extname(f)], 'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      },
    });
  });
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(annoymous|devtools|data|blob):/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
}

function registerIpc() {
  ipcMain.handle('ui', (e, name, arg) => {
    // Only our own interface may give commands.
    if (e.sender !== browser.ui.webContents || e.senderFrame !== e.sender.mainFrame || !e.senderFrame.url.startsWith(`${UI_ORIGIN}/`)) throw new Error('Forbidden');
    return browser.command(name, arg);
  });
  ipcMain.on('dialog', (e, r) => { if (e.sender === browser.dialogs.view.webContents && e.senderFrame === e.sender.mainFrame) browser.dialogs.answer(r); });
  ipcMain.handle('tools', (e, method, params, sessionId) => {
    const tools = browser.tabs.find((t) => t.tools?.view.webContents === e.sender)?.tools;
    if (!tools || e.senderFrame !== e.sender.mainFrame || e.senderFrame.url !== `${UI_ORIGIN}/devtools.html`) throw new Error('Forbidden');
    return tools.command(method, params, sessionId);
  });
  const tabOf = (e) => browser.byContents.get(e.sender.id);
  ipcMain.on('tab:init', (e, url) => {
    // Assigning returnValue sends the reply, so it must happen exactly once.
    let reply = null;
    try {
      const tab = tabOf(e);
      const ps = browser.session(tab.profile);
      const top = e.sender.mainFrame.url;
      const on = ps.shieldsOn(top) && /^https?:/.test(url);
      reply = { seed: ps.farbleSeed(top), ...(on ? browser.shields.cosmetics(String(url)) : { styles: '', scripts: [] }) };
    } catch { /* unknown sender, or the frame went away */ }
    e.returnValue = reply;
  });
  ipcMain.handle('tab:dom', (e, url, dom) => {
    const tab = tabOf(e);
    const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 5000) : []);
    if (!tab || !browser.session(tab.profile).shieldsOn(e.sender.mainFrame.url)) return null;
    return browser.shields.cosmetics(String(url), { classes: list(dom?.classes), ids: list(dom?.ids), hrefs: list(dom?.hrefs) });
  });
}

function buildMenu() {
  const c = (label, accelerator, name, arg) => ({ label, accelerator, click: () => { if (!browser.dialogs.modal) browser.command(name, arg); } });
  const ui = (label, accelerator, what) => ({ label, accelerator, click: () => { if (!browser.dialogs.modal) browser.focusUi(what); } });
  const step = (n) => () => {
    if (browser.dialogs.modal) return;
    const list = browser.tabs.filter((t) => t.profile === browser.store.data.active);
    const i = list.indexOf(browser.current());
    browser.command('selectTab', list[(i + n + list.length) % list.length]?.id);
  };
  const tools = (accelerator) => ({ label: 'Developer tools', accelerator, click: async () => {
    if (browser.dialogs.modal) return;
    const r = await browser.command('toggleTools');
    if (!r.ok) browser.toast(r.error);
  } });
  Menu.setApplicationMenu(Menu.buildFromTemplate([{
    label: 'Browser', submenu: [
      c('New tab', 'Ctrl+T', 'newTab'), c('Close tab', 'Ctrl+W', 'closeTab'), c('Reload', 'Ctrl+R', 'reload'), c('Reload', 'F5', 'reload'),
      c('Back', 'Alt+Left', 'back'), c('Forward', 'Alt+Right', 'forward'), c('Bookmark', 'Ctrl+D', 'bookmark'),
      c('Anonymity', 'Ctrl+Shift+A', 'toggleAnonymity'), c('New IP', 'Ctrl+Shift+U', 'newIp'), c('Clear data', 'Ctrl+Shift+Delete', 'burn'),
      c('Zoom in', 'Ctrl+=', 'zoom', 1), c('Zoom out', 'Ctrl+-', 'zoom', -1), c('Reset zoom', 'Ctrl+0', 'zoom', 0),
      ui('Address', 'Ctrl+L', 'address'), ui('Find', 'Ctrl+F', 'find'), ui('Profiles', 'Ctrl+Shift+P', 'profiles'),
      { label: 'Next tab', accelerator: 'Ctrl+Tab', click: step(1) }, { label: 'Previous tab', accelerator: 'Ctrl+Shift+Tab', click: step(-1) },
      c('Split view', 'Ctrl+Shift+E', 'toggleSplit'), tools('Ctrl+Shift+I'), tools('F12'),
      { label: 'Quit', accelerator: 'Ctrl+Q', click: () => app.quit() },
    ],
  }]));
}

// Storage folders of profiles that no longer exist.
function removeOrphans(store) {
  const keep = new Set(store.data.profiles.map((p) => p.id));
  for (const [folder, prefix] of [['Partitions', 'p-'], ['Extensions', '']]) {
    const dir = path.join(userData, folder);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const id = name.slice(prefix.length);
      if (name.startsWith(prefix) && /^[0-9a-f-]{36}$/.test(id) && !keep.has(id)) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    }
  }
}

module.exports = { getBrowser: () => browser };
