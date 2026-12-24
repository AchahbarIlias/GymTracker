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
    active: null,  // the workout in progress on this device, for everyone in it (see workout.js)
    customExercises: [], // { id, name, group, timed? }, shared by everyone
    sync: freshSyncMeta(), // cloud sync bookkeeping, see sync.js
  };
}

function loadState() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return defaultState();
  try {
    return { ...defaultState(), ...JSON.parse(raw) };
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
// Blue, pink, orange, violet, yellow. No green: that means "done".
const PROFILE_COLORS = ['#5eb0ff', '#ff7db8', '#ff9a5c', '#b39bff', '#ffd23f'];
const CHART_COLORS = ['#3d8fe0', '#d9588f', '#d0672f', '#8f6fe0', '#a88a1c'];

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

/** { kg, reps } and, for exercises done for time, min. Older versions logged those minutes as reps. */
function cleanSet(st, name) {
  const set = { kg: finite(st?.kg), reps: Number.isInteger(st?.reps) ? st.reps : null };
  const min = finite(st?.min);
  if (min !== null) set.min = min;
  else if (set.reps !== null && TIMED.has(keyOf(name))) { set.min = set.reps; set.reps = null; }
  return set;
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
      sets: list(ex?.sets, 60).map((st) => cleanSet(st, ex?.name)).filter((st) => st.kg !== null || st.reps !== null || st.min !== undefined),
    })).filter((ex) => ex.name && ex.sets.length),
  };
}

function cleanCustomExercise(c) {
  const name = txt(c?.name, 80).trim();
  if (!c || !isId(c.id) || !name) return null;
  return { id: c.id, name, group: GROUPS.includes(c.group) ? c.group : 'Other', ...(c.timed === true ? { timed: true } : {}) };
}

const CLEANERS = { templates: cleanTemplate, sessions: cleanSession, customExercises: cleanCustomExercise, profiles: cleanProfile };
const cleanList = (key, items) => list(items, 100000).map(CLEANERS[key]).filter(Boolean);

/* ---------------------------- People ----------------------------
   One login can hold several people. Each has their own splits and workouts;
   the exercise library is shared. Which person is selected is per device. */

/** Makes sure there's always at least one person, and a valid one is selected. */
function ensureProfiles() {
  if (!Array.isArray(state.profiles)) state.profiles = [];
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
  }
  upgradeActive();
  pruneActive();
}

const currentProfile = () => state.profiles.find((p) => p.id === state.currentProfileId) || state.profiles[0];
const mySessions = () => state.sessions.filter((s) => profileOf(s) === state.currentProfileId);
const profileColor = (p) => PROFILE_COLORS[p?.color ?? 0] || PROFILE_COLORS[0];
const avatarHtml = (p, cls = '') =>
  `<span class="avatar ${cls}" style="--c:${profileColor(p)}" aria-hidden="true">${esc((p?.name || '?').trim().charAt(0).toUpperCase())}</span>`;
const fmtKg = (n) => String(Math.round(n * 100) / 100);
const fmtNum = (n) => Math.round(n).toLocaleString();
// These return plain text: callers must pass the result through esc() before putting it in HTML.
/** 3 → "3", 1.5 → "1:30" */
function fmtMin(m) {
  const s = Math.round(m * 60);
  return s % 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : String(s / 60);
}
const fmtSet = (s) => (s.min !== undefined ? `${s.kg ? fmtKg(s.kg) + ' kg · ' : ''}${fmtMin(s.min)} min` : `${s.kg ? fmtKg(s.kg) + ' kg' : 'BW'} × ${s.reps ?? '?'}`);
const setsSummary = (sets) => sets.map((s) => (s.min !== undefined ? fmtSet(s) : `${s.kg ? fmtKg(s.kg) : 'BW'}×${s.reps ?? '?'}`)).join(', ');
/** A split's target: "10" for reps, "10 min" for exercises done for time. */
const fmtTarget = (name, reps) => (isTimed(name) && /^\d[\d.,:+-]*$/.test(reps) ? `${reps} min` : String(reps ?? ''));

