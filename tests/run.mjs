// Fixture-based test harness. One command: node tests/run.mjs
// Covers BLE packet parsing, cadence math, workout expansion, ride engine,
// compliance stats, and TCX export.

import assert from 'node:assert/strict';
import {
  parseCyclingPowerMeasurement, parseHeartRate, createCadenceTracker,
} from '../js/ble.js';
import { createErgController } from '../js/erg.js';
import {
  expandWorkout, workoutDuration, clampDifficulty, starterWorkouts, mergeStarters,
} from '../js/workouts.js';
import {
  power3s, segmentAt, withinPct, intervalSummary, computeSummary, normalizedPower, createSession,
  targetAt, inBand,
} from '../js/session.js';
import { buildTcx } from '../js/export.js';

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (e) {
    failures.push({ name, message: e.message });
  }
}

function dv(bytes) {
  return new DataView(new Uint8Array(bytes).buffer);
}

// Cycling Power Measurement builder: flags(2) | power(2) | extra bytes.
function cpmBuf(flags, power, extra = []) {
  const buf = new Uint8Array(4 + extra.length);
  const view = new DataView(buf.buffer);
  view.setUint16(0, flags, true);
  view.setInt16(2, power, true);
  extra.forEach((b, i) => (buf[4 + i] = b));
  return view;
}

// --- BLE parsers -------------------------------------------------------------

test('cpm: flags 0, positive power', () => {
  const p = parseCyclingPowerMeasurement(cpmBuf(0x0000, 250));
  assert.equal(p.power, 250);
  assert.equal(p.flags, 0);
  assert.equal(p.crankRevs, undefined);
});

test('cpm: negative power is signed', () => {
  const p = parseCyclingPowerMeasurement(cpmBuf(0x0000, -5));
  assert.equal(p.power, -5);
});

test('cpm: pedal balance is halved', () => {
  const p = parseCyclingPowerMeasurement(cpmBuf(0x0001, 200, [50]));
  assert.equal(p.power, 200);
  assert.equal(p.balancePct, 25);
});

test('cpm: crank revolution data parsed at correct offset', () => {
  // flags 0x0020 = crank revs present. crankRevs = 10 (0x0A 0x00), crankTime = 1024 (0x00 0x04)
  const p = parseCyclingPowerMeasurement(cpmBuf(0x0020, 240, [0x0a, 0x00, 0x00, 0x04]));
  assert.equal(p.power, 240);
  assert.equal(p.crankRevs, 10);
  assert.equal(p.crankTime, 1024);
});

test('cpm: balance + crank data together', () => {
  const p = parseCyclingPowerMeasurement(cpmBuf(0x0021, 200, [50, 0x0a, 0x00, 0x00, 0x04]));
  assert.equal(p.power, 200);
  assert.equal(p.balancePct, 25);
  assert.equal(p.crankRevs, 10);
  assert.equal(p.crankTime, 1024);
});

test('cpm: skips all optional fields before reading crank data', () => {
  // balance(1) torque(2) wheel(6) crank(4) extremeForce(4) extremeTorque(4) angles(4) top(2) bottom(2) energy(2)
  const flags = 0x0001 | 0x0004 | 0x0010 | 0x0020 | 0x0040 | 0x0080 | 0x0100 | 0x0200 | 0x0400 | 0x0800;
  const extra = [
    50,                       // balance
    0x20, 0x00,               // torque
    0, 0, 0, 0, 0, 0,         // wheel
    0x07, 0x00, 0x00, 0x08,   // crank revs 7, time 2048
    0, 0, 0, 0,               // extreme force
    0, 0, 0, 0,               // extreme torque
    0, 0, 0, 0,               // extreme angles
    0, 0,                     // top dead spot
    0, 0,                     // bottom dead spot
    0, 0,                     // energy
  ];
  const p = parseCyclingPowerMeasurement(cpmBuf(flags, 310, extra));
  assert.equal(p.power, 310);
  assert.equal(p.crankRevs, 7);
  assert.equal(p.crankTime, 2048);
});

test('cpm: too-short buffer returns null', () => {
  assert.equal(parseCyclingPowerMeasurement(dv([0, 0])), null);
});

test('hr: 8-bit value', () => {
  const h = parseHeartRate(dv([0x00, 142]));
  assert.equal(h.hr, 142);
});

test('hr: 16-bit value', () => {
  const h = parseHeartRate(dv([0x01, 0x2c, 0x01])); // 300
  assert.equal(h.hr, 300);
});

// --- Cadence tracker ---------------------------------------------------------

test('cadence: one rev per 1024 ticks = 60 rpm', () => {
  const c = createCadenceTracker();
  assert.equal(c.update(10, 1024), null); // first packet primes
  assert.equal(c.update(11, 2048), 60);
  assert.equal(c.update(12, 3072), 60);
});

