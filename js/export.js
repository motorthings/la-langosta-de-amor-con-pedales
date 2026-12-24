// TCX export for uploading to Garmin Connect / Strava. Pure string builder,
// unit-tested in tests/run.mjs. One Lap per workout interval, each carrying
// its own Track of 1 Hz trackpoints.

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isoNoMs(ms) {
  return new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
}

function trackpoint(s, startMs) {
  const parts = [`<Time>${isoNoMs(startMs + s.t * 1000)}</Time>`];
  if (s.hr != null) parts.push(`<HeartRateBpm><Value>${Math.round(s.hr)}</Value></HeartRateBpm>`);
  if (s.cadence != null) parts.push(`<Cadence>${Math.round(s.cadence)}</Cadence>`);
  if (s.power != null) {
    parts.push(
      `<Extensions><TPX xmlns="http://www.garmin.com/xmlschemas/ActivityExtension/v2"><Watts>${Math.round(s.power)}</Watts></TPX></Extensions>`
    );
  }
  return `<Trackpoint>${parts.join('')}</Trackpoint>`;
}

export function buildTcx(ride) {
  const startMs = new Date(ride.date).getTime();
  const laps = ride.segments
    .map((seg) => {
      const xs = ride.samples.filter((s) => s.t >= seg.startSec && s.t < seg.endSec);
      const powers = xs.map((s) => s.power).filter((v) => v != null);
      const avg = powers.length ? Math.round(powers.reduce((a, b) => a + b, 0) / powers.length) : 0;
      const max = powers.length ? Math.max(...powers) : 0;
      const dur = xs.length ? xs[xs.length - 1].t - seg.startSec + 1 : seg.durationSec;
      return (
        `<Lap StartTime="${isoNoMs(startMs + seg.startSec * 1000)}">` +
        `<TotalTimeSeconds>${dur}</TotalTimeSeconds>` +
        `<Intensity>Active</Intensity>` +
        `<TriggerMethod>Manual</TriggerMethod>` +
        `<Track>${xs.map((s) => trackpoint(s, startMs)).join('')}</Track>` +
        `<Extensions><LX xmlns="http://www.garmin.com/xmlschemas/ActivityExtension/v2">` +
        `<AvgWatts>${avg}</AvgWatts><MaxWatts>${max}</MaxWatts>` +
        `</LX></Extensions>` +
        `</Lap>`
      );
    })
    .join('');
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">` +
    `<Activities><Activity Sport="Biking">` +
    `<Id>${isoNoMs(startMs)}</Id>` +
    laps +
    `<Notes>${esc(ride.workoutName || 'Workout')}</Notes>` +
    `</Activity></Activities>` +
    `<Author><Name>La Langosta de Amor con Pedales</Name></Author>` +
    `</TrainingCenterDatabase>`
  );
}
