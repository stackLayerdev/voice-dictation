const { contextBridge, ipcRenderer } = require('electron');

function sub(channel, cb, passArg = true) {
  const fn = (e, v) => (passArg ? cb(v) : cb());
  ipcRenderer.on(channel, fn);
  return () => ipcRenderer.removeListener(channel, fn);
}

contextBridge.exposeInMainWorld('voiceDict', {
  getSettings: () => ipcRenderer.sendSync('settings-get'),
  setSettings: (patch) => ipcRenderer.invoke('settings-set', patch),
  onSettingsUpdate: (cb) => sub('settings-update', cb),
  getAppStatus: () => ipcRenderer.sendSync('app-status-get'),
  onAppStatus: (cb) => sub('app-status', cb),
  getHotkeyStatus: () => ipcRenderer.sendSync('hotkey-status-get'),
  onHotkeyStatus: (cb) => sub('hotkey-status', cb),
  getHistory: () => ipcRenderer.sendSync('history-get'),
  onHistory: (cb) => sub('history-update', cb),
  clearHistory: () => ipcRenderer.send('history-clear'),
  deleteHistoryItem: (id) => ipcRenderer.send('history-delete-item', id),
  updateHistoryItem: (payload) => ipcRenderer.invoke('history-update-item', payload),
  openHistoryFile: () => ipcRenderer.send('history-open-file'),
  getHistoryPath: () => ipcRenderer.sendSync('history-get-path'),
  exportHistory: () => ipcRenderer.send('history-export'),
  importHistory: () => ipcRenderer.invoke('history-import'),
  copyText: (text) => ipcRenderer.send('copy-text', text),
  toggle: () => ipcRenderer.send('dictation-toggle'),
  openSettings: () => ipcRenderer.send('open-settings'),
  showContextMenu: () => ipcRenderer.send('pill-context-menu'),
  quit: () => ipcRenderer.send('app-quit'),
  getPillPos: () => ipcRenderer.sendSync('pill-get-pos'),
  setPillPos: (x, y) => ipcRenderer.send('pill-set-pos', { x, y }),
  onState: (cb) => sub('dictation-state', cb),
  onCaptureStart: (cb) => sub('capture-start', cb),
  onCaptureStop: (cb) => sub('capture-stop', cb, false),
  sendChunk: (samples, rate) => ipcRenderer.send('audio-chunk', { samples, rate }),
  log: (...args) => ipcRenderer.send('renderer-log', args),

  // Window Controls
  windowMinimize: () => ipcRenderer.send('window-minimize'),
  windowMaximize: () => ipcRenderer.send('window-maximize'),
  windowClose: () => ipcRenderer.send('window-close'),

  // Model Management
  getModelStatus: (modelType) => ipcRenderer.invoke('model-get-status', modelType),
  startModelDownload: (modelType) => ipcRenderer.send('model-start-download', modelType),
  cancelModelDownload: () => ipcRenderer.send('model-cancel-download'),
  onModelProgress: (cb) => sub('model-download-progress', cb),
});
