// Workout model, storage, and expansion into a flat segment list.
//
// Workout: { id, name, difficulty?, items: [Interval | Set] }
//   Interval: { label, durationSec, target, repeat? }
//   Set:      { label?, repeat, items: [Interval, ...] }
// A set with repeat 4 expands to its intervals played 4 times in sequence.
//
// target (one of):
//   { kind: 'free' }                               no power goal
//   { kind: 'pct', value }                         % of FTP
//   { kind: 'w', value }                           absolute watts
//   { kind: 'pctRange', lo, hi }                   % FTP range
//   { kind: 'wRange', lo, hi }                     wattage range
//   { kind: 'rampPct', start, end }                ramp, % FTP start → end
//   { kind: 'rampW', start, end }                  ramp, watts start → end
//
// difficulty is a multiplier (1 = 100%, 5% steps). It scales every power
// target except free-ride blocks.

export const DEFAULT_FTP = 200;
export const DIFFICULTY_STEP = 0.05;
export const DIFFICULTY_MIN = 0.5;
export const DIFFICULTY_MAX = 1.5;

const mem = new Map();
const store = (() => {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('rc.probe', '1');
      localStorage.removeItem('rc.probe');
      return localStorage;
    }
  } catch (e) { /* fall through to memory store */ }
  return {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
})();

const WORKOUTS_KEY = 'rc.workouts';
const FTP_KEY = 'rc.ftp';
const SEED_KEY = 'rc.seed';
export const SEED_VERSION = 5;
export const STARTER_IDS = ['starter-sweet-spot', 'starter-4x8', 'starter-5x1-vo2', 'starter-3x15', 'starter-ftp-ladder'];

export function uid() {
  return Math.random().toString(36).slice(2, 10);
}

export function clampDifficulty(m) {
  const rounded = Math.round((Number(m) || 1) * 20) / 20; // snap to 5% steps
  return Math.min(DIFFICULTY_MAX, Math.max(DIFFICULTY_MIN, rounded));
}

function normTarget(block) {
  if (block.target && block.target.kind) return block.target;
  if (block.targetW != null) return { kind: 'w', value: block.targetW };
  if (block.targetPct != null) return { kind: 'pct', value: block.targetPct };
  return { kind: 'free' };
}

// Target fields for one expanded segment, scaled by difficulty.
function segmentTarget(t, ftp, d) {
  const s = (w) => Math.max(0, Math.round(w * d));
  switch (t.kind) {
    case 'pct':
      return { kind: 'steady', targetW: s((ftp * t.value) / 100) };
    case 'w':
      return { kind: 'steady', targetW: s(t.value) };
    case 'pctRange': {
      const a = s((ftp * t.lo) / 100);
      const b = s((ftp * t.hi) / 100);
      return { kind: 'range', loW: Math.min(a, b), hiW: Math.max(a, b) };
    }
    case 'wRange': {
      const a = s(t.lo);
      const b = s(t.hi);
      return { kind: 'range', loW: Math.min(a, b), hiW: Math.max(a, b) };
    }
    case 'rampPct':
      return { kind: 'ramp', startW: s((ftp * t.start) / 100), endW: s((ftp * t.end) / 100) };
    case 'rampW':
      return { kind: 'ramp', startW: s(t.start), endW: s(t.end) };
    default:
      return { kind: 'free' };
  }
}

export function expandWorkout(workout, ftp = getFtp(), difficulty = (workout && workout.difficulty) || 1) {
  const d = clampDifficulty(difficulty);
  const segments = [];
  let t = 0;
  const pushInterval = (b, repeatIdx, repeatCount) => {
    const dur = Math.max(1, Math.round(b.durationSec || 0));
    const label = b.label || 'Interval';
    segments.push({
      index: segments.length,
      label,
      startSec: t,
      endSec: t + dur,
      durationSec: dur,
      ...segmentTarget(normTarget(b), ftp, d),
      repeatIdx,
      repeatCount,
    });
    t += dur;
  };
  for (const item of workout.items || []) {
    if (Array.isArray(item.items)) {
      const n = Math.max(1, Math.round(item.repeat || 1));
      for (let r = 0; r < n; r++) {
        for (const child of item.items) pushInterval(child, r, n);
      }
    } else {
      const n = Math.max(1, Math.round(item.repeat || 1));
      for (let r = 0; r < n; r++) pushInterval(item, r, n);
    }
  }
  return segments;
}

