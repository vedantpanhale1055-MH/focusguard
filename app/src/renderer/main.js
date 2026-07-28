// Orchestrates the renderer UI: start screen -> live monitoring -> summary.

const appEl = document.getElementById('app');

let currentGoal = '';
let currentMode = '';
let activityLog = []; // { title, allow, reason }
let timerInterval = null;
let secondsRemaining = 0;
let sessionEndedEarly = false;
let isResumedSession = false; // true when we skip straight into a session found already active on boot

function goToStartScreen() {
  activityLog = [];
  clearTimerInterval();
  renderSessionStart(appEl, handleStart, goToHistoryScreen, goToTimelineScreen);
}

function goToHistoryScreen() {
  clearTimerInterval();
  renderSessionHistory(appEl, goToStartScreen);
}

function goToTimelineScreen() {
  clearTimerInterval();
  renderProductivityTimeline(appEl, goToStartScreen);
}

// Shown at boot if the backend already has an active session (e.g. the
// app crashed, was force-closed, or a dev/test session was never
// ended). Previously the app just showed a blank Start form regardless,
// which is what made stray sessions invisible and left them blocking
// forever until someone manually called /session/end.
function renderResumeOrEndScreen(session) {
  appEl.innerHTML = `
    <div class="card">
      <h1>FocusGuard AI</h1>
      <p class="subtitle">A session is already active</p>
      <div class="status-row">
        <span class="badge" style="background:rgba(255,255,255,0.06);color:#e6e6e6;">Goal: ${session.goal}</span>
        <span class="badge" style="background:rgba(255,255,255,0.06);color:#e6e6e6;">Mode: ${session.mode}</span>
      </div>
      <p class="subtitle">Started: ${new Date(session.startedAt).toLocaleString()}</p>
      <button class="primary" id="resume-btn">Resume Monitoring</button>
      <button class="secondary" id="end-stray-btn">End This Session</button>
    </div>
  `;

  document.getElementById('resume-btn').addEventListener('click', () => {
    resumeExistingSession(session);
  });

  document.getElementById('end-stray-btn').addEventListener('click', async () => {
    await window.focusguard.endSession();
    goToStartScreen();
  });
}

// Resumes watching for a session that was already active when the app
// started (instead of only ever supporting sessions started fresh from
// the Start form). No stored duration is available from the backend
// session object, so this resumes as an open-ended monitoring session
// (no countdown) rather than guessing a remaining time.
async function resumeExistingSession(session) {
  currentGoal = session.goal;
  currentMode = session.mode;
  activityLog = [];
  sessionEndedEarly = false;
  isResumedSession = true;

  await window.focusguard.notifyActiveSession(session);
  renderLiveScreen();
}

async function handleStart(goal, mode, durationMinutes) {
  currentGoal = goal;
  currentMode = mode;
  activityLog = [];
  sessionEndedEarly = false;
  isResumedSession = false;
  secondsRemaining = durationMinutes * 60;

  await window.focusguard.startSession(goal, mode);
  renderLiveScreen();
  startTimerInterval();
}

function renderLiveScreen() {
  const timerBadge = isResumedSession
    ? `<span class="badge" id="timer-badge" style="background:rgba(255,255,255,0.06);color:#e6e6e6;">Resumed</span>`
    : `<span class="badge" id="timer-badge" style="background:rgba(255,255,255,0.06);color:#e6e6e6;">${formatTime(secondsRemaining)}</span>`;

  appEl.innerHTML = `
    <div class="card">
      <h1>Session Active</h1>
      <p class="subtitle">Goal: ${currentGoal}</p>
      <div class="status-row">
        <span class="badge allowed">Watching...</span>
        ${timerBadge}
      </div>
      <div class="log" id="live-log"></div>
      <button class="secondary" id="end-btn">End Session Early</button>
    </div>
  `;

  document.getElementById('end-btn').addEventListener('click', () => {
    attemptEndEarly();
  });
}

