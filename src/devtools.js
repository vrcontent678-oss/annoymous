'use strict';
// Developer tools with their own interface (src/ui/devtools.*). Chromium's tools are not used, only the
// engine's inspection commands, and of those only the ones listed here.
const path = require('node:path');
const { WebContentsView } = require('electron');
const cookies = require('./cookies');
const { UI_ORIGIN } = require('./config');
const { site, isWeb } = require('./urls');

const ENABLE = ['DOM.enable', 'CSS.enable', 'Overlay.enable', 'Runtime.enable', 'Log.enable', 'Network.enable', 'DOMStorage.enable'];
const ALLOWED = new Set([
  ...'getDocument requestChildNodes pushNodesByBackendIdsToFrontend getNodeForLocation getBoxModel getOuterHTML setOuterHTML setAttributesAsText removeAttribute setNodeValue removeNode setInspectedNode performSearch getSearchResults discardSearchResults'.split(' ').map((x) => `DOM.${x}`),
  ...'getMatchedStylesForNode getComputedStyleForNode setStyleTexts'.split(' ').map((x) => `CSS.${x}`),
  ...'highlightNode hideHighlight setInspectMode'.split(' ').map((x) => `Overlay.${x}`),
  ...'evaluate getProperties releaseObjectGroup'.split(' ').map((x) => `Runtime.${x}`),
  'Network.getResponseBody', 'Network.getRequestPostData',
  ...'getDOMStorageItems setDOMStorageItem removeDOMStorageItem clear'.split(' ').map((x) => `DOMStorage.${x}`),
]);
const AUTO = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true };

class DevTools {
  constructor(browser, tab, at) {
    Object.assign(this, { browser, tab, at, page: tab.view.webContents });
    this.view = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'tools-preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } });
    this.view.setBackgroundColor('#182c2a');
    this.view.setBorderRadius(10);
    this.view.setVisible(false);
    browser.win.contentView.addChildView(this.view);
    const wc = this.view.webContents;
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('focus', () => browser.activateHalf(tab));
    wc.on('input-event', (_e, i) => { if (i.type === 'mouseDown') browser.activateHalf(tab); });
    wc.loadURL(`${UI_ORIGIN}/devtools.html`);
    wc.focus();
    this.onNavigate = (d) => { if (d.isMainFrame && !d.isSameDocument) this.send('app.navigating', {}); };
    this.onNavigated = () => this.send('app.navigated', { url: this.page.getURL() });
    this.page.on('did-start-navigation', this.onNavigate);
    this.page.on('did-navigate', this.onNavigated);
    this.page.on('did-navigate-in-page', this.onNavigated);
    this.onMessage = (_e, method, params, sessionId) => {
      if (method === 'Target.attachedToTarget') this.enable(params.sessionId, ['Runtime.enable', 'Log.enable', 'Network.enable']);
      this.send(method, params, sessionId);
    };
    this.onDetach = () => this.close();
  }

  send(...a) { if (!this.closed) this.view.webContents.send('tools', ...a); }

  async enable(sessionId, list) {
    for (const m of list) await this.page.debugger.sendCommand(m, m === 'Network.enable' ? { maxTotalBufferSize: 50e6, maxResourceBufferSize: 10e6 } : {}, sessionId).catch(() => {}); // workers lack some of these
    await this.page.debugger.sendCommand('Target.setAutoAttach', AUTO, sessionId).catch(() => {});
  }

  // Splits a tab's rectangle into page and tools, and returns the page's part.
  place({ x, y, width, height }) {
    const { toolsLayout: l } = this.browser;
    this.dock = l.dock === 'right' && width >= 720 ? 'right' : 'bottom'; // no room at the side in a narrow split
    this.rect = { width, height };
    const size = Math.round((this.dock === 'right' ? width : height) * l[this.dock]);
    const page = this.dock === 'right' ? { x, y, width: width - size, height } : { x, y, width, height: height - size };
    this.view.setBounds(this.dock === 'right' ? { x: x + width - size, y, width: size, height } : { x, y: y + height - size, width, height: size });
    if (this.dock !== this.told) { this.told = this.dock; this.send('app.dock', { dock: this.dock }); }
    return page;
  }

  inspectAt(at) { this.at = null; this.send('app.inspect', this.point(at)); this.view.webContents.focus(); }
  point({ x, y }) { const z = this.page.getZoomFactor(); return { x: Math.round(x / z), y: Math.round(y / z) }; }

  async command(method, params = {}, sessionId) {
    try {
      const own = Object.hasOwn(OWN, method) && OWN[method];
      if (!own && !ALLOWED.has(method)) throw new Error('Not allowed');
      return { ok: true, value: own ? await own.call(this, params) : await this.page.debugger.sendCommand(method, params, sessionId || undefined) }; // '' means the page itself
    } catch (err) { return { ok: false, error: err.message }; }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    const { browser, tab, page, view } = this;
    tab.tools = null;
    if (!page.isDestroyed()) {
      page.off('did-start-navigation', this.onNavigate); page.off('did-navigate', this.onNavigated); page.off('did-navigate-in-page', this.onNavigated);
      page.debugger.off('message', this.onMessage); page.debugger.off('detach', this.onDetach);
      try { page.debugger.detach(); } catch { /* already gone */ }
    }
    if (browser.closed) return;
    browser.win.contentView.removeChildView(view);
    view.webContents.close();
    if (tab.view && browser.current() === tab && !page.isDestroyed()) page.focus();
    browser.push();
    browser.layout();
  }
}

const OWN = {
  async 'app.start'() {
    this.page.debugger.on('message', this.onMessage);
    this.page.debugger.on('detach', this.onDetach);
    if (!this.page.debugger.isAttached()) this.page.debugger.attach('1.3');
    await this.enable(undefined, ENABLE);
    const at = this.at && this.point(this.at);
    this.at = null;
    return { url: this.page.getURL(), dock: this.dock, at };
  },
  'app.close'() { this.close(); },
  'app.reload'() { this.page.reload(); },
  'app.dock'({ dock }) { if (['right', 'bottom'].includes(dock)) { this.browser.toolsLayout.dock = dock; this.browser.layout(); } },
  // The tools' edge was dragged by this many pixels.
  'app.resize'({ by }) {
    if (!Number.isFinite(by)) return;
    const l = this.browser.toolsLayout;
    const full = this.dock === 'right' ? this.rect.width : this.rect.height;
    l[this.dock] = Math.min(0.8, Math.max(0.2, l[this.dock] - by / full));
    this.browser.layout();
  },
  // Names only, as in the Cookies panel.
  async 'app.cookies'() {
    const s = isWeb(this.page.getURL()) && site(this.page.getURL());
    return (await cookies.list(this.page.session)).find((x) => x.site === s)?.cookies || [];
  },
  'app.deleteCookie'({ name, domain, path: p }) { return cookies.remove(this.page.session, { name: String(name), domain: String(domain), path: String(p) }); },
};

module.exports = { DevTools };
