'use strict';
const $ = (id) => document.getElementById(id);
const api = window.annoymous;
let S = null;          // last state from the browser core
let panel = null;      // null | profiles | shields | connection | extensions | cookies | menu
let toastTimer;
const busy = new Set();
let jar = null;        // cookies of the active profile, by site, without their values
let jarKey = '';
const openSites = new Set();
const form = { name: '', color: 'sky', ephemeral: false, proxy: null };

// ---- helpers -------------------------------------------------------------------

const icon = (name) => s('svg', { 'aria-hidden': 'true' }, s('use', { href: `#i-${name}` }));

// The logo. The mask shows whether your IP is hidden: on, half there, or pushed up.
function blob(color, mask = 'on') {
  return s('svg', { class: 'blob', viewBox: '0 0 120 120', 'data-color': color, 'data-mask': mask, 'aria-hidden': 'true' },
    s('g', { class: 'shape' },
      s('path', { class: 'body', d: 'M61 8c21-1 38 9 45 27 6 15 1 26 3 41 2 18-9 34-27 36-11 1-17-5-28-4-14 1-29 1-38-12C7 83 13 70 11 55 9 38 15 24 29 15c9-6 20-7 32-7Z' }),
      s('path', { class: 'shine', d: 'M33 24c7-6 17-8 25-7 3 0 3 4 0 4-9 1-16 3-22 8-3 2-6-2-3-5Z' }),
      s('path', { class: 'ink mask', d: 'M12 51c14-9 31-11 49-10 17 0 33 3 47 9 2 7 1 12 1 19-9 9-23 11-33 5-6-4-9-8-15-8s-9 5-15 9c-11 7-25 5-34-3 0-7 1-14 0-21Z' }),
      s('ellipse', { class: 'white', cx: 39, cy: 59, rx: 9.5, ry: 10.5 }), s('ellipse', { class: 'white', cx: 82, cy: 59, rx: 9.5, ry: 10.5 }),
      s('g', { class: 'pupils' }, s('circle', { class: 'ink', cx: 40, cy: 60, r: 5 }), s('circle', { class: 'ink', cx: 83, cy: 60, r: 5 })),
      s('path', { class: 'smile', d: 'M51 88c6 5 14 5 20 0' })));
}

async function run(name, arg, key) {
  if (key) { if (busy.has(key)) return; busy.add(key); render(); }
  const r = await api.send(name, arg);
  if (key) { busy.delete(key); render(); }
  if (!r.ok) toast(r.error);
  return r.ok;
}
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; layout(); }, 5000);
  layout();
}

// Rebuilds a region only when its data changed, and keeps focus and cursor position.
const keys = new Map();
function region(el, key, build) {
  const k = JSON.stringify(key);
  if (keys.get(el) === k) return;
  keys.set(el, k);
  const f = el.contains(document.activeElement) ? document.activeElement : null;
  const at = f?.type === 'text' ? [f.selectionStart, f.selectionEnd] : null;
  const top = el.scrollTop;
  el.replaceChildren(...[build()].flat().filter(Boolean));
  el.scrollTop = top;
  if (f?.id) { const n = $(f.id); if (n) { if (f.value !== undefined && f.type === 'text') n.value = f.value; n.focus(); if (at) n.setSelectionRange(...at); } }
}

// ---- wording for the connection ----------------------------------------------------

const me = () => S.profiles.find((p) => p.id === S.active);
function connection() {
  const { mode } = me();
  const { state, progress, ip, countryName, error } = S.net;
  if (busy.has('ip') && mode === 'tor') return { cls: 'busy', mask: 'wait', chip: 'Changing IP', title: 'Changing masks', sub: 'Building a new Tor circuit for this profile.' };
  if (state === 'failed') return { cls: 'failed', mask: 'wait', chip: 'Offline', title: 'Not connected', sub: `${error || 'The connection failed.'} Nothing has been sent.` };
  if (state === 'starting') return { cls: 'busy', mask: 'wait', chip: mode === 'tor' ? `Hiding ${progress || 0}%` : 'Connecting', title: 'Putting the mask on', sub: mode === 'tor' ? `Setting up anonymity, ${progress || 0}%. Pages wait until this is done.` : mode === 'proxy' ? 'Connecting to your proxy.' : 'Starting.' };
  if (mode === 'direct') return { cls: 'exposed', mask: 'off', chip: 'Not anonymous', title: 'Your mask is off', sub: 'Full speed. Websites can see your real IP address.' };
  const place = countryName || (ip ? 'an unknown place' : '');
  return { cls: '', mask: 'on', chip: place ? (countryName || 'Hidden') : 'Hidden', title: place ? `Websites think you are in ${/^(United|Netherlands|Czech)/.test(place) ? 'the ' : ''}${place}` : 'Your IP is hidden', sub: ip ? `They see ${ip.address}, not your address.` : mode === 'tor' ? 'Connected through Tor.' : 'Connected through your proxy.' };
}

// ---- rendering ------------------------------------------------------------------------