test('cadence: 90 rpm', () => {
  const c = createCadenceTracker();
  c.update(0, 0);
  // 90 rpm = 1.5 rev/s → 1 rev per 682.67 ticks
  assert.equal(c.update(3, 2048), 90);
});

test('cadence: handles 16-bit counter wrap on both revs and time', () => {
  const c = createCadenceTracker();
  c.update(65535, 65024); // 65535 revs, time near wrap
  // 1 rev, 1024 ticks later → crosses both wraps
  const rpm = c.update(0, (65024 + 1024) & 0xffff);
  assert.equal(rpm, 60);
});

test('cadence: coasts to zero after 2 s with no revolutions', () => {
  const c = createCadenceTracker();
  c.update(10, 1024);
  assert.equal(c.update(11, 2048), 60);
  assert.equal(c.update(11, 4096), 60); // 2 s exactly: not yet zero? dTime = 2048 → not > 2048
  assert.equal(c.update(11, 4097), 0);  // > 2 s since last rev → 0
});

test('cadence: same timestamp returns null-safe value', () => {
  const c = createCadenceTracker();
  c.update(10, 1024);
  assert.equal(c.update(10, 1024), null);
});

test('cadence: garbage jump resyncs without reporting a cadence', () => {
  const c = createCadenceTracker();
  c.update(10, 1024);
  c.update(11, 2048); // 60 rpm
  assert.equal(c.update(500, 3072), 60); // dRev 489 → ignored, keeps last
  assert.equal(c.update(501, 4096), 60); // back to normal after resync
});

// --- Workout expansion -------------------------------------------------------

const FTP = 200;
const sampleWorkout = {
  id: 'w1',
  name: 'Test',
  items: [
    { label: 'Warm', durationSec: 60, target: { kind: 'pct', value: 50 } },
    { label: 'Set', repeat: 3, items: [
      { label: 'On', durationSec: 20, target: { kind: 'pct', value: 100 } },
      { label: 'Off', durationSec: 10, target: { kind: 'pct', value: 50 } },
    ] },
    { label: 'Rev', durationSec: 60, target: { kind: 'w', value: 150 }, repeat: 2 },
  ],
};

test('expandWorkout: steady targets from % FTP and absolute watts', () => {
  const segs = expandWorkout({
    id: 'x',
    name: 'x',
    items: [
      { label: 'A', durationSec: 10, target: { kind: 'pct', value: 95 } },
      { label: 'B', durationSec: 10, target: { kind: 'w', value: 260 } },
    ],
  }, 200);
  assert.equal(segs[0].kind, 'steady');
  assert.equal(segs[0].targetW, 190);
  assert.equal(segs[1].targetW, 260);
});

test('expandWorkout: set repeats and single-block repeats', () => {
  const segs = expandWorkout(sampleWorkout, FTP);
  assert.equal(segs.length, 9);
  assert.equal(segs[0].label, 'Warm');
  assert.equal(segs[0].targetW, 100);
  assert.equal(segs[0].endSec, 60);
  assert.equal(segs[1].label, 'On');
  assert.equal(segs[1].targetW, 200);
  assert.equal(segs[1].startSec, 60);
  assert.equal(segs[1].repeatIdx, 0);
  assert.equal(segs[1].repeatCount, 3);
  assert.equal(segs[2].label, 'Off');
  assert.equal(segs[6].label, 'Off');
  assert.equal(segs[7].label, 'Rev');
  assert.equal(segs[7].targetW, 150);
  assert.equal(segs[7].startSec, 150);
  assert.equal(segs[8].endSec, 270);
  assert.equal(workoutDuration(sampleWorkout, FTP), 270);
});

test('segmentAt: boundaries are half-open', () => {
  const segs = expandWorkout(sampleWorkout, FTP);
  assert.equal(segmentAt(segs, 0).label, 'Warm');
  assert.equal(segmentAt(segs, 59.9).label, 'Warm');
  assert.equal(segmentAt(segs, 60).label, 'On');
  assert.equal(segmentAt(segs, 269.9).label, 'Rev');
  assert.equal(segmentAt(segs, 9999).label, 'Rev');
});

// --- Engine math -------------------------------------------------------------

test('power3s: averages only readings inside the 3 s window', () => {
  const hist = [
    { t: 0, power: 100 },
    { t: 1000, power: 200 },
    { t: 2000, power: 300 },
    { t: 4000, power: 500 },
  ];
  // now=4000 → window [1000, 4000]: 200, 300, 500 → 333
  assert.equal(power3s(hist, 4000), 333);
  // now=2000 with only past readings: 100, 200, 300 → 200
  assert.equal(power3s(hist.slice(0, 3), 2000), 200);
  assert.equal(power3s([], 1000), null);
});

