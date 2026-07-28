const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('focusguard', {
  startSession: (goal, mode) => ipcRenderer.invoke('session:start', { goal, mode }),
  endSession: () => ipcRenderer.invoke('session:end'),
  onClassification: (callback) => {
    ipcRenderer.on('classification:result', (event, data) => callback(data));
  },
  exitCheckQuestion: (payload) => ipcRenderer.invoke('session:exitCheckQuestion', payload),
  exitCheckGrade: (payload) => ipcRenderer.invoke('session:exitCheckGrade', payload),
  analyzeSession: (payload) => ipcRenderer.invoke('session:analyze', payload),
  getSessionHistory: (limit) => ipcRenderer.invoke('session:history', { limit }),
  fetchHeatmap: (days) => ipcRenderer.invoke('session:heatmap', { days }),

  // NEW: wired to main.js's close interception. Call onRequestExitCheck
  // in your renderer startup code to render the ReflectiveExit UI when
  // the X button is clicked mid-session; call confirmClose() once that
  // flow finishes (submitted or skipped) to actually let the app close.
  onRequestExitCheck: (callback) => ipcRenderer.on('app:requestExitCheck', () => callback()),
  confirmClose: () => ipcRenderer.send('app:confirmClose'),
});
