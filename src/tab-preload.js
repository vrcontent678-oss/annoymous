'use strict';
// Runs isolated from the page, before its first script, in every frame of every tab.
// It exposes nothing to websites.
const { ipcRenderer, webFrame, contextBridge } = require('electron');

// Serialised into the page. Makes common fingerprinting reads generic or slightly noisy.
function hardenPage(seed) {
  const native = (obj, key, apply) => {
    const d = obj && Object.getOwnPropertyDescriptor(obj, key);
    if (!d || !d.configurable) return;
    const slot = d.get ? 'get' : 'value';
    if (typeof d[slot] !== 'function') return;
    // A Proxy keeps name, length and toString() looking native.
    d[slot] = new Proxy(d[slot], { apply });
    Object.defineProperty(obj, key, d);
  };
  const call = Reflect.apply;
  const nav = Navigator.prototype;
  const constant = (obj, key, value) => native(obj, key, (t, self, a) => { call(t, self, a); return value; });
  constant(nav, 'hardwareConcurrency', 8);
  constant(nav, 'deviceMemory', 8);
  delete nav.getBattery;
  delete nav.connection;
  try { Object.defineProperty(nav, 'globalPrivacyControl', { get() { return true; }, configurable: true, enumerable: true }); } catch { /* already there */ }

  for (const GL of [globalThis.WebGLRenderingContext, globalThis.WebGL2RenderingContext]) {
    if (!GL) continue;
    native(GL.prototype, 'getParameter', (t, self, a) => {
      if (a[0] === 37445) return 'Google Inc. (Intel)';
      if (a[0] === 37446) return 'ANGLE (Intel, Intel(R) UHD Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)';
      return call(t, self, a);
    });
  }

  const hash = (n) => { let x = (n ^ seed) >>> 0; x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); return (x ^ (x >>> 16)) >>> 0; };
  const noise = (data) => {
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) continue;
      const h = hash(i + data[i] * 3 + data[i + 1] * 5 + data[i + 2] * 7);
      if ((h & 31) === 0) data[i + ((h >>> 5) % 3)] ^= 1;
    }
  };
  const C2D = CanvasRenderingContext2D.prototype;
  const read = C2D.getImageData;
  const put = C2D.putImageData;
  const draw = C2D.drawImage;
  const getContext = HTMLCanvasElement.prototype.getContext;
  const create = Document.prototype.createElement;
  native(C2D, 'getImageData', (t, self, a) => { const img = call(t, self, a); noise(img.data); return img; });
  const noisyCopy = (canvas) => {
    const { width, height } = canvas;
    if (!width || !height || width * height > 4e6) return canvas;
    try {
      const copy = call(create, document, ['canvas']);
      copy.width = width; copy.height = height;
      const ctx = call(getContext, copy, ['2d']);
      call(draw, ctx, [canvas, 0, 0]);
      const img = call(read, ctx, [0, 0, width, height]);
      noise(img.data);
      call(put, ctx, [img, 0, 0]);
      return copy;
    } catch { return canvas; } // cross-origin canvas: let the original call throw
  };
  native(HTMLCanvasElement.prototype, 'toDataURL', (t, self, a) => call(t, self instanceof HTMLCanvasElement ? noisyCopy(self) : self, a));
  native(HTMLCanvasElement.prototype, 'toBlob', (t, self, a) => call(t, self instanceof HTMLCanvasElement ? noisyCopy(self) : self, a));

  if (globalThis.AudioBuffer) {
    const seen = new WeakSet();
    native(AudioBuffer.prototype, 'getChannelData', (t, self, a) => {
      const out = call(t, self, a);
      if (!seen.has(out) && out.length < 2e5) {
        seen.add(out);
        const k = 1 + ((hash(1) % 1000) - 500) * 1e-8;
        for (let i = 0; i < out.length; i++) out[i] *= k;
      }
      return out;
    });
  }
}

if (/^(https?|about|blob|data):/.test(location.protocol)) {
  let init = null;
  try { init = ipcRenderer.sendSync('tab:init', location.href); } catch { /* tab is closing */ }
  if (init) {
    try { contextBridge.executeInMainWorld({ func: hardenPage, args: [init.seed] }); } catch { /* document without a window */ }
    apply(init);
    window.addEventListener('DOMContentLoaded', watch, { once: true });
  }
}

function apply({ styles, scripts }) {
  if (styles) webFrame.insertCSS(styles, { cssOrigin: 'user' });
  // Each script gets its own scope. They declare the same helper names and break each other otherwise.
  for (const s of scripts) webFrame.executeJavaScript(`(() => {${s}\n})();`).catch(() => {});
}

// Reports new class names, ids and links so matching ad containers can be hidden.
function watch() {
  const known = { classes: new Set(), ids: new Set(), hrefs: new Set() };
  let queue = new Set([document.documentElement]);
  let timer = null;
  const flush = async () => {
    timer = null;
    const fresh = { classes: [], ids: [], hrefs: [] };
    const add = (kind, v) => { if (v && typeof v === 'string' && v.length < 500 && !known[kind].has(v)) { known[kind].add(v); fresh[kind].push(v); } };
    for (const root of queue) {
      for (const el of [root, ...root.querySelectorAll('[id],[class],[href]')]) {
        add('ids', el.id);
        for (const c of el.classList) add('classes', c);
        add('hrefs', el.getAttribute('href'));
      }
    }
    queue = new Set();
    if (fresh.classes.length || fresh.ids.length || fresh.hrefs.length) {
      const r = await ipcRenderer.invoke('tab:dom', location.href, fresh).catch(() => null);
      if (r) apply(r);
    }
  };
  const schedule = () => { timer ??= setTimeout(flush, 50); };
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'attributes') queue.add(m.target);
      else for (const n of m.addedNodes) if (n.nodeType === 1) queue.add(n);
    }
    if (queue.size) schedule();
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['id', 'class', 'href'] });
  schedule();
}
