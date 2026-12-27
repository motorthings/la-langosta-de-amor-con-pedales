// Ride screen: connect devices, play the workout, live dashboard with +/-5%
// difficulty, end -> summary.

import {
  connectPowerMeter, connectHeartRate, connectFTMS, startSimulator, bleSupported, describeBleError,
  getPermittedDevices, reconnectPowerMeter, reconnectHeartRate, reconnectFTMS,
} from './ble.js?v=5';
import { rememberDevice, getPaired } from './pairing.js?v=5';
import { createErgController } from './erg.js?v=5';
import { createSession, targetAt, inBand, intervalSummary } from './session.js?v=5';
import {
  getFtp, setFtp, expandWorkout, workoutDuration, clampDifficulty, DIFFICULTY_STEP,
  getProfile, setProfile, getMaxHr,
} from './workouts.js?v=5';
import { profileSvg, fmtTime, esc, zoneColor, formatTarget, segmentPeakW } from './ui.js?v=5';
import { saveRide } from './history.js?v=5';
import { log } from './log.js?v=5';

const ARROW_UP = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 1 L21 9 L19 9 L19 17 L5 17 L5 9 L3 9 Z"/><rect x="5" y="18" width="14" height="1.5" rx="0.75"/><rect x="5" y="20.2" width="14" height="1.5" rx="0.75"/><rect x="5" y="22.4" width="14" height="1.5" rx="0.75"/></svg>';
const ARROW_DOWN = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="0" width="14" height="1.5" rx="0.75"/><rect x="5" y="2.2" width="14" height="1.5" rx="0.75"/><rect x="5" y="4.4" width="14" height="1.5" rx="0.75"/><path d="M12 23 L3 15 L5 15 L5 7 L19 7 L19 15 L21 15 Z"/></svg>';
const CHECK_BIG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12.5 9.5 18 20 6.5"/></svg>';

const ICONS = {
  power: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 5 14h6l-1 8 8-12h-6l1-8z"/></svg>',
  hr: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>',
  rollers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="6.5" cy="16.5" r="3.5"/><circle cx="17.5" cy="16.5" r="3.5"/><path d="M2 10h20M6.5 13l5.5-8 5.5 8"/></svg>',
  cadence: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
  fullscreen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>',
  exitFullscreen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/></svg>',
};

function pwrZone(watts, ftp) {
  if (!watts || !ftp || watts <= 0) return null;
  const pct = watts / ftp;
  if (pct < 0.55) return { label: 'Z1 · Recovery',       color: 'rgba(255,255,255,0.4)' };
  if (pct < 0.75) return { label: 'Z2 · Endurance',      color: '#60a5fa' };
  if (pct < 0.90) return { label: 'Z3 · Tempo',          color: '#34d399' };
  if (pct < 1.05) return { label: 'Z4 · Threshold',      color: '#fbbf24' };
  if (pct < 1.20) return { label: 'Z5 · VO2 Max',        color: '#f97316' };
  if (pct < 1.50) return { label: 'Z6 · Anaerobic',      color: '#f87171' };
  return             { label: 'Z7 · Neuromuscular',   color: '#c084fc' };
}

function hrZone(bpm, maxHr) {
  if (!bpm || !maxHr || bpm <= 0) return null;
  const pct = bpm / maxHr;
  if (pct < 0.60) return { label: 'Z1 · Recovery',  color: 'rgba(255,255,255,0.4)' };
  if (pct < 0.70) return { label: 'Z2 · Endurance', color: '#60a5fa' };
  if (pct < 0.80) return { label: 'Z3 · Tempo',     color: '#34d399' };
  if (pct < 0.90) return { label: 'Z4 · Threshold', color: '#fbbf24' };
  return             { label: 'Z5 · VO2 Max',    color: '#f87171' };
}

