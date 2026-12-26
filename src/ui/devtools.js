'use strict';
const $ = (id) => document.getElementById(id);
const icon = (name) => s('svg', { 'aria-hidden': 'true' }, s('use', { href: `#i-${name}` }));
const cut = (t, n = 2000) => { const x = String(t); return x.length > n ? `${x.slice(0, n)}…` : x; };
const span = (className, ...t) => h('span', { className }, ...t);
async function call(method, params, sessionId) {
  const r = await window.annoymous.send(method, params, sessionId);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}
const quiet = (...a) => call(...a).catch(() => null);

// ---- frame: tabs, docking, resizing ------------------------------------------------------

const VIEWS = { elements: 'Elements', console: 'Console', network: 'Network', storage: 'Storage' };
let view = 'elements';
let problems = 0;
function show(name) {
  view = name;
  for (const v of Object.keys(VIEWS)) $(v).hidden = v !== name;
  $('views').replaceChildren(...Object.entries(VIEWS).map(([k, v]) => h('button', { role: 'tab', id: `view-${k}`, 'aria-selected': String(k === name), onclick: () => show(k) }, v, k === 'console' && problems > 0 && h('b', { title: 'Problems' }, String(problems)))));
  if (name === 'console') { $('log').scrollTop = 1e9; $('input').focus(); }
  if (name === 'network') drawRequests();
  if (name === 'storage') drawStorage();
}
let dock = 'right';
function setDock(d) { dock = d || dock; document.body.dataset.dock = dock; }
{
  const edge = $('edge');
  let at = null;
  const pos = (e) => (dock === 'right' ? e.screenX : e.screenY);
  edge.onpointerdown = (e) => { edge.setPointerCapture(e.pointerId); at = pos(e); };
  edge.onpointermove = (e) => { if (at === null) return; const now = pos(e); if (now !== at) { quiet('app.resize', { by: now - at }); at = now; } };
  edge.onpointerup = edge.onlostpointercapture = () => { at = null; };
  edge.onkeydown = (e) => { const by = { ArrowLeft: -30, ArrowUp: -30, ArrowRight: 30, ArrowDown: 30 }[e.key]; if (by) quiet('app.resize', { by }); };
}
$('dock').onclick = () => quiet('app.dock', { dock: dock === 'right' ? 'bottom' : 'right' });
$('close').onclick = () => quiet('app.close');
$('reload').onclick = () => quiet('app.reload');

// Replaces a piece of text by a field. Enter keeps the change, Escape drops it.
function editInPlace(el, value, save) {
  let over = false;
  const input = h('input', { type: 'text', value, spellcheck: false });
  const end = async (keep) => {
    if (over) return; over = true;
    const v = input.value;
    input.replaceWith(el);
    if (keep && v !== value) await save(v).catch((e) => log({ level: 'error', parts: [e.message] }));
  };
  input.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') end(true); if (e.key === 'Escape') end(false); };
  input.onblur = () => end(true);
  el.replaceWith(input);
  input.focus(); input.select();
}

// ---- elements --------------------------------------------------------------------------------

const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;
const nodes = new Map();
let root = null;
let selected = null;
let dirty = new Set();
const kids = (n) => [...(n.shadowRoots || []), n.contentDocument, n.templateContent, ...(n.children || [])].filter(Boolean);
function adopt(n, parent) { n.parent = parent; nodes.set(n.nodeId, n); for (const k of kids(n)) adopt(k, n); return n; }
function forget(n) { nodes.delete(n.nodeId); for (const k of kids(n)) forget(k); }
function touch(n) {
  if (!n) return;
  if (!dirty.size) requestAnimationFrame(() => { const d = dirty; dirty = new Set(); for (const x of d) if (nodes.has(x.nodeId)) redraw(x); });
  dirty.add(n);
}
const lone = (n) => (n.children?.length === 1 && n.children[0].nodeType === 3 && !n.shadowRoots && n.children[0].nodeValue.length < 200 ? n.children[0] : null);

async function openDocument() {
  nodes.clear(); selected = null;
  const r = await quiet('DOM.getDocument', { depth: 3 });
  if (!r) return;
  root = adopt(r.root, null);
  root.open = true;
  const html = root.children?.find((x) => x.localName === 'html');
  if (html) { html.open = true; const body = html.children?.find((x) => x.localName === 'body'); if (body) body.open = true; }
  $('tree').replaceChildren(draw(root));
  $('styles').replaceChildren(h('p', { className: 'empty' }, 'Select an element to see its styles.'));
}
function redraw(n) { const old = n.el; if (old?.isConnected) old.replaceWith(draw(n)); }
function depth(n) { let d = -1; for (let p = n.parent; p; p = p.parent) d++; return Math.max(0, d); }