test('withinPct: ±5% and ±10% boundaries inclusive', () => {
  assert.equal(withinPct(210, 200, 5), true);
  assert.equal(withinPct(190, 200, 5), true);
  assert.equal(withinPct(211, 200, 5), false);
  assert.equal(withinPct(220, 200, 10), true);
  assert.equal(withinPct(221, 200, 10), false);
});

test('intervalSummary: on-target rides score 100%', () => {
  const seg = { index: 0, label: 'A', repeatIdx: 0, repeatCount: 1, startSec: 0, endSec: 10, durationSec: 10, targetW: 200 };
  const samples = Array.from({ length: 10 }, (_, i) => ({ t: i, power: 200, hr: 150, cadence: 90 }));
  const s = intervalSummary(seg, samples);
  assert.equal(s.avgPower, 200);
  assert.equal(s.deltaW, 0);
  assert.equal(s.inRange5Pct, 100);
  assert.equal(s.inRange10Pct, 100);
  assert.equal(s.stdDev, 0);
  assert.equal(s.avgHr, 150);
  assert.equal(s.avgCadence, 90);
});

test('intervalSummary: drifting block splits ±5% vs ±10%', () => {
  const seg = { index: 0, label: 'A', repeatIdx: 0, repeatCount: 1, startSec: 0, endSec: 10, durationSec: 10, targetW: 200 };
  const samples = [
    ...Array.from({ length: 5 }, (_, i) => ({ t: i, power: 200, hr: null, cadence: null })),
    ...Array.from({ length: 5 }, (_, i) => ({ t: 5 + i, power: 212, hr: null, cadence: null })), // +6% → outside ±5, inside ±10
  ];
  const s = intervalSummary(seg, samples);
  assert.equal(s.avgPower, 206);
  assert.equal(s.deltaW, 6);
  assert.equal(s.inRange5Pct, 50);
  assert.equal(s.inRange10Pct, 100);
});

test('intervalSummary: empty interval yields nulls', () => {
  const seg = { index: 0, label: 'A', repeatIdx: 0, repeatCount: 1, startSec: 0, endSec: 10, durationSec: 10, targetW: 200 };
  const s = intervalSummary(seg, []);
  assert.equal(s.avgPower, null);
  assert.equal(s.inRange5Pct, null);
  assert.equal(s.sampleCount, 0);
});

test('normalizedPower: constant power equals itself', () => {
  assert.equal(normalizedPower(Array(120).fill(250)), 250);
  assert.equal(normalizedPower([]), null);
});

test('computeSummary: pools time-in-range across intervals', () => {
  const segs = [
    { index: 0, label: 'A', repeatIdx: 0, repeatCount: 1, startSec: 0, endSec: 10, durationSec: 10, targetW: 200 },
    { index: 1, label: 'B', repeatIdx: 0, repeatCount: 1, startSec: 10, endSec: 20, durationSec: 10, targetW: 300 },
  ];
  const samples = [
    ...Array.from({ length: 10 }, (_, i) => ({ t: i, power: 200, hr: 140, cadence: 90 })), // 100% in range
    ...Array.from({ length: 10 }, (_, i) => ({ t: 10 + i, power: 250, hr: 160, cadence: 85 })), // -17% → 0%
  ];
  const sum = computeSummary(segs, samples, 250);
  assert.equal(sum.intervals.length, 2);
  assert.equal(sum.overall.inRange5Pct, 50);
  assert.equal(sum.overall.avgPower, 225);
  assert.ok(sum.overall.np != null);
  assert.ok(sum.overall.if > 0);
  assert.ok(sum.overall.tss != null); // 20 s ride → rounds to 0, still computed
  assert.equal(sum.overall.durationSec, 20);
});

// --- Session controller with a fake clock ------------------------------------

test('session: full ride end-to-end with fake clock, pause, and skip', () => {
  let t = 1000;
  const session = createSession({
    workout: {
      id: 's1',
      name: 'Short',
      items: [
        { label: 'A', durationSec: 10, target: { kind: 'w', value: 200 } },
        { label: 'B', durationSec: 10, target: { kind: 'w', value: 120 } },
      ],
    },
    ftp: 200,
    now: () => t,
  });
  session.start();
  // Ride 9.75 s at target (stop just short of the boundary)
  for (let i = 0; i < 39; i++) {
    t += 250;
    session.onPower({ power: 200, cadence: 90 });
    session.onHr({ hr: 150 });
    session.tick();
  }
  assert.equal(session.state, 'running');
  let snap = session.snapshot();
  assert.equal(snap.segment.label, 'A');
  assert.equal(snap.samples.length, 10);
  assert.equal(snap.samples[0].t, 0);
  assert.equal(snap.samples[9].t, 9);

  // Pause 5 s of wall time: clock should not advance
  session.pause();
  t += 5000;
  session.tick();
  session.resume();
  assert.equal(Math.floor(session.elapsed()), 9); // 9.75 s of active time

  // Ride 4 more seconds of interval B
  for (let i = 0; i < 16; i++) {
    t += 250;
    session.onPower({ power: 120, cadence: 88 });
    session.onHr({ hr: 130 });
    session.tick();
  }
  snap = session.snapshot();
  assert.equal(snap.samples.length, 14);
  assert.equal(snap.segRemaining > 0, true);

  // Skip to end
  session.skip();
  assert.equal(session.state, 'finished');
  const ride = session.ride;
  assert.equal(ride.samples.length, 14);
  assert.equal(ride.summary.intervals.length, 2);
  assert.equal(ride.summary.intervals[0].avgPower, 200);
  assert.equal(ride.summary.intervals[0].inRange5Pct, 100);
  // Interval B has 4 samples at 120 → 100% in range
  assert.equal(ride.summary.intervals[1].avgPower, 120);
  assert.equal(ride.summary.intervals[1].inRange5Pct, 100);
});