export function renderRideScreen(root, workout, { onExit, onFinished, resumeFrom = null, liveDevices = null }) {
  const ftp = getFtp();
  let maxHr = getMaxHr();
  const segs = expandWorkout(workout, ftp);
  const totalSec = workoutDuration(workout, ftp);
  const peak = segs.reduce((m, s) => Math.max(m, segmentPeakW(s)), 0);
  const startDifficulty = clampDifficulty(workout.difficulty ?? 1);

  let powerSrc = null;
  let hrSrc = null;
  let ftmsSrc = null;
  let simMode = false;
  let session = null;
  let timer = null;
  let ergTimer = null;
  const ergCtrl = createErgController();
  let railSig = -1;
  let diffSig = -1;
  let indState = null;
  let viewMode = '3s'; // '3s' | 'avg'
  const jr = !!workout.justRide;

  let wakeLock = null;
  let onVisibilityChange = null;
  let onFullscreenChange = null;
  let virtualDistM = 0;
  let ergEnabled = true;
  let rollerMode = 'erg'; // 'erg' | 'incline'
  let inclinePct = 0;
  let autoResumeTimer = null;
  let autoPauseTimer = null;
  let lastPowerTs = null;

  // Sources expose either onPower/onHr (simulator) or onMeasurement (BLE).
  function subscribePower(src, cb) {
    if (typeof src.onPower === 'function') src.onPower(cb);
    else src.onMeasurement(cb);
  }
  function subscribeHr(src, cb) {
    if (typeof src.onHr === 'function') src.onHr(cb);
    else src.onMeasurement(cb);
  }

  // ---------- Connect phase ----------

  function renderConnect() {
    const paired = getPaired();

    root.innerHTML = `
      <section class="screen screen-connect">
        <button class="back-link" id="con-back">← Back to workouts</button>
        <h2>${esc(workout.name)}</h2>
        <div class="meta">${fmtTime(totalSec)} · ${segs.length} interval${segs.length === 1 ? '' : 's'} · peak ${peak} W · FTP ${ftp} W · difficulty ${Math.round(startDifficulty * 100)}%</div>
        <div class="thumb" style="height:120px;background:#0b0f14;border-radius:8px;overflow:hidden;margin:14px 0">${profileSvg(segs, { ftp, height: 170 })}</div>

        <h3 class="pair-h">Pair devices</h3>
        <div class="connect-grid">
          <button class="dev-tile" id="btn-power" type="button">
            <span class="dev-icon">${ICONS.power}</span>
            <span class="dev-body">
              <span class="dev-name">Power meter</span>
              <span class="dev-sub">SRAM AXS · Cycling Power</span>
              <span class="status" id="status-power">${paired.power ? `Connecting ${esc(paired.power.name)}…` : 'Not connected'}</span>
            </span>
            <span class="dev-cta">${paired.power ? 'Connect' : 'Pair'}</span>
          </button>
          <button class="dev-tile" id="btn-hr" type="button">
            <span class="dev-icon">${ICONS.hr}</span>
            <span class="dev-body">
              <span class="dev-name">Heart rate</span>
              <span class="dev-sub">Garmin strap · Heart Rate</span>
              <span class="status" id="status-hr">${paired.hr ? `Connecting ${esc(paired.hr.name)}…` : 'Not connected'}</span>
            </span>
            <span class="dev-cta">${paired.hr ? 'Connect' : 'Pair'}</span>
          </button>
          <button class="dev-tile" id="btn-ftms" type="button">
            <span class="dev-icon">${ICONS.rollers}</span>
            <span class="dev-body">
              <span class="dev-name">Rollers</span>
              <span class="dev-sub">InsideRide E-Motion · FTMS</span>
              <span class="status" id="status-ftms">${paired.ftms ? `Connecting ${esc(paired.ftms.name)}…` : 'Not connected'}</span>
            </span>
            <span class="dev-cta">${paired.ftms ? 'Connect' : 'Pair'}</span>
          </button>
        </div>
        <p class="hint" style="margin-bottom:16px">Spin the crank to wake the SRAM meter, and close the SRAM AXS app first: the meter takes one Bluetooth connection. Heart rate is optional.</p>

        <div class="connect-actions">
          <button class="btn primary" id="btn-start" disabled>Start ride</button>
          <button class="btn" id="btn-sim">Use simulator (no hardware)</button>
        </div>
        ${bleSupported() ? '' : '<p class="hint" style="margin-top:12px">Web Bluetooth needs Chrome or Edge at http://localhost. The simulator works in any browser.</p>'}
      </section>`;

    const startBtn = document.getElementById('btn-start');
    const refreshStart = () => { if (startBtn) startBtn.disabled = !powerSrc; };

    const setStatus = (id, text, cls) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = text;
      el.className = 'status' + (cls ? ' ' + cls : '');
    };

    document.getElementById('con-back').addEventListener('click', () => {
      document.removeEventListener('keydown', onKeydown);
      if (powerSrc) { try { powerSrc.disconnect(); } catch (e) { /* ignore */ } }
      if (hrSrc && hrSrc !== powerSrc) { try { hrSrc.disconnect(); } catch (e) { /* ignore */ } }
      onExit();
    });

    // Try connecting directly from permitted devices (no picker) if the device is known.
    // Falls back to the browser picker if not found in the permitted list.
    const tryDirectOrPicker = async ({ statusId, getKnownId, reconnect, connect, remember, onSuccess, onDisconnect }) => {
      setStatus(statusId, 'Connecting…', '');
      let src = null;
      if (getKnownId()) {
        try {
          const permitted = await getPermittedDevices();
          const dev = permitted.find((d) => d.id === getKnownId());
          if (dev) src = await reconnect(dev);
        } catch { /* fall through to picker */ }
      }
      if (!src) {
        setStatus(statusId, 'Choose your device in the browser dialog…', '');
        try { src = await connect(); } catch (err) {
          setStatus(statusId, describeBleError(err), 'err');
          return null;
        }
      }
      if (src) {
        setStatus(statusId, `Connected: ${src.name}`, 'ok');
        src.onDisconnect(onDisconnect);
        try { remember(src.device); } catch { /* non-critical */ }
        onSuccess(src);
      }
      return src;
    };

    document.getElementById('btn-power').addEventListener('click', async () => {
      const src = await tryDirectOrPicker({
        statusId: 'status-power',
        getKnownId: () => paired.power?.id,
        reconnect: (d) => reconnectPowerMeter(d),
        connect: () => connectPowerMeter(),
        remember: (d) => rememberDevice('power', d),
        onSuccess: (s) => { powerSrc = s; refreshStart(); if (document.getElementById('btn-start')) startRide(); },
        onDisconnect: () => setStatus('status-power', 'Disconnected', 'err'),
      });
      if (src) refreshStart();
    });

    document.getElementById('btn-hr').addEventListener('click', async () => {
      await tryDirectOrPicker({
        statusId: 'status-hr',
        getKnownId: () => paired.hr?.id,
        reconnect: (d) => reconnectHeartRate(d),
        connect: () => connectHeartRate(),
        remember: (d) => rememberDevice('hr', d),
        onSuccess: (s) => { hrSrc = s; if (powerSrc && document.getElementById('btn-start')) startRide(); },
        onDisconnect: () => setStatus('status-hr', 'Disconnected', 'err'),
      });
    });

    document.getElementById('btn-ftms').addEventListener('click', async () => {
      await tryDirectOrPicker({
        statusId: 'status-ftms',
        getKnownId: () => paired.ftms?.id,
        reconnect: (d) => reconnectFTMS(d),
        connect: () => connectFTMS(),
        remember: (d) => rememberDevice('ftms', d),
        onSuccess: (s) => {
          ftmsSrc = s;
          if (powerSrc && document.getElementById('btn-start')) startRide();
        },
        onDisconnect: () => { setStatus('status-ftms', 'Disconnected', 'err'); ftmsSrc = null; },
      });
    });

    document.getElementById('btn-sim').addEventListener('click', () => {
      if (powerSrc && powerSrc.disconnect) powerSrc.disconnect();
      if (hrSrc && hrSrc !== powerSrc && hrSrc.disconnect) hrSrc.disconnect();
      simMode = true;
      powerSrc = startSimulator(() => {
        if (!session) return { targetW: 0, drift: false, running: false };
        const s = session.snapshot();
        const t = s.segment ? targetAt(s.segment, s.elapsed) : null;
        return {
          // Free-ride blocks get a steady aerobic effort from the simulator.
          targetW: t != null ? Math.round(t) : Math.round(ftp * 0.7),
          drift: s.segIndex % 2 === 1,
          running: s.state === 'running',
        };
      });
      hrSrc = null;
      setStatus('status-power', 'Simulator', 'ok');
      setStatus('status-hr', 'Simulator', 'ok');
      document.getElementById('btn-power').disabled = true;
      document.getElementById('btn-hr').disabled = true;
      document.getElementById('btn-sim').disabled = true;
      refreshStart();
    });

    startBtn.addEventListener('click', () => {
      if (!powerSrc) return;
      startRide();
    });

    // Auto-reconnect: each device retries independently (8 × 10s timeout + 5s gap ≈ 2 min).
    // Starts the ride as soon as power connects — HR and FTMS join mid-ride if they arrive late.
    if (bleSupported() && (paired.power || paired.hr || paired.ftms)) {
      (async () => {
        const permitted = await getPermittedDevices();
        const byId = new Map(permitted.map((d) => [d.id, d]));

        const retryConnect = async (reconnectFn, dev, MAX = 8) => {
          for (let i = 0; i < MAX; i++) {
            if (i > 0) await new Promise(r => setTimeout(r, 5000));
            try {
              return await Promise.race([
                reconnectFn(dev),
                new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 10000)),
              ]);
            } catch { /* retry */ }
          }
          return null;
        };

        if (paired.power && byId.get(paired.power.id)) {
          (async () => {
            const src = await retryConnect(reconnectPowerMeter, byId.get(paired.power.id));
            if (!src) { setStatus('status-power', 'Not found — tap Pair', ''); return; }
            if (powerSrc) return; // already connected via manual tap
            powerSrc = src;
            setStatus('status-power', `Connected: ${src.name}`, 'ok');
            src.onDisconnect(() => setStatus('status-power', 'Disconnected', 'err'));
            refreshStart();
            if (document.getElementById('btn-start')) startRide();
          })();
        } else if (paired.power) {
          setStatus('status-power', 'Not found — tap Pair', '');
        }

        if (paired.hr && byId.get(paired.hr.id)) {
          (async () => {
            const src = await retryConnect(reconnectHeartRate, byId.get(paired.hr.id));
            if (!src) { setStatus('status-hr', 'Not found — tap Pair', ''); return; }
            if (hrSrc) return; // already connected
            hrSrc = src;
            setStatus('status-hr', `Connected: ${src.name}`, 'ok');
            src.onDisconnect(() => {
              if (session) setPill('pill-hr', 'HR lost', 'warn');
              else setStatus('status-hr', 'Disconnected', 'err');
            });
            if (session) {
              subscribeHr(src, (msg) => session.onHr(msg));
              setPill('pill-hr', src.name, 'ok');
            }
          })();
        } else if (paired.hr) {
          setStatus('status-hr', 'Not found — tap Pair', '');
        }

        if (paired.ftms && byId.get(paired.ftms.id)) {
          (async () => {
            const src = await retryConnect(reconnectFTMS, byId.get(paired.ftms.id));
            if (!src) { setStatus('status-ftms', 'Not found — tap Pair', ''); return; }
            if (ftmsSrc) return; // already connected
            ftmsSrc = src;
            setStatus('status-ftms', `Connected: ${src.name}`, 'ok');
            src.onDisconnect(() => {
              ftmsSrc = null;
              if (session) setPill('pill-ftms', 'Rollers lost', 'warn');
              else setStatus('status-ftms', 'Disconnected', 'err');
            });
            if (session) {
              try { rememberDevice('ftms', src.device); } catch {}
              attachFtmsMidRide(src);
              setPill('pill-ftms', src.name, 'ok');
            }
          })();
        } else if (paired.ftms) {
          setStatus('status-ftms', 'Not found — tap Pair', '');
        }
      })();
    }
  }

  // ---------- Ride phase ----------

  function startRide() {
    lastPowerTs = null;
    const resumeElapsedSec = resumeFrom ? (resumeFrom.durationSec || 0) : 0;
    const priorSamples = resumeFrom ? (resumeFrom.samples || []) : [];
    virtualDistM = priorSamples.reduce((acc, s) => s.power > 0 ? acc + Math.pow(s.power / 0.3, 1 / 3) : acc, 0);
    session = createSession({ workout, ftp, sim: simMode, resumeElapsedSec, priorSamples });
    session.start();
    subscribePower(powerSrc, (msg) => {
      session.onPower(msg);
      const p = msg.power ?? 0;
      if (p >= 25) {
        lastPowerTs = performance.now();
        clearAutoPause();
        // Auto-resume if paused and power comes back.
        if (session && session.state === 'paused' && !autoResumeTimer) {
          autoResumeTimer = setTimeout(() => {
            autoResumeTimer = null;
            if (session && session.state === 'paused') {
              session.resume();
              hideBanner();
              log('ride.auto_resumed', {});
              updateRideUI();
            }
          }, 5000);
          const b = document.getElementById('banner');
          if (b) {
            b.hidden = false;
            b.innerHTML = `<span>Pedaling detected — resuming in 5 s</span> <button class="btn" id="btn-cancel-auto-resume">Cancel</button>`;
            document.getElementById('btn-cancel-auto-resume')?.addEventListener('click', () => {
              clearAutoResume();
              showBanner('Paused.', {});
            });
          }
        }
      }
    });
    if (hrSrc && hrSrc !== powerSrc) subscribeHr(hrSrc, (msg) => session.onHr(msg));
    else if (typeof powerSrc.onHr === 'function') subscribeHr(powerSrc, (msg) => session.onHr(msg));
    wireDisconnects();
    renderRide();
    timer = setInterval(onTimer, 250);
    onTimer();
    log('ride.started', { workout: workout.name, sim: simMode, totalSec, difficulty: session.difficulty, erg: !!ftmsSrc });

    if (navigator.wakeLock) {
      navigator.wakeLock.request('screen').then((wl) => { wakeLock = wl; }).catch(() => {});
    }
    onVisibilityChange = () => {
      if (!document.hidden && session && navigator.wakeLock) {
        navigator.wakeLock.request('screen').then((wl) => { wakeLock = wl; }).catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    onFullscreenChange = () => {
      const btn = document.getElementById('btn-fullscreen');
      if (btn) btn.innerHTML = document.fullscreenElement ? ICONS.exitFullscreen : ICONS.fullscreen;
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);

    if (ftmsSrc) {
      const s0 = session.snapshot();
      const t0 = s0.segment ? targetAt(s0.segment, 0) : null;
      ergCtrl.reset(t0);
      ergTimer = setInterval(async () => {
        if (!ftmsSrc || !session || session.state !== 'running' || !ergEnabled || rollerMode !== 'erg') return;
        const s = session.snapshot();
        const seg = s.segment;
        if (!seg || seg.kind === 'free') return;
        const target = targetAt(seg, s.elapsed);
        if (target == null) return;
        const measured = s.live.power3s ?? s.live.power;
        const sp = ergCtrl.tick(measured, target);
        if (sp != null) await ftmsSrc.setTargetPower(sp);
      }, 1500);

      const ergBtn = document.getElementById('btn-erg');
      if (ergBtn) {
        ergBtn.addEventListener('click', () => {
          ergEnabled = !ergEnabled;
          ergBtn.textContent = ergEnabled ? 'ERG on' : 'ERG off';
          ergBtn.className = ergEnabled ? 'btn big ok' : 'btn big';
          log('ride.erg_toggled', { ergEnabled });
        });
      }

      // Roller mode: ERG ↔ Incline (mutually exclusive)
      const btnRollerErg = document.getElementById('btn-roller-erg');
      const btnRollerIncline = document.getElementById('btn-roller-incline');
      const rollerErgCtrl = document.getElementById('roller-erg-ctrl');
      const rollerInclineCtrl = document.getElementById('roller-incline-ctrl');
      if (btnRollerErg && btnRollerIncline) {
        btnRollerErg.addEventListener('click', () => {
          rollerMode = 'erg';
          btnRollerErg.classList.add('active');
          btnRollerIncline.classList.remove('active');
          rollerErgCtrl.hidden = false;
          rollerInclineCtrl.hidden = true;
          log('ride.roller_mode', { mode: 'erg' });
        });
        btnRollerIncline.addEventListener('click', () => {
          rollerMode = 'incline';
          btnRollerIncline.classList.add('active');
          btnRollerErg.classList.remove('active');
          rollerErgCtrl.hidden = true;
          rollerInclineCtrl.hidden = false;
          ftmsSrc.setGrade(inclinePct).catch(() => {});
          log('ride.roller_mode', { mode: 'incline' });
        });
      }

      // Incline +/- (0.5% steps, clamped −10% to +10%)
      const btnInclineDown = document.getElementById('btn-incline-down');
      const btnInclineUp = document.getElementById('btn-incline-up');
      const inclineValEl = document.getElementById('incline-val');
      if (btnInclineDown && btnInclineUp) {
        const applyIncline = (delta) => {
          inclinePct = Math.round(Math.max(-10, Math.min(10, inclinePct + delta)) * 10) / 10;
          if (inclineValEl) inclineValEl.textContent = inclinePct.toFixed(1) + '%';
          ftmsSrc.setGrade(inclinePct).catch(() => {});
          log('ride.incline_changed', { inclinePct });
        };
        btnInclineDown.addEventListener('click', () => applyIncline(-0.5));
        btnInclineUp.addEventListener('click', () => applyIncline(0.5));
      }
    }
  }

  function attachFtmsMidRide(src) {
    ftmsSrc = src;
    if (!jr && !document.getElementById('btn-erg')) {
      const panelBottom = document.querySelector('.panel-controls-left') || document.querySelector('.panel-bottom');
      if (panelBottom) {
        const div = document.createElement('div');
        div.className = 'roller-ctl';
        div.innerHTML = `
          <div class="view-toggle">
            <button class="view-btn active" id="btn-roller-erg">ERG</button>
            <button class="view-btn" id="btn-roller-incline">Incline</button>
          </div>
          <div id="roller-erg-ctrl" class="roller-mode-ctrl">
            <button class="btn big ok" id="btn-erg">ERG on</button>
          </div>
          <div id="roller-incline-ctrl" class="roller-mode-ctrl" hidden>
            <button class="btn" id="btn-incline-down" aria-label="Decrease incline">−</button>
            <span class="diff-val" id="incline-val">0.0%</span>
            <button class="btn" id="btn-incline-up" aria-label="Increase incline">+</button>
          </div>`;
        panelBottom.appendChild(div);

        const ergBtn = document.getElementById('btn-erg');
        if (ergBtn) {
          ergBtn.addEventListener('click', () => {
            ergEnabled = !ergEnabled;
            ergBtn.textContent = ergEnabled ? 'ERG on' : 'ERG off';
            ergBtn.className = ergEnabled ? 'btn big ok' : 'btn big';
            log('ride.erg_toggled', { ergEnabled });
          });
        }
        const btnRollerErg = document.getElementById('btn-roller-erg');
        const btnRollerIncline = document.getElementById('btn-roller-incline');
        const rollerErgCtrl = document.getElementById('roller-erg-ctrl');
        const rollerInclineCtrl = document.getElementById('roller-incline-ctrl');
        if (btnRollerErg && btnRollerIncline) {
          btnRollerErg.addEventListener('click', () => {
            rollerMode = 'erg';
            btnRollerErg.classList.add('active');
            btnRollerIncline.classList.remove('active');
            rollerErgCtrl.hidden = false;
            rollerInclineCtrl.hidden = true;
            log('ride.roller_mode', { mode: 'erg' });
          });
          btnRollerIncline.addEventListener('click', () => {
            rollerMode = 'incline';
            btnRollerIncline.classList.add('active');
            btnRollerErg.classList.remove('active');
            rollerErgCtrl.hidden = true;
            rollerInclineCtrl.hidden = false;
            if (ftmsSrc) ftmsSrc.setGrade(inclinePct).catch(() => {});
            log('ride.roller_mode', { mode: 'incline' });
          });
        }
        const inclineValEl = document.getElementById('incline-val');
        const btnInclineDown = document.getElementById('btn-incline-down');
        const btnInclineUp = document.getElementById('btn-incline-up');
        if (btnInclineDown && btnInclineUp) {
          const applyIncline = (delta) => {
            inclinePct = Math.round(Math.max(-10, Math.min(10, inclinePct + delta)) * 10) / 10;
            if (inclineValEl) inclineValEl.textContent = inclinePct.toFixed(1) + '%';
            if (ftmsSrc) ftmsSrc.setGrade(inclinePct).catch(() => {});
            log('ride.incline_changed', { inclinePct });
          };
          btnInclineDown.addEventListener('click', () => applyIncline(-0.5));
          btnInclineUp.addEventListener('click', () => applyIncline(0.5));
        }
      }
    }

    if (ergTimer) { clearInterval(ergTimer); ergTimer = null; }
    const s0 = session ? session.snapshot() : null;
    const t0 = s0 && s0.segment ? targetAt(s0.segment, 0) : null;
    ergCtrl.reset(t0);
    ergTimer = setInterval(async () => {
      if (!ftmsSrc || !session || session.state !== 'running' || !ergEnabled || rollerMode !== 'erg') return;
      const s = session.snapshot();
      const seg = s.segment;
      if (!seg || seg.kind === 'free') return;
      const target = targetAt(seg, s.elapsed);
      if (target == null) return;
      const measured = s.live.power3s ?? s.live.power;
      const sp = ergCtrl.tick(measured, target);
      if (sp != null) await ftmsSrc.setTargetPower(sp);
    }, 1500);
    log('ride.ftms_attached', { name: src.name });
  }

  function wireDisconnects() {
    if (powerSrc && !simMode) {
      powerSrc.onDisconnect(() => {
        if (!session || session.state === 'finished') return;
        if (session.state === 'running') session.pause();
        setPill('pill-pwr', 'Power lost', 'warn');
        showBanner('Power meter disconnected. Ride paused.', { reconnect: true });
        log('ride.power_lost', {});
      });
    }
    if (hrSrc && hrSrc !== powerSrc && !simMode) {
      hrSrc.onDisconnect(() => {
        setPill('pill-hr', 'HR lost', 'warn');
        log('ride.hr_lost', {});
      });
    }
  }

  function renderRide() {
    root.innerHTML = `
      <section class="screen screen-ride${jr ? ' just-ride' : ''}">
        <header class="ride-head">
          <div class="ride-title">
            <h2>${esc(workout.name)}</h2>
            <button class="pill ok" id="pill-pwr" type="button" title="Pair devices">${simMode ? 'Simulator' : 'Power connected'}</button>
            <button class="pill" id="pill-hr" type="button" title="Pair devices">${simMode ? 'Simulator HR' : (hrSrc ? 'HR connected' : 'No HR')}</button>
            ${!simMode ? `<button class="pill${ftmsSrc ? ' ok' : ''}" id="pill-ftms" type="button" title="Pair rollers">${ftmsSrc ? ftmsSrc.name : 'No rollers'}</button>` : ''}
          </div>
          ${jr
            ? `<div class="ride-clock"><span id="clock-elapsed">00:00</span></div>`
            : `<div class="ride-clock"><span id="clock-elapsed">00:00</span><span class="dim"> / </span><span id="clock-total">${fmtTime(totalSec)}</span></div>`
          }
          <button class="btn-icon" id="btn-fullscreen" title="Fullscreen" aria-label="Toggle fullscreen">${ICONS.fullscreen}</button>
        </header>

        <div class="ride-body">
          <div class="tile tile-primary hero-power" id="tile-3s">
            <div class="tile-top-row">
              <div class="metrics-left">
                <div class="pwr-primary">
                  <div class="metric-col-label">Power</div>
                  <div class="pwr-with-icon">
                    <span class="side-icon pwr-icon">${ICONS.power}</span>
                    <div class="pwr-val"><span id="v-3s" class="pwr-num">--</span></div>
                  </div>
                  <div class="metric-zone-label" id="pwr-zone"></div>
                </div>
                <div class="side-metric" style="margin-left:clamp(40px,8vw,120px)">
                  <span class="side-icon">${ICONS.cadence}</span>
                  <div class="side-body">
                    <div class="metric-col-label">Cadence</div>
                    <div class="side-val"><span id="v-cad">--</span></div>
                    <div class="metric-zone-label"></div>
                  </div>
                </div>
                <div class="side-metric" style="margin-left:clamp(8px,1.2vw,18px)">
                  <span class="side-icon">${ICONS.hr}</span>
                  <div class="side-body">
                    <div class="metric-col-label">Heart rate</div>
                    <div class="side-val"><span id="v-hr">--</span></div>
                    <div class="metric-zone-label" id="hr-zone"></div>
                  </div>
                </div>
              </div>
            </div>
            ${jr ? `` : `
            <div class="zone-gauge" id="power-ind" data-state="" aria-live="polite">
              <div class="zone-track">
                <div class="zone-band" id="zone-band"></div>
                <div class="zone-tick" id="zone-tick"></div>
                <div class="zone-avg-pip" id="zone-avg-pip"></div>
                <div class="zone-pip" id="zone-pip"></div>
                <span class="zone-avg-label" id="zone-avg-label"></span>
              </div>
              <div class="zone-row">
                <span class="zone-range" id="zone-range"></span>
              </div>
              <div class="zone-status">
                <span class="zone-s-icon" id="power-ind-icon"></span>
                <span class="zone-s-label" id="power-ind-label"></span>
              </div>
            </div>`}
            ${jr ? `` : `
            <div class="iv-time-bar">
              <div class="iv-time-fill" id="iv-time-fill"></div>
              <span class="iv-time-label" id="iv-time-label"></span>
            </div>`}
            <div class="live-chart-wrap"><canvas id="live-chart"></canvas></div>
            ${jr ? `
            <div class="jr-stats">
              <div class="jr-stat">
                <div class="jr-label">Avg power</div>
                <div class="jr-val"><span id="jr-avg">--</span></div>
              </div>
              <div class="jr-stat">
                <div class="jr-label">Distance / mi</div>
                <div class="jr-val"><span id="jr-dist">--</span></div>
              </div>
              <div class="jr-stat">
                <div class="jr-label">Moving time</div>
                <div class="jr-val" id="jr-elapsed">--:--</div>
              </div>
              <div class="jr-stat">
                <div class="jr-label">Load / TSS</div>
                <div class="jr-val"><span id="jr-tss">--</span></div>
              </div>
            </div>` : ``}
            ${simMode ? `<div class="sim-drag">
              <input type="range" id="sim-power-slider" min="0" max="${Math.round(ftp * 2.5)}" value="${Math.round(ftp)}" step="1" aria-label="Simulated power">
              <div class="sim-drag-row">
                <span class="sim-drag-label">Sim power</span>
                <span class="sim-drag-val" id="sim-power-val">Auto</span>
                <button class="btn sim-drag-auto" id="sim-power-auto">Auto</button>
              </div>
            </div>` : ''}
            ${jr ? `
            <div class="panel-actions">
              <button class="btn big primary" id="btn-pause">Pause</button>
              <span style="flex:1"></span>
              <button class="btn big danger" id="btn-end">End ride</button>
            </div>
            <div class="panel-keyhint"><span class="keyhint"><kbd>Space</kbd> pause</span></div>
            ` : `
            <div class="panel-controls">
              <div class="panel-controls-left">
                <div class="view-toggle">
                  <button class="view-btn active" id="btn-view-3s">3 s</button>
                  <button class="view-btn" id="btn-view-avg">avg</button>
                </div>
                <div class="difficulty-ctl" role="group" aria-label="Workout difficulty">
                  <span class="ed-field-label">Difficulty</span>
                  <button class="btn" id="btn-diff-down" aria-label="Decrease difficulty 5%">−5%</button>
                  <span class="diff-val" id="diff-val">${Math.round(session.difficulty * 100)}%</span>
                  <button class="btn" id="btn-diff-up" aria-label="Increase difficulty 5%">+5%</button>
                </div>
                ${ftmsSrc ? `
                <div class="roller-ctl">
                  <div class="view-toggle">
                    <button class="view-btn active" id="btn-roller-erg">ERG</button>
                    <button class="view-btn" id="btn-roller-incline">Incline</button>
                  </div>
                  <div id="roller-erg-ctrl" class="roller-mode-ctrl">
                    <button class="btn big ok" id="btn-erg">ERG on</button>
                  </div>
                  <div id="roller-incline-ctrl" class="roller-mode-ctrl" hidden>
                    <button class="btn" id="btn-incline-down" aria-label="Decrease incline">−</button>
                    <span class="diff-val" id="incline-val">0.0%</span>
                    <button class="btn" id="btn-incline-up" aria-label="Increase incline">+</button>
                  </div>
                </div>` : ''}
              </div>
              <div class="panel-controls-right">
                <button class="btn big primary" id="btn-pause">Pause</button>
                <button class="btn big" id="btn-skip">Skip interval</button>
                <button class="btn big danger" id="btn-end">End ride</button>
              </div>
            </div>
            <div class="panel-keyhint"><span class="keyhint"><kbd>Space</kbd> pause</span></div>
            `}
          </div>

          ${jr ? '' : `
          <div class="ride-context">
            <div class="workout-rail" id="workout-rail">
              ${segs.map((seg, i) => {
                const w = seg.kind === 'steady' ? seg.targetW
                  : seg.kind === 'range' ? (seg.loW + seg.hiW) / 2
                  : seg.kind === 'ramp' ? (seg.startW + seg.endW) / 2
                  : 0;
                const railColor = seg.kind === 'free' ? '#4b5563' : zoneColor(w / ftp);
                const repTag = seg.repeatCount > 1 ? ` <span class="rail-rep">${seg.repeatIdx + 1}/${seg.repeatCount}</span>` : '';
                return `<div class="rail-item" data-index="${i}" data-state="upcoming">
                  <div class="rail-block" style="background:${railColor}"></div>
                  <div class="rail-body">
                    <span class="rail-name">${esc(seg.label)}${repTag}</span>
                    <span class="rail-meta">${fmtTime(seg.durationSec)} · ${formatTarget(seg)}</span>
                  </div>
                </div>`;
              }).join('')}
            </div>
          </div>`}
        </div>

        <div class="banner" id="banner" hidden></div>

        <div class="modal-backdrop" id="pair-modal" hidden>
          <div class="modal" role="dialog" aria-modal="true" aria-label="Pair devices">
            <div class="modal-head">
              <h3>Pair devices</h3>
              <button class="btn" id="pair-close">Close</button>
            </div>
            <div class="connect-grid">
              <button class="dev-tile" id="pair-power" type="button">
                <span class="dev-icon">${ICONS.power}</span>
                <span class="dev-body">
                  <span class="dev-name">Power meter</span>
                  <span class="dev-sub">SRAM AXS · Cycling Power</span>
                  <span class="status" id="pair-status-power">${simMode ? 'Simulator running' : 'Not connected'}</span>
                </span>
                <span class="dev-cta">Pair</span>
              </button>
              <button class="dev-tile" id="pair-hr" type="button">
                <span class="dev-icon">${ICONS.hr}</span>
                <span class="dev-body">
                  <span class="dev-name">Heart rate</span>
                  <span class="dev-sub">Garmin strap · Heart Rate</span>
                  <span class="status" id="pair-status-hr">${simMode ? 'Simulator running' : (hrSrc ? 'Connected' : 'Not connected')}</span>
                </span>
                <span class="dev-cta">Pair</span>
              </button>
              ${simMode ? '' : `<button class="dev-tile" id="pair-ftms" type="button">
                <span class="dev-icon">${ICONS.rollers}</span>
                <span class="dev-body">
                  <span class="dev-name">Rollers</span>
                  <span class="dev-sub">InsideRide E-Motion · FTMS</span>
                  <span class="status" id="pair-status-ftms">${ftmsSrc ? `Connected: ${esc(ftmsSrc.name)}` : 'Not connected'}</span>
                </span>
                <span class="dev-cta">Pair</span>
              </button>`}
            </div>
            <p class="hint">Pairing mid-ride keeps the workout running. A new source replaces the old one.</p>
          </div>
        </div>
      </section>`;

    document.getElementById('btn-pause').addEventListener('click', () => {
      if (!session) return;
      clearAutoResume();
      clearAutoPause();
      if (session.state === 'running') {
        session.pause();
        showBanner('Paused.', {});
      } else if (session.state === 'paused') {
        session.resume();
        hideBanner();
      }
      updateRideUI();
    });

    const skipBtn = document.getElementById('btn-skip');
    if (skipBtn) skipBtn.addEventListener('click', () => {
      if (!session) return;
      session.skip();
      if (session.state === 'finished') finishRide();
    });

    document.getElementById('btn-end').addEventListener('click', () => {
      if (!session) return;
      if (session.state === 'finished') { finishRide(); return; }
      if (session.state === 'running') session.pause();
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay';
      overlay.innerHTML = `
        <div class="modal-card end-ride-card">
          <h3>End ride?</h3>
          <div class="modal-actions">
            <button class="btn primary" id="end-save">Save ride</button>
            <button class="btn danger" id="end-discard">Discard</button>
          </div>
        </div>`;
      document.body.appendChild(overlay);
      document.getElementById('end-save').addEventListener('click', () => {
        overlay.remove();
        finishRide();
      });
      document.getElementById('end-discard').addEventListener('click', () => {
        if (!confirm('Discard this ride? This cannot be undone.')) return;
        overlay.remove();
        discardRide();
      });
    });

    const bump = (d) => {
      if (!session) return;
      session.setDifficulty(session.difficulty + d * DIFFICULTY_STEP);
      railSig = -1;
      updateRideUI();
    };
    const diffDown = document.getElementById('btn-diff-down');
    const diffUp = document.getElementById('btn-diff-up');
    if (diffDown) diffDown.addEventListener('click', () => bump(-1));
    if (diffUp) diffUp.addEventListener('click', () => bump(1));

    // Sim power slider — lives inside the power tile, only rendered in simMode
    if (simMode) {
      const slider = document.getElementById('sim-power-slider');
      const valEl = document.getElementById('sim-power-val');
      slider.addEventListener('input', () => {
        const w = Number(slider.value);
        if (powerSrc && powerSrc.setOverride) powerSrc.setOverride(w);
        valEl.textContent = `${w} W`;
      });
      document.getElementById('sim-power-auto').addEventListener('click', () => {
        if (powerSrc && powerSrc.clearOverride) powerSrc.clearOverride();
        valEl.textContent = 'Auto';
      });
    }

    // View mode toggle: 3s power vs interval average (not shown in Just Ride mode)
    const view3sBtn = document.getElementById('btn-view-3s');
    const viewAvgBtn = document.getElementById('btn-view-avg');
    if (view3sBtn) view3sBtn.addEventListener('click', () => {
      viewMode = '3s';
      view3sBtn.classList.add('active');
      viewAvgBtn.classList.remove('active');
      indState = null;
      updateRideUI();
    });
    if (viewAvgBtn) viewAvgBtn.addEventListener('click', () => {
      viewMode = 'avg';
      viewAvgBtn.classList.add('active');
      view3sBtn.classList.remove('active');
      indState = null;
      updateRideUI();
    });

    document.getElementById('btn-fullscreen').addEventListener('click', () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => {});
      } else {
        document.exitFullscreen();
      }
    });

    // Mid-ride pairing: the header pills open this dialog.
    const pairModal = document.getElementById('pair-modal');
    const pairStatus = (id, text, cls) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = text;
      el.className = 'status' + (cls ? ' ' + cls : '');
    };
    document.getElementById('pair-close').addEventListener('click', () => { pairModal.hidden = true; });
    pairModal.addEventListener('click', (e) => { if (e.target === pairModal) pairModal.hidden = true; });
    document.getElementById('pill-pwr').addEventListener('click', () => { pairModal.hidden = false; });
    document.getElementById('pill-hr').addEventListener('click', () => { pairModal.hidden = false; });
    document.getElementById('pill-ftms')?.addEventListener('click', () => { pairModal.hidden = false; });

    document.getElementById('pair-power').addEventListener('click', async () => {
      pairStatus('pair-status-power', 'Choose your meter in the browser dialog...', '');
      try {
        const src = await connectPowerMeter();
        if (simMode && powerSrc && powerSrc.disconnect) { try { powerSrc.disconnect(); } catch (e) { /* ignore */ } }
        simMode = false;
        powerSrc = src;
        try { rememberDevice('power', src.device); } catch { /* non-critical */ }
        subscribePower(src, (msg) => session.onPower(msg));
        src.onDisconnect(() => {
          if (!session || session.state === 'finished') return;
          if (session.state === 'running') session.pause();
          setPill('pill-pwr', 'Power lost', 'warn');
          showBanner('Power meter disconnected. Ride paused.', { reconnect: true });
          log('ride.power_lost', {});
        });
        setPill('pill-pwr', 'Power connected', 'ok');
        pairStatus('pair-status-power', `Connected: ${src.name}`, 'ok');
        log('ride.power_paired_live', { name: src.name });
        if (session.state === 'paused') showBanner('Power connected. Press Resume to keep riding.');
      } catch (err) {
        pairStatus('pair-status-power', describeBleError(err), 'err');
      }
    });

    document.getElementById('pair-hr').addEventListener('click', async () => {
      pairStatus('pair-status-hr', 'Choose your strap in the browser dialog...', '');
      try {
        const src = await connectHeartRate();
        hrSrc = src;
        try { rememberDevice('hr', src.device); } catch { /* non-critical */ }
        subscribeHr(src, (msg) => session.onHr(msg));
        src.onDisconnect(() => {
          setPill('pill-hr', 'HR lost', 'warn');
          log('ride.hr_lost', {});
        });
        setPill('pill-hr', 'HR connected', 'ok');
        pairStatus('pair-status-hr', `Connected: ${src.name}`, 'ok');
        log('ride.hr_paired_live', { name: src.name });
      } catch (err) {
        pairStatus('pair-status-hr', describeBleError(err), 'err');
      }
    });

    const pairFtmsBtn = document.getElementById('pair-ftms');
    if (pairFtmsBtn) {
      pairFtmsBtn.addEventListener('click', async () => {
        const p = getPaired();
        pairStatus('pair-status-ftms', 'Connecting…', '');
        let src = null;
        if (p.ftms) {
          try {
            const permitted = await getPermittedDevices();
            const dev = permitted.find((d) => d.id === p.ftms.id);
            if (dev) src = await reconnectFTMS(dev);
          } catch { /* fall through to picker */ }
        }
        if (!src) {
          pairStatus('pair-status-ftms', 'Choose your rollers in the browser dialog…', '');
          try { src = await connectFTMS(); } catch (err) {
            pairStatus('pair-status-ftms', describeBleError(err), 'err');
            return;
          }
        }
        if (src) {
          try { rememberDevice('ftms', src.device); } catch {}
          src.onDisconnect(() => {
            setPill('pill-ftms', 'Rollers lost', 'warn');
            ftmsSrc = null;
            log('ride.ftms_lost', {});
          });
          pairStatus('pair-status-ftms', `Connected: ${src.name}`, 'ok');
          setPill('pill-ftms', src.name, 'ok');
          log('ride.ftms_paired_live', { name: src.name });
          attachFtmsMidRide(src);
        }
      });
    }
  }

  // Space toggles pause/resume while the ride screen is up.
  function onKeydown(e) {
    if (e.key === 'Escape') {
      const m = document.getElementById('pair-modal');
      if (m && !m.hidden) { m.hidden = true; return; }
    }
    if (e.code !== 'Space') return;
    if (!session || !document.querySelector('.screen-ride')) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    e.preventDefault();
    if (e.target && e.target.tagName === 'BUTTON') e.target.blur();
    clearAutoResume();
    clearAutoPause();
    if (session.state === 'running') {
      session.pause();
      showBanner('Paused.', {});
    } else if (session.state === 'paused') {
      session.resume();
      hideBanner();
    }
    updateRideUI();
  }
  document.addEventListener('keydown', onKeydown);

  function setPill(id, text, cls) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.className = 'pill' + (cls ? ' ' + cls : '');
  }

  function showBanner(text, { reconnect = false } = {}) {
    const b = document.getElementById('banner');
    if (!b) return;
    b.hidden = false;
    b.innerHTML = `<span>${esc(text)}</span>`;
    if (reconnect) {
      const rb = document.createElement('button');
      rb.className = 'btn';
      rb.textContent = 'Reconnect power';
      rb.addEventListener('click', async () => {
        rb.disabled = true;
        try {
          const src = await connectPowerMeter();
          powerSrc = src;
          subscribePower(src, (msg) => session.onPower(msg));
          src.onDisconnect(() => {
            if (!session || session.state === 'finished') return;
            if (session.state === 'running') session.pause();
            setPill('pill-pwr', 'Power lost', 'warn');
            showBanner('Power meter disconnected. Ride paused.', { reconnect: true });
          });
          setPill('pill-pwr', 'Power connected', 'ok');
          showBanner('Power reconnected. Press Resume to keep riding.', { reconnect: false });
          log('ride.power_reconnected', { name: src.name });
        } catch (err) {
          showBanner(describeBleError(err), { reconnect: true });
        }
      });
      b.appendChild(rb);
    }
    if (session && session.state === 'paused') {
      const res = document.createElement('button');
      res.className = 'btn primary';
      res.textContent = 'Resume';
      res.addEventListener('click', () => {
        if (session.state === 'paused') session.resume();
        hideBanner();
        updateRideUI();
      });
      b.appendChild(res);
    }
  }

  function hideBanner() {
    const b = document.getElementById('banner');
    if (b) { b.hidden = true; b.innerHTML = ''; }
  }

  function drawLiveChart(canvas, samples, avgPower, avgHr) {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    if (canvas.width !== Math.round(rect.width * dpr) || canvas.height !== Math.round(rect.height * dpr)) {
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.scale(dpr, dpr);
    const W = rect.width;
    const H = rect.height;
    ctx.clearRect(0, 0, W, H);
    if (!samples.length) { ctx.restore(); return; }

    // Last 5 min or full ride.
    const tMax = samples[samples.length - 1].t;
    const tMin = Math.max(0, tMax - 300);
    const vis = samples.filter((s) => s.t >= tMin);
    if (!vis.length) { ctx.restore(); return; }

    const PAD_B = 16; // room for time labels
    const CH = H - PAD_B; // chart height
    const pVals = vis.map((s) => s.power).filter((v) => v != null && v > 0);
    const maxP = Math.max(...pVals, avgPower ?? 0, 50) * 1.15;
    // Fixed scale: 300 s fills 2/3 of width. Chart grows from left then scrolls.
    const CHART_W = Math.round(W * 2 / 3);
    const WINDOW_SEC = 300;
    const tx = (t) => ((t - tMin) / WINDOW_SEC) * CHART_W;
    const py = (p) => CH - (Math.max(0, p) / maxP) * CH * 0.88 - CH * 0.04;
    const hy = (hr) => CH - ((hr - 40) / (220 - 40)) * CH * 0.88 - CH * 0.04;

    // Power fill + line.
    const withP = vis.filter((s) => s.power != null);
    if (withP.length >= 2) {
      ctx.beginPath();
      ctx.moveTo(tx(withP[0].t), CH);
      for (const s of withP) ctx.lineTo(tx(s.t), py(s.power));
      ctx.lineTo(tx(withP[withP.length - 1].t), CH);
      ctx.closePath();
      ctx.fillStyle = 'rgba(200,246,93,0.10)';
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(tx(withP[0].t), py(withP[0].power));
      for (let i = 1; i < withP.length; i++) ctx.lineTo(tx(withP[i].t), py(withP[i].power));
      ctx.strokeStyle = 'rgba(200,246,93,0.85)';
      ctx.lineWidth = 1.5;
      ctx.lineJoin = 'round';
      ctx.stroke();
    }

    // Avg power dashed line.
    if (avgPower != null && avgPower > 0) {
      const y = py(avgPower);
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(tx(tMax), y);
      ctx.strokeStyle = 'rgba(200,246,93,0.45)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // HR line.
    const withHr = vis.filter((s) => s.hr != null);
    if (withHr.length >= 2) {
      ctx.beginPath();
      ctx.moveTo(tx(withHr[0].t), hy(withHr[0].hr));
      for (let i = 1; i < withHr.length; i++) ctx.lineTo(tx(withHr[i].t), hy(withHr[i].hr));
      ctx.strokeStyle = 'rgba(248,113,113,0.85)';
      ctx.lineWidth = 1.5;
      ctx.lineJoin = 'round';
      ctx.stroke();
    }

    // Avg HR dashed line.
    if (avgHr != null && avgHr > 0) {
      const y = hy(avgHr);
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(tx(tMax), y);
      ctx.strokeStyle = 'rgba(248,113,113,0.4)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Time labels along bottom at every 60 s.
    ctx.font = '10px system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.3)';
    ctx.textAlign = 'center';
    const firstMinute = Math.ceil(tMin / 60) * 60;
    for (let t = firstMinute; t <= tMax; t += 60) {
      const x = tx(t);
      ctx.fillRect(x - 0.5, CH, 1, 4);
      ctx.fillText(fmtTime(t), x, H - 2);
    }

    ctx.restore();
  }

  function clearAutoResume() {
    if (autoResumeTimer) { clearTimeout(autoResumeTimer); autoResumeTimer = null; }
  }

  function clearAutoPause() {
    if (autoPauseTimer) { clearTimeout(autoPauseTimer); autoPauseTimer = null; }
  }

  function onTimer() {
    if (!session) return;
    if (session.state === 'running') {
      const res = session.tick();
      if (res.done) { finishRide(); return; }
      const snap = session.snapshot();
      // Virtual distance: simplified aero model v = (P/0.3)^(1/3) m/s.
      if (jr) {
        const p = snap.live.power ?? 0;
        if (p > 0) virtualDistM += Math.pow(p / 0.3, 1 / 3) * 0.25;
      }
      // Auto-pause after 10 s of no meaningful power (not in sim mode).
      if (!simMode && lastPowerTs !== null) {
        const silentMs = performance.now() - lastPowerTs;
        if (silentMs >= 10000 && !autoPauseTimer) {
          autoPauseTimer = setTimeout(() => {
            autoPauseTimer = null;
            if (session && session.state === 'running') {
              session.pause();
              showBanner('No power — ride paused.');
              log('ride.auto_paused', {});
              updateRideUI();
            }
          }, 0);
        }
      }
    }
    updateRideUI();
  }

  function updateRideUI() {
    const s = session.snapshot();
    const seg = s.segment;
    if (!seg) return;
    const free = seg.kind === 'free';
    const targetNow = targetAt(seg, s.elapsed);

    document.getElementById('clock-elapsed').textContent = fmtTime(s.elapsed);
    const diffValEl = document.getElementById('diff-val');
    if (diffValEl) diffValEl.textContent = `${Math.round(session.difficulty * 100)}%`;

    const iv = intervalSummary(seg, s.samples.filter((smp) => smp.t >= seg.startSec));

    // Interval time bar (structured rides only).
    if (!jr) {
      const timePct = Math.min(100, (s.segElapsed / seg.durationSec) * 100);
      document.getElementById('iv-time-fill').style.width = `${timePct.toFixed(1)}%`;
      const ivTimeLabelEl = document.getElementById('iv-time-label');
      if (ivTimeLabelEl) ivTimeLabelEl.textContent = fmtTime(Math.ceil(s.segRemaining));
    }
    // When sim override is active use that value directly — bypasses 3s lag for instant feedback.
    const simOverride = simMode && powerSrc ? powerSrc.getOverride() : null;
    const p3 = simOverride != null ? simOverride
      : (s.live.power3s != null ? s.live.power3s : s.live.power);
    // activeVal is what drives the big number and the state arrows.
    const activeVal = (viewMode === 'avg' && iv.avgPower != null) ? iv.avgPower : p3;
    // One state drives every color cue. Free ride is always green — any power is valid.
    let wantState = '';
    if (free) {
      wantState = 'in';
    } else if (activeVal != null && targetNow != null) {
      if (inBand(activeVal, seg, s.elapsed, 5)) wantState = 'in';
      else if (activeVal > targetNow) wantState = 'over';
      else wantState = 'under';
    }
    // Slider always tracks 3s power regardless of view mode.
    if (simMode && simOverride == null) {
      const sl = document.getElementById('sim-power-slider');
      if (sl && p3 != null) sl.value = p3;
    }

    document.getElementById('v-3s').textContent = activeVal != null ? activeVal : '--';
    const pwrZoneEl = document.getElementById('pwr-zone');
    if (pwrZoneEl) {
      const z = pwrZone(activeVal, ftp);
      pwrZoneEl.textContent = z ? z.label : '';
      pwrZoneEl.style.color = z ? z.color : '';
    }
    const tileEl = document.getElementById('tile-3s');
    tileEl.classList.remove('in', 'near', 'off');
    if (wantState === 'in') tileEl.classList.add('in');
    else if (wantState === 'under') tileEl.classList.add('near');
    else if (wantState === 'over') tileEl.classList.add('off');

    // Keep arrow centered under the power column; stop above panel-actions.
    const statusEl = tileEl.querySelector('.zone-status');
    const pwrEl = tileEl.querySelector('.pwr-primary');
    if (statusEl && pwrEl) {
      const tRect = tileEl.getBoundingClientRect();
      const pRect = pwrEl.getBoundingClientRect();
      const panelActEl = tileEl.querySelector('.panel-actions');
      const bottomReserve = panelActEl
        ? Math.max(0, tRect.bottom - panelActEl.getBoundingClientRect().top)
        : 0;
      statusEl.style.left = `${pRect.left - tRect.left}px`;
      statusEl.style.width = `${pRect.width}px`;
      statusEl.style.top = `${pRect.bottom - tRect.top + 8}px`;
      statusEl.style.bottom = `${bottomReserve}px`;
    }

    // Zone gauge: target band + current power pip (not shown in Just Ride mode).
    if (!jr) {
    const gaugeEl = document.getElementById('power-ind');
    if (free || targetNow == null) {
      if (indState !== '') {
        indState = '';
        gaugeEl.dataset.state = '';
        document.getElementById('power-ind-icon').innerHTML = '';
        document.getElementById('power-ind-label').textContent = '';
        const lbl = document.getElementById('zone-avg-label');
        if (lbl) lbl.style.visibility = 'hidden';
      }
    } else {
      // Band edges: use explicit range for range segments, ±5% for steady/ramp.
      let lo, hi;
      if (seg.kind === 'range') {
        lo = seg.loW;
        hi = seg.hiW;
      } else {
        lo = Math.round(targetNow * 0.95);
        hi = Math.round(targetNow * 1.05);
      }
      const barMax = hi * 1.4;
      const pct = (w) => `${Math.min(100, Math.max(0, (w / barMax) * 100)).toFixed(1)}%`;

      document.getElementById('zone-band').style.left = pct(lo);
      document.getElementById('zone-band').style.width = `${((hi - lo) / barMax * 100).toFixed(1)}%`;
      document.getElementById('zone-tick').style.left = pct(targetNow);
      // Round pip = primary (activeVal); diamond pip = secondary (the other one).
      const primaryVal = activeVal;
      const secondaryVal = viewMode === 'avg' ? p3 : iv.avgPower;
      const pip = document.getElementById('zone-pip');
      if (primaryVal != null) {
        pip.style.left = pct(primaryVal);
        pip.style.visibility = 'visible';
      } else {
        pip.style.visibility = 'hidden';
      }
      const avgPip = document.getElementById('zone-avg-pip');
      if (avgPip) {
        if (secondaryVal != null) {
          avgPip.style.left = pct(secondaryVal);
          avgPip.style.visibility = 'visible';
        } else {
          avgPip.style.visibility = 'hidden';
        }
      }
      const avgLabelEl = document.getElementById('zone-avg-label');
      if (avgLabelEl) {
        if (iv.avgPower != null) {
          avgLabelEl.style.left = pct(iv.avgPower);
          avgLabelEl.textContent = `${iv.avgPower} W avg`;
          avgLabelEl.style.visibility = 'visible';
        } else {
          avgLabelEl.style.visibility = 'hidden';
        }
      }

      const rangeEl = document.getElementById('zone-range');
      rangeEl.textContent = `${lo}–${hi} W`;
      rangeEl.style.left = pct((lo + hi) / 2);

      // Status text updates only on state change.
      if (wantState !== indState) {
        indState = wantState;
        gaugeEl.dataset.state = wantState;
        document.getElementById('power-ind-icon').innerHTML =
          wantState === 'over' ? ARROW_DOWN : wantState === 'under' ? ARROW_UP : '';
      }
    }
    } // end !jr gauge block

    document.getElementById('v-hr').textContent = s.live.hr != null ? s.live.hr : '--';
    const hrZoneEl = document.getElementById('hr-zone');
    if (hrZoneEl) {
      const z = hrZone(s.live.hr, maxHr);
      hrZoneEl.textContent = z ? z.label : '';
      hrZoneEl.style.color = z ? z.color : '';
    }
    document.getElementById('v-cad').textContent = s.live.cadence != null ? s.live.cadence : '--';

    const pauseBtn = document.getElementById('btn-pause');
    if (pauseBtn) pauseBtn.textContent = s.state === 'paused' ? 'Resume' : 'Pause';

    // Workout rail: mark done/active/upcoming; refresh target text when difficulty changes.
    session.segments.forEach((seg, i) => {
      const el = document.querySelector(`.rail-item[data-index="${i}"]`);
      if (!el) return;
      el.dataset.state = i < s.segIndex ? 'done' : i === s.segIndex ? 'active' : 'upcoming';
    });
    if (!jr) {
      if (session.difficulty !== diffSig) {
        diffSig = session.difficulty;
        session.segments.forEach((seg, i) => {
          const meta = document.querySelector(`.rail-item[data-index="${i}"] .rail-meta`);
          if (meta) meta.textContent = `${fmtTime(seg.durationSec)} · ${formatTarget(seg)}`;
        });
      }
      if (s.segIndex !== railSig) {
        railSig = s.segIndex;
        const active = document.querySelector('.rail-item[data-state="active"]');
        if (active) active.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }

    // Live chart: power + HR + avg power line.
    const chartEl = document.getElementById('live-chart');
    if (chartEl) {
      const allPowers = s.samples.map((smp) => smp.power).filter((v) => v != null && v > 0);
      const rideAvg = allPowers.length ? Math.round(allPowers.reduce((a, b) => a + b, 0) / allPowers.length) : null;
      const allHrs = s.samples.map((smp) => smp.hr).filter((v) => v != null);
      const avgHr = allHrs.length ? Math.round(allHrs.reduce((a, b) => a + b, 0) / allHrs.length) : null;
      drawLiveChart(chartEl, s.samples, rideAvg, avgHr);
    }

    // Just Ride: show running avg, estimated TSS, virtual distance, elapsed.
    if (jr) {
      const avgEl = document.getElementById('jr-avg');
      const tssEl = document.getElementById('jr-tss');
      const distEl = document.getElementById('jr-dist');
      const elapsedEl = document.getElementById('jr-elapsed');
      if (avgEl) avgEl.textContent = iv.avgPower != null ? iv.avgPower : '--';
      if (elapsedEl) elapsedEl.textContent = fmtTime(s.elapsed);
      if (distEl) distEl.textContent = virtualDistM >= 50 ? (virtualDistM / 1609.34).toFixed(2) : '--';
      if (tssEl) {
        if (iv.avgPower != null && ftp > 0 && s.elapsed >= 10) {
          const IF_est = iv.avgPower / ftp;
          tssEl.textContent = Math.round((s.elapsed / 3600) * IF_est * IF_est * 100);
        } else {
          tssEl.textContent = '--';
        }
      }
    }
  }

  function discardRide() {
    if (timer) { clearInterval(timer); timer = null; }
    if (ergTimer) { clearInterval(ergTimer); ergTimer = null; }
    clearAutoResume();
    clearAutoPause();
    if (wakeLock) { try { wakeLock.release(); } catch {} wakeLock = null; }
    if (onVisibilityChange) { document.removeEventListener('visibilitychange', onVisibilityChange); onVisibilityChange = null; }
    if (onFullscreenChange) { document.removeEventListener('fullscreenchange', onFullscreenChange); onFullscreenChange = null; }
    document.removeEventListener('keydown', onKeydown);
    try { if (powerSrc) powerSrc.disconnect(); } catch { /* ignore */ }
    try { if (hrSrc && hrSrc !== powerSrc) hrSrc.disconnect(); } catch { /* ignore */ }
    try { if (ftmsSrc) ftmsSrc.disconnect(); } catch { /* ignore */ }
    session = null;
    log('ride.discarded', { workout: workout.name });
    onExit();
  }

  function finishRide() {
    if (timer) { clearInterval(timer); timer = null; }
    if (ergTimer) { clearInterval(ergTimer); ergTimer = null; }
    clearAutoResume();
    clearAutoPause();
    if (wakeLock) { try { wakeLock.release(); } catch {} wakeLock = null; }
    if (onVisibilityChange) { document.removeEventListener('visibilitychange', onVisibilityChange); onVisibilityChange = null; }
    if (onFullscreenChange) { document.removeEventListener('fullscreenchange', onFullscreenChange); onFullscreenChange = null; }
    document.removeEventListener('keydown', onKeydown);
    const ride = session.ride || session.finish();
    // Suspend (keep GATT alive) so "Continue ride" can reconnect instantly.
    const liveDevices = {
      power: powerSrc && !simMode ? powerSrc.device : null,
      hr: hrSrc && hrSrc !== powerSrc && !simMode ? hrSrc.device : null,
      ftms: ftmsSrc && !simMode ? ftmsSrc.device : null,
    };
    if (powerSrc && !simMode) powerSrc.suspend().catch(() => {}); else try { if (powerSrc) powerSrc.disconnect(); } catch { /* ignore */ }
    if (hrSrc && hrSrc !== powerSrc && !simMode) hrSrc.suspend().catch(() => {}); else try { if (hrSrc && hrSrc !== powerSrc) hrSrc.disconnect(); } catch { /* ignore */ }
    try { if (ftmsSrc) ftmsSrc.disconnect(); } catch { /* ignore */ }
    ride._liveDevices = liveDevices;
    ride._simMode = simMode;
    session = null;
    saveRide(ride);
    log('ride.finished', { workout: workout.name, durationSec: ride.durationSec, difficulty: ride.difficulty });

    // Suggest FTP/HR updates if the ride data implies they're off.
    const rideNp = ride.summary.overall.np;
    const rideHrSamples = (ride.samples || []).map((s) => s.hr).filter(Boolean);
    const rideMaxHrSeen = rideHrSamples.length ? Math.max(...rideHrSamples) : 0;
    const ftpSug = rideNp && ride.durationSec >= 1200 && rideNp > ftp ? rideNp : null;
    const hrSug = rideMaxHrSeen > 0 && rideMaxHrSeen > maxHr ? rideMaxHrSeen : null;

    if (ftpSug || hrSug) {
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay';
      const msgs = [];
      if (ftpSug) msgs.push(`Your normalized power was <b>${ftpSug} W</b> — above your current FTP of <b>${ftp} W</b>. Update FTP to ${ftpSug} W?`);
      if (hrSug) msgs.push(`Your max HR today was <b>${hrSug} bpm</b> — above your setting of <b>${maxHr} bpm</b>. Update max HR?`);
      overlay.innerHTML = `
        <div class="modal-card">
          <h3>Settings look low</h3>
          ${msgs.map((m) => `<p>${m}</p>`).join('')}
          <div class="modal-actions">
            <button class="btn primary" id="modal-update">Update &amp; continue</button>
            <button class="btn" id="modal-skip">Keep current</button>
          </div>
        </div>`;
      document.body.appendChild(overlay);
      const proceed = () => { overlay.remove(); onFinished(ride); };
      document.getElementById('modal-update').addEventListener('click', () => {
        if (ftpSug) setFtp(ftpSug);
        if (hrSug) { const p = getProfile(); setProfile({ ...p, maxHr: hrSug }); maxHr = hrSug; }
        log('ride.settings_updated', { ftpSug, hrSug });
        proceed();
      });
      document.getElementById('modal-skip').addEventListener('click', proceed);
    } else {
      onFinished(ride);
    }
  }

  if (resumeFrom && resumeFrom._simMode) {
    // Simulator continue: spin up a new sim and go straight to the ride.
    simMode = true;
    powerSrc = startSimulator(() => {
      if (!session) return { targetW: 0, drift: false, running: false };
      const s = session.snapshot();
      const t = s.segment ? targetAt(s.segment, s.elapsed) : null;
      return { targetW: t != null ? Math.round(t) : Math.round(ftp * 0.7), drift: s.segIndex % 2 === 1, running: s.state === 'running' };
    });
    startRide();
  } else if (liveDevices && (liveDevices.power || liveDevices.hr)) {
    // Real hardware: reconnect over still-open GATT (no picker, no pairing screen).
    root.innerHTML = `<section class="screen screen-connect" style="display:flex;align-items:center;justify-content:center;flex-direction:column;gap:16px">
      <div style="font-size:20px;font-weight:700">${esc(workout.name)}</div>
      <div class="meta" style="text-align:center">Resuming…</div>
    </section>`;
    (async () => {
      const [ps, hs] = await Promise.all([
        liveDevices.power ? reconnectPowerMeter(liveDevices.power).catch(() => null) : Promise.resolve(null),
        liveDevices.hr ? reconnectHeartRate(liveDevices.hr).catch(() => null) : Promise.resolve(null),
      ]);
      if (ps) { powerSrc = ps; } else { renderConnect(); return; }
      if (hs) hrSrc = hs;
      startRide();
    })();
  } else {
    renderConnect();
  }
}
