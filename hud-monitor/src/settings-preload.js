'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cfg', {
  get: () => ipcRenderer.invoke('cfg:get'),
  set: (patch) => ipcRenderer.invoke('cfg:set', patch),
  action: (name, arg) => ipcRenderer.invoke('cfg:action', name, arg),
  onUpdate: (fn) => ipcRenderer.on('cfg:update', (_e, p) => fn(p)),
  onTab: (fn) => ipcRenderer.on('cfg:tab', (_e, t) => fn(t))
});
