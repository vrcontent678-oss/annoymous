// Reads Chromium's own network log and lists everything that did not go to this PC (Tor's local port).
const fs = require('node:fs');
module.exports = (file) => {
  const text = fs.readFileSync(file, 'utf8').trim();
  let log;
  try { log = JSON.parse(text); } catch { log = JSON.parse(`${text.replace(/,$/, '')}]}`); } // cut off if the app exits abruptly
  const type = Object.fromEntries(Object.entries(log.constants.logEventTypes).map(([k, v]) => [v, k]));
  const out = new Set();
  let local = 0;
  for (const e of log.events) {
    const t = type[e.type];
    const p = e.params || {};
    // UDP_CONNECT only picks a route and sends nothing, so packets are counted instead.
    if (/^(TCP_CONNECT|TCP_CONNECT_ATTEMPT)$/.test(t)) {
      for (const a of [p.address, ...(p.address_list || [])].filter(Boolean)) if (/^(127\.|\[::1\])/.test(a)) local++; else out.add(`${t} ${a}`);
    }
    // A "request" may be answered from cache. Only a job, a system task or a transaction asks anyone.
    if (/^(HOST_RESOLVER_MANAGER_JOB|HOST_RESOLVER_SYSTEM_TASK|DNS_TRANSACTION)$/.test(t)) {
      const name = p.host || p.hostname;
      if (name && !/127\.0\.0\.1|localhost/.test(name)) out.add(`${t} ${name}`);
    }
    if (t === 'UDP_BYTES_SENT') out.add(`UDP packet ${p.address || ''}`);
  }
  return { local, out: [...out], urls: [...new Set(log.events.map((e) => e.params?.url).filter((u) => /google|gvt1/.test(u)))] };
};
if (require.main === module) {
  const r = module.exports(process.argv[2]);
  console.log(r.out.length || !r.local ? `FAIL  Chromium went around Tor: ${JSON.stringify(r)}` : `PASS  every Chromium connection stayed on the way to Tor  (${r.local} local, 0 outside)`);
  process.exitCode = r.out.length || !r.local ? 1 : 0;
}