test('session: auto-finishes exactly at workout end', () => {
  let t = 0;
  const session = createSession({
    workout: { id: 's2', name: 'One', items: [{ label: 'A', durationSec: 5, target: { kind: 'w', value: 100 } }] },
    ftp: 200,
    now: () => t,
  });
  session.start();
  let done = false;
  for (let i = 0; i < 30 && !done; i++) {
    t += 250;
    session.onPower({ power: 100, cadence: 80 });
    done = session.tick().done;
  }
  assert.equal(done, true);
  assert.equal(session.state, 'finished');
  assert.equal(session.ride.samples.length, 5);
});

test('session: power ignored while paused', () => {
  let t = 0;
  const session = createSession({
    workout: { id: 's3', name: 'P', items: [{ label: 'A', durationSec: 5, target: { kind: 'w', value: 100 } }] },
    ftp: 200,
    now: () => t,
  });
  session.start();
  t = 250;
  session.onPower({ power: 150, cadence: 90 });
  session.pause();
  t = 500;
  session.onPower({ power: 999, cadence: 90 });
  assert.equal(session.live.power, 150);
});

// --- TCX export --------------------------------------------------------------

test('buildTcx: emits laps, trackpoints, watts, hr, cadence', () => {
  const ride = {
    date: '2026-12-23T15:00:00.000Z',
    workoutName: '4×8 <Threshold> & Co',
    durationSec: 3,
    segments: [
      { index: 0, label: 'A', startSec: 0, endSec: 2, durationSec: 2, targetW: 200 },
      { index: 1, label: 'B', startSec: 2, endSec: 3, durationSec: 1, targetW: 100 },
    ],
    samples: [
      { t: 0, power: 200, hr: 140, cadence: 90 },
      { t: 1, power: 205, hr: 142, cadence: 91 },
      { t: 2, power: 100, hr: 130, cadence: 85 },
    ],
  };
  const xml = buildTcx(ride);
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(xml.includes('<Activity Sport="Biking">'));
  assert.equal((xml.match(/<Trackpoint>/g) || []).length, 3);
  assert.equal((xml.match(/<Lap StartTime=/g) || []).length, 2);
  assert.ok(xml.includes('<Watts>200</Watts>'));
  assert.ok(xml.includes('<HeartRateBpm><Value>140</Value></HeartRateBpm>'));
  assert.ok(xml.includes('<Cadence>90</Cadence>'));
  assert.ok(xml.includes('<AvgWatts>203</AvgWatts>')); // avg of 200,205 → 202.5 → 203? Math.round(202.5)=203
  assert.ok(xml.includes('4×8 &lt;Threshold&gt; &amp; Co'));
  assert.ok(xml.includes('<Time>2026-12-23T15:00:01Z</Time>'));
});

// --- Target kinds: ranges, ramps, free ride ---------------------------------

const kindsWorkout = {
  id: 'k1',
  name: 'Kinds',
  items: [
    { label: 'Steady', durationSec: 10, target: { kind: 'pct', value: 95 } },
    { label: 'Range', durationSec: 10, target: { kind: 'wRange', lo: 180, hi: 220 } },
    { label: 'Ramp', durationSec: 300, target: { kind: 'rampW', start: 100, end: 176 } },
    { label: 'Free', durationSec: 60, target: { kind: 'free' } },
  ],
};

test('expand: range segment keeps lo/hi band', () => {
  const segs = expandWorkout(kindsWorkout, 200);
  assert.equal(segs[1].kind, 'range');
  assert.equal(segs[1].loW, 180);
  assert.equal(segs[1].hiW, 220);
});

test('expand: ramp segment keeps start and end watts', () => {
  const segs = expandWorkout(kindsWorkout, 200);
  assert.equal(segs[2].kind, 'ramp');
  assert.equal(segs[2].startW, 100);
  assert.equal(segs[2].endW, 176);
});

