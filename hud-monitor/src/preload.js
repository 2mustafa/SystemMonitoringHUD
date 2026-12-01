'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hud', {
  onStats: (fn) => ipcRenderer.on('stats', (_e, m) => fn(m)),
  onSettings: (fn) => ipcRenderer.on('settings', (_e, s) => fn(s)),
  openMenu: () => ipcRenderer.send('open-menu'),
  openSettings: (tab) => ipcRenderer.send('open-settings', typeof tab === 'string' ? tab : undefined),
  ackHealth: (key) => ipcRenderer.send('health-ack', typeof key === 'string' ? key : 'all'),
  endTask: (t) => ipcRenderer.invoke('proc-kill', t && typeof t === 'object' ? { pid: Number(t.pid) || undefined, name: typeof t.name === 'string' ? t.name : '', group: !!t.group } : null),
  setMode: (mode) => ipcRenderer.send('set-mode', mode === 'window' ? 'window' : 'fullscreen'),
  minimize: () => ipcRenderer.send('minimize')
});
