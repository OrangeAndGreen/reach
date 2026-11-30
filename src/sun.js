// sun.js - the Sun tab's maths: where the sun is, when it rises and sets, and
// how long each light lasts, for any place on any date. The NOAA solar
// equations (the ones in NOAA's solar calculator spreadsheet), good to about a
// minute between the polar circles. No DOM and no network, so it runs under
// `node --test`; the page supplies each place's time zone.

const RAD = Math.PI / 180;
const DAY_MS = 86400000;

// Altitudes the measures cross, in degrees. Sunrise and sunset are when the
// top of the sun meets the horizon, with refraction: -0.833.
export const HORIZON = -0.833;
export const TWILIGHT = { civil: -6, nautical: -12, astronomical: -18 };
// Golden hour: the sun from 6 degrees up to 4 below.
export const GOLDEN_TOP = 6;
export const GOLDEN_BOTTOM = -4;

/** Midnight UTC of a calendar date given as 'YYYY-MM-DD', in ms. */
export function dayMs(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

/** The 'YYYY-MM-DD' of a midnight-UTC ms. */
export function isoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The sun's declination (degrees) and the equation of time (minutes) at an instant. */
export function sunAt(utcMs) {
  const t = (utcMs / DAY_MS + 2440587.5 - 2451545) / 36525;
  const L0 = (280.46646 + t * (36000.76983 + t * 0.0003032)) % 360;
  const M = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const C = Math.sin(M * RAD) * (1.914602 - t * (0.004817 + 0.000014 * t))
    + Math.sin(2 * M * RAD) * (0.019993 - 0.000101 * t)
    + Math.sin(3 * M * RAD) * 0.000289;
  const omega = 125.04 - 1934.136 * t;
  const lambda = L0 + C - 0.00569 - 0.00478 * Math.sin(omega * RAD);
  const eps0 = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * RAD);
  const decl = Math.asin(Math.sin(eps * RAD) * Math.sin(lambda * RAD)) / RAD;
  const y = Math.tan((eps / 2) * RAD) ** 2;
  const l = L0 * RAD, m = M * RAD;
  const eq = 4 / RAD * (y * Math.sin(2 * l) - 2 * e * Math.sin(m) + 4 * e * y * Math.sin(m) * Math.cos(2 * l)
    - 0.5 * y * y * Math.sin(4 * l) - 1.25 * e * e * Math.sin(2 * m));
  return { decl, eq };
}

/** The sun's height above the horizon in degrees, at a place and instant (no refraction). */
export function altitude(lat, lon, utcMs) {
  const { decl, eq } = sunAt(utcMs);
  const minutes = ((utcMs % DAY_MS) + DAY_MS) % DAY_MS / 60000;
  const H = (minutes + eq + 4 * lon) / 4 - 180;
  const s = Math.sin(lat * RAD) * Math.sin(decl * RAD) + Math.cos(lat * RAD) * Math.cos(decl * RAD) * Math.cos(H * RAD);
  return Math.asin(Math.max(-1, Math.min(1, s))) / RAD;
}

/**
 * Half the time the sun spends above an altitude, as the hour angle in degrees
 * (4 minutes each): 0 when it never gets that high, 180 when it never drops below.
 */
function halfArc(lat, decl, h0) {
  const c = (Math.sin(h0 * RAD) - Math.sin(lat * RAD) * Math.sin(decl * RAD)) / (Math.cos(lat * RAD) * Math.cos(decl * RAD));
  if (c >= 1) return 0;
  if (c <= -1) return 180;
  return Math.acos(c) / RAD;
}

/**
 * The sun's day at a place on a calendar date: solar noon in minutes after the
 * date's midnight UTC (negative or past 1,440 near the date line), and the
 * declination there.
 */
export function solarDay(lat, lon, day) {
  let noon = 720 - 4 * lon;
  for (let i = 0; i < 2; i++) noon = 720 - 4 * lon - sunAt(day + noon * 60000).eq;
  const { decl } = sunAt(day + noon * 60000);
  return { noon, decl };
}

/** Minutes of the sun above an altitude on that date, 0 to 1,440. */
export function minutesAbove(lat, lon, day, h0) {
  const { decl } = solarDay(lat, lon, day);
  return 8 * halfArc(lat, decl, h0);
}

/** A time zone's offset from UTC in minutes at an instant, from Intl (DST included). */
export function zoneOffset(zone, utcMs) {
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(utcMs))) parts[p.type] = Number(p.value);
  const local = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return Math.round((local - Math.floor(utcMs / 1000) * 1000) / 60000);
}