function draw(n) {
  const line = h('div', { className: `line ${n === selected ? 'sel' : ''}`, role: 'treeitem' });
  line.style.setProperty('--d', depth(n));
  line.node = n;
  line.onmouseenter = () => { if (n.nodeType === 1) quiet('Overlay.highlightNode', { nodeId: n.nodeId, highlightConfig: PAINT }); };
  line.onmousedown = (e) => { if (e.button === 0 && !e.target.closest('input, textarea')) select(n); };
  const el = h('div', {});
  n.el = el;
  if (n !== root) el.append(line);
  const only = lone(n);
  const more = !only && (kids(n).length > 0 || n.childNodeCount > 0);
  if (more) line.append(h('span', { className: 'arrow', onmousedown: (e) => { e.stopPropagation(); expand(n, !n.open); } }, n.open ? '▾' : '▸'));
  if (n.nodeType === 1) {
    const name = n.localName || n.nodeName.toLowerCase();
    line.append(span('tag', `<${name}`));
    for (let i = 0; i < (n.attributes || []).length; i += 2) {
      const [k, v] = [n.attributes[i], n.attributes[i + 1]];
      const a = h('span', { ondblclick: () => editInPlace(a, `${k}="${v.replace(/"/g, '&quot;')}"`, (text) => (text.trim() ? call('DOM.setAttributesAsText', { nodeId: n.nodeId, text, name: k }) : call('DOM.removeAttribute', { nodeId: n.nodeId, name: k }))) },
        span('attr', k), v !== '' && '="', v !== '' && span('val', cut(v, 400)), v !== '' && '"');
      line.append(' ', a);
    }
    line.append(span('tag', '>'));
    if (only) line.append(textOf(only));
    else if (more && !n.open) line.append(span('dim', '…'));
    if (!VOID.test(name) && !(more && n.open)) line.append(span('tag', `</${name}>`));
    if (/^i?frame$/.test(name) && n.frameId && !n.contentDocument) line.append(span('dim', '  page from another site'));
  } else if (n.nodeType === 3) line.append(textOf(n));
  else if (n.nodeType === 8) line.append(span('dim', `<!--${cut(n.nodeValue, 500)}-->`));
  else if (n.nodeType === 10) line.append(span('dim', `<!doctype ${n.nodeName}>`));
  else line.append(span('dim', n.shadowRootType ? `#shadow-root (${n.shadowRootType})` : n.nodeName));
  if (n.open && more) {
    el.append(...kids(n).map(draw));
    if (n.nodeType === 1) { const end = h('div', { className: 'line' }, span('tag', `</${n.localName}>`)); end.style.setProperty('--d', depth(n)); el.append(end); }
  }
  return el;
}
function textOf(n) {
  const t = h('span', { ondblclick: () => editInPlace(t, n.nodeValue, (value) => call('DOM.setNodeValue', { nodeId: n.nodeId, value })) }, cut(n.nodeValue, 1000));
  return t;
}
async function expand(n, on) {
  n.open = on;
  if (on && !n.children && n.childNodeCount) await quiet('DOM.requestChildNodes', { nodeId: n.nodeId, depth: 1 });
  redraw(n);
}
const PAINT = { showInfo: true, contentColor: { r: 127, g: 224, b: 195, a: 0.45 }, paddingColor: { r: 124, g: 196, b: 245, a: 0.4 }, marginColor: { r: 255, g: 178, b: 122, a: 0.4 }, borderColor: { r: 246, g: 200, b: 90, a: 0.5 } };

