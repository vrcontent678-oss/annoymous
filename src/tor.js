'use strict';
// Runs the bundled Tor client and talks to its control port.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { torDir, userData } = require('./config');
const integrity = require('./integrity.json');

const q = (p) => `"${p.replace(/\\/g, '/')}"`;

// One complete reply: "250-" lines and "250+" data blocks (closed by a lone dot), then the final line.
const REPLY = /^(?:\d{3}-[^\n]*\n|\d{3}\+[^\n]*\n(?:(?!\.\r?\n)[^\n]*\n)*\.\r?\n)*\d{3} [^\n]*\n/;

class Tor extends EventEmitter {
  constructor() {
    super();
    this.state = 'off'; // off | starting | ready | failed
    this.progress = 0;
    this.socksPort = 0;
    this.country = '';
    this.retries = 0;
  }

  set(state, extra = {}) { Object.assign(this, { state }, extra); this.emit('change'); }

  // The listening port, or 0 whenever traffic must not flow.
  port() { return this.state === 'ready' ? this.socksPort : 0; }

  start() {
    if (this.state === 'starting' || this.state === 'ready' || this.stopping) return;
    this.set('starting', { progress: 0, error: '' });
    try { this.launch(); } catch (err) { this.set('failed', { error: err.message }); }
  }

  launch() {
    const exe = path.join(torDir, 'tor.exe');
    const hash = createHash('sha256').update(fs.readFileSync(exe)).digest('hex');
    if (hash !== integrity['tor.exe']) throw new Error('tor.exe has been modified, refusing to run it.');

    const dir = path.join(userData, 'tor');
    fs.mkdirSync(dir, { recursive: true });
    const portFile = path.join(dir, 'control-port');
    fs.rmSync(portFile, { force: true });
    const torrc = path.join(dir, 'torrc');
    fs.writeFileSync(torrc, [
      `DataDirectory ${q(path.join(dir, 'data'))}`,
      `GeoIPFile ${q(path.join(torDir, 'geoip'))}`,
      `GeoIPv6File ${q(path.join(torDir, 'geoip6'))}`,
      'SocksPort 127.0.0.1:auto IsolateSOCKSAuth KeepAliveIsolateSOCKSAuth',
      'ControlPort 127.0.0.1:auto',
      `ControlPortWriteToFile ${q(portFile)}`,
      'CookieAuthentication 1',
      `__OwningControllerProcess ${process.pid}`,
      'ClientOnly 1',
      'AvoidDiskWrites 1',
      'Log notice stdout',
      ...(this.country ? [`ExitNodes {${this.country}}`, 'StrictNodes 1'] : []),
    ].join('\n'));

    const child = spawn(exe, ['-f', torrc, '--defaults-torrc', path.join(dir, 'none'), '--ignore-missing-torrc'],
      { cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    this.child = child;
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        const m = /Bootstrapped (\d+)%/.exec(line);
        if (m) {
          this.progress = Number(m[1]);
          this.emit('change');
          if (this.progress === 100) this.onBootstrapped(portFile, dir).catch((err) => { this.lastError = err.message; child.kill(); });
        } else if (/\[err\]/.test(line)) this.lastError = line.replace(/^.*\[err\]\s*/, '');
      }
    });
    child.on('error', (err) => { this.lastError = err.message; });
    child.on('close', () => {
      if (this.child !== child) return;
      this.child = null;
      this.control?.destroy();
      this.control = null;
      this.set('failed', { socksPort: 0, error: this.lastError || 'Tor stopped.' });
      if (!this.stopping) setTimeout(() => this.start(), Math.min(60000, 2000 * 2 ** this.retries++)).unref();
    });
  }

  async onBootstrapped(portFile, dir) {
    if (this.state === 'ready') return;
    const port = Number(/PORT=127\.0\.0\.1:(\d+)/.exec(fs.readFileSync(portFile, 'utf8'))[1]);
    this.control = net.connect(port, '127.0.0.1');
    this.control.on('error', () => {});
    this.queue = [];
    let buf = '';
    this.control.on('data', (d) => {
      buf += d;
      let m;
      while ((m = REPLY.exec(buf))) {
        buf = buf.slice(m[0].length);
        const job = this.queue.shift();
        if (m[0].startsWith('250')) job?.resolve(m[0]); else job?.reject(new Error(m[0].trim()));
      }
    });
    this.control.on('close', () => { for (const j of this.queue.splice(0)) j.reject(new Error('control closed')); });
    const cookie = fs.readFileSync(path.join(dir, 'data', 'control_auth_cookie')).toString('hex');
    await this.command(`AUTHENTICATE ${cookie}`);
    // Ask Tor itself which port it owns, so nothing else can squat on a guessed one.
    const reply = await this.command('GETINFO net/listeners/socks');
    const socksPort = Number(/"127\.0\.0\.1:(\d+)"/.exec(reply)[1]);
    this.retries = 0;
    this.set('ready', { socksPort, error: '' });
  }

  command(line) {
    if (!this.control || this.control.destroyed) return Promise.reject(new Error('Tor is not running'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Tor did not answer')), 10000);
      const end = (fn) => (v) => { clearTimeout(timer); fn(v); };
      this.queue.push({ resolve: end(resolve), reject: end(reject) });
      this.control.write(`${line}\r\n`);
    });
  }

  async setCountry(code) {
    this.country = code;
    if (this.state !== 'ready') return;
    await this.command(code ? `SETCONF ExitNodes={${code}} StrictNodes=1` : 'RESETCONF ExitNodes StrictNodes');
    await this.command('SIGNAL NEWNYM');
  }

  stop() {
    this.stopping = true;
    this.child?.kill();
  }
}

module.exports = { Tor };
