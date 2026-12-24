'use strict';

/* =====================================================================
   The workout in progress. It's always for everyone on this login, with
   everyone's boxes under each other, each in their own colour.

   state.active = {
     id, templateName, startedAt, notes,
     people:      [profileId]              everyone who has been added
     templateIds: { profileId: templateId }
     open:        index of the unfolded exercise, or null
     exercises:   [{ name, by: { profileId: { targetSets, targetReps, notes,
                                              sets: [{ kg, reps, min }] } } }]
   }
   Everything typed stays text until Finish, which saves one normal
   workout per person. A set counts as soon as something is filled in.

   Loaded before app.js; it uses app.js globals only inside functions.
   ===================================================================== */

const emptySet = () => ({ kg: '', reps: '', min: '' });
const isFilled = (x) => !!(x.kg || x.reps || x.min);
const setFields = (name) => (isTimed(name) ? ['min'] : ['kg', 'reps']);
const FIELD_LABEL = { kg: 'kg', reps: 'Reps', min: 'Minutes' };
const CHEVRON = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9.5l6 6 6-6"/></svg>';

/** The tappable heading of a foldable exercise, used here and in both editors. */
function exToggle({ action, i, name, tag = '', meta = '', open, done = false }) {
  return `<button class="ex-toggle ${done ? 'complete' : ''}" type="button" data-action="${action}" data-i="${i}" aria-expanded="${open}">
    <span class="ex-num">${String(i + 1).padStart(2, '0')}</span>
    <span class="ex-name">${esc(name)} ${tag}</span>
    <span class="ex-meta">${esc(meta)}</span>
    ${CHEVRON}
  </button>`;
}

/* ---------------------------- Building the workout ---------------------------- */

/** Adds one person's exercises. Shared ones are combined; extra ones keep their place in the order. */
function mergeExercises(a, pid, items) {
  let at = 0;
  for (const { name, entry } of items) {
    const free = (ex) => keyOf(ex.name) === keyOf(name) && !ex.by[pid];
    let i = a.exercises.findIndex((ex, n) => n >= at && free(ex));
    if (i < 0) i = a.exercises.findIndex(free); // their split has it in a different order
    if (i >= 0) {
      a.exercises[i].by[pid] = entry;
      at = Math.max(at, i + 1);
    } else {
      a.exercises.splice(at, 0, { name, by: { [pid]: entry } });
      if (a.open !== null && a.open >= at) a.open++;
      at++;
    }
  }
}

const splitItems = (t) => t.exercises.filter((e) => e.name.trim()).map((e) => ({
  name: e.name.trim(),
  entry: {
    targetSets: e.sets, targetReps: e.reps, notes: e.notes || '',
    sets: Array.from({ length: Math.max(1, e.sets | 0) }, emptySet),
  },
}));

const twinSplit = (pid, name) => state.templates.find((t) => profileOf(t) === pid && keyOf(t.name) === keyOf(name));

/** Adds someone with their own split of this name, or else the same exercises as the first person. */
function joinWorkout(a, pid) {
  const own = twinSplit(pid, a.templateName), from = a.people[0];
  a.templateIds[pid] = own?.id || null;
  mergeExercises(a, pid, own ? splitItems(own) : a.exercises.filter((ex) => ex.by[from]).map((ex) => ({
    name: ex.name, entry: { ...ex.by[from], sets: ex.by[from].sets.map(emptySet) },
  })));
  a.people.push(pid);
}

/** Starts a split for everyone. */
function startWorkout(templateId) {
  const g = splitGroupOf(templateId);
  if (!g) return;
  if (state.active && !confirm(`"${state.active.templateName}" is still in progress.\n\nDiscard it and start "${g.name}" instead?`)) return;
  const a = { id: uid(), templateName: g.name || 'Workout', startedAt: Date.now(), notes: '', people: [], templateIds: {}, open: null, exercises: [] };
  for (const p of state.profiles.filter((x) => g.by[x.id])) {
    a.people.push(p.id);
    a.templateIds[p.id] = g.by[p.id].id;
    mergeExercises(a, p.id, splitItems(g.by[p.id]));
  }
  for (const p of state.profiles) if (!a.people.includes(p.id)) joinWorkout(a, p.id);
  state.active = a;
  save();
  go('#/session');
}

