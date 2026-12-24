// Web Bluetooth sources: SRAM AXS power meter (Cycling Power Service 0x1818),
// Garmin HR strap (Heart Rate Service 0x180D), and a Simulator source for
// testing the whole ride loop with no hardware.

import { log, logError } from './log.js';

export const CP_SERVICE = 0x1818;
export const CP_MEASUREMENT = 0x2a63;
export const HR_SERVICE = 0x180d;
export const HR_MEASUREMENT = 0x2a37;

// --- Pure packet parsers (unit-tested in tests/run.mjs) --------------------

// Cycling Power Measurement (0x2A63):
// flags(uint16) | instantaneous power(sint16) | optional fields in flag order.
export function parseCyclingPowerMeasurement(dv) {
  if (!dv || dv.byteLength < 4) return null;
  const flags = dv.getUint16(0, true);
  const power = dv.getInt16(2, true);
  const out = { flags, power };
  let o = 4;
  if (flags & 0x0001) { out.balancePct = dv.getUint8(o) / 2; o += 1; }
  if (flags & 0x0004) { out.accumTorqueNm = dv.getUint16(o, true) / 32; o += 2; }
  if (flags & 0x0010) { out.wheelRevs = dv.getUint32(o, true); out.wheelTime = dv.getUint16(o + 4, true); o += 6; }
  if (flags & 0x0020) { out.crankRevs = dv.getUint16(o, true); out.crankTime = dv.getUint16(o + 2, true); o += 4; }
  if (flags & 0x0040) o += 4; // extreme force magnitudes
  if (flags & 0x0080) o += 4; // extreme torque magnitudes
  if (flags & 0x0100) o += 4; // extreme angles
  if (flags & 0x0200) o += 2; // top dead spot angle
  if (flags & 0x0400) o += 2; // bottom dead spot angle
  if (flags & 0x0800) o += 2; // accumulated energy
  return out;
}

// Heart Rate Measurement (0x2A37): flags(uint8) | hr(uint8 or uint16).
export function parseHeartRate(dv) {
  if (!dv || dv.byteLength < 2) return null;
  const flags = dv.getUint8(0);
  const hr = flags & 0x01 ? dv.getUint16(1, true) : dv.getUint8(1);
  return { hr, flags };
}

// Cadence from cumulative crank revolutions + event time (1/1024 s).
// Handles 16-bit wrap on both counters; coasts to 0 after 2 s without a rev.
export function createCadenceTracker() {
  let prevRevs = null;
  let prevTime = null;
  let rpm = null;
  return {
    update(revs, time) {
      if (revs == null || time == null) return null;
      if (prevRevs === null) {
        prevRevs = revs;
        prevTime = time;
        return null;
      }
      const dRev = (revs - prevRevs) & 0xffff;
      const dTime = (time - prevTime) & 0xffff;
      if (dRev === 0) {
        if (dTime > 2048) rpm = 0;
        return rpm;
      }
      if (dRev > 50 || dTime === 0) {
        // Sensor reset or garbage delta: resync without reporting a cadence.
        prevRevs = revs;
        prevTime = time;
        return rpm;
      }
      rpm = Math.min(250, Math.round((dRev * 1024 * 60) / dTime));
      prevRevs = revs;
      prevTime = time;
      return rpm;
    },
    get rpm() { return rpm; },
    reset() { prevRevs = prevTime = rpm = null; },
  };
}

// --- Web Bluetooth connections ---------------------------------------------

export function bleSupported() {
  return typeof navigator !== 'undefined' && !!navigator.bluetooth;
}

export async function connectPowerMeter() {
  if (!bleSupported()) throw new Error('Web Bluetooth not available. Use Chrome on http://localhost.');
  const device = await navigator.bluetooth.requestDevice({
    filters: [{ services: [CP_SERVICE] }],
  });
  log('ble.power.device_selected', { name: device.name || null });
  const server = await device.gatt.connect();
  const service = await server.getPrimaryService(CP_SERVICE);
  const ch = await service.getCharacteristic(CP_MEASUREMENT);
  const tracker = createCadenceTracker();
  const listeners = new Set();
  const discListeners = new Set();

  ch.addEventListener('characteristicvaluechanged', (e) => {
    const parsed = parseCyclingPowerMeasurement(e.target.value);
    if (!parsed) return;
    const cadence = tracker.update(parsed.crankRevs, parsed.crankTime);
    const msg = {
      power: parsed.power,
      cadence: cadence != null ? cadence : tracker.rpm,
      balancePct: parsed.balancePct != null ? parsed.balancePct : null,
      t: performance.now(),
    };
    listeners.forEach((cb) => cb(msg));
  });
  device.addEventListener('gattserverdisconnected', () => {
    log('ble.power.disconnected', { name: device.name || null });
    discListeners.forEach((cb) => cb());
  });
  await ch.startNotifications();
  log('ble.power.connected', { name: device.name || null });

  return {
    kind: 'power',
    name: device.name || 'Power meter',
    onMeasurement(cb) { listeners.add(cb); },
    onDisconnect(cb) { discListeners.add(cb); },
    async disconnect() {
      try { await ch.stopNotifications(); } catch (e) { /* already gone */ }
      try { device.gatt.disconnect(); } catch (e) { /* already gone */ }
      log('ble.power.disconnect_requested', {});
    },
  };
}

