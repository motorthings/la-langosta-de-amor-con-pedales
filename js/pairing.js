// Persistent pairing memory: stores { id, name } per device kind so the
// connect screen can auto-reconnect previously permitted devices.

const KEY = 'rc.paired';

export function getPaired() {
  try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; }
}

export function rememberDevice(kind, device) {
  const p = getPaired();
  p[kind] = { id: device.id, name: device.name || kind };
  localStorage.setItem(KEY, JSON.stringify(p));
}

export function forgetDevice(kind) {
  const p = getPaired();
  delete p[kind];
  localStorage.setItem(KEY, JSON.stringify(p));
}
