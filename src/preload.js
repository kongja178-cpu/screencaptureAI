'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = ['settings:get', 'settings:save', 'key:delete', 'models:list', 'capture', 'attach', 'ask', 'stop', 'clear', 'history:list', 'history:open', 'history:delete', 'history:clear'];
const EVENTS = ['hotkey', 'delta', 'tool', 'failed', 'external'];

contextBridge.exposeInMainWorld('api', {
  invoke: (channel, arg) => CHANNELS.includes(channel) ? ipcRenderer.invoke(channel, arg) : Promise.resolve({ error: 'forbidden' }),
  on: (event, fn) => { if (EVENTS.includes(event)) ipcRenderer.on(event, (_e, data) => fn(data)); },
});
