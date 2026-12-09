const { startWatching, stopWatching } = require('./windowWatcher');
const BACKEND_URL = 'https://backend-five-eta-84.vercel.app';

let currentSession = null; // { goal, mode, sessionId }

// Accepts optional hooks so main.js can be told when a session
// starts/ends — used to decide whether the close (X) button should be
// intercepted and routed into the Reflective Exit flow.
function registerIpcHandlers(ipcMain, getMainWindow, hooks = {}) {
  const { onSessionStart, onSessionEnd } = hooks;

  // Renderer asks to start a session
  ipcMain.handle('session:start', async (event, { goal, mode }) => {
    currentSession = { goal, mode, sessionId: null };
    if (onSessionStart) onSessionStart();

    try {
      const res = await fetch(`${BACKEND_URL}/session/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal, mode }),
      });
      const data = await res.json();
      if (data && data.session && data.session.sessionId) {
        currentSession.sessionId = data.session.sessionId;
      }
    } catch (err) {
      console.error('Failed to notify backend of session start:', err.message);
    }

    startWatching(async ({ appName, title }) => {
      await evaluateWindow(appName, title, getMainWindow);
    });

    return { started: true };
  });

  // Renderer asks to end a session
  ipcMain.handle('session:end', async () => {
    stopWatching();
    const endedSession = currentSession;
    currentSession = null;
    if (onSessionEnd) onSessionEnd();

    let focusScore = null;
    try {
      const res = await fetch(`${BACKEND_URL}/session/end`, { method: 'POST' });
      const data = await res.json();
      if (data && data.session && typeof data.session.focusScore === 'number') {
        focusScore = data.session.focusScore;
      }
    } catch (err) {
      console.error('Failed to notify backend of session end:', err.message);
    }

    return { ended: true, session: endedSession, focusScore };
  });

  // Renderer's boot check calls this to see if a session is already
  // active in the backend (e.g. left over from a crash, a force-close,
  // or a forgotten test run) before deciding whether to show the Start
  // form or a Resume/End screen.
  ipcMain.handle('session:status', async () => {
    try {
      const res = await fetch(`${BACKEND_URL}/session/current`);
      return await res.json(); // { session: {...} | null }
    } catch (err) {
      console.error('session:status fetch failed:', err.message);
      return { session: null };
    }
  });

  // Called when the user chooses "Resume Monitoring" on the Resume/End
  // screen for a session that was already active on boot. Syncs this
  // module's currentSession and (re)starts window watching, and tells
  // main.js a session is active so the close button gets intercepted
  // correctly even though session:start was never called this run.
  ipcMain.handle('session:notifyActive', async (event, session) => {
    currentSession = {
      goal: session.goal,
      mode: session.mode,
      sessionId: session.sessionId || null,
    };
    if (onSessionStart) onSessionStart();

    startWatching(async ({ appName, title }) => {
      await evaluateWindow(appName, title, getMainWindow);
    });

    return { ok: true };
  });

  // Reflective Exit Check — ask a question before ending early
  ipcMain.handle('session:exitCheckQuestion', async (event, { goal, mode, activityLog }) => {
    try {
      const res = await fetch(`${BACKEND_URL}/exit-check/question`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal, mode, activityLog }),
      });
      return await res.json();
    } catch (err) {
      console.error('Exit check question failed:', err.message);
      return { applicable: false };
    }
  });

  // Reflective Exit Check — grade the user's answer
  ipcMain.handle('session:exitCheckGrade', async (event, { question, answer, goal }) => {
    try {
      const res = await fetch(`${BACKEND_URL}/exit-check/grade`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, answer, goal }),
      });
      return await res.json();
    } catch (err) {
      console.error('Exit check grade failed:', err.message);
      return { passed: true, feedback: 'Could not verify — proceeding anyway.' };
    }
  });

  // Session-end AI analysis
  ipcMain.handle('session:analyze', async (event, { goal, mode, activityLog, focusScore }) => {
    try {
      const res = await fetch(`${BACKEND_URL}/analysis`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal, mode, activityLog, focusScore }),
      });
      return await res.json();
    } catch (err) {
      console.error('Session analysis failed:', err.message);
      return { available: false };
    }
  });

  // Past sessions list
  ipcMain.handle('session:history', async (event, { limit } = {}) => {
    try {
      const query = limit ? `?limit=${limit}` : '';
      const res = await fetch(`${BACKEND_URL}/session/history${query}`);
      return await res.json();
    } catch (err) {
      console.error('Session history fetch failed:', err.message);
      return { sessions: [] };
    }
  });

  // Productivity timeline — daily-aggregated focus history for the heatmap
  ipcMain.handle('session:heatmap', async (event, { days } = {}) => {
    try {
      const query = days ? `?days=${days}` : '';
      const res = await fetch(`${BACKEND_URL}/session/heatmap${query}`);
      return await res.json();
    } catch (err) {
      console.error('Heatmap fetch failed:', err.message);
      return { history: [] };
    }
  });
}

async function evaluateWindow(appName, title, getMainWindow) {
  if (!currentSession) return;

  const windowTitle = `${appName} - ${title}`;

  try {
    const res = await fetch(`${BACKEND_URL}/classify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        goal: currentSession.goal,
        windowTitle,
        sessionId: currentSession.sessionId,
      }),
    });

    let result = await res.json();
    if (!res.ok || typeof result.allow !== 'boolean') {
      result = { allow: true, reason: 'Classification error — allowed by default' };
    }
    const win = getMainWindow();
    if (win) {
      win.webContents.send('classification:result', {
        appName,
        title,
        allow: result.allow,
        reason: result.reason,
      });
    }
  } catch (err) {
    console.error('Failed to reach backend:', err.message);
  }
}

module.exports = { registerIpcHandlers };
