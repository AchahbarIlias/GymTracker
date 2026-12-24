'use strict';

/* =====================================================================
   Splits. Everyone on this login shares them: one split on the screen,
   with each person's own sets, reps and notes inside it.

   In storage each person has their own record (that's what syncs), and
   records with the same name belong together. Someone without a record
   does the same as the first person who has one.

   Loaded before app.js; it uses app.js globals only inside functions.
   ===================================================================== */

/** [{ name, by: { profileId: template } }], in the order they were made. */
function splitGroups() {
  const groups = [];
  for (const t of state.templates) {
    const pid = profileOf(t);
    const g = groups.find((x) => keyOf(x.name) === keyOf(t.name) && !x.by[pid]);
    if (g) g.by[pid] = t; else groups.push({ name: t.name, by: { [pid]: t } });
  }
  return groups;
}
const splitGroupOf = (templateId) => splitGroups().find((g) => Object.values(g.by).some((t) => t.id === templateId));
const splitId = (g) => Object.values(g.by)[0].id;

/** Everyone's exercises as one list: [{ name, by: { profileId: { id, sets, reps, notes } } }]. */
function mergeSplit(g) {
  const list = { exercises: [], open: null };
  const has = state.profiles.filter((p) => g.by[p.id]);
  const items = (t) => t.exercises.map((e) => ({ name: e.name, entry: { id: e.id, sets: e.sets, reps: e.reps, notes: e.notes || '' } }));
  for (const p of has) mergeExercises(list, p.id, items(g.by[p.id]));
  for (const p of state.profiles) {
    if (!g.by[p.id] && has.length) mergeExercises(list, p.id, items(g.by[has[0].id]).map((x) => ({ ...x, entry: { ...x.entry, id: uid() } })));
  }
  return list.exercises;
}

const targetText = (name, e) => `${e.sets} × ${fmtTarget(name, e.reps) || '–'}`;
/** "3 × 10", or "3 × 10 / 4 × 10" when it differs per person. */
const targetsText = (ex) => [...new Set(peopleIn(ex).map((id) => targetText(ex.name, ex.by[id])))].join(' / ');
/** Names the people who do an exercise when it isn't everyone. */
function onlyFor(ex) {
  const ids = peopleIn(ex);
  return ids.length === state.profiles.length ? '' : ids.map((id) => `<em style="--c:${profileColor(personById(id))}">${esc(personById(id).name)}</em>`).join(' ');
}

function splitCard(g, i, done) {
  const exercises = mergeSplit(g), shown = exercises.slice(0, 5), more = exercises.length - shown.length;
  const ids = Object.values(g.by).map((t) => t.id); // still matches after the split is renamed
  const last = done.find((w) => keyOf(w.name) === keyOf(g.name) || Object.values(w.by).some((s) => ids.includes(s.templateId)));
  const id = splitId(g);
  return `<div class="card tpl">
    <div class="tpl-top">
      <div class="grow">
        <div class="eyebrow">Day ${String(i + 1).padStart(2, '0')} · ${last ? 'last done ' + daysAgo(last.startedAt) : 'not done yet'}</div>
        <h3 class="tpl-name">${esc(g.name || 'Untitled split')}</h3>
      </div>
      <a class="icon-btn" href="#/template/${esc(encodeURIComponent(id))}" aria-label="Edit ${esc(g.name)}">${EDIT_ICON}</a>
    </div>
    ${exercises.length ? `<ul class="tpl-list">
      ${shown.map((ex) => `<li><span>${esc(ex.name)} ${onlyFor(ex)}</span><b>${esc(targetsText(ex))}</b></li>`).join('')}
      ${more > 0 ? `<li class="more">+ ${more} more</li>` : ''}
    </ul>` : '<p class="muted small" style="margin-top:10px">No exercises yet.</p>'}
    <button class="btn primary block" data-action="start" data-id="${esc(id)}">Start workout <span class="arrow">→</span></button>
  </div>`;
}

/* ---------------------------- Editor ---------------------------- */

let draft = null;     // { name, ids: { profileId: templateId }, exercises: as in mergeSplit }
let draftFor = null;
let draftOpen = null; // index of the unfolded exercise

const newSplitEntry = (name) => ({ id: uid(), sets: isTimed(name) ? 1 : 3, reps: isTimed(name) ? '' : '8-12', notes: '' });