test('expand: free segment has no target', () => {
  const segs = expandWorkout(kindsWorkout, 200);
  assert.equal(segs[3].kind, 'free');
  assert.equal(targetAt(segs[3], 30), null);
  assert.equal(inBand(150, segs[3], 30, 5), null);
});

test('difficulty scales every power target except free ride', () => {
  const base = expandWorkout(kindsWorkout, 200, 1);
  const up = expandWorkout(kindsWorkout, 200, 1.05);
  assert.equal(base[0].targetW, 190);
  assert.equal(up[0].targetW, 200); // 190 * 1.05 = 199.5 → 200
  assert.equal(base[1].loW, 180);
  assert.equal(up[1].loW, 189);
  assert.equal(base[1].hiW, 220);
  assert.equal(up[1].hiW, 231);
  assert.equal(base[2].startW, 100);
  assert.equal(up[2].startW, 105);
  assert.equal(base[2].endW, 176);
  assert.equal(up[2].endW, 185); // 184.8 → 185
  assert.equal(up[3].kind, 'free');
  assert.equal(up[3].targetW, undefined);
});

test('difficulty defaults from workout.difficulty and clamps to 5% steps', () => {
  const w = { id: 'd', name: 'D', difficulty: 1.1, items: [{ label: 'A', durationSec: 10, target: { kind: 'w', value: 100 } }] };
  assert.equal(expandWorkout(w, 200)[0].targetW, 110);
  assert.equal(clampDifficulty(1.032), 1.05);
  assert.equal(clampDifficulty(9), 1.5);
  assert.equal(clampDifficulty(0.1), 0.5);
});

test('targetAt: ramp interpolates linearly, range returns mid, steady constant', () => {
  const segs = expandWorkout(kindsWorkout, 200);
  const ramp = segs[2]; // starts at 20 s, runs 300 s to 320 s
  assert.equal(targetAt(ramp, 20), 100);
  assert.equal(Math.round(targetAt(ramp, 170)), 138);
  assert.equal(targetAt(ramp, 320), 176);
  assert.equal(targetAt(segs[0], 5), 190);
  assert.equal(targetAt(segs[1], 5), 200);
});

test('inBand: range band with 5% tolerance, ramp tracks moving target', () => {
  const segs = expandWorkout(kindsWorkout, 200);
  const range = segs[1];
  assert.equal(inBand(180, range, 15, 5), true);
  assert.equal(inBand(220, range, 15, 5), true);
  assert.equal(inBand(165, range, 15, 5), false); // below 180 * 0.95 = 171
  assert.equal(inBand(235, range, 15, 5), false);
  const ramp = segs[2];
  // at t=170 the target is 138; 145 is +5.07% → outside 5%, inside 10%
  assert.equal(inBand(138, ramp, 170, 5), true);
  assert.equal(inBand(145, ramp, 170, 5), false);
  assert.equal(inBand(145, ramp, 170, 10), true);
});

test('intervalSummary: ramp samples ridden on the ramp score 100%', () => {
  const ramp = { index: 0, label: 'R', repeatIdx: 0, repeatCount: 1, startSec: 0, endSec: 300, durationSec: 300, kind: 'ramp', startW: 100, endW: 176 };
  const samples = Array.from({ length: 300 }, (_, t) => ({ t, power: Math.round(targetAt(ramp, t)), hr: null, cadence: null }));
  const s = intervalSummary(ramp, samples);
  assert.equal(s.inRange5Pct, 100);
  assert.equal(s.inRange10Pct, 100);
  assert.ok(Math.abs(s.deltaW) <= 1);
  assert.equal(s.avgTargetW, 138);
});

test('intervalSummary: free ride records average but no compliance', () => {
  const free = { index: 0, label: 'F', repeatIdx: 0, repeatCount: 1, startSec: 0, endSec: 10, durationSec: 10, kind: 'free' };
  const samples = Array.from({ length: 10 }, (_, i) => ({ t: i, power: 160, hr: 140, cadence: 90 }));
  const s = intervalSummary(free, samples);
  assert.equal(s.avgPower, 160);
  assert.equal(s.inRange5Pct, null);
  assert.equal(s.deltaW, null);
});

test('computeSummary: free intervals are excluded from pooled in-range', () => {
  const segs = [
    { index: 0, label: 'A', repeatIdx: 0, repeatCount: 1, startSec: 0, endSec: 10, durationSec: 10, kind: 'steady', targetW: 200 },
    { index: 1, label: 'F', repeatIdx: 0, repeatCount: 1, startSec: 10, endSec: 20, durationSec: 10, kind: 'free' },
  ];
  const samples = [
    ...Array.from({ length: 10 }, (_, i) => ({ t: i, power: 200, hr: 140, cadence: 90 })),
    ...Array.from({ length: 10 }, (_, i) => ({ t: 10 + i, power: 90, hr: 120, cadence: 80 })),
  ];
  const sum = computeSummary(segs, samples, 200);
  assert.equal(sum.overall.inRange5Pct, 100);
  assert.equal(sum.overall.avgPower, 145);
});

