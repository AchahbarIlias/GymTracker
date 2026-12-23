'use strict';

/* =====================================================================
   Gym Tracker — split templates + session logging.
   Everything is stored in this browser's localStorage.
   ===================================================================== */

const STORAGE_KEY = 'gymtracker.v1';

// Refuse to run inside another site's frame (clickjacking). GitHub Pages can't send
// the X-Frame-Options header, so this is done here.
if (window.top !== window.self) {
  document.documentElement.innerHTML = '';
  throw new Error('Gym Tracker cannot be embedded in another page.');
}

/* ---------------------------- Storage ---------------------------- */

function defaultState() {
  return {
    version: 1,
    profiles: [],  // people sharing this login: { id, name, color }
    currentProfileId: 'main', // who's using this device right now (not synced)
    templates: [], // { id, profileId, name, exercises: [{ id, name, sets, reps, notes }] }
    sessions: [],  // finished workouts, newest first: { id, profileId, … }
    active: null,  // the current person's workout in progress
    activeByProfile: {}, // other people's workouts in progress on this device
    customExercises: [], // { id, name, group }, shared by everyone
    settings: { restSeconds: 90 },
    sync: freshSyncMeta(), // cloud sync bookkeeping, see sync.js
  };
}

function loadState() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return defaultState();
  try {
    const data = JSON.parse(raw);
    const base = defaultState();
    return { ...base, ...data, settings: { ...base.settings, ...(data.settings || {}) } };
  } catch (err) {
    // Keep the unreadable copy around instead of silently overwriting it.
    localStorage.setItem(STORAGE_KEY + '.unreadable-' + Date.now(), raw);
    console.error('Saved data could not be read', err);
    return defaultState();
  }
}

let state = loadState();

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    alert('Could not save your data: ' + err.message);
  }
}

/* ---------------------------- Helpers ---------------------------- */

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const clone = (o) => JSON.parse(JSON.stringify(o));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));
const keyOf = (name) => String(name || '').trim().toLowerCase();

function parseKg(v) {
  const n = parseFloat(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}
function parseReps(v) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}

/* ---------------------------- Validation ----------------------------
   Data from a backup file or from the database is untrusted: it's rebuilt
   field by field, so only the expected shapes and types get into the app. */

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const isId = (v) => typeof v === 'string' && ID_RE.test(v);
const txt = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '').slice(0, max);
const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const intIn = (v, min, max, fallback) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);

// Records from before people existed belong to the first person, "main".
const MAIN_PROFILE = 'main';
const profileOf = (rec) => (isId(rec?.profileId) ? rec.profileId : MAIN_PROFILE);
const PROFILE_COLORS = ['#d4ff3a', '#ff7a45', '#4fd1ff', '#ff6fb5', '#b28cff', '#ffd23f'];

function cleanProfile(p) {
  if (!p || !isId(p.id)) return null;
  return { id: p.id, name: txt(p.name, 30).trim() || 'Person', color: intIn(p.color, 0, PROFILE_COLORS.length - 1, 0) };
}

function cleanTemplate(t) {
  if (!t || !isId(t.id)) return null;
  return {
    id: t.id,
    profileId: profileOf(t),
    name: txt(t.name, 80),
    exercises: list(t.exercises, 60).map((e) => ({
      id: isId(e?.id) ? e.id : uid(),
      name: txt(e?.name, 80).trim(),
      sets: intIn(e?.sets, 1, 20, 3),
      reps: txt(e?.reps, 20),
      notes: txt(e?.notes, 300),
    })).filter((e) => e.name),
  };
}

function cleanSession(s) {
  if (!s || !isId(s.id)) return null;
  const startedAt = finite(s.startedAt), finishedAt = finite(s.finishedAt);
  if (startedAt === null || finishedAt === null) return null;
  return {
    id: s.id,
    profileId: profileOf(s),
    templateId: isId(s.templateId) ? s.templateId : null,
    templateName: txt(s.templateName, 80) || 'Workout',
    startedAt, finishedAt,
    notes: txt(s.notes, 2000),
    exercises: list(s.exercises, 60).map((ex) => ({
      name: txt(ex?.name, 80).trim(),
      targetSets: intIn(ex?.targetSets, 0, 20, 0),
      targetReps: txt(ex?.targetReps, 20),
      sets: list(ex?.sets, 60).map((st) => ({
        kg: finite(st?.kg),
        reps: Number.isInteger(st?.reps) ? st.reps : null,
      })).filter((st) => st.kg !== null || st.reps !== null),
    })).filter((ex) => ex.name && ex.sets.length),
  };
}

function cleanCustomExercise(c) {
  const name = txt(c?.name, 80).trim();
  if (!c || !isId(c.id) || !name) return null;
  return { id: c.id, name, group: GROUPS.includes(c.group) ? c.group : 'Other' };
}

const CLEANERS = { templates: cleanTemplate, sessions: cleanSession, customExercises: cleanCustomExercise, profiles: cleanProfile };
const cleanList = (key, items) => list(items, 100000).map(CLEANERS[key]).filter(Boolean);

/* ---------------------------- People ----------------------------
   One login can hold several people. Each has their own splits and workouts;
   the exercise library is shared. Which person is selected is per device. */

/** Makes sure there's always at least one person, and a valid one is selected. */
function ensureProfiles() {
  if (!Array.isArray(state.profiles)) state.profiles = [];
  state.activeByProfile ||= {};
  const mainInUse = !state.profiles.length
    || state.templates.some((t) => profileOf(t) === MAIN_PROFILE)
    || state.sessions.some((s) => profileOf(s) === MAIN_PROFILE);
  if (mainInUse && !state.profiles.some((p) => p.id === MAIN_PROFILE)) {
    // Created the same way on every device, so it isn't uploaded until it's renamed
    // (that way a fresh device can never overwrite the real name).
    state.profiles.unshift({ id: MAIN_PROFILE, name: 'Me', color: 0, auto: true });
  }
  if (!state.profiles.some((p) => p.id === state.currentProfileId)) {
    state.currentProfileId = state.profiles[0].id;
    state.active = state.activeByProfile[state.currentProfileId] || null;
    delete state.activeByProfile[state.currentProfileId];
  }
}

const currentProfile = () => state.profiles.find((p) => p.id === state.currentProfileId) || state.profiles[0];
const myTemplates = () => state.templates.filter((t) => profileOf(t) === state.currentProfileId);
const mySessions = () => state.sessions.filter((s) => profileOf(s) === state.currentProfileId);
const profileColor = (p) => PROFILE_COLORS[p?.color ?? 0] || PROFILE_COLORS[0];
const avatarHtml = (p, cls = '') =>
  `<span class="avatar ${cls}" style="--c:${profileColor(p)}" aria-hidden="true">${esc((p?.name || '?').trim().charAt(0).toUpperCase())}</span>`;
const hasActiveWorkout = (id) => (id === state.currentProfileId ? !!state.active : !!state.activeByProfile?.[id]);
const fmtKg = (n) => String(Math.round(n * 100) / 100);
const fmtNum = (n) => Math.round(n).toLocaleString();
// These return plain text: callers must pass the result through esc() before putting it in HTML.
const fmtSet = (s) => `${s.kg ? fmtKg(s.kg) + ' kg' : 'BW'} × ${s.reps ?? '?'}`;
const setsSummary = (sets) => sets.map((s) => `${s.kg ? fmtKg(s.kg) : 'BW'}×${s.reps ?? '?'}`).join(', ');

