'use strict';

/* =====================================================================
   Finished workouts, the shared week and the home page.

   You train together, so one workout on the screen is for everyone. In
   storage each person has their own session record (that's what syncs).
   Records of different people on the same day with the same split name are
   one workout, whoever logged them and on whichever phone. Someone who has
   no record yet was still there: their numbers just aren't filled in.

   Loaded before app.js; it uses app.js globals only inside functions.
   ===================================================================== */

/** [{ id, name, startedAt, finishedAt, notes, by: { profileId: session } }], newest first. */
function workouts() {
  const all = [];
  for (const s of state.sessions) {
    const day = new Date(s.startedAt).toDateString(), pid = profileOf(s);
    const w = all.find((x) => x.day === day && keyOf(x.name) === keyOf(s.templateName) && !x.by[pid]);
    if (w) w.by[pid] = s; else all.push({ name: s.templateName, day, by: { [pid]: s } });
  }
  for (const w of all) {
    const list = Object.values(w.by);
    w.id = list[0].id;
    w.startedAt = Math.min(...list.map((s) => s.startedAt));
    w.finishedAt = Math.max(...list.map((s) => s.finishedAt));
    w.notes = [...new Set(list.map((s) => s.notes).filter(Boolean))].join('\n');
  }
  return all.sort((a, b) => b.startedAt - a.startedAt);
}
const workoutOf = (sessionId) => workouts().find((w) => Object.values(w.by).some((s) => s.id === sessionId));
const workoutVolume = (w) => Object.values(w.by).reduce((n, s) => n + sessionStats(s).volume, 0);

/** The switch between people. Only used where one person's numbers are on the screen. */
function whoButtons(text) {
  return state.profiles.map((p) => {
    const on = p.id === state.currentProfileId;
    return `<button class="who-btn ${on ? 'on' : ''}" type="button" style="--c:${profileColor(p)}" data-action="person-switch" data-id="${esc(p.id)}" aria-pressed="${on}"><b>${esc(p.name)}</b><span>${esc(text(p.id))}</span></button>`;
  }).join('');
}
const whoSwitch = (text = () => '') => (state.profiles.length < 2 ? ''
  : `<div id="who-bar" class="who-bar" role="group" aria-label="Whose numbers">${whoButtons(text)}</div>`);

const setsText = (n) => `${n} set${n === 1 ? '' : 's'}`;

function workoutCard(w) {
  const d = new Date(w.startedAt);
  const who = state.profiles.length > 1 ? `<div class="card-who">${state.profiles.map((p) =>
    `<span style="--c:${profileColor(p)}"><b>${esc(p.name)}</b> ${w.by[p.id] ? setsText(sessionStats(w.by[p.id]).sets) : 'not filled in'}</span>`).join('')}</div>` : '';
  return `<a class="card session-card" href="#/history/${esc(encodeURIComponent(w.id))}">
    <div class="date-tile"><b>${d.getDate()}</b><span>${esc(d.toLocaleDateString(undefined, { month: 'short' }))}</span></div>
    <div class="grow"><h3>${esc(w.name)}</h3>
      <div class="meta">${esc(d.toLocaleDateString(undefined, { weekday: 'short' }))} · ${fmtTime(w.startedAt)}–${fmtTime(w.finishedAt)}</div>${who}</div>
    <div class="session-meta"><b>${fmtCompact(workoutVolume(w))}</b><span>kg</span></div>
  </a>`;
}

/* ---------------------------- Home ---------------------------- */

function weekOverview(all) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const monday = mondayOf(today);
  const days = Array.from({ length: 7 }, (_, i) => {
    const start = new Date(monday); start.setDate(monday.getDate() + i);
    const end = new Date(start); end.setDate(start.getDate() + 1);
    const trained = all.some((w) => w.startedAt >= start && w.startedAt < end);
    return { date: start.getDate(), letter: 'MTWTFSS'[i], trained, today: +start === +today };
  });
  const thisWeek = all.filter((w) => w.startedAt >= monday);
  return { days, count: thisWeek.length, volume: thisWeek.reduce((n, w) => n + workoutVolume(w), 0), trainedToday: days.some((d) => d.today && d.trained) };
}