function render() {
  if (!S) return;
  const p = me();
  const t = S.tab;
  const c = connection();
  document.body.dataset.color = p.color;

  region($('profile'), [p.name, p.color, c.mask], () => [blob(p.color, c.mask), h('span', {}, p.name)]);
  $('profile').classList.toggle('on', panel === 'profiles');
  region($('tabs'), [S.tabs, t?.id], () => S.tabs.map((x) => h('div', {
    className: `tab ${x.split ? 'split' : ''}`, role: 'tab', tabIndex: 0, title: x.title, 'aria-selected': String(x.id === t?.id),
    onmousedown: (e) => { if (e.button === 0 && !e.target.closest('button')) run('selectTab', x.id); if (e.button === 1) { e.preventDefault(); run('closeTab', x.id); } },
    onkeydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) run('selectTab', x.id); },
  }, x.loading ? h('i', { className: 'spin' }) : x.favicon ? h('img', { src: x.favicon, alt: '' }) : null, x.audible ? icon('sound') : null,
  h('span', { className: 'title' }, x.title), h('button', { className: 'icon', 'aria-label': `Close ${x.title}`, onclick: () => run('closeTab', x.id) }, icon('close')))));

  $('back').disabled = !t?.back;
  $('forward').disabled = !t?.forward;
  region($('reload'), !!t?.loading, () => icon(t?.loading ? 'close' : 'reload'));
  $('reload').disabled = !t || t.home;
  $('reload').setAttribute('aria-label', t?.loading ? 'Stop' : 'Reload');
  address(t);
  $('star').classList.toggle('on', !!t?.bookmarked);
  $('star').hidden = !t || !!t.page || t.home || !!t.error || t.waiting;
  const adsOff = !p.adblock || (t?.site && !t.shields);
  $('shields').lastElementChild.textContent = adsOff ? 'Off' : String(t?.blocked || 0);
  $('shields').className = `chip ${adsOff ? 'off' : ''} ${panel === 'shields' ? 'on' : ''}`;
  $('shields').title = !p.adblock ? 'Ad blocking is off' : adsOff ? 'Ad blocking is off for this site' : 'Ads and trackers blocked on this page';
  $('net').lastElementChild.textContent = c.chip;
  $('net').className = `chip ${c.cls} ${panel === 'connection' ? 'on' : ''}`;
  $('net').title = c.sub;
  $('menu').classList.toggle('on', panel === 'menu');
  $('cookies').classList.toggle('on', panel === 'cookies');
  $('puzzle').classList.toggle('on', panel === 'extensions');
  region($('actions'), S.extensions, () => S.extensions.filter((e) => e.button).slice(0, 8).map((e) => h('button', {
    className: 'action', title: e.title, 'aria-label': e.name,
    onclick: (ev) => { const { x, y, width, height } = ev.currentTarget.getBoundingClientRect(); run('extensionButton', { id: e.id, x, y, width, height }); },
  }, e.icon ? h('img', { src: e.icon, alt: '' }) : e.name[0], e.badge && h('span', { className: 'badge' }, e.badge))));

  const offer = t?.store && !t.error && !t.waiting;
  $('store').hidden = !offer;
  if (offer) {
    region($('store'), [t.store, p.name, S.extensionsWork, S.extensions.some((e) => e.id === t.store), busy.has('install')], () => {
      if (!S.extensionsWork) return h('p', {}, `${p.name} forgets everything on close, so it cannot hold extensions. Switch to another profile to add this one.`);
      if (S.extensions.some((e) => e.id === t.store)) return h('p', {}, `This extension is installed in ${p.name}.`);
      return [h('p', {}, `Add this extension to ${p.name}?`), h('button', { className: 'btn main', disabled: busy.has('install'), onclick: () => install(t.store) }, busy.has('install') ? 'Adding…' : 'Add extension')];
    });
  }

  $('ask').hidden = !S.ask;
  if (S.ask) {
    const what = S.ask.types.map((x) => ({ video: 'camera', audio: 'microphone' })[x] || x).join(' and ') || 'camera or microphone';
    region($('ask'), S.ask, () => [h('p', {}, h('b', {}, S.ask.site), ` wants to use your ${what}.`),
      h('button', { className: 'btn', onclick: () => run('answer', { id: S.ask.id, allow: false }) }, 'Block'),
      h('button', { className: 'btn', onclick: () => run('answer', { id: S.ask.id, allow: true }) }, 'Allow this time')]);
  }
  $('find-count').textContent = t?.found && $('find-text').value ? (t.found.of ? `${t.found.at} of ${t.found.of}` : 'No matches') : '';

  panes(t, c);
  $('panel').hidden = !panel;
  $('panel').classList.toggle('wide', panel === 'connection');
  if (panel === 'cookies') loadJar();
  if (panel) region($('panel'), panelKey(c), () => PANELS[panel](c));
  if (panel === 'connection') map.show();
  layout();
}

function address(t) {
  const input = $('address');
  let url = null;
  try { url = new URL(t.url); } catch { /* start page */ }
  $('warn').hidden = !(url?.protocol === 'http:' && !url.hostname.endsWith('.onion') && !t.error);
  $('address-form').classList.toggle('plain', !!url);
  if (document.activeElement !== input || input.dataset.tab !== String(t?.id)) input.value = t?.url || '';
  input.dataset.tab = String(t?.id);
  region($('address-view'), [t?.url, t?.site], () => {
    if (!url) return [];
    if (t.page) return h('b', {}, t.page);
    const i = t.site && url.host.includes(t.site) ? url.host.lastIndexOf(t.site) : 0;
    return [url.host.slice(0, i), h('b', {}, url.host.slice(i)), url.pathname === '/' && !url.search ? '' : url.pathname + url.search].map((x) => (typeof x === 'string' ? document.createTextNode(x) : x));
  });
}

