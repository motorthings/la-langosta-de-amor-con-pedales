// Shared formatting and the workout profile graphic.

export function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function fmtTime(sec) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(r).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

// Zwift-like zone colors by target intensity relative to FTP.
export function zoneColor(ratio) {
  if (ratio == null || !isFinite(ratio)) return '#64748b';
  if (ratio < 0.55) return '#64748b';
  if (ratio < 0.75) return '#60a5fa';
  if (ratio < 0.9) return '#34d399';
  if (ratio < 1.05) return '#fbbf24';
  if (ratio < 1.2) return '#fb923c';
  return '#f87171';
}

export function powerClass(power, targetW) {
  if (power == null || targetW == null || !targetW) return '';
  const d = Math.abs(power - targetW) / targetW;
  if (d <= 0.05) return 'in';
  if (d <= 0.1) return 'near';
  return 'off';
}

// Highest wattage a segment touches (for scaling/peaks). Works on expanded
// segments and on interval summary rows (same field names).
export function segmentPeakW(s) {
  if (!s || s.kind === 'free') return 0;
  if (s.kind === 'ramp') return Math.max(s.startW, s.endW);
  if (s.kind === 'range') return s.hiW;
  return s.targetW || 0;
}

export function segmentZoneRatio(s, ftp) {
  if (!s || s.kind === 'free') return null;
  if (s.kind === 'ramp') return Math.max(s.startW, s.endW) / ftp;
  if (s.kind === 'range') return ((s.loW + s.hiW) / 2) / ftp;
  return s.targetW / ftp;
}

// Human-readable target for segments and summary rows.
export function formatTarget(s) {
  if (!s) return '—';
  if (s.kind === 'free') return 'Free ride';
  if (s.kind === 'ramp') return `${s.startW}→${s.endW} W`;
  if (s.kind === 'range') return `${s.loW}–${s.hiW} W`;
  return `${s.targetW} W`;
}

// --- Profile graphic ---------------------------------------------------------

function niceStep(maxW) {
  for (const s of [25, 50, 100, 150, 200, 250, 300, 400, 500]) {
    if (maxW / s <= 5) return s;
  }
  return 500;
}

function chartLayout(segments, samples, height) {
  const W = 1000;
  const H = height;
  const top = 14;
  const base = H - 16;
  // Left gutter for watt labels on full charts; thumbnails use the full width.
  const padL = height >= 200 ? 46 : 0;
  const padR = height >= 200 ? 8 : 0;
  const total = segments.length ? segments[segments.length - 1].endSec : 1;
  let maxW = 1;
  for (const s of segments) maxW = Math.max(maxW, segmentPeakW(s));
  if (samples) for (const s of samples) if (s.power != null) maxW = Math.max(maxW, s.power);
  const scaleMax = maxW * 1.08;
  const scale = (base - top) / scaleMax;
  const x = (t) => padL + (t / total) * (W - padL - padR);
  const y = (w) => base - w * scale;
  const step = niceStep(scaleMax);
  const grid = [];
  for (let v = step; v <= scaleMax - step * 0.15; v += step) grid.push(v);
  return { W, H, top, base, padL, padR, total, scaleMax, step, grid, x, y };
}

