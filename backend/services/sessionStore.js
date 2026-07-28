// Tracks the currently active session, mirrored to a real Supabase row
// for persistence + focus score history.
//
// IMPORTANT: `cachedSession` is a warm-instance CACHE only, never the
// source of truth. Vercel serverless functions don't guarantee the
// process stays alive between requests — after a few minutes idle the
// instance recycles and this variable resets to null. When that
// happens, getCurrentSession() now falls back to Supabase instead of
// returning null, which is what was silently breaking classification
// after the first few minutes of every session.

const {
  createSession,
  endSessionRecord,
  getActiveSessionFromDb,
} = require('./supabaseClient');

let cachedSession = null; // { goal, mode, sessionId, startedAt }

async function startSession(goal, mode) {
  let sessionId = null;
  try {
    sessionId = await createSession({ goal, mode });
  } catch (err) {
    console.error('startSession: failed to create Supabase session row:', err.message);
  }

  cachedSession = { goal, mode, sessionId, startedAt: Date.now() };
  return cachedSession;
}

async function endSession() {
  // Make sure we end the *real* active session even if this instance's
  // cache is stale/empty (e.g. this request landed on a cold instance).
  const ended = cachedSession || (await getCurrentSession());
  let focusScore = null;

  if (ended && ended.sessionId) {
    try {
      focusScore = await endSessionRecord(ended.sessionId);
    } catch (err) {
      console.error('endSession: failed to finalize Supabase session row:', err.message);
    }
  }

  cachedSession = null;
  return ended ? { ...ended, focusScore } : null;
}

async function getCurrentSession() {
  if (cachedSession) return cachedSession; // fast path — same warm instance

  // Cold start / different Lambda instance — cachedSession is gone but
  // the session might still genuinely be active. Recover it from
  // Supabase so classification keeps working instead of silently
  // going "no session, allow everything."
  try {
    const dbSession = await getActiveSessionFromDb();
    if (dbSession) {
      cachedSession = {
        goal: dbSession.goal,
        mode: dbSession.mode,
        sessionId: dbSession.id,
        startedAt: new Date(dbSession.started_at).getTime(),
      };
      return cachedSession;
    }
  } catch (err) {
    console.error('getCurrentSession: failed to recover session from Supabase:', err.message);
  }

  return null;
}

module.exports = { startSession, endSession, getCurrentSession };