export function workoutDuration(workout, ftp = getFtp()) {
  const segs = expandWorkout(workout, ftp);
  return segs.length ? segs[segs.length - 1].endSec : 0;
}

export function getFtp() {
  const v = Number(store.getItem(FTP_KEY));
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_FTP;
}

export function setFtp(v) {
  store.setItem(FTP_KEY, String(Math.round(v)));
}

const PROFILE_KEY = 'rc.profile';

export function getProfile() {
  try {
    const p = JSON.parse(store.getItem(PROFILE_KEY) || '{}');
    return (p && typeof p === 'object') ? p : {};
  } catch { return {}; }
}

export function setProfile(p) {
  store.setItem(PROFILE_KEY, JSON.stringify(p));
}

// Tanaka formula (more accurate for endurance athletes than 220-age).
export function calcMaxHr(age) {
  return Math.round(208 - 0.7 * age);
}

export function ageFromDob(dob) {
  if (!dob) return null;
  return (Date.now() - new Date(dob).getTime()) / (365.25 * 86400000);
}

export function getMaxHr() {
  const p = getProfile();
  if (p.maxHr > 0) return p.maxHr;
  const age = ageFromDob(p.dob);
  return age ? calcMaxHr(Math.floor(age)) : 185;
}

const T = {
  pct: (value) => ({ kind: 'pct', value }),
  w: (value) => ({ kind: 'w', value }),
};

const FREE = () => ({ kind: 'free' });

export function starterWorkouts() {
  const mk = (id, name, items) => ({ id, name, difficulty: 1, items });
  const ramp = (start, end) => ({ kind: 'rampPct', start, end });
  return [
    // Every session opens with 5 min easy spinning, then a ramp to upper Z2, then two primers.
    mk('starter-sweet-spot', '2×20 Sweet Spot', [
      { label: 'Warm up', durationSec: 300, target: T.pct(50) },
      { label: 'Ramp up', durationSec: 240, target: ramp(50, 70) },
      { label: 'Primers', repeat: 2, items: [
        { label: 'Primer', durationSec: 45, target: T.pct(90) },
        { label: 'Easy', durationSec: 75, target: T.pct(55) },
      ] },
      { label: 'Sweet spot', durationSec: 1200, target: T.pct(90) },
      { label: 'Recovery', durationSec: 300, target: T.pct(55) },
      { label: 'Sweet spot', durationSec: 1200, target: T.pct(90) },
      { label: 'Cool down', durationSec: 600, target: T.pct(50) },
    ]),
    mk('starter-4x8', '4×8 Threshold', [
      { label: 'Warm up', durationSec: 300, target: T.pct(50) },
      { label: 'Ramp up', durationSec: 300, target: ramp(50, 70) },
      { label: 'Primers', repeat: 2, items: [
        { label: 'Primer', durationSec: 45, target: T.pct(95) },
        { label: 'Easy', durationSec: 75, target: T.pct(55) },
      ] },
      { label: 'Set', repeat: 4, items: [
        { label: 'Threshold', durationSec: 480, target: T.pct(100) },
        { label: 'Recovery', durationSec: 240, target: T.pct(50) },
      ] },
      { label: 'Cool down', durationSec: 480, target: T.pct(50) },
    ]),
    mk('starter-5x1-vo2', '5×3 VO2', [
      { label: 'Warm up', durationSec: 300, target: T.pct(50) },
      { label: 'Ramp up', durationSec: 300, target: ramp(50, 70) },
      { label: 'Primers', repeat: 2, items: [
        { label: 'Primer', durationSec: 30, target: T.pct(115) },
        { label: 'Easy', durationSec: 90, target: T.pct(50) },
      ] },
      { label: 'Set', repeat: 5, items: [
        { label: 'VO2', durationSec: 180, target: T.pct(115) },
        { label: 'Recovery', durationSec: 180, target: T.pct(50) },
      ] },
      { label: 'Cool down', durationSec: 480, target: T.pct(50) },
    ]),
    mk('starter-3x15', '3×15 Threshold', [
      { label: 'Warm up', durationSec: 300, target: T.pct(50) },
      { label: 'Ramp up', durationSec: 300, target: ramp(50, 70) },
      { label: 'Primers', repeat: 2, items: [
        { label: 'Primer', durationSec: 45, target: T.pct(95) },
        { label: 'Easy', durationSec: 75, target: T.pct(55) },
      ] },
      { label: 'Set', repeat: 3, items: [
        { label: 'Threshold', durationSec: 900, target: T.pct(98) },
        { label: 'Recovery', durationSec: 300, target: T.pct(50) },
      ] },
      { label: 'Cool down', durationSec: 480, target: T.pct(50) },
    ]),
    mk('starter-ftp-ladder', 'FTP Ladder', [
      { label: 'Warm up', durationSec: 480, target: FREE() },
      { label: 'Ramp up', durationSec: 180, target: { kind: 'rampPct', start: 75, end: 90 } },
      { label: 'Free ride', durationSec: 60, target: FREE() },
      { label: 'FTP 1 min', durationSec: 60, target: T.pct(100) },
      { label: 'Free ride', durationSec: 60, target: FREE() },
      { label: 'FTP 2 min', durationSec: 120, target: T.pct(100) },
      { label: 'Free ride', durationSec: 120, target: FREE() },
      { label: 'Set', repeat: 5, items: [
        { label: 'FTP 4 min', durationSec: 240, target: T.pct(100) },
        { label: 'Free ride', durationSec: 120, target: FREE() },
      ] },
      { label: 'Free ride', durationSec: 120, target: FREE() },
      { label: 'Cool down', durationSec: 480, target: FREE() },
    ]),
  ];
}

