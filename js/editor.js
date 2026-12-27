// Workout builder: rows of intervals (label, duration mm:ss, target, repeat),
// sets (a group of rows repeated N times), and a whole-workout difficulty
// multiplier in 5% steps.

import {
  expandWorkout, workoutDuration, getFtp, uid, clampDifficulty, DIFFICULTY_STEP,
} from './workouts.js?v=5';
import { profileSvg, fmtTime, esc } from './ui.js?v=5';

const TARGET_KINDS = [
  ['pct', '% FTP'],
  ['w', 'W'],
  ['pctRange', '% FTP range'],
  ['wRange', 'W range'],
  ['rampPct', 'Ramp % FTP'],
  ['rampW', 'Ramp W'],
  ['free', 'Free ride'],
];

export function renderEditor(root, workout, { isNew, onSave, onCancel }) {
  const ftp = getFtp();
  const state = {
    id: workout.id || uid(),
    name: workout.name || 'New workout',
    difficulty: clampDifficulty(workout.difficulty ?? 1),
    items: JSON.parse(JSON.stringify(workout.items || [])),
  };
  const checked = new Set();

  // Normalize legacy target shapes ({targetPct}/{targetW}) into {target}.
  (function normalize(items) {
    for (const it of items) {
      if (Array.isArray(it.items)) normalize(it.items);
      else if (!it.target || !it.target.kind) {
        if (it.targetW != null) it.target = { kind: 'w', value: it.targetW };
        else if (it.targetPct != null) it.target = { kind: 'pct', value: it.targetPct };
        else it.target = { kind: 'pct', value: 75 };
        delete it.targetW;
        delete it.targetPct;
      }
    }
  })(state.items);

  root.innerHTML = `
    <section class="screen screen-editor">
      <button class="back-link" id="ed-back">← Back to workouts</button>
      <h2>${isNew ? 'New workout' : 'Edit workout'}</h2>
      <div class="row-head" style="margin-top:12px">
        <label class="ed-field">
          Name
          <input id="ed-name" type="text" maxlength="60" style="width:280px;font-size:16px;text-transform:none;letter-spacing:0;color:var(--text)" value="${esc(state.name)}">
        </label>
        <div class="difficulty-ctl" role="group" aria-label="Workout difficulty">
          <span class="ed-field-label">Difficulty</span>
          <button id="ed-diff-down" class="btn" aria-label="Decrease difficulty 5%">−5%</button>
          <span id="ed-diff-val" class="diff-val">${Math.round(state.difficulty * 100)}%</span>
          <button id="ed-diff-up" class="btn" aria-label="Increase difficulty 5%">+5%</button>
        </div>
      </div>
      <div class="thumb" id="ed-thumb" style="height:110px;background:#0b0f14;border-radius:8px;overflow:hidden;margin-bottom:6px"></div>
      <div class="meta" id="ed-summary"></div>
      <div class="editor-list" id="ed-list"></div>
      <div class="editor-actions">
        <button id="ed-add" class="btn">+ Add interval</button>
        <button id="ed-group" class="btn" title="Wrap the checked rows into a set you can repeat">Group checked into set</button>
        <span style="flex:1"></span>
        <button id="ed-save" class="btn primary">Save workout</button>
        <button id="ed-cancel" class="btn">Cancel</button>
      </div>
      <p class="hint" id="ed-msg" role="status"></p>
    </section>`;

  const listEl = document.getElementById('ed-list');
  const thumbEl = document.getElementById('ed-thumb');
  const summaryEl = document.getElementById('ed-summary');
  const msgEl = document.getElementById('ed-msg');
  const nameIn = document.getElementById('ed-name');
  const diffValEl = document.getElementById('ed-diff-val');

  nameIn.addEventListener('input', () => { state.name = nameIn.value; });

  function defaultInterval() {
    return { label: 'Interval', durationSec: 300, target: { kind: 'pct', value: 75 }, repeat: 1 };
  }

  function refreshPreview() {
    const segs = expandWorkout(state, ftp);
    thumbEl.innerHTML = profileSvg(segs, { ftp, height: 170 });
    const dur = workoutDuration(state, ftp);
    summaryEl.textContent = segs.length
      ? `${fmtTime(dur)} total · ${segs.length} interval${segs.length === 1 ? '' : 's'} · FTP ${ftp} W · difficulty ${Math.round(state.difficulty * 100)}%`
      : 'No intervals yet.';
  }

  function setDifficulty(m) {
    state.difficulty = clampDifficulty(m);
    diffValEl.textContent = `${Math.round(state.difficulty * 100)}%`;
    refreshPreview();
  }

  document.getElementById('ed-diff-down').addEventListener('click', () => setDifficulty(state.difficulty - DIFFICULTY_STEP));
  document.getElementById('ed-diff-up').addEventListener('click', () => setDifficulty(state.difficulty + DIFFICULTY_STEP));

  // ----- target cell ---------------------------------------------------------

  function targetValueW(t) {
    if (!t) return 0.75 * ftp;
    switch (t.kind) {
      case 'pct': return (ftp * (t.value || 75)) / 100;
      case 'w': return t.value || 100;
      case 'pctRange': return (ftp * ((t.lo || 0) + (t.hi || 0))) / 200;
      case 'wRange': return ((t.lo || 0) + (t.hi || 0)) / 2;
      case 'rampPct': return (ftp * ((t.start || 0) + (t.end || 0))) / 200;
      case 'rampW': return ((t.start || 0) + (t.end || 0)) / 2;
      default: return 0.75 * ftp;
    }
  }

  function defaultTarget(kind, refW) {
    const pct = Math.max(1, Math.round((refW / ftp) * 100));
    const w = Math.max(1, Math.round(refW));
    switch (kind) {
      case 'pct': return { kind, value: pct };
      case 'w': return { kind, value: w };
      case 'pctRange': return { kind, lo: Math.max(1, pct - 3), hi: pct + 3 };
      case 'wRange': return { kind, lo: Math.max(1, w - 10), hi: w + 10 };
      case 'rampPct': return { kind, start: Math.max(1, pct - 20), end: pct };
      case 'rampW': return { kind, start: Math.max(1, w - 40), end: w };
      default: return { kind: 'free' };
    }
  }

  function renderTargetVals(container, item) {
    const t = item.target;
    const num = (cls, v) => `<input type="number" class="${cls}" min="1" step="1" value="${v}">`;
    let html = '';
    const bind = [];
    if (t.kind === 'pct' || t.kind === 'w') {
      html = num('num-md ed-v1', t.value ?? 0);
      bind.push(['ed-v1', 'value']);
    } else if (t.kind === 'pctRange' || t.kind === 'wRange') {
      html = num('num-md ed-v1', t.lo ?? 0) + '<span class="tg-sep">–</span>' + num('num-md ed-v2', t.hi ?? 0);
      bind.push(['ed-v1', 'lo'], ['ed-v2', 'hi']);
    } else if (t.kind === 'rampPct' || t.kind === 'rampW') {
      html = num('num-md ed-v1', t.start ?? 0) + '<span class="tg-sep">→</span>' + num('num-md ed-v2', t.end ?? 0);
      bind.push(['ed-v1', 'start'], ['ed-v2', 'end']);
    }
    container.innerHTML = html;
    for (const [cls, field] of bind) {
      const inp = container.querySelector('.' + cls);
      inp.addEventListener('input', () => {
        t[field] = Math.max(1, Math.round(Number(inp.value) || 1));
        refreshPreview();
      });
    }
  }

  // ----- rows ----------------------------------------------------------------

  function intervalRow(item, idx, { inSet = false, onRemove, onMove }) {
    const row = document.createElement('div');
    row.className = 'editor-row';
    const dur = Math.max(1, Math.round(item.durationSec || 60));

    row.innerHTML = `
      ${!inSet ? '<input type="checkbox" class="ed-check" aria-label="Select row">' : ''}
      <label class="field">Label<input type="text" class="ed-label" maxlength="40" value="${esc(item.label || '')}"></label>
      <label class="field">Duration
        <span class="dur">
          <input type="number" class="num-sm ed-min" min="0" max="300" value="${Math.floor(dur / 60)}" aria-label="Minutes">:
          <input type="number" class="num-sm ed-sec" min="0" max="59" value="${dur % 60}" aria-label="Seconds">
        </span>
      </label>
      <label class="field">Target
        <span class="tg">
          <select class="ed-kind" aria-label="Target type">
            ${TARGET_KINDS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}
          </select>
          <span class="ed-tvals"></span>
        </span>
      </label>
      ${!inSet ? `<label class="field">Repeat<input type="number" class="num-sm ed-repeat" min="1" max="50" value="${Math.max(1, Math.round(item.repeat || 1))}" aria-label="Repeat count"></label>` : ''}
      <span style="flex:1"></span>
      ${onMove ? '<button class="btn ed-up" title="Move up" aria-label="Move up">↑</button><button class="btn ed-down" title="Move down" aria-label="Move down">↓</button>' : ''}
      <button class="btn danger ed-del" title="Remove interval" aria-label="Remove interval">✕</button>
    `;

    const kindSel = row.querySelector('.ed-kind');
    const tvals = row.querySelector('.ed-tvals');
    kindSel.value = item.target.kind;
    renderTargetVals(tvals, item);
    kindSel.addEventListener('change', () => {
      item.target = defaultTarget(kindSel.value, targetValueW(item.target));
      renderTargetVals(tvals, item);
      refreshPreview();
    });

    row.querySelector('.ed-label').addEventListener('input', (e) => {
      item.label = e.target.value;
      refreshPreview();
    });

    const syncDur = () => {
      const m = Math.max(0, parseInt(row.querySelector('.ed-min').value, 10) || 0);
      const s = Math.min(59, Math.max(0, parseInt(row.querySelector('.ed-sec').value, 10) || 0));
      item.durationSec = Math.max(1, m * 60 + s);
      refreshPreview();
    };
    row.querySelector('.ed-min').addEventListener('input', syncDur);
    row.querySelector('.ed-sec').addEventListener('input', syncDur);

    const repeatIn = row.querySelector('.ed-repeat');
    if (repeatIn) {
      repeatIn.addEventListener('input', () => {
        item.repeat = Math.max(1, Math.round(Number(repeatIn.value) || 1));
        refreshPreview();
      });
    }

    row.querySelector('.ed-del').addEventListener('click', onRemove);
    if (onMove) {
      row.querySelector('.ed-up').addEventListener('click', () => onMove(-1));
      row.querySelector('.ed-down').addEventListener('click', () => onMove(1));
    }
    if (!inSet) {
      row.querySelector('.ed-check').addEventListener('change', (e) => {
        if (e.target.checked) checked.add(idx); else checked.delete(idx);
      });
    }
    return row;
  }

  function setCard(item, idx) {
    const card = document.createElement('div');
    card.className = 'editor-set';

    const head = document.createElement('div');
    head.className = 'editor-set-head';
    head.innerHTML = `
      <input type="checkbox" class="ed-check" aria-label="Select set">
      <span class="set-title">Set</span>
      <label class="field">Repeat
        <input type="number" class="num-sm ed-set-repeat" min="1" max="50" value="${Math.max(1, Math.round(item.repeat || 2))}" aria-label="Set repeat count">
      </label>
      <span class="hint">plays the intervals below in order, repeated</span>
      <span style="flex:1"></span>
      <button class="btn ed-up" title="Move set up" aria-label="Move set up">↑</button>
      <button class="btn ed-down" title="Move set down" aria-label="Move set down">↓</button>
      <button class="btn ed-ungroup" title="Break the set back into separate rows">Ungroup</button>
      <button class="btn danger ed-del" title="Remove set" aria-label="Remove set">✕</button>
    `;
    head.querySelector('.ed-check').addEventListener('change', (e) => {
      if (e.target.checked) checked.add(idx); else checked.delete(idx);
    });
    head.querySelector('.ed-set-repeat').addEventListener('input', (e) => {
      item.repeat = Math.max(1, Math.round(Number(e.target.value) || 1));
      refreshPreview();
    });
    head.querySelector('.ed-up').addEventListener('click', () => moveTop(idx, -1));
    head.querySelector('.ed-down').addEventListener('click', () => moveTop(idx, 1));
    head.querySelector('.ed-ungroup').addEventListener('click', () => {
      state.items.splice(idx, 1, ...item.items);
      checked.clear();
      renderList();
    });
    head.querySelector('.ed-del').addEventListener('click', () => {
      state.items.splice(idx, 1);
      checked.clear();
      renderList();
    });

    const children = document.createElement('div');
    children.className = 'editor-list';
    children.style.margin = '0';
    item.items.forEach((child, ci) => {
      children.appendChild(
        intervalRow(child, ci, {
          inSet: true,
          onRemove: () => {
            item.items.splice(ci, 1);
            if (!item.items.length) state.items.splice(idx, 1);
            checked.clear();
            renderList();
          },
          onMove: (d) => {
            const j = ci + d;
            if (j < 0 || j >= item.items.length) return;
            [item.items[ci], item.items[j]] = [item.items[j], item.items[ci]];
            renderList();
          },
        })
      );
    });

    const addBtn = document.createElement('button');
    addBtn.className = 'btn';
    addBtn.textContent = '+ Add interval to set';
    addBtn.addEventListener('click', () => {
      item.items.push(defaultInterval());
      renderList();
    });

    card.append(head, children, addBtn);
    return card;
  }

  function moveTop(idx, d) {
    const j = idx + d;
    if (j < 0 || j >= state.items.length) return;
    [state.items[idx], state.items[j]] = [state.items[j], state.items[idx]];
    checked.clear();
    renderList();
  }

  function renderList() {
    listEl.innerHTML = '';
    state.items.forEach((item, idx) => {
      if (Array.isArray(item.items)) {
        listEl.appendChild(setCard(item, idx));
      } else {
        listEl.appendChild(
          intervalRow(item, idx, {
            onRemove: () => {
              state.items.splice(idx, 1);
              checked.clear();
              renderList();
            },
            onMove: (d) => moveTop(idx, d),
          })
        );
      }
    });
    refreshPreview();
  }

  document.getElementById('ed-add').addEventListener('click', () => {
    state.items.push(defaultInterval());
    renderList();
  });

  document.getElementById('ed-group').addEventListener('click', () => {
    const idxs = [...checked].sort((a, b) => a - b);
    if (idxs.length < 2) {
      msgEl.textContent = 'Check at least two rows to group them into a set.';
      return;
    }
    if (idxs.some((i) => Array.isArray(state.items[i].items))) {
      msgEl.textContent = 'Ungroup a set before grouping it with other rows.';
      return;
    }
    msgEl.textContent = '';
    const first = idxs[0];
    const grouped = idxs.map((i) => state.items[i]);
    const next = [];
    state.items.forEach((it, i) => {
      if (i === first) next.push({ label: 'Set', repeat: 2, items: grouped });
      else if (!idxs.includes(i)) next.push(it);
    });
    state.items = next;
    checked.clear();
    renderList();
  });

  document.getElementById('ed-save').addEventListener('click', () => {
    const name = nameIn.value.trim() || 'Untitled workout';
    const clean = { id: state.id, name, difficulty: state.difficulty, items: state.items };
    if (!expandWorkout(clean, ftp).length) {
      msgEl.textContent = 'Add at least one interval before saving.';
      return;
    }
    onSave(clean);
  });

  document.getElementById('ed-cancel').addEventListener('click', onCancel);
  document.getElementById('ed-back').addEventListener('click', onCancel);

  renderList();
}
