// Ride engine: active clock, 3s rolling power, 1 Hz sample log, live difficulty
// changes, and the compliance math (per-interval average vs target, time in
// band, NP/IF/TSS).

import { expandWorkout, clampDifficulty, uid } from './workouts.js?v=5';
import { log } from './log.js?v=5';

export const IN_RANGE_PCT = 5;
export const WIDE_RANGE_PCT = 10;
export const MAX_SAMPLES = 14400; // 4 h at 1 Hz
const SAMPLE_WINDOW_MS = 3000;

// --- Segment targets (pure, unit-tested) -------------------------------------

// Nominal target watts at time t inside the segment, or null for free ride.
export function targetAt(seg, tSec) {
  if (!seg || seg.kind === 'free') return null;
  if (seg.kind === 'ramp') {
    const p = Math.max(0, Math.min(1, (tSec - seg.startSec) / seg.durationSec));
    return seg.startW + (seg.endW - seg.startW) * p;
  }
  if (seg.kind === 'range') return (seg.loW + seg.hiW) / 2;
  return seg.targetW;
}

// Is `power` inside the acceptable band for this segment at time tSec?
// Returns null for free-ride segments (no goal to judge against).
export function inBand(power, seg, tSec, pct) {
  if (!seg || seg.kind === 'free') return null;
  if (seg.kind === 'range') {
    return power >= seg.loW * (1 - pct / 100) && power <= seg.hiW * (1 + pct / 100);
  }
  const tgt = targetAt(seg, tSec);
  return withinPct(power, tgt, pct);
}

// --- Pure math (unit-tested in tests/run.mjs) -------------------------------

export function power3s(history, nowMs) {
  const cutoff = nowMs - SAMPLE_WINDOW_MS;
  let sum = 0;
  let n = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].t < cutoff) break;
    sum += history[i].power;
    n++;
  }
  return n ? Math.round(sum / n) : null;
}

export function segmentAt(segments, elapsedSec) {
  for (let i = 0; i < segments.length; i++) {
    if (elapsedSec < segments[i].endSec) return segments[i];
  }
  return segments.length ? segments[segments.length - 1] : null;
}