// Adopt legacy starters (seeded before stable ids) by name and add any
// starter ids the stored list is missing. Mutates items' ids in place.
export function mergeStarters(list, { refreshIds = [] } = {}) {
  const refresh = new Set(refreshIds);
  const have = new Set(list.map((w) => w.id));
  const byName = new Map(list.map((w) => [w.name, w]));
  let out = list.slice();
  let changed = false;
  for (const s of starterWorkouts()) {
    if (refresh.has(s.id)) {
      // Starter definition revised in a later seed: replace the stored copy.
      const i = out.findIndex((w) => w.id === s.id);
      if (i >= 0) {
        out[i] = s;
        changed = true;
      } else if (!have.has(s.id)) {
        out.push(s);
        have.add(s.id);
        changed = true;
      }
      continue;
    }
    if (have.has(s.id)) continue;
    const legacy = byName.get(s.name);
    if (legacy) {
      legacy.id = s.id;
      have.add(s.id);
      changed = true;
    } else {
      out.push(s);
      have.add(s.id);
      changed = true;
    }
  }
  return { list: out, changed };
}

export function loadWorkouts() {
  const raw = store.getItem(WORKOUTS_KEY);
  let list = null;
  if (raw) {
    try {
      const v = JSON.parse(raw);
      if (Array.isArray(v) && v.length) list = v;
    } catch (e) { /* reseed below */ }
  }
  if (!list) {
    const seeded = starterWorkouts();
    saveWorkouts(seeded);
    store.setItem(SEED_KEY, String(SEED_VERSION));
    return seeded;
  }
  const seedV = Number(store.getItem(SEED_KEY) || 0);
  if (seedV < SEED_VERSION) {
    const refreshIds = seedV < 5 ? STARTER_IDS : [];
    const merged = mergeStarters(list, { refreshIds });
    if (merged.changed) saveWorkouts(merged.list);
    store.setItem(SEED_KEY, String(SEED_VERSION));
    return merged.list;
  }
  return list;
}

export function saveWorkouts(list) {
  store.setItem(WORKOUTS_KEY, JSON.stringify(list));
}

export function saveWorkout(w) {
  const list = loadWorkouts();
  const i = list.findIndex((x) => x.id === w.id);
  if (i >= 0) list[i] = w;
  else list.push(w);
  saveWorkouts(list);
  return w;
}

export function deleteWorkout(id) {
  saveWorkouts(loadWorkouts().filter((w) => w.id !== id));
}

export function duplicateWorkout(w) {
  const copy = JSON.parse(JSON.stringify(w));
  copy.id = uid();
  copy.name = `${w.name} (copy)`;
  saveWorkout(copy);
  return copy;
}
