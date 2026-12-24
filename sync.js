'use strict';

/* =====================================================================
   Cloud sync with Supabase.

   The app keeps reading and writing localStorage, so it's instant and
   works without signal at the gym. When you're signed in, every change
   is queued ("pending") and pushed to Supabase, and changes made on
   your other devices are pulled in.

   Each split, workout and custom exercise syncs on its own. If the same
   one is changed on two devices, the change that reaches Supabase last
   wins.

   Loaded before app.js; it uses app.js globals (state, save, render, go,
   esc, fmtTime, picker) only inside functions, after everything loaded.
   ===================================================================== */

const SYNC_TABLES = { profiles: 'profiles', templates: 'templates', sessions: 'sessions', custom_exercises: 'customExercises' };
// Pinned to one exact file. The browser refuses to run it if even one byte differs
// from this hash (checked against both jsDelivr and unpkg). To upgrade, change the
// version and recompute the hash:
//   curl -sL <url> | openssl dgst -sha384 -binary | openssl base64 -A
const SUPABASE_JS = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.js';
const SUPABASE_JS_SRI = 'sha384-52qrr4g2otI6DO3GY9aVkrMvpcIQmZsUFXzMF3SqV/x7cWDxfdXmNBaNj1lio1MV';
const PAGE_SIZE = 1000;
const CLOUD_ICON = '<svg viewBox="0 0 24 24"><path d="M7 18.5h10.5a4 4 0 0 0 .4-7.98 6 6 0 0 0-11.6 1.1A3.5 3.5 0 0 0 7 18.5z"/></svg>';

let syncCfg = window.GYM_CONFIG || {};
const syncConfigured = () => !!(syncCfg.supabaseUrl && syncCfg.supabaseKey);

let sb = null;            // Supabase client, once the library has loaded
let syncUser = null;      // signed-in user
let syncStatus = 'off';   // off | loading | signed-out | syncing | synced | offline | error
let syncError = '';
let syncTimer = null;
let syncPromise = null;   // the sync that's running right now
let syncAgain = false;
let recoveryMode = false; // opened from a "reset password" email
let supabaseLoading = false;
let markSeq = 0;

/* ---------------------------- Bookkeeping ---------------------------- */

const freshSyncMeta = () => ({ userId: null, pending: {}, cursor: {}, lastSynced: null });

function syncMeta() {
  if (!state.sync) state.sync = freshSyncMeta();
  state.sync.pending ||= {};
  state.sync.cursor ||= {};
  return state.sync;
}

function pendingCount() {
  return Object.values(syncMeta().pending).reduce((n, ids) => n + Object.keys(ids).length, 0);
}

/** Queue a record for upload. Does nothing until this device is linked to an account. */
function mark(table, id) {
  const m = syncMeta();
  if (!m.userId || !id) return;
  (m.pending[table] ||= {})[id] = `${Date.now()}-${++markSeq}`;
}

/** Called by the app after a split, workout or custom exercise is added, changed or deleted. */
function markChanged(table, id) {
  mark(table, id);
  save();
  scheduleSync();
}

function clearLocalData() {
  state.templates = [];
  state.sessions = [];
  state.customExercises = [];
  state.profiles = [];
  state.active = null;
  state.sync = freshSyncMeta();
  save();
}

/* ---------------------------- Status UI ---------------------------- */

function setSyncStatus(s) {
  syncStatus = s;
  updateSyncUI();
}

function syncLineText() {
  const n = pendingCount();
  const waiting = n ? `${n} change${n === 1 ? '' : 's'} will sync` : 'Changes will sync';
  switch (syncStatus) {
    case 'loading': return 'Connecting…';
    case 'signed-out': return 'Not signed in. Your data is only on this device.';
    case 'syncing': return 'Syncing…';
    case 'synced': {
      const t = syncMeta().lastSynced;
      return t ? `Synced at ${fmtTime(t)}` : 'Synced';
    }
    case 'offline': return `Offline. ${waiting} when you're back online.`;
    case 'error': return `Sync failed: ${syncError}. ${waiting} on the next try.`;
    default: return 'Cloud sync is off.';
  }
}

