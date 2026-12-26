'use strict';
// A tiny SOCKS5 front door, one per profile.
//
// Chromium cannot send SOCKS credentials, but Tor uses those credentials to decide which
// streams may share a circuit. Each profile therefore gets its own loopback listener that
// adds a unique username and password on the way to Tor. Result: two profiles never share a
// circuit, and changing the password gives that profile a new circuit immediately.
const net = require('node:net');
const { randomBytes } = require('node:crypto');

class TorRelay {
  constructor(getTorPort) {
    this.getTorPort = getTorPort; // returns 0 while Tor is not ready, and we then refuse
    this.user = randomBytes(16).toString('hex');
    this.sockets = new Set();
    this.rotate();
    this.server = net.createServer((client) => this.accept(client));
    this.server.on('error', () => {});
  }

  listen() {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => { this.port = this.server.address().port; resolve(this.port); });
    });
  }

  rotate() {
    this.pass = randomBytes(16).toString('hex');
    for (const s of this.sockets) s.destroy();
  }

  close() { this.rotate(); this.server.close(); }

  track(sock) {
    this.sockets.add(sock);
    sock.on('close', () => this.sockets.delete(sock));
    sock.on('error', () => sock.destroy());
    sock.setNoDelay(true);
  }

  async accept(client) {
    this.track(client);
    const torPort = this.getTorPort();
    if (!torPort) return client.destroy();
    const upstream = net.connect(torPort, '127.0.0.1');
    this.track(upstream);
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
    const timer = setTimeout(() => { client.destroy(); upstream.destroy(); }, 15000);
    try {
      const { user, pass } = this;
      const head = await read(client, 2);
      if (head[0] !== 5) throw new Error('not socks5');
      const methods = await read(client, head[1]);
      if (!methods.includes(0)) throw new Error('no usable auth method');

      upstream.write(Buffer.from([5, 1, 2]));
      const choice = await read(upstream, 2);
      if (choice[0] !== 5 || choice[1] !== 2) throw new Error('tor refused auth method');
      upstream.write(Buffer.concat([Buffer.from([1, user.length]), Buffer.from(user), Buffer.from([pass.length]), Buffer.from(pass)]));
      const ok = await read(upstream, 2);
      if (ok[1] !== 0) throw new Error('tor refused credentials');

      client.write(Buffer.from([5, 0]));
      client.pipe(upstream);
      upstream.pipe(client);
    } catch {
      client.destroy();
      upstream.destroy();
    } finally {
      clearTimeout(timer);
    }
  }
}

// Reads exactly n bytes and leaves the rest in the stream.
function read(sock, n) {
  return new Promise((resolve, reject) => {
    const done = (fn, v) => { sock.off('readable', attempt); sock.off('close', fail); fn(v); };
    const fail = () => done(reject, new Error('closed'));
    const attempt = () => { const b = sock.read(n); if (b) done(resolve, b); };
    sock.on('readable', attempt);
    sock.on('close', fail);
    if (sock.destroyed) fail(); else attempt();
  });
}

module.exports = { TorRelay };