function viewTemplateEditor(id) {
  if (!draft || draftFor !== id) {
    if (id === 'new') {
      draft = { name: '', ids: {}, exercises: [] };
    } else {
      const g = splitGroupOf(id);
      if (!g) return notFound('#/');
      draft = { name: g.name, ids: Object.fromEntries(Object.entries(g.by).map(([pid, t]) => [pid, t.id])), exercises: clone(mergeSplit(g)) };
    }
    draftFor = id;
    draftOpen = null;
  }
  const isNew = id === 'new', last = draft.exercises.length - 1, several = state.profiles.length > 1;
  const groupOfName = new Map(allExercises().map((e) => [keyOf(e.name), e.group]));

  const personFields = (ex, i, p) => {
    const e = ex.by[p.id];
    return `<div class="split-person ${several ? 'named' : ''}" style="--c:${profileColor(p)}">
      ${several ? `<div class="split-who"><b>${esc(p.name)}</b>
        <button class="btn small ghost" type="button" data-action="dex-skip" data-i="${i}" data-p="${esc(p.id)}">${e ? 'Skip this' : 'Do this too'}</button></div>` : ''}
      ${e ? `<div class="grid2">
        <label class="field"><span>Sets</span>
          <input type="number" inputmode="numeric" min="1" max="20" data-dex="${i}" data-p="${esc(p.id)}" data-k="sets" value="${esc(e.sets)}"></label>
        <label class="field"><span>${isTimed(ex.name) ? 'Minutes' : 'Reps'}</span>
          <input data-dex="${i}" data-p="${esc(p.id)}" data-k="reps" value="${esc(e.reps)}" placeholder="${isTimed(ex.name) ? '3' : '8-10'}" autocomplete="off"></label>
      </div>
      <label class="field"><span>Notes <em>(optional)</em></span>
        <input data-dex="${i}" data-p="${esc(p.id)}" data-k="notes" value="${esc(e.notes)}" placeholder="Seat 4, slow negatives…" autocomplete="off"></label>`
    : `<p class="muted small">${esc(p.name)} doesn't do this exercise.</p>`}
    </div>`;
  };

  const html = `
    <div class="card">
      <label class="field"><span>Split name</span>
        <input data-draft="name" value="${esc(draft.name)}" placeholder="e.g. Push day" autocomplete="off"></label>
    </div>
    <div class="section-head"><h2>Exercises</h2></div>
    ${draft.exercises.length ? '' : '<p class="muted small hint">No exercises yet. Add the first one below.</p>'}
    ${draft.exercises.map((ex, i) => `
      <section class="card exercise" id="split-ex-${i}">
        ${exToggle({ action: 'dex-open', i, name: ex.name, meta: targetsText(ex), open: draftOpen === i })}
        ${draftOpen === i ? `<div class="ex-body">
          <button class="pick-btn" data-action="dex-pick" data-i="${i}">
            <span class="grow">${esc(ex.name)}</span>
            <span class="muted small">${esc(groupOfName.get(keyOf(ex.name)) || '')} ›</span>
          </button>
          ${state.profiles.map((p) => personFields(ex, i, p)).join('')}
          <div class="row-actions">
            <button class="btn small ghost" data-action="dex-move" data-i="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''}>Move up</button>
            <button class="btn small ghost" data-action="dex-move" data-i="${i}" data-dir="1" ${i === last ? 'disabled' : ''}>Move down</button>
            <span class="grow"></span>
            <button class="btn small ghost danger" data-action="dex-remove" data-i="${i}">Remove</button>
          </div>
        </div>` : ''}
      </section>`).join('')}
    <button class="btn block dashed" data-action="dex-add">+ Add exercise</button>
    <div class="stack"><button class="btn primary block big" data-action="tpl-save">Save split</button></div>
    ${isNew ? '' : '<button class="btn block ghost danger" data-action="tpl-delete">Delete split</button>'}`;

  return { title: isNew ? 'New split' : 'Edit split', tab: 'home', back: '#/', html };
}

const splitActions = {
  'dex-open'(el) {
    const i = +el.dataset.i;
    draftOpen = draftOpen === i ? null : i;
    render();
    document.getElementById(`split-ex-${i}`)?.scrollIntoView({ block: 'nearest' });
    app.querySelector(`#split-ex-${i} .ex-toggle`)?.focus({ preventScroll: true });
  },
  'dex-add'() {
    openPicker((name) => {
      draft.exercises.push({ name, by: Object.fromEntries(state.profiles.map((p) => [p.id, newSplitEntry(name)])) });
      draftOpen = draft.exercises.length - 1;
      render();
      document.getElementById(`split-ex-${draftOpen}`)?.scrollIntoView({ block: 'center' });
    });
  },
  'dex-pick'(el) {
    openPicker((name) => { draft.exercises[+el.dataset.i].name = name; render(); });
  },
  'dex-skip'(el) {
    const ex = draft.exercises[+el.dataset.i], pid = el.dataset.p;
    if (ex.by[pid]) {
      if (peopleIn(ex).length === 1) { alert('Someone has to do it. Use Remove to take this exercise out of the split.'); return; }
      delete ex.by[pid];
    } else {
      ex.by[pid] = { ...ex.by[peopleIn(ex)[0]], id: uid() };
    }
    render();
  },
  'dex-remove'(el) { draft.exercises.splice(+el.dataset.i, 1); draftOpen = null; render(); },
  'dex-move'(el) {
    const i = +el.dataset.i, j = i + +el.dataset.dir;
    [draft.exercises[i], draft.exercises[j]] = [draft.exercises[j], draft.exercises[i]];
    draftOpen = j;
    render();
  },
  'tpl-save'() {
    const name = draft.name.trim();
    if (!name) { alert('Give your split a name.'); app.querySelector('[data-draft="name"]')?.focus(); return; }
    const own = Object.values(draft.ids);
    if (state.templates.some((t) => !own.includes(t.id) && keyOf(t.name) === keyOf(name))) { alert(`You already have a split called "${name}". Pick another name.`); return; }
    for (const p of state.profiles) {
      const t = {
        id: draft.ids[p.id] || uid(), profileId: p.id, name,
        exercises: draft.exercises.filter((ex) => ex.by[p.id]).map((ex) => {
          const e = ex.by[p.id];
          return { id: e.id, name: ex.name, sets: intIn(e.sets, 1, 20, 1), reps: String(e.reps).trim(), notes: String(e.notes || '').trim() };
        }),
      };
      const i = state.templates.findIndex((x) => x.id === t.id);
      if (i >= 0) state.templates[i] = t; else state.templates.push(t);
      mark('templates', t.id);
    }
    save();
    scheduleSync();
    draft = null; draftFor = null;
    go('#/');
  },
  'tpl-delete'() {
    if (!confirm(`Delete the split "${draft.name || 'Untitled'}"${state.profiles.length > 1 ? ` for ${everyone()}` : ''}? Logged workouts are kept.`)) return;
    const ids = Object.values(draft.ids);
    state.templates = state.templates.filter((t) => !ids.includes(t.id));
    ids.forEach((id) => mark('templates', id));
    save();
    scheduleSync();
    draft = null; draftFor = null;
    go('#/');
  },
};