function updateSyncUI() {
  const chip = document.getElementById('sync-chip');
  if (chip) {
    chip.hidden = !syncConfigured();
    chip.className = `sync-chip is-${syncStatus}`;
    const label = { 'signed-out': 'Sign in', offline: 'Offline', error: 'Sync error' }[syncStatus] || '';
    chip.innerHTML = CLOUD_ICON + (label ? `<span>${label}</span>` : '');
    chip.title = syncLineText();
    chip.setAttribute('aria-label', syncLineText());
  }
  const line = document.getElementById('sync-line');
  if (line) line.textContent = syncLineText();
}

const isTyping = () => {
  const el = document.activeElement;
  return !!el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
};

/** Re-render to show pulled changes, but never under someone's fingers. */
function refreshAfterPull() {
  if (isTyping() || picker) return;
  render();
}

function refreshAccountCard() {
  updateSyncUI();
  if (location.hash.startsWith('#/settings') && !isTyping() && !isLocked()) render();
}

/* ---------------------------- Lock ---------------------------- */

const sessionKey = () => `sb-${new URL(syncCfg.supabaseUrl).hostname.split('.')[0]}-auth-token`; // where supabase-js keeps the login
const hasStoredLogin = () => !!syncMeta().userId && localStorage.getItem(sessionKey()) !== null;

/**
 * True when the app should show only the login screen. A stored login counts as signed in even
 * when Supabase can't confirm it right now, so the app still opens without signal at the gym.
 * Supabase removes that login itself when it's no longer valid.
 * (This keeps the screen private. The data itself is protected by the database rules.)
 */
const isLocked = () => syncConfigured() && !syncUser && !hasStoredLogin();

/** Shows or hides the login screen when that has changed. */
function applyLock() {
  if (document.body.classList.contains('locked') !== isLocked()) render();
}

/* ---------------------------- Push & pull ---------------------------- */

async function pushPending() {
  const m = syncMeta();
  for (const [table, key] of Object.entries(SYNC_TABLES)) {
    const marks = { ...(m.pending[table] || {}) };
    const ids = Object.keys(marks);
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const rows = chunk.map((id) => {
        const rec = state[key].find((r) => r.id === id);
        const owner = syncUser.id;
        return rec ? { user_id: owner, id, data: rec, deleted: false } : { user_id: owner, id, data: null, deleted: true };
      });
      const { error } = await sb.from(table).upsert(rows, { onConflict: 'user_id,id' });
      if (error) throw error;
      // Only clear marks that weren't renewed by an edit made during the upload.
      for (const id of chunk) if (m.pending[table]?.[id] === marks[id]) delete m.pending[table][id];
      save();
    }
  }
}

function applyRemote(table, key, row) {
  if (!isId(row?.id)) return false;
  if (syncMeta().pending[table]?.[row.id]) return false; // a newer local change is on its way up
  const items = state[key];
  const i = items.findIndex((r) => r.id === row.id);
  if (row.deleted || !row.data) {
    if (i < 0) return false;
    items.splice(i, 1);
    return true;
  }
  // Database content is untrusted too: rebuild it, and ignore it if it's malformed.
  const rec = CLEANERS[key](row.data);
  if (!rec || rec.id !== row.id) return false;
  if (i >= 0 && JSON.stringify(items[i]) === JSON.stringify(rec)) return false;
  if (i >= 0) items[i] = rec; else items.push(rec);
  return true;
}

async function pullChanges() {
  const m = syncMeta();
  let changed = false;
  for (const [table, key] of Object.entries(SYNC_TABLES)) {
    const since = m.cursor[table];
    let newest = since || null;
    for (let from = 0; ; from += PAGE_SIZE) {
      let q = sb.from(table)
        .select('id,data,deleted,updated_at')
        .order('updated_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, from + PAGE_SIZE - 1);
      if (since) {
        // Look back 30 s so a change that committed late is never skipped; re-applying is harmless.
        const t = Date.parse(since.replace(/(\.\d{3})\d+/, '$1')) - 30000;
        q = q.gt('updated_at', new Date(t).toISOString());
      }
      const { data: rows, error } = await q;
      if (error) throw error;
      for (const row of rows) {
        if (applyRemote(table, key, row)) changed = true;
        if (!newest || row.updated_at > newest) newest = row.updated_at;
      }
      if (rows.length < PAGE_SIZE) break;
    }
    m.cursor[table] = newest;
  }
  if (changed) state.sessions.sort((x, y) => y.startedAt - x.startedAt);
  save();
  return changed;
}

function syncNow() {
  if (!sb || !syncUser || !syncMeta().userId) return Promise.resolve();
  if (syncPromise) { syncAgain = true; return syncPromise; }
  if (!navigator.onLine) { setSyncStatus('offline'); return Promise.resolve(); }

  setSyncStatus('syncing');
  syncPromise = (async () => {
    try {
      await pushPending();
      const changed = await pullChanges();
      syncMeta().lastSynced = Date.now();
      save();
      setSyncStatus('synced');
      if (changed) refreshAfterPull();
    } catch (err) {
      console.error('Sync failed', err);
      syncError = err?.code === '42501'
        ? "this account isn't allowed to use the database (it's not on the allowlist)"
        : err?.message || String(err);
      setSyncStatus(navigator.onLine ? 'error' : 'offline');
      scheduleSync(30000); // try again later
    } finally {
      syncPromise = null;
      if (syncAgain) { syncAgain = false; scheduleSync(300); }
    }
  })();
  return syncPromise;
}

function scheduleSync(delay = 1500) {
  if (!syncUser) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, delay);
}

