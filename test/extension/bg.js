const t = (p) => Promise.race([p.then((v) => v, (e) => `error: ${e.message}`), new Promise((r) => setTimeout(() => r('timeout'), 8000))]);
chrome.action.setBadgeText({ text: '7' });
chrome.runtime.onMessage.addListener((m, _s, reply) => {
  if (m.fetch) t(fetch(m.fetch).then((r) => r.text())).then(reply);
  if (m.tabs) t(chrome.tabs.query({})).then((x) => reply(Array.isArray(x) ? x.map((y) => y.url) : x));
  if (m.store) t(chrome.storage.local.set({ a: 1 }).then(() => chrome.storage.local.get('a'))).then((x) => reply(x.a));
  return true;
});