const PROBLEMS = {
  http: ['This site has no secure version', 'Anyone between you and the site, including the Tor exit, could read or change this page. Only continue if you are not typing anything private.'],
  certificate: ['This connection is not safe', 'The site could not prove who it is. Someone may be intercepting the connection, so the page was not loaded.'],
  network: ['This page did not load', 'The site did not answer. Check the address, or get a new IP in case the site blocks this one.'],
  crash: ['This page crashed', 'Reload it to try again. Your other tabs are fine.'],
};

function panes(t, c) {
  const two = S.split;
  $('pane-1').hidden = $('divider').hidden = !two;
  $('pane-0').style.flex = two ? `0 0 calc((100% - 8px) * ${two.ratio})` : '';
  for (const i of [0, 1]) {
    const x = two ? two.tabs[i] : i ? null : t;
    $(`pane-${i}`).dataset.tab = x?.id ?? '';
    $(`pane-${i}`).classList.toggle('active', !!two && x.id === t.id);
    content($(`pane-${i}`), x, c);
  }
  $('split').classList.toggle('on', !!two);
  $('split').title = `${two ? 'Close split view' : 'Split view'} (Ctrl+Shift+E)`;
}

// The blob on a start page or an offline page starts the game. Security warnings keep a plain blob.
const playable = (t) => (t.error ? /network|crash/.test(t.error.kind) : t.home);
const player = (t, mask) => h('button', { className: 'play', title: 'Play (Space)', 'aria-label': 'Play the blob game', onclick: () => play(t) }, blob(me().color, mask));
const play = (t) => game.start({ tab: t.id, color: me().color, best: S.best, save: (n) => run('gameBest', n), left: () => { if (S) render(); } });

function content(el, t, c) {
  if (!t) return;
  if (game.tab === t.id && !playable(t) && !t.waiting) game.leave();
  if (game.tab === t.id && playable(t)) return region(el, ['game', t.id], () => game.el);
  if (t.error) {
    const [title, text] = PROBLEMS[t.error.kind];
    return region(el, ['error', t.error, t.id, me().color], () => h('div', { className: 'home' }, playable(t) ? player(t, 'wait') : blob(me().color, 'wait'), h('h1', {}, title), h('p', { className: 'sub' }, text),
      h('p', { className: 'sub' }, `${t.error.desc}${t.error.code ? ` (${t.error.code})` : ''}`),
      h('div', { className: 'actions' }, h('button', { className: 'btn main', onclick: () => run('reload') }, 'Try again'),
        t.error.kind === 'http' && h('button', { className: 'btn', onclick: () => run('allowHttp') }, 'Continue without security'))));
  }
  if (!t.home && !t.waiting) return region(el, 'page', () => []);
  const free = S.split && t.home ? S.tabs.filter((x) => !x.split && !x.empty) : [];
  region(el, ['home', t.id, t.waiting, free.map((x) => [x.id, x.title, x.favicon]), c, S.bookmarks, me().color, me().mode, S.net.state, busy.has('ip')], () => h('div', { className: 'home' },
    t.home ? player(t, c.mask) : blob(me().color, c.mask), h('h1', {}, c.title), h('p', { className: 'sub' }, c.sub),
    h('div', { className: 'actions' },
      S.net.state === 'failed' ? h('button', { className: 'btn main', onclick: () => run('retry') }, 'Try again')
        : me().mode === 'tor' && S.net.state === 'ready' ? h('button', { className: 'btn', disabled: busy.has('ip'), onclick: () => run('newIp', null, 'ip') }, 'New IP')
          : me().mode === 'direct' ? h('button', { className: 'btn main', disabled: busy.has('mode'), onclick: () => run('toggleAnonymity', null, 'mode') }, 'Turn on anonymity') : null),
    h('form', { onsubmit: (e) => { e.preventDefault(); run('go', e.target.firstElementChild.value); } },
      h('input', { id: `home-search-${t.id}`, type: 'text', spellcheck: false, autocomplete: 'off', placeholder: `Search ${S.searchEngines[S.search]} or enter address`, 'aria-label': 'Search or enter address' })),
    free.length > 0 && [h('p', { className: 'pick' }, 'Or show an open tab here'), h('div', { className: 'marks' }, free.map((x) => h('button', { className: 'mark', title: x.title, onclick: () => run('splitWith', x.id) }, x.favicon ? h('img', { src: x.favicon, alt: '' }) : h('i'), h('span', {}, x.title))))],
    h('div', { className: 'marks' }, S.bookmarks.map((b) => h('button', { className: 'mark', title: b.url, onclick: () => run('go', b.url) }, b.icon ? h('img', { src: b.icon, alt: '' }) : h('i'), h('span', {}, b.title || b.url))))));
}

// ---- side panels --------------------------------------------------------------------------

const MODES = { tor: 'Anonymous', proxy: 'Anonymous through your proxy', direct: 'Not anonymous' };
function panelKey(c) {
  const b = [...busy];
  if (panel === 'profiles') return [panel, S.profiles, S.active, S.colors, form.color];
  if (panel === 'connection') return [panel, c, me().mode, me().proxy, S.country, !!form.proxy, S.net.state, S.net.ip, b];
  if (panel === 'shields') return [panel, S.tab?.site, S.tab?.shields, S.tab?.blocked, S.listsDate, me().adblock, b];
  if (panel === 'extensions') return [panel, S.extensions, S.extensionsWork, S.active, b];
  if (panel === 'cookies') return [panel, jar, S.active, S.tab?.site, form.cookie, form.move, S.profiles.map((x) => [x.id, x.name]), [...openSites], b];
  return [panel, S.search, S.downloads, S.tab?.zoom, !!S.split, !!S.tab?.tools];
}
const choice = (on, label, small, onclick) => h('button', { className: 'choice', role: 'radio', 'aria-checked': String(on), onclick }, h('i'), h('span', {}, label), small && h('small', {}, small));

