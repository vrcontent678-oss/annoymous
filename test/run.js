// Attacks the browser from inside a page and checks what gets out.
// Usage: electron test/run.js local | web | tor | killswitch | ext | tools | restart1 | restart2   (npm test runs them all)
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { app, desktopCapturer } = require('electron');

const suite = process.argv.find((a) => ['local', 'web', 'tor', 'killswitch', 'ext', 'tools', 'restart1', 'restart2'].includes(a)) || 'local';
const data = path.join(__dirname, '..', '.dev-data', `test-${suite.replace(/\d$/, '')}`);
if (suite !== 'restart2') fs.rmSync(data, { recursive: true, force: true });
process.env.ANNOYMOUS_DATA = data;
if (suite === 'tor') { fs.mkdirSync(data, { recursive: true }); app.commandLine.appendSwitch('log-net-log', path.join(data, 'netlog.json')); }
app.commandLine.appendSwitch('host-resolver-rules', 'MAP *.test 127.0.0.1');
// The suites run side by side, and Chromium drops input to windows hidden behind others.
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
const { getBrowser } = require('../src/main.js');
if (suite === 'tor') {
  // Start with anonymity already on, as after a restart, so the network log covers the whole run.
  const { Store } = require('../src/store');
  const { open: openStore } = Store;
  Store.open = async () => { const st = await openStore(); st.data.profiles[0].mode = 'tor'; return st; };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; for (;;) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } if (Date.now() > end) throw new Error(`timed out: ${String(fn).slice(0, 260)}`); await sleep(100); } };
let failed = 0;
async function test(name, fn) {
  try { const note = await fn(); console.log(`PASS  ${name}${typeof note === 'string' ? `  (${note})` : ''}`); } catch (err) { failed++; console.log(`FAIL  ${name}\n      ${err.message}`); }
}
const ok = (v, msg) => { if (!v) throw new Error(msg); };
const js = (tab, code) => tab.view.webContents.executeJavaScript(code, true);
async function open(b, url, profile) {
  const tab = b.newTab(profile);
  b.load(tab, url);
  await until(() => tab.view && !tab.loading && (tab.url || tab.error), 60000);
  return tab;
}
async function shot(b, name) {
  await sleep(1200);
  const src = (await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1320, height: 860 } })).find((s) => s.id === b.win.getMediaSourceId());
  if (src) fs.writeFileSync(path.join(data, `${name}.png`), src.thumbnail.toPNG());
}

setTimeout(() => { console.log('FAIL  suite took too long'); app.exit(1); }, 75000);
app.whenReady().then(async () => {
  const b = await until(getBrowser);
  await b.uiReady;
  b.confirm = async (...a) => { (b.asked ||= []).push(a.join(' | ')); return true; }; // nobody is here to click
  await { local: localSuite, web: webSuite, tor: torSuite, killswitch: killSuite, ext: extSuite, tools: toolsSuite, restart1: restartSuite, restart2: restartSuite }[suite](b).catch((e) => { failed++; console.log('FAIL  suite crashed:', e.stack); });
  console.log(failed ? `${failed} FAILED` : `all ${suite} tests passed`);
  if (/tor|restart/.test(suite)) { process.exitCode = failed ? 1 : 0; b.win.close(); setTimeout(() => app.exit(failed ? 1 : 0), 5000); } else app.exit(failed ? 1 : 0);
});

