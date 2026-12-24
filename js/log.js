// Structured JSONL event log. One record per event, queryable with jq.
// Kept in memory (capped) and downloadable from the UI.

const LOG_CAP = 5000;
const entries = [];
let mirror = true;

export function log(eventType, data = {}) {
  const rec = { ts: new Date().toISOString(), event_type: eventType, schema_version: 1, data };
  entries.push(rec);
  if (entries.length > LOG_CAP) entries.shift();
  if (mirror) console.debug('[log]', eventType, data);
  return rec;
}

export function logError(eventType, err, data = {}) {
  return log(eventType, { ...data, error: String(err && err.message ? err.message : err), stack: err && err.stack });
}

export function getLogJsonl() {
  return entries.map((e) => JSON.stringify(e)).join('\n');
}

export function setLogMirror(v) {
  mirror = !!v;
}

export function downloadLog() {
  const blob = new Blob([getLogJsonl()], { type: 'application/x-ndjson' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `langosta-log-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`;
  a.click();
  URL.revokeObjectURL(a.href);
}
