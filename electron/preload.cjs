const { contextBridge, ipcRenderer } = require('electron');

const todoFocusHandlers = new Set();
const beforeCloseHandlers = new Set();
const quickCaptureHandlers = new Set();
let queuedTodoFocus = null;
const sharedBeforeCloseListener = (_event, requestId) => {
  for (const handler of [...beforeCloseHandlers]) handler(requestId);
};
const sharedQuickCaptureListener = (_event, text) => {
  for (const handler of [...quickCaptureHandlers]) handler(text);
};
// Notification clicks may arrive while React is still mounting after cold start.
ipcRenderer.on('todo:focus', (_event, value) => {
  if (!value || !['life', 'work'].includes(value.space) || typeof value.id !== 'string') return;
  const focus = { space: value.space, id: value.id };
  if (!todoFocusHandlers.size) queuedTodoFocus = focus;
  else for (const handler of todoFocusHandlers) handler(focus);
});

contextBridge.exposeInMainWorld('electronAPI', {
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  onBeforeClose: handler => {
    if (typeof handler !== 'function') throw new TypeError('退出保存处理器无效');
    const wasEmpty = beforeCloseHandlers.size === 0;
    beforeCloseHandlers.add(handler);
    if (wasEmpty) {
      ipcRenderer.on('window:prepareClose', sharedBeforeCloseListener);
      void ipcRenderer.invoke('window:closeGuardReady', true).catch(() => {});
    }
    return () => {
      if (!beforeCloseHandlers.delete(handler)) return;
      if (beforeCloseHandlers.size === 0) {
        ipcRenderer.removeListener('window:prepareClose', sharedBeforeCloseListener);
        void ipcRenderer.invoke('window:closeGuardReady', false).catch(() => {});
      }
    };
  },
  confirmClose: (success, requestId) => ipcRenderer.invoke('window:closePrepared', { success, requestId }),
  resizeWindow: (size) => ipcRenderer.invoke('window:resize', size),
  setAlwaysOnTop: (flag) => ipcRenderer.invoke('window:setAlwaysOnTop', flag),
  setCompact: (flag) => ipcRenderer.invoke('window:setCompact', flag),
  storeRequest: command => ipcRenderer.invoke('store:request', command),
  todoRequest: command => ipcRenderer.invoke('todo:request', command),
  onTodoFocus: handler => {
    if (typeof handler !== 'function') throw new TypeError('待办定位处理器无效');
    todoFocusHandlers.add(handler);
    if (queuedTodoFocus) { const focus = queuedTodoFocus; queuedTodoFocus = null; handler(focus); }
    return () => todoFocusHandlers.delete(handler);
  },
  exportDataBackup: () => ipcRenderer.invoke('store:export'),
  importDataBackup: () => ipcRenderer.invoke('store:import'),
  saveBinaryFile: (suggestedName, mimeType, dataOrBase64, isBase64 = true) =>
    ipcRenderer.invoke('store:saveDocument', { suggestedName, mimeType, data: dataOrBase64, isBase64: isBase64 !== false }),
  saveTextFile: (suggestedName, content) =>
    ipcRenderer.invoke('store:saveDocument', { suggestedName, mimeType: 'text/plain', data: content, isBase64: false }),
  modelStatus: () => ipcRenderer.invoke('model:status'),
  saveModelConnection: (connection) => ipcRenderer.invoke('model:save', connection),
  clearModelConnection: () => ipcRenderer.invoke('model:clear'),
  migrateLegacyConnection: (connection) => ipcRenderer.invoke('model:migrateLegacy', connection),
  proposeModel: (request) => ipcRenderer.invoke('model:propose', request),
  captureAgentModel: (request) => ipcRenderer.invoke('model:captureAgent', request),
  recallModel: (request) => ipcRenderer.invoke('model:recall', request),
  cancelModel: (requestId) => ipcRenderer.invoke('model:cancel', requestId),
  notifyDue: (summary) => ipcRenderer.invoke('notifications:due', summary),
  onQuickCapture: handler => {
    if (typeof handler !== 'function') throw new TypeError('快速整理处理器无效');
    const wasEmpty = quickCaptureHandlers.size === 0;
    quickCaptureHandlers.add(handler);
    if (wasEmpty) ipcRenderer.on('quick-capture:paste', sharedQuickCaptureListener);
    return () => {
      if (!quickCaptureHandlers.delete(handler)) return;
      if (quickCaptureHandlers.size === 0) {
        ipcRenderer.removeListener('quick-capture:paste', sharedQuickCaptureListener);
      }
    };
  },
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  setContentProtection: flag => ipcRenderer.invoke('window:setContentProtection', flag),
  isContentProtected: () => ipcRenderer.invoke('window:isContentProtected'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  openExternalUrl: url => ipcRenderer.invoke('update:openUrl', url),
});