/* ---------------------------- Sign-in ---------------------------- */

/** Ties this device's data to an account. Returns false if the user backs out. */
function linkDevice(user) {
  const m = syncMeta();
  if (m.userId === user.id) return true;
  if (m.userId) {
    const ok = confirm(`This device has data from a different account.\n\nRemove it from this device and load ${user.email}'s data instead?`);
    if (!ok) { sb.auth.signOut({ scope: 'local' }); return false; }
    clearLocalData();
  }
  const meta = syncMeta();
  meta.userId = user.id;
  meta.cursor = {};
  meta.pending = {};
  // First sign-in on this device: upload whatever is here already.
  // (The automatic "Me" person is skipped: every device makes its own until it's renamed.)
  for (const [table, key] of Object.entries(SYNC_TABLES)) for (const r of state[key]) if (!r.auto) mark(table, r.id);
  save();
  return true;
}

function handleAuthChange(event, session) {
  if (event === 'PASSWORD_RECOVERY') { recoveryMode = true; go('#/settings'); }
  const user = session?.user || null;
  if (!user) {
    syncUser = null;
    recoveryMode = false;
    setSyncStatus(hasStoredLogin() ? 'offline' : 'signed-out');
    applyLock();
    refreshAccountCard();
    return;
  }
  if (syncUser?.id === user.id) { refreshAccountCard(); return; } // e.g. a token refresh
  syncUser = user;
  if (!linkDevice(user)) return;
  applyLock();
  refreshAccountCard();
  syncNow();
}

function startSupabase() {
  if (!window.supabase?.createClient) {
    syncError = 'the Supabase library did not load';
    setSyncStatus('error');
    return;
  }
  sb = window.supabase.createClient(syncCfg.supabaseUrl, syncCfg.supabaseKey);
  sb.auth.onAuthStateChange((event, session) => {
    // Supabase advises against calling itself from inside this callback, so defer.
    setTimeout(() => handleAuthChange(event, session), 0);
  });
}

function loadSupabase() {
  if (sb || supabaseLoading) return;
  supabaseLoading = true;
  // Loaded in the background so a slow connection never holds up the app.
  const s = document.createElement('script');
  s.src = SUPABASE_JS;
  s.integrity = SUPABASE_JS_SRI;
  s.crossOrigin = 'anonymous';
  s.referrerPolicy = 'no-referrer';
  s.async = true;
  s.onload = () => { supabaseLoading = false; startSupabase(); };
  s.onerror = () => { supabaseLoading = false; s.remove(); setSyncStatus('offline'); };
  document.head.appendChild(s);
}

function initSync() {
  if (!syncConfigured()) { setSyncStatus('off'); return; }
  setSyncStatus('loading');
  loadSupabase();
  window.addEventListener('online', () => { if (!sb) loadSupabase(); else scheduleSync(300); });
  window.addEventListener('offline', () => { if (syncUser) setSyncStatus('offline'); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') scheduleSync(300);
  });
  setInterval(() => { if (document.visibilityState === 'visible') scheduleSync(0); }, 120000);
}

/* ---------------------------- Account card (Settings) ---------------------------- */

const appUrl = () => location.origin + location.pathname;

function authMsg(text, ok = false) {
  const el = document.getElementById('auth-msg');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('ok', ok);
}