async function select(n) {
  if (!n || n === root) return;
  const old = selected;
  selected = n;
  for (const x of [old, n]) x?.el?.firstElementChild?.classList.toggle('sel', x === n);
  $('tree').focus({ preventScroll: true });
  quiet('DOM.setInspectedNode', { nodeId: n.nodeId }); // $0 in the console
  await drawStyles(n);
}
async function reveal(n) {
  for (let p = n.parent; p; p = p.parent) p.open = true;
  if (root) redraw(root);
  await select(n);
  n.el?.firstElementChild?.scrollIntoView({ block: 'center' });
}
async function revealBackend(backendNodeId) {
  const r = await quiet('DOM.pushNodesByBackendIdsToFrontend', { backendNodeIds: [backendNodeId] });
  const id = r?.nodeIds[0];
  for (let i = 0; id && i < 20 && !nodes.has(id); i++) await new Promise((ok) => setTimeout(ok, 25));
  if (nodes.has(id)) { show('elements'); await reveal(nodes.get(id)); }
}
$('tree').onmouseleave = () => quiet('Overlay.hideHighlight');
$('tree').onkeydown = (e) => {
  if (!selected || e.target !== $('tree')) return;
  const lines = [...$('tree').querySelectorAll('.line')].filter((x) => x.node);
  const i = lines.findIndex((x) => x.node === selected);
  const to = (n) => { select(n); n?.el?.firstElementChild?.scrollIntoView({ block: 'nearest' }); };
  if (e.key === 'ArrowDown') to(lines[i + 1]?.node);
  else if (e.key === 'ArrowUp') to(lines[i - 1]?.node);
  else if (e.key === 'ArrowRight') expand(selected, true);
  else if (e.key === 'ArrowLeft') { if (selected.open) expand(selected, false); else to(selected.parent); }
  else if (e.key === 'Delete') { const p = selected.parent; quiet('DOM.removeNode', { nodeId: selected.nodeId }); to(p); }
  else return;
  e.preventDefault();
};
$('edit-html').onclick = async () => {
  const n = selected;
  if (n?.nodeType !== 1 || !n.el?.isConnected) return;
  const { outerHTML } = await call('DOM.getOuterHTML', { nodeId: n.nodeId });
  const box = h('textarea', { spellcheck: false });
  box.value = outerHTML;
  const line = n.el.firstElementChild;
  const done = async (keep) => { box.onblur = null; const v = box.value; line.replaceChildren(); redraw(n); if (keep && v !== outerHTML) await quiet('DOM.setOuterHTML', { nodeId: n.nodeId, outerHTML: v }); };
  box.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Escape') done(false); if (e.key === 'Enter' && e.ctrlKey) done(true); };
  box.onblur = () => done(true);
  line.replaceChildren(box);
  box.focus();
};
let hunt = null;
$('find').onkeydown = async (e) => {
  if (e.key !== 'Enter' || !$('find').value) return;
  const q = $('find').value;
  if (hunt?.q !== q) {
    if (hunt) quiet('DOM.discardSearchResults', { searchId: hunt.searchId });
    const r = await quiet('DOM.performSearch', { query: q, includeUserAgentShadowDOM: false });
    hunt = r && { ...r, q, i: -1 };
  }
  if (!hunt?.resultCount) { $('found').textContent = 'No matches'; return; }
  hunt.i = (hunt.i + (e.shiftKey ? -1 : 1) + hunt.resultCount) % hunt.resultCount;
  $('found').textContent = `${hunt.i + 1} of ${hunt.resultCount}`;
  const r = await quiet('DOM.getSearchResults', { searchId: hunt.searchId, fromIndex: hunt.i, toIndex: hunt.i + 1 });
  const id = r?.nodeIds[0];
  for (let i = 0; id && i < 20 && !nodes.has(id); i++) await new Promise((ok) => setTimeout(ok, 25));
  if (nodes.has(id)) { await reveal(nodes.get(id)); $('find').focus(); }
};
let picking = false;
function setPick(on) { picking = on; $('pick').classList.toggle('on', on); quiet('Overlay.setInspectMode', on ? { mode: 'searchForNode', highlightConfig: PAINT } : { mode: 'none', highlightConfig: {} }); }
$('pick').onclick = () => setPick(!picking);

Object.assign(window, { on: {
  'DOM.setChildNodes': ({ parentId, nodes: list }) => { const p = nodes.get(parentId); if (!p) return; for (const c of p.children || []) forget(c); p.children = list; for (const c of list) adopt(c, p); touch(p); },
  'DOM.childNodeInserted': ({ parentNodeId, previousNodeId, node }) => {
    const p = nodes.get(parentNodeId); if (!p) return;
    p.children ||= [];
    p.children.splice(previousNodeId ? p.children.findIndex((x) => x.nodeId === previousNodeId) + 1 : 0, 0, adopt(node, p));
    p.childNodeCount = p.children.length; touch(p);
  },
  'DOM.childNodeRemoved': ({ parentNodeId, nodeId }) => { const p = nodes.get(parentNodeId); const n = nodes.get(nodeId); if (n) forget(n); if (p?.children) { p.children = p.children.filter((x) => x.nodeId !== nodeId); p.childNodeCount = p.children.length; touch(p); } },
  'DOM.childNodeCountUpdated': ({ nodeId, childNodeCount }) => { const n = nodes.get(nodeId); if (n) { n.childNodeCount = childNodeCount; touch(n); } },
  'DOM.attributeModified': ({ nodeId, name, value }) => { const n = nodes.get(nodeId); if (!n) return; n.attributes ||= []; const i = n.attributes.findIndex((x, k) => k % 2 === 0 && x === name); if (i < 0) n.attributes.push(name, value); else n.attributes[i + 1] = value; touch(n); },
  'DOM.attributeRemoved': ({ nodeId, name }) => { const n = nodes.get(nodeId); const i = n?.attributes?.findIndex((x, k) => k % 2 === 0 && x === name) ?? -1; if (i >= 0) { n.attributes.splice(i, 2); touch(n); } },
  'DOM.characterDataModified': ({ nodeId, characterData }) => { const n = nodes.get(nodeId); if (n) { n.nodeValue = characterData; touch(lone(n.parent || {}) ? n.parent : n); } },
  'DOM.shadowRootPushed': ({ hostId, root: r }) => { const p = nodes.get(hostId); if (p) { (p.shadowRoots ||= []).push(adopt(r, p)); touch(p); } },
  'DOM.documentUpdated': () => openDocument(),
  'Overlay.inspectNodeRequested': ({ backendNodeId }) => { setPick(false); revealBackend(backendNodeId); },
} });

// ---- styles ----------------------------------------------------------------------------------