// SVG shapes only (no text: the viewBox is stretched with preserveAspectRatio
// none, so text would distort). profileChart() adds the HTML axis labels.
export function profileSvg(segments, opts = {}) {
  const { ftp = 200, samples = null, elapsedSec = null, height = 240 } = opts;
  const L = chartLayout(segments, samples, height);
  const { W, H, base } = L;

  const block = (s, fillOverride) => {
    const bx = L.x(s.startSec);
    const bw = Math.max(0.6, L.x(s.endSec) - bx);
    if (s.kind === 'free') {
      return `<rect x="${bx.toFixed(1)}" y="${(base - 10).toFixed(1)}" width="${bw.toFixed(1)}" height="10" fill="#3a4552"/>`;
    }
    const col = fillOverride || zoneColor(segmentZoneRatio(s, ftp));
    if (s.kind === 'ramp') {
      const y0 = L.y(s.startW);
      const y1 = L.y(s.endW);
      return `<polygon points="${bx.toFixed(1)},${base} ${bx.toFixed(1)},${y0.toFixed(1)} ${(bx + bw).toFixed(1)},${y1.toFixed(1)} ${(bx + bw).toFixed(1)},${base}" fill="${col}"/>`;
    }
    if (s.kind === 'range') {
      const ylo = L.y(s.loW);
      const yhi = L.y(s.hiW);
      return (
        `<rect x="${bx.toFixed(1)}" y="${ylo.toFixed(1)}" width="${bw.toFixed(1)}" height="${(base - ylo).toFixed(1)}" fill="${col}" opacity="0.35"/>` +
        `<rect x="${bx.toFixed(1)}" y="${yhi.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0.5, ylo - yhi).toFixed(1)}" fill="${col}"/>`
      );
    }
    const by = L.y(s.targetW);
    return `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${(base - by).toFixed(1)}" fill="${col}"/>`;
  };

  const sheen = segments.map((s) => block(s, 'url(#rm-sheen)')).join('');
  const colored = segments.map((s) => block(s)).join('');

  const defs =
    `<defs>` +
    `<linearGradient id="rm-sheen" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0" stop-color="#fff" stop-opacity="0.28"/>` +
    `<stop offset="0.7" stop-color="#fff" stop-opacity="0.04"/>` +
    `<stop offset="1" stop-color="#fff" stop-opacity="0"/>` +
    `</linearGradient>` +
    (elapsedSec != null
      ? `<clipPath id="rm-clip"><rect id="rm-clip-rect" x="0" y="0" width="${Math.max(0, Math.min(W, L.x(elapsedSec))).toFixed(1)}" height="${H}"/></clipPath>`
      : '') +
    `</defs>`;

  const axes = [];
  if (height >= 200) {
    for (const v of L.grid) {
      const yy = L.y(v).toFixed(1);
      axes.push(`<line x1="${L.padL}" y1="${yy}" x2="${W - L.padR}" y2="${yy}" stroke="rgba(255,255,255,0.07)" stroke-width="1" vector-effect="non-scaling-stroke"/>`);
    }
    if (ftp > 0 && ftp <= L.scaleMax) {
      const yy = L.y(ftp).toFixed(1);
      axes.push(`<line x1="${L.padL}" y1="${yy}" x2="${W - L.padR}" y2="${yy}" stroke="rgba(255,255,255,0.3)" stroke-width="1" stroke-dasharray="5 5" vector-effect="non-scaling-stroke"/>`);
    }
  }

  const parts = [];
  parts.push(`<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="profile-svg" role="img" aria-label="Workout profile">`);
  parts.push(defs);
  parts.push(axes.join(''));
  if (elapsedSec == null) {
    parts.push(colored);
    parts.push(sheen);
  } else {
    const ex = Math.max(0, Math.min(W, L.x(elapsedSec))).toFixed(1);
    parts.push(`<g opacity="0.3">${colored}</g>`);
    parts.push(`<g clip-path="url(#rm-clip)">${colored}${sheen}</g>`);
    if (samples && samples.length) {
      const pts = [];
      for (const s of samples) {
        if (s.power == null) continue;
        pts.push(`${Math.min(W, L.x(s.t)).toFixed(1)},${L.y(s.power).toFixed(1)}`);
      }
      if (pts.length > 1) {
        parts.push(`<polyline id="rm-trace" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-opacity="0.9" stroke-linejoin="round" vector-effect="non-scaling-stroke" points="${pts.join(' ')}"/>`);
      }
    }
    parts.push(`<line id="rm-marker" x1="${ex}" y1="0" x2="${ex}" y2="${base}" stroke="#ffffff" stroke-width="2" vector-effect="non-scaling-stroke"/>`);
  }
  parts.push('</svg>');
  return parts.join('');
}

// Full chart: the SVG plus HTML overlay labels (watt gridlines, FTP line,
// time axis). Compact (anything under 200) drops the labels for thumbnails.
export function profileChart(segments, opts = {}) {
  const { ftp = 200, height = 240, samples = null } = opts;
  const L = chartLayout(segments, samples, height);
  const svg = profileSvg(segments, opts);
  const labels = [];
  if (height >= 200) {
    for (const v of L.grid) {
      labels.push(`<span class="chart-y" style="top:${((L.y(v) / L.H) * 100).toFixed(1)}%">${v}</span>`);
    }
    if (ftp > 0 && ftp <= L.scaleMax) {
      labels.push(`<span class="chart-ftp" style="top:${((L.y(ftp) / L.H) * 100).toFixed(1)}%">FTP ${ftp}</span>`);
    }
    for (let i = 0; i <= 4; i++) {
      const t = (L.total * i) / 4;
      const pos = (L.x(t) / L.W) * 100;
      const cls = i === 0 ? ' first' : i === 4 ? ' last' : '';
      labels.push(`<span class="chart-x${cls}" style="left:${pos.toFixed(2)}%">${fmtTime(t)}</span>`);
    }
  }
  return `<div class="chart">${svg}${labels.join('')}</div>`;
}