/** Converts a workout started in an older version, where everyone had a separate one. */
function upgradeActive() {
  if (!state.activeByProfile && (!state.active || state.active.people)) return;
  const olds = [[state.currentProfileId, state.active], ...Object.entries(state.activeByProfile || {})].filter(([, w]) => w && !w.people);
  let a = state.active?.people ? state.active : null;
  for (const [key, w] of olds) {
    const pid = w.profileId || key;
    a ||= { id: w.id, templateName: w.templateName, startedAt: w.startedAt, notes: '', people: [], templateIds: {}, open: null, exercises: [] };
    if (a.people.includes(pid)) continue;
    a.people.push(pid);
    a.templateIds[pid] = w.templateId;
    a.startedAt = Math.min(a.startedAt, w.startedAt);
    a.notes = [a.notes, w.notes].filter(Boolean).join('\n');
    mergeExercises(a, pid, w.exercises.map((ex) => ({
      name: ex.name,
      entry: {
        targetSets: ex.targetSets, targetReps: ex.targetReps, notes: ex.notes || '',
        sets: ex.sets.map((x) => (isTimed(ex.name) ? { kg: '', reps: '', min: x.reps || '' } : { kg: x.kg || '', reps: x.reps || '', min: '' })),
      },
    })));
  }
  state.active = a;
  delete state.activeByProfile;
}

/** Keeps the workout in step with who is on this login. */
function pruneActive() {
  const a = state.active;
  if (!a) return;
  a.people = a.people.filter((id) => state.profiles.some((p) => p.id === id));
  if (!a.people.length) { state.active = null; return; }
  for (const p of state.profiles) if (!a.people.includes(p.id)) joinWorkout(a, p.id);
}

/* ---------------------------- View ---------------------------- */

const personById = (id) => state.profiles.find((p) => p.id === id);
const peopleIn = (ex) => state.profiles.map((p) => p.id).filter((id) => ex.by[id]);
const everyone = () => (state.profiles.length === 2 ? 'both of you' : 'everyone');

/** How many of one person's sets have something filled in. */
function countSets(exercises, pid) {
  let done = 0, total = 0;
  for (const ex of exercises) for (const x of ex.by[pid]?.sets || []) {
    total++;
    if (isFilled(x)) done++;
  }
  return { done, total, pct: total ? Math.round((done / total) * 100) : 0 };
}

/** The same for everyone together. */
function countAll(exercises) {
  const all = state.profiles.map((p) => countSets(exercises, p.id));
  const done = all.reduce((n, c) => n + c.done, 0), total = all.reduce((n, c) => n + c.total, 0);
  return { done, total, pct: total ? Math.round((done / total) * 100) : 0 };
}

/**
 * The numbered sets, with everyone's boxes under each other and their name in front.
 * attr is the data attribute that tells the input handler where the boxes belong.
 */
function setRows(ex, i, attr, placeholder) {
  const people = peopleIn(ex).map(personById), fields = setFields(ex.name), named = state.profiles.length > 1;
  const cell = (p, si) => {
    const x = ex.by[p.id].sets[si];
    if (!x) return '';
    return `<div class="set-cell ${named ? 'named' : ''}" style="--c:${profileColor(p)}">
      ${named ? `<div class="set-who">${esc(p.name)}</div>` : ''}
      <div class="set-inputs">${fields.map((f) => `
        <input type="text" inputmode="${f === 'reps' ? 'numeric' : 'decimal'}" autocomplete="off" aria-label="${named ? `${esc(p.name)}, ` : ''}set ${si + 1}, ${FIELD_LABEL[f]}"
          data-ei="${i}" data-si="${si}" data-p="${esc(p.id)}" data-${attr}="${f}" value="${esc(x[f])}" placeholder="${esc(placeholder(p.id, si, f))}">`).join('')}</div>
    </div>`;
  };
  return `<div class="sets">
    <div class="set-units ${named ? 'named' : ''}">${fields.map((f) => `<span>${FIELD_LABEL[f]}</span>`).join('')}</div>
    ${Array.from({ length: rowCount(ex) }, (_, si) => `<div class="set-shared">
    <span class="set-no">${si + 1}</span>
    <div class="set-cells">${people.map((p) => cell(p, si)).join('')}</div>
  </div>`).join('')}</div>`;
}

const rowCount = (ex) => Math.max(...peopleIn(ex).map((id) => ex.by[id].sets.length));

/** You do the same workout, so a set is added or removed for everyone. */
function addSet(ex, make) {
  const n = rowCount(ex) + 1;
  for (const id of peopleIn(ex)) while (ex.by[id].sets.length < n) ex.by[id].sets.push(make(ex.by[id].sets));
}
function removeSet(ex) {
  const n = rowCount(ex);
  if (n <= 1) return;
  const longest = peopleIn(ex).filter((id) => ex.by[id].sets.length === n);
  if (longest.some((id) => isFilled(ex.by[id].sets[n - 1])) && !confirm(`Remove set ${n}? It has numbers filled in.`)) return;
  longest.forEach((id) => ex.by[id].sets.pop());
}