function viewHome() {
  const a = state.active, all = workouts(), wk = weekOverview(all), splits = splitGroups();
  const headline = a ? 'Keep<br>pushing.' : wk.trainedToday ? 'Work<br>done.' : 'Ready to<br>train?';

  let html = `<section class="hero">
    <div class="eyebrow">${esc(new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }))}</div>
    <h2 class="hero-title">${headline}</h2>
    <div class="week">${wk.days.map((d) => `
      <div class="day ${d.trained ? 'on' : ''} ${d.today ? 'today' : ''}"><span>${d.letter}</span><b>${d.date}</b></div>`).join('')}
    </div>
    <div class="hero-stats">
      <div><b>${wk.count}</b><span>This week</span></div>
      <div><b>${fmtCompact(wk.volume)}</b><span>kg lifted</span></div>
      <div><b>${all.length}</b><span>All time</span></div>
    </div>
  </section>`;

  if (a) {
    const n = state.profiles.map((p) => countSets(a.exercises, p.id)).reduce((x, y) => ({ done: x.done + y.done, total: x.total + y.total }));
    html += `<a class="live-card" href="#/session">
      <div class="live-top"><span class="live-dot"></span>Started ${fmtTime(a.startedAt)}</div>
      <div class="live-name">${esc(a.templateName)}</div>
      <div class="bar"><i style="width:${n.total ? Math.round((n.done / n.total) * 100) : 0}%"></i></div>
      <div class="live-foot"><span>${n.done} / ${n.total} sets</span><span>Continue →</span></div>
    </a>`;
  }

  html += `<div class="section-head"><h2>Your splits</h2><a class="btn small" href="#/template/new">+ New</a></div>`;
  html += splits.length ? splits.map((g, i) => splitCard(g, i, all)).join('') : `<div class="card empty">
      <h3>No splits yet</h3>
      <p class="muted">Make a template for each training day, like Push, Pull or Legs, with the exercises, sets and reps you're aiming for. At the gym, start it and log the kg and reps of every set.</p>
      <div class="stack">
        <a class="btn primary block" href="#/template/new">Create your first split</a>
        <button class="btn block" data-action="load-example">Load Push / Pull / Legs</button>
      </div>
    </div>`;

  if (all.length) {
    html += `<div class="section-head"><h2>Recent workouts</h2><a class="link" href="#/history">See all</a></div>`;
    html += all.slice(0, 3).map(workoutCard).join('');
  }
  return { title: 'Gym Tracker', tab: 'home', html };
}

/* ---------------------------- History ---------------------------- */

function viewHistory() {
  const all = workouts();
  if (!all.length) {
    return { title: 'History', tab: 'history', html: `<div class="card empty"><h3>No workouts yet</h3><p class="muted">Finished workouts show up here.</p></div>` };
  }
  let html = '', month = '';
  for (const w of all) {
    const m = new Date(w.startedAt).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    if (m !== month) { html += `<div class="section-head"><h2>${esc(m)}</h2></div>`; month = m; }
    html += workoutCard(w);
  }
  return { title: 'History', tab: 'history', html };
}

const setLine = (x, i) => `<div class="set-line">
  <span class="set-no">${i + 1}</span>
  ${x.kg ? `<b>${fmtKg(x.kg)}</b><span class="unit">kg</span>` : x.min === undefined ? '<b>BW</b>' : ''}
  ${x.min === undefined ? `<span class="x">×</span><b>${esc(x.reps ?? '?')}</b>` : `<b>${esc(fmtMin(x.min))}</b><span class="unit">min</span>`}
</div>`;

