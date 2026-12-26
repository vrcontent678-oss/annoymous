'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('annoymous', {
  answer: (r) => ipcRenderer.send('dialog', r),
  onDialog: (fn) => ipcRenderer.on('dialog', (_e, d) => fn(d)),
});