/** The grey number in an empty box: the previous set, else last time, else the target. */
function suggestion(ex, pid, si, field, last = lastPerformance(ex.name, pid)) {
  const entry = ex.by[pid];
  const ref = refValue(entry, si, field, last);
  if (ref || field === 'kg') return ref;
  return String(entry.targetReps || '').replace(/\s*min.*$/i, '');
}

function viewSession() {
  const a = state.active;
  if (!a) {
    return {
      title: 'Workout', tab: 'home', back: '#/',
      html: `<div class="card empty"><p>No workout in progress.</p>
        <div class="stack"><a class="btn primary block" href="#/">Pick a split</a></div></div>`,
    };
  }
  const p = countAll(a.exercises);
  const html = `
    <div class="session-head">
      <div class="sh-stats">
        <div><b>${fmtTime(a.startedAt)}</b><span>Started ${fmtDate(a.startedAt)}</span></div>
        <div><b id="sets-done">${p.done}/${p.total}</b><span>Sets filled in</span></div>
      </div>
      <div class="bar"><i id="sets-bar" style="width:${p.pct}%"></i></div>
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

/** Adds an exercise for these people and returns its place. One that's already there is reused. */
function addExercise(exercises, name, pids) {
  let i = exercises.findIndex((ex) => keyOf(ex.name) === keyOf(name));
  if (i < 0) i = exercises.push({ name, by: {} }) - 1;
  const n = isTimed(name) ? 1 : 3;
  for (const id of pids) exercises[i].by[id] ||= { targetSets: n, targetReps: '', notes: '', sets: Array.from({ length: n }, emptySet) };
  return i;
}

function exerciseBlock(ex, i) {
  const { done, total } = countAll([ex]);
  const open = state.active.open === i;
  return `<section class="card exercise" id="ex-${i}">
    ${exToggle({ action: 'ex-open', i, name: ex.name, tag: onlyFor(ex), meta: `${done}/${total}`, open, done: done === total })}
    ${open ? exerciseBody(ex, i) : ''}
  </section>`;
}

function exerciseBody(ex, i) {
  const people = peopleIn(ex).map(personById), named = state.profiles.length > 1;
  const last = Object.fromEntries(people.map((p) => [p.id, lastPerformance(ex.name, p.id)]));

  // The same note for everyone is shown once.
  const notes = [...new Set(people.map((p) => ex.by[p.id].notes))];
  const noteHtml = notes.length === 1 ? (notes[0] ? `<div class="note">${esc(notes[0])}</div>` : '')
    : people.filter((p) => ex.by[p.id].notes).map((p) => `<div class="note who" style="--c:${profileColor(p)}"><b>${esc(p.name)}</b> ${esc(ex.by[p.id].notes)}</div>`).join('');

  return `<div class="ex-body">
    ${people.map((p) => {
      const e = ex.by[p.id], l = last[p.id], target = [e.targetSets, fmtTarget(ex.name, e.targetReps)].filter(Boolean).join(' × ');
      return `<div class="ex-info ${named ? 'who' : ''}" style="--c:${profileColor(p)}">
        <div class="grow">${named ? `<b>${esc(p.name)}</b> ` : ''}${target ? `Target ${esc(target)}` : ''}
          <span class="muted">${l ? `Last ${daysAgo(l.date)}: ${esc(setsSummary(l.sets))}` : 'First time doing this one'}</span></div>
        <button class="btn small" type="button" data-action="ex-fill" data-i="${i}" data-p="${esc(p.id)}" aria-label="Fill in the grey numbers${named ? ` for ${esc(p.name)}` : ''}">Fill in</button>
      </div>`;
    }).join('')}
    ${noteHtml}
    ${setRows(ex, i, 'f', (pid, si, f) => suggestion(ex, pid, si, f, last[pid]))}
    <p class="auth-msg" role="alert"></p>
    <div class="row-actions">
      <button class="btn small ghost" data-action="set-add" data-i="${i}">+ Set</button>
      <button class="btn small ghost" data-action="set-remove" data-i="${i}" ${rowCount(ex) <= 1 ? 'disabled' : ''}>− Set</button>
      <span class="grow"></span>
      <button class="btn small ghost danger" data-action="ex-remove" data-i="${i}">Remove</button>
    </div>
  </div>`;
}

/** After typing: update grey numbers and counters without redrawing, so the keyboard stays open. */
function refreshWorkout(i) {
  const a = state.active, ex = a.exercises[i];
  document.querySelectorAll(`#ex-${i} input[data-f]`).forEach((inp) => {
    inp.placeholder = suggestion(ex, inp.dataset.p, +inp.dataset.si, inp.dataset.f);
  });
  const one = countAll([ex]), all = countAll(a.exercises);
  const toggle = document.querySelector(`#ex-${i} .ex-toggle`);
  toggle.querySelector('.ex-meta').textContent = `${one.done}/${one.total}`;
  toggle.classList.toggle('complete', one.done === one.total);
  document.getElementById('sets-done').textContent = `${all.done}/${all.total}`;
  document.getElementById('sets-bar').style.width = `${all.pct}%`;
}