function formatTime(totalSeconds) {
  const m = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
  const s = (totalSeconds % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function startTimerInterval() {
  clearTimerInterval();
  timerInterval = setInterval(() => {
    secondsRemaining -= 1;

    const badge = document.getElementById('timer-badge');
    if (badge) badge.textContent = formatTime(Math.max(secondsRemaining, 0));

    if (secondsRemaining <= 0) {
      sessionEndedEarly = false;
      handleEnd();
    }
  }, 1000);
}

function clearTimerInterval() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

function appendToLiveLog(entry) {
  const logEl = document.getElementById('live-log');
  if (!logEl) return;

  const div = document.createElement('div');
  div.className = 'log-entry';
  div.innerHTML = `
    <div class="title">${entry.title}</div>
    <div class="reason">${entry.allow ? '✅ Allowed' : '🚫 Blocked'} — ${entry.reason}</div>
  `;
  logEl.prepend(div);
}

// Called when the user clicks "End Session Early" — stops the timer,
// asks the backend if a reflection question applies to this mode, and
// either shows the question screen or ends immediately.
// Also called when the main process asks for an exit check because the
// user clicked the window's X button mid-session (see
// window.focusguard.onRequestExitCheck wiring near the bottom).
async function attemptEndEarly() {
  clearTimerInterval();

  const check = await window.focusguard.exitCheckQuestion({
    goal: currentGoal,
    mode: currentMode,
    activityLog,
  });

  if (!check.applicable) {
    sessionEndedEarly = true;
    await handleEnd();
    // If this was triggered by the X button, confirm the close now that
    // the session is actually ended. No-op if not applicable.
    window.focusguard.confirmClose();
    return;
  }

  renderReflectiveExit(
    appEl,
    { question: check.question, goal: currentGoal },
    async (answer, result) => {
      window.__lastReflection = {
        question: check.question,
        answer,
        passed: result.passed,
        feedback: result.feedback,
      };
      sessionEndedEarly = true;
      await handleEnd();
      window.focusguard.confirmClose();
    }
  );
}

async function handleEnd() {
  clearTimerInterval();
  await window.focusguard.endSession();
  hideBlockOverlay();

  const total = activityLog.length;
  const blocked = activityLog.filter((e) => !e.allow).length;
  const allowed = total - blocked;
  const focusScore = total === 0 ? 100 : Math.round((allowed / total) * 100);

  // Fetch the AI wrap-up before rendering the summary so it's ready in time.
  // Fails open (available: false) if the AI call errors — summary still renders.
  const analysis = await window.focusguard.analyzeSession({
    goal: currentGoal,
    mode: currentMode,
    activityLog,
    focusScore,
  });

  renderSessionSummary(appEl, currentGoal, activityLog, sessionEndedEarly, goToStartScreen, analysis);
}

// Listen for classification results pushed from the main process
window.focusguard.onClassification((data) => {
  const entry = {
    title: `${data.appName} - ${data.title}`,
    allow: data.allow,
    reason: data.reason,
  };

  activityLog.push(entry);
  appendToLiveLog(entry);

  if (!data.allow) {
    showBlockOverlay(`${entry.title} — ${data.reason}`);
    setTimeout(hideBlockOverlay, 4000);
  }
});

// Main process asks the renderer to run the exit check because the
// user clicked the window's X button while a session is active. Reuses
// the exact same flow as clicking "End Session Early" so there's only
// one code path for ending a session, instead of two.
window.focusguard.onRequestExitCheck(() => {
  attemptEndEarly();
});

// Boot sequence now checks whether a session is already active in the
// backend before deciding what to show. This is what prevents
// stray/orphaned sessions from silently blocking forever with no way
// to see or end them from the app.
async function boot() {
  try {
    const { session } = await window.focusguard.getCurrentSessionStatus();
    if (session) {
      renderResumeOrEndScreen(session);
      return;
    }
  } catch (err) {
    console.error('Failed to check for an active session on boot:', err.message);
  }
  goToStartScreen();
}

boot();