let styleRun = 0;
let onlyChanged = '';
async function drawStyles(n) {
  const run = ++styleRun;
  if (n.nodeType !== 1) return $('styles').replaceChildren(h('p', { className: 'empty' }, 'Only elements have styles.'));
  const nodeId = n.nodeId;
  const [m, c, b] = await Promise.all([quiet('CSS.getMatchedStylesForNode', { nodeId }), quiet('CSS.getComputedStyleForNode', { nodeId }), quiet('DOM.getBoxModel', { nodeId })]);
  if (run !== styleRun || !m) return;
  const top = $('styles').scrollTop;
  const seen = new Map();
  const rules = [];
  const add = (label, source, style, inherited) => { if (style && (style.styleSheetId || style.cssProperties.length)) rules.push({ label, source, style, inherited }); };
  add('element.style', '', m.inlineStyle);
  const matched = (list, inherited) => { for (const { rule } of [...(list || [])].reverse()) add(rule.selectorList.text, rule.origin === 'user-agent' ? 'browser default' : rule.origin === 'injected' ? 'added by the browser' : '', rule.style, inherited); };
  matched(m.matchedCSSRules);
  for (const i of m.inherited || []) { if (i.inlineStyle?.cssText) add('style of a parent', 'inherited', i.inlineStyle, true); matched(i.matchedCSSRules, true); }
  const own = (r) => r.style.cssProperties.filter((p) => p.range || !r.style.styleSheetId);
  // The first rule that sets a property wins, unless a later one is marked important.
  for (const pass of [true, false]) for (const r of rules) for (const p of own(r)) if (!p.disabled && p.parsedOk !== false && !!p.important === pass && !seen.has(p.name)) seen.set(p.name, p);
  // One change at a time: a second one would still point at the old place in the style sheet.
  const save = async (style, texts) => {
    if ($('styles').inert) return;
    $('styles').inert = true;
    try { await setTexts(style, texts); } finally { await drawStyles(selected || n).catch(() => {}); $('styles').inert = false; } // usable again once it is up to date
  };
  const setTexts = (style, texts) => call('CSS.setStyleTexts', { edits: [{ styleSheetId: style.styleSheetId, range: style.range, text: texts.filter(Boolean).join(' ') }] });
  const closed = (t) => (/[;/]\s*$/.test(t) ? t : `${t};`);
  const ruleView = (r) => {
    const { style } = r;
    const list = own(r); // all of them, because saving writes the whole rule back
    const can = !!style.styleSheetId && !!style.range && r.source !== 'browser default';
    const texts = list.map((p) => closed(p.text ?? `${p.name}: ${p.value}`));
    return h('div', { className: 'rule code' }, h('header', {}, span('tag', cut(r.label, 300)), r.source && span('dim', r.source)),
      list.map((p, i) => {
        if (r.inherited && p.name.startsWith('--') && seen.get(p.name) !== p) return null; // noise
        const text = `${p.name}: ${p.value}${p.important && !/!important/.test(p.value) ? ' !important' : ''}`;
        const label = h('button', { className: `edit ${p.disabled || seen.get(p.name) !== p ? 'off' : ''}`, disabled: !can, onclick: () => editInPlace(label, text, (v) => save(style, texts.map((t, k) => (k === i ? v.trim() && closed(v) : t)))) }, span('attr', p.name), ': ', span('val', cut(text.slice(p.name.length + 2), 400)));
        return h('div', { className: 'decl' }, can && h('input', { type: 'checkbox', checked: !p.disabled, 'aria-label': `Use ${p.name}`, onchange: () => save(style, texts.map((t, k) => (k !== i ? t : p.disabled ? closed(t.replace(/^\/\*\s*|\s*\*\/;?$/g, '')) : `/* ${t.replace(/\*\//g, '')} */`))) }), label);
      }),
      can && h('button', { className: 'add', onclick: (e) => editInPlace(e.currentTarget, '', (v) => save(style, [...texts, v.trim() && closed(v)])) }, '+ add a style'));
  };
  const computed = (c?.computedStyle || []).filter((x) => !x.name.startsWith('--'));
  const pairs = h('div', { className: 'pairs code' });
  const fill = () => pairs.replaceChildren(...computed.filter((x) => (onlyChanged ? x.name.includes(onlyChanged) : seen.has(x.name) || /^(display|width|height|color|font-size|position)$/.test(x.name))).flatMap((x) => [h('span', {}, x.name), h('span', {}, cut(x.value, 300))]));
  fill();
  $('styles').replaceChildren(...[
    h('h3', {}, 'Styles'), rules.filter((r) => !r.inherited).map(ruleView),
    rules.some((r) => r.inherited) && [h('h3', {}, 'Inherited'), rules.filter((r) => r.inherited && own(r).length).map(ruleView)],
    b && [h('h3', {}, 'Size and spacing'), boxView(b.model)],
    h('h3', {}, 'Final values'), h('input', { type: 'text', placeholder: 'Find a property', 'aria-label': 'Find a property', value: onlyChanged, oninput: (e) => { onlyChanged = e.target.value.trim().toLowerCase(); fill(); } }), pairs,
  ].flat(3).filter(Boolean));
  $('styles').scrollTop = top;
}
function boxView(m) {
  const gap = (outer, inner) => [inner[1] - outer[1], outer[2] - inner[2], outer[5] - inner[5], inner[0] - outer[0]].map((x) => String(Math.round(x * 10) / 10));
  const wrap = (name, [t, r, b, l], inside) => h('div', { className: 'box' }, h('div', {}, `${name}  `, h('b', {}, t)), h('div', { className: 'side' }, h('b', {}, l), inside, h('b', {}, r)), h('b', {}, b));
  const w = m.content[2] - m.content[0]; const ht = m.content[5] - m.content[1];
  return wrap('margin', gap(m.margin, m.border), wrap('border', gap(m.border, m.padding), wrap('padding', gap(m.padding, m.content), h('div', { className: 'box' }, h('b', {}, `${Math.round(w * 10) / 10} × ${Math.round(ht * 10) / 10}`)))));
}