function showExercise(i) {
  document.getElementById(`ex-${i}`)?.scrollIntoView({ block: 'start' });
  document.querySelector(`#ex-${i} .ex-toggle`)?.focus({ preventScroll: true });
}

/* ---------------------------- Finishing ---------------------------- */

function finishWorkout() {
  const a = state.active;
  const results = [];
  for (const { id: pid } of state.profiles) {
    const exercises = [];
    let empty = 0, filled = 0;
    for (const [i, ex] of a.exercises.entries()) {
      const entry = ex.by[pid];
      if (!entry) continue;
      const sets = [];
      for (const [si, x] of entry.sets.entries()) {
        const r = readSet(x);
        if (r.error) {
          a.open = i;
          save();
          render();
          showExercise(i);
          document.querySelector(`#ex-${i} .auth-msg`).textContent = `${personById(pid).name}, set ${si + 1}: ${r.error}`;
          document.querySelector(`#ex-${i} [data-p="${pid}"][data-si="${si}"][data-f="${r.field}"]`)?.focus({ preventScroll: true });
          return;
        }
        if (r.set) { sets.push(r.set); filled++; } else empty++;
      }
      if (sets.length) exercises.push({ name: ex.name.trim(), targetSets: entry.targetSets, targetReps: entry.targetReps, sets });
    }
    results.push({ pid, exercises, empty, filled });
  }

  const saved = results.filter((r) => r.filled);
  if (!saved.length) {
    if (confirm('No sets have been filled in yet. Discard this workout?')) { state.active = null; save(); go('#/'); }
    return;
  }
  const lines = results.map((r) => {
    const name = personById(r.pid).name;
    if (!r.filled) return `${name}: nothing yet, you can fill it in later`;
    return `${name}: ${r.filled} set${r.filled === 1 ? '' : 's'}${r.empty ? `, ${r.empty} empty skipped` : ''}`;
  });
  if (!confirm(`Finish and save this workout?\n\n${lines.join('\n')}`)) return;

  const finishedAt = Date.now();
  const sessions = saved.map((r, n) => ({
    id: n ? uid() : a.id, profileId: r.pid, templateId: a.templateIds[r.pid] || null, templateName: a.templateName,
    startedAt: a.startedAt, finishedAt, notes: a.notes.trim(), exercises: r.exercises,
  }));
  state.sessions.push(...sessions);
  state.sessions.sort((x, y) => y.startedAt - x.startedAt);
  state.active = null;
  sessions.forEach((s) => mark('sessions', s.id));
  save();
  scheduleSync();
  go('#/history/' + sessions[0].id);
}

/* ---------------------------- Buttons ---------------------------- */

const workoutActions = {
  start(el) { startWorkout(el.dataset.id); },

  // Unfolds one exercise and folds the one that was open.
  'ex-open'(el) {
    const a = state.active, i = +el.dataset.i;
    a.open = a.open === i ? null : i;
    save();
    render();
    showExercise(i);
  },

  'ex-fill'(el) {
    const ex = state.active.exercises[+el.dataset.i], pid = el.dataset.p;
    ex.by[pid].sets.forEach((x, si) => {
      for (const f of setFields(ex.name)) {
        const v = x[f] ? '' : suggestion(ex, pid, si, f);
        if (/^\d+([.,:]\d+)?$/.test(v)) x[f] = v; // a target like "8-10" stays a hint
      }
    });
    save();
    render();
  },

  'set-add'(el) { addSet(state.active.exercises[+el.dataset.i], emptySet); save(); render(); },
  'set-remove'(el) { removeSet(state.active.exercises[+el.dataset.i]); save(); render(); },
  'ex-add'() {
    openPicker((name) => {
      const a = state.active;
      a.open = addExercise(a.exercises, name, state.profiles.map((p) => p.id));
      save();
      render();
      showExercise(a.open);
    });
  },
  'ex-remove'(el) {
    const a = state.active, i = +el.dataset.i;
    if (!confirm(`Remove ${a.exercises[i].name} from this workout${peopleIn(a.exercises[i]).length > 1 ? `, for ${everyone()}` : ''}?`)) return;
    a.exercises.splice(i, 1);
    a.open = null;
    save();
    render();
  },
  finish() { finishWorkout(); },
  discard() {
    if (!confirm('Discard this workout? Nothing from it will be saved.')) return;
    state.active = null;
    save();
    go('#/');
  },
};