const toggleRow = (label, small, on, onclick, disabled) => h('div', { className: 'setting' }, h('span', {}, h('b', {}, label), h('small', {}, small)),
  h('button', { className: 'switch', role: 'switch', 'aria-checked': String(on), 'aria-label': label, disabled, onclick }));
async function install(link) {
  if (busy.has('install')) return false;
  busy.add('install'); render();
  const r = await api.send('installExtension', link);
  busy.delete('install'); render();
  if (!r.ok) toast(r.error); else if (r.value) toast(`${r.value} was added.`);
  return r.ok && r.value;
}

// ---- map -------------------------------------------------------------------------------
// Drawn from a file inside the app. No map service ever learns what is being looked at.
const map = (() => {
  const { width: W, height: H, places } = window.WORLD;
  const byCode = new Map(places.filter((p) => p[0]).map((p) => [p[0], p])) /* disputed areas have no code */;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const land = new Map();
  const pin = s('g', { class: 'pin' });
  const svg = s('svg', { role: 'img' });
  let view = { x: W / 2, y: H / 2, w: W }; // centre and width
  let shown = null; let frame; let drag = null; let moved = false;
  for (const [code, , , d] of places) if (d) { const el = s('path', { class: 'land', d, 'data-code': code }); if (code) land.set(code, el); svg.append(el); }
  svg.append(pin);

  function draw() {
    const box = svg.getBoundingClientRect();
    const ratio = box.height && box.width ? box.height / box.width : 1 / 1.6;
    const vh = view.w * ratio;
    svg.setAttribute('viewBox', `${view.x - view.w / 2} ${view.y - vh / 2} ${view.w} ${vh}`);
    if (pin.at) pin.setAttribute('transform', `translate(${pin.at[1]} ${pin.at[2]}) scale(${(view.w / (box.width || 460)) * 0.36})`); // same size at any zoom
  }
  const clamp = (v) => { const w = Math.min(W, Math.max(60, v.w)); return { w, x: Math.min(W, Math.max(0, w === W ? W / 2 : v.x)), y: Math.min(H, Math.max(0, w === W ? H / 2 : v.y)) }; };
  function go(to, instant) {
    cancelAnimationFrame(frame);
    const from = view; const end = clamp(to); const t0 = performance.now();
    if (instant || calm.matches) { view = end; return draw(); }
    const step = (now) => {
      const t = Math.min(1, Math.max(0, (now - t0) / 600)); const e = 1 - (1 - t) ** 3;
      view = { x: from.x + (end.x - from.x) * e, y: from.y + (end.y - from.y) * e, w: from.w * (end.w / from.w) ** e };
      draw();
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = svg.getBoundingClientRect(); const w = Math.min(W, Math.max(60, view.w * (e.deltaY > 0 ? 1.2 : 1 / 1.2)));
    const fx = (e.clientX - r.x) / r.width - 0.5; const fy = ((e.clientY - r.y) / r.height - 0.5) * (r.height / r.width);
    go({ w, x: view.x + fx * (view.w - w), y: view.y + fy * (view.w - w) }, true);
  }, { passive: false });
  svg.addEventListener('pointerdown', (e) => { if (e.button === 0) { drag = { x: e.clientX, y: e.clientY, view }; moved = false; } });
  window.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x; const dy = e.clientY - drag.y;
    if (Math.hypot(dx, dy) > 4) moved = true;
    const k = drag.view.w / svg.getBoundingClientRect().width;
    if (moved) go({ w: drag.view.w, x: drag.view.x - dx * k, y: drag.view.y - dy * k }, true);
  });
  window.addEventListener('pointerup', () => { drag = null; });
  svg.addEventListener('click', (e) => { const code = e.target.dataset?.code; if (!moved && code && e.target.classList.contains('can') && !busy.has('ip')) pickCountry(code); });
  const tool = (name, label, fn) => h('button', { className: 'icon', title: label, 'aria-label': label, onclick: fn }, icon(name));
  const el = h('div', { className: 'map' }, svg, h('div', { className: 'tools' },
    tool('plus', 'Zoom in', () => go({ ...view, w: view.w / 1.7 })), tool('minus', 'Zoom out', () => go({ ...view, w: view.w * 1.7 })), tool('globe', 'Whole world', () => go({ x: W / 2, y: H / 2, w: W }))));
  new ResizeObserver(draw).observe(el);

  function show() {
    const { mode, color } = me();
    const here = S.net.state === 'ready' && !(busy.has('ip') && mode === 'tor') ? S.net.ip?.country || '' : '';
    const goal = mode === 'proxy' ? '' : S.country;
    const key = [here, goal, mode, color].join();
    if (key === shown) return;
    const first = shown === null;
    shown = key;
    for (const [code, p] of land) p.setAttribute('class', `land${mode !== 'proxy' && Object.hasOwn(S.countries, code) ? ' can' : ''}${code === goal ? ' goal' : ''}${code === here ? ` here${mode === 'direct' ? ' real' : ''}` : ''}`);
    if (goal && land.has(goal)) svg.insertBefore(land.get(goal), pin); // its outline goes on top
    pin.at = byCode.get(here) || null;
    const mini = blob(color, mode === 'direct' ? 'off' : 'on');
    mini.setAttribute('width', 120); mini.setAttribute('height', 120);
    pin.replaceChildren(...(pin.at ? [s('circle', { class: 'dot', r: 13 }), s('g', { transform: 'translate(-60 -138)' }, mini)] : []));
    svg.setAttribute('aria-label', here ? `World map. Websites see you in ${S.net.countryName}.` : 'World map');
    const target = pin.at || byCode.get(goal);
    go(target ? { x: target[1], y: target[2] - 8, w: 260 } : { x: W / 2, y: H / 2, w: W }, first);
  }
  return { el, show };
})();
const pickCountry = (code) => run('setCountry', code, 'ip');

