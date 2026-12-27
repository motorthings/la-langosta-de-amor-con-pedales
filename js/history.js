// Saved rides, the end-of-ride summary, and exports.

import { profileChart, fmtTime, esc, formatTarget } from './ui.js?v=5';
import { buildTcx } from './export.js?v=5';
import { log } from './log.js?v=5';

const RIDES_KEY = 'rc.rides';
export const MAX_SAMPLES = 14400; // 4 h at 1 Hz
const MAX_RIDES = 100;

export function loadRides() {
  try {
    const list = JSON.parse(localStorage.getItem(RIDES_KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

function persistRides(list) {
  try {
    localStorage.setItem(RIDES_KEY, JSON.stringify(list));
    return true;
  } catch (e) {
    log('rides.persist_failed', { error: String(e && e.message ? e.message : e) });
    return false;
  }
}

export function saveRide(ride) {
  const list = loadRides();
  list.unshift(ride);
  if (list.length > MAX_RIDES) list.length = MAX_RIDES;
  const ok = persistRides(list);
  log('ride.saved', { id: ride.id, ok, durationSec: ride.durationSec });
  return ok;
}

export function deleteRide(id) {
  persistRides(loadRides().filter((r) => r.id !== id));
  log('ride.deleted', { id });
}

function download(filename, text, mime) {
  const blob = new Blob([text], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function slug(s) {
  return String(s || 'ride').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'ride';
}

function dateStamp(iso) {
  return (iso || '').slice(0, 10);
}

function barFor(pct) {
  const width = Math.max(0, Math.min(100, pct));
  const cls = pct >= 80 ? '' : pct >= 50 ? 'mid' : 'low';
  return `<span class="bar ${cls}"><i style="width:${width}%"></i></span>${pct.toFixed(0)}%`;
}

function diffPct(ride) {
  return Math.round((ride.difficulty != null ? ride.difficulty : 1) * 100);
}

export function renderHistory(root, { onView }) {
  const rides = loadRides();
  const cards = rides
    .map((r) => {
      const o = r.summary.overall;
      return `
        <article class="history-card" data-id="${esc(r.id)}">
          <div class="hc-main">
            <h3>${esc(r.workoutName)}</h3>
            <div class="meta">${new Date(r.date).toLocaleString()}${r.sim ? ' · Simulator' : ''}${diffPct(r) !== 100 ? ` · Difficulty ${diffPct(r)}%` : ''}</div>
          </div>
          <div class="hc-stats">
            <span>Time <b>${fmtTime(r.durationSec)}</b></span>
            <span>Avg <b>${o.avgPower != null ? o.avgPower + ' W' : '—'}</b></span>
            <span>NP <b>${o.np != null ? o.np + ' W' : '—'}</b></span>
            <span>In range <b>${o.inRange5Pct != null ? o.inRange5Pct.toFixed(0) + '%' : '—'}</b></span>
          </div>
          <div class="card-actions" style="margin:0">
            <button class="btn primary" data-act="view">View</button>
            <button class="btn danger" data-act="delete">Delete</button>
          </div>
        </article>`;
    })
    .join('');

  root.innerHTML = `
    <section class="screen screen-history">
      <div class="row-head"><h2>History</h2></div>
      ${rides.length ? cards : '<div class="empty">No rides yet. Finish a workout and it lands here.</div>'}
    </section>`;

  root.querySelectorAll('.history-card').forEach((card) => {
    const id = card.dataset.id;
    card.querySelector('[data-act="view"]').addEventListener('click', () => {
      const r = loadRides().find((x) => x.id === id);
      if (r) onView(r);
    });
    card.querySelector('[data-act="delete"]').addEventListener('click', () => {
      if (confirm('Delete this ride?')) {
        deleteRide(id);
        renderHistory(root, { onView });
      }
    });
  });
}

export function renderSummary(root, ride, { onBack, onRideAgain = null }) {
  const o = ride.summary.overall;
  const ivs = ride.summary.intervals;
  const total = ride.durationSec;

  const rows = ivs
    .map((iv, i) => {
      const rep = iv.repeatCount > 1 ? ` <span class="meta">${iv.repeatIdx + 1}/${iv.repeatCount}</span>` : '';
      const delta = iv.deltaW == null
        ? '—'
        : `${iv.deltaW >= 0 ? '+' : ''}${iv.deltaW} W (${iv.deltaPct >= 0 ? '+' : ''}${iv.deltaPct.toFixed(1)}%)`;
      const dcls = iv.deltaW == null ? '' : Math.abs(iv.deltaPct) <= 5 ? 'pos' : 'neg';
      return `
        <tr>
          <td>${i + 1}</td>
          <td>${esc(iv.label)}${rep}</td>
          <td class="num">${fmtTime(iv.durationSec)}</td>
          <td class="num">${formatTarget(iv)}</td>
          <td class="num">${iv.avgPower != null ? iv.avgPower + ' W' : '—'}</td>
          <td class="num ${dcls}">${delta}</td>
          <td>${iv.inRange5Pct != null ? barFor(iv.inRange5Pct) : '—'}</td>
          <td class="num">${iv.inRange10Pct != null ? iv.inRange10Pct.toFixed(0) + '%' : '—'}</td>
          <td class="num">${iv.avgHr != null ? iv.avgHr : '—'}</td>
          <td class="num">${iv.avgCadence != null ? iv.avgCadence : '—'}</td>
        </tr>`;
    })
    .join('');

  root.innerHTML = `
    <section class="screen screen-summary">
      <button class="back-link" id="sum-back">← Back</button>
      <h2>${esc(ride.workoutName)}</h2>
      <div class="meta">${new Date(ride.date).toLocaleString()} · ${fmtTime(total)} · ${ride.sim ? 'Simulator' : 'Recorded'} · FTP ${ride.ftp} W · difficulty ${diffPct(ride)}%</div>

      <div class="summary-tiles">
        <div class="stat"><div class="label">Avg power</div><div class="value">${o.avgPower != null ? o.avgPower : '—'}<small> W</small></div></div>
        <div class="stat"><div class="label">Normalized power</div><div class="value">${o.np != null ? o.np : '—'}<small> W</small></div></div>
        <div class="stat"><div class="label">Intensity factor</div><div class="value">${o.if != null ? o.if.toFixed(2) : '—'}</div></div>
        <div class="stat"><div class="label">Load (TSS)</div><div class="value">${o.tss != null ? o.tss : '—'}</div></div>
        <div class="stat"><div class="label">Time in range ±5%</div><div class="value">${o.inRange5Pct != null ? o.inRange5Pct.toFixed(0) + '<small>%</small>' : '—'}</div></div>
        <div class="stat"><div class="label">Avg heart rate</div><div class="value">${o.avgHr != null ? o.avgHr : '—'}<small> bpm</small></div></div>
        <div class="stat"><div class="label">Avg cadence</div><div class="value">${o.avgCadence != null ? o.avgCadence : '—'}<small> rpm</small></div></div>
      </div>

      <div class="profile-wrap">${profileChart(ride.segments, { ftp: ride.ftp, samples: ride.samples, elapsedSec: total, height: 240 })}</div>

      <h3 style="margin-top:18px">Interval compliance</h3>
      <p class="hint">Time in range counts steady, range, and ramp intervals against their target (free rides are excluded). ±5% is the strict band, ±10% the wide one.</p>
      <table class="intervals">
        <thead>
          <tr>
            <th>#</th><th>Interval</th><th class="num">Time</th><th class="num">Target</th>
            <th class="num">Avg</th><th class="num">Δ vs target</th><th>In ±5%</th>
            <th class="num">In ±10%</th><th class="num">HR</th><th class="num">Cadence</th>
          </tr>
        </thead>
        <tbody>${rows || '<tr><td colspan="10">No intervals recorded.</td></tr>'}</tbody>
      </table>

      <div class="actions-row">
        ${onRideAgain ? '<button class="btn primary" id="sum-ride-again">Continue ride</button>' : ''}
        <button class="btn${onRideAgain ? '' : ' primary'}" id="sum-tcx">Export TCX → Garmin</button>
        <button class="btn" id="sum-json">Export JSON</button>
      </div>
    </section>`;

  document.getElementById('sum-back').addEventListener('click', onBack);
  if (onRideAgain) document.getElementById('sum-ride-again').addEventListener('click', onRideAgain);
  document.getElementById('sum-tcx').addEventListener('click', () => {
    download(`${slug(ride.workoutName)}-${dateStamp(ride.date)}.tcx`, buildTcx(ride), 'application/vnd.garmin.tcx+xml');
    log('ride.exported', { id: ride.id, format: 'tcx' });
    // Open Garmin Connect upload page so user can drag the downloaded file straight in.
    window.open('https://connect.garmin.com/modern/import-data', '_blank', 'noopener');
  });
  document.getElementById('sum-json').addEventListener('click', () => {
    download(`${slug(ride.workoutName)}-${dateStamp(ride.date)}.json`, JSON.stringify(ride, null, 1), 'application/json');
    log('ride.exported', { id: ride.id, format: 'json' });
  });
}