/** Reads one set as typed. Returns { set } (null when empty) or { error, field }. */
function readSet(x) {
  const kg = (x.kg || '').trim(), reps = (x.reps || '').trim(), min = (x.min || '').trim();
  if (kg && (!/^\d+([.,]\d+)?$/.test(kg) || parseKg(kg) > 1000)) return { error: `"${kg}" isn't a valid weight.`, field: 'kg' };
  if (reps && (!/^\d+$/.test(reps) || +reps > 1000)) return { error: `"${reps}" isn't a valid number of reps.`, field: 'reps' };
  const clock = min.match(/^(\d{1,3}):([0-5]\d)$/);
  if (min && !clock && !/^\d{1,3}([.,]\d+)?$/.test(min)) return { error: `"${min}" isn't a valid time. Type minutes, like 3 or 1:30.`, field: 'min' };
  if (!kg && !reps && !min) return { set: null };
  const set = { kg: kg ? parseKg(kg) : null, reps: reps ? +reps : null };
  if (min) set.min = clock ? +clock[1] + clock[2] / 60 : parseKg(min);
  return { set };
}

function fmtDate(ts) {
  const d = new Date(ts);
  const opts = { weekday: 'short', day: 'numeric', month: 'short' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString(undefined, opts);
}
const fmtTime = (ts) => new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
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

/** Someone's most recent finished session that contains this exercise. */
function lastPerformance(name, pid = state.currentProfileId) {
  const k = keyOf(name);
  for (const s of state.sessions) {
    if (profileOf(s) !== pid) continue;
    const ex = s.exercises.find((e) => keyOf(e.name) === k);
    if (ex && ex.sets.length) return { date: s.startedAt, sets: ex.sets };
  }
  return null;
}

/** Suggested value for a set: the latest value entered this workout, else the same set last time. */
function refValue(ex, si, field, last) {
  for (let j = si - 1; j >= 0; j--) {
    if (ex.sets[j][field]) return String(ex.sets[j][field]);
  }
  const ls = last?.sets;
  if (ls?.length) {
    const s = ls[Math.min(si, ls.length - 1)];
    if (s[field] != null) return field === 'min' ? fmtMin(s.min) : String(s[field]);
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
  Cardio: ['Stairmaster', 'Rowing Machine', 'Treadmill', 'Stationary Bike', 'Elliptical'],
  'Full body': ['Power Clean', 'Clean and Jerk', 'Snatch', 'Kettlebell Swing', 'Thruster', "Farmer's Carry", 'Sled Push', 'Burpee'],
};
const GROUPS = [...Object.keys(EXERCISE_LIBRARY), 'Other'];
// Logged in minutes instead of kg and reps. Custom exercises can be too (timed: true).
const TIMED = new Set([...EXERCISE_LIBRARY.Cardio, 'Plank', 'Side Plank', 'Dead Hang'].map(keyOf));
const isTimed = (name) => TIMED.has(keyOf(name)) || state.customExercises.some((c) => c.timed && keyOf(c.name) === keyOf(name));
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

function addCustomExercise(rawName, group, timed = false) {
  const name = String(rawName || '').trim().replace(/\s+/g, ' ');
  if (!name) return { error: 'Give the exercise a name.' };
  const existing = allExercises().find((e) => looseKey(e.name) === looseKey(name));
  if (existing && (!existing.custom || existing.id)) return { name: existing.name, existed: true };
  const rec = { id: uid(), name, group: GROUPS.includes(group) ? group : 'Other', ...(timed ? { timed: true } : {}) };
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
  for (const s of state.sessions) {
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

const timedSelect = (id) => `<select id="${id}"><option value="">kg and reps</option><option value="1">Minutes</option></select>`;

/** Every logged exercise with each person's best: [{ name, last, by: { profileId: { kg, reps, min } } }]. */
function exerciseIndex() {
  const map = new Map();
  for (const s of state.sessions) {
    for (const ex of s.exercises) {
      const k = keyOf(ex.name);
      let e = map.get(k);
      if (!e) map.set(k, (e = { name: ex.name.trim(), last: s.startedAt, by: {} }));
      e.last = Math.max(e.last, s.startedAt);
      const best = (e.by[profileOf(s)] ||= { kg: 0, reps: 0, min: 0 });
      for (const x of ex.sets) for (const f of ['kg', 'reps', 'min']) best[f] = Math.max(best[f], x[f] || 0);
    }
  }
  return [...map.values()].sort((a, b) => b.last - a.last);
}
const bestText = (b) => (b.kg ? `${fmtKg(b.kg)} kg` : b.min ? `${fmtMin(b.min)} min` : `${b.reps} reps`);

/** True when this session's heaviest set (or longest time) beats every earlier session of the exercise. */
function isPR(ex, session) {
  const field = ex.sets.some((x) => x.kg) ? 'kg' : 'min';
  const topOf = (sets) => Math.max(0, ...sets.map((x) => x[field] || 0));
  const top = topOf(ex.sets);
  if (!top) return false;
  let prevBest = null;
  for (const s of state.sessions) {
    if (profileOf(s) !== profileOf(session)) continue;
    if (s.startedAt >= session.startedAt) continue;
    const e = s.exercises.find((x) => keyOf(x.name) === keyOf(ex.name));
    if (e) prevBest = Math.max(prevBest ?? 0, topOf(e.sets));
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
      id: uid(), profileId: state.profiles[0].id, name, // the others follow the first person until it's edited
      exercises: exercises.map(([n, sets, reps]) => ({ id: uid(), name: n, sets, reps, notes: '' })),
    };
    state.templates.push(t);
    mark('templates', t.id);
  }
  save();
  scheduleSync();
}

/* ---------------------------- Views ---------------------------- */

const EDIT_ICON = '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/></svg>';
const fmtCompact = (n) => (n >= 10000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : fmtNum(n));

/* ----- Progress ----- */

function mondayOf(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

/** Total kg for each of the last 12 weeks, starting no earlier than the first workout. */
function weeklyTotals() {
  const all = workouts();
  if (!all.length) return [];
  const first = mondayOf(all[all.length - 1].startedAt).getTime();
  const weeks = [];
  const start = mondayOf(Date.now());
  while (weeks.length < 12 && start.getTime() >= first) {
    const end = new Date(start); end.setDate(end.getDate() + 7);
    const inWeek = all.filter((w) => w.startedAt >= start && w.startedAt < end);
    const each = state.profiles.length > 1 ? state.profiles.map((p) => `${p.name} ${fmtNum(inWeek.reduce((n, w) => n + (w.by[p.id] ? sessionStats(w.by[p.id]).volume : 0), 0))}`) : [];
    weeks.unshift({
      t: start.getTime(),
      v: Math.round(inWeek.reduce((n, w) => n + workoutVolume(w), 0)),
      title: `Week of ${start.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`,
      sub: [`${inWeek.length} workout${inWeek.length === 1 ? '' : 's'}`, ...each].join(' · '),
    });
    start.setDate(start.getDate() - 7);
  }
  return weeks;
}

function weeklyChartHtml() {
  const weeks = weeklyTotals();
  const ready = weeks.filter((w) => w.v > 0).length >= 2;
  return `<div class="card">
    <h3>Total kg per week</h3>
    ${ready ? `${chartBox({ type: 'columns', label: 'Total kg lifted per week', unit: 'kg', points: weeks })}
      <details class="chart-table"><summary>Show as table</summary>
        <table><thead><tr><th>Week of</th><th>Workouts</th><th>kg</th></tr></thead><tbody>
          ${[...weeks].reverse().map((w) => `<tr><td>${esc(w.title.replace('Week of ', ''))}</td><td>${parseInt(w.sub, 10)}</td><td>${fmtNum(w.v)}</td></tr>`).join('')}
        </tbody></table>
      </details>` : '<p class="muted small chart-hint">Your chart starts once you have lifted weights in two different weeks.</p>'}
  </div>`;
}

// What an exercise chart can show. Each takes one workout's sets and returns a number, or 0 for "nothing to plot".
const CHART_METRICS = {
  weight: { name: 'Weight', title: 'Heaviest set', unit: 'kg', of: (sets) => Math.max(0, ...sets.map((x) => x.kg || 0)) },
  e1rm: { name: 'Est. 1RM', title: 'Estimated one-rep max', unit: 'kg', of: (sets) => Math.round(Math.max(0, ...sets.map((x) => e1rm(x.kg, x.reps))) * 2) / 2 },
  volume: { name: 'Total kg', title: 'Total kg per workout', unit: 'kg', of: (sets) => sets.reduce((n, x) => n + (x.kg || 0) * (x.reps || 0), 0) },
  reps: { name: 'Reps', title: 'Most reps in a set', unit: 'reps', of: (sets) => Math.max(0, ...sets.map((x) => x.reps || 0)) },
  min: { name: 'Minutes', title: 'Longest time', unit: 'min', of: (sets) => Math.max(0, ...sets.map((x) => x.min || 0)) },
};
let chartMetric = 'weight'; // stays selected while you look at different exercises

/** rows: [{ s, ex }], newest first, as in viewExercise. */
function exerciseChartHtml(rows) {
  const series = Object.fromEntries(Object.entries(CHART_METRICS).map(([key, m]) => [key,
    [...rows].reverse().map(({ s, ex }) => ({ t: s.startedAt, v: m.of(ex.sets), title: fmtDate(s.startedAt), sub: setsSummary(ex.sets) })).filter((p) => p.v > 0)]));
  const keys = Object.keys(CHART_METRICS).filter((k) => series[k].length);
  if (!keys.length) return '';
  const current = keys.includes(chartMetric) ? chartMetric : keys[0];
  const m = CHART_METRICS[current], points = series[current];
  return `${keys.length > 1 ? `<div class="metric-chips" role="group" aria-label="What the chart shows">${keys.map((k) =>
    `<button class="chip ${k === current ? 'on' : ''}" data-action="chart-metric" data-metric="${k}" aria-pressed="${k === current}">${CHART_METRICS[k].name}</button>`).join('')}</div>` : ''}
  <div class="card">
    <h3>${m.title}</h3>
    ${points.length >= 2 ? chartBox({ type: 'line', label: `${rows[0].ex.name}: ${m.title.toLowerCase()}`, unit: m.unit, points })
      : `<p class="muted small chart-hint">${chartNum(points[0].v)} ${m.unit} so far. Your chart starts after one more workout with this exercise.</p>`}
  </div>`;
}

function viewProgress() {
  const list = exerciseIndex();
  if (!list.length) {
    return {
      title: 'Progress', tab: 'progress',
      html: `<div class="card empty"><h3>Nothing yet</h3>
        <p class="muted">Log a workout and each exercise's history and personal bests will appear here.</p></div>`,
    };
  }
  const html = `${weeklyChartHtml()}<div class="section-head"><h2>Exercises</h2></div>` + list.map((e) => `
    <a class="card ex-row" href="#/progress/${esc(encodeURIComponent(e.name))}">
      <div class="grow"><h3>${esc(e.name)}</h3>
        <div class="muted small">Last ${daysAgo(e.last)}</div></div>
      <div class="bests">${state.profiles.map((p) => `<div style="--c:${profileColor(p)}"><b>${e.by[p.id] ? esc(bestText(e.by[p.id])) : '–'}</b>${state.profiles.length > 1 ? `<span>${esc(p.name)}</span>` : ''}</div>`).join('')}</div>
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
  if (!rows.length) {
    return {
      title: name, tab: 'progress', back: '#/progress', who: true,
      html: `${whoSwitch()}<div class="card empty"><h3>Nothing yet</h3><p class="muted">${esc(currentProfile().name)} hasn't logged this exercise.</p></div>`,
    };
  }

  let bestKg = 0, bestE1rm = 0, bestMin = 0, totalMin = 0;
  for (const { ex } of rows) for (const st of ex.sets) {
    bestKg = Math.max(bestKg, st.kg || 0);
    bestE1rm = Math.max(bestE1rm, e1rm(st.kg, st.reps));
    bestMin = Math.max(bestMin, st.min || 0);
    totalMin += st.min || 0;
  }

  const html = `
    ${whoSwitch()}
    <div class="card">
      <div class="stats">
        ${bestMin && !bestKg ? `<div><b>${fmtMin(bestMin)}</b><span>Longest min</span></div>
        <div><b>${fmtNum(totalMin)}</b><span>Total min</span></div>` : `<div><b>${bestKg ? fmtKg(bestKg) : '–'}</b><span>Best kg</span></div>
        <div><b>${bestE1rm ? fmtKg(Math.round(bestE1rm * 2) / 2) : '–'}</b><span>Est. 1RM</span></div>`}
        <div><b>${rows.length}</b><span>Sessions</span></div>
      </div>
    </div>
    ${exerciseChartHtml(rows)}
    <div class="section-head"><h2>Every session</h2></div>
    ${rows.map(({ s, ex }) => {
      const top = ex.sets.reduce((b, x) => (!b || (x.kg || 0) > (b.kg || 0) || ((x.kg || 0) === (b.kg || 0) && (x.min || x.reps || 0) > (b.min || b.reps || 0)) ? x : b), null);
      return `<a class="card" href="#/history/${esc(encodeURIComponent(s.id))}">
        <div class="hist-row"><strong>${fmtDate(s.startedAt)}</strong>
          <span>${top ? esc(fmtSet(top)) : ''} ${isPR(ex, s) ? '<span class="pill pr">PR</span>' : ''}</span></div>
        <div class="hist-sets">${esc(setsSummary(ex.sets))}</div>
        ${CHART_METRICS.volume.of(ex.sets) ? `<div class="hist-sets">Est. 1RM ${fmtKg(CHART_METRICS.e1rm.of(ex.sets))} kg · ${fmtNum(CHART_METRICS.volume.of(ex.sets))} kg total</div>` : ''}
      </a>`;
    }).join('')}`;
  return { title: rows[0].ex.name, tab: 'progress', back: '#/progress', who: true, html };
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
        <label class="field"><span>Measured in</span>${timedSelect('custom-timed')}</label>
        <button class="btn primary block" data-action="custom-add">Add exercise</button>
      </div>
    </div>
    <div class="section-head"><h2>Your custom exercises</h2></div>
    ${custom.length
      ? `<div class="card list-card">${custom.map((c) => `
          <div class="list-row">
            <div class="grow"><div>${esc(c.name)}</div><div class="muted small">${esc(c.group)}${isTimed(c.name) ? ' · minutes' : ''}</div></div>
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
      <button class="avatar-btn" type="button" data-action="person-color" data-id="${esc(p.id)}" aria-label="Change ${esc(p.name)}'s colour">${avatarHtml(p)}</button>
      <div class="grow"><div>${esc(p.name)}</div>
        <div class="muted small">${splits} split${splits === 1 ? '' : 's'} · ${workouts} workout${workouts === 1 ? '' : 's'}</div></div>
      <button class="btn small ghost" data-action="person-rename" data-id="${esc(p.id)}">Rename</button>
      ${state.profiles.length > 1 ? `<button class="btn small ghost danger" data-action="person-delete" data-id="${esc(p.id)}" aria-label="Delete ${esc(p.name)}">✕</button>` : ''}
    </div>`;
  }).join('');
  const html = `
    ${accountCardHtml()}
    <div class="card">
      <h3>People</h3>
      <p class="muted small" style="margin-top:6px">You share the splits, the week and the workouts. In a workout everyone's boxes are under each other, each in their own colour. Tap a circle to change it.</p>
      <div class="people-list">${people}</div>
      <button class="btn block" data-action="person-add">+ Add person</button>
    </div>
    <a class="card ex-row settings-row" href="#/exercises">
      <div class="grow"><h3>Exercise library</h3>
        <div class="muted small">${LIBRARY_COUNT} built-in · ${state.customExercises.length} custom</div></div>
      <span class="muted">›</span>
    </a>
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
    <p class="muted small center">${splitGroups().length} splits · ${workouts().length} workouts logged</p>`;
  return { title: 'Settings', tab: 'settings', html };
}

function notFound(back) {
  return { title: 'Not found', tab: '', back, html: `<div class="card empty"><p>That page doesn't exist anymore.</p></div>` };
}

/* ---------------------------- Router ---------------------------- */

const app = document.getElementById('app');
const titleEl = document.getElementById('title');
const backEl = document.getElementById('back');

/** Blue or pink while one person's numbers are on the screen, neutral everywhere else. */
function setAccent(p) {
  const { style } = document.documentElement;
  style.setProperty('--accent', p ? profileColor(p) : '#f3f3ee');
  style.setProperty('--chart', p ? CHART_COLORS[p.color ?? 0] || CHART_COLORS[0] : '#9a9aa4');
}

function render() {
  ensureProfiles();
  const locked = isLocked();
  document.body.classList.toggle('locked', locked);
  if (locked) {
    if (picker) closePicker();
    setAccent(null);
    document.title = 'Sign in · Gym Tracker';
    app.innerHTML = loginScreenHtml();
    return;
  }
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  chartSpecs = [];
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
  setAccent(view.who ? currentProfile() : null);
  if (view.back) backEl.href = view.back;
  app.innerHTML = view.html;
  mountCharts();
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
        <label class="field"><span>Measured in</span>${timedSelect('create-timed')}</label>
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

/* ---------------------------- People ---------------------------- */

/** Switch whose numbers are shown. You stay on the same page, also during a workout. */
function switchProfile(id) {
  if (!state.profiles.some((p) => p.id === id) || id === state.currentProfileId) return;
  const y = window.scrollY;
  state.currentProfileId = id;
  save();
  render();
  window.scrollTo(0, y);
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
  save();
  scheduleSync();
  render();
}

/* ---------------------------- Actions ---------------------------- */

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
      state.templates = data.templates;
      state.sessions = data.sessions;
      state.customExercises = data.customExercises;
    }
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
  'person-switch'(el) {
    switchProfile(el.dataset.id);
    document.querySelector('#who-bar .on')?.focus({ preventScroll: true });
  },
  'person-add'() { addPerson(); },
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
  'person-color'(el) {
    const p = state.profiles.find((x) => x.id === el.dataset.id);
    if (!p) return;
    p.color = ((p.color || 0) + 1) % PROFILE_COLORS.length;
    delete p.auto;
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
    ensureProfiles(); // selects someone else if needed, and takes them out of a workout in progress
    save();
    scheduleSync();
    render();
  },

  'load-example'() { addExampleSplits(); go('#/'); },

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
    const r = addCustomExercise(document.getElementById('create-name').value, document.getElementById('create-group').value, !!document.getElementById('create-timed').value);
    if (r.error) { alert(r.error); return; }
    choosePicked(r.name);
  },

  // exercise library page
  'custom-add'() {
    const input = document.getElementById('custom-name');
    const r = addCustomExercise(input.value, document.getElementById('custom-group').value, !!document.getElementById('custom-timed').value);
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
  // history
  'chart-metric'(el) {
    chartMetric = el.dataset.metric;
    render();
    app.querySelector(`[data-metric="${chartMetric}"]`)?.focus({ preventScroll: true });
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
    go('#/');
  },
};

document.addEventListener('click', (e) => {
  if (e.target === pickerEl) { closePicker(); return; } // tap on the dimmed backdrop
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const { action } = el.dataset;
  const fn = [actions, workoutActions, splitActions, historyActions, syncActions].find((set) => Object.hasOwn(set, action))?.[action];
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
    state.active.exercises[ei].by[t.dataset.p].sets[+t.dataset.si][t.dataset.f] = t.value.trim();
    save();
    refreshWorkout(ei);
  } else if (t.dataset.active === 'notes' && state.active) {
    state.active.notes = t.value;
    save();
  } else if (t.dataset.sd && sessionDraft) {
    sessionDraft[t.dataset.sd] = t.value;
  } else if (t.dataset.sf && sessionDraft) {
    sessionDraft.exercises[+t.dataset.ei].by[t.dataset.p].sets[+t.dataset.si][t.dataset.sf] = t.value;
  } else if (t.dataset.draft && draft) {
    draft[t.dataset.draft] = t.value;
  } else if (t.dataset.dex && draft) {
    draft.exercises[+t.dataset.dex].by[t.dataset.p][t.dataset.k] = t.value;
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

// Minutes that older versions logged as reps.
for (const s of state.sessions) for (const ex of s.exercises) ex.sets = ex.sets.map((x) => cleanSet(x, ex.name));

render();
initSync();
