'use strict';
// One isolated Chromium session per profile, with every network rule attached.
const { EventEmitter } = require('node:events');
const { createHmac, randomBytes, randomUUID } = require('node:crypto');
const { session, safeStorage } = require('electron');
const { TorRelay } = require('./relay');
const dns = require('./dns');
const geo = require('./geo');
const { userAgent, languages, ipCheckUrl } = require('./config');
const { parse, site, isOnion, isLocal, stripTracking } = require('./urls');

const DEAD_END = 'socks5://127.0.0.1:9';
// <-loopback> removes Chromium's built-in rule that localhost skips the proxy.
const NO_BYPASS = '<-loopback>';
// Google's cookie dialogs refuse every answer, "Reject all" included, when their logging is blocked.
const CONSENT = /^https:\/\/consent\.(google|youtube)\.[a-z]{2,3}(\.[a-z]{2})?\//;
const ALLOWED = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write']);

// Chromium would otherwise download a dictionary from Google as soon as a session exists.
function noSpellcheck(ses) {
  ses.setSpellCheckerDictionaryDownloadURL('https://127.0.0.1:9/');
  ses.setSpellCheckerLanguages([]);
  ses.setSpellCheckerEnabled(false);
}

class ProfileSession extends EventEmitter {
  constructor(profile, { tor, shields }) {
    super();
    Object.assign(this, { profile, tor, shields });
    this.armed = false; // no request leaves while false
    this.ip = null;
    this.httpAllowed = new Set();
    this.farbleKey = randomBytes(32); // new canvas/audio noise every launch
    this.partition = profile.ephemeral ? `ghost-${randomUUID()}` : `persist:p-${profile.id}`;
    this.ses = session.fromPartition(this.partition);
    this.lockDown();
    this.onTor = () => { if (this.profile.mode === 'tor') this.connect(); };
    tor.on('change', this.onTor);
  }

  lockDown() {
    const { ses } = this;
    ses.setUserAgent(userAgent, languages);
    noSpellcheck(ses);
    ses.setPermissionCheckHandler((_wc, permission) => ALLOWED.has(permission));
    ses.setPermissionRequestHandler((wc, permission, done, details) => {
      if (ALLOWED.has(permission)) return done(true);
      const from = details.securityOrigin || details.requestingUrl;
      // Only the site in the address bar may ask, never an embedded frame.
      if (permission === 'media' && wc && details.isMainFrame) return this.emit('ask', { wc, from, types: details.mediaTypes || [], done });
      done(false);
    });
    ses.setDevicePermissionHandler(() => false);
    ses.on('will-download', (_e, item) => this.emit('download', item));
    const all = { urls: ['<all_urls>'] };
    ses.webRequest.onBeforeRequest(all, (d, cb) => cb(this.beforeRequest(d)));
    ses.webRequest.onBeforeSendHeaders(all, (d, cb) => cb(this.beforeHeaders(d)));
    ses.webRequest.onHeadersReceived(all, (d, cb) => cb(this.headersReceived(d)));
  }

  // Per-site switch: ads, trackers and third-party cookies. Profile switch: ads and trackers only.
  siteOn(topUrl) { return !this.profile.shieldsOff.includes(site(topUrl)); }
  shieldsOn(topUrl) { return this.profile.adblock && this.siteOn(topUrl) && !CONSENT.test(topUrl); }

  static context(d) {
    let top = '';
    let source = '';
    try { top = d.webContents?.mainFrame.url || ''; } catch { /* tab closed */ }
    try { source = d.frame?.url || ''; } catch { /* frame gone */ }
    if (!/^https?:/.test(source)) source = top || d.referrer || '';
    return { top: top || d.referrer || '', source };
  }

  beforeRequest(d) {
    const url = parse(d.url);
    if (!url) return { cancel: true };
    if (/^(chrome-extension|data|blob|devtools):$/.test(url.protocol)) return {}; // never leaves this PC
    if (!this.armed) return { cancel: true };
    if (!/^(https?|wss?):$/.test(url.protocol)) return {};
    const main = d.resourceType === 'mainFrame';
    const { top, source } = ProfileSession.context(d);
    const local = isLocal(url.hostname);

    // A public website must not probe this PC or the home network.
    if (!main && local && !isLocal(parse(top)?.hostname || 'public.example')) return { cancel: true };

    let changed = false;
    if (main && d.method === 'GET') changed = stripTracking(url);
    const plain = url.protocol === 'http:' || url.protocol === 'ws:';
    if (plain && !local && !isOnion(url.hostname) && !this.httpAllowed.has(url.hostname)) {
      const topHost = parse(top)?.hostname;
      if (main || !this.httpAllowed.has(topHost)) {
        url.protocol = url.protocol === 'http:' ? 'https:' : 'wss:';
        if (main) this.emit('upgraded', d.webContentsId, url.hostname);
        changed = true;
      }
    }
    if (main) return changed ? { redirectURL: url.href } : {};

    if (this.shieldsOn(top) && !top.startsWith('chrome-extension:')) {
      const { redirect, match } = this.shields.check(d, source);
      if (redirect || match) {
        this.emit('blocked', d.webContentsId);
        return redirect ? { redirectURL: redirect.dataUrl } : { cancel: true };
      }
    }
    return changed ? { redirectURL: url.href } : {};
  }

  thirdParty(d) {
    if (d.resourceType === 'mainFrame') return false;
    const { top } = ProfileSession.context(d);
    return /^https?:/.test(top) && this.siteOn(top) && site(top) !== site(d.url);
  }