test('session.setDifficulty before start scales the whole workout', () => {
  let t = 0;
  const session = createSession({
    workout: {
      id: 'sd0', name: 'SD0',
      items: [
        { label: 'A', durationSec: 10, target: { kind: 'w', value: 200 } },
        { label: 'B', durationSec: 10, target: { kind: 'w', value: 100 } },
      ],
    },
    ftp: 200,
    now: () => t,
  });
  session.start();
  session.setDifficulty(1.1);
  assert.equal(session.segments[0].targetW, 220);
  assert.equal(session.segments[1].targetW, 110);
  for (let i = 0; i < 39; i++) { t += 250; session.onPower({ power: 220, cadence: 90 }); session.tick(); }
  for (let i = 0; i < 40; i++) { t += 250; session.onPower({ power: 110, cadence: 90 }); session.tick(); }
  t += 250;
  const done = session.tick().done;
  assert.equal(done, true);
  const ride = session.ride;
  assert.equal(ride.difficulty, 1.1);
  assert.equal(ride.summary.intervals[0].avgPower, 220);
  assert.equal(ride.summary.intervals[0].deltaW, 0);
  assert.equal(ride.summary.intervals[1].avgPower, 110);
  assert.equal(ride.summary.overall.inRange5Pct, 100);
});

test('session.setDifficulty mid-ride keeps finished intervals, scales the current one', () => {
  let t = 0;
  const session = createSession({
    workout: {
      id: 'sd1', name: 'SD1',
      items: [
        { label: 'A', durationSec: 10, target: { kind: 'w', value: 200 } },
        { label: 'B', durationSec: 10, target: { kind: 'w', value: 100 } },
      ],
    },
    ftp: 200,
    now: () => t,
  });
  session.start();
  // Ride interval A at its 200 W target (samples t=0..9)
  for (let i = 0; i < 39; i++) { t += 250; session.onPower({ power: 200, cadence: 90 }); session.tick(); }
  assert.equal(session.snapshot().segment.label, 'A');
  // Cross into B: first sample of B recorded against the original 100 W target
  t += 250;
  session.onPower({ power: 100, cadence: 90 });
  session.tick();
  assert.equal(session.snapshot().segment.label, 'B');
  // Bump difficulty: A keeps 200, B becomes 110
  session.setDifficulty(1.1);
  assert.equal(session.segments[0].targetW, 200);
  assert.equal(session.segments[1].targetW, 110);
  // Ride the rest of B at 110 (samples t=11..19)
  for (let i = 0; i < 39; i++) { t += 250; session.onPower({ power: 110, cadence: 90 }); session.tick(); }
  t += 250;
  assert.equal(session.tick().done, true);
  const ride = session.ride;
  const [a, b] = ride.summary.intervals;
  assert.equal(a.avgPower, 200);
  assert.equal(a.deltaW, 0);
  assert.equal(a.inRange5Pct, 100);
  assert.equal(b.avgPower, 109); // one 100 W sample + nine 110 W samples
  assert.equal(b.inRange5Pct, 90); // the 100 W sample is -9% → in ±10% only
  assert.equal(b.inRange10Pct, 100);
  assert.ok(Math.abs(b.deltaW) === 1);
  assert.equal(ride.summary.overall.inRange5Pct, 95);
});

// --- FTP Ladder starter ------------------------------------------------------

test('FTP Ladder starter: 58 min, ramp 75→90% of FTP, 5×(4 min FTP + 2 min free)', () => {
  const w = starterWorkouts().find((x) => x.id === 'starter-ftp-ladder');
  assert.ok(w, 'FTP Ladder starter missing');
  const segs = expandWorkout(w, 200);
  assert.equal(segs.length, 19);
  assert.equal(workoutDuration(w, 200), 58 * 60);

  assert.equal(segs[0].label, 'Warm up');
  assert.equal(segs[0].kind, 'free');
  assert.equal(segs[0].durationSec, 480);

  assert.equal(segs[1].label, 'Ramp up');
  assert.equal(segs[1].kind, 'ramp');
  assert.equal(segs[1].startW, 150); // 75% of 200
  assert.equal(segs[1].endW, 180);   // 90% of 200
  assert.equal(segs[1].durationSec, 180);

  assert.equal(segs[2].kind, 'free'); assert.equal(segs[2].durationSec, 60);
  assert.equal(segs[3].kind, 'steady'); assert.equal(segs[3].targetW, 200); assert.equal(segs[3].durationSec, 60);
  assert.equal(segs[4].kind, 'free'); assert.equal(segs[4].durationSec, 60);
  assert.equal(segs[5].kind, 'steady'); assert.equal(segs[5].targetW, 200); assert.equal(segs[5].durationSec, 120);
  assert.equal(segs[6].kind, 'free'); assert.equal(segs[6].durationSec, 120);

  // Set ×5: 4 min at FTP then 2 min free ride, five times
  for (let rep = 0; rep < 5; rep++) {
    const on = segs[7 + rep * 2];
    const off = segs[8 + rep * 2];
    assert.equal(on.label, 'FTP 4 min');
    assert.equal(on.kind, 'steady');
    assert.equal(on.targetW, 200);
    assert.equal(on.durationSec, 240);
    assert.equal(on.repeatCount, 5);
    assert.equal(on.repeatIdx, rep);
    assert.equal(off.kind, 'free');
    assert.equal(off.durationSec, 120);
    assert.equal(off.repeatCount, 5);
    assert.equal(off.repeatIdx, rep);
  }

  assert.equal(segs[17].kind, 'free'); assert.equal(segs[17].durationSec, 120);
  assert.equal(segs[18].label, 'Cool down'); assert.equal(segs[18].kind, 'free'); assert.equal(segs[18].durationSec, 480);
});

