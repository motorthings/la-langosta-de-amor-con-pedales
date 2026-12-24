// Router + workout library screen.

import {
  loadWorkouts, saveWorkouts, saveWorkout, deleteWorkout, duplicateWorkout, uid, getFtp, setFtp,
  expandWorkout, workoutDuration,
} from './workouts.js';
import { renderEditor } from './editor.js';
import { renderRideScreen } from './ride-ui.js';
import { renderHistory, renderSummary } from './history.js';
import { downloadLog, log } from './log.js';
import { profileSvg, fmtTime, esc, segmentPeakW } from './ui.js';

const root = document.getElementById('screen');

function setActiveNav(id) {
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.id === id));
}

function showLibrary() {
  setActiveNav('nav-library');
  const ftp = getFtp();
  const workouts = loadWorkouts();

  const justRideCard = `
    <article class="workout-card just-ride-card">
      <h3>Just Ride</h3>
      <div class="meta">Free ride · no target · record everything</div>
      <div class="thumb just-ride-thumb" aria-hidden="true"></div>
      <div class="card-actions">
        <button class="btn primary" id="btn-just-ride">Ride</button>
      </div>
    </article>`;

  const cards = workouts
    .map((w) => {
      const segs = expandWorkout(w, ftp);
      const dur = workoutDuration(w, ftp);
      const peak = segs.reduce((m, s) => Math.max(m, segmentPeakW(s)), 0);
      const diff = Math.round((w.difficulty != null ? w.difficulty : 1) * 100);
      return `
        <article class="workout-card" data-id="${esc(w.id)}" draggable="false">
          <div class="drag-handle" aria-hidden="true">
            <svg viewBox="0 0 16 24" fill="currentColor"><circle cx="5" cy="6" r="1.8"/><circle cx="11" cy="6" r="1.8"/><circle cx="5" cy="12" r="1.8"/><circle cx="11" cy="12" r="1.8"/><circle cx="5" cy="18" r="1.8"/><circle cx="11" cy="18" r="1.8"/></svg>
          </div>
          <h3>${esc(w.name)}</h3>
          <div class="meta">${fmtTime(dur)} · ${segs.length} interval${segs.length === 1 ? '' : 's'} · peak ${peak} W${diff !== 100 ? ` · difficulty ${diff}%` : ''}</div>
          <div class="thumb">${profileSvg(segs, { ftp, height: 170 })}</div>
          <div class="card-actions">
            <button class="btn primary" data-act="ride">Ride</button>
            <button class="btn" data-act="edit">Edit</button>
            <button class="btn" data-act="duplicate">Duplicate</button>
            <button class="btn danger" data-act="delete">Delete</button>
          </div>
        </article>`;
    })
    .join('');

  root.innerHTML = `
    <section class="screen screen-library">
      <div class="row-head">
        <h2>Workouts</h2>
        <div class="spacer"></div>
        <label class="ftp-box">FTP
          <input id="ftp-input" type="number" min="50" max="600" step="1" value="${ftp}" aria-label="FTP in watts">
          W
        </label>
        <button id="new-workout" class="btn primary">+ New workout</button>
      </div>
      <div class="workout-grid">${justRideCard}${cards}</div>
    </section>`;

  document.getElementById('ftp-input').addEventListener('change', (e) => {
    const v = Number(e.target.value);
    if (Number.isFinite(v) && v >= 50) {
      setFtp(v);
      log('ftp.changed', { ftp: Math.round(v) });
      showLibrary();
    }
  });

  document.getElementById('btn-just-ride').addEventListener('click', () => {
    showRide({
      id: uid(),
      name: 'Free Ride',
      justRide: true,
      difficulty: 1,
      items: [{ label: 'Free ride', durationSec: 36000, target: { kind: 'free' } }],
    });
  });

  document.getElementById('new-workout').addEventListener('click', () => {
    showEditor({
      id: uid(),
      name: 'New workout',
      difficulty: 1,
      items: [
        { label: 'Warm up', durationSec: 600, target: { kind: 'pct', value: 55 } },
        { label: 'Work', durationSec: 300, target: { kind: 'pct', value: 90 } },
        { label: 'Cool down', durationSec: 600, target: { kind: 'pct', value: 50 } },
      ],
    }, true);
  });

  let dragSrcId = null;

  root.querySelectorAll('.workout-card[data-id]').forEach((card) => {
    const id = card.dataset.id;
    const find = () => loadWorkouts().find((x) => x.id === id);
    card.querySelector('[data-act="ride"]').addEventListener('click', () => {
      const w = find();
      if (w) showRide(w);
    });
    card.querySelector('[data-act="edit"]').addEventListener('click', () => {
      const w = find();
      if (w) showEditor(w, false);
    });
    card.querySelector('[data-act="duplicate"]').addEventListener('click', () => {
      const w = find();
      if (!w) return;
      const copy = duplicateWorkout(w);
      log('workout.duplicated', { from: w.id, to: copy.id });
      showLibrary();
    });
    card.querySelector('[data-act="delete"]').addEventListener('click', () => {
      const w = find();
      if (!w) return;
      if (confirm(`Delete "${w.name}"?`)) {
        deleteWorkout(id);
        log('workout.deleted', { id, name: w.name });
        showLibrary();
      }
    });

    // Drag-to-reorder — enable draggable only while holding the handle
    const handle = card.querySelector('.drag-handle');
    if (handle) {
      handle.addEventListener('mousedown', () => { card.draggable = true; });
      handle.addEventListener('mouseup', () => { card.draggable = false; });
    }
    card.addEventListener('dragstart', (e) => {
      if (!card.draggable) { e.preventDefault(); return; }
      dragSrcId = id;
      e.dataTransfer.effectAllowed = 'move';
      requestAnimationFrame(() => card.classList.add('dragging'));
    });
    card.addEventListener('dragend', () => {
      card.draggable = false;
      card.classList.remove('dragging');
      root.querySelectorAll('.workout-card.drag-over').forEach((c) => c.classList.remove('drag-over'));
      dragSrcId = null;
    });
    card.addEventListener('dragover', (e) => {
      if (!dragSrcId || dragSrcId === id) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      root.querySelectorAll('.workout-card.drag-over').forEach((c) => c.classList.remove('drag-over'));
      card.classList.add('drag-over');
    });
    card.addEventListener('dragleave', (e) => {
      if (!card.contains(e.relatedTarget)) card.classList.remove('drag-over');
    });
    card.addEventListener('drop', (e) => {
      e.preventDefault();
      if (!dragSrcId || dragSrcId === id) return;
      const list = loadWorkouts();
      const fromIdx = list.findIndex((w) => w.id === dragSrcId);
      const toIdx = list.findIndex((w) => w.id === id);
      if (fromIdx < 0 || toIdx < 0) return;
      const [moved] = list.splice(fromIdx, 1);
      list.splice(toIdx, 0, moved);
      saveWorkouts(list);
      log('workout.reordered', { id: dragSrcId, from: fromIdx, to: toIdx });
      dragSrcId = null;
      showLibrary();
    });
  });
}

function showEditor(workout, isNew) {
  setActiveNav('nav-library');
  renderEditor(root, workout, {
    isNew,
    onSave(saved) {
      saveWorkout(saved);
      log('workout.saved', { id: saved.id, name: saved.name, isNew, difficulty: saved.difficulty });
      showLibrary();
    },
    onCancel: showLibrary,
  });
}

function showRide(workout) {
  setActiveNav('nav-library');
  renderRideScreen(root, workout, {
    onExit: showLibrary,
    onFinished(ride) {
      renderSummary(root, ride, { onBack: showLibrary });
    },
  });
}

function showHistory() {
  setActiveNav('nav-history');
  renderHistory(root, {
    onView(ride) {
      renderSummary(root, ride, { onBack: showHistory });
    },
  });
}

document.getElementById('nav-library').addEventListener('click', showLibrary);
document.getElementById('nav-history').addEventListener('click', showHistory);
document.getElementById('nav-log').addEventListener('click', () => downloadLog());

showLibrary();

export { showLibrary, showHistory };
