// Router + workout library screen.

import {
  loadWorkouts, saveWorkout, deleteWorkout, duplicateWorkout, uid, getFtp, setFtp,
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

  const cards = workouts
    .map((w) => {
      const segs = expandWorkout(w, ftp);
      const dur = workoutDuration(w, ftp);
      const peak = segs.reduce((m, s) => Math.max(m, segmentPeakW(s)), 0);
      const diff = Math.round((w.difficulty != null ? w.difficulty : 1) * 100);
      return `
        <article class="workout-card" data-id="${esc(w.id)}">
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
      ${workouts.length
        ? `<div class="workout-grid">${cards}</div>`
        : `<div class="empty">No workouts yet. Create one to get started.</div>`}
    </section>`;

  document.getElementById('ftp-input').addEventListener('change', (e) => {
    const v = Number(e.target.value);
    if (Number.isFinite(v) && v >= 50) {
      setFtp(v);
      log('ftp.changed', { ftp: Math.round(v) });
      showLibrary();
    }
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

  root.querySelectorAll('.workout-card').forEach((card) => {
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