function mean(xs) {
  if (!xs.length) return null;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

function stdDev(xs) {
  if (xs.length < 2) return null;
  const m = mean(xs);
  let s = 0;
  for (const x of xs) s += (x - m) * (x - m);
  return Math.sqrt(s / (xs.length - 1));
}

export function withinPct(value, target, pct) {
  if (target <= 0) return value === 0;
  return Math.abs(value - target) <= (target * pct) / 100;
}

function roundOrNull(v, digits = 0) {
  if (v == null) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

export function intervalSummary(seg, samples) {
  const withPower = samples.filter((s) => s.power != null && s.power > 0);
  const powers = withPower.map((s) => s.power);
  const n = powers.length;
  const free = seg.kind === 'free';
  const avgPower = n ? Math.round(mean(powers)) : null;

  // Ramp targets move with time, so average the per-sample target.
  const targets = free || !n ? [] : withPower.map((s) => targetAt(seg, s.t));
  const avgTarget = targets.length ? mean(targets) : null;

  const count = (pct) => (free || !n ? null : withPower.filter((s) => inBand(s.power, seg, s.t, pct)).length / n);
  const in5 = count(IN_RANGE_PCT);
  const in10 = count(WIDE_RANGE_PCT);
  const sd = n >= 2 ? stdDev(powers) : null;

  return {
    index: seg.index,
    label: seg.label,
    repeatIdx: seg.repeatIdx,
    repeatCount: seg.repeatCount,
    startSec: seg.startSec,
    endSec: seg.endSec,
    durationSec: seg.durationSec,
    kind: seg.kind,
    targetW: seg.targetW ?? null,
    loW: seg.loW ?? null,
    hiW: seg.hiW ?? null,
    startW: seg.startW ?? null,
    endW: seg.endW ?? null,
    sampleCount: n,
    avgPower,
    avgTargetW: avgTarget != null ? Math.round(avgTarget) : null,
    deltaW: avgPower != null && avgTarget != null ? avgPower - Math.round(avgTarget) : null,
    deltaPct: avgPower != null && avgTarget != null && avgTarget > 0
      ? ((avgPower - avgTarget) / avgTarget) * 100
      : null,
    inRange5Pct: in5 != null ? roundOrNull(in5 * 100, 1) : null,
    inRange10Pct: in10 != null ? roundOrNull(in10 * 100, 1) : null,
    stdDev: sd != null ? Math.round(sd) : null,
    avgHr: roundOrNull(mean(samples.map((s) => s.hr).filter((v) => v != null))),
    avgCadence: roundOrNull(mean(samples.map((s) => s.cadence).filter((v) => v != null))),
  };
}

export function computeIntervalStats(segments, samples) {
  return segments.map((seg) => {
    const xs = samples.filter((s) => s.t >= seg.startSec && s.t < seg.endSec);
    return intervalSummary(seg, xs);
  });
}

// Normalized power: 30 s rolling average, fourth-power mean, fourth root.
export function normalizedPower(powers) {
  if (!powers.length) return null;
  const W = 30;
  let sum4 = 0;
  let win = 0;
  for (let i = 0; i < powers.length; i++) {
    win += powers[i];
    if (i >= W) win -= powers[i - W];
    const m = win / Math.min(i + 1, W);
    sum4 += m ** 4;
  }
  return Math.round((sum4 / powers.length) ** 0.25);
}

export function computeSummary(segments, samples, ftp) {
  const intervals = computeIntervalStats(segments, samples);
  // Free-ride intervals carry no band, so they are left out of the pooled rate.
  let nP = 0;
  let in5 = 0;
  let in10 = 0;
  for (const iv of intervals) {
    if (iv.inRange5Pct == null || !iv.sampleCount) continue;
    nP += iv.sampleCount;
    in5 += (iv.inRange5Pct * iv.sampleCount) / 100;
    in10 += (iv.inRange10Pct * iv.sampleCount) / 100;
  }
  const powers = samples.map((s) => s.power).filter((v) => v != null && v > 0);
  const avgPower = roundOrNull(mean(powers));
  const np = normalizedPower(powers);
  const durationSec = samples.length ? samples[samples.length - 1].t + 1 : 0;
  const IF = np != null && ftp ? np / ftp : null;
  const tss = IF != null ? (durationSec / 3600) * IF * IF * 100 : null;
  return {
    intervals,
    overall: {
      durationSec,
      avgPower,
      np,
      if: IF != null ? Math.round(IF * 100) / 100 : null,
      tss: tss != null ? Math.round(tss) : null,
      inRange5Pct: nP ? roundOrNull((in5 / nP) * 100, 1) : null,
      inRange10Pct: nP ? roundOrNull((in10 / nP) * 100, 1) : null,
      avgHr: roundOrNull(mean(samples.map((s) => s.hr).filter((v) => v != null))),
      avgCadence: roundOrNull(mean(samples.map((s) => s.cadence).filter((v) => v != null))),
    },
  };
}

// --- Session controller ------------------------------------------------------

export function createSession({ workout, ftp, difficulty, sim = false, now = () => performance.now(), resumeElapsedSec = 0, priorSamples = [] }) {
  let diff = clampDifficulty(difficulty != null ? difficulty : (workout.difficulty || 1));
  let segments = expandWorkout(workout, ftp, diff);
  const totalSec = segments.length ? segments[segments.length - 1].endSec : 0;
  let state = 'idle'; // idle | running | paused | finished
  let startedWall = 0;
  let pausedAccumMs = 0;
  let pauseStart = null;
  let startedAtIso = null;
  let samples = priorSamples.slice();
  let lastSampleT = samples.length ? samples[samples.length - 1].t : -1;
  const powerHist = [];
  const live = { power: null, power3s: null, hr: null, cadence: null };

  function elapsed() {
    if (state === 'idle') return 0;
    if (state === 'finished') return totalSec;
    const end = state === 'paused' ? pauseStart : now();
    return Math.max(0, (end - startedWall - pausedAccumMs) / 1000);
  }

  const session = {
    get state() { return state; },
    get difficulty() { return diff; },
    get segments() { return segments; },
    totalSec,
    elapsed,
    live,

    start() {
      state = 'running';
      startedWall = now() - resumeElapsedSec * 1000;
      startedAtIso = new Date().toISOString();
      log('session.started', { workout: workout.name, ftp, difficulty: diff, sim, totalSec, resumeElapsedSec });
    },

    // Live +/- 5% steps. Re-scales the current interval and everything after it;
    // intervals already finished keep the targets they were ridden against.
    setDifficulty(m) {
      const nd = clampDifficulty(m);
      if (nd === diff) return diff;
      const e = elapsed();
      const cur = segmentAt(segments, e);
      const keepUpTo = cur ? cur.index : segments.length;
      const old = segments;
      diff = nd;
      const next = expandWorkout(workout, ftp, diff);
      for (let i = 0; i < keepUpTo && i < next.length; i++) next[i] = old[i];
      segments = next;
      log('session.difficulty', { difficulty: diff, t: Math.round(e) });
      return diff;
    },

    pause() {
      if (state !== 'running') return;
      state = 'paused';
      pauseStart = now();
      log('session.paused', { t: Math.round(elapsed()) });
    },

    resume() {
      if (state !== 'paused') return;
      pausedAccumMs += now() - pauseStart;
      pauseStart = null;
      state = 'running';
      log('session.resumed', { t: Math.round(elapsed()) });
    },

    skip() {
      if (state !== 'running' && state !== 'paused') return;
      const e = elapsed();
      const seg = segmentAt(segments, e);
      if (!seg) return;
      const jump = Math.max(0, seg.endSec - e);
      // Move the wall clock forward so elapsed() lands on the next boundary.
      startedWall -= jump * 1000;
      log('session.skipped', { from: seg.index, t: Math.round(e + jump) });
      if (e + jump >= totalSec) session.finish();
    },

    onPower(msg) {
      if (state !== 'running') return;
      live.power = msg.power;
      if (msg.cadence != null) live.cadence = msg.cadence;
      const t = now();
      powerHist.push({ t, power: msg.power });
      while (powerHist.length && powerHist[0].t < t - 2 * SAMPLE_WINDOW_MS) powerHist.shift();
      live.power3s = power3s(powerHist, t);
    },

    onHr(msg) {
      live.hr = msg.hr;
    },

    // Call ~4x per second. Records one sample per integer second.
    tick() {
      if (state !== 'running') return { done: state === 'finished' };
      const e = elapsed();
      const t = Math.floor(e);
      if (t !== lastSampleT && t < totalSec && samples.length < MAX_SAMPLES) {
        lastSampleT = t;
        samples.push({
          t,
          power: live.power,
          power3s: live.power3s,
          hr: live.hr,
          cadence: live.cadence,
        });
      }
      if (e >= totalSec) {
        session.finish();
        return { done: true };
      }
      return { done: false };
    },

    finish() {
      if (state === 'finished') return session.ride;
      state = 'finished';
      const durationSec = samples.length ? samples[samples.length - 1].t + 1 : 0;
      const summary = computeSummary(segments, samples, ftp);
      session.ride = {
        id: uid(),
        date: startedAtIso || new Date().toISOString(),
        workoutId: workout.id || null,
        workoutName: workout.name,
        ftp,
        difficulty: diff,
        sim,
        durationSec,
        segments,
        samples,
        summary,
      };
      log('session.finished', {
        workout: workout.name,
        durationSec,
        difficulty: diff,
        avgPower: summary.overall.avgPower,
        inRange5Pct: summary.overall.inRange5Pct,
        samples: samples.length,
      });
      return session.ride;
    },

    // Snapshot for the ride screen.
    snapshot() {
      const e = elapsed();
      const seg = segmentAt(segments, e);
      return {
        state,
        elapsed: e,
        totalSec,
        difficulty: diff,
        segment: seg,
        segIndex: seg ? seg.index : 0,
        segElapsed: seg ? e - seg.startSec : 0,
        segRemaining: seg ? Math.max(0, seg.endSec - e) : 0,
        next: seg && segments[seg.index + 1] ? segments[seg.index + 1] : null,
        live: { ...live },
        samples,
      };
    },
  };

  return session;
}
