'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('annoymous', {
  send: (name, arg) => ipcRenderer.invoke('ui', String(name), arg),
  onState: (fn) => ipcRenderer.on('state', (_e, s) => fn(s)),
  onFocus: (fn) => ipcRenderer.on('focus', (_e, what) => fn(what)),
});