// ---- console ---------------------------------------------------------------------------------

const entries = [];
let waiting = [];
function log(e) {
  const last = entries.at(-1);
  const same = JSON.stringify([e.level, e.parts, e.src]);
  if (last && last.same === same && e.level !== 'input' && !/objectId/.test(same)) { last.count++; if (last.el) { let c = last.el.querySelector('.count'); if (!c) { c = span('count'); last.el.prepend(c); } c.textContent = String(last.count); } } else {
    Object.assign(e, { same, count: 1 });
    entries.push(e);
    if (!waiting.length) requestAnimationFrame(flush);
    waiting.push(e);
    if (entries.length > 1000) entries.shift().el?.remove();
  }
  if (e.level === 'error') { problems++; if (!$('views').querySelector('b') || problems < 1000) badge(); }
}
function badge() { const t = $('view-console'); if (!t) return; t.querySelector('b')?.remove(); if (problems) t.append(h('b', { title: 'Problems' }, String(problems))); }
function flush() {
  const box = $('log');
  const end = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  for (const e of waiting) if (entries.includes(e)) { e.el = drawEntry(e); box.append(e.el); }
  waiting = [];
  if (end) box.scrollTop = box.scrollHeight;
}
const hiddenEntry = (e) => { const q = $('log-filter').value.toLowerCase(); return ($('log-errors').checked && !/error|warning/.test(e.level)) || (!!q && !(e.el?.textContent || '').toLowerCase().includes(q)); };
function drawEntry(e) {
  e.el = h('div', { className: `entry ${e.level}` }, e.count > 1 && span('count', String(e.count)), h('div', {}, e.parts.flatMap((p, i) => [i ? ' ' : null, typeof p === 'string' ? cut(p, 10000) : value(p, e.level !== 'result')])), e.src && h('span', { className: 'src', title: e.srcFull }, e.src));
  e.el.hidden = hiddenEntry(e);
  return e.el;
}
const refilter = () => { for (const e of entries) if (e.el) e.el.hidden = hiddenEntry(e); };
$('log-filter').oninput = refilter; $('log-errors').onchange = refilter;
function clearLog() { entries.length = 0; waiting = []; problems = 0; badge(); $('log').replaceChildren(); quiet('Runtime.releaseObjectGroup', { objectGroup: 'console' }); }
$('log-clear').onclick = clearLog;