const wrap = (min) => ((min % 1440) + 1440) % 1440;

/**
 * Every measure for a place on a date. offset is the place's clock offset from
 * UTC in minutes. Times are clock minutes after midnight (0 to 1,440), lengths
 * minutes. A measure that doesn't happen that day is null, and state says why:
 * 'day' (the sun never sets), 'night' (it never rises), or for twilight and
 * golden hour 'white' (it never gets dark enough for that light to end).
 */
export function measures(lat, lon, day, offset) {
  const { noon, decl } = solarDay(lat, lon, day);
  const up = halfArc(lat, decl, HORIZON);
  const state = up === 180 ? 'day' : up === 0 ? 'night' : null;
  const clock = (utcMin) => wrap(utcMin + offset);
  const dayLength = 8 * up;
  const yesterday = 8 * halfArc(lat, solarDay(lat, lon, day - DAY_MS).decl, HORIZON);

  // An evening light from altitude top down to bottom, in minutes, with its state when it has none.
  const evening = (top, bottom) => {
    const a = halfArc(lat, decl, top), b = halfArc(lat, decl, bottom);
    if (b === 180) return { minutes: null, state: a === 180 ? 'day' : 'white' };
    if (b === 0) return { minutes: null, state: 'night' };
    return { minutes: 4 * (b - a), state: null };
  };
  const twilight = {};
  for (const [name, h] of Object.entries(TWILIGHT)) {
    twilight[name] = state ? { minutes: null, state } : evening(HORIZON, h);
  }

  return {
    state,
    sunrise: state ? null : clock(noon - 4 * up),
    sunset: state ? null : clock(noon + 4 * up),
    noon: clock(noon),
    // how far the sun runs behind the clock: solar noon past 12:00, in minutes
    behind: Math.round((wrap(noon + offset) - 720) * 10) / 10,
    dayLength,
    nightLength: 1440 - dayLength,
    noonAltitude: 90 - Math.abs(lat - decl),
    lowest: -90 + Math.abs(lat + decl),
    twilight,
    golden: evening(GOLDEN_TOP, GOLDEN_BOTTOM),
    dayChange: dayLength - yesterday,
  };
}

/**
 * The color range that fits the values on show, for scaling the colors to the
 * view. values is any array of numbers (NaN for cells with no value); lo and
 * hi are the measure's full range. A diverging ramp stays centered on the
 * middle of its full range (12:00, or no change), so its two colors keep their
 * meaning. With no values the full range comes back, and a range too thin to
 * color (one value everywhere) is widened to a ten-thousandth of the full one.
 */
export function viewRange(values, { lo, hi, diverging = false }) {
  let min = Infinity, max = -Infinity;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (min > max) return { lo, hi };
  const floor = (hi - lo) * 1e-4;
  if (diverging) {
    const c = (lo + hi) / 2;
    const half = Math.max(Math.abs(min - c), Math.abs(max - c), floor / 2);
    return { lo: c - half, hi: c + half };
  }
  if (max - min < floor) {
    const m = (min + max) / 2;
    return { lo: m - floor / 2, hi: m + floor / 2 };
  }
  return { lo: min, hi: max };
}

/** The light at a sun altitude, from 'day' (6° up or more) down through 'low' (up, but under 6°) and the three twilights to 'night'. */
export function lightAt(alt) {
  if (alt >= GOLDEN_TOP) return 'day';
  if (alt >= HORIZON) return 'low';
  if (alt >= TWILIGHT.civil) return 'civil';
  if (alt >= TWILIGHT.nautical) return 'nautical';
  if (alt >= TWILIGHT.astronomical) return 'astronomical';
  return 'night';
}

/**
 * A place's day on the local clock, midnight to midnight, as runs of one light:
 * [{ from, to, light }] in clock minutes, from 0 to 1,440 with no gaps. offset
 * is the clock's offset from UTC in minutes; the sun is sampled every step
 * minutes, so a run's ends are good to about that.
 */
export function dayBands(lat, lon, day, offset, step = 5) {
  const runs = [];
  for (let t = 0; t < 1440; t += step) {
    const light = lightAt(altitude(lat, lon, day + (t + step / 2 - offset) * 60000));
    const last = runs[runs.length - 1];
    if (last && last.light === light) last.to = Math.min(1440, t + step);
    else runs.push({ from: t, to: Math.min(1440, t + step), light });
  }
  return runs;
}