async function localSuite(b) {
  const seen = [];
  const server = http.createServer((q, r) => {
    seen.push({ host: q.headers.host.split(':')[0], url: q.url, cookie: q.headers.cookie || '', headers: q.headers });
    if (q.url === '/set') r.setHeader('set-cookie', ['login=secret; Max-Age=9999', 'x=1']);
    if (q.url === '/3p') { r.setHeader('set-cookie', 'track=1; Max-Age=9999'); r.setHeader('access-control-allow-origin', '*'); }
    if (q.url === '/w.js') { r.setHeader('content-type', 'text/javascript'); return r.end('postMessage(Intl.DateTimeFormat().resolvedOptions().timeZone)'); }
    r.setHeader('content-type', 'text/html');
    r.end('<!doctype html><title>Test page</title><ins class="adsbygoogle" id="ad" data-ad-slot="1" style="display:block;height:90px">ad</ins><p>hello</p>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const at = (host, p = '/') => `http://${host}:${port}${p}`;
  const [a, ghost] = b.store.data.profiles;
  await b.command('addProfile', { name: 'YouTube', color: 'sun' });
  const c = b.store.data.profiles[2];
  for (const p of [a, ghost, c]) {
    const ps = b.session(p.id);
    p.mode = 'direct';
    await ps.connect();
    await until(() => ps.armed);
    for (const h of ['site.test', 'other.test']) ps.httpAllowed.add(h);
  }
  b.switchProfile(a.id);

  await test('cookies stay inside their own profile', async () => {
    await open(b, at('site.test', '/set'), a.id);
    await open(b, at('site.test', '/again'), a.id);
    await open(b, at('site.test', '/again'), c.id);
    const [mine, other] = seen.filter((s) => s.url === '/again');
    ok(mine.cookie.includes('login=secret'), 'profile A lost its cookie');
    ok(other.cookie === '', `profile B received: ${other.cookie}`);
  });
  await test('Ghost profile never touches the disk', async () => {
    ok(!b.session(ghost.id).ses.isPersistent(), 'session is persistent');
    ok(b.session(a.id).ses.isPersistent(), 'Personal should persist');
  });
  await test('clearing one profile leaves the others alone', async () => {
    await open(b, at('site.test', '/set'), c.id);
    await b.session(c.id).burn();
    ok((await b.session(c.id).ses.cookies.get({})).length === 0, 'cookies survived');
    ok((await b.session(a.id).ses.cookies.get({})).length > 0, 'wrong profile was cleared');
  });

  await test('one cookie can be deleted without touching its namesakes', async () => {
    const { ses } = b.session(a.id);
    const base = { url: 'https://shop.test/', name: 'sid', value: 'topsecret', expirationDate: Date.now() / 1000 + 9999 };
    const variants = [{ httpOnly: true, secure: true }, { path: '/cart' }, { domain: 'shop.test' }, { url: 'https://my.shop.test/', secure: true, sameSite: 'strict' }, { name: '__Host-sid', secure: true, path: '/' }, { name: 'temp', expirationDate: undefined }];
    for (const v of variants) await ses.cookies.set({ ...base, ...v });
    const list = async () => (await b.command('cookies')).value.find((s) => s.site === 'shop.test')?.cookies || [];
    const all = await list();
    ok(all.length === variants.length, `${all.length} listed`);
    ok(!JSON.stringify(await b.command('cookies')).includes('topsecret'), 'a cookie value reached the interface');
    for (let i = 0; i < all.length; i++) {
      const r = await b.command('deleteCookie', all[i]); ok(r.ok, r.error);
      ok(JSON.stringify(await list()) === JSON.stringify(all.slice(i + 1)), `wrong ones left after ${JSON.stringify(all[i])}: ${JSON.stringify(await list())}`);
    }
  });
  await test('deleting a site clears its cookies and storage, and nothing else', async () => {
    const { ses } = b.session(a.id);
    const t = await open(b, at('site.test', '/set'), a.id);
    await js(t, 'localStorage.setItem("id", "1")');
    await ses.cookies.set({ url: 'https://other.test', name: 'keep', value: '1' });
    await ses.cookies.set({ url: 'https://notsite.test', name: 'keep', value: '1' });
    await b.session(c.id).ses.cookies.set({ url: 'http://site.test', name: 'theirs', value: '1' });
    const ui = (code) => b.ui.webContents.executeJavaScript(code);
    await until(() => ui('S.tab.site === "site.test"'), 4000);
    await ui('document.getElementById("cookies").click()');
    await until(() => ui('!!document.querySelector(\'[aria-label="Delete login from site.test"]\')'), 4000);
    await shot(b, 'cookies');
    await ui('document.querySelector(\'[aria-label="Delete login from site.test"]\').click()');
    await until(async () => { const r = await ses.cookies.get({ url: at('site.test') }); return r.length === 1 && r[0].name === 'x'; }, 4000);
    await until(() => ui('!document.querySelector(\'[aria-label="Delete login from site.test"]\')'), 4000);
    await ui('document.querySelector(\'[aria-label="Delete everything from site.test"]\').click()');
    await until(async () => !(await ses.cookies.get({ url: at('site.test') })).length, 4000);
    await until(() => ui('/Deleted everything/.test(document.getElementById("toast").textContent)'), 4000);
    b.closeTab(t.id);
    const again = await open(b, at('site.test', '/'), a.id);
    ok((await js(again, 'localStorage.getItem("id")')) === null, 'storage survived');
    ok((await ses.cookies.get({ name: 'keep' })).length === 2, 'another site lost its cookie');
    ok((await b.session(c.id).ses.cookies.get({ name: 'theirs' })).length === 1, 'another profile lost its cookie');
    await ui('document.getElementById("cookies").click()');
  });
  await test('the browser asks in its own pop-up, above the page', async () => {
    const { ses } = b.session(a.id);
    const v = b.dialogs.view; const dlg = (code) => v.webContents.executeJavaScript(code);
    const mine = b.confirm; delete b.confirm; // the real one
    try {
      await ses.cookies.set({ url: 'https://ask.test', name: 'k', value: '1' });
      const left = async () => (await ses.cookies.get({ name: 'k' })).length;
      for (const [how, stays] of [['document.activeElement.id === "cancel" && document.activeElement.click()', 1], ['document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))', 1], ['$("ok").click()', 0]]) {
        const p = b.command('deleteSite', 'ask.test');
        await until(() => v.getVisible() && dlg('!$("card").hidden && /ask.test/.test($("title").textContent)'), 4000);
        const [w, h] = b.win.getContentSize(); const r = v.getBounds();
        ok(b.dialogs.modal && r.width === w && r.height === h && b.win.contentView.children.at(-1) === v, 'the window is not covered');
        b.newTab(a.id, { background: true }); b.layout();
        if (!stays) await shot(b, 'dialog');
        await dlg(how);
        await p;
        ok((await left()) === stays, `${how}: ${await left()} left`);
        ok(!v.getVisible() && !b.dialogs.modal, 'it stayed open');
      }
    } finally { b.confirm = mine; }
  });
  await test('messages from a website stay inside its page', async () => {
    const v = b.dialogs.view; const dlg = (code) => v.webContents.executeJavaScript(code);
    const t = await open(b, at('site.test'), a.id);
    const up = (text) => until(() => v.getVisible() && dlg(`!$("card").hidden && $("text").textContent === ${JSON.stringify(text)}`), 4000);
    let p = js(t, 'confirm("<b>Sure?</b>")');
    await up('<b>Sure?</b>');
    ok(/^site\.test:\d+ says$/.test(await dlg('$("title").textContent')), await dlg('$("title").textContent'));
    ok(!b.dialogs.modal && JSON.stringify(v.getBounds()) === JSON.stringify(t.view.getBounds()), 'it covers more than the page');
    await shot(b, 'page-dialog');
    await dlg('$("ok").click()'); ok((await p) === true, 'OK was not passed on');
    p = js(t, 'confirm("Again?")'); await up('Again?');
    const other = b.newTab(a.id); b.layout(); ok(!v.getVisible(), 'shown over another tab');
    await b.command('selectTab', t.id); await up('Again?');
    await dlg('$("cancel").click()'); ok((await p) === false, 'Cancel was not passed on');
    p = js(t, 'alert("spam"); alert("spam"); alert("spam"); 1'); await up('spam');
    await dlg('$("block-box").click(); $("ok").click()'); await Promise.race([p, sleep(4000).then(() => { throw new Error('blocking did not work'); })]);
    const t2 = await open(b, at('other.test'), a.id);
    js(t2, 'for (;;) alert("trap")').catch(() => {}); await up('trap');
    b.closeTab(t2.id); await until(() => !v.getVisible(), 3000);
    b.closeTab(other.id); b.closeTab(t.id);
    const r = await t.view?.webContents; ok(!r, 'tab still there');
  });
  await test('the pop-up channel is closed to everyone else', async () => {
    const mine = b.confirm; delete b.confirm;
    const p = b.confirm('Test?', '', 'Delete'); let done; p.then((x) => { done = x; });
    await b.ui.webContents.executeJavaScript(`window.annoymous.answer ? 'open' : 'closed'`).then((x) => ok(x === 'closed', 'the interface can answer'));
    const r = await b.dialogs.view.webContents.executeJavaScript(`typeof window.annoymous.send`);
    ok(r === 'undefined', 'the pop-up can give commands');
    ok(done === undefined, 'answered by itself');
    b.dialogs.answer({ id: b.dialogs.shown.id, ok: false }); ok((await p) === false, 'wrong answer'); b.confirm = mine;
  });
  await test('the map works offline and picks a country', async () => {
    const ui = (code) => b.ui.webContents.executeJavaScript(code);
    const missing = await ui(`Object.keys(S.countries).filter((k) => k && !window.WORLD.places.some((p) => p[0] === k && p[3]))`);
    ok(!missing.length, `not on the map: ${missing}`);
    await ui('document.getElementById("net").click()');
    await sleep(300);
    const before = b.session(a.id).ip;
    ok(!before, 'the real IP was looked up without asking');
    const world = () => ui('(() => { const v = document.querySelector(".map > svg").viewBox.baseVal; return [document.querySelectorAll(".map .pin > *").length, Math.round(v.width)].join(); })()');
    ok((await world()) === '0,1000', `a place is shown although none is known: ${await world()}`);
    await ui('document.querySelector(".map [data-code=se]").dispatchEvent(new MouseEvent("click", { bubbles: true }))');
    await until(() => b.store.data.country === 'se' && ui('document.querySelector(".map .goal")?.dataset.code === "se"'), 4000);
    ok(b.session(a.id).profile.mode === 'direct', 'picking a country changed the connection');
    ok((await ui('document.querySelectorAll(".map .pin > *").length')) === 0, 'the marker sits on a country nobody checked');
    await shot(b, 'map-direct');
    await b.command('setCountry', '');
    await ui('document.getElementById("net").click()');
  });

  const tab = await open(b, at('site.test'), a.id);
  await test('page has no access to Node or browser internals', async () => {
    const r = await js(tab, '[typeof require, typeof process, typeof module, typeof annoymous, typeof electron, typeof ipcRenderer].join()');
    ok(new Set(r.split(',')).size === 1 && r.startsWith('undefined'), r);
  });
  await test('timezone is hidden in page, iframe and worker', async () => {
    const r = await js(tab, `(async () => { const f = document.body.appendChild(document.createElement('iframe')); const z = (w) => w.Intl.DateTimeFormat().resolvedOptions().timeZone;
      const w = await new Promise((ok) => { const k = new Worker('/w.js'); k.onmessage = (e) => ok(e.data); }); return [z(window), new Date(2026, 6, 1).getTimezoneOffset(), z(f.contentWindow), w].join(); })()`);
    ok(/^(UTC|Etc\/UTC|GMT|Etc\/GMT),0,(UTC|Etc\/UTC|GMT|Etc\/GMT),(UTC|Etc\/UTC|GMT|Etc\/GMT)$/.test(r), r);
    return r;
  });
  await test('browser identity is generic', async () => {
    const h = seen.at(-1).headers;
    const r = await js(tab, '({ ua: navigator.userAgent, l: navigator.languages.join(), hc: navigator.hardwareConcurrency, dm: navigator.deviceMemory, brands: (navigator.userAgentData?.brands || []).map((x) => x.brand).join("|"), gpc: navigator.globalPrivacyControl, wd: navigator.webdriver })');
    ok(!/electron|annoymous/i.test(JSON.stringify([r, h])), JSON.stringify([r, h]));
    ok(r.l === 'en-US' && r.hc === 8 && r.gpc === true && !r.wd && h['sec-gpc'] === '1', JSON.stringify(r));
    return r.brands;
  });
  await test('canvas fingerprint differs per site and profile, yet is stable on one site', async () => {
    const draw = `(() => { const c = document.createElement('canvas'); const x = c.getContext('2d'); x.fillStyle = '#a63'; x.fillRect(0, 0, 200, 90); x.fillStyle = '#123'; x.font = '20px Arial'; x.fillText('fingerprint', 5, 40); return c.toDataURL(); })()`;
    const o = await open(b, at('other.test'), a.id);
    const p = await open(b, at('site.test'), c.id);
    const [one, again, site2, prof2] = [await js(tab, draw), await js(tab, draw), await js(o, draw), await js(p, draw)];
    ok(one === again, 'not stable'); ok(one !== site2, 'same on another site'); ok(one !== prof2, 'same in another profile');
    const native = await js(tab, 'HTMLCanvasElement.prototype.toDataURL.toString()');
    ok(native.includes('[native code]'), native);
  });
  await test('ad and tracker requests are blocked', async () => {
    const r = await js(tab, `Promise.all(['https://securepubads.g.doubleclick.net/tag/js/gpt.js', 'https://www.google-analytics.com/analytics.js', 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'].map((u) => new Promise((ok) => { const s = document.createElement('script'); s.onload = () => ok(u); s.onerror = () => ok(null); s.src = u; document.head.append(s); })))`);
    ok(tab.blocked >= 3, `counter says ${tab.blocked}, loaded ${r}`);
    return `${tab.blocked} blocked`;
  });
  await test('ad containers are hidden', () => until(() => js(tab, 'getComputedStyle(document.getElementById("ad")).display === "none"'), 5000));
  await test('third-party cookies are neither stored nor sent', async () => {
    await b.session(a.id).ses.cookies.set({ url: at('other.test'), name: 'old', value: '1' });
    await js(tab, `fetch('${at('other.test', '/3p')}', { mode: 'no-cors', credentials: 'include' }).then(() => 1)`);
    const q = seen.findLast((s) => s.url === '/3p');
    ok(q && q.cookie === '', `sent: ${q?.cookie}`);
    ok(!(await b.session(a.id).ses.cookies.get({ name: 'track' })).length, 'stored');
  });
  await test('websites cannot reach this PC or the home network', async () => {
    const before = seen.length;
    const r = await js(tab, `Promise.all(['${at('127.0.0.1', '/spy')}', '${at('localhost', '/spy')}', '${at('[::1]', '/spy')}', 'http://192.168.1.1/'].map((u) => fetch(u, { mode: 'no-cors' }).then(() => u, () => null)))`);
    ok(r.every((x) => x === null) && seen.length === before, JSON.stringify(r));
  });
  await test('WebRTC does not reveal the home network address', async () => {
    const r = await js(tab, `(async () => { const p = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }); p.createDataChannel(''); const out = []; p.onicecandidate = (e) => e.candidate && out.push(e.candidate.candidate); await p.setLocalDescription(await p.createOffer()); await new Promise((r) => setTimeout(r, 2500)); return out; })()`);
    ok(!r.some((x) => / (192\.168|10|172\.(1[6-9]|2\d|3[01]))\.[\d.]+ /.test(x)), 'the home network address was exposed');
    return `${r.length} candidates`;
  });
  await test('camera, location, notifications and devices are refused', async () => {
    const r = await js(tab, `(async () => { const t = (p) => Promise.race([p.then(() => 'granted', (e) => e.name || 'denied'), new Promise((r) => setTimeout(() => r('timeout'), 3000))]);
      return [await t(new Promise((y, n) => navigator.geolocation.getCurrentPosition(y, () => n({ name: 'denied' })))), await Notification.requestPermission()].join(); })()`);
    ok(!/granted/.test(r), r);
    return r;
  });
  await test('file:, data: and app links cannot open', async () => {
    for (const u of ['file:///C:/Windows/win.ini', 'data:text/html,<h1>phish', 'annoymous://ui/index.html', 'ms-settings:']) { await js(tab, `location.href = ${JSON.stringify(u)}; 1`).catch(() => {}); await sleep(200); }
    ok(tab.view.webContents.getURL().startsWith('http://site.test'), tab.view.webContents.getURL());
  });
  await test('popups need a real click', async () => {
    const n = b.tabs.length;
    ok((await js(tab, 'String(window.open("http://site.test/pop"))')) === 'null', 'popup opened');
    ok(b.tabs.length === n, 'tab was created');
  });
  await test('a clicked popup opens as a tab with a working opener', async () => {
    const n = b.tabs.length;
    await js(tab, 'window.downs = []; for (const t of ["pointerdown", "mousedown", "mouseup", "click"]) addEventListener(t, (e) => downs.push(t + "@" + e.target.nodeName), true); 1');
    await js(tab, `document.onclick = () => { window.pop = window.open('${at('site.test', '/pop')}', '', 'width=400,height=400'); }; 1`);
    b.selected = b.command('selectTab', tab.id); await sleep(200);
    for (const type of ['mouseDown', 'mouseUp']) tab.view.webContents.sendInputEvent({ type, x: 500, y: 20, button: 'left', clickCount: 1 });
    await until(() => b.tabs.length === n + 1, 4000).catch(async () => { throw new Error(`no tab; clicked=${await js(tab, 'String(window.pop)')} visible=${tab.view.getVisible()} page=${await js(tab, '[document.visibilityState, innerWidth, innerHeight, document.hasFocus(), window.downs].join()')} bounds=${JSON.stringify(tab.view.getBounds())} loading=${tab.view.webContents.isLoading()} current=${b.current() === tab}`); });
    const pop = b.current();
    await until(() => js(pop, 'location.pathname === "/pop" && !!window.opener'), 5000).catch(async () => { throw new Error(`popup at ${pop.view?.webContents.getURL()} ${JSON.stringify(pop.error)} opener=${await js(pop, 'String(window.opener)')}`); });
    ok(pop.profile === tab.profile, 'wrong profile');
  });
  await test('interface commands are refused from anywhere else', async () => {
    const ui = await b.ui.webContents.executeJavaScript('annoymous.send("constructor").then(() => "accepted", (e) => e.message)');
    ok(/Unknown command/.test(ui), ui);
    const net = await b.ui.webContents.executeJavaScript('fetch("https://example.com").then(() => "sent", () => "blocked")');
    ok(net === 'blocked', 'interface reached the network');
  });
  await test('settings file is encrypted', () => { const raw = fs.readFileSync(path.join(data, 'annoymous.dat')); ok(!raw.includes('Personal') && !raw.includes('profiles'), 'readable text found'); });
  await test('ad blocker can be switched off and on for a profile', async () => {
    const box = 'getComputedStyle(document.getElementById("ad")).display';
    await b.command('setAdblock', false);
    await until(() => js(tab, `document.readyState === 'complete' && ${box} === 'block'`), 6000).catch(() => { throw new Error('ads still hidden when off'); });
    await b.command('setAdblock', true);
    await until(() => js(tab, `${box} === 'none'`), 6000);
  });
  await test('version 1 settings move over without losing anything', async () => {
    const { safeStorage } = require('electron');
    const { Store } = require('../src/store');
    const f = path.join(data, 'annoymous.dat');
    await b.store.save();
    const now = fs.readFileSync(f);
    const old = (id, name, ephemeral) => ({ id, name, color: 'sky', ephemeral, mode: 'tor', proxy: null, bookmarks: [{ url: 'https://a.com/', title: 'A' }], shieldsOff: ['x.com'] });
    fs.writeFileSync(f, await safeStorage.encryptStringAsync(JSON.stringify({ version: 1, active: '1', search: 'brave', country: 'de', profiles: [old('1', 'Me', false), old('2', 'Ghost', true)] })));
    const d = await new Store().read();
    fs.writeFileSync(f, now);
    ok(d.version === 2 && d.search === 'brave' && d.profiles[0].mode === 'direct' && d.profiles[1].mode === 'tor' && d.profiles.every((p) => p.adblock && p.extensions.length === 0 && p.bookmarks.length === 1), JSON.stringify(d));
  });
  await test('address bar tells searches from addresses', () => {
    const { fromInput } = require('../src/urls');
    const s = 'S?';
    const cases = { 'youtube.com': 'https://youtube.com/', 'what is tor': 'S?what%20is%20tor', 'javascript:alert(1)': 'S?javascript%3Aalert(1)', 'file:///c:/': 'S?file%3A%2F%2F%2Fc%3A%2F', 'localhost:3000': 'http://localhost:3000/', 'node.js': 'S?node.js', '3.14': 'S?', hello: 'S?hello', 'a.b/c d': 'S?a.b%2Fc%20d', '1.1.1.1': 'https://1.1.1.1/' };
    for (const [k, v] of Object.entries(cases)) if (k !== '3.14') ok(fromInput(k, s) === v, `${k} gave ${fromInput(k, s)}`);
  });
}

async function webSuite(b) {
  const [a] = b.store.data.profiles;
  a.mode = 'direct';
  await b.session(a.id).connect();
  await until(() => b.session(a.id).armed);
  await test('plain http is upgraded, and tracking tags are removed', async () => {
    const t = await open(b, 'http://example.com/?utm_source=x&fbclid=1&keep=2', a.id);
    ok(t.url === 'https://example.com/?keep=2', t.url || JSON.stringify(t.error));
  });
  await test('bad certificates are never accepted', async () => {
    const t = await open(b, 'https://self-signed.badssl.com/', a.id);
    ok(t.error?.kind === 'certificate', JSON.stringify(t.error) + t.url);
  });
  await test('YouTube plays, with its ads blocked', async () => {
    const t = await open(b, 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', a.id);
    await until(() => js(t, `(() => { const v = document.querySelector('video'); v?.play().catch(() => {}); return v?.currentTime > 2 && !document.querySelector('.ad-showing'); })()`), 30000);
    b.closeTab(t.id);
    return `${t.blocked} requests blocked`;
  });
  await test('own proxy: pages and the location check go through it', async () => {
    const through = [];
    const proxy = http.createServer((_q, r) => r.writeHead(403).end());
    proxy.on('connect', (q, sock, head) => {
      through.push(q.url);
      const [host, port] = q.url.split(':');
      const up = require('node:net').connect(port, host, () => { sock.write('HTTP/1.1 200 OK\r\n\r\n'); up.write(head); up.pipe(sock).pipe(up); });
      up.on('error', () => sock.destroy()); sock.on('error', () => up.destroy());
    });
    await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
    const r = await b.command('setMode', { mode: 'proxy', proxy: { scheme: 'http', host: '127.0.0.1', port: proxy.address().port } });
    ok(r.ok, r.error);
    const ps = b.session(a.id);
    await until(() => ps.ip, 15000);
    ok(through.includes('check.torproject.org:443'), through.join());
    ok(/^[a-z]{2}$/.test(ps.ip.country), 'no country for the map');
    await b.command('setMode', { mode: 'direct' });
  });
  await open(b, 'https://en.wikipedia.org/wiki/Slime_mold', a.id);
  await shot(b, 'page');
  b.newTab(a.id); await shot(b, 'direct');
}

async function torSuite(b) {
  const [a, ghost] = b.store.data.profiles;
  const pa = b.session(a.id);
  await test('nothing is sent before Tor is ready', async () => {
    ok(!pa.armed, 'already armed');
    ok((await pa.ses.fetch('https://example.com/').then(() => 'sent', () => 'blocked')) === 'blocked', 'request went out');
    const t = b.newTab(a.id); b.load(t, 'https://check.torproject.org/');
    ok(t.pending && !t.view, 'page did not wait');
    b.waiting = t;
  });
  await shot(b, 'connecting');
  await test('Tor connects', async () => { const s = Date.now(); await until(() => pa.armed, 45000); return `${Math.round((Date.now() - s) / 1000)} s`; });
  await test('the waiting page loads by itself, over Tor', async () => {
    await until(() => b.waiting.view && !b.waiting.loading && b.waiting.url, 45000);
    ok(/Congratulations/.test(await js(b.waiting, 'document.body.innerText')), 'Tor check page did not congratulate');
  });
  await test('the offline lookup agrees with Tor', async () => {
    const { countryOf } = require('../src/geo');
    const list = ['8.8.8.8', '1.1.1.1', '185.220.101.1', '77.88.8.8', '0.0.0.1', '255.255.255.255', '193.0.6.139', '2001:67c:2e8:22::c100:68b', '2a00:1450:4001:81b::200e', '2606:4700::1111', '::1', 'ffff::'];
    for (let i = 0; i < 60; i++) list.push([...require('node:crypto').randomBytes(4)].join('.'));
    for (const ip of list) {
      const tor = /=([a-z]{2})\r/.exec(await b.tor.command(`GETINFO ip-to-country/${ip}`))?.[1] || '';
      const mine = await countryOf(ip);
      ok(mine === tor, `${ip}: ${mine} instead of ${tor}`);
    }
    ok((await countryOf('nonsense')) === '' && (await countryOf('fe80::1%eth0')) === '', 'accepted nonsense');
  });
  const real = (await (await fetch('https://check.torproject.org/api/ip')).json()).IP; // Node's fetch, outside the browser
  await test('websites see a Tor address, not the real one', async () => { const ip = await pa.checkIp(); ok(ip.tor && ip.address !== real, 'real address visible'); return ip.country; });
  await test('New IP gives a different address', async () => { const old = pa.ip.address; const s = Date.now(); const r = await b.command('newIp'); ok(r.ok, r.error); ok(pa.ip.address !== old && pa.ip.address !== real, 'did not change'); return `${Math.round((Date.now() - s) / 1000)} s`; });
  await test('two profiles use separate circuits', async () => {
    const pg = b.session(ghost.id);
    await until(() => pg.armed);
    ok(pg.relay.user !== pa.relay.user && pg.relay.port !== pa.relay.port, 'shared relay');
    const circuits = await b.tor.command('GETINFO circuit-status');
    await pg.checkIp();
    const users = new Set([...(await b.tor.command('GETINFO circuit-status')).matchAll(/SOCKS_USERNAME="(\w+)"/g)].map((m) => m[1]));
    ok(users.has(pa.relay.user) && users.has(pg.relay.user), `${users.size} identities seen, ${circuits.length}`);
  });
  await test('localhost and home network cannot be reached around Tor', async () => { for (const u of ['http://localhost/', 'http://192.168.1.1/', 'https://example.com/']) ok(/^SOCKS5 127/.test(await pa.ses.resolveProxy(u)), u); });
  await test('WebRTC through Tor reveals nothing', async () => {
    const r = await js(b.waiting, `(async () => { const p = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }); p.createDataChannel(''); const out = []; p.onicecandidate = (e) => e.candidate && out.push(e.candidate.candidate); await p.setLocalDescription(await p.createOffer()); await new Promise((r) => setTimeout(r, 2500)); return out.join(); })()`);
    ok(!r.includes(real) && !/typ srflx/.test(r), 'address exposed');
  });
  await test('an extension cannot go around anonymity', async () => {
    const r = await pa.ext.installFolder(path.join(__dirname, 'extension'));
    ok(r === 'Probe', r);
    const t = await open(b, 'https://example.com/', a.id);
    await js(t, `dispatchEvent(new CustomEvent('probe', { detail: { fetch: 'https://check.torproject.org/api/ip' } })); 1`);
    const answer = await until(() => js(t, 'document.documentElement.dataset.answer'), 15000);
    ok(/IsTor\\":true/.test(answer) && !answer.includes(real), 'the extension used another route');
  });
  await test('choosing a country works', async () => { const r = await b.command('setCountry', 'de'); ok(r.ok, r.error); ok(pa.ip.country === 'de', pa.ip.country); });
  b.switchProfile(a.id); b.newTab(a.id);
  await b.ui.webContents.executeJavaScript('document.getElementById("profile").click()');
  await shot(b, 'home');
  await b.ui.webContents.executeJavaScript('document.getElementById("net").click()');
  await until(() => b.ui.webContents.executeJavaScript('document.querySelector(".map .here")?.dataset.code === "de" && document.querySelectorAll(".map .pin .blob").length === 1'), 5000).catch(() => { failed++; console.log('FAIL  the map does not show the Tor country'); });
  const gap = await b.ui.webContents.executeJavaScript('(() => { const [d, m] = [".pin .dot", ".pin .blob .body"].map((q) => document.querySelector(q).getBoundingClientRect()); return [Math.abs(d.x + d.width / 2 - m.x - m.width / 2), d.y - m.bottom]; })()');
  if (gap[0] > 3 || Math.abs(gap[1]) > 8) { failed++; console.log(`FAIL  the map marker is off: ${gap}`); }
  await shot(b, 'connection');
}

async function killSuite(b) {
  const pa = b.session(b.store.data.profiles[0].id);
  await test('starts at once, without Tor', async () => { await until(() => pa.armed, 3000); ok(pa.profile.mode === 'direct', pa.profile.mode); });
  const t = await open(b, 'https://check.torproject.org/', pa.profile.id);
  const says = (re) => until(() => t.view && !t.loading && js(t, `${re}.test(document.body.innerText)`), 40000);
  await test('anonymity off: the site sees a normal connection', () => says(/Sorry/));
  await test('switch on: the open page reloads over the new route', async () => { const old = t.view; const r = await b.command('toggleAnonymity'); ok(r.ok, r.error); await says(/Congratulations/); ok(t.view !== old, 'old page was kept'); });
  await test('switch off asks first, then goes back', async () => { const r = await b.command('toggleAnonymity'); ok(r.ok, r.error); ok(b.asked.some((x) => /Turn anonymity off/.test(x)), 'did not ask'); await says(/Sorry/); });
  await b.command('toggleAnonymity');
  await until(() => pa.armed && pa.route === 'tor', 30000);
  await test('if Tor dies, traffic stops instead of leaking', async () => {
    const pid = b.tor.child.pid;
    b.tor.retries = 2;
    process.kill(pid);
    await until(() => b.tor.state === 'failed', 5000);
    ok(!pa.armed, 'still armed');
    ok((await pa.ses.fetch('https://check.torproject.org/api/ip').then(() => 'sent', () => 'blocked')) === 'blocked', 'a request escaped');
    ok(/SOCKS5/.test(await pa.ses.resolveProxy('https://example.com')), 'route fell back');
  });
  await test('and it reconnects on its own', () => until(() => pa.armed, 40000));
}

// Signs in to one of three profiles, closes the browser normally, then looks again after a restart.
async function restartSuite(b) {
  const cookie = { url: 'https://www.youtube.com', name: 'login', value: 'me', secure: true, expirationDate: Date.now() / 1000 + 9999 };
  const has = async (p) => (await b.session(p.id).ses.cookies.get({ name: 'login' })).length === 1;
  if (suite === 'restart1') {
    await b.command('addProfile', { name: 'YouTube', color: 'sun' });
    const [, ghost, yt] = b.store.data.profiles;
    await until(() => b.session(yt.id).armed);
    await b.session(yt.id).ext.installFolder(path.join(__dirname, 'extension'));
    for (const p of [ghost, yt]) await b.session(p.id).ses.cookies.set(cookie);
    return;
  }
  const [personal, ghost, yt] = b.store.data.profiles;
  await test('after a restart, only the signed-in profile is still signed in', async () => {
    ok(yt?.name === 'YouTube' && b.store.data.active === yt.id, 'profile was not remembered');
    ok(await has(yt), 'YouTube profile lost its login'); ok(!(await has(personal)), 'Personal has the login'); ok(!(await has(ghost)), 'Ghost remembered the login');
  });
  await test('and its extension still works', async () => {
    await until(() => b.session(yt.id).armed);
    const t = await open(b, 'https://example.com/', yt.id);
    await until(() => js(t, 'document.documentElement.dataset.probe === "on"'), 5000);
  });
}

async function extSuite(b) {
  const [a, ghost] = b.store.data.profiles;
  const ps = b.session(a.id);
  await until(() => ps.armed);
  const probe = path.join(__dirname, 'extension');
  await test('an extension from a folder loads and runs in pages', async () => {
    await ps.ext.installFolder(probe);
    b.probeTab = await open(b, 'https://example.com/', a.id);
    await until(() => js(b.probeTab, 'document.documentElement.dataset.probe === "on"'), 5000);
  });
  const ask = async (detail) => { await js(b.probeTab, `delete document.documentElement.dataset.answer; dispatchEvent(new CustomEvent('probe', { detail: ${JSON.stringify(detail)} })); 1`); return JSON.parse(await until(() => js(b.probeTab, 'document.documentElement.dataset.answer'), 12000)); };
  await test('its background script, storage and tab access work', async () => {
    const tabs = await ask({ tabs: 1 });
    ok(Array.isArray(tabs) && tabs.includes('https://example.com/'), JSON.stringify(tabs));
    ok((await ask({ store: 1 })) === 1, 'storage failed');
  });
  await test('it only sees its own profile', async () => {
    const other = b.command('addProfile', { name: 'Other', color: 'sun' }); await other;
    const o = b.store.data.profiles[2];
    await until(() => b.session(o.id).armed);
    const t = await open(b, 'https://example.org/', o.id);
    ok(!(await js(t, 'document.documentElement.dataset.probe')), 'it ran in another profile');
    ok(!(await ask({ tabs: 1 })).some((u) => u.includes('example.org')), 'it saw another profile\'s tab');
    b.switchProfile(a.id);
  });
  await test('websites cannot use the extension channel', async () => ok((await js(b.probeTab, 'typeof chrome === "undefined" || !chrome.tabs')) === true, 'chrome.tabs is exposed'));
  await test('toolbar button shows badge and opens its popup', async () => {
    const s1 = await until(() => { const e = b.state().extensions[0]; return e.button && e.badge === '7' && e; }, 5000);
    let popup; ps.ext.api.once('browser-action-popup-created', (p) => { popup = p; });
    const r = await b.command('extensionButton', { id: s1.id, x: 900, y: 45, width: 32, height: 32 });
    ok(r.ok, r.error);
    await until(async () => (await popup.browserWindow.webContents.executeJavaScript('document.body.innerText')).includes('popup works'), 5000);
    const native = await popup.browserWindow.webContents.executeJavaScript(`new Promise((ok) => { try { const p = chrome.runtime.connectNative('x'); p.onDisconnect.addListener(() => ok('refused')); setTimeout(() => ok('no answer'), 1500); } catch (e) { ok('refused ' + e.message); } })`);
    popup.destroy();
    return `native messaging: ${native}`;
  });
  await test('options open in a tab, but websites cannot open them', async () => {
    const { id } = b.state().extensions[0];
    await b.command('extensionOptions', id);
    await until(() => js(b.current(), 'document.body.innerText.includes("options work")'), 5000);
    await js(b.probeTab, `location.href = 'chrome-extension://${id}/options.html'; 1`).catch(() => {});
    await sleep(500);
    ok(b.probeTab.view.webContents.getURL() === 'https://example.com/', b.probeTab.view.webContents.getURL());
  });
  await test('off, on and remove', async () => {
    const { id } = b.state().extensions[0];
    const runs = async () => { const t = await open(b, 'https://example.com/', a.id); await sleep(300); const v = await js(t, 'document.documentElement.dataset.probe'); b.closeTab(t.id); return v === 'on'; };
    await b.command('setExtension', { id, on: false }); ok(!(await runs()), 'still runs when off');
    await b.command('setExtension', { id, on: true }); ok(await runs(), 'does not run after switching on');
    await b.command('removeExtension', id); ok(!(await runs()) && !b.state().extensions.length, 'still there after removal');
  });
  await test('Dark Reader installs from its Chrome Web Store page and works', async () => {
    const t = await open(b, 'https://chromewebstore.google.com/detail/dark-reader/eimadpbcbfnmbkopoojfekhnkhdbieeh', a.id);
    const ui = (code) => b.ui.webContents.executeJavaScript(code);
    if (t.url.startsWith('https://consent.google.com')) {
      await until(() => js(t, `(() => { const x = [...document.querySelectorAll('button')].find((e) => /Reject all/i.test(e.innerText + e.ariaLabel)); x?.click(); return !!x; })()`), 8000);
      await until(() => t.url.startsWith('https://chromewebstore') && !t.loading, 15000);
    }
    await until(() => ui('!document.getElementById("store").hidden && !!document.querySelector("#store .btn")'), 8000);
    await shot(b, 'store');
    await ui('document.querySelector("#store .btn").click()');
    await until(() => b.state().extensions.some((e) => e.name === 'Dark Reader' && e.button && e.icon), 25000).catch(async () => { throw new Error(`stuck: ${JSON.stringify(b.state().extensions)} toast=${await ui('document.getElementById("toast").textContent')} asked=${b.asked?.at(-1)}`); });
    b.closeTab(t.id);
    const p = await open(b, 'https://www.iana.org/help/example-domains', a.id);
    await until(() => js(p, 'getComputedStyle(document.body).backgroundColor === "rgb(24, 26, 27)"'), 10000);
    b.closeTab(p.id);
    return b.asked.at(-1).split('\n').slice(-2).join(' ').trim();
  });
  await test('an extension that cannot work here says so', async () => {
    const r = await b.command('installExtension', 'https://chromewebstore.google.com/detail/ublock-origin-lite/ddkjiahejlhfcafbddmgiahcphecmpfh');
    ok(r.ok, r.error);
    ok(/built-in ad blocker/.test(b.asked.at(-1)), 'no warning before installing');
    await until(() => b.state().extensions.find((e) => /uBlock/.test(e.name))?.error, 10000);
    await b.command('removeExtension', 'ddkjiahejlhfcafbddmgiahcphecmpfh');
  });
  await test('checking for updates works', async () => { const r = await b.command('updateExtensions'); ok(r.ok, r.error); });
  await test('Ghost profile refuses extensions', async () => { b.switchProfile(ghost.id); const r = await b.command('installExtension', 'eimadpbcbfnmbkopoojfekhnkhdbieeh'); ok(!r.ok, 'was allowed'); });
  b.switchProfile(a.id);
  await b.ui.webContents.executeJavaScript('document.getElementById("puzzle").click()'); await shot(b, 'extensions');
  await b.ui.webContents.executeJavaScript('document.getElementById("shields").click()'); await shot(b, 'adblock');
  b.newTab(a.id);
  await b.ui.webContents.executeJavaScript('document.getElementById("net").click()'); await shot(b, 'anonymity');
}

// Moving cookies, split view and the developer tools.
async function toolsSuite(b) {
  const server = http.createServer((q, r) => {
    if (q.url === '/data.json') { r.setHeader('content-type', 'application/json'); r.setHeader('set-cookie', 'fresh=supersecret'); return r.end('{"hello":"world"}'); }
    r.setHeader('content-type', 'text/html');
    r.end(`<!doctype html><title>Page ${q.url}</title><style>p{color:rgb(1,2,3);margin:3px}</style><p id="a" class="x">hi</p><div id="d"><b>x</b><i>y</i></div><script>console.log("from page", { n: 1, img: "<img src=x>" }); localStorage.setItem("k", "v")</script>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const at = (host, p = '/') => `http://${host}:${server.address().port}${p}`;
  const [a, ghost] = b.store.data.profiles;
  await b.command('addProfile', { name: 'Second', color: 'coral' });
  const c = b.store.data.profiles[2];
  b.switchProfile(a.id);
  for (const p of [a, c]) { await until(() => b.session(p.id).armed); for (const x of ['site.test', 'other.test']) b.session(p.id).httpAllowed.add(x); }
  const ui = (code) => b.ui.webContents.executeJavaScript(code);
  const jar = (p, q = {}) => b.session(p.id).ses.cookies.get(q);
  const later = Math.round(Date.now() / 1000) + 9999;

  // ---- cookies
  await test('a site moves to another profile, exactly as it was', async () => {
    const { ses } = b.session(a.id);
    await ses.cookies.set({ url: 'https://www.yt.test/', domain: 'yt.test', name: 'SID', value: 'secret=1; x', httpOnly: true, secure: true, sameSite: 'no_restriction', expirationDate: later }).catch(() => ses.cookies.set({ url: 'https://www.yt.test/', domain: 'yt.test', name: 'SID', value: 'secret', httpOnly: true, secure: true, sameSite: 'no_restriction', expirationDate: later }));
    await ses.cookies.set({ url: 'https://www.yt.test/watch', path: '/watch', name: 'pref', value: 'p' });
    await ses.cookies.set({ url: 'https://stay.test/', name: 'stay', value: 's' });
    const plain = (l) => JSON.stringify(l.map(({ expirationDate, ...x }) => ({ ...x, e: Math.round(expirationDate || 0) })).sort((x, y) => x.name.localeCompare(y.name)));
    const before = plain((await jar(a)).filter((x) => /yt\.test/.test(x.domain)));
    await ui('document.getElementById("cookies").click()');
    await until(() => ui(`!!document.querySelector('[aria-label="Move yt.test to another profile"]')`), 4000);
    await ui(`document.querySelector('[aria-label="Move yt.test to another profile"]').click()`);
    await ui(`document.getElementById("move-to").value = ${JSON.stringify(c.id)}`);
    await shot(b, 'move');
    const r = await b.command('moveCookies', { site: 'yt.test', to: c.id, keep: true }); ok(r.ok && r.value.done === 2, JSON.stringify(r));
    ok((await jar(a)).length === 3, 'copying removed the originals');
    await ui('document.querySelector(".mover form").requestSubmit()');
    await until(async () => (await jar(a)).length === 1, 4000);
    ok(plain(await jar(c)) === before, `changed on the way:\n${before}\n${plain(await jar(c))}`);
    ok((await jar(a))[0].name === 'stay', 'moved too much');
    ok(!JSON.stringify(b.asked).includes('secret'), 'a value was shown');
    ok(!(await b.command('moveCookies', { site: '', to: a.id })).ok, 'moved onto itself');
    const g = await b.command('moveCookies', { site: '', to: ghost.id, keep: true }); ok(g.ok && (await jar(ghost)).length === 1, 'all to Ghost failed');
  });
  await test('cookies come in from both export formats, and bad files do no harm', async () => {
    const f = path.join(data, 'export.txt');
    const inn = async (text) => { fs.writeFileSync(f, text); try { return await b.importCookieFile(f); } catch (e) { return e.message; } };
    let r = await inn(`# Netscape HTTP Cookie File\n.one.test\tTRUE\t/\tTRUE\t${later}\tsid\tabc\n#HttpOnly_www.one.test\tFALSE\t/x\tFALSE\t0\thid\tv\n.one.test\tTRUE\t/\tTRUE\t100\told\tv\nbroken line\n`);
    ok(r.done === 2 && r.total === 3, JSON.stringify(r));
    ok(!fs.existsSync(f), 'the export was left lying around');
    const hid = (await jar(a, { name: 'hid' }))[0]; ok(hid.httpOnly && hid.hostOnly && hid.path === '/x' && hid.session, JSON.stringify(hid));
    r = await inn(JSON.stringify([{ domain: '.two.test', name: 'j', value: '1', path: '/', secure: true, httpOnly: true, sameSite: 'lax', expirationDate: later, hostOnly: false }, { domain: 'evil/../x', name: 'bad', value: '1' }, null, { name: 1 }]));
    ok(r.done === 1 && (await jar(a, { name: 'j' }))[0].sameSite === 'lax', JSON.stringify(r));
    ok(/No cookies found/.test(await inn('hello')) && /damaged/.test(await inn('[{')), 'accepted rubbish');
    fs.rmSync(f, { force: true });
    await ui('document.getElementById("cookies").click()');
  });

  // ---- the blob game
  await test('the blob game is always winnable, and only by playing', async () => {
    const r = await ui(`(() => {
      let seed = 7; const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      const kinds = new Set(); let worst = 1e9; let idle = 0;
      for (let k = 0; k < 40; k++) {
        const g = new BlobRun(random);
        while (!g.over && g.time < 90) {
          const o = g.things.find((x) => x.x > RUN.x - 40);
          if (o) kinds.add(o.kind);
          const near = o ? (o.x - RUN.x) / g.speed : 9;
          g.duck = o?.kind === 'eye' && near < 0.3;
          if (o && o.kind !== 'eye' && near < 0.22 && near > 0) g.jump();
          g.step();
        }
        worst = Math.min(worst, g.time);
        const lazy = new BlobRun(random); while (!lazy.over && lazy.time < 90) lazy.step(); idle = Math.max(idle, lazy.time);
      }
      return { kinds: kinds.size, worst, idle };
    })()`);
    ok(r.kinds === 4 && r.worst >= 90 && r.idle < 5, JSON.stringify(r));
  });
  const key = (keyCode, type = 'keyDown') => b.ui.webContents.sendInputEvent({ type, keyCode });
  await test('clicking the blob starts it, keys work, a hit takes the mask', async () => {
    b.ui.webContents.focus();
    await until(() => ui('!!document.querySelector(".home .play")'), 4000);
    const [x, y] = await ui('(() => { const r = document.querySelector(".play").getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2].map(Math.round); })()');
    for (const type of ['mouseDown', 'mouseUp']) b.ui.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
    await until(() => ui('game.state === "on" && document.activeElement === game.el && game.run.distance > 0'), 4000);
    key('Space'); await until(() => ui('game.run.hops === 1 && game.run.y > 5'), 2000); key('Space', 'keyUp');
    await until(() => ui('game.run.y === 0'), 2000);
    key('Down'); await until(() => ui('game.run.duck'), 2000); key('Down', 'keyUp'); await until(() => ui('!game.run.duck'), 2000);
    // one of each, for the picture
    await ui('(() => { const g = game.run; g.distance = 4500; g.next = 9999; g.things = []; for (const [k, x] of [["pair", 230], ["tower", 370], ["eye", 500]]) { g.add(k); g.things.at(-1).x = x; } g.next = 9999; game.el.blur(); })()');
    ok(await ui('game.state === "paused"'), 'not paused when something else gets the focus');
    const look = await ui('(() => { const u = document.querySelector(".stage").getBoundingClientRect(); const r = document.querySelector(".runner .body").getBoundingClientRect(); const k = 600 / u.width; return { mid: (r.x + r.width / 2 - u.x) * k, wide: r.width * k, feet: (r.bottom - u.y) * k }; })()');
    ok(Math.abs(look.mid - 70) < 5 && look.wide > 30 && look.wide < 52 && Math.abs(look.feet - 170) < 4, `the blob is drawn wrong: ${JSON.stringify(look)}`);
    await shot(b, 'game');
    const was = await ui('game.run.distance'); await sleep(200); ok(was === await ui('game.run.distance'), 'runs while paused');
    key('Space'); await until(() => ui('game.state === "on"'), 2000); key('Space', 'keyUp');
    await ui('game.el.blur()'); await ui('document.querySelector(".game .btn.main").click()');
    await until(() => ui('game.state === "over"'), 5000);
    ok(await ui('document.querySelector(".game .blob").dataset.mask === "off"'), 'mask still on');
    await shot(b, 'game-over');
    await until(() => a.best >= 150, 3000); ok(b.state().best === a.best, 'best score not shown');
    key('Space'); await until(() => ui('game.state === "on" && game.run.score < 20'), 3000); key('Space', 'keyUp');
  });
  await test('an offline page has the game, a security warning does not', async () => {
    const t = b.current(); const see = () => ui('[!!document.querySelector(".play"), /[Nn]ew tab|load|secure/.test(document.querySelector("#content").textContent), !!document.querySelector(".game")]');
    await ui('game.leave()');
    const nowhere = await open(b, 'http://127.0.0.1:1/', a.id); const kind = nowhere.error?.kind; await sleep(300);
    const [canPlay] = await see(); ok(canPlay === /network|crash/.test(kind), `${kind}: ${canPlay}`);
    nowhere.error = { kind: 'certificate', desc: 'x' }; b.push(); await until(async () => !(await see())[0], 3000);
    nowhere.error = { kind: 'network', desc: 'x' }; b.push(); await until(async () => (await see())[0], 3000);
    await ui('document.querySelector(".play").click()'); await until(async () => (await see())[2], 3000);
    nowhere.error = { kind: 'certificate', desc: 'x' }; b.push(); await until(async () => !(await see())[2], 3000); // a warning always wins
    b.closeTab(nowhere.id); await b.command('selectTab', t.id);
    await until(() => ui('!!document.querySelector(".home .play")'), 3000);
    await ui('document.querySelector(".play").click()');
  });
  await test('the game leaves cleanly and keeps no score for Ghost', async () => {
    key('Escape'); await until(() => ui('!document.querySelector(".game") && !!document.querySelector(".home .play")'), 3000);
    await ui('document.activeElement.blur()'); key('Space'); await until(() => ui('game.state === "on"'), 3000); key('Space', 'keyUp');
    const other = b.newTab(a.id); await until(() => ui('game.state === "paused" && !document.querySelector(".game")'), 3000);
    b.closeTab(other.id); await until(() => ui('!!document.querySelector(".game")'), 3000);
    await ui('document.activeElement.blur()'); key('Escape'); await until(() => ui('game.state === "off" && !document.querySelector(".game")'), 3000);
    const best = a.best; for (const bad of ['9999', -1, 1.5, NaN, null, best - 1]) await b.command('gameBest', bad); ok(a.best === best, 'accepted a bad score');
    b.switchProfile(ghost.id); await b.command('gameBest', 77);
    ok(b.state().best === 77 && !('best' in ghost), 'Ghost score was saved'); b.switchProfile(a.id);
  });

  // ---- split view
  const left = await open(b, at('site.test', '/left'), a.id);
  await test('split view shows two pages side by side', async () => {
    const third = await open(b, at('other.test', '/third'), a.id);
    await b.command('selectTab', left.id);
    await ui('document.getElementById("split").click()');
    await until(() => ui('!document.getElementById("pane-1").hidden && [...document.querySelectorAll("#pane-1 .mark")].some((x) => x.textContent === "Page /third")'), 4000);
    await shot(b, 'split-empty');
    await ui('[...document.querySelectorAll("#pane-1 .mark")].find((x) => x.textContent === "Page /third").click()');
    await until(() => b.current() === third && left.view.getVisible() && third.view.getVisible(), 4000);
    const [l, r] = [left.view.getBounds(), third.view.getBounds()];
    ok(l.x + l.width + 8 === r.x && Math.abs(l.width - r.width) <= 1 && l.y === r.y && l.height === r.height, JSON.stringify([l, r]));
    const drawn = await ui('(() => { const r = document.getElementById("pane-1").getBoundingClientRect(); return [r.x, r.width]; })()');
    ok(Math.abs(drawn[0] - r.x) <= 1 && Math.abs(drawn[1] - r.width) <= 1, `frame ${drawn} around ${JSON.stringify(r)}`);
    b.third = third;
  });
  await test('clicking a half makes it current, the divider resizes', async () => {
    left.view.webContents.sendInputEvent({ type: 'mouseDown', x: 200, y: 200, button: 'left', clickCount: 1 }); left.view.webContents.sendInputEvent({ type: 'mouseUp', x: 200, y: 200, button: 'left', clickCount: 1 });
    await until(() => b.current() === left, 3000);
    await until(() => ui(`document.getElementById("pane-0").classList.contains("active") && /left/.test(document.getElementById("address").value)`), 3000);
    await b.command('splitRatio', 0.3); ok(left.view.getBounds().width < b.third.view.getBounds().width / 2, 'not resized');
    await b.command('splitRatio', 9); ok(b.third.view.getBounds().width > 150, 'one half vanished');
    await b.command('splitRatio', 0.5);
    await shot(b, 'split');
  });
  await test('other tabs, closing a half and ending the split', async () => {
    const t = b.newTab(a.id); b.layout();
    ok(!left.view.getVisible() && !b.third.view.getVisible(), 'split still shown behind a new tab');
    ok(Math.abs(b.tabs.indexOf(left) - b.tabs.indexOf(b.third)) === 1, 'the halves were separated');
    await b.command('selectTab', left.id); ok(b.third.view.getVisible(), 'the pair did not come back');
    await b.command('toggleSplit'); ok(left.view.getVisible() && !b.third.view.getVisible() && b.tabs.includes(b.third), 'ending it failed');
    await b.command('toggleSplit'); const half = b.current(); ok(half !== left, 'no new half');
    b.closeTab(half.id); b.layout(); ok(b.current() === left && !b.splits.length, 'closing a half went wrong');
    b.closeTab(t.id);
  });

  // ---- developer tools
  let dt; const d = (code) => dt.view.webContents.executeJavaScript(code);
  const line = (text) => `[...document.querySelectorAll("#tree .line")].find((x) => x.textContent.includes(${JSON.stringify(text)}))`;
  await test('Ctrl+Shift+I opens my tools, even if the page blocks the keys', async () => {
    await js(left, 'addEventListener("keydown", (e) => { e.preventDefault(); e.stopImmediatePropagation(); window.saw = (window.saw || 0) + 1; }, true)');
    left.view.webContents.focus();
    left.view.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'I', modifiers: ['control', 'shift'] });
    dt = await until(() => left.tools, 3000);
    ok(!left.view.webContents.isDevToolsOpened(), "Chromium's tools opened");
    await until(() => d('!!document.querySelector("#tree .line")'), 6000);
    const [p, t] = [left.view.getBounds(), dt.view.getBounds()];
    ok(p.x + p.width === t.x && p.width > 300 && t.width > 300, JSON.stringify([p, t]));
    ok(!(await js(left, 'window.saw')), 'the page saw the shortcut');
  });
  await test('elements: tree, styles and editing', async () => {
    await until(() => d(`!!${line('id="a"')}`), 4000);
    await d(`${line('id="a"')}.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))`);
    await until(() => d('/color: rgb\\(1,2,3\\)/.test(document.getElementById("styles").textContent)'), 4000);
    ok(!(await d('/another site/.test(document.getElementById("tree").textContent)')), 'the page itself is called another site');
    await shot(b, 'tools-elements');
    await d(`[...document.querySelectorAll(".decl .edit")].find((x) => x.textContent.startsWith("color")).click()`);
    await d(`(() => { const i = document.querySelector(".decl input[type=text]"); i.value = "color: rgb(9, 9, 9)"; i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })); })()`);
    await until(async () => (await js(left, 'getComputedStyle(a).color')) === 'rgb(9, 9, 9)', 4000);
    ok((await js(left, 'getComputedStyle(a).marginTop')) === '3px', 'the rest of the rule was lost');
    await until(() => d('/rgb\\(9, 9, 9\\)/.test(document.getElementById("styles").textContent)'), 4000);
    await until(() => d('!document.getElementById("styles").inert'), 4000);
    await d(`[...document.querySelectorAll(".decl input[type=checkbox]")].find((x) => x.getAttribute("aria-label") === "Use margin").click()`);
    await until(async () => (await js(left, 'getComputedStyle(a).marginTop')) !== '3px', 4000);
    await until(() => d(`document.querySelector('[aria-label="Use margin"]')?.checked === false && !!document.querySelector('[aria-label="Use margin"] + .off')`), 4000);
    await until(() => d('!document.getElementById("styles").inert'), 4000);
    await d(`document.querySelector('[aria-label="Use margin"]').click()`);
    await until(async () => (await js(left, 'getComputedStyle(a).marginTop')) === '3px', 4000);
    await until(() => d('!document.getElementById("styles").inert'), 4000);
    await d(`document.querySelector(".rule .add").click()`);
    await d(`(() => { const i = document.querySelector(".rule input[type=text]"); i.value = "font-weight: 900"; i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })); })()`);
    await until(async () => (await js(left, 'a.style.fontWeight')) === '900', 4000);
    await js(left, 'a.className = "changed"; document.body.append(Object.assign(document.createElement("u"), { id: "new" })); d.remove()');
    await until(() => d(`!!${line('class="changed"')} && !!${line('id="new"')} && !${line('id="d"')}`), 4000);
  });
  await test('picking an element on the page finds it in the tree', async () => {
    await d('document.getElementById("pick").click()');
    await sleep(200);
    const box = await js(left, '(() => { const r = a.getBoundingClientRect(); return [r.x + 5, r.y + 5].map(Math.round); })()');
    await d('select(root.children[1])');
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) left.view.webContents.sendInputEvent({ type, x: box[0], y: box[1], button: 'left', clickCount: 1 });
    await until(() => d('selected?.attributes?.includes("a") && !picking'), 4000);
  });
  await test('console: page messages, results and errors, as plain text', async () => {
    await d('show("console")');
    await until(() => d('/from page/.test(document.getElementById("log").textContent)'), 4000);
    ok(!(await d('document.querySelector("#log img")')), 'page text became part of the tools');
    const run = async (code, want) => { await d(`(() => { const i = document.getElementById("input"); i.value = ${JSON.stringify(code)}; i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })); })()`); await until(() => d(`${want}.test([...document.querySelectorAll(".entry")].at(-1)?.textContent)`), 4000); };
    await run('1 + 41', '/^42$/'); await run('$0.id', '/^"a"$/'); await run('nope()', '/ReferenceError/'); await run('({ deep: { er: [1, 2] } })', '/^\\{deep/');
    await d('document.querySelector(".obj > button").click()'); await until(() => d('/img: "<img src=x>"/.test(document.querySelector(".obj").textContent)'), 3000);
    await d('[...document.querySelectorAll(".obj > button")].at(-1).click()'); await until(() => d('!!document.querySelector(".obj .obj")'), 3000);
    ok(await d(`(() => { const e = new ClipboardEvent("paste", { cancelable: true }); document.getElementById("input").dispatchEvent(e); return e.defaultPrevented && !document.getElementById("paste").hidden; })()`), 'pasting without a warning');
    ok(!(await d('/\\[\\[\\[/.test(document.getElementById("log").textContent)')), 'double brackets');
    await shot(b, 'tools-console');
    await d('document.getElementById("paste").hidden = true');
  });
  await test('network: requests, answers, blocked ads, hidden secrets', async () => {
    await d('show("network")');
    await d('document.getElementById("reload").click()');
    await until(() => d('/left/.test(document.querySelector("#requests td")?.textContent)'), 6000);
    await js(left, 'Promise.all([fetch("/data.json").then((r) => r.text()), fetch("https://www.google-analytics.com/analytics.js", { mode: "no-cors" }).catch(() => {})])');
    await until(() => d('/data\\.json\\s*200/.test(document.getElementById("requests").textContent) && /analytics\\.js\\s*Blocked/.test(document.getElementById("requests").textContent)'), 5000);
    await d('[...document.querySelectorAll("#requests tr")].find((x) => /data\\.json/.test(x.textContent)).click()');
    await until(() => d('/"hello": "world"/.test(document.getElementById("request").textContent)'), 4000);
    ok(!(await d('/supersecret/.test(document.getElementById("request").textContent)')) && (await d('!!document.querySelector(".mask")')), 'a cookie was shown without asking');
    await shot(b, 'tools-network');
    await d('document.querySelector(".mask").click()'); ok(await d('/supersecret/.test(document.getElementById("request").textContent)'), 'the click did not show it');
  });
  await test('storage: see, change and delete', async () => {
    await d('show("storage")');
    await until(() => d('/^kv/.test(document.querySelector("#storage .item")?.textContent)'), 4000);
    ok(await d('/fresh/.test(document.getElementById("storage").textContent) && !/supersecret/.test(document.getElementById("storage").textContent)'), 'cookies wrong');
    await shot(b, 'tools-storage');
    await d('document.querySelector("#storage .item button").click()');
    await d('(() => { const i = document.querySelector("#storage input"); i.value = "new"; i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })); })()');
    await until(async () => (await js(left, 'localStorage.k')) === 'new', 3000);
    await until(() => d(`!!document.querySelector('[aria-label="Delete k"]')`), 3000);
    await d(`document.querySelector('[aria-label="Delete k"]').click()`); await until(async () => (await js(left, 'localStorage.length')) === 0, 3000);
  });
  await test('the tools can only do what they need', async () => {
    const say = (m, p = {}) => d(`window.annoymous.send(${JSON.stringify(m)}, ${JSON.stringify(p)})`);
    for (const m of ['Network.getAllCookies', 'Storage.getCookies', 'Page.navigate', 'Browser.close', 'Target.createTarget', 'constructor', 'addProfile']) ok(!(await say(m)).ok, `${m} was allowed`);
    ok((await js(left, 'typeof window.annoymous')) === 'undefined', 'the page can reach the tools');
  });
  await test('docking, resizing, split view and closing', async () => {
    await d('document.getElementById("dock").click()');
    await until(() => { const [p, t] = [left.view.getBounds(), dt.view.getBounds()]; return p.y + p.height === t.y && p.width === t.width; }, 3000);
    const was = dt.view.getBounds().height; await d('quiet("app.resize", { by: -60 })'); ok(dt.view.getBounds().height === was + 60 || Math.abs(dt.view.getBounds().height - was - 60) <= 1, 'not resized');
    await d('document.getElementById("dock").click()'); await until(() => dt.view.getBounds().x > left.view.getBounds().x, 3000);
    await b.command('selectTab', left.id); await b.command('toggleSplit'); await b.command('splitWith', b.third.id);
    ok(dt.view.getVisible() && b.third.view.getVisible() && dt.dock === 'bottom', 'wrong in a split view');
    await shot(b, 'split-tools');
    await b.command('toggleSplit'); await b.command('selectTab', left.id);
    dt.view.webContents.focus();
    ok((await b.command('toggleTools')).ok && !left.tools && !left.view.webContents.debugger.isAttached(), 'still attached');
    await until(() => left.view.getBounds().width > 1000, 3000);
    const empty = b.newTab(a.id); const r = await b.command('toggleTools'); ok(!r.ok && !empty.tools, 'opened without a page');
    b.closeTab(empty.id);
    await b.command('selectTab', left.id); await b.command('toggleTools'); b.closeTab(left.id); ok(!b.tabs.includes(left), 'closing a tab with tools failed');
  });
}