const brief = (o) => (o.type === 'string' ? `"${cut(o.value, 80)}"` : cut(o.unserializableValue ?? o.value ?? o.description ?? o.subtype ?? o.type, 80));
function previewOf(o) {
  const p = o.preview;
  if (!p || o.subtype === 'node' || o.subtype === 'error' || o.type === 'function') return cut(o.type === 'function' ? o.description.split('\n')[0] : o.description, 3000);
  const bits = [...(p.entries || []).map((e) => `${e.key ? `${brief({ ...e.key, value: e.key.description })} → ` : ''}${brief({ ...e.value, value: e.value.description })}`), ...p.properties.map((x) => { const v = x.type === 'string' ? `"${cut(x.value, 80)}"` : x.type === 'function' ? 'ƒ' : x.value || x.type; return o.subtype === 'array' && /^\d+$/.test(x.name) ? v : `${x.name}: ${v}`; })];
  const inside = `${bits.join(', ')}${p.overflow ? ', …' : ''}`;
  return o.subtype === 'array' ? `(${/\((\d+)\)/.exec(o.description)?.[1] ?? bits.length}) [${inside}]` : `${o.description === 'Object' ? '' : `${o.description} `}{${inside}}`;
}
// A value from the page. Objects open on click.
function value(o, bare) {
  if (o.type === 'string') return bare ? cut(o.value, 10000) : span('str', `"${cut(o.value, 10000)}"`);
  if (!o.objectId) return span(/number|bigint|boolean/.test(o.type) ? 'num' : 'dim', String(o.unserializableValue ?? o.value ?? o.description ?? o.type));
  const el = h('div', { className: 'obj' });
  el.append(h('button', { onclick: async () => {
    if (el.classList.toggle('open')) {
      const r = await quiet('Runtime.getProperties', { objectId: o.objectId, ownProperties: true, generatePreview: true }, o.sid);
      const rows = [...(r?.result || []), ...(r?.internalProperties || []).map((x) => ({ ...x, name: x.name.startsWith('[[') ? x.name : `[[${x.name}]]` }))].slice(0, 500);
      el.append(h('div', {}, rows.length ? rows.map((x) => h('div', {}, span('key', x.name), ': ', x.value ? value({ ...x.value, sid: o.sid }) : span('dim', x.get ? '(getter)' : 'undefined'))) : span('dim', 'Nothing inside, or the page is gone.')));
    } else el.lastElementChild.remove();
  } }, previewOf(o)));
  return el;
}
// console.log("%s is %d", ...) and friends. Colours chosen by the page are left out.
function format(args) {
  if (args[0]?.type !== 'string' || !args[0].value.includes('%')) return args;
  const rest = args.slice(1);
  const text = args[0].value.replace(/%([sdifoOc%])/g, (all, k) => { if (k === '%') return '%'; if (!rest.length) return all; const a = rest.shift(); return k === 'c' ? '' : k === 'd' || k === 'i' ? String(parseInt(a.value, 10)) : a.type === 'string' ? a.value : brief(a); });
  return [{ type: 'string', value: text }, ...rest];
}
const file = (url, line) => { if (!url) return {}; let name = url; try { const u = new URL(url); name = u.pathname.split('/').pop() || u.host; } catch { /* keep */ } return { src: `${cut(name, 60)}${line == null ? '' : `:${line + 1}`}`, srcFull: cut(url, 500) }; };
Object.assign(window.on, {
  'Runtime.consoleAPICalled': ({ type, args, stackTrace }, sid) => {
    if (type === 'clear') return clearLog();
    if (type === 'endGroup') return;
    const f = stackTrace?.callFrames[0];
    const level = type === 'error' || type === 'assert' ? 'error' : type === 'warning' ? 'warning' : 'log';
    log({ level, parts: format(args).map((a) => ({ ...a, sid })), ...file(f?.url, f?.lineNumber) });
  },
  'Runtime.exceptionThrown': ({ exceptionDetails: d }) => log({ level: 'error', parts: [d.exception?.description || `${d.text} ${d.exception ? brief(d.exception) : ''}`], ...file(d.url || d.stackTrace?.callFrames[0]?.url, d.lineNumber) }),
  'Log.entryAdded': ({ entry: e }) => log({ level: e.level === 'error' ? 'error' : e.level === 'warning' ? 'warning' : 'log', parts: [e.text], ...file(e.url, e.lineNumber) }),
});

const past = []; let back = 0;
async function evaluate(expression) {
  past.push(expression); back = past.length;
  log({ level: 'input', parts: [`› ${expression}`] });
  try {
    const r = await call('Runtime.evaluate', { expression, objectGroup: 'console', includeCommandLineAPI: true, replMode: true, generatePreview: true, userGesture: true, awaitPromise: false });
    if (r.exceptionDetails) log({ level: 'error', parts: [r.exceptionDetails.exception?.description || r.exceptionDetails.text] }); else log({ level: 'result', parts: [r.result] });
  } catch (e) { log({ level: 'error', parts: [e.message] }); }
}
$('input').onkeydown = (e) => {
  const i = $('input');
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (i.value.trim()) evaluate(i.value); i.value = ''; } else if (e.key === 'ArrowUp' && i.selectionStart === 0 && back > 0) { e.preventDefault(); i.value = past[--back]; i.setSelectionRange(0, 0); } else if (e.key === 'ArrowDown' && i.selectionStart === i.value.length && back < past.length) { e.preventDefault(); i.value = past[++back] || ''; }
};
let mayPaste = false;
const noPaste = (e) => { if (!mayPaste) { e.preventDefault(); $('paste').hidden = false; } };
$('input').onpaste = noPaste; $('input').ondrop = noPaste;
$('paste-ok').onclick = () => { mayPaste = true; $('paste').hidden = true; $('input').focus(); };

// ---- network ---------------------------------------------------------------------------------