function accountCardHtml() {
  if (!syncConfigured()) {
    return `<div class="card">
      <h3>Cloud sync</h3>
      <p class="muted small" style="margin-top:6px">Not set up. Add your Supabase details to config.js to back up your data and sync it between devices. See the README for the steps.</p>
    </div>`;
  }
  if (!sb || !syncUser) {
    return `<div class="card">
      <h3>Account</h3>
      <p class="sync-line" id="sync-line">${esc(syncStatus === 'loading' ? 'Connecting…' : "Can't reach the sync service right now. Everything still saves on this device.")}</p>
    </div>`;
  }
  if (recoveryMode) {
    return `<div class="card">
      <h3>Set a new password</h3>
      <form class="stack">
        <label class="field"><span>New password</span>
          <input id="new-password" type="password" autocomplete="new-password" minlength="10"></label>
        <p id="auth-msg" class="auth-msg"></p>
        <button type="submit" class="btn primary block" data-action="set-password">Save password</button>
      </form>
    </div>`;
  }
  return `<div class="card">
      <div class="account-head">
        <div class="grow"><h3>Account</h3><div class="muted small">${esc(syncUser.email)}</div></div>
        <span class="pill ok">Sync on</span>
      </div>
      <p class="sync-line" id="sync-line">${esc(syncLineText())}</p>
      <div class="stack">
        <button class="btn block" data-action="sync-now">Sync now</button>
        <button class="btn block ghost" data-action="sign-out">Sign out</button>
      </div>
    </div>`;
}

/** The first thing anyone sees. Nothing else is drawn until someone is signed in. */
function loginScreenHtml() {
  return `<section class="login">
    <span class="login-mark" aria-hidden="true"><svg viewBox="0 0 64 64"><path d="M20 20v24M11 26v12M44 20v24M53 26v12M20 32h24"/></svg></span>
    <h1>Gym Tracker</h1>
    <p class="muted">Sign in to continue.</p>
    <form class="stack">
      <label class="field"><span>Email</span>
        <input id="auth-email" type="email" inputmode="email" autocomplete="email" autocapitalize="off"></label>
      <label class="field"><span>Password</span>
        <input id="auth-password" type="password" autocomplete="current-password"></label>
      <p id="auth-msg" class="auth-msg" role="alert"></p>
      <button type="submit" class="btn primary block big" data-action="sign-in">Sign in</button>
      <button type="button" class="btn small ghost block" data-action="forgot-password">Forgot password?</button>
    </form>
  </section>`;
}

async function authCall(el, fn) {
  const email = document.getElementById('auth-email')?.value.trim();
  const password = document.getElementById('auth-password')?.value || '';
  if (!sb) { authMsg("Can't reach the server. Check your connection and try again."); return; }
  if (!email || !password) { authMsg('Enter your email and password.'); return; }
  el.disabled = true;
  authMsg('');
  try {
    const msg = await fn(email, password);
    if (msg) authMsg(msg, true);
  } catch (err) {
    authMsg(err?.message || 'Something went wrong. Try again.');
  } finally {
    el.disabled = false;
  }
}

const syncActions = {
  'sign-in'(el) {
    return authCall(el, async (email, password) => {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
    });
  },
  async 'forgot-password'(el) {
    const email = document.getElementById('auth-email')?.value.trim();
    if (!sb) { authMsg("Can't reach the server. Check your connection and try again."); return; }
    if (!email) { authMsg('Enter your email first.'); return; }
    el.disabled = true;
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: appUrl() });
    el.disabled = false;
    authMsg(error ? error.message : 'Check your email for a link to set a new password.', !error);
  },
  async 'set-password'(el) {
    const password = document.getElementById('new-password')?.value || '';
    if (password.length < 10) { authMsg('Use a password of at least 10 characters.'); return; }
    el.disabled = true;
    const { error } = await sb.auth.updateUser({ password });
    el.disabled = false;
    if (error) { authMsg(error.message); return; }
    recoveryMode = false;
    render();
    alert('Password updated.');
  },
  'sync-now'() { syncNow(); },
  async 'sign-out'(el) {
    el.disabled = true;
    if (pendingCount()) await syncNow();
    const n = pendingCount();
    const msg = n
      ? `${n} change${n === 1 ? " hasn't" : "s haven't"} reached your account yet and will be lost.\n\nSign out anyway?`
      : 'Sign out? Your data stays in your account and is removed from this device until you sign in again.';
    if (!confirm(msg)) { el.disabled = false; return; }
    clearLocalData();
    await sb.auth.signOut({ scope: 'local' });
    localStorage.removeItem(sessionKey()); // also when signing out without a connection
    syncUser = null;
    go('#/');
  },
};