// ---- cookies ---------------------------------------------------------------------------
async function loadJar() {
  const key = `${S.active} ${S.cookieChanges}`;
  if (key === jarKey) return;
  if (!jarKey.startsWith(`${S.active} `)) { jar = null; openSites.clear(); }
  jarKey = key;
  const r = await api.send('cookies');
  if (jarKey !== key) return; // something newer is on its way
  jar = r.ok ? r.value : [];
  render();
}
// Choosing the profile that gets a site's cookies ('' means every site).
function mover(name) {
  const others = S.profiles.filter((x) => x.id !== S.active);
  if (form.move !== name) return null;
  if (!others.length) return h('div', { className: 'mover' }, h('p', {}, 'Create a second profile first.'));
  const go = async (keep) => {
    const r = await api.send('moveCookies', { site: name, to: $('move-to').value, keep });
    if (!r.ok) return toast(r.error);
    if (!r.value) return;
    const { done, total, to } = r.value;
    form.move = null; render();
    toast(`${done === total ? done : `${done} of ${total}`} ${total === 1 ? 'cookie' : 'cookies'} ${keep ? 'copied' : 'moved'} to ${to}.`);
  };
  return h('div', { className: 'mover' }, h('form', { onsubmit: (e) => { e.preventDefault(); go(false); } },
    h('select', { id: 'move-to', 'aria-label': 'Profile that gets the cookies' }, others.map((x) => h('option', { value: x.id }, x.name))),
    h('div', { className: 'two' }, h('button', { className: 'btn main' }, 'Move'), h('button', { className: 'btn', type: 'button', onclick: () => go(true) }, 'Copy'))));
}
const moveButton = (name, label) => h('button', { className: 'icon', title: label, 'aria-label': label, onclick: () => { form.move = form.move === name ? null : name; render(); } }, icon('move'));
async function importCookies() {
  const r = await api.send('importCookies');
  if (!r.ok) return toast(r.error);
  if (r.value) toast(`${r.value.done} of ${r.value.total} cookies are now in ${me().name}.`);
}
const day = (ms) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