  beforeHeaders(d) {
    if (!this.armed) return { cancel: true };
    const h = d.requestHeaders;
    if (this.thirdParty(d)) for (const k of Object.keys(h)) if (k.toLowerCase() === 'cookie') delete h[k];
    h['Sec-GPC'] = '1';
    return { requestHeaders: h };
  }

  headersReceived(d) {
    const h = d.responseHeaders || {};
    if (this.thirdParty(d)) for (const k of Object.keys(h)) if (k.toLowerCase() === 'set-cookie') delete h[k];
    if (/^(main|sub)Frame$/.test(d.resourceType) && this.shieldsOn(ProfileSession.context(d).top || d.url)) {
      // An additional policy can only tighten what the site already declares.
      const csp = this.shields.csp(d);
      if (csp) h['Content-Security-Policy'] = [...(h['Content-Security-Policy'] || []), csp];
    }
    return { responseHeaders: h };
  }

  farbleSeed(topUrl) {
    return createHmac('sha256', this.farbleKey).update(site(topUrl)).digest().readUInt32LE(0);
  }

  status() {
    const { mode } = this.profile;
    if (this.armed) return { state: 'ready' };
    if (mode === 'tor') return { state: this.tor.state === 'failed' ? 'failed' : 'starting', progress: this.tor.progress, error: this.tor.error };
    return { state: this.error ? 'failed' : 'starting', error: this.error };
  }

  // Points the session at the right route. Any doubt leaves it disarmed, so nothing leaks.
  async connect() {
    const run = (this.run = (this.run || 0) + 1);
    const { mode, proxy } = this.profile;
    const wasArmed = this.armed;
    let rules = null;
    if (mode === 'tor') {
      if (!this.tor.port()) { this.armed = false; this.route = null; this.emit('change'); if (this.tor.state === 'off') this.tor.start(); return; }
      if (wasArmed && this.route === 'tor') return;
    }
    this.armed = false;
    this.route = null;
    this.error = '';
    this.ip = null;
    this.emit('change');
    try {
      await this.ses.setProxy({ mode: 'fixed_servers', proxyRules: DEAD_END, proxyBypassRules: NO_BYPASS });
      await this.ses.closeAllConnections();
      if (mode === 'tor') {
        if (!this.relay) { this.relay = new TorRelay(() => this.tor.port()); await this.relay.listen(); }
        rules = `socks5://127.0.0.1:${this.relay.port}`;
      } else if (mode === 'proxy') {
        if (!proxy) throw new Error('No proxy has been set up.');
        rules = `${proxy.scheme}://${proxy.host}:${proxy.port}`;
      }
      if (run !== this.run) return;
      if (rules) {
        await this.ses.setProxy({ mode: 'fixed_servers', proxyRules: rules, proxyBypassRules: NO_BYPASS });
        // Trust, but verify: ask Chromium which route it would really take.
        for (const u of ['https://example.com/', 'http://example.com/', 'wss://example.com/', 'http://localhost/', 'http://192.168.1.1/']) {
          const got = await this.ses.resolveProxy(u);
          if (/DIRECT/i.test(got) || !got.includes(`:${rules.split(':').pop()}`)) throw new Error(`Route check failed for ${u}: ${got}`);
        }
      } else if (mode === 'direct') await this.ses.setProxy({ mode: 'system' });
      else throw new Error('Unknown connection mode.');
      if (run !== this.run || this.destroyed) return;
      dns.use(this.profile.id, mode !== 'tor');
      await this.beforeOpen?.(); // extensions must be in place before the first page
      if (run !== this.run || this.destroyed) return;
      this.route = mode;
      this.armed = true;
    } catch (err) {
      if (run === this.run) this.error = err.message;
    }
    this.emit('change');
    if (this.armed) this.emit('armed');
  }

  async proxyLogin() {
    const p = this.profile.proxy;
    if (this.profile.mode !== 'proxy' || !p?.user) return null;
    return { user: p.user, pass: p.pass ? (await safeStorage.decryptStringAsync(Buffer.from(p.pass, 'base64'))).result : '' };
  }

  async checkIp() {
    if (!this.armed) throw new Error('Not connected yet.');
    const run = this.run;
    const res = await this.ses.fetch(ipCheckUrl, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(30000) });
    const { IP, IsTor } = await res.json();
    const ip = { address: String(IP).slice(0, 45), tor: IsTor === true, country: await geo.countryOf(String(IP)) };
    if (run === this.run) { this.ip = ip; this.emit('change'); }
    return ip;
  }

  // New Tor circuit for this profile only. Retries because two circuits can share an exit.
  async newIp() {
    if (this.profile.mode !== 'tor' || !this.armed) throw new Error('A new IP needs a Tor connection.');
    const before = (this.ip || (await this.checkIp().catch(() => null)))?.address;
    for (let i = 0; i < 5; i++) {
      this.relay.rotate();
      await this.ses.closeAllConnections();
      try { if ((await this.checkIp()).address !== before) return this.ip; } catch { /* dead circuit, try another */ }
    }
    throw new Error('Tor kept giving the same address. Try again in a minute.');
  }

  async burn() {
    this.httpAllowed.clear();
    this.farbleKey = randomBytes(32);
    await this.ses.clearStorageData();
    await Promise.all([this.ses.clearCache(), this.ses.clearAuthCache(), this.ses.clearHostResolverCache(), this.ses.clearCodeCaches({ urls: [] })]);
    this.relay?.rotate();
    await this.ses.closeAllConnections();
  }

  destroy() {
    this.destroyed = true;
    this.armed = false;
    this.tor.off('change', this.onTor);
    this.relay?.close();
    dns.use(this.profile.id, false);
  }
}

module.exports = { ProfileSession, noSpellcheck };
