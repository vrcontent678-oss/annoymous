'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('annoymous', {
  send: (method, params, sessionId) => ipcRenderer.invoke('tools', String(method), params, sessionId),
  onEvent: (fn) => ipcRenderer.on('tools', (_e, method, params, sessionId) => fn(method, params, sessionId)),
});