const requests = new Map();
let chosen = null; let netDraw = 0;
const TYPES = { '': 'All', Document: 'Pages', Script: 'Scripts', Stylesheet: 'Styles', Image: 'Images', Font: 'Fonts', XHR: 'Data', Media: 'Media', WebSocket: 'Sockets', Other: 'Other' };
$('net-type').append(...Object.entries(TYPES).map(([k, v]) => h('option', { value: k }, v)));
const kind = (t) => (t === 'Fetch' ? 'XHR' : Object.hasOwn(TYPES, t) ? t : 'Other');
const req = (sid, id) => { const k = `${sid || ''} ${id}`; let r = requests.get(k); if (!r) { r = { key: k, id, sid, size: 0 }; requests.set(k, r); if (requests.size > 1000) requests.delete(requests.keys().next().value); } return r; };
const netLater = () => { if (view === 'network' && !netDraw) netDraw = requestAnimationFrame(() => { netDraw = 0; drawRequests(); }); };
Object.assign(window.on, {
  'Network.requestWillBeSent': (p, sid) => {
    let r = req(sid, p.requestId);
    if (p.redirectResponse) { const old = { ...r, key: `${r.key} ${Math.random()}`, status: p.redirectResponse.status, end: p.timestamp, answer: p.redirectResponse, moved: true }; requests.delete(r.key); requests.set(old.key, old); r = req(sid, p.requestId); }
    Object.assign(r, { url: p.request.url, method: p.request.method, type: kind(p.type), start: p.timestamp, asked: p.request, by: p.initiator });
    netLater();
  },
  'Network.requestWillBeSentExtraInfo': (p, sid) => { req(sid, p.requestId).askedFull = p.headers; },
  'Network.responseReceivedExtraInfo': (p, sid) => { req(sid, p.requestId).answerFull = p.headers; },
  'Network.responseReceived': (p, sid) => { Object.assign(req(sid, p.requestId), { answer: p.response, status: p.response.status, type: kind(p.type) }); netLater(); },
  'Network.dataReceived': (p, sid) => { req(sid, p.requestId).size += p.dataLength; },
  'Network.loadingFinished': (p, sid) => { Object.assign(req(sid, p.requestId), { end: p.timestamp, wire: p.encodedDataLength }); netLater(); },
  'Network.loadingFailed': (p, sid) => {
    // The ad blocker cancels a request or swaps it for a harmless stand-in, which a data request then refuses.
    const blocked = /BLOCKED_BY_CLIENT|UNSAFE_REDIRECT/.test(p.errorText);
    Object.assign(req(sid, p.requestId), { end: p.timestamp, failed: blocked ? 'Blocked' : p.canceled ? 'Cancelled' : p.errorText, shut: blocked || p.canceled });
    netLater();
  },
  'Network.webSocketCreated': (p, sid) => { Object.assign(req(sid, p.requestId), { url: p.url, method: 'GET', type: 'WebSocket' }); netLater(); },
  'app.navigating': () => { requests.clear(); chosen = null; $('request').hidden = true; clearLog(); netLater(); },
  'app.navigated': () => { if (view === 'storage') drawStorage(); },
  'app.dock': ({ dock: d }) => setDock(d),
  'app.inspect': (at) => inspectAt(at),
});
const bytes = (n) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n > 1000 ? `${Math.round(n / 1000)} kB` : `${n} B`);
const shortName = (u) => { try { const x = new URL(u); return x.protocol === 'data:' ? 'data:' : (x.pathname.split('/').filter(Boolean).pop() || x.host) + x.search; } catch { return u; } };
function drawRequests() {
  const q = $('net-filter').value.toLowerCase(); const type = $('net-type').value;
  const list = [...requests.values()].filter((r) => r.url && (!q || r.url.toLowerCase().includes(q)) && (!type || r.type === type));
  const box = $('requests'); const top = box.scrollTop;
  box.replaceChildren(list.length ? h('table', {}, h('thead', {}, h('tr', {}, ['Name', 'Status', 'Type', 'Size', 'Time'].map((x) => h('th', {}, x)))), h('tbody', {}, list.map((r) => h('tr', {
    className: `${r === chosen ? 'sel' : ''} ${r.shut ? 'shut' : r.failed || r.status >= 400 ? 'bad' : ''}`, title: cut(r.url, 500), onclick: () => { chosen = r; drawRequests(); drawRequest(r); },
  }, [cut(shortName(r.url), 200), r.failed || r.status || '…', TYPES[r.type], r.answer?.fromDiskCache ? 'cache' : r.end && !r.failed ? bytes(r.wire || r.size) : '', r.end && r.start ? `${Math.max(0, Math.round((r.end - r.start) * 1000))} ms` : ''].map((x) => h('td', {}, String(x))))))) : h('p', { className: 'empty' }, requests.size ? 'Nothing matches.' : 'Reload the page to record its requests.'));
  box.scrollTop = top;
}
$('net-filter').oninput = drawRequests; $('net-type').onchange = drawRequests;
$('net-clear').onclick = () => { requests.clear(); chosen = null; $('request').hidden = true; drawRequests(); };
const SECRET = /^(cookie|set-cookie|authorization|proxy-authorization|x-csrf-token|x-xsrf-token)$/i;
const headerList = (o) => h('div', { className: 'pairs code' }, Object.entries(o || {}).flatMap(([k, v]) => [h('span', {}, k), SECRET.test(k) ? h('button', { className: 'mask', title: 'Works like a password. Do not share it.', onclick: (e) => e.currentTarget.replaceWith(h('span', {}, cut(v, 5000))) }, 'Hidden, click to show') : h('span', {}, cut(v, 5000))]));
async function drawRequest(r) {
  const body = h('div', {});
  $('request').hidden = false;
  $('request').replaceChildren(...[h('h3', {}, cut(r.url, 1000)), h('button', { className: 'icon', 'aria-label': 'Close details', onclick: () => { chosen = null; $('request').hidden = true; drawRequests(); } }, icon('close')),
    h('div', { className: 'pairs code' }, [['Method', r.method], ['Status', r.failed || `${r.status || 'waiting'} ${r.answer?.statusText || ''}`], ['Kind', r.answer?.mimeType], ['Protocol', r.answer?.protocol], ['Secured with', r.answer?.securityDetails && `${r.answer.securityDetails.protocol}, ${r.answer.securityDetails.issuer}`]].filter(([, v]) => v).flatMap(([k, v]) => [h('span', {}, k), h('span', {}, v)])),
    r.failed === 'Blocked' && h('p', {}, 'Stopped by the ad blocker or a security rule of this browser.'),
    r.asked?.hasPostData && [h('h3', {}, 'Sent data'), h('pre', { className: 'code', id: 'sent' }, cut(r.asked.postData ?? '', 100000))],
    r.answer && [h('h3', {}, 'Answer'), body, h('h3', {}, 'Answer headers'), headerList(r.answerFull || r.answer.headers)],
    h('h3', {}, 'Request headers'), headerList(r.askedFull || r.asked?.headers)].flat(2).filter(Boolean));
  $('request').scrollTop = 0;
  if (r.asked?.hasPostData && r.asked.postData === undefined) { const p = await quiet('Network.getRequestPostData', { requestId: r.id }, r.sid); if (p && r === chosen) $('sent').textContent = cut(p.postData, 100000); }
  if (!r.answer || r.moved) return;
  const b = await quiet('Network.getResponseBody', { requestId: r.id }, r.sid);
  if (r !== chosen) return;
  const mime = r.answer.mimeType || '';
  if (!b) return body.append(h('p', { className: 'dim' }, 'No longer available. Reload the page to record it again.'));
  if (/^image\/[\w.+-]+$/.test(mime)) { let data = b.body; if (!b.base64Encoded) data = btoa(String.fromCharCode(...new TextEncoder().encode(b.body.slice(0, 60000)))); return body.append(h('img', { src: `data:${mime};base64,${data}`, alt: '' })); }
  if (b.base64Encoded) return body.append(h('p', { className: 'dim' }, `Binary data, ${bytes(Math.round(b.body.length * 0.75))}.`));
  let text = b.body;
  if (/json/.test(mime) && text.length < 1e6) try { text = JSON.stringify(JSON.parse(text), null, 2); } catch { /* as it is */ }
  body.append(h('pre', { className: 'code' }, cut(text, 200000) || '(empty)'));
}