const PANELS = {
  cookies: () => {
    const q = (form.cookie || '').trim().toLowerCase();
    const now = S.tab?.site;
    const list = (jar || []).filter((x) => !q || x.site.includes(q) || x.cookies.some((k) => k.name.toLowerCase().includes(q))).sort((a, b) => (b.site === now) - (a.site === now));
    return [
      h('h2', {}, 'Cookies'),
      h('p', {}, `Saved by websites in ${me().name}. Deleting a login cookie signs you out of that site.`),
      jar?.length || q ? h('form', { onsubmit: (e) => e.preventDefault() }, h('input', { id: 'cookie-find', type: 'text', spellcheck: false, placeholder: 'Find a site or cookie', 'aria-label': 'Find a site or cookie', value: form.cookie || '', oninput: (e) => { form.cookie = e.target.value; render(); } })) : null,
      !jar ? null : !list.length ? h('p', { className: 'strong' }, q ? 'Nothing matches.' : 'No cookies here.') : h('div', { className: 'choices' }, list.map((x) => {
        const open = openSites.has(x.site);
        return h('div', { className: 'site' },
          h('div', { className: 'row' },
            h('button', { className: 'grow', id: `site-${x.site}`, 'aria-expanded': String(open), onclick: () => { if (!openSites.delete(x.site)) openSites.add(x.site); render(); } },
              h('b', {}, x.site), h('small', {}, `${x.cookies.length} ${x.cookies.length === 1 ? 'cookie' : 'cookies'}${x.site === now ? ', open now' : ''}`)),
            moveButton(x.site, `Move ${x.site} to another profile`),
            h('button', { className: 'icon', title: 'Delete everything from this site', 'aria-label': `Delete everything from ${x.site}`, onclick: async () => { const r = await api.send('deleteSite', x.site); if (!r.ok) toast(r.error); else if (r.value) toast(`Deleted everything from ${x.site}.`); } }, icon('trash'))),
          mover(x.site),
          open && h('div', { className: 'cookies' }, x.cookies.map((k) => h('div', { className: 'row' },
            h('span', { className: 'grow' }, h('b', { title: k.name }, k.name || '(no name)'), h('small', {}, `${k.domain.replace(/^\./, '')}${k.path === '/' ? '' : k.path}, ${k.expires ? `until ${day(k.expires)}` : 'until you close the browser'}`)),
            h('button', { className: 'icon', title: 'Delete this cookie', 'aria-label': `Delete ${k.name} from ${x.site}`, onclick: () => run('deleteCookie', { name: k.name, domain: k.domain, path: k.path }) }, icon('trash'))))));
      })),
      jar?.length > 0 && [h('h3', {}, 'Move all to another profile'), form.move === '' ? mover('') : h('button', { className: 'btn', onclick: () => { form.move = ''; render(); } }, 'Choose profile')],
      h('h3', {}, 'Bring in from another browser'),
      h('p', {}, 'Export the cookies there as a cookies.txt or JSON file, then choose that file here.'),
      h('button', { className: 'btn', onclick: importCookies }, 'Choose file'),
      jar?.length > 0 && h('h3', {}, 'Good to know'),
      jar?.length > 0 && h('p', {}, 'Open pages can save new cookies right away. What a cookie contains is never shown, because a login cookie works like a password.'),
    ].flat();
  },

  profiles: () => [
    h('h2', {}, 'Profiles'),
    h('p', {}, 'Each profile has its own cookies, logins and IP. Sites cannot see one from another.'),
    h('div', { className: 'choices' }, S.profiles.map((p) => h('div', { className: `row pick ${p.id === S.active ? 'on' : ''}` },
      blob(p.color, p.mode === 'direct' ? 'off' : 'on'),
      h('button', { className: 'grow', onclick: () => run('switchProfile', p.id) }, h('b', {}, p.name),
        h('small', {}, [MODES[p.mode], p.ephemeral && 'forgets on close', p.tabs && `${p.tabs} open`].filter(Boolean).join(', '))),
      S.profiles.length > 1 && h('button', { className: 'icon', title: 'Delete profile', 'aria-label': `Delete ${p.name}`, onclick: () => run('deleteProfile', p.id) }, icon('trash'))))),
    h('h3', {}, 'New profile'),
    h('form', { onsubmit: async (e) => {
      e.preventDefault();
      if (await run('addProfile', { name: $('p-name').value, color: form.color, ephemeral: $('p-ghost').checked })) { $('p-name').value = ''; $('p-ghost').checked = false; }
    } },
    h('input', { id: 'p-name', type: 'text', maxLength: 40, placeholder: 'Name, like YouTube', 'aria-label': 'Profile name', value: form.name, oninput: (e) => { form.name = e.target.value; } }),
    h('div', { className: 'swatches', role: 'radiogroup', 'aria-label': 'Colour' }, S.colors.map((x) => h('button', { type: 'button', role: 'radio', id: `sw-${x}`, 'data-color': x, 'aria-checked': String(form.color === x), 'aria-label': x, onclick: () => { form.color = x; render(); } }))),
    h('label', { className: 'check' }, h('input', { id: 'p-ghost', type: 'checkbox', checked: form.ephemeral, onchange: (e) => { form.ephemeral = e.target.checked; } }), h('span', {}, 'Forget everything on close', h('small', {}, 'Cookies and logins stay in memory only. No extensions.'))),
    h('button', { className: 'btn main' }, 'Create profile')),
  ],

  connection: (c) => {
    const p = me();
    const f = form.proxy;
    const working = busy.has('ip');
    return [
      h('h2', {}, 'Anonymity'),
      toggleRow('Hide my IP', p.mode === 'direct' ? 'Off. Full speed.' : 'On for this profile.', p.mode !== 'direct', () => { form.proxy = null; run('toggleAnonymity', null, 'mode'); }, busy.has('mode')),
      map.el,
      h('p', { className: 'strong' }, p.mode !== 'direct' ? `${c.title}. ${c.sub}` : S.net.ip ? `Websites see your real IP address, in ${S.net.countryName || 'an unknown place'}.` : c.sub),
      S.net.ip && h('p', {}, 'The map shows the country, not an exact spot.'),
      p.mode === 'tor' && S.net.state === 'ready' && h('button', { className: 'btn main', disabled: working, onclick: () => run('newIp', null, 'ip') }, working ? 'Changing…' : 'New IP'),
      S.net.state === 'failed' && h('button', { className: 'btn main', onclick: () => run('retry') }, 'Try again'),
      p.mode === 'direct' && S.net.state === 'ready' && !S.net.ip && h('button', { className: 'btn', disabled: busy.has('look'), onclick: () => run('checkIp', null, 'look') }, busy.has('look') ? 'Looking…' : 'Show where I am seen now'),
      p.mode !== 'proxy' && [h('h3', {}, p.mode === 'direct' ? 'When it is on, appear in' : 'Appear in'),
        h('select', { id: 'country', disabled: working, 'aria-label': 'Country', onchange: (e) => pickCountry(e.target.value) }, Object.entries(S.countries).map(([k, v]) => h('option', { value: k, selected: k === S.country }, v))),
        h('p', {}, 'You can also click a lighter country on the map. "Anywhere" is the most private.')],
      p.mode !== 'direct' && h('p', {}, 'Sites you are signed in to still know who you are. For a clean start, use a profile that forgets everything.'),
      h('h3', {}, 'How to hide it'),
      h('div', { className: 'choices', role: 'radiogroup' },
        choice(p.mode === 'tor' && !f, 'Free network (Tor)', 'Most private. Slower, and some sites ask for extra checks.', () => { form.proxy = null; run('setMode', { mode: 'tor' }, 'mode'); }),
        choice(p.mode === 'proxy' || !!f, 'My own proxy', 'Usually faster. Use a server from a VPN or proxy service you trust.', () => { form.proxy = { scheme: 'socks5', host: '', port: '', user: '', ...p.proxy }; render(); })),
      f && h('form', { onsubmit: async (e) => {
        e.preventDefault();
        const proxy = { scheme: $('x-scheme').value, host: $('x-host').value.trim(), port: Number($('x-port').value), user: $('x-user').value, pass: $('x-pass').value };
        if (await run('setMode', { mode: 'proxy', proxy })) { form.proxy = null; render(); }
      } },
      h('select', { id: 'x-scheme', 'aria-label': 'Proxy type' }, [['socks5', 'SOCKS5'], ['https', 'HTTPS'], ['http', 'HTTP']].map(([k, v]) => h('option', { value: k, selected: k === f.scheme }, v))),
      h('div', { className: 'two' }, h('input', { id: 'x-host', type: 'text', placeholder: 'Server', 'aria-label': 'Server', value: f.host }), h('input', { id: 'x-port', type: 'text', placeholder: 'Port', 'aria-label': 'Port', value: String(f.port) })),
      h('input', { id: 'x-user', type: 'text', placeholder: 'Username (optional)', 'aria-label': 'Username', value: f.user }),
      h('input', { id: 'x-pass', type: 'password', placeholder: f.hasPass ? 'Password saved' : 'Password (optional)', 'aria-label': 'Password' }),
      h('button', { className: 'btn main' }, 'Connect')),
    ].flat();
  },

  shields: () => {
    const t = S.tab;
    return [
      h('h2', {}, 'Ad blocker'),
      toggleRow('Block ads and trackers', me().adblock ? `On in ${me().name}.` : `Off in ${me().name}.`, me().adblock, () => run('setAdblock', !me().adblock)),
      me().adblock && h('div', { className: 'big' }, String(t?.blocked || 0)),
      me().adblock && h('p', {}, 'blocked on this page'),
      me().adblock && t?.site && !t.page ? [h('h3', {}, t.site),
        h('p', {}, t.shields ? 'Blocking ads, trackers and third-party cookies. If the site looks broken, turn this off.' : 'Ads, trackers and third-party cookies are allowed on this site.'),
        h('button', { className: `btn ${t.shields ? '' : 'main'}`, onclick: () => run('toggleShields') }, t.shields ? 'Turn off for this site' : 'Turn on for this site')] : [],
      h('h3', {}, 'Filter lists'),
      h('p', {}, S.listsDate ? `Updated ${new Date(S.listsDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}. They refresh every week.` : 'Using the lists that came with the app. They refresh every week.'),
      h('button', { className: 'btn', disabled: busy.has('lists'), onclick: async () => { if (await run('updateShields', null, 'lists')) toast('Filter lists updated.'); } }, busy.has('lists') ? 'Updating…' : 'Update now'),
    ].flat();
  },

  extensions: () => [
    h('h2', {}, 'Extensions'),
    !S.extensionsWork ? h('p', {}, `${me().name} forgets everything on close, so it cannot hold extensions. Switch to another profile to use them.`) : [
      h('p', {}, S.extensions.length ? `Installed in ${me().name} only.` : 'Open the Chrome Web Store, pick an extension, then press "Add extension" at the top.'),
      h('div', { className: 'choices' }, S.extensions.map((e) => h('div', { className: 'row' }, e.icon ? h('img', { src: e.icon, alt: '' }) : icon('puzzle'),
        h('span', { className: 'grow' }, h('b', { title: e.name }, e.name), h('small', {}, e.error ? `Not working: ${e.error}` : `Version ${e.version}`)),
        e.options && h('button', { className: 'btn', onclick: () => run('extensionOptions', e.id) }, 'Options'),
        h('button', { className: 'icon', title: 'Remove', 'aria-label': `Remove ${e.name}`, onclick: () => run('removeExtension', e.id) }, icon('trash')),
        h('button', { className: 'switch', role: 'switch', 'aria-checked': String(e.enabled), 'aria-label': `${e.name} on`, onclick: () => run('setExtension', { id: e.id, on: !e.enabled }) })))),
      h('div', { className: 'stack' },
        h('button', { className: 'btn main', onclick: () => run('openStore') }, 'Open Chrome Web Store'),
        S.extensions.length > 0 && h('button', { className: 'btn', disabled: busy.has('update'), onclick: async () => { if (await run('updateExtensions', null, 'update')) toast('Extensions are up to date.'); } }, busy.has('update') ? 'Checking…' : 'Check for updates')),
      h('h3', {}, 'Add from a link'),
      h('form', { onsubmit: async (e) => { e.preventDefault(); if (await install($('ext-link').value)) $('ext-link').value = ''; } },
        h('input', { id: 'ext-link', type: 'text', placeholder: 'Chrome Web Store link', 'aria-label': 'Chrome Web Store link' }),
        h('button', { className: 'btn', disabled: busy.has('install') }, busy.has('install') ? 'Adding…' : 'Add')),
      h('h3', {}, 'For developers'),
      h('button', { className: 'btn', onclick: () => run('installFolder') }, 'Load from a folder'),
    ],
  ].flat(),

  menu: () => [
    h('h2', {}, 'Menu'),
    h('div', { className: 'choices' },
      h('button', { className: 'btn menu-row', onclick: () => run('toggleSplit') }, S.split ? 'Close split view' : 'Split view', h('small', {}, 'Ctrl+Shift+E')),
      h('button', { className: 'btn menu-row', onclick: () => run('toggleTools') }, S.tab?.tools ? 'Close developer tools' : 'Developer tools', h('small', {}, 'Ctrl+Shift+I')),
      h('button', { className: 'btn menu-row', onclick: () => run('burn') }, 'Clear this profile’s data', h('small', {}, 'Ctrl+Shift+Del'))),
    h('h3', {}, 'Zoom'),
    h('div', { className: 'row' }, h('button', { className: 'btn', 'aria-label': 'Zoom out', onclick: () => run('zoom', -1) }, '−'), h('span', {}, `${S.tab?.zoom || 100}%`), h('button', { className: 'btn', 'aria-label': 'Zoom in', onclick: () => run('zoom', 1) }, '+')),
    h('h3', {}, 'Search with'),
    h('div', { className: 'choices', role: 'radiogroup' }, Object.entries(S.searchEngines).map(([k, v]) => choice(S.search === k, v, null, () => run('setSearch', k)))),
    h('h3', {}, 'Downloads'),
    S.downloads.length ? S.downloads.map((d) => h('div', { className: 'row' }, h('span', { className: 'grow' }, h('b', { title: d.name }, d.name), h('small', {}, d.state === 'progressing' ? `${d.percent}%` : d.state === 'completed' ? 'Finished' : 'Stopped')),
      d.state === 'completed' ? h('button', { className: 'btn', onclick: () => run('showDownload', d.id) }, 'Show') : d.state === 'progressing' ? h('button', { className: 'btn', onclick: () => run('cancelDownload', d.id) }, 'Cancel') : null))
      : h('p', {}, 'Nothing downloaded since you opened the browser. The list is never saved.'),
  ].flat(),
};