export async function connectHeartRate() {
  if (!bleSupported()) throw new Error('Web Bluetooth not available. Use Chrome on http://localhost.');
  const device = await navigator.bluetooth.requestDevice({
    filters: [{ services: [HR_SERVICE] }],
  });
  log('ble.hr.device_selected', { name: device.name || null });
  const server = await device.gatt.connect();
  const service = await server.getPrimaryService(HR_SERVICE);
  const ch = await service.getCharacteristic(HR_MEASUREMENT);
  const listeners = new Set();
  const discListeners = new Set();

  ch.addEventListener('characteristicvaluechanged', (e) => {
    const parsed = parseHeartRate(e.target.value);
    if (!parsed) return;
    listeners.forEach((cb) => cb({ hr: parsed.hr, t: performance.now() }));
  });
  device.addEventListener('gattserverdisconnected', () => {
    log('ble.hr.disconnected', { name: device.name || null });
    discListeners.forEach((cb) => cb());
  });
  await ch.startNotifications();
  log('ble.hr.connected', { name: device.name || null });

  return {
    kind: 'hr',
    name: device.name || 'Heart rate',
    onMeasurement(cb) { listeners.add(cb); },
    onDisconnect(cb) { discListeners.add(cb); },
    async disconnect() {
      try { await ch.stopNotifications(); } catch (e) { /* already gone */ }
      try { device.gatt.disconnect(); } catch (e) { /* already gone */ }
      log('ble.hr.disconnect_requested', {});
    },
  };
}

// --- Simulator --------------------------------------------------------------
// Emits power/HR/cadence clustered around the current interval target.
// Odd-numbered intervals deliberately ride 6% over target so the compliance
// summary has both in-range and out-of-range blocks to show.

export function startSimulator(getTarget) {
  const powerCbs = new Set();
  const hrCbs = new Set();
  const t0 = performance.now();
  let hr = 90;
  let powerOverride = null;

  const timer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    const target = getTarget() || { targetW: 0, drift: false, running: false };
    if (!target.running) return;
    const now = performance.now();
    let power;
    if (powerOverride != null) {
      power = powerOverride;
    } else {
      const noise = (Math.random() - 0.5) * 0.06;
      const wave = Math.sin((now - t0) / 7000) * 0.02;
      const factor = (1 + noise + wave) * (target.drift ? 1.06 : 1);
      power = Math.max(0, Math.round(target.targetW * factor));
    }
    const cadence = Math.max(0, Math.round(88 + Math.sin((now - t0) / 5000) * 4 + (Math.random() - 0.5) * 4));
    const hrTarget = 70 + power * 0.42;
    hr += (hrTarget - hr) * 0.04 + (Math.random() - 0.5) * 0.8;
    powerCbs.forEach((cb) => cb({ power, cadence, balancePct: 50, t: now }));
    hrCbs.forEach((cb) => cb({ hr: Math.round(hr), t: now }));
  }, 250);

  log('sim.started', {});
  return {
    kind: 'sim',
    name: 'Simulator',
    onPower(cb) { powerCbs.add(cb); },
    onHr(cb) { hrCbs.add(cb); },
    onDisconnect() {},
    disconnect() { clearInterval(timer); log('sim.stopped', {}); },
    setOverride(w) { powerOverride = Math.max(0, Math.round(w)); },
    clearOverride() { powerOverride = null; },
    hasOverride() { return powerOverride != null; },
    getOverride() { return powerOverride; },
  };
}

export function describeBleError(err) {
  const name = err && err.name ? err.name : '';
  if (name === 'NotFoundError') return 'No device selected.';
  if (name === 'SecurityError') return 'Bluetooth blocked. Use Chrome on https:// or http://localhost.';
  if (name === 'NetworkError') return 'Connection failed. Make sure no other app (SRAM AXS, Zwift) is holding the device.';
  logError('ble.error', err);
  return String(err && err.message ? err.message : err);
}