test('mergeStarters: adopts legacy ids by name and adds missing starters once', () => {
  const legacy = [
    { id: 'rand1', name: '4×8 Threshold', items: [] },
    { id: 'myown', name: 'My custom', items: [] },
  ];
  const { list, changed } = mergeStarters(legacy);
  assert.equal(changed, true);
  assert.equal(list.find((w) => w.name === '4×8 Threshold').id, 'starter-4x8');
  assert.equal(list.find((w) => w.name === 'My custom').id, 'myown');
  assert.ok(list.find((w) => w.id === 'starter-ftp-ladder'));
  assert.equal(list.length, 6); // 2 existing + 4 missing starters
  const again = mergeStarters(list);
  assert.equal(again.changed, false);
  assert.equal(again.list.length, 6);
});

// --- Starter structure (best-practice warm-up / primers / cool-down) --------

test('starters: every workout opens with a warm-up and ends with a cool-down', () => {
  for (const w of starterWorkouts()) {
    const segs = expandWorkout(w, 200);
    assert.ok(/warm/i.test(segs[0].label), `${w.name} should open with a warm-up`);
    assert.ok(/cool/i.test(segs[segs.length - 1].label), `${w.name} should end with a cool-down`);
  }
});

test('2×20 Sweet Spot: easy warm-up, ramp, primers, two 20-min blocks, cool-down', () => {
  const w = starterWorkouts().find((x) => x.id === 'starter-sweet-spot');
  const segs = expandWorkout(w, 200);
  assert.equal(segs.length, 10);
  assert.equal(workoutDuration(w, 200), 4080);
  // warm-up: 5 min easy @ 50% FTP (100 W) before anything else
  assert.equal(segs[0].label, 'Warm up');
  assert.equal(segs[0].kind, 'steady');
  assert.equal(segs[0].targetW, 100);
  assert.equal(segs[0].durationSec, 300);
  // then ramp 50→70% FTP = 100→140 W over 4 min
  assert.equal(segs[1].label, 'Ramp up');
  assert.equal(segs[1].kind, 'ramp');
  assert.equal(segs[1].startW, 100);
  assert.equal(segs[1].endW, 140);
  assert.equal(segs[1].durationSec, 240);
  // primers: 2 × (45 s @ 90% = 180 W / 75 s @ 55% = 110 W)
  assert.equal(segs[2].label, 'Primer'); assert.equal(segs[2].targetW, 180); assert.equal(segs[2].durationSec, 45);
  assert.equal(segs[3].label, 'Easy'); assert.equal(segs[3].targetW, 110); assert.equal(segs[3].durationSec, 75);
  assert.equal(segs[4].label, 'Primer'); assert.equal(segs[5].label, 'Easy');
  // main set unchanged
  assert.equal(segs[6].label, 'Sweet spot'); assert.equal(segs[6].targetW, 180); assert.equal(segs[6].durationSec, 1200);
  assert.equal(segs[7].label, 'Recovery'); assert.equal(segs[7].durationSec, 300);
  assert.equal(segs[8].label, 'Sweet spot'); assert.equal(segs[8].durationSec, 1200);
  // cool-down 10 min @ 50% = 100 W
  assert.equal(segs[9].label, 'Cool down'); assert.equal(segs[9].targetW, 100); assert.equal(segs[9].durationSec, 600);
});

test('interval starters: 5 min easy warm-up always precedes the ramp', () => {
  for (const id of ['starter-sweet-spot', 'starter-4x8', 'starter-5x1-vo2', 'starter-3x15']) {
    const w = starterWorkouts().find((x) => x.id === id);
    const segs = expandWorkout(w, 200);
    assert.equal(segs[0].label, 'Warm up', `${w.name} should start with a warm-up`);
    assert.equal(segs[0].kind, 'steady', `${w.name} warm-up should be steady, not a ramp`);
    assert.equal(segs[0].durationSec, 300, `${w.name} warm-up should be 5 min`);
    assert.equal(segs[1].label, 'Ramp up', `${w.name} ramp should follow the warm-up`);
    assert.equal(segs[1].kind, 'ramp');
  }
});