// ---- storage ---------------------------------------------------------------------------------

let storeRun = 0; let storeSoon;
async function drawStorage() {
  const run = ++storeRun;
  const where = await quiet('Runtime.evaluate', { expression: 'location.origin', returnByValue: true });
  const origin = where?.result.value;
  const lists = await Promise.all([true, false].map(async (isLocalStorage) => { const storageId = { securityOrigin: origin, isLocalStorage }; return { storageId, entries: (await quiet('DOMStorage.getDOMStorageItems', { storageId }))?.entries || [] }; }));
  const jar = (await quiet('app.cookies')) || [];
  if (run !== storeRun || $('storage').querySelector('input')) return;
  const bin = (label, fn) => h('button', { className: 'icon', title: 'Delete', 'aria-label': label, onclick: async () => { await fn().catch((e) => log({ level: 'error', parts: [e.message] })); drawStorage(); } }, icon('trash'));
  const block = ({ storageId, entries: list }, title, note) => [h('h3', {}, title), h('p', { className: 'dim' }, note), ...(list.length ? list.map(([key, v]) => {
    const text = h('button', { title: 'Click to change', onclick: () => editInPlace(text, v, async (value) => { await call('DOMStorage.setDOMStorageItem', { storageId, key, value }); drawStorage(); }) }, cut(v, 500) || '(empty)');
    return h('div', { className: 'item code' }, h('span', {}, cut(key, 300)), text, bin(`Delete ${key}`, () => call('DOMStorage.removeDOMStorageItem', { storageId, key })));
  }) : [h('p', {}, 'Nothing saved.')])];
  $('storage').replaceChildren(...block(lists[0], 'Local storage', 'Stays until it is deleted.'), ...block(lists[1], 'Session storage', 'Gone when the tab closes.'),
    h('h3', {}, 'Cookies of this site'), h('p', { className: 'dim' }, 'Contents stay hidden, because a login cookie works like a password.'),
    ...(jar.length ? jar.map((c) => h('div', { className: 'item code' }, h('span', {}, cut(c.name, 300)), h('span', {}, `${c.domain}${c.path}`), bin(`Delete ${c.name}`, () => call('app.deleteCookie', c)))) : [h('p', {}, 'None.')]));
}
for (const e of ['Added', 'Removed', 'Updated', 'sCleared']) window.on[`DOMStorage.domStorageItem${e}`] = () => { if (view === 'storage') { clearTimeout(storeSoon); storeSoon = setTimeout(drawStorage, 150); } };

// ---- start -----------------------------------------------------------------------------------

async function inspectAt(at) { const r = await quiet('DOM.getNodeForLocation', { ...at, includeUserAgentShadowDOM: false }); if (r) revealBackend(r.backendNodeId); }
window.annoymous.onEvent((method, params, sid) => {
  // Frames from other sites report here too. Their structure is not shown, only their messages and requests.
  if (sid && /^(DOM|Overlay|CSS)\./.test(method)) return;
  if (Object.hasOwn(window.on, method)) window.on[method](params, sid);
});
(async () => {
  setDock();
  show('elements');
  const { dock: d, at } = await call('app.start');
  setDock(d);
  await openDocument();
  if (at) inspectAt(at); else $('tree').focus();
})();
