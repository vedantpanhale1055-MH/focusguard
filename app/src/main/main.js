const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { startWatching, stopWatching } = require('./windowWatcher');
const { registerIpcHandlers } = require('./ipcHandlers');

let mainWindow;

// FIX: track session state here so the window's close event knows
// whether to intercept the close (X button) and trigger the
// Reflective Exit flow instead of just closing immediately.
let sessionActive = false;
let allowClose = false; // set true only after the exit check is confirmed

// Unconditional startup log — writes immediately on every launch,
// independent of any session logic. Used to confirm the packaged app
// is actually running this build of the code.
try {
  const startupLogPath = path.join(app.getPath('userData'), 'startup.log');
  fs.appendFileSync(
    startupLogPath,
    `[${new Date().toISOString()}] App started. userData path: ${app.getPath('userData')}\n`
  );
} catch (err) {
  // If even this fails, there's nothing else we can do to surface it
  // from inside the packaged app.
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 900,
    height: 650,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // FIX: this is the actual close interception. Previously there was
  // no 'close' listener at all, so clicking X always closed the app
  // immediately with no Reflective Exit Check, even mid-session.
  mainWindow.on('close', (e) => {
    if (sessionActive && !allowClose) {
      e.preventDefault();
      mainWindow.webContents.send('app:requestExitCheck');
    }
  });
}

app.whenReady().then(() => {
  createWindow();

  registerIpcHandlers(ipcMain, () => mainWindow, {
    onSessionStart: () => {
      sessionActive = true;
      allowClose = false;
    },
    onSessionEnd: () => {
      sessionActive = false;
    },
  });

  // Renderer calls this once the Reflective Exit flow (question +
  // answer, or user explicitly skips/confirms) has finished — only
  // then do we actually let the window close.
  ipcMain.on('app:confirmClose', () => {
    sessionActive = false;
    allowClose = true;
    if (mainWindow) mainWindow.close();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  stopWatching();
  if (process.platform !== 'darwin') app.quit();
});