function fmtDate(ts) {
  const d = new Date(ts);
  const opts = { weekday: 'short', day: 'numeric', month: 'short' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString(undefined, opts);
}
const fmtTime = (ts) => new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
function fmtDuration(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}
function daysAgo(ts) {
  const day = (t) => new Date(t).setHours(0, 0, 0, 0);
  const n = Math.round((day(Date.now()) - day(ts)) / 86400000);
  return n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`;
}
// Epley estimated one-rep max
const e1rm = (kg, reps) => (!kg || !reps ? 0 : reps === 1 ? kg : kg * (1 + reps / 30));

function sessionStats(s) {
  let sets = 0, volume = 0;
  for (const ex of s.exercises) for (const st of ex.sets) {
    sets++;
    if (st.kg && st.reps) volume += st.kg * st.reps;
  }
  return { sets, volume };
}

/** Most recent finished session that contains this exercise. */
function lastPerformance(name, beforeTs = Infinity) {
  const k = keyOf(name);
  for (const s of mySessions()) {
    if (s.startedAt >= beforeTs) continue;
    const ex = s.exercises.find((e) => keyOf(e.name) === k);
    if (ex && ex.sets.length) return { date: s.startedAt, sets: ex.sets };
  }
  return null;
}

/** Suggested value for a set: the latest value entered this workout, else the same set last time. */
function refValue(ex, si, field, last) {
  for (let j = si - 1; j >= 0; j--) {
    if (ex.sets[j][field] !== '') return String(ex.sets[j][field]);
  }
  const ls = last?.sets;
  if (ls?.length) {
    const s = ls[Math.min(si, ls.length - 1)];
    if (s[field] != null) return String(s[field]);
  }
  return si > 0 ? refValue(ex, si - 1, field, last) : '';
}

/* ---------------------------- Exercise library ---------------------------- */

const EXERCISE_LIBRARY = {
  Chest: ['Bench Press', 'Incline Bench Press', 'Decline Bench Press', 'Dumbbell Bench Press', 'Incline Dumbbell Press',
    'Decline Dumbbell Press', 'Machine Chest Press', 'Incline Machine Press', 'Smith Machine Bench Press',
    'Smith Machine Incline Press', 'Cable Fly', 'Low-to-High Cable Fly', 'High-to-Low Cable Fly', 'Dumbbell Fly',
    'Incline Dumbbell Fly', 'Pec Deck', 'Push-up', 'Dip'],
  Back: ['Deadlift', 'Pull-up', 'Chin-up', 'Lat Pulldown', 'Close-Grip Lat Pulldown', 'Single-Arm Lat Pulldown',
    'Straight-Arm Pulldown', 'Barbell Row', 'Pendlay Row', 'Dumbbell Row', 'Seated Cable Row', 'T-Bar Row',
    'Chest-Supported Row', 'Machine Row', 'Inverted Row', 'Rack Pull', 'Back Extension', 'Dumbbell Pullover',
    'Barbell Shrug', 'Dumbbell Shrug'],
  Shoulders: ['Overhead Press', 'Seated Dumbbell Press', 'Arnold Press', 'Machine Shoulder Press', 'Push Press',
    'Landmine Press', 'Lateral Raise', 'Cable Lateral Raise', 'Machine Lateral Raise', 'Front Raise', 'Rear Delt Fly',
    'Reverse Pec Deck', 'Face Pull', 'Upright Row'],
  Biceps: ['Barbell Curl', 'EZ-Bar Curl', 'Dumbbell Curl', 'Hammer Curl', 'Incline Dumbbell Curl', 'Preacher Curl',
    'Machine Preacher Curl', 'Cable Curl', 'Bayesian Cable Curl', 'Concentration Curl', 'Spider Curl'],
  Triceps: ['Triceps Pushdown', 'Rope Pushdown', 'Overhead Triceps Extension', 'Cable Overhead Triceps Extension',
    'Skull Crusher', 'Close-Grip Bench Press', 'JM Press', 'Triceps Kickback', 'Bench Dip', 'Machine Triceps Extension'],
  Forearms: ['Wrist Curl', 'Reverse Wrist Curl', 'Reverse Curl', 'Dead Hang'],
  Quads: ['Back Squat', 'Front Squat', 'Goblet Squat', 'Hack Squat', 'Pendulum Squat', 'Smith Machine Squat', 'Leg Press',
    'Bulgarian Split Squat', 'Walking Lunge', 'Reverse Lunge', 'Step-up', 'Leg Extension', 'Sissy Squat'],
  Hamstrings: ['Romanian Deadlift', 'Stiff-Leg Deadlift', 'Single-Leg Romanian Deadlift', 'Lying Leg Curl',
    'Seated Leg Curl', 'Nordic Curl', 'Good Morning', 'Glute-Ham Raise'],
  Glutes: ['Hip Thrust', 'Barbell Glute Bridge', 'Sumo Deadlift', 'Cable Kickback', 'Cable Pull-Through',
    'Hip Abduction Machine', 'Hip Adduction Machine'],
  Calves: ['Standing Calf Raise', 'Seated Calf Raise', 'Leg Press Calf Raise', 'Single-Leg Calf Raise'],
  Core: ['Plank', 'Side Plank', 'Hanging Leg Raise', 'Hanging Knee Raise', 'Cable Crunch', 'Crunch', 'Decline Sit-up',
    'Ab Wheel Rollout', 'Russian Twist', 'Pallof Press', 'Dead Bug'],
  'Full body': ['Power Clean', 'Clean and Jerk', 'Snatch', 'Kettlebell Swing', 'Thruster', "Farmer's Carry", 'Sled Push', 'Burpee'],
};
const GROUPS = [...Object.keys(EXERCISE_LIBRARY), 'Other'];
const LIBRARY_COUNT = Object.values(EXERCISE_LIBRARY).reduce((n, list) => n + list.length, 0);

/**
 * Every exercise the app knows: the built-in library, your custom ones, and any
 * name you've used in a split or workout that isn't in either (filed under "Other").
 */
function allExercises() {
  const map = new Map();
  const add = (name, group, custom, id) => {
    const k = keyOf(name);
    if (k && !map.has(k)) map.set(k, { name: name.trim(), group, custom, id });
  };
  for (const [group, names] of Object.entries(EXERCISE_LIBRARY)) for (const n of names) add(n, group, false);
  for (const c of state.customExercises) add(c.name, c.group, true, c.id);
  for (const t of state.templates) for (const e of t.exercises) add(e.name, 'Other', true);
  for (const s of state.sessions) for (const e of s.exercises) add(e.name, 'Other', true);
  return [...map.values()];
}

function addCustomExercise(rawName, group) {
  const name = String(rawName || '').trim().replace(/\s+/g, ' ');
  if (!name) return { error: 'Give the exercise a name.' };
  const existing = allExercises().find((e) => looseKey(e.name) === looseKey(name));
  if (existing && (!existing.custom || existing.id)) return { name: existing.name, existed: true };
  const rec = { id: uid(), name, group: GROUPS.includes(group) ? group : 'Other' };
  state.customExercises.push(rec);
  markChanged('custom_exercises', rec.id);
  return { name };
}

// "pull up" finds "Pull-up", "inc db" does not, "incline dumb" does.
const normName = (s) => String(s).toLowerCase().replace(/[^a-z0-9 ]/g, '');
// Treats "Pull-up", "pull up" and "Pullup" as the same exercise.
const looseKey = (s) => normName(s).replace(/\s+/g, '');
function matchesQuery(name, q) {
  const n = normName(name);
  return normName(q).split(/\s+/).filter(Boolean).every((tok) => n.includes(tok));
}

function recentExerciseNames(limit = 8) {
  const seen = new Set(), out = [];
  for (const s of mySessions()) {
    for (const e of s.exercises) {
      if (seen.has(keyOf(e.name))) continue;
      seen.add(keyOf(e.name));
      out.push(e.name);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

const groupSelect = (id, selected) =>
  `<select id="${id}">${GROUPS.map((g) => `<option ${g === selected ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>`;

function exerciseIndex() {
  const map = new Map();
  for (const s of mySessions()) {
    for (const ex of s.exercises) {
      const k = keyOf(ex.name);
      let e = map.get(k);
      if (!e) map.set(k, (e = { name: ex.name.trim(), count: 0, last: s.startedAt, bestKg: 0, bestE1rm: 0 }));
      e.count++;
      e.last = Math.max(e.last, s.startedAt);
      for (const st of ex.sets) {
        if ((st.kg || 0) > e.bestKg) e.bestKg = st.kg;
        e.bestE1rm = Math.max(e.bestE1rm, e1rm(st.kg, st.reps));
      }
    }
  }
  return [...map.values()].sort((a, b) => b.last - a.last);
}

/** True when this session's heaviest set beats every earlier session of the exercise. */
function isPR(ex, session) {
  const top = Math.max(0, ...ex.sets.map((s) => s.kg || 0));
  if (!top) return false;
  let prevBest = null;
  for (const s of state.sessions) {
    if (profileOf(s) !== profileOf(session)) continue;
    if (s.startedAt >= session.startedAt) continue;
    const e = s.exercises.find((x) => keyOf(x.name) === keyOf(ex.name));
    if (e) prevBest = Math.max(prevBest ?? 0, ...e.sets.map((x) => x.kg || 0));
  }
  return prevBest !== null && top > prevBest;
}

const EXAMPLE_SPLITS = [
  ['Push', [['Bench Press', 4, '6-8'], ['Overhead Press', 3, '8-10'], ['Incline Dumbbell Press', 3, '8-12'], ['Lateral Raise', 3, '12-15'], ['Triceps Pushdown', 3, '10-12']]],
  ['Pull', [['Deadlift', 3, '5'], ['Pull-up', 3, '6-10'], ['Barbell Row', 3, '8-10'], ['Face Pull', 3, '12-15'], ['Dumbbell Curl', 3, '10-12']]],
  ['Legs', [['Back Squat', 4, '6-8'], ['Romanian Deadlift', 3, '8-10'], ['Leg Press', 3, '10-12'], ['Lying Leg Curl', 3, '10-12'], ['Standing Calf Raise', 4, '12-15']]],
];

function addExampleSplits() {
  for (const [name, exercises] of EXAMPLE_SPLITS) {
    const t = {
      id: uid(), profileId: state.currentProfileId, name,
      exercises: exercises.map(([n, sets, reps]) => ({ id: uid(), name: n, sets, reps, notes: '' })),
    };
    state.templates.push(t);
    mark('templates', t.id);
  }
  save();
  scheduleSync();
}

/* ---------------------------- Views ---------------------------- */

const CHECK_ICON = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

const EDIT_ICON = '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/></svg>';
const fmtCompact = (n) => (n >= 10000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : fmtNum(n));

function sessionCard(s) {
  const st = sessionStats(s);
  const d = new Date(s.startedAt);
  return `<a class="card session-card" href="#/history/${esc(encodeURIComponent(s.id))}">
    <div class="date-tile"><b>${d.getDate()}</b><span>${esc(d.toLocaleDateString(undefined, { month: 'short' }))}</span></div>
    <div class="grow"><h3>${esc(s.templateName)}</h3>
      <div class="meta">${esc(d.toLocaleDateString(undefined, { weekday: 'short' }))} · ${fmtDuration(s.finishedAt - s.startedAt)} · ${st.sets} sets</div></div>
    <div class="session-meta"><b>${fmtCompact(st.volume)}</b><span>kg</span></div>
  </a>`;
}

function activeProgress(a) {
  let done = 0, total = 0, volume = 0;
  for (const ex of a.exercises) for (const s of ex.sets) {
    total++;
    if (!s.done) continue;
    done++;
    volume += (parseKg(s.kg) || 0) * (parseReps(s.reps) || 0);
  }
  return { done, total, volume, pct: total ? Math.round((done / total) * 100) : 0 };
}

function weekOverview() {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const monday = new Date(today); monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
  const mine = mySessions();
  const days = Array.from({ length: 7 }, (_, i) => {
    const start = new Date(monday); start.setDate(monday.getDate() + i);
    const end = new Date(start); end.setDate(start.getDate() + 1);
    const trained = mine.some((s) => s.startedAt >= start && s.startedAt < end);
    return { date: start.getDate(), letter: 'MTWTFSS'[i], trained, today: +start === +today };
  });
  const thisWeek = mine.filter((s) => s.startedAt >= monday);
  const volume = thisWeek.reduce((n, s) => n + sessionStats(s).volume, 0);
  return { days, count: thisWeek.length, volume, trainedToday: days.some((d) => d.today && d.trained) };
}

function viewHome() {
  const a = state.active;
  const wk = weekOverview();
  const mine = mySessions();
  const splits = myTemplates();
  const who = state.profiles.length > 1 ? `${esc(currentProfile().name)} · ` : '';
  const headline = a ? 'Keep<br>pushing.' : wk.trainedToday ? 'Work<br>done.' : 'Ready to<br>train?';

  let html = `<section class="hero">
    <div class="eyebrow">${who}${esc(new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }))}</div>
    <h2 class="hero-title">${headline}</h2>
    <div class="week">${wk.days.map((d) => `
      <div class="day ${d.trained ? 'on' : ''} ${d.today ? 'today' : ''}"><span>${d.letter}</span><b>${d.date}</b></div>`).join('')}
    </div>
    <div class="hero-stats">
      <div><b>${wk.count}</b><span>This week</span></div>
      <div><b>${fmtCompact(wk.volume)}</b><span>kg lifted</span></div>
      <div><b>${mine.length}</b><span>All time</span></div>
    </div>
  </section>`;

  if (a) {
    const p = activeProgress(a);
    html += `<a class="live-card" href="#/session">
      <div class="live-top"><span class="live-dot"></span>In progress · ${fmtDuration(Date.now() - a.startedAt)}</div>
      <div class="live-name">${esc(a.templateName)}</div>
      <div class="bar"><i style="width:${p.pct}%"></i></div>
      <div class="live-foot"><span>${p.done} / ${p.total} sets</span><span>Continue →</span></div>
    </a>`;
  }

  html += `<div class="section-head"><h2>Your splits</h2><a class="btn small" href="#/template/new">+ New</a></div>`;

  if (!splits.length) {
    html += `<div class="card empty">
      <h3>No splits yet</h3>
      <p class="muted">Make a template for each training day, like Push, Pull or Legs, with the exercises, sets and reps you're aiming for. At the gym, start it and log the kg and reps of every set.</p>
      <div class="stack">
        <a class="btn primary block" href="#/template/new">Create your first split</a>
        <button class="btn block" data-action="load-example">Load Push / Pull / Legs</button>
      </div>
    </div>`;
  } else {
    html += splits.map((t, i) => {
      const last = mine.find((s) => s.templateId === t.id);
      const shown = t.exercises.slice(0, 4);
      const more = t.exercises.length - shown.length;
      return `<div class="card tpl">
        <div class="tpl-top">
          <div class="grow">
            <div class="eyebrow">Day ${String(i + 1).padStart(2, '0')} · ${last ? 'last done ' + daysAgo(last.startedAt) : 'not done yet'}</div>
            <h3 class="tpl-name">${esc(t.name || 'Untitled split')}</h3>
          </div>
          <a class="icon-btn" href="#/template/${esc(encodeURIComponent(t.id))}" aria-label="Edit ${esc(t.name)}">${EDIT_ICON}</a>
        </div>
        ${t.exercises.length ? `<ul class="tpl-list">
          ${shown.map((e) => `<li><span>${esc(e.name)}</span><b>${esc(e.sets)} × ${esc(e.reps || '–')}</b></li>`).join('')}
          ${more > 0 ? `<li class="more">+ ${more} more</li>` : ''}
        </ul>` : '<p class="muted small" style="margin-top:10px">No exercises yet.</p>'}
        <button class="btn primary block" data-action="start" data-id="${esc(t.id)}">Start workout <span class="arrow">→</span></button>
      </div>`;
    }).join('');
  }

  const recent = mine.slice(0, 3);
  if (recent.length) {
    html += `<div class="section-head"><h2>Recent workouts</h2><a class="link" href="#/history">See all</a></div>`;
    html += recent.map(sessionCard).join('');
  }
  return { title: 'Gym Tracker', tab: 'home', html };
}

/* ----- Template editor ----- */

let draft = null;
let draftFor = null;
const newDraftExercise = (name = '') => ({ id: uid(), name, sets: 3, reps: '8-12', notes: '' });

function viewTemplateEditor(id) {
  if (!draft || draftFor !== id) {
    if (id === 'new') {
      draft = { id: uid(), profileId: state.currentProfileId, name: '', exercises: [] };
    } else {
      const t = state.templates.find((x) => x.id === id);
      if (!t) return notFound('#/');
      draft = clone(t);
    }
    draftFor = id;
  }
  const isNew = id === 'new';
  const last = draft.exercises.length - 1;
  const groupOf = new Map(allExercises().map((e) => [keyOf(e.name), e.group]));

  const html = `
    <div class="card">
      <label class="field"><span>Split name</span>
        <input data-draft="name" value="${esc(draft.name)}" placeholder="e.g. Push day" autocomplete="off"></label>
    </div>
    <div class="section-head"><h2>Exercises</h2></div>
    ${draft.exercises.length ? '' : '<p class="muted small hint">No exercises yet. Add the first one below.</p>'}
    ${draft.exercises.map((ex, i) => `
      <div class="card">
        <div class="ex-edit-head">
          <span class="num">${String(i + 1).padStart(2, '0')}</span>
          <button class="pick-btn ${ex.name ? '' : 'empty'}" data-action="dex-pick" data-i="${i}">
            <span class="grow">${esc(ex.name || 'Choose exercise')}</span>
            <span class="muted small">${esc(groupOf.get(keyOf(ex.name)) || '')} ›</span>
          </button>
        </div>
        <div class="grid2">
          <label class="field"><span>Sets</span>
            <input type="number" inputmode="numeric" min="1" max="20" data-dex="${i}" data-k="sets" value="${esc(ex.sets)}"></label>
          <label class="field"><span>Reps</span>
            <input data-dex="${i}" data-k="reps" value="${esc(ex.reps)}" placeholder="8-10" autocomplete="off"></label>
        </div>
        <label class="field"><span>Notes <em>(optional)</em></span>
          <input data-dex="${i}" data-k="notes" value="${esc(ex.notes)}" placeholder="Seat 4, slow negatives…" autocomplete="off"></label>
        <div class="row-actions">
          <button class="btn small ghost" data-action="dex-move" data-i="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''}>Move up</button>
          <button class="btn small ghost" data-action="dex-move" data-i="${i}" data-dir="1" ${i === last ? 'disabled' : ''}>Move down</button>
          <span class="grow"></span>
          <button class="btn small ghost danger" data-action="dex-remove" data-i="${i}">Remove</button>
        </div>
      </div>`).join('')}
    <button class="btn block dashed" data-action="dex-add">+ Add exercise</button>
    <div class="stack"><button class="btn primary block big" data-action="tpl-save">Save split</button></div>
    ${isNew ? '' : '<button class="btn block ghost danger" data-action="tpl-delete">Delete split</button>'}`;

  return { title: isNew ? 'New split' : 'Edit split', tab: 'home', back: '#/', html };
}

/* ----- Active workout ----- */

function viewSession() {
  const a = state.active;
  if (!a) {
    return {
      title: 'Workout', tab: 'home', back: '#/',
      html: `<div class="card empty"><p>No workout in progress.</p>
        <div class="stack"><a class="btn primary block" href="#/">Pick a split</a></div></div>`,
    };
  }
  const p = activeProgress(a);
  const html = `
    <div class="session-head">
      <div class="sh-stats">
        <div><b id="elapsed">${fmtDuration(Date.now() - a.startedAt)}</b><span>Since ${fmtTime(a.startedAt)}</span></div>
        <div><b>${p.done}/${p.total}</b><span>Sets done</span></div>
        <div><b>${fmtCompact(p.volume)}</b><span>kg lifted</span></div>
      </div>
      <div class="bar"><i style="width:${p.pct}%"></i></div>
    </div>
    ${a.exercises.map(exerciseBlock).join('')}
    <button class="btn block dashed" data-action="ex-add">+ Add exercise</button>
    <label class="card field"><span>Workout notes</span>
      <textarea data-active="notes" rows="3" placeholder="How did it feel?">${esc(a.notes)}</textarea></label>
    <div class="stack">
      <button class="btn primary block big" data-action="finish">Finish workout</button>
      <button class="btn block ghost danger" data-action="discard">Discard workout</button>
    </div>`;
  return { title: a.templateName, tab: 'home', back: '#/', html };
}

function exerciseBlock(ex, ei) {
  const last = lastPerformance(ex.name);
  const done = ex.sets.filter((s) => s.done).length;
  const complete = ex.sets.length > 0 && done === ex.sets.length;
  const target = [ex.targetSets ? `${ex.targetSets} sets` : '', ex.targetReps ? `${ex.targetReps} reps` : ''].filter(Boolean).join(' × ');

  return `<section class="card exercise ${complete ? 'complete' : ''}" id="ex-${ei}">
    <div class="ex-head">
      <span class="ex-num">${String(ei + 1).padStart(2, '0')}</span>
      <div class="grow"><h3>${esc(ex.name)}</h3>${target ? `<div class="ex-target">Target ${esc(target)}</div>` : ''}</div>
      <span class="pill ${complete ? 'ok' : ''}">${done}/${ex.sets.length}</span>
    </div>
    ${ex.notes ? `<div class="note">${esc(ex.notes)}</div>` : ''}
    <div class="last">${last
      ? `<span class="tag">Last</span><span>${esc(setsSummary(last.sets))}</span><span class="muted">· ${daysAgo(last.date)}</span>`
      : '<span class="tag">New</span><span class="muted">First time doing this one</span>'}</div>
    <div class="sets">
      <div class="set-row head"><span>Set</span><span>kg</span><span>Reps</span><span></span></div>
      ${ex.sets.map((s, si) => `
        <div class="set-row ${s.done ? 'done' : ''}">
          <span class="set-no">${si + 1}</span>
          <input type="text" inputmode="decimal" autocomplete="off" aria-label="Set ${si + 1} kg"
            data-ei="${ei}" data-si="${si}" data-f="kg" value="${esc(s.kg)}" placeholder="${esc(refValue(ex, si, 'kg', last))}">
          <input type="text" inputmode="numeric" autocomplete="off" aria-label="Set ${si + 1} reps"
            data-ei="${ei}" data-si="${si}" data-f="reps" value="${esc(s.reps)}" placeholder="${esc(refValue(ex, si, 'reps', last) || ex.targetReps || '')}">
          <button class="check" data-action="set-toggle" data-ei="${ei}" data-si="${si}" aria-pressed="${s.done}" aria-label="Set ${si + 1} done">${CHECK_ICON}</button>
        </div>`).join('')}
    </div>
    <div class="row-actions">
      <button class="btn small ghost" data-action="set-add" data-ei="${ei}">+ Set</button>
      <button class="btn small ghost" data-action="set-remove" data-ei="${ei}" ${ex.sets.length <= 1 ? 'disabled' : ''}>− Set</button>
      <span class="grow"></span>
      <button class="btn small ghost danger" data-action="ex-remove" data-ei="${ei}">Remove</button>
    </div>
  </section>`;
}

function refreshPlaceholders(ei) {
  const ex = state.active.exercises[ei];
  const last = lastPerformance(ex.name);
  document.querySelectorAll(`#ex-${ei} input[data-f]`).forEach((inp) => {
    const f = inp.dataset.f;
    inp.placeholder = refValue(ex, +inp.dataset.si, f, last) || (f === 'reps' ? ex.targetReps || '' : '');
  });
}

/* ----- History ----- */

function viewHistory() {
  const mine = mySessions();
  if (!mine.length) {
    return {
      title: 'History', tab: 'history',
      html: `<div class="card empty"><h3>No workouts yet</h3>
        <p class="muted">Finished workouts show up here.</p></div>`,
    };
  }
  let html = '';
  let month = '';
  for (const s of mine) {
    const m = new Date(s.startedAt).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    if (m !== month) { html += `<div class="section-head"><h2>${esc(m)}</h2></div>`; month = m; }
    html += sessionCard(s);
  }
  return { title: 'History', tab: 'history', html };
}

const setLine = (x, i) => `<div class="set-line">
  <span class="set-no">${i + 1}</span>
  ${x.kg ? `<b>${fmtKg(x.kg)}</b><span class="unit">kg</span>` : '<b>BW</b>'}
  <span class="x">×</span><b>${esc(x.reps ?? '?')}</b>
</div>`;

function viewSessionDetail(id) {
  const s = state.sessions.find((x) => x.id === id);
  if (!s) return notFound('#/history');
  const st = sessionStats(s);
  const html = `
    <div class="hero">
      <div class="eyebrow">${fmtDate(s.startedAt)} · ${fmtTime(s.startedAt)}–${fmtTime(s.finishedAt)}</div>
    </div>
    <div class="card">
      <div class="stats">
        <div><b>${fmtDuration(s.finishedAt - s.startedAt)}</b><span>Duration</span></div>
        <div><b>${st.sets}</b><span>Sets</span></div>
        <div><b>${fmtNum(st.volume)}</b><span>kg volume</span></div>
      </div>
      ${s.notes ? `<div class="note">${esc(s.notes)}</div>` : ''}
    </div>
    ${s.exercises.map((ex) => `
      <div class="card">
        <div class="ex-head">
          <h3 class="grow"><a href="#/progress/${esc(encodeURIComponent(ex.name))}">${esc(ex.name)}</a></h3>
          ${isPR(ex, s) ? '<span class="pill pr">PR</span>' : ''}
        </div>
        <div class="set-lines">${ex.sets.map(setLine).join('')}</div>
      </div>`).join('')}
    <div class="stack">
      <a class="btn block" href="#/history/${esc(encodeURIComponent(s.id))}/edit">Edit workout</a>
      <button class="btn block ghost danger" data-action="session-delete" data-id="${esc(s.id)}">Delete workout</button>
    </div>`;
  return { title: s.templateName, tab: 'history', back: '#/history', html };
}

/* ----- Edit a finished workout ----- */

let sessionDraft = null; // everything as typed (strings), so nothing changes until Save

const REMOVE_ICON = '<svg viewBox="0 0 24 24"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>';
const pad2 = (n) => String(n).padStart(2, '0');
const dateValue = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const timeValue = (ts) => { const d = new Date(ts); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const minutesValue = (s) => String(Math.max(0, Math.round((s.finishedAt - s.startedAt) / 60000)));

function makeSessionDraft(s) {
  return {
    id: s.id,
    profileId: profileOf(s),
    date: dateValue(s.startedAt),
    time: timeValue(s.startedAt),
    minutes: minutesValue(s),
    notes: s.notes || '',
    exercises: s.exercises.map((ex) => ({
      ...ex,
      sets: ex.sets.map((x) => ({ kg: x.kg == null ? '' : String(x.kg), reps: x.reps == null ? '' : String(x.reps) })),
    })),
  };
}

function viewSessionEditor(id) {
  const s = state.sessions.find((x) => x.id === id);
  if (!s) return notFound('#/history');
  if (sessionDraft?.id !== id) sessionDraft = makeSessionDraft(s);
  const d = sessionDraft;
  const html = `
    <div class="card">
      <div class="grid2" style="margin-top:0">
        <label class="field"><span>Date</span><input type="date" data-sd="date" value="${esc(d.date)}" max="${dateValue(Date.now())}"></label>
        <label class="field"><span>Start time</span><input type="time" data-sd="time" value="${esc(d.time)}"></label>
      </div>
      <div class="grid2">
        <label class="field"><span>Duration (min)</span><input type="text" inputmode="numeric" autocomplete="off" data-sd="minutes" value="${esc(d.minutes)}"></label>
        ${state.profiles.length > 1 ? `<label class="field"><span>Person</span><select data-sd="profileId">
          ${state.profiles.map((p) => `<option value="${esc(p.id)}" ${p.id === d.profileId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>` : ''}
      </div>
      <label class="field"><span>Notes</span><textarea data-sd="notes" rows="2" maxlength="2000">${esc(d.notes)}</textarea></label>
    </div>
    ${d.exercises.map((ex, ei) => `
      <section class="card" id="edit-ex-${ei}">
        <div class="ex-head">
          <span class="ex-num">${pad2(ei + 1)}</span>
          <h3 class="grow">${esc(ex.name)}</h3>
        </div>
        <div class="sets">
          <div class="set-row head"><span>Set</span><span>kg</span><span>Reps</span><span></span></div>
          ${ex.sets.map((x, si) => `
            <div class="set-row">
              <span class="set-no">${si + 1}</span>
              <input type="text" inputmode="decimal" autocomplete="off" aria-label="${esc(ex.name)} set ${si + 1} kg"
                data-ei="${ei}" data-si="${si}" data-sf="kg" value="${esc(x.kg)}" placeholder="BW">
              <input type="text" inputmode="numeric" autocomplete="off" aria-label="${esc(ex.name)} set ${si + 1} reps"
                data-ei="${ei}" data-si="${si}" data-sf="reps" value="${esc(x.reps)}" placeholder="–">
              <button class="check" data-action="edit-set-remove" data-ei="${ei}" data-si="${si}" aria-label="Remove ${esc(ex.name)} set ${si + 1}">${REMOVE_ICON}</button>
            </div>`).join('')}
        </div>
        <div class="row-actions">
          <button class="btn small ghost" data-action="edit-set-add" data-ei="${ei}">+ Set</button>
          <span class="grow"></span>
          <button class="btn small ghost danger" data-action="edit-ex-remove" data-ei="${ei}">Remove</button>
        </div>
      </section>`).join('')}
    <button class="btn block dashed" data-action="edit-ex-add">+ Add exercise</button>
    <p id="edit-msg" class="auth-msg" role="alert"></p>
    <div class="stack">
      <button class="btn primary block big" data-action="edit-save">Save changes</button>
      <a class="btn block ghost" href="#/history/${esc(encodeURIComponent(s.id))}">Cancel</a>
    </div>`;
  return { title: `Edit ${s.templateName}`, tab: 'history', back: '#/history/' + encodeURIComponent(s.id), html };
}

/** Turns the draft into a workout, or returns { error, focus } when something typed isn't valid. */
function sessionFromDraft(d, s) {
  const start = d.date === dateValue(s.startedAt) && d.time === timeValue(s.startedAt)
    ? s.startedAt // untouched: keep the exact time
    : new Date(`${d.date}T${d.time}`).getTime();
  if (!Number.isFinite(start)) return { error: 'Fill in a valid date and start time.', focus: '[data-sd="date"]' };
  if (start > Date.now()) return { error: "The workout can't be in the future.", focus: '[data-sd="date"]' };
  const minutes = d.minutes.trim();
  if (!/^\d{1,4}$/.test(minutes) || +minutes > 1440) return { error: 'Enter the duration in whole minutes, from 0 to 1440.', focus: '[data-sd="minutes"]' };
  const length = minutes === minutesValue(s) ? s.finishedAt - s.startedAt : +minutes * 60000;

  const exercises = [];
  for (const [ei, ex] of d.exercises.entries()) {
    const sets = [];
    for (const [si, x] of ex.sets.entries()) {
      const at = (f) => `[data-sf="${f}"][data-ei="${ei}"][data-si="${si}"]`;
      const kg = x.kg.trim(), reps = x.reps.trim();
      if (kg && (!/^\d+([.,]\d+)?$/.test(kg) || parseKg(kg) > 1000)) return { error: `${ex.name}, set ${si + 1}: "${kg}" isn't a valid weight.`, focus: at('kg') };
      if (reps && (!/^\d+$/.test(reps) || +reps > 1000)) return { error: `${ex.name}, set ${si + 1}: "${reps}" isn't a valid number of reps.`, focus: at('reps') };
      if (kg || reps) sets.push({ kg: kg ? parseKg(kg) : null, reps: reps ? +reps : null });
    }
    if (sets.length) exercises.push({ ...ex, sets });
  }
  if (!exercises.length) return { error: 'Keep at least one set, or delete the workout instead.' };

  // Moved to someone else: link it to their split with the same name, if they have one.
  let templateId = s.templateId;
  if (d.profileId !== profileOf(s)) {
    templateId = state.templates.find((t) => profileOf(t) === d.profileId && keyOf(t.name) === keyOf(s.templateName))?.id || null;
  }
  return { session: { ...s, profileId: d.profileId, templateId, startedAt: start, finishedAt: start + length, notes: d.notes.trim(), exercises } };
}

/* ----- Progress ----- */

function viewProgress() {
  const list = exerciseIndex();
  if (!list.length) {
    return {
      title: 'Progress', tab: 'progress',
      html: `<div class="card empty"><h3>Nothing yet</h3>
        <p class="muted">Log a workout and each exercise's history and personal bests will appear here.</p></div>`,
    };
  }
  const html = list.map((e) => `
    <a class="card ex-row" href="#/progress/${esc(encodeURIComponent(e.name))}">
      <div class="grow"><h3>${esc(e.name)}</h3>
        <div class="muted small">${e.count} session${e.count === 1 ? '' : 's'} · last ${daysAgo(e.last)}</div></div>
      <div class="right">${e.bestKg ? `<b>${fmtKg(e.bestKg)}</b><span>Best kg</span>` : '<span>Bodyweight</span>'}</div>
    </a>`).join('');
  return { title: 'Progress', tab: 'progress', html };
}

function viewExercise(name) {
  const k = keyOf(name);
  const rows = [];
  for (const s of mySessions()) {
    const ex = s.exercises.find((e) => keyOf(e.name) === k);
    if (ex) rows.push({ s, ex });
  }
  if (!rows.length) return notFound('#/progress');

  let bestKg = 0, bestE1rm = 0;
  for (const { ex } of rows) for (const st of ex.sets) {
    bestKg = Math.max(bestKg, st.kg || 0);
    bestE1rm = Math.max(bestE1rm, e1rm(st.kg, st.reps));
  }

  const html = `
    <div class="card">
      <div class="stats">
        <div><b>${bestKg ? fmtKg(bestKg) : '–'}</b><span>Best kg</span></div>
        <div><b>${bestE1rm ? fmtKg(Math.round(bestE1rm * 2) / 2) : '–'}</b><span>Est. 1RM</span></div>
        <div><b>${rows.length}</b><span>Sessions</span></div>
      </div>
    </div>
    <div class="section-head"><h2>Every session</h2></div>
    ${rows.map(({ s, ex }) => {
      const top = ex.sets.reduce((b, x) => (!b || (x.kg || 0) > (b.kg || 0) || ((x.kg || 0) === (b.kg || 0) && (x.reps || 0) > (b.reps || 0)) ? x : b), null);
      return `<a class="card" href="#/history/${esc(encodeURIComponent(s.id))}">
        <div class="hist-row"><strong>${fmtDate(s.startedAt)}</strong>
          <span>${top ? esc(fmtSet(top)) : ''} ${isPR(ex, s) ? '<span class="pill pr">PR</span>' : ''}</span></div>
        <div class="hist-sets">${esc(setsSummary(ex.sets))}</div>
      </a>`;
    }).join('')}`;
  return { title: rows[0].ex.name, tab: 'progress', back: '#/progress', html };
}

/* ----- Settings ----- */

function viewExercises() {
  const custom = state.customExercises;
  const html = `
    <div class="card">
      <h3>Add a custom exercise</h3>
      <div class="stack">
        <label class="field"><span>Name</span><input id="custom-name" placeholder="e.g. Cable Y-Raise" autocomplete="off" enterkeyhint="done"></label>
        <label class="field"><span>Muscle group</span>${groupSelect('custom-group', 'Other')}</label>
        <button class="btn primary block" data-action="custom-add">Add exercise</button>
      </div>
    </div>
    <div class="section-head"><h2>Your custom exercises</h2></div>
    ${custom.length
      ? `<div class="card list-card">${custom.map((c) => `
          <div class="list-row">
            <div class="grow"><div>${esc(c.name)}</div><div class="muted small">${esc(c.group)}</div></div>
            <button class="btn small ghost danger" data-action="custom-delete" data-id="${esc(c.id)}">Delete</button>
          </div>`).join('')}</div>`
      : '<p class="muted small hint">None yet. Exercises you add here or from the exercise picker show up in this list.</p>'}
    <div class="section-head"><h2>Built-in library</h2><span class="muted small">${LIBRARY_COUNT} exercises</span></div>
    ${Object.entries(EXERCISE_LIBRARY).map(([g, names]) => `
      <details class="card lib-group">
        <summary><strong>${esc(g)}</strong><span class="muted small">${names.length} ›</span></summary>
        <ul>${names.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>
      </details>`).join('')}`;
  return { title: 'Exercises', tab: 'settings', back: '#/settings', html };
}

function viewSettings() {
  const linked = !!syncMeta().userId;
  const people = state.profiles.map((p) => {
    const splits = state.templates.filter((t) => profileOf(t) === p.id).length;
    const workouts = state.sessions.filter((s) => profileOf(s) === p.id).length;
    return `<div class="list-row">
      ${avatarHtml(p)}
      <div class="grow"><div>${esc(p.name)}${p.id === state.currentProfileId ? ' <span class="pill ok">Selected</span>' : ''}</div>
        <div class="muted small">${splits} split${splits === 1 ? '' : 's'} · ${workouts} workout${workouts === 1 ? '' : 's'}</div></div>
      <button class="btn small ghost" data-action="person-rename" data-id="${esc(p.id)}">Rename</button>
      ${state.profiles.length > 1 ? `<button class="btn small ghost danger" data-action="person-delete" data-id="${esc(p.id)}" aria-label="Delete ${esc(p.name)}">✕</button>` : ''}
    </div>`;
  }).join('');
  const html = `
    ${accountCardHtml()}
    <div class="card">
      <h3>People</h3>
      <p class="muted small" style="margin-top:6px">Everyone on this login has their own splits, workouts and progress. The exercise library is shared. Switch person with the avatar at the top.</p>
      <div class="people-list">${people}</div>
      <button class="btn block" data-action="person-add">+ Add person</button>
    </div>
    <a class="card ex-row settings-row" href="#/exercises">
      <div class="grow"><h3>Exercise library</h3>
        <div class="muted small">${LIBRARY_COUNT} built-in · ${state.customExercises.length} custom</div></div>
      <span class="muted">›</span>
    </a>
    <div class="card">
      <label class="field"><span>Rest timer (seconds)</span>
        <input type="number" inputmode="numeric" min="0" step="15" data-setting="restSeconds" value="${esc(state.settings.restSeconds)}"></label>
      <p class="muted small" style="margin-top:8px">Starts when you tick off a set. Set to 0 to turn it off.</p>
    </div>
    <div class="card">
      <h3>Backup</h3>
      <p class="muted small" style="margin-top:6px">${linked
        ? 'Your data is backed up in your account. You can also export a copy as a file. Importing a file adds it to your account.'
        : 'Your data lives in this browser on this device only. Export a backup now and then, and use Import to move your data to another device.'}</p>
      <div class="stack">
        <button class="btn block" data-action="export">Export backup</button>
        <label class="btn block">Import backup<input type="file" accept=".json,application/json" id="import-file" hidden></label>
      </div>
    </div>
    <div class="card">
      <h3>More</h3>
      <div class="stack">
        <button class="btn block" data-action="load-example">Add example Push / Pull / Legs splits</button>
        <button class="btn block ghost danger" data-action="wipe">Delete all data</button>
      </div>
    </div>
    <p class="muted small center">${esc(currentProfile().name)}: ${myTemplates().length} splits · ${mySessions().length} workouts logged</p>`;
  return { title: 'Settings', tab: 'settings', html };
}

function notFound(back) {
  return { title: 'Not found', tab: '', back, html: `<div class="card empty"><p>That page doesn't exist anymore.</p></div>` };
}

/* ---------------------------- Router ---------------------------- */

const app = document.getElementById('app');
const titleEl = document.getElementById('title');
const backEl = document.getElementById('back');

const profileChip = document.getElementById('profile-chip');

function render() {
  ensureProfiles();
  const me = currentProfile();
  profileChip.innerHTML = `${avatarHtml(me)}<span class="name">${esc(me.name)}</span>`;
  profileChip.setAttribute('aria-label', `${me.name} is selected. Switch person`);
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  let view;
  switch (parts[0]) {
    case 'template': view = viewTemplateEditor(parts[1] || 'new'); break;
    case 'session': view = viewSession(); break;
    case 'history':
      view = !parts[1] ? viewHistory() : parts[2] === 'edit' ? viewSessionEditor(parts[1]) : viewSessionDetail(parts[1]);
      break;
    case 'progress': view = parts[1] ? viewExercise(parts[1]) : viewProgress(); break;
    case 'settings': view = viewSettings(); break;
    case 'exercises': view = viewExercises(); break;
    default: view = viewHome();
  }
  titleEl.textContent = view.title;
  titleEl.classList.toggle('brand', view.title === 'Gym Tracker');
  document.title = view.title === 'Gym Tracker' ? 'Gym Tracker' : `${view.title} · Gym Tracker`;
  backEl.hidden = !view.back;
  if (view.back) backEl.href = view.back;
  app.innerHTML = view.html;
  document.querySelectorAll('.tabbar a').forEach((a) => {
    a.classList.toggle('active', a.dataset.tab === view.tab);
    a.classList.toggle('live', a.dataset.tab === 'home' && !!state.active);
  });
}

function go(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

window.addEventListener('hashchange', () => {
  if (!location.hash.startsWith('#/template')) { draft = null; draftFor = null; }
  if (sessionDraft && location.hash !== `#/history/${encodeURIComponent(sessionDraft.id)}/edit`) sessionDraft = null;
  if (picker) closePicker();
  if (!peopleEl.hidden) closePeople();
  render();
  window.scrollTo(0, 0);
});

/* ---------------------------- Exercise picker ---------------------------- */

const pickerEl = document.getElementById('picker');
const pickerSearch = document.getElementById('picker-search');
const pickerChips = document.getElementById('picker-groups');
const pickerList = document.getElementById('picker-list');
let picker = null; // { onPick, group, q, creating }

function openPicker(onPick) {
  picker = { onPick, group: 'All', q: '', creating: false };
  pickerSearch.value = '';
  pickerEl.hidden = false;
  document.body.classList.add('sheet-open');
  renderPicker();
  pickerList.scrollTop = 0;
  // Only auto-focus with a mouse; on phones the keyboard would cover the list.
  if (matchMedia('(pointer: fine)').matches) pickerSearch.focus();
}

function closePicker() {
  picker = null;
  pickerEl.hidden = true;
  pickerEl.classList.remove('creating');
  document.body.classList.remove('sheet-open');
}

function choosePicked(name) {
  const cb = picker.onPick;
  closePicker();
  cb(name);
}

function renderPicker() {
  const all = allExercises();
  const chips = ['All'];
  if (all.some((e) => e.custom)) chips.push('Custom');
  for (const g of GROUPS) if (all.some((e) => e.group === g)) chips.push(g);
  pickerChips.innerHTML = chips.map((g) =>
    `<button class="chip ${picker.group === g ? 'on' : ''}" data-action="picker-group" data-group="${esc(g)}">${esc(g)}</button>`).join('');
  pickerEl.classList.toggle('creating', picker.creating);
  renderPickerList(all);
}

function renderPickerList(all = allExercises()) {
  if (picker.creating) {
    const g = GROUPS.includes(picker.group) ? picker.group : 'Other';
    pickerList.innerHTML = `<div class="create-form">
      <h3>New custom exercise</h3>
      <div class="stack">
        <label class="field"><span>Name</span>
          <input id="create-name" value="${esc(picker.q.trim().replace(/(^|[\s-])([a-z])/g, (m, p, c) => p + c.toUpperCase()))}" placeholder="e.g. Cable Y-Raise" autocomplete="off" enterkeyhint="done"></label>
        <label class="field"><span>Muscle group</span>${groupSelect('create-group', g)}</label>
        <button class="btn primary block" data-action="picker-create-save">Add exercise</button>
        <button class="btn block ghost" data-action="picker-create-cancel">Back to list</button>
      </div>
    </div>`;
    return;
  }

  const q = picker.q.trim();
  let items = all.filter((e) => picker.group === 'All' || (picker.group === 'Custom' ? e.custom : e.group === picker.group));
  if (q) items = items.filter((e) => matchesQuery(e.name, q));
  const exact = q && all.some((e) => looseKey(e.name) === looseKey(q));
  const row = (e, showGroup) => `<button class="pick-item" data-action="picker-pick" data-name="${esc(e.name)}">
      <span class="grow">${esc(e.name)}</span>
      ${e.custom ? '<span class="pill">Custom</span>' : ''}
      ${showGroup ? `<span class="muted small">${esc(e.group)}</span>` : ''}
    </button>`;

  let html = q && !exact
    ? `<button class="pick-item pick-add" data-action="picker-create">+ Add “${esc(q)}” as a custom exercise</button>`
    : q ? '' : '<button class="pick-item pick-add" data-action="picker-create">+ Create a custom exercise</button>';

  if (q) {
    html += items.map((e) => row(e, true)).join('');
    if (!items.length && exact) html += '<p class="muted center pick-empty">That exercise is in a different group. Choose "All" to see it.</p>';
  } else {
    if (picker.group === 'All') {
      const byKey = new Map(all.map((e) => [keyOf(e.name), e]));
      const recent = recentExerciseNames().map((n) => byKey.get(keyOf(n))).filter(Boolean);
      if (recent.length) html += '<div class="pick-group">Recently used</div>' + recent.map((e) => row(e, true)).join('');
    }
    for (const g of GROUPS) {
      const list = items.filter((e) => e.group === g);
      if (list.length) html += `<div class="pick-group">${esc(g)}</div>` + list.map((e) => row(e, false)).join('');
    }
  }
  pickerList.innerHTML = html;
}

/* ---------------------------- Person switcher ---------------------------- */

const peopleEl = document.getElementById('people');
const peopleList = document.getElementById('people-list');

function openPeople() {
  ensureProfiles();
  peopleList.innerHTML = state.profiles.map((p) => {
    const on = p.id === state.currentProfileId;
    const workouts = state.sessions.filter((s) => profileOf(s) === p.id).length;
    return `<button class="person-option ${on ? 'on' : ''}" data-action="person-switch" data-id="${esc(p.id)}" aria-pressed="${on}">
      ${avatarHtml(p, 'lg')}
      <span class="grow"><b>${esc(p.name)}</b>
        <span class="muted small">${hasActiveWorkout(p.id) ? '<span class="live-note">Workout in progress</span>' : `${workouts} workout${workouts === 1 ? '' : 's'}`}</span></span>
      ${on ? '<span class="pill ok">Selected</span>' : ''}
    </button>`;
  }).join('') + `
    <button class="btn block dashed" data-action="person-add">+ Add person</button>
    <a class="btn small ghost block" href="#/settings">Manage people</a>`;
  peopleEl.hidden = false;
  document.body.classList.add('sheet-open');
}

function closePeople() {
  peopleEl.hidden = true;
  if (!picker) document.body.classList.remove('sheet-open');
}

/** Switch who's using this device. Each person keeps their own workout in progress. */
function switchProfile(id) {
  if (!state.profiles.some((p) => p.id === id) || id === state.currentProfileId) return;
  if (state.active) state.activeByProfile[state.currentProfileId] = state.active;
  else delete state.activeByProfile[state.currentProfileId];
  state.currentProfileId = id;
  state.active = state.activeByProfile[id] || null;
  delete state.activeByProfile[id];
  stopTimer();
  save();
  go('#/');
}

function addPerson() {
  const typed = prompt("New person's name");
  const name = (typed || '').trim().slice(0, 30);
  if (!name) return;
  const used = new Set(state.profiles.map((p) => p.color));
  let color = PROFILE_COLORS.findIndex((_, i) => !used.has(i));
  if (color < 0) color = state.profiles.length % PROFILE_COLORS.length;
  const person = { id: uid(), name, color };
  state.profiles.push(person);
  mark('profiles', person.id);

  const from = currentProfile();
  const splits = myTemplates();
  const n = splits.length;
  if (n && confirm(`Give ${name} a copy of ${from.name}'s ${n} split${n === 1 ? '' : 's'}?\n\n${name} can change their copies without affecting ${from.name}'s.`)) {
    for (const t of splits) {
      const copy = { ...clone(t), id: uid(), profileId: person.id };
      copy.exercises = copy.exercises.map((e) => ({ ...e, id: uid() }));
      state.templates.push(copy);
      mark('templates', copy.id);
    }
  }
  save();
  scheduleSync();
  switchProfile(person.id);
}

/* ---------------------------- Rest timer ---------------------------- */

const timerEl = document.getElementById('timer');
const timerText = document.getElementById('timer-text');
const timerLabel = document.getElementById('timer-label');
const timerBar = document.getElementById('timer-bar');
let timerEnd = null, timerTotal = 0, timerTick = null, timerHide = null;
let audioCtx = null;

function unlockAudio() {
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch { /* no audio available */ }
}
function beep() {
  if (!audioCtx) return;
  try {
    for (const [delay, freq] of [[0, 880], [0.25, 1175]]) {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      const t = audioCtx.currentTime + delay;
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.25, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      o.connect(g).connect(audioCtx.destination);
      o.start(t); o.stop(t + 0.22);
    }
  } catch { /* ignore */ }
}

function startTimer(seconds = state.settings.restSeconds) {
  if (!seconds) return;
  clearTimeout(timerHide);
  timerTotal = seconds * 1000;
  timerEnd = Date.now() + timerTotal;
  timerEl.classList.remove('hidden', 'over');
  document.body.classList.add('timer-on');
  clearInterval(timerTick);
  timerTick = setInterval(updateTimer, 250);
  updateTimer();
}
function stopTimer() {
  clearInterval(timerTick); clearTimeout(timerHide);
  timerEnd = null;
  timerEl.classList.add('hidden');
  document.body.classList.remove('timer-on');
}
function updateTimer() {
  if (!timerEnd) return;
  const left = timerEnd - Date.now();
  if (left <= 0) {
    clearInterval(timerTick);
    timerEnd = null;
    timerEl.classList.add('over');
    timerLabel.textContent = 'Rest over';
    timerText.textContent = 'Next set!';
    timerBar.style.width = '100%';
    beep();
    navigator.vibrate?.([200, 100, 200]);
    timerHide = setTimeout(stopTimer, 6000);
    return;
  }
  const sec = Math.ceil(left / 1000);
  timerLabel.textContent = 'Rest';
  timerText.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  timerBar.style.width = `${100 - (left / timerTotal) * 100}%`;
}

// keep the "started … · 34 min" line fresh
setInterval(() => {
  const el = document.getElementById('elapsed');
  if (el && state.active) el.textContent = fmtDuration(Date.now() - state.active.startedAt);
}, 15000);

/* ---------------------------- Actions ---------------------------- */

function startWorkout(templateId) {
  const t = state.templates.find((x) => x.id === templateId);
  if (!t) return;
  if (state.active) {
    if (!confirm(`"${state.active.templateName}" is still in progress.\n\nDiscard it and start "${t.name}" instead?`)) return;
  }
  state.active = {
    id: uid(),
    profileId: state.currentProfileId,
    templateId: t.id,
    templateName: t.name || 'Workout',
    startedAt: Date.now(),
    notes: '',
    exercises: t.exercises.filter((e) => e.name.trim()).map((e) => ({
      name: e.name.trim(),
      targetSets: e.sets,
      targetReps: e.reps,
      notes: e.notes || '',
      sets: Array.from({ length: Math.max(1, e.sets | 0) }, () => ({ kg: '', reps: '', done: false })),
    })),
  };
  save();
  go('#/session');
}

function finishWorkout() {
  const a = state.active;
  const exercises = a.exercises.map((ex) => ({
    name: ex.name.trim(),
    targetSets: ex.targetSets,
    targetReps: ex.targetReps,
    sets: ex.sets
      .map((s) => ({ kg: parseKg(s.kg), reps: parseReps(s.reps) }))
      .filter((s) => s.kg !== null || s.reps !== null),
  })).filter((ex) => ex.sets.length);

  if (!exercises.length) {
    if (confirm('No sets have been logged yet. Discard this workout?')) {
      state.active = null; save(); stopTimer(); go('#/');
    }
    return;
  }
  const open = a.exercises.reduce((n, ex) => n + ex.sets.filter((s) => !s.done && s.kg === '' && s.reps === '').length, 0);
  const msg = open ? `Finish workout? ${open} empty set${open === 1 ? '' : 's'} will be skipped.` : 'Finish and save this workout?';
  if (!confirm(msg)) return;

  const session = {
    id: a.id, profileId: a.profileId || state.currentProfileId,
    templateId: a.templateId, templateName: a.templateName,
    startedAt: a.startedAt, finishedAt: Date.now(), notes: a.notes.trim(), exercises,
  };
  state.sessions.unshift(session);
  state.sessions.sort((x, y) => y.startedAt - x.startedAt);
  state.active = null;
  markChanged('sessions', session.id);
  stopTimer();
  go('#/history/' + session.id);
}

function exportBackup() {
  const { sync, ...backup } = state; // sync bookkeeping belongs to this device only
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `gymtracker-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function importBackup(file) {
  try {
    if (file.size > 20 * 1024 * 1024) throw new Error('The file is too big to be a Gym Tracker backup.');
    const raw = JSON.parse(await file.text());
    if (!raw || !Array.isArray(raw.templates) || !Array.isArray(raw.sessions)) throw new Error('This is not a Gym Tracker backup file.');
    // Rebuild every record from scratch; anything malformed is dropped.
    const data = {
      // The automatic "Me" is left out: it's recreated when needed, and importing it could overwrite a real name.
      profiles: cleanList('profiles', list(raw.profiles, 1000).filter((p) => !p?.auto)),
      templates: cleanList('templates', raw.templates),
      sessions: cleanList('sessions', raw.sessions),
      customExercises: cleanList('customExercises', raw.customExercises),
      restSeconds: intIn(raw.settings?.restSeconds, 0, 3600, state.settings.restSeconds),
    };
    const skipped = raw.templates.length + raw.sessions.length + list(raw.customExercises, 100000).length
      - data.templates.length - data.sessions.length - data.customExercises.length;
    const counts = `${data.templates.length} splits · ${data.sessions.length} workouts`
      + (skipped ? `\n(${skipped} damaged item${skipped === 1 ? '' : 's'} will be skipped)` : '');

    if (syncMeta().userId) {
      // Signed in: merge into the account instead of wiping it.
      if (!confirm(`Add this backup to your account?\n\n${counts}\n\nItems that are already there get replaced by the backup's version. Nothing else is removed.`)) return;
      for (const [table, key] of Object.entries(SYNC_TABLES)) {
        for (const rec of data[key]) {
          const i = state[key].findIndex((r) => r.id === rec.id);
          if (i >= 0) state[key][i] = rec; else state[key].push(rec);
          mark(table, rec.id);
        }
      }
      scheduleSync(300);
    } else {
      if (!confirm(`Replace everything on this device with the backup?\n\n${counts}`)) return;
      state.profiles = data.profiles;
      state.activeByProfile = {};
      state.templates = data.templates;
      state.sessions = data.sessions;
      state.customExercises = data.customExercises;
    }
    state.settings.restSeconds = data.restSeconds;
    state.sessions.sort((x, y) => y.startedAt - x.startedAt);
    save();
    alert('Backup imported.');
    go('#/');
  } catch (err) {
    alert('Import failed: ' + err.message);
  }
}

const actions = {
  // people
  'people-open'() { openPeople(); },
  'people-close'() { closePeople(); },
  'person-switch'(el) { closePeople(); switchProfile(el.dataset.id); },
  'person-add'() { closePeople(); addPerson(); },
  'person-rename'(el) {
    const p = state.profiles.find((x) => x.id === el.dataset.id);
    if (!p) return;
    const name = (prompt('Name', p.name) || '').trim().slice(0, 30);
    if (!name || name === p.name) return;
    p.name = name;
    delete p.auto; // a renamed default person is uploaded like any other
    markChanged('profiles', p.id);
    render();
  },
  'person-delete'(el) {
    const p = state.profiles.find((x) => x.id === el.dataset.id);
    if (!p || state.profiles.length <= 1) return;
    const theirs = (items) => items.filter((r) => profileOf(r) === p.id);
    const splits = theirs(state.templates), workouts = theirs(state.sessions);
    if (!confirm(`Delete ${p.name} and all of their data?\n\n${splits.length} splits and ${workouts.length} workouts will be removed${syncMeta().userId ? ', on this device and in your account' : ''}.`)) return;
    if (!confirm(`Are you sure? ${p.name}'s data can't be recovered.`)) return;
    for (const t of splits) mark('templates', t.id);
    for (const s of workouts) mark('sessions', s.id);
    state.templates = state.templates.filter((t) => profileOf(t) !== p.id);
    state.sessions = state.sessions.filter((s) => profileOf(s) !== p.id);
    state.profiles = state.profiles.filter((x) => x.id !== p.id);
    mark('profiles', p.id);
    delete state.activeByProfile[p.id];
    if (state.currentProfileId === p.id) {
      state.active = null;
      stopTimer();
      ensureProfiles(); // selects someone else
    }
    save();
    scheduleSync();
    render();
  },

  'load-example'() { addExampleSplits(); go('#/'); },
  start(el) { startWorkout(el.dataset.id); },

  // template editor
  'dex-add'() {
    openPicker((name) => {
      draft.exercises.push(newDraftExercise(name));
      render();
      app.querySelectorAll('.pick-btn')[draft.exercises.length - 1]?.scrollIntoView({ block: 'center' });
    });
  },
  'dex-pick'(el) {
    const i = +el.dataset.i;
    openPicker((name) => { draft.exercises[i].name = name; render(); });
  },
  'dex-remove'(el) { draft.exercises.splice(+el.dataset.i, 1); render(); },
  'dex-move'(el) {
    const i = +el.dataset.i, j = i + +el.dataset.dir;
    [draft.exercises[i], draft.exercises[j]] = [draft.exercises[j], draft.exercises[i]];
    render();
  },
  'tpl-save'() {
    const t = clone(draft);
    t.name = t.name.trim();
    if (!t.name) { alert('Give your split a name.'); app.querySelector('[data-draft="name"]')?.focus(); return; }
    t.exercises = t.exercises
      .filter((e) => e.name.trim())
      .map((e) => ({ ...e, name: e.name.trim(), sets: Math.min(20, Math.max(1, parseInt(e.sets, 10) || 1)), reps: String(e.reps).trim(), notes: String(e.notes || '').trim() }));
    const i = state.templates.findIndex((x) => x.id === t.id);
    if (i >= 0) state.templates[i] = t; else state.templates.push(t);
    markChanged('templates', t.id);
    draft = null; draftFor = null;
    go('#/');
  },
  'tpl-delete'() {
    if (!confirm(`Delete the split "${draft.name || 'Untitled'}"? Logged workouts are kept.`)) return;
    state.templates = state.templates.filter((x) => x.id !== draft.id);
    markChanged('templates', draft.id);
    draft = null; draftFor = null;
    go('#/');
  },

  // active workout
  'set-toggle'(el) {
    unlockAudio();
    const ex = state.active.exercises[+el.dataset.ei];
    const si = +el.dataset.si;
    const s = ex.sets[si];
    if (!s.done) {
      // Ticking an empty set means "same as suggested".
      const last = lastPerformance(ex.name);
      if (s.kg === '') s.kg = refValue(ex, si, 'kg', last);
      if (s.reps === '') s.reps = refValue(ex, si, 'reps', last);
      s.done = true;
      startTimer();
    } else {
      s.done = false;
    }
    save();
    render();
  },
  'set-add'(el) {
    state.active.exercises[+el.dataset.ei].sets.push({ kg: '', reps: '', done: false });
    save(); render();
  },
  'set-remove'(el) {
    const sets = state.active.exercises[+el.dataset.ei].sets;
    if (sets.length > 1) sets.pop();
    save(); render();
  },
  'ex-add'() {
    openPicker((name) => {
      state.active.exercises.push({ name, targetSets: 3, targetReps: '', notes: '', sets: [0, 1, 2].map(() => ({ kg: '', reps: '', done: false })) });
      save(); render();
      document.getElementById(`ex-${state.active.exercises.length - 1}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  },

  // exercise picker
  'picker-close'() { closePicker(); },
  'picker-group'(el) { picker.group = el.dataset.group; renderPicker(); pickerList.scrollTop = 0; },
  'picker-pick'(el) { choosePicked(el.dataset.name); },
  'picker-create'() {
    picker.creating = true;
    renderPicker();
    const input = document.getElementById('create-name');
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  },
  'picker-create-cancel'() { picker.creating = false; renderPicker(); },
  'picker-create-save'() {
    const r = addCustomExercise(document.getElementById('create-name').value, document.getElementById('create-group').value);
    if (r.error) { alert(r.error); return; }
    choosePicked(r.name);
  },

  // exercise library page
  'custom-add'() {
    const input = document.getElementById('custom-name');
    const r = addCustomExercise(input.value, document.getElementById('custom-group').value);
    if (r.error) { alert(r.error); input.focus(); return; }
    if (r.existed) { alert(`"${r.name}" is already in your exercise list.`); return; }
    render();
  },
  'custom-delete'(el) {
    const c = state.customExercises.find((x) => x.id === el.dataset.id);
    if (!c || !confirm(`Remove "${c.name}" from your exercises? Splits and logged workouts that use it stay as they are.`)) return;
    state.customExercises = state.customExercises.filter((x) => x.id !== c.id);
    markChanged('custom_exercises', c.id);
    render();
  },
  'ex-remove'(el) {
    const ei = +el.dataset.ei;
    if (!confirm(`Remove ${state.active.exercises[ei].name} from this workout?`)) return;
    state.active.exercises.splice(ei, 1);
    save(); render();
  },
  finish() { finishWorkout(); },
  discard() {
    if (!confirm('Discard this workout? Nothing from it will be saved.')) return;
    state.active = null; save(); stopTimer(); go('#/');
  },

  // timer
  'timer-add'() {
    if (timerEnd) { timerEnd += 15000; timerTotal += 15000; updateTimer(); }
    else startTimer(15);
  },
  'timer-skip'() { stopTimer(); },

  // history
  'edit-set-add'(el) {
    const sets = sessionDraft.exercises[+el.dataset.ei].sets;
    sets.push({ ...(sets[sets.length - 1] || { kg: '', reps: '' }) }); // start from the previous set
    render();
  },
  'edit-set-remove'(el) {
    const ei = +el.dataset.ei, sets = sessionDraft.exercises[ei].sets;
    sets.splice(+el.dataset.si, 1);
    if (!sets.length) sessionDraft.exercises.splice(ei, 1);
    render();
  },
  'edit-ex-remove'(el) { sessionDraft.exercises.splice(+el.dataset.ei, 1); render(); },
  'edit-ex-add'() {
    openPicker((name) => {
      sessionDraft.exercises.push({ name, targetSets: 0, targetReps: '', sets: [{ kg: '', reps: '' }] });
      render();
      document.getElementById(`edit-ex-${sessionDraft.exercises.length - 1}`)?.scrollIntoView({ block: 'center' });
    });
  },
  'edit-save'() {
    const i = state.sessions.findIndex((s) => s.id === sessionDraft.id);
    if (i < 0) { alert('This workout was deleted on another device.'); go('#/history'); return; }
    const r = sessionFromDraft(sessionDraft, state.sessions[i]);
    if (r.error) {
      document.getElementById('edit-msg').textContent = r.error;
      app.querySelector(r.focus || '[data-action="edit-save"]')?.focus();
      return;
    }
    state.sessions[i] = r.session;
    state.sessions.sort((x, y) => y.startedAt - x.startedAt);
    markChanged('sessions', r.session.id);
    // If it now belongs to someone else, it's no longer in this person's history.
    go(profileOf(r.session) === state.currentProfileId ? '#/history/' + encodeURIComponent(r.session.id) : '#/history');
  },
  'session-delete'(el) {
    if (!confirm('Delete this workout from your history? This cannot be undone.')) return;
    state.sessions = state.sessions.filter((s) => s.id !== el.dataset.id);
    markChanged('sessions', el.dataset.id);
    go('#/history');
  },

  // settings
  export() { exportBackup(); },
  wipe() {
    const linked = !!syncMeta().userId;
    const what = linked
      ? 'Delete ALL splits, workouts and custom exercises, on this device AND in your account?'
      : 'Delete ALL splits and workouts on this device? Export a backup first if you want to keep them.';
    if (!confirm(what)) return;
    if (!confirm('Are you sure? This cannot be undone.')) return;
    if (linked) {
      // Record a deletion for every item so the account (and other devices) drop them too.
      for (const [table, key] of Object.entries(SYNC_TABLES)) {
        const ids = state[key].map((r) => r.id);
        state[key] = [];
        ids.forEach((id) => mark(table, id));
      }
      state.active = null;
      save();
      scheduleSync(0);
    } else {
      state = defaultState();
      save();
    }
    stopTimer();
    go('#/');
  },
};

document.addEventListener('click', (e) => {
  if (e.target === pickerEl) { closePicker(); return; } // tap on the dimmed backdrop
  if (e.target === peopleEl) { closePeople(); return; }
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const fn = actions[el.dataset.action] || syncActions[el.dataset.action];
  if (fn) { e.preventDefault(); fn(el); }
});

// Forms only exist so Enter submits and password managers work; buttons do the work.
document.addEventListener('submit', (e) => e.preventDefault());

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t === pickerSearch && picker) {
    picker.q = t.value;
    renderPickerList();
    pickerList.scrollTop = 0;
  } else if (t.dataset.f && state.active) {
    const ei = +t.dataset.ei;
    state.active.exercises[ei].sets[+t.dataset.si][t.dataset.f] = t.value.trim();
    save();
    refreshPlaceholders(ei);
  } else if (t.dataset.active === 'notes' && state.active) {
    state.active.notes = t.value;
    save();
  } else if (t.dataset.sd && sessionDraft) {
    sessionDraft[t.dataset.sd] = t.value;
  } else if (t.dataset.sf && sessionDraft) {
    sessionDraft.exercises[+t.dataset.ei].sets[+t.dataset.si][t.dataset.sf] = t.value;
  } else if (t.dataset.draft && draft) {
    draft[t.dataset.draft] = t.value;
  } else if (t.dataset.dex && draft) {
    draft.exercises[+t.dataset.dex][t.dataset.k] = t.value;
  } else if (t.dataset.setting) {
    state.settings[t.dataset.setting] = Math.max(0, parseInt(t.value, 10) || 0);
    save();
  }
});

document.addEventListener('change', (e) => {
  if (e.target.id === 'import-file' && e.target.files[0]) {
    importBackup(e.target.files[0]);
    e.target.value = '';
  }
});

// Enter in a set's kg field jumps to its reps field, reps → next set's kg.
document.addEventListener('keydown', (e) => {
  if (picker && e.key === 'Escape') { closePicker(); return; }
  if (!peopleEl.hidden && e.key === 'Escape') { closePeople(); return; }
  if (e.key === 'Enter') {
    const id = e.target.id;
    if (id === 'picker-search') {
      // Enter picks the first match, or offers to create it when nothing matches.
      e.preventDefault();
      const target = pickerList.querySelector('[data-action="picker-pick"]') || pickerList.querySelector('.pick-add');
      target?.click();
      return;
    }
    if (id === 'create-name') { e.preventDefault(); actions['picker-create-save'](); return; }
    if (id === 'custom-name') { e.preventDefault(); actions['custom-add'](); return; }
  }
  if (e.key !== 'Enter' || !(e.target.dataset.f || e.target.dataset.sf)) return;
  e.preventDefault();
  const inputs = [...app.querySelectorAll('input[data-f], input[data-sf]')];
  const next = inputs[inputs.indexOf(e.target) + 1];
  if (next) next.focus(); else e.target.blur();
});

render();
initSync();