// Tells the core where the web page may be drawn. Notices push the page down instead of being hidden behind it.
let last = '';
function layout() {
  const toastRoom = $('toast').hidden ? 0 : $('toast').offsetHeight + 14;
  const r = $('content').getBoundingClientRect();
  const area = { x: r.x, y: r.y + toastRoom, width: r.width, height: r.height - toastRoom };
  const k = JSON.stringify(area);
  if (k !== last) { last = k; api.send('area', area); }
}
new ResizeObserver(layout).observe($('content'));

// ---- events -------------------------------------------------------------------------------

const toggle = (name) => { panel = panel === name ? null : name; form.move = null; if (name !== 'connection' || !panel) form.proxy = null; render(); if (panel === 'cookies' && S.tab?.site) { openSites.add(S.tab.site); render(); } if (panel === 'connection' && S.net.state === 'ready' && me().mode !== 'direct') api.send('checkIp'); };
$('profile').onclick = () => toggle('profiles');
$('shields').onclick = () => toggle('shields');
$('net').onclick = () => toggle('connection');
$('split').onclick = () => run('toggleSplit');
for (const i of [0, 1]) $(`pane-${i}`).addEventListener('pointerdown', () => { const id = Number($(`pane-${i}`).dataset.tab); if (S.split && id !== S.tab.id) run('selectTab', id); }, true);
{
  const bar = $('divider');
  const move = (e) => { const r = $('content').getBoundingClientRect(); run('splitRatio', (e.clientX - r.x - 4) / (r.width - 8)); };
  bar.onpointerdown = (e) => { bar.setPointerCapture(e.pointerId); bar.onpointermove = move; };
  bar.onpointerup = bar.onlostpointercapture = () => { bar.onpointermove = null; };
  bar.onkeydown = (e) => { const by = { ArrowLeft: -0.05, ArrowRight: 0.05 }[e.key]; if (by) run('splitRatio', S.split.ratio + by); };
  bar.ondblclick = () => run('splitRatio', 0.5);
}
$('puzzle').onclick = () => toggle('extensions');
$('cookies').onclick = () => toggle('cookies');
$('menu').onclick = () => toggle('menu');
$('new-tab').onclick = () => run('newTab');
$('back').onclick = () => run('back');
$('forward').onclick = () => run('forward');
$('reload').onclick = () => run(S.tab?.loading ? 'stop' : 'reload');
$('star').onclick = () => run('bookmark');
$('address-form').onsubmit = (e) => { e.preventDefault(); const v = $('address').value; $('address').blur(); run('go', v); };
$('address').onfocus = () => $('address').select();
$('address').onkeydown = (e) => { if (e.key === 'Escape') { $('address').value = S.tab?.url || ''; $('address').blur(); } };
$('address').onblur = () => render();
const find = (next, back) => run('find', { text: $('find-text').value, next, back });
const closeFind = () => { $('find').hidden = true; run('find', { text: '' }); layout(); };
$('find-text').oninput = () => find(false);
$('find').onsubmit = (e) => e.preventDefault();
$('find-text').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); find(true, e.shiftKey); } if (e.key === 'Escape') closeFind(); };
$('find-close').onclick = closeFind;
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && panel && !e.target.closest('#address-form, #find')) { panel = null; render(); } });
document.addEventListener('keydown', (e) => {
  if (e.repeat || e.target !== document.body) return;
  if (game.el.isConnected && /^(Space|Escape)$/.test(e.code)) { e.preventDefault(); return e.code === 'Space' ? game.press() : game.leave(); } // paused, so the game has no focus
  if (e.code !== 'Space') return;
  const start = document.querySelector('.pane.active .play') || (!S.split && document.querySelector('.play'));
  if (start) { e.preventDefault(); start.click(); }
});
document.addEventListener('mousemove', (e) => {
  const eyes = document.querySelector('.home .pupils');
  if (!eyes) return;
  const r = eyes.getBoundingClientRect();
  const dx = e.clientX - r.x - r.width / 2; const dy = e.clientY - r.y - r.height / 2;
  const d = Math.hypot(dx, dy) || 1; const m = Math.min(4, d / 40);
  eyes.style.transform = `translate(${(dx / d) * m}px, ${(dy / d) * m}px)`;
});

api.onState((state) => { S = state; render(); });
api.onFocus((what) => {
  if (what.toast) toast(what.toast);
  if (what === 'address') { $('address').focus(); $('address').select(); }
  if (what === 'find') { $('find').hidden = false; layout(); $('find-text').focus(); $('find-text').select(); }
  if (what === 'profiles') toggle('profiles');
});
run('ready');
