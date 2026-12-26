'use strict';
// The browser's own pop-ups, drawn above the page in a separate see-through view.
// Questions from the browser cover the whole window. Messages from a website stay inside its page,
// so a page can neither pose as the browser nor block the tabs and the address bar.
const path = require('node:path');
const { WebContentsView } = require('electron');
const { UI_ORIGIN } = require('./config');

const BAR = { color: '#10201f', symbolColor: '#dcebe6' };
const BAR_DIMMED = { color: '#0a1413', symbolColor: '#6f7d79' };
let nextId = 1;

class Dialogs {
  constructor(browser) {
    this.browser = browser;
    this.queue = [];
    this.shown = null;
    this.view = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'dialog-preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } });
    this.view.setBackgroundColor('#00000000');
    this.view.setVisible(false);
    browser.win.contentView.addChildView(this.view);
    const wc = this.view.webContents;
    wc.on('will-navigate', (e) => e.preventDefault());
    this.ready = wc.loadURL(`${UI_ORIGIN}/dialog.html`);
  }

  // True while the browser itself waits for an answer. Nothing else may happen meanwhile.
  get modal() { return !!this.shown && !this.shown.tab; }

  // Resolves to { ok, block }.
  ask(d) {
    return new Promise((done) => {
      this.queue.push({ id: nextId++, ...d, done });
      this.browser.push();
      this.layout();
    });
  }

  answer({ id, ok, block } = {}) {
    if (!this.shown || this.shown.id !== id) return;
    this.finish(this.shown, { ok: ok === true, block: block === true });
  }

  finish(d, result) {
    this.queue = this.queue.filter((x) => x !== d);
    d.done(result);
    this.layout();
  }

  dropTab(tab) { for (const d of this.queue.filter((x) => x.tab === tab)) this.finish(d, { ok: false }); }

  // Replaces the Windows boxes for alert() and confirm() on a page.
  attach(wc, tab, nameOf) {
    if (!wc.listenerCount('-run-dialog')) return;
    wc.removeAllListeners('-run-dialog');
    wc.removeAllListeners('-cancel-dialogs');
    wc.on('-run-dialog', async (info, reply) => {
      const origin = info.frame?.origin || '';
      if (tab.talk?.origin !== origin) tab.talk = { origin, count: 0 };
      const { talk } = tab;
      if (talk.blocked || !['alert', 'confirm'].includes(info.dialogType)) return reply(false, '');
      const r = await this.ask({
        tab, title: `${nameOf(origin)} says`, text: String(info.messageText).slice(0, 5000), button: 'OK', cancel: info.dialogType === 'confirm', canBlock: talk.count++ > 0,
      });
      if (r.block) talk.blocked = true;
      if (!r.gone && !wc.isDestroyed()) reply(r.ok, '');
    });
    wc.on('-cancel-dialogs', () => { for (const d of this.queue.filter((x) => x.tab === tab)) this.finish(d, { ok: false, gone: true }); });
  }

  // Shows the first pop-up that belongs on screen now. Those of hidden tabs wait for their tab.
  layout() {
    const { browser, view } = this;
    if (browser.closed) return;
    const next = this.queue.find((d) => !d.tab) || this.queue.find((d) => d.tab?.view?.getVisible()) || null;
    if (next) {
      const [width, height] = browser.win.getContentSize();
      view.setBounds(next.tab ? next.tab.view.getBounds() : { x: 0, y: 0, width, height });
      view.setBorderRadius(next.tab && !next.tab.fullscreen ? 10 : 0);
      if (browser.win.contentView.children.at(-1) !== view) browser.win.contentView.addChildView(view); // stay on top
    }
    if (next === this.shown) return;
    const before = this.shown;
    this.shown = next;
    browser.win.setTitleBarOverlay(this.modal ? BAR_DIMMED : BAR);
    view.setVisible(!!next);
    if (next) {
      const { id, title, text, button, cancel, danger, canBlock, tab } = next;
      const color = browser.store.profile(tab?.profile || browser.store.data.active)?.color;
      this.ready.then(() => { if (this.shown === next && !browser.closed) { view.webContents.send('dialog', { id, title, text, button, cancel, danger, canBlock, color, page: !!tab }); view.webContents.focus(); } });
    } else {
      view.webContents.send('dialog', null);
      if (before.tab?.view) before.tab.view.webContents.focus(); else browser.ui.webContents.focus();
    }
  }
}

module.exports = { Dialogs };
