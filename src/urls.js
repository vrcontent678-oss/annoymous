'use strict';
const net = require('node:net');
const { parse: parseDomain } = require('tldts');

const parse = (u) => { try { return new URL(u); } catch { return null; } };
const site = (u) => {
  const p = parseDomain(u, { allowPrivateDomains: true });
  return p.domain || p.hostname || '';
};
const isWeb = (u) => /^https?:$/.test(parse(u)?.protocol || '');
const isOnion = (host) => host.endsWith('.onion');

const blocked = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10]]) blocked.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::', 127], ['fc00::', 7], ['fe80::', 10]]) blocked.addSubnet(a, n, 'ipv6');

// Addresses on this PC or home network, which websites have no business reaching.
function isLocal(host) {
  const h = host.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  const v = net.isIP(h);
  if (v) return blocked.check(h, v === 6 ? 'ipv6' : 'ipv4');
  return h === 'localhost' || /\.(localhost|local|internal|lan|home\.arpa)$/.test(h) || !h.includes('.');
}

const TRACKING = /^(utm_\w+|fbclid|gclid|gbraid|wbraid|dclid|msclkid|yclid|twclid|ttclid|igshid|igsh|mc_eid|mc_cid|_hsenc|_hsmi|mkt_tok|vero_id|oly_enc_id|oly_anon_id|s_cid|srsltid)$/i;
function stripTracking(u) {
  if (!u.search) return false;
  let changed = false;
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) { u.searchParams.delete(k); changed = true; }
  return changed;
}

// Turns address-bar text into a URL. Anything that is not clearly a web address is a search.
function fromInput(text, searchUrl) {
  const t = text.trim();
  if (!t) return null;
  if (/^https?:\/\//i.test(t)) { const u = parse(t); if (u) return u.href; }
  if (!/\s/.test(t) && !/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(t)) {
    const u = parse(`https://${t}`);
    if (u && !u.username) {
      if (u.hostname === 'localhost' || net.isIP(u.hostname.replace(/^\[|\]$/g, ''))) {
        if (/^(localhost|[\d.]+|\[)/.test(t) && (t.includes('.') || t.includes('localhost') || t.startsWith('['))) return parse(isLocal(u.hostname) ? `http://${t}` : `https://${t}`).href;
      } else if (parseDomain(u.hostname).isIcann || isOnion(u.hostname)) return u.href;
    }
  }
  return searchUrl + encodeURIComponent(t);
}

module.exports = { parse, site, isWeb, isOnion, isLocal, stripTracking, fromInput };