function viewSessionDetail(id) {
  const w = workoutOf(id);
  if (!w) return notFound('#/history');
  const me = currentProfile(), s = w.by[me.id], link = esc(encodeURIComponent(w.id));
  const html = `
    <div class="card">
      <div class="stats two">
        <div><b>${fmtTime(w.startedAt)}</b><span>Start · ${fmtDate(w.startedAt)}</span></div>
        <div><b>${fmtTime(w.finishedAt)}</b><span>End · ${fmtDate(w.finishedAt)}</span></div>
      </div>
      ${w.notes ? `<div class="note">${esc(w.notes)}</div>` : ''}
    </div>
    ${whoSwitch((pid) => (w.by[pid] ? setsText(sessionStats(w.by[pid]).sets) : 'empty'))}
    ${s ? s.exercises.map((ex) => `
      <div class="card">
        <div class="ex-head">
          <h3 class="grow"><a href="#/progress/${esc(encodeURIComponent(ex.name))}">${esc(ex.name)}</a></h3>
          ${isPR(ex, s) ? '<span class="pill pr">PR</span>' : ''}
        </div>
        <div class="set-lines">${ex.sets.map(setLine).join('')}</div>
      </div>`).join('') : `<div class="card empty"><h3>Not filled in yet</h3>
        <p class="muted">${esc(me.name)}'s numbers for this workout are still missing.</p>
        <div class="stack"><a class="btn primary block" href="#/history/${link}/edit">Add ${esc(me.name)}'s numbers</a></div></div>`}
    <div class="stack">
      <a class="btn block" href="#/history/${link}/edit">Edit workout</a>
      <button class="btn block ghost danger" data-action="session-delete" data-id="${esc(w.id)}">Delete workout</button>
    </div>`;
  return { title: w.name, tab: 'history', back: '#/history', who: true, html };
}

/* ---------------------------- Editing a finished workout ---------------------------- */

let sessionDraft = null; // everything as typed (strings), so nothing changes until Save

const pad2 = (n) => String(n).padStart(2, '0');
const dateValue = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const timeValue = (ts) => { const d = new Date(ts); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const typedNumber = (v) => (v == null ? '' : String(v));

function makeSessionDraft(w) {
  const d = {
    id: w.id, date: dateValue(w.startedAt), time: timeValue(w.startedAt), end: timeValue(w.finishedAt), notes: w.notes,
    open: null, exercises: [],
  };
  for (const p of state.profiles.filter((x) => w.by[x.id])) {
    mergeExercises(d, p.id, w.by[p.id].exercises.map((ex) => ({
      name: ex.name,
      entry: {
        targetSets: ex.targetSets, targetReps: ex.targetReps,
        sets: ex.sets.map((x) => ({ kg: typedNumber(x.kg), reps: typedNumber(x.reps), min: x.min == null ? '' : fmtMin(x.min) })),
      },
    })));
  }
  // Someone who isn't filled in yet starts from their split, or else from the others' exercises.
  const first = state.profiles.find((x) => w.by[x.id]).id;
  for (const p of state.profiles.filter((x) => !w.by[x.id])) {
    const own = twinSplit(p.id, w.name);
    mergeExercises(d, p.id, own ? splitItems(own) : d.exercises.filter((ex) => ex.by[first]).map((ex) => ({
      name: ex.name, entry: { ...ex.by[first], sets: ex.by[first].sets.map(emptySet) },
    })));
  }
  return d;
}

function viewSessionEditor(id) {
  const w = workoutOf(id);
  if (!w) return notFound('#/history');
  if (sessionDraft?.id !== id) sessionDraft = { ...makeSessionDraft(w), id };
  const d = sessionDraft;
  const html = `
    <div class="card">
      <label class="field"><span>Date</span><input type="date" data-sd="date" value="${esc(d.date)}" max="${dateValue(Date.now())}"></label>
      <div class="grid2">
        <label class="field"><span>Start</span><input type="time" data-sd="time" value="${esc(d.time)}"></label>
        <label class="field"><span>End</span><input type="time" data-sd="end" value="${esc(d.end)}"></label>
      </div>
      <label class="field"><span>Notes</span><textarea data-sd="notes" rows="2" maxlength="2000">${esc(d.notes)}</textarea></label>
    </div>
    ${d.exercises.map(editExercise).join('')}
    <button class="btn block dashed" data-action="edit-ex-add">+ Add exercise</button>
    <p id="edit-msg" class="auth-msg" role="alert"></p>
    <div class="stack">
      <button class="btn primary block big" data-action="edit-save">Save changes</button>
      <a class="btn block ghost" href="#/history/${esc(encodeURIComponent(id))}">Cancel</a>
    </div>`;
  return { title: `Edit ${w.name}`, tab: 'history', back: '#/history/' + encodeURIComponent(id), html };
}

function editExercise(ex, ei) {
  const open = sessionDraft.open === ei, { done, total } = countAll([ex]);
  return `<section class="card exercise" id="edit-ex-${ei}">
    ${exToggle({ action: 'edit-ex-open', i: ei, name: ex.name, tag: onlyFor(ex), meta: `${done}/${total}`, open })}
    ${open ? `<div class="ex-body">
      ${setRows(ex, ei, 'sf')}
      <div class="row-actions">
        <button class="btn small ghost" data-action="edit-set-add" data-ei="${ei}">+ Set</button>
        <button class="btn small ghost" data-action="edit-set-remove" data-ei="${ei}" ${rowCount(ex) <= 1 ? 'disabled' : ''}>− Set</button>
        <span class="grow"></span>
        <button class="btn small ghost danger" data-action="edit-ex-remove" data-ei="${ei}">Remove</button>
      </div>
    </div>` : ''}
  </section>`;
}

/** Turns the draft into { sessions, removed }, or { error, focus, open } when something typed isn't valid. */
function sessionsFromDraft(d, w) {
  const sameStart = d.date === dateValue(w.startedAt) && d.time === timeValue(w.startedAt);
  const sameTimes = sameStart && d.end === timeValue(w.finishedAt);
  const start = sameStart ? w.startedAt : new Date(`${d.date}T${d.time}`).getTime(); // untouched: keep the exact time
  if (!Number.isFinite(start)) return { error: 'Fill in a valid date and start time.', focus: '[data-sd="date"]' };
  let finish = w.finishedAt;
  if (!sameTimes) {
    const end = new Date(`${d.date}T${d.end}`);
    if (!Number.isFinite(end.getTime())) return { error: 'Fill in a valid end time.', focus: '[data-sd="end"]' };
    if (d.end < d.time) end.setDate(end.getDate() + 1); // past midnight
    finish = Math.max(start, end.getTime());
  }
  if (start > Date.now()) return { error: "The workout can't be in the future.", focus: '[data-sd="date"]' };
  if (finish > Date.now()) return { error: "The end can't be in the future. Check the start and end time.", focus: '[data-sd="end"]' };

  const sessions = [], removed = [];
  for (const { id: pid, name } of state.profiles) {
    const exercises = [];
    for (const [ei, ex] of d.exercises.entries()) {
      const entry = ex.by[pid];
      if (!entry) continue;
      const sets = [];
      for (const [si, x] of entry.sets.entries()) {
        const r = readSet(x);
        if (r.error) return { error: `${name}, ${ex.name}, set ${si + 1}: ${r.error}`, focus: `[data-sf="${r.field}"][data-p="${pid}"][data-ei="${ei}"][data-si="${si}"]`, open: ei };
        if (r.set) sets.push(r.set);
      }
      if (sets.length) exercises.push({ name: ex.name, targetSets: entry.targetSets, targetReps: entry.targetReps, sets });
    }
    const old = w.by[pid];
    if (!exercises.length) { if (old) removed.push(old); continue; }
    sessions.push(old
      ? { ...old, ...(sameTimes ? {} : { startedAt: start, finishedAt: finish }), notes: d.notes === w.notes ? old.notes : d.notes.trim(), exercises }
      : { id: uid(), profileId: pid, templateId: twinSplit(pid, w.name)?.id || null, templateName: w.name, startedAt: start, finishedAt: finish, notes: d.notes.trim(), exercises });
  }
  if (!sessions.length) return { error: 'Keep at least one set, or delete the workout instead.' };
  return { sessions, removed };
}

const historyActions = {
  'edit-ex-open'(el) {
    const i = +el.dataset.i;
    sessionDraft.open = sessionDraft.open === i ? null : i;
    render();
    document.getElementById(`edit-ex-${i}`)?.scrollIntoView({ block: 'nearest' });
    app.querySelector(`#edit-ex-${i} .ex-toggle`)?.focus({ preventScroll: true });
  },
  'edit-set-add'(el) { addSet(sessionDraft.exercises[+el.dataset.ei], emptySet); render(); },
  'edit-set-remove'(el) { removeSet(sessionDraft.exercises[+el.dataset.ei]); render(); },
  'edit-ex-remove'(el) { sessionDraft.exercises.splice(+el.dataset.ei, 1); sessionDraft.open = null; render(); },
  'edit-ex-add'() {
    openPicker((name) => {
      sessionDraft.open = addExercise(sessionDraft.exercises, name, state.profiles.map((p) => p.id));
      render();
      document.getElementById(`edit-ex-${sessionDraft.open}`)?.scrollIntoView({ block: 'center' });
    });
  },
  'edit-save'() {
    const w = workoutOf(sessionDraft.id);
    if (!w) { alert('This workout was deleted on another device.'); go('#/history'); return; }
    const r = sessionsFromDraft(sessionDraft, w);
    if (r.error) {
      if (r.open !== undefined) { sessionDraft.open = r.open; render(); }
      document.getElementById('edit-msg').textContent = r.error;
      app.querySelector(r.focus || '[data-action="edit-save"]')?.focus();
      return;
    }
    if (r.removed.length && !confirm(`Remove all of ${r.removed.map((s) => personById(profileOf(s)).name).join(' and ')}'s numbers from this workout?`)) return;
    const gone = r.removed.map((s) => s.id), ids = r.sessions.map((s) => s.id);
    state.sessions = [...state.sessions.filter((s) => !gone.includes(s.id) && !ids.includes(s.id)), ...r.sessions];
    state.sessions.sort((x, y) => y.startedAt - x.startedAt);
    [...gone, ...ids].forEach((id) => mark('sessions', id));
    save();
    scheduleSync();
    go('#/history/' + encodeURIComponent(ids[0]));
  },
  'session-delete'(el) {
    const w = workoutOf(el.dataset.id);
    if (!w) return;
    if (!confirm(`Delete this workout${state.profiles.length > 1 ? ` for ${everyone()}` : ''}? This cannot be undone.`)) return;
    const ids = Object.values(w.by).map((s) => s.id);
    state.sessions = state.sessions.filter((s) => !ids.includes(s.id));
    ids.forEach((id) => mark('sessions', id));
    save();
    scheduleSync();
    go('#/history');
  },
};
