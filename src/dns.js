'use strict';
// Tor does its own name lookups, so while only Tor profiles are open the browser's own DNS leads nowhere.
// A profile that uses a proxy or the real IP switches encrypted DNS on, and only for as long as it is open.
const { app } = require('electron');
const { dohServers } = require('./config');

const users = new Set();
let current = null;

function apply() {
  const on = users.size > 0;
  if (on === current) return;
  current = on;
  app.configureHostResolver({
    enableBuiltInResolver: true, secureDnsMode: 'secure', // never falls back to unencrypted DNS
    secureDnsServers: on ? dohServers : ['https://127.0.0.1:9/dns-query'],
  });
}

module.exports = {
  init: apply,
  use(id, wanted) { if (wanted) users.add(id); else users.delete(id); apply(); },
};