test('5×3 VO2: 3-min reps at 115% with 1:1 recovery', () => {
  const w = starterWorkouts().find((x) => x.id === 'starter-5x1-vo2');
  assert.equal(w.name, '5×3 VO2');
  const segs = expandWorkout(w, 200);
  assert.equal(workoutDuration(w, 200), 3120);
  const work = segs.filter((s) => s.label === 'VO2');
  assert.equal(work.length, 5);
  assert.equal(work[0].durationSec, 180);
  assert.equal(work[0].targetW, 230); // 115% of 200
  const rest = segs.filter((s) => s.label === 'Recovery');
  assert.equal(rest.length, 5);
  assert.equal(rest[0].durationSec, 180); // 1:1
  assert.equal(rest[0].targetW, 100);     // 50% FTP
  // warm-up carries a VO2 primer pair
  assert.equal(segs[2].label, 'Primer');
  assert.equal(segs[2].targetW, 230);
  assert.equal(segs[2].durationSec, 30);
  assert.equal(segs[segs.length - 1].label, 'Cool down');
});

test('4×8 and 3×15 Threshold: ramp warm-up + primers, work set untouched', () => {
  const four = starterWorkouts().find((x) => x.id === 'starter-4x8');
  const f = expandWorkout(four, 200);
  assert.equal(workoutDuration(four, 200), 4200);
  assert.equal(f[1].kind, 'ramp');
  assert.equal(f.filter((s) => s.label === 'Threshold').length, 4);
  assert.equal(f.filter((s) => s.label === 'Primer').length, 2);

  const three = starterWorkouts().find((x) => x.id === 'starter-3x15');
  const t = expandWorkout(three, 200);
  assert.equal(workoutDuration(three, 200), 4920);
  assert.equal(t[1].kind, 'ramp');
  assert.equal(t.filter((s) => s.label === 'Threshold').length, 3);
  assert.equal(t.filter((s) => s.label === 'Threshold')[0].targetW, 196); // 98% of 200
});

// --- ERG controller ----------------------------------------------------------

test('erg: null measurement → setpoint snaps to target', () => {
  const erg = createErgController();
  assert.equal(erg.tick(null, 200), 200);
});

test('erg: within deadband → setpoint unchanged', () => {
  const erg = createErgController();
  erg.reset(200);
  assert.equal(erg.tick(197, 200), 200); // error=3, deadband=5
  assert.equal(erg.tick(203, 200), 200); // error=-3
});

test('erg: under target → setpoint increases', () => {
  const erg = createErgController();
  erg.reset(200);
  const sp = erg.tick(180, 200); // error=20, step=8 → 208
  assert.equal(sp, 208);
});

test('erg: over target → setpoint decreases', () => {
  const erg = createErgController();
  erg.reset(200);
  const sp = erg.tick(220, 200); // error=-20, step=-8 → 192
  assert.equal(sp, 192);
});

test('erg: step clamped to maxStep', () => {
  const erg = createErgController();
  erg.reset(200);
  const sp = erg.tick(100, 200); // error=100, kp*100=40, clamped to 20 → 220
  assert.equal(sp, 220);
});

test('erg: setpoint clamped to minW', () => {
  const erg = createErgController();
  erg.reset(50);
  const sp = erg.tick(80, 50); // error=-30, step=-12 → 38, clamped to 50
  assert.equal(sp, 50);
});

test('erg: setpoint clamped to maxW', () => {
  const erg = createErgController({ maxW: 210 });
  erg.reset(200);
  const sp = erg.tick(100, 200); // step=20 → 220, clamped to 210
  assert.equal(sp, 210);
});

test('erg: null target (free ride) → returns null', () => {
  const erg = createErgController();
  erg.reset(200);
  assert.equal(erg.tick(200, null), null);
});

test('erg: reset sets setpoint directly', () => {
  const erg = createErgController();
  erg.reset(300);
  assert.equal(erg.setpoint, 300);
});

test('erg: converges toward target over multiple ticks', () => {
  const erg = createErgController();
  erg.reset(200);
  let sp = 200;
  for (let i = 0; i < 10; i++) sp = erg.tick(150, 200);
  // After 10 ticks of under-riding, setpoint should be well above 200
  assert.ok(sp > 220, `expected setpoint > 220, got ${sp}`);
});

// --- Report ------------------------------------------------------------------

console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log(`  FAIL: ${f.name}\n        ${f.message}`);
process.exit(failures.length ? 1 : 0);
