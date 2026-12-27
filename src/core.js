// core.js - the pure part of Reach: tile maths, distance, height profiles,
// drive-time grids, and the KML/CSV writers. No DOM, no network, so every
// function here runs under `node --test`.

import earcut from './earcut.js';

export const EARTH_KM = 6371.0088;
const RAD = Math.PI / 180;

// ---------- distance ----------

/** Great-circle distance in km between two {lat, lon}. */
export function haversineKm(a, b) {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

/**
 * km per degree of longitude at a latitude, and per degree of latitude, on the
 * same sphere as haversineKm so the two always agree.
 */
export function kmPerDegree(lat) {
  const perDeg = EARTH_KM * RAD;
  return { lon: perDeg * Math.cos(lat * RAD), lat: perDeg };
}

// ---------- web mercator tiles ----------

/** Fractional tile coordinates of a point at zoom z. */
export function lonLatToTile(lon, lat, z) {
  const n = 2 ** z;
  const clamped = Math.max(-85.0511, Math.min(85.0511, lat));
  const x = ((lon + 180) / 360) * n;
  const r = clamped * RAD;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  return { x, y };
}

/** The lon/lat of fractional tile coordinates at zoom z. */
export function tileToLonLat(x, y, z) {
  const n = 2 ** z;
  const lon = (x / n) * 360 - 180;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) / RAD;
  return { lon, lat };
}

/** Every tile at zoom z that touches the circle of radiusKm around center. */
export function tilesForRadius(center, radiusKm, z) {
  const deg = kmPerDegree(center.lat);
  const dLat = radiusKm / deg.lat;
  const dLon = Math.min(180, radiusKm / Math.max(deg.lon, 1e-6));
  const nw = lonLatToTile(center.lon - dLon, Math.min(85, center.lat + dLat), z);
  const se = lonLatToTile(center.lon + dLon, Math.max(-85, center.lat - dLat), z);
  const n = 2 ** z;
  const tiles = [];
  const x0 = Math.floor(nw.x), x1 = Math.floor(se.x);
  const y0 = Math.max(0, Math.floor(nw.y)), y1 = Math.min(n - 1, Math.floor(se.y));
  const seen = new Set();
  for (let x = x0; x <= x1; x++) {
    const wx = ((x % n) + n) % n; // wraps across the date line
    if (seen.has(wx)) continue;
    seen.add(wx);
    for (let y = y0; y <= y1; y++) tiles.push({ x: wx, y, z });
  }
  return tiles;
}

/**
 * The most detailed zoom whose tiles over the circle stay within maxTiles.
 * Low zooms are averaged down, so the highest affordable zoom finds the
 * truest peaks.
 */
export function pickZoom(center, radiusKm, maxTiles = 120, minZoom = 3, maxZoom = 12) {
  for (let z = maxZoom; z > minZoom; z--) {
    if (tilesForRadius(center, radiusKm, z).length <= maxTiles) return z;
  }
  return minZoom;
}

/**
 * Elevation in metres from one pixel of a Terrarium-encoded tile, or NaN for a
 * height no place on Earth has. The tiles mark missing data with white pixels,
 * which decode to 32,767 m, and they come in patches, not lone pixels.
 */
export function terrariumElevation(r, g, b) {
  const m = r * 256 + g + b / 256 - 32768;
  return m > 8900 || m < -11100 ? NaN : m;
}

/**
 * Removes single-pixel glitches from a tile of elevations. The terrain tiles
 * carry the odd spike (2,375 m in the shallows off Cuba, beside 0-12 m
 * water), and a "highest point" tool finds every one of them. A pixel that
 * stands more than its own height clear of the third-highest value in its
 * 3x3 block (and at least 60 m) is replaced by that third-highest value. Real
 * peaks pass, because their neighbours are high too. The same test runs
 * across each pixel's left and right neighbours and its upper and lower ones,
 * which catches one-pixel streaks (181 m at the Port Everglades channel).
 * A missing (NaN) pixel takes the highest valid value around it, or 0 when
 * there is none. The block test also runs the other way up, for pits: where
 * the land and sea-floor sources meet, the odd pixel drops thousands of
 * metres below its neighbours (-4,348 m beside 4 m of beach at Monterey).
 * Pits can't change a highest point, so only the sea floor sees this.
 * coarse (from keepsIslands) is for pixels so wide that a real island or
 * volcano fills just one: a pixel is then a spike only when it stands more than
 * LONE_PEAK_M clear of both its neighbours and the sea, and pits are left.
 */
export function despike(elev, size = 256, coarse = false) {
  const out = Float32Array.from(elev);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // The three highest values in the 3x3 block, kept by hand: this runs per pixel.
      let a = -Infinity, b = -Infinity, c = -Infinity, n = 0;
      let la = Infinity, lb = Infinity, lc = Infinity; // and the three lowest
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= size) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= size) continue;
          const v = elev[yy * size + xx];
          if (Number.isNaN(v)) continue;
          n++;
          if (v > a) { c = b; b = a; a = v; } else if (v > b) { c = b; b = v; } else if (v > c) c = v;
          if (v < la) { lc = lb; lb = la; la = v; } else if (v < lb) { lc = lb; lb = v; } else if (v < lc) lc = v;
        }
      }
      const e = elev[y * size + x];
      if (Number.isNaN(e)) { out[y * size + x] = n ? a : 0; continue; }
      const spike = (ref) => ref > -Infinity && (coarse ? e - Math.max(ref, 0) > LONE_PEAK_M : e - ref > Math.max(60, Math.abs(ref)));
      const third = n >= 3 ? c : b;
      if (spike(third)) { out[y * size + x] = third; continue; }
      const thirdLow = n >= 3 ? lc : lb;
      if (!coarse && thirdLow < Infinity && thirdLow - e > Math.max(60, Math.abs(thirdLow))) { out[y * size + x] = thirdLow; continue; }
      const at = (xx, yy) => (xx < 0 || yy < 0 || xx >= size || yy >= size ? NaN : elev[yy * size + xx]);
      for (const [p, q] of [[at(x - 1, y), at(x + 1, y)], [at(x, y - 1), at(x, y + 1)]]) {
        if (Number.isNaN(p) || Number.isNaN(q)) continue;
        const ref = Math.max(p, q);
        if (spike(ref)) { out[y * size + x] = ref; break; }
      }
    }
  }
  return out;
}

/**
 * The zoom up to which a projected print's tiles keep their lone peaks. At 5 km
 * a pixel and up, Tenerife, Madeira or Kilimanjaro is a pixel or two that the
 * usual test takes for a glitch.
 */
export const ISLAND_ZOOM = 5;
/**
 * The most a lone peak stands clear of its neighbours and the sea (m) at those
 * zooms. Over the whole zoom-3 world, read 2026-12-20, the real ones stand up to
 * about 2,500 m clear (Kilimanjaro) and the glitches 3,400 m and more (7,796 m
 * on Baffin Island, 4,039 m in northern Norway).
 */
export const LONE_PEAK_M = 3000;
/** Whether the zoom-z tiles for a print on frame are despiked as coarse ones. */
export const keepsIslands = (frame, z) => Boolean(frame.projected) && z <= ISLAND_ZOOM;

/** Ground size of one pixel of a 256px tile, in metres. */
export function pixelMetres(lat, z) {
  return (40075016.686 * Math.cos(lat * RAD)) / (256 * 2 ** z);
}

// ---------- distance-to-height profile ----------

/**
 * Collects the highest ground in each distance ring around center. Feed it
 * every DEM pixel with add(); read the result with finish().
 */
export function makeProfile(center, radiusKm, bins = 300) {
  return {
    center,
    radiusKm,
    bins,
    ringMax: new Float64Array(bins).fill(-Infinity),
    ringAt: new Array(bins).fill(null),
    samples: 0,
  };
}

export function addSample(profile, lon, lat, elevation) {
  const d = haversineKm(profile.center, { lon, lat });
  if (d > profile.radiusKm) return;
  const bin = Math.min(profile.bins - 1, Math.floor((d / profile.radiusKm) * profile.bins));
  profile.samples++;
  if (elevation > profile.ringMax[bin]) {
    profile.ringMax[bin] = elevation;
    profile.ringAt[bin] = { lon, lat, km: d };
  }
}

/**
 * Swaps a coarse find for its close-up reading. The zoom-12 re-read is the
 * truth: a real summit only reads higher up close, so one that reads far
 * lower was a glitch patch in the coarse tile (1,304 m in Massachusetts,
 * 3,458 m in the sea off Wellington) and must not keep its ring.
 */
export function replacePeak(profile, at, top) {
  const bin = Math.min(profile.bins - 1, Math.floor((at.km / profile.radiusKm) * profile.bins));
  const was = profile.ringAt[bin];
  if (was && was.lon === at.lon && was.lat === at.lat) {
    profile.ringMax[bin] = -Infinity;
    profile.ringAt[bin] = null;
  }
  addSample(profile, top.lon, top.lat, top.metres);
}

/**
 * Turns ring maxima into the curve the app draws: for each distance, the
 * highest point anywhere within it, and where that point is.
 */
export function finishProfile(profile) {
  const points = [];
  let best = -Infinity;
  let at = null;
  for (let i = 0; i < profile.bins; i++) {
    if (profile.ringMax[i] > best) {
      best = profile.ringMax[i];
      at = profile.ringAt[i];
    }
    const km = ((i + 1) / profile.bins) * profile.radiusKm;
    points.push({
      km,
      ring: Number.isFinite(profile.ringMax[i]) ? profile.ringMax[i] : null,
      max: Number.isFinite(best) ? best : null,
      at,
    });
  }
  return points;
}

/** How far you must go to stand at least `metres` up, or null if never. */
export function distanceToReach(points, metres) {
  const hit = points.find((p) => p.max != null && p.max >= metres);
  return hit ? hit.km : null;
}

// ---------- drive-time grid ----------

/**
 * A square grid of n x n sample points, halfKm either side of center.
 * Row 0 is the north edge, column 0 the west edge.
 */
export function makeGrid(center, halfKm, n) {
  const deg = kmPerDegree(center.lat);
  const step = (2 * halfKm) / (n - 1);
  const points = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const xKm = -halfKm + i * step;
      const yKm = halfKm - j * step;
      points.push({ i, j, xKm, yKm, lon: center.lon + xKm / deg.lon, lat: center.lat + yKm / deg.lat });
    }
  }
  return { center, halfKm, n, step, points };
}

/** How wide a grid has to be to hold the longest drive asked for. */
export function gridHalfWidthKm(maxHours, kmPerHour = 95) {
  return Math.round(maxHours * kmPerHour + 40);
}

/**
 * OSRM gives a duration in seconds (or null) and how far each point had to
 * move to reach a road. A point that had to move further than maxSnapKm is in
 * water or wilderness, so it counts as unreachable rather than as the road
 * it snapped to.
 */
export function cleanDurations(durations, snapMetres, maxSnapKm) {
  return durations.map((s, k) => {
    if (s == null || !Number.isFinite(s)) return Infinity;
    if (snapMetres[k] != null && snapMetres[k] / 1000 > maxSnapKm) return Infinity;
    return s / 3600;
  });
}

/** Splits a list into runs of at most size. */
export function chunk(list, size) {
  const out = [];
  for (let k = 0; k < list.length; k += size) out.push(list.slice(k, k + size));
  return out;
}

/** d3-contour coordinates (pixel edges, 0..n) back to lon/lat. */
export function gridToLonLat(grid, gx, gy) {
  const deg = kmPerDegree(grid.center.lat);
  const xKm = -grid.halfKm + (gx - 0.5) * grid.step;
  const yKm = grid.halfKm - (gy - 0.5) * grid.step;
  return [grid.center.lon + xKm / deg.lon, grid.center.lat + yKm / deg.lat];
}

/** A contour MultiPolygon from d3 in grid units, converted to lon/lat rings. */
export function contourToLonLat(grid, multiPolygon) {
  return multiPolygon.map((polygon) => polygon.map((ring) => ring.map(([x, y]) => gridToLonLat(grid, x, y))));
}

/** Big stand-in for "unreachable", since contouring needs finite numbers. */
export const UNREACHABLE = 1e6;

export function contourValues(hours) {
  return hours.map((h) => (Number.isFinite(h) ? h : UNREACHABLE));
}

/**
 * Drive hours at any lon/lat inside the grid: bilinear between the four
 * nearest samples, or the nearest sample alone when any of the four is
 * unreachable, so a coastline doesn't smear into the sea.
 */
export function hoursAt(grid, hours, lon, lat) {
  const deg = kmPerDegree(grid.center.lat);
  const fi = ((lon - grid.center.lon) * deg.lon + grid.halfKm) / grid.step;
  const fj = (grid.halfKm - (lat - grid.center.lat) * deg.lat) / grid.step;
  if (fi < 0 || fj < 0 || fi > grid.n - 1 || fj > grid.n - 1) return Infinity;
  const i0 = Math.min(grid.n - 2, Math.floor(fi));
  const j0 = Math.min(grid.n - 2, Math.floor(fj));
  const tx = fi - i0, ty = fj - j0;
  const v = (i, j) => hours[j * grid.n + i];
  const a = v(i0, j0), b = v(i0 + 1, j0), c = v(i0, j0 + 1), d = v(i0 + 1, j0 + 1);
  if ([a, b, c, d].every(Number.isFinite)) {
    return a * (1 - tx) * (1 - ty) + b * tx * (1 - ty) + c * (1 - tx) * ty + d * tx * ty;
  }
  return v(Math.round(fi), Math.round(fj));
}

/**
 * For each limit in hourSteps: how much ground is within that drive (km²,
 * one grid cell per reachable sample) and the farthest straight-line distance
 * reached.
 */
export function reachCurve(grid, hours, hourSteps) {
  const cell = grid.step * grid.step;
  return hourSteps.map((limit) => {
    let count = 0;
    let farthest = 0;
    let at = null;
    grid.points.forEach((p, k) => {
      if (hours[k] <= limit) {
        count++;
        const d = Math.hypot(p.xKm, p.yKm);
        if (d > farthest) {
          farthest = d;
          at = p;
        }
      }
    });
    return { hours: limit, areaKm2: count * cell, farthestKm: farthest, at };
  });
}

/**
 * Tracks the highest ground reachable within each drive-time limit, from DEM
 * pixels fed one at a time. bins are quarter hours up to maxHours.
 */
export function makeDriveHeights(maxHours, binHours = 0.25) {
  const bins = Math.ceil(maxHours / binHours);
  return { maxHours, binHours, bins, max: new Float64Array(bins).fill(-Infinity), at: new Array(bins).fill(null) };
}

export function addDriveSample(acc, h, lon, lat, elevation) {
  if (!Number.isFinite(h) || h > acc.maxHours) return;
  const bin = Math.min(acc.bins - 1, Math.floor(Math.max(0, h) / acc.binHours));
  if (elevation > acc.max[bin]) {
    acc.max[bin] = elevation;
    acc.at[bin] = { lon, lat, hours: h };
  }
}

/** Running maximum: the highest point reachable within each limit. */
export function finishDriveHeights(acc) {
  const out = [];
  let best = -Infinity;
  let at = null;
  for (let i = 0; i < acc.bins; i++) {
    if (acc.max[i] > best) {
      best = acc.max[i];
      at = acc.at[i];
    }
    out.push({ hours: (i + 1) * acc.binHours, max: Number.isFinite(best) ? best : null, at });
  }
  return out;
}

/** The entry of a running-max curve at a limit (hours or km). */
export function atLimit(curve, key, limit) {
  let hit = null;
  for (const p of curve) if (p[key] <= limit + 1e-9) hit = p;
  return hit;
}

// ---------- units ----------

export function formatDistance(km, units) {
  if (km == null) return '-';
  if (units === 'imperial') {
    const mi = km * 0.621371;
    return mi < 10 ? `${mi.toFixed(1)} mi` : `${Math.round(mi).toLocaleString('en-US')} mi`;
  }
  return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km).toLocaleString('en-US')} km`;
}

export function formatHeight(m, units) {
  if (m == null) return '-';
  if (units === 'imperial') return `${Math.round(m * 3.28084).toLocaleString('en-US')} ft`;
  return `${Math.round(m).toLocaleString('en-US')} m`;
}

export function formatArea(km2, units) {
  if (units === 'imperial') return `${Math.round(km2 * 0.386102).toLocaleString('en-US')} sq mi`;
  return `${Math.round(km2).toLocaleString('en-US')} km²`;
}

export function formatHours(h) {
  if (h == null || !Number.isFinite(h)) return '-';
  const whole = Math.floor(h);
  const min = Math.round((h - whole) * 60);
  if (min === 60) return `${whole + 1} h`;
  if (whole === 0) return `${min} min`;
  return min ? `${whole} h ${String(min).padStart(2, '0')}` : `${whole} h`;
}

// ---------- KML and CSV ----------

export function escapeXml(s) {
  return String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);
}

/**
 * The Sun tab's pins as a KML document: a point each, named, with every
 * measure for the date as its description and as ExtendedData, so Google
 * Earth shows them as a table. pins: [{ name, lat, lon, rows: [[label, value]] }].
 */
export function sunKml({ name, date, pins }) {
  const marks = pins
    .map((p) => {
      const desc = [`${date}`, ...p.rows.map(([label, value]) => `${label}: ${value}`)].join('\n');
      const data = p.rows.map(([label, value]) => `<Data name="${escapeXml(label)}"><value>${escapeXml(value)}</value></Data>`).join('');
      return `  <Placemark><name>${escapeXml(p.name)}</name><description>${escapeXml(desc)}</description><styleUrl>#sun</styleUrl>` +
        `<ExtendedData>${data}</ExtendedData><Point><coordinates>${p.lon.toFixed(5)},${p.lat.toFixed(5)},0</coordinates></Point></Placemark>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
<Document>
  <name>${escapeXml(name)}</name>
  <Style id="sun"><IconStyle><color>${kmlColor('#d4561a')}</color></IconStyle></Style>
${marks}
</Document>
</kml>
`;
}

/** "#2a78d6" plus an alpha 0-1 as KML's aabbggrr. */
export function kmlColor(hex, alpha = 1) {
  const h = hex.replace('#', '');
  const a = Math.round(alpha * 255).toString(16).padStart(2, '0');
  return (a + h.slice(4, 6) + h.slice(2, 4) + h.slice(0, 2)).toLowerCase();
}

const coordText = (ring) => ring.map(([lon, lat]) => `${lon.toFixed(5)},${lat.toFixed(5)},0`).join(' ');

/**
 * One KML document: a filled polygon per drive-time band (with holes), and
 * placemarks for the origin and anything else worth a pin.
 */
export function driveKml({ name, origin, bands, placemarks = [] }) {
  const styles = bands
    .map(
      (b, k) => `  <Style id="band${k}"><LineStyle><color>${kmlColor(b.color, 1)}</color><width>2</width></LineStyle>` +
        `<PolyStyle><color>${kmlColor(b.color, 0.25)}</color></PolyStyle></Style>`,
    )
    .join('\n');
  const polys = bands
    .map((b, k) => {
      const geoms = b.polygons
        .map((poly) => {
          const [outer, ...holes] = poly;
          const inner = holes.map((h) => `<innerBoundaryIs><LinearRing><coordinates>${coordText(h)}</coordinates></LinearRing></innerBoundaryIs>`).join('');
          return `<Polygon><outerBoundaryIs><LinearRing><coordinates>${coordText(outer)}</coordinates></LinearRing></outerBoundaryIs>${inner}</Polygon>`;
        })
        .join('');
      return `  <Placemark><name>${escapeXml(b.label)}</name><styleUrl>#band${k}</styleUrl><MultiGeometry>${geoms}</MultiGeometry></Placemark>`;
    })
    .join('\n');
  const pins = [{ name: origin.name || 'Start', lon: origin.lon, lat: origin.lat, description: 'Start' }, ...placemarks]
    .map(
      (p) => `  <Placemark><name>${escapeXml(p.name)}</name>${p.description ? `<description>${escapeXml(p.description)}</description>` : ''}` +
        `<Point><coordinates>${p.lon.toFixed(5)},${p.lat.toFixed(5)},0</coordinates></Point></Placemark>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
<Document>
  <name>${escapeXml(name)}</name>
${styles}
${polys}
${pins}
</Document>
</kml>
`;
}

/** The height curves of several places side by side, one row per distance. */
export function profilesCsv(places) {
  if (!places.length) return '';
  const header = ['km', ...places.flatMap((p) => [`${p.name} max m`, `${p.name} ring m`])];
  const rows = places[0].points.map((_, k) => [
    places[0].points[k].km.toFixed(2),
    ...places.flatMap((p) => {
      const pt = p.points[k];
      return [pt?.max == null ? '' : pt.max.toFixed(1), pt?.ring == null ? '' : pt.ring.toFixed(1)];
    }),
  ]);
  return [header, ...rows].map((r) => r.map(csvField).join(',')).join('\n') + '\n';
}

export function csvField(v) {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The highest point within limitKm of a place, as a pin. */
export function summitWithin(points, limitKm) {
  const p = atLimit(points, 'km', limitKm);
  return p && p.at ? { ...p.at, metres: p.max } : null;
}

/**
 * The radii of a place's height table (the distance to reach each height,
 * then the whole radius) and the highest point within each. A summit that is
 * the highest for several radii comes once, with the smallest and largest of
 * them as minKm and maxKm.
 */
export function tableRings(points, heights, radiusKm) {
  const found = heights.map((m) => distanceToReach(points, m)).filter((d) => d != null);
  const radii = [...new Set([...found, radiusKm])].sort((a, b) => a - b);
  const summits = new Map();
  for (const r of radii) {
    const s = summitWithin(points, r);
    if (!s) continue;
    const key = `${s.lon},${s.lat}`;
    if (summits.has(key)) summits.get(key).maxKm = r;
    else summits.set(key, { ...s, minKm: r, maxKm: r });
  }
  return { radii, summits: [...summits.values()] };
}

// ---------- printable terrain ----------

/** The lon/lat box of a square sideKm across, centred on center. */
export function squareBounds(center, sideKm) {
  const deg = kmPerDegree(center.lat);
  const dLon = sideKm / 2 / deg.lon;
  const dLat = sideKm / 2 / deg.lat;
  return { west: center.lon - dLon, east: center.lon + dLon, south: center.lat - dLat, north: center.lat + dLat };
}

/**
 * The largest print, in km across, laid out even in degrees. Past it a flat km
 * per degree is too wrong (about 15% at 1,000 km), so the print is laid out on
 * an equal-area projection about its centre instead.
 */
export const FLAT_MAX_KM = 500;

/** Whether a print sideKm across (the whole set, for one in pieces) is laid out on laea. */
export const isProjected = (sideKm) => sideKm > FLAT_MAX_KM;

/**
 * Lambert azimuthal equal-area about centre, on haversineKm's sphere: toKm
 * takes a lon/lat to [km east, km north] and toLonLat takes it back. Areas stay
 * true everywhere and directions from the centre do too; a distance from the
 * centre comes out as the straight line through the Earth. The whole world is
 * a disc 2 x EARTH_KM in radius whose rim is the point opposite the centre, and
 * a point past the rim reads as the rim. Longitudes come back within 180 degrees
 * of the centre's, so they run on past 180 rather than jump at the antimeridian.
 */
export function laea(centre) {
  const sin0 = Math.sin(centre.lat * RAD), cos0 = Math.cos(centre.lat * RAD), rim = 2 * EARTH_KM;
  const toKm = (lon, lat) => {
    const p = lat * RAD, d = (lon - centre.lon) * RAD;
    const sin = Math.sin(p), cos = Math.cos(p);
    const x = cos * Math.sin(d), y = cos0 * sin - sin0 * cos * Math.cos(d);
    const near = 1 + sin0 * sin + cos0 * cos * Math.cos(d);
    if (near < 1e-12) return [rim, 0]; // opposite the centre, every direction at once
    const k = EARTH_KM * Math.sqrt(2 / near);
    return [k * x, k * y];
  };
  const toLonLat = (e, n) => {
    const rho = Math.hypot(e, n);
    if (rho === 0) return { lon: centre.lon, lat: centre.lat };
    const c = 2 * Math.asin(Math.min(1, rho / rim)), sin = Math.sin(c), cos = Math.cos(c);
    return {
      lon: centre.lon + Math.atan2(e * sin, rho * cos0 * cos - n * sin0 * sin) / RAD,
      lat: Math.asin(Math.max(-1, Math.min(1, cos * sin0 + (n * sin * cos0) / rho))) / RAD,
    };
  };
  return { toKm, toLonLat };
}

/**
 * Where a print's model lies on the ground: a square sideKm across centred on
 * centre, modelled widthMm across, its top turned to face bearing (degrees
 * clockwise from north). toLonLat takes model mm (x east before the turn, y
 * north, 0 to widthMm) to a {lon, lat}, and toMm takes a lon/lat back to
 * [x, y]. bounds is the lon/lat box the turned square fits in. Like
 * squareBounds, it is even in degrees at the centre's latitude, up to
 * FLAT_MAX_KM; a bigger print (projected) is laid out on laea.
 */
export function printFrame(centre, sideKm, widthMm, bearing = 0, projected = isProjected(sideKm)) {
  if (projected) return projectedFrame(centre, sideKm, widthMm, bearing);
  const deg = kmPerDegree(centre.lat);
  const kmPerMm = sideKm / widthMm, mid = widthMm / 2;
  const s = Math.sin(bearing * RAD), c = Math.cos(bearing * RAD);
  const toLonLat = (x, y) => {
    const u = (x - mid) * kmPerMm, v = (y - mid) * kmPerMm; // km right and up on the model
    return { lon: centre.lon + (u * c + v * s) / deg.lon, lat: centre.lat + (v * c - u * s) / deg.lat };
  };
  const toMm = (lon, lat) => {
    const e = (lon - centre.lon) * deg.lon, n = (lat - centre.lat) * deg.lat;
    return [(e * c - n * s) / kmPerMm + mid, (e * s + n * c) / kmPerMm + mid];
  };
  const corners = [[0, 0], [widthMm, 0], [widthMm, widthMm], [0, widthMm]].map(([x, y]) => toLonLat(x, y));
  const bounds = {
    west: Math.min(...corners.map((p) => p.lon)), east: Math.max(...corners.map((p) => p.lon)),
    south: Math.min(...corners.map((p) => p.lat)), north: Math.max(...corners.map((p) => p.lat)),
  };
  return { toLonLat, toMm, bounds };
}

/** printFrame on laea: the same, with projected set, and centre and widthMm for what reads it. */
function projectedFrame(centre, sideKm, widthMm, bearing) {
  const { toKm, toLonLat: fromKm } = laea(centre);
  const kmPerMm = sideKm / widthMm, mid = widthMm / 2;
  const s = Math.sin(bearing * RAD), c = Math.cos(bearing * RAD);
  const toLonLat = (x, y) => {
    const u = (x - mid) * kmPerMm, v = (y - mid) * kmPerMm;
    return fromKm(u * c + v * s, v * c - u * s);
  };
  const toMm = (lon, lat) => {
    const [e, n] = toKm(lon, lat);
    return [(e * c - n * s) / kmPerMm + mid, (e * s + n * c) / kmPerMm + mid];
  };
  return { toLonLat, toMm, projected: true, centre, widthMm, bounds: projectedBounds({ toLonLat, toMm, centre }, 0, 0, widthMm, widthMm) };
}

/** Points along the straight lines between a ring's corners on a projected print, which are curves in lon/lat. */
const EDGE_STEPS = 48;

/**
 * The lon/lat box of the part of a projected frame from (x0, y0) to (x1, y1)
 * mm. Its edges are curves, so they are walked rather than read at the corners;
 * a box with a pole in it takes in every longitude.
 */
export function projectedBounds(frame, x0, y0, x1, y1) {
  const edge = [];
  for (let k = 0; k <= EDGE_STEPS; k++) {
    const x = x0 + ((x1 - x0) * k) / EDGE_STEPS, y = y0 + ((y1 - y0) * k) / EDGE_STEPS;
    edge.push(frame.toLonLat(x, y0), frame.toLonLat(x, y1), frame.toLonLat(x0, y), frame.toLonLat(x1, y));
  }
  const b = lonLatBounds(edge);
  for (const lat of [90, -90]) {
    const [x, y] = frame.toMm(0, lat);
    if (x < x0 || x > x1 || y < y0 || y > y1) continue;
    Object.assign(b, { west: frame.centre.lon - 180, east: frame.centre.lon + 180 }, lat > 0 ? { north: 90 } : { south: -90 });
  }
  return b;
}

/**
 * A ring of model points ([x, y] mm, its last point not repeated) as
 * { lon, lat } to draw on a map. On a projected print its straight sides are
 * curves, so they get points along them, and the longitudes run on from one
 * point to the next rather than jump at the antimeridian; round a pole, which
 * a flat map can't close, the ring goes out to the map's edge and back.
 */
export function ringLonLat(frame, ring) {
  if (!frame.projected) return ring.map(([x, y]) => frame.toLonLat(x, y));
  const most = frame.widthMm / EDGE_STEPS, out = [];
  ring.forEach(([ax, ay], k) => {
    const [bx, by] = ring[(k + 1) % ring.length];
    const parts = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / most));
    for (let i = 0; i < parts; i++) {
      const p = frame.toLonLat(ax + ((bx - ax) * i) / parts, ay + ((by - ay) * i) / parts);
      const last = out.at(-1);
      out.push(last ? { lon: p.lon - 360 * Math.round((p.lon - last.lon) / 360), lat: p.lat } : p);
    }
  });
  const round = Math.round((out.at(-1).lon - out[0].lon) / 360) * 360;
  if (round) {
    const lat = frame.centre.lat >= 0 ? 85.05 : -85.05;
    const first = { lon: out[0].lon + round, lat: out[0].lat };
    out.push(first, { lon: first.lon, lat }, { lon: out[0].lon, lat });
  }
  return out;
}

/** A straight line across the model, from one [x, y] mm to another, as { lon, lat } to draw on a map: a curve there on a projected print. */
export function lineLonLat(frame, a, b) {
  const parts = frame.projected ? EDGE_STEPS : 1, out = [];
  for (let k = 0; k <= parts; k++) {
    const p = frame.toLonLat(a[0] + ((b[0] - a[0]) * k) / parts, a[1] + ((b[1] - a[1]) * k) / parts), last = out.at(-1);
    out.push(last && frame.projected ? { lon: p.lon - 360 * Math.round((p.lon - last.lon) / 360), lat: p.lat } : p);
  }
  return out;
}

/** How near the point opposite a projected print's centre (degrees) a line is too stretched to place. */
const FAR_SIDE_DEG = 30;

/**
 * Whether a lon/lat is so near the point opposite a projected print's centre
 * that a line through it would streak across the model, from one side of the
 * world's rim to the other. Nothing that far round is ever on a print.
 */
function onFarSide(frame, lon, lat) {
  return Boolean(frame.projected) && haversineKm(frame.centre, { lon, lat }) > (180 - FAR_SIDE_DEG) * RAD * EARTH_KM;
}

/**
 * How much shorter on the ground the square's poleward edge is than its other
 * edge, as a fraction. The box is even in degrees, so both edges span the same
 * longitude: at 45 degrees about 3% at 200 km and 7.5% at 500 km. 0 for a
 * projected print, which has no such skew.
 */
export function edgeSkew(center, sideKm) {
  if (isProjected(sideKm)) return 0;
  const b = squareBounds(center, sideKm);
  const [lo, hi] = [Math.abs(b.south), Math.abs(b.north)].sort((x, y) => x - y);
  // a box across the equator: its widest line is the equator, not an edge
  const widest = b.south < 0 && b.north > 0 ? 0 : lo;
  return 1 - Math.cos(Math.min(hi, 89.9) * RAD) / Math.cos(widest * RAD);
}

/** A square's side for the page: metres under 1 km, feet under half a mile. */
export function formatSide(km, units) {
  if (units === 'imperial') {
    const mi = km * 0.621371;
    return mi < 0.5 ? `${(Math.round(mi * 528) * 10).toLocaleString('en-US')} ft` : formatDistance(km, units);
  }
  return km < 1 ? `${Math.round(km * 1000)} m` : formatDistance(km, units);
}

/** The smallest and largest side the print takes, in km. */
export const SIDE_MIN_KM = 0.05;
export const SIDE_MAX_KM = 10000;
const SIDE_UNITS = { m: 0.001, km: 1, ft: 0.0003048, mi: 1.609344 };

/**
 * A side typed by hand, "3.5", "3.5 km", "800 m", "2 mi" or "1500 ft", as km
 * and a label in the unit typed. A bare number is km, or miles in imperial.
 * Null when it doesn't read or falls outside SIDE_MIN_KM to SIDE_MAX_KM.
 */
export function parseSide(text, units) {
  const m = String(text).trim().toLowerCase().replace(/,/g, '').match(/^(\d*\.?\d+)\s*(m|km|ft|mi)?$/);
  if (!m) return null;
  const unit = m[2] || (units === 'imperial' ? 'mi' : 'km');
  const value = Number(m[1]);
  const km = value * SIDE_UNITS[unit];
  if (!(km >= SIDE_MIN_KM && km <= SIDE_MAX_KM)) return null;
  return { km, label: `${Number(value.toPrecision(4)).toLocaleString('en-US')} ${unit}` };
}

/**
 * A size dragged on the map, rounded to a step that suits it: 10 m under
 * 1 km, 100 m under 10 km and 1 km above, within SIDE_MIN_KM to SIDE_MAX_KM.
 */
export function snapSideKm(km) {
  const step = km < 1 ? 0.01 : km < 10 ? 0.1 : 1;
  return Math.min(SIDE_MAX_KM, Math.max(SIDE_MIN_KM, Number((Math.round(km / step) * step).toPrecision(6))));
}

/** How much room a print fitted to tracks leaves round them: this much of its size across, on each side. */
export const FIT_MARGIN = 0.05;

/**
 * A side rounded up, never down, to the step snapSideKm rounds to (10 m under
 * 1 km, 100 m under 10 km, 1 km above), so what it was rounded from still fits.
 */
export function ceilSideKm(km) {
  const step = km < 1 ? 0.01 : km < 10 ? 0.1 : 1;
  // a hair under a step stays on it, so float noise doesn't add a whole step
  return Number((Math.ceil(km / step - 1e-9) * step).toPrecision(6));
}

/** Every [lon, lat] of a list of tracks and areas of water ({ lines } or { rings }). */
export function trackPoints(tracks) {
  return tracks.flatMap((t) => (t.lines || t.rings || []).flat());
}

/**
 * The middle of a set of longitudes, along the shortest way round: the span
 * left when the widest gap between them is taken out, so points either side
 * of the antimeridian meet across it rather than across the whole world.
 * Returns { mid, span } in degrees, mid within -180 to 180.
 */
function lonSpan(lons) {
  const sorted = lons.map((l) => ((l % 360) + 540) % 360 - 180).sort((a, b) => a - b);
  let gap = sorted[0] + 360 - sorted[sorted.length - 1], west = sorted[0];
  for (let k = 1; k < sorted.length; k++) {
    if (sorted[k] - sorted[k - 1] > gap) { gap = sorted[k] - sorted[k - 1]; west = sorted[k]; }
  }
  const span = 360 - gap;
  return { mid: ((west + span / 2 + 540) % 360) - 180, span };
}

/**
 * How far from the middle of a shape's outline (ring, star-shaped about
 * [mid, mid]) its edge lies, looking along the direction [dx, dy].
 */
function reachAlong(ring, mid, dx, dy) {
  let best = Infinity;
  for (let k = 0; k < ring.length; k++) {
    const [ax, ay] = ring[k], [bx, by] = ring[(k + 1) % ring.length];
    const ex = bx - ax, ey = by - ay, ox = ax - mid, oy = ay - mid;
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = (ox * ey - oy * ex) / den, u = (ox * dy - oy * dx) / den;
    if (t > 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) best = Math.min(best, t);
  }
  return best;
}

/**
 * The print that holds a set of points ([lon, lat] each, from trackPoints):
 * centred on the middle of their box as the print lies (turned to bearing,
 * the long way round the antimeridian never taken), and the smallest size
 * across that keeps every point inside the shape (as shapeOutline draws it,
 * widthMm across, with its aspect and cornerMm) with FIT_MARGIN to spare,
 * rounded up with ceilSideKm. Points too far apart for a print even in
 * degrees are fitted on the projection bigger prints use. Sizes are continuous, so the size isn't one of
 * the list's; it is held to SIDE_MIN_KM to SIDE_MAX_KM, and clamped says the
 * points needed more than SIDE_MAX_KM, so some fall outside. Returns
 * { centre: { lat, lon }, sideKm, needKm, clamped }, needKm the size before
 * rounding and clamping, or null with no points.
 */
export function fitPrint(points, { shape = 'square', widthMm = 120, aspect = 2, cornerMm = 0, bearing = 0, margin = FIT_MARGIN } = {}) {
  if (!points.length) return null;
  const opts = { shape, widthMm, aspect, cornerMm, bearing, margin };
  const flat = fitOn(points, opts, false);
  const fit = isProjected(ceilSideKm(flat.needKm)) ? fitOn(points, opts, true) : flat;
  // held to the sizes its own layout is used for: a hair over FLAT_MAX_KM flat can need a hair under it projected
  const least = fit === flat ? SIDE_MIN_KM : FLAT_MAX_KM + 1;
  const sideKm = Math.min(SIDE_MAX_KM, Math.max(least, ceilSideKm(fit.needKm)));
  return { centre: fit.centre, sideKm, needKm: fit.needKm, clamped: fit.needKm > SIDE_MAX_KM };
}

/** fitPrint's centre and size ({ centre, needKm }) on one layout: even in degrees, or projected. */
function fitOn(points, { shape, widthMm, aspect, cornerMm, bearing, margin }, projected) {
  const clampLat = (lat) => Math.max(-85, Math.min(85, lat));
  const lats = points.map((p) => p[1]);
  let centre = { lat: clampLat((Math.min(...lats) + Math.max(...lats)) / 2), lon: lonSpan(points.map((p) => p[0])).mid };
  // Each point as km right and up on the print, its longitude taken the short way round from the centre.
  const local = (at) => {
    const frame = printFrame(at, widthMm, widthMm, bearing, projected), mid = widthMm / 2;
    return {
      frame,
      km: points.map(([lon, lat]) => {
        const [x, y] = frame.toMm(at.lon + ((((lon - at.lon) % 360) + 540) % 360) - 180, lat);
        return [x - mid, y - mid];
      }),
    };
  };
  // The box is laid out about its own centre, so moving the centre moves the box: settle it in a few steps.
  let km;
  for (let k = 0; k < (projected ? 20 : 4); k++) {
    const l = local(centre);
    km = l.km;
    const xs = km.map((p) => p[0]), ys = km.map((p) => p[1]);
    const bx = (Math.min(...xs) + Math.max(...xs)) / 2, by = (Math.min(...ys) + Math.max(...ys)) / 2;
    if (Math.hypot(bx, by) < 1e-6) break;
    const p = l.frame.toLonLat(bx + widthMm / 2, by + widthMm / 2);
    centre = { lat: clampLat(p.lat), lon: ((p.lon + 540) % 360) - 180 };
    km = local(centre).km;
  }
  // The size each point needs: its distance from the centre over how far the outline reaches that way, at widthMm.
  const { ring } = shapeOutline(shape, widthMm, { aspect, cornerMm });
  const mid = widthMm / 2;
  let need = 0;
  for (const [x, y] of km) {
    const d = Math.hypot(x, y);
    if (d < 1e-9) continue;
    need = Math.max(need, (widthMm * d) / reachAlong(ring, mid, x / d, y / d));
  }
  return { centre, needKm: need * (1 + 2 * margin) };
}

/** The squarest and longest a rectangle dragged on the map gets, long side over short. */
export const ASPECT_MIN = 1;
export const ASPECT_MAX = 5;

/**
 * Which part of a print's outline a press at model point [x, y] (mm) takes
 * hold of: a rectangle's nearest side ('left', 'right', 'bottom' or 'top'),
 * or 'outline' for a shape that grows and shrinks about its centre.
 */
export function outlineEdge(shape, widthMm, aspect, [x, y]) {
  if (shape !== 'rectangle') return 'outline';
  const c = widthMm / 2, h = widthMm / aspect;
  const gaps = { left: Math.abs(x), right: Math.abs(x - widthMm), bottom: Math.abs(y - (c - h / 2)), top: Math.abs(y - (c + h / 2)) };
  return Object.keys(gaps).reduce((a, b) => (gaps[b] < gaps[a] ? b : a));
}

/**
 * A print reshaped by dragging its outline (taken hold of at edge, from
 * outlineEdge) from one {lat, lon} to another. print is { centre, sideKm,
 * widthMm, bearing, aspect }. The whole outline scales about the centre by
 * how much farther from it the pointer now is. A rectangle's side moves alone
 * and its opposite side stays put, so the centre moves half as far, and
 * moving a short side changes the aspect instead of the size across. Sizes
 * snap with snapSideKm and the aspect stays within ASPECT_MIN to ASPECT_MAX.
 * On a projected print the middle of the opposite side stays put and its ends
 * swing a little, as the print keeps its turn about a centre that has moved.
 * Where no centre could hold it (over a pole) the print stays as it was.
 * Returns { centre, sideKm, aspect }.
 */
export function dragOutline(print, edge, from, to) {
  const { centre, sideKm, widthMm, bearing = 0, aspect = 2 } = print;
  const frame = printFrame(centre, sideKm, widthMm, bearing);
  const kmPerMm = sideKm / widthMm, c = widthMm / 2;
  const [x0, y0] = frame.toMm(from.lon, from.lat), [x, y] = frame.toMm(to.lon, to.lat);
  if (edge === 'outline') {
    const r0 = Math.hypot(x0 - c, y0 - c);
    return { centre, sideKm: r0 > 0 ? snapSideKm((sideKm * Math.hypot(x - c, y - c)) / r0) : sideKm, aspect };
  }
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const at = (mx, my) => { const p = frame.toLonLat(mx, my); return { lat: p.lat, lon: p.lon }; };
  // the print resized to km across, keep the model point whose ground stays put and [u, v] where it lies from the new centre (km)
  const settle = (guess, km, newAspect, keep, uv) => {
    const next = frame.projected || isProjected(km) ? centreKeeping(at(...keep), uv, bearing, km, guess.lat) : guess;
    return next ? { centre: next, sideKm: km, aspect: newAspect } : { centre, sideKm, aspect };
  };
  if (edge === 'left' || edge === 'right') {
    const shortKm = sideKm / aspect, sign = edge === 'right' ? 1 : -1;
    const longKm = clamp(snapSideKm((widthMm + sign * (x - x0)) * kmPerMm), Math.max(SIDE_MIN_KM, shortKm * ASPECT_MIN), Math.min(SIDE_MAX_KM, shortKm * ASPECT_MAX));
    const half = longKm / kmPerMm / 2;
    return settle(at(edge === 'right' ? half : widthMm - half, c), longKm, longKm / shortKm, [edge === 'right' ? 0 : widthMm, c], [(-sign * longKm) / 2, 0]);
  }
  const h = widthMm / aspect, sign = edge === 'top' ? 1 : -1;
  const shortKm = clamp(snapSideKm((h + sign * (y - y0)) * kmPerMm), sideKm / ASPECT_MAX, sideKm / ASPECT_MIN);
  const half = shortKm / kmPerMm / 2;
  return settle(at(c, edge === 'top' ? c - h / 2 + half : c + h / 2 - half), sideKm, sideKm / shortKm, [c, c - (sign * h) / 2], [0, (-sign * shortKm) / 2]);
}

/**
 * The centre of a print sideKm across, turned to bearing, that has the ground
 * at spot lying [u, v] km right and up of it on the model: the one nearest
 * latitude nearLat, or null when there is none within 85 degrees.
 */
function centreKeeping(spot, [u, v], bearing, sideKm, nearLat) {
  const s = Math.sin(bearing * RAD), c = Math.cos(bearing * RAD);
  const e = u * c + v * s, n = v * c - u * s, d = Math.hypot(e, n);
  if (!isProjected(sideKm)) {
    const lat = spot.lat - n / kmPerDegree(0).lat;
    return Math.abs(lat) <= 85 ? { lat, lon: spot.lon - e / kmPerDegree(lat).lon } : null;
  }
  // On the sphere spot is an angle arc from the centre towards e, n, so with the centre's latitude p,
  // sin(spot.lat) = cos(arc) sin(p) + sin(arc) (n / d) cos(p) = size x sin(p + lead).
  const arc = 2 * Math.asin(Math.min(1, d / (2 * EARTH_KM)));
  const a = Math.cos(arc), b = (Math.sin(arc) * n) / d, size = Math.hypot(a, b), lead = Math.atan2(b, a);
  const sinSpot = Math.sin(spot.lat * RAD), up = Math.asin(sinSpot / size);
  if (Number.isNaN(up)) return null;
  const lats = [up - lead, Math.PI - up - lead].map((p) => Math.atan2(Math.sin(p), Math.cos(p)) / RAD).filter((lat) => Math.abs(lat) <= 85);
  if (!lats.length) return null;
  const lat = lats.reduce((x, y) => (Math.abs(y - nearLat) < Math.abs(x - nearLat) ? y : x));
  const turn = Math.atan2((Math.sin(arc) * e * Math.cos(lat * RAD)) / d, a - Math.sin(lat * RAD) * sinSpot) / RAD;
  return { lat, lon: spot.lon - turn };
}

/**
 * The centre of the print one over from print ({ centre, sideKm, widthMm,
 * bearing, aspect }) across its side ('left', 'right', 'bottom' or 'top' of
 * the model), so the two share that side and print to sit edge to edge. A
 * rectangle steps by its long side across and its short side up and down.
 * Each frame is even in degrees at its own centre, so the step is solved for
 * the shared side's middle to land in the same place from both prints. Not for
 * projected prints: two of those share no side, and pieces of one do.
 */
export function neighbourCentre(print, shape, side) {
  const { centre, sideKm, widthMm, bearing = 0, aspect = 2 } = print;
  const c = widthMm / 2, h = shape === 'rectangle' ? widthMm / aspect : widthMm;
  const [dx, dy] = { left: [-widthMm, 0], right: [widthMm, 0], bottom: [0, -h], top: [0, h] }[side];
  const f = printFrame(centre, sideKm, widthMm, bearing);
  const meet = f.toLonLat(c + dx / 2, c + dy / 2);
  let next = f.toLonLat(c + dx, c + dy);
  for (let k = 0; k < 4; k++) {
    const p = printFrame(next, sideKm, widthMm, bearing).toLonLat(c - dx / 2, c - dy / 2);
    next = { lat: next.lat + meet.lat - p.lat, lon: next.lon + meet.lon - p.lon };
  }
  return next;
}

/**
 * A frame for part of another: the w-wide square whose bottom-left corner sits
 * at (x0, y0) mm on frame, with its own mm running 0 to w. A point two parts
 * share is the same ground from both, since both read it through frame.
 */
export function subFrame(frame, x0, y0, w) {
  const toLonLat = (x, y) => frame.toLonLat(x0 + x, y0 + y);
  const toMm = (lon, lat) => { const [x, y] = frame.toMm(lon, lat); return [x - x0, y - y0]; };
  if (frame.projected) {
    return { toLonLat, toMm, projected: true, centre: frame.centre, widthMm: w, bounds: projectedBounds(frame, x0, y0, x0 + w, y0 + w) };
  }
  const bounds = lonLatBounds([[0, 0], [w, 0], [w, w], [0, w]].map(([x, y]) => toLonLat(x, y)));
  return { toLonLat, toMm, bounds };
}

/** The lon/lat box a list of {lon, lat} fits in. */
export function lonLatBounds(points) {
  return {
    west: Math.min(...points.map((p) => p.lon)), east: Math.max(...points.map((p) => p.lon)),
    south: Math.min(...points.map((p) => p.lat)), north: Math.max(...points.map((p) => p.lat)),
  };
}

/** The most pieces a print splits into, across or down. */
export const PIECES_MAX = 3;

/**
 * A square print split into cols x rows square pieces, each widthMm across,
 * that sit edge to edge as one model. sideKm is the ground across the whole
 * set. Every piece is cut from one frame, cols x widthMm across and centred on
 * centre, so a side two pieces share is the same ground on both, with no drift
 * at the corners. Pieces are named by row from the top (A, B, C) and column
 * from the left (1, 2, 3), A1 at the top left, and listed in that order.
 * corners says which of a piece's corners (south-west, south-east, north-east,
 * north-west on the model) are corners of the whole set. Returns { frame,
 * acrossMm, downMm, bottomMm, cols, rows, pieceKm, pieces }: bottomMm is where the set's
 * lower edge sits on frame.
 */
export function piecePlan(centre, { sideKm, widthMm, bearing = 0, cols = 1, rows = 1 }) {
  const acrossMm = cols * widthMm, downMm = rows * widthMm;
  const frame = printFrame(centre, sideKm, acrossMm, bearing);
  const bottomMm = (acrossMm - downMm) / 2;
  const pieces = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = c * widthMm, y0 = bottomMm + (rows - 1 - r) * widthMm;
      const f = subFrame(frame, x0, y0, widthMm);
      const top = r === 0, low = r === rows - 1, left = c === 0, right = c === cols - 1;
      pieces.push({
        name: `${String.fromCharCode(65 + r)}${c + 1}`, col: c, row: r, x0, y0, frame: f,
        centre: f.toLonLat(widthMm / 2, widthMm / 2),
        corners: [low && left, low && right, top && right, top && left],
      });
    }
  }
  return { frame, acrossMm, downMm, bottomMm, cols, rows, pieceKm: sideKm / cols, pieces };
}

const steps = (from, to, by) => Array.from({ length: Math.round((to - from) / by) + 1 }, (_, i) => from + i * by);
/**
 * The height stretch slider's stops: quarter steps up to x10, where most prints
 * sit, then coarser ones for the big squares, whose relief is a millimetre at x1,
 * and for continents, whose highest mountains are a twentieth of one.
 */
export const STRETCH_STOPS = [...steps(1, 10, 0.25), ...steps(11, 20, 1), ...steps(22.5, 50, 2.5), ...steps(55, 100, 5), ...steps(110, 200, 10)];

/** The stops with value among them, for a saved print whose stretch is between or past them. */
export function withStop(stops, value) {
  return stops.includes(value) ? stops : [...stops, value].sort((a, b) => a - b);
}

/**
 * The height stretch suggested for ground with reliefM of land (sea level up)
 * across sideKm, as a stop, or null with no land relief. The model's width
 * cancels out: what shows is relief against the ground across. Full stretch to
 * a set steepness would make flat ground a cartoon, so it takes the square
 * root, as raised-relief maps stretch big flat areas more but not in full.
 * 0.18 gives Mt Washington's 20 km its x1.5, Boston's 20 km about x6 and the
 * Alps across 100 km about x2.25; it stays within x1 to x20. Past FLAT_MAX_KM
 * the root would leave a continent's mountains under a millimetre high, so from
 * there the stretch grows in step with the size, which keeps the same ground as
 * high on the model as it stands at FLAT_MAX_KM: 4,000 m is about 4% of the
 * model's width, 4.5 mm on 120 mm, however big the print.
 */
export function suggestStretch(reliefM, sideKm) {
  if (!(reliefM > 0) || !(sideKm > 0)) return null;
  const rootKm = Math.min(sideKm, FLAT_MAX_KM);
  const want = Math.min(20, Math.max(1, Math.sqrt(0.18 / (reliefM / (rootKm * 1000))))) * (sideKm / rootKm);
  return STRETCH_STOPS.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a));
}

/** The land relief (m) a continent is taken to have before its ground is read: the Rockies and the Atlas on tiles this coarse. */
export const CONTINENT_RELIEF_M = 4000;

/** The height stretch a print past FLAT_MAX_KM starts at, as a stop, or null for a smaller one, which keeps the one set. */
export function defaultStretch(sideKm) {
  return isProjected(sideKm) ? suggestStretch(CONTINENT_RELIEF_M, sideKm) : null;
}

/** The height stretch Print starts at. */
export const DEFAULT_STRETCH = 1.5;

/**
 * The height stretch when a print becomes sideKm across. One set by hand (own)
 * is never changed. Otherwise it is defaultStretch past FLAT_MAX_KM, and goes
 * back to was, the stretch that default took the place of, when the print
 * comes under again. Returns { stretch, own, was }, was null with none to go back to.
 */
export function stretchForSide({ stretch, own, was = null }, sideKm) {
  if (own) return { stretch, own, was: null };
  const big = defaultStretch(sideKm);
  return big == null ? { stretch: was ?? stretch, own, was: null } : { stretch: big, own, was: was ?? stretch };
}

/** A saved print's stretch as stretchForSide keeps it: set by hand, unless it is the one its size starts at. */
export function stretchFromFile(stretch, sideKm) {
  const big = defaultStretch(sideKm);
  return stretch === (big ?? DEFAULT_STRETCH) ? { stretch, own: false, was: big && DEFAULT_STRETCH } : { stretch, own: true, was: null };
}

/**
 * A lon/lat box in global pixels at zoom z (256 per tile), and the tiles that
 * cover it, each with its own top-left in the same pixels. Tile x wraps across
 * the date line; left keeps the unwrapped position so tiles still line up.
 */
export function pixelBox(bounds, z) {
  const nw = lonLatToTile(bounds.west, bounds.north, z);
  const se = lonLatToTile(bounds.east, bounds.south, z);
  const n = 2 ** z;
  const tiles = [];
  for (let ty = Math.max(0, Math.floor(nw.y)); ty <= Math.min(n - 1, Math.floor(se.y - 1e-9)); ty++) {
    for (let tx = Math.floor(nw.x); tx <= Math.floor(se.x - 1e-9); tx++) {
      tiles.push({ x: ((tx % n) + n) % n, y: ty, z, left: tx * 256, top: ty * 256 });
    }
  }
  return { left: nw.x * 256, top: nw.y * 256, width: (se.x - nw.x) * 256, height: (se.y - nw.y) * 256, tiles };
}

/** The most detailed zoom, up to maxZoom, at which the box is at most maxPx wide. */
export function mapImageZoom(bounds, maxZoom, maxPx = 2048) {
  let z = maxZoom;
  // the width alone: a continent's list of tiles at the deepest zoom runs to billions
  const width = () => ((bounds.east - bounds.west) / 360) * 256 * 2 ** z;
  while (z > 1 && width() > maxPx) z--;
  return z;
}

/** What a print's heights are. The population's are made in density.js. */
export const SURFACES = { terrain: 'Terrain', population: 'Population density' };
/** How people per km2 become a height on a population print: density.js's densityShare. */
export const DENSITY_SCALES = { root: 'Root: cities stand out', log: 'Log: towns show too' };
/** How far a population print's tallest point stands over empty land at first (mm). */
export const DENSITY_TALL_MM = 20;
/** A population print's fixed scale is so many people per km2 at this height over empty land (mm). */
export const DENSITY_FIXED_MM = 10;
/**
 * The people per km2 offered for it, and the first one: at 5,000 on the root
 * scale the most crowded point stands 38 mm in Manhattan (72,000), 22 in
 * Boston, 20 in Miami (20,000), 8 in Park City and 3 in Stowe, Vermont (430).
 */
export const DENSITY_FIXED = [1000, 2000, 5000, 10000, 20000];
export const DENSITY_FIXED_FIRST = 5000;

/** The most grid points a side a print takes, whatever its width and detail. */
export const MAX_CELLS = 1000;

/**
 * Grid points a side for a model widthMm across with about pitchMm between
 * them. Detail is a pitch rather than a count, so a wide model gets as fine a
 * grid as a narrow one: 0.4 mm, about a nozzle's line, is 301 points across
 * 120 mm and 626 across 250 mm.
 */
export function gridCells(widthMm, pitchMm) {
  return Math.max(10, Math.min(MAX_CELLS, Math.round(widthMm / pitchMm) + 1));
}

/**
 * Ground size (m) of a zoom-z pixel on a print: at its centre, or, on a
 * projected one (frames its pieces'), where it is widest, nearest the equator.
 * A pixel at a pole is tiny, and says nothing of those far from it.
 */
export function printPixelMetres(center, z, frames = []) {
  if (!frames[0]?.projected) return pixelMetres(center.lat, z);
  const south = Math.min(...frames.map((f) => f.bounds.south)), north = Math.max(...frames.map((f) => f.bounds.north));
  return pixelMetres(south <= 0 && north >= 0 ? 0 : Math.min(Math.abs(south), Math.abs(north)), z);
}

/**
 * The zoom whose pixels are at least as fine as the model's grid, within a
 * tile budget. A 626-point grid needs up to 64 tiles, so the budget leaves room.
 * frames, for a projected print, are its pieces' own frames: their tiles are
 * counted from the ground they really cover, and the zoom may go below 3, as a
 * tile much finer than the grid would be read here and there, not as a whole.
 * Its pixels are sized where they are widest on the print (printPixelMetres).
 */
export function printZoom(center, sideKm, cells, maxTiles = 100, frames = []) {
  const want = (sideKm * 1000) / cells;
  if (frames[0]?.projected) {
    let z = 0;
    while (z < 14 && printPixelMetres(center, z + 1, frames) >= want * 0.5) z++;
    const most = () => Math.max(...frames.map((f) => pixelTiles(gridPixels(f, Math.min(cells, 100), z), z).length));
    while (z > 0 && most() > maxTiles) z--;
    return z;
  }
  let z = 3;
  while (z < 14 && pixelMetres(center.lat, z + 1) >= want * 0.5) z++;
  while (z > 3 && tilesForRadius(center, sideKm * 0.71, z).length > maxTiles) z--;
  return z;
}

/**
 * Where each point of a print's n x n grid (row 0 along the model's top) falls
 * on the zoom-z tiles, as global pixels { xs, ys }. x runs on past the date
 * line. The tiles end at 85 degrees, so a projected print over a pole reads
 * the last row of pixels from there on.
 */
export function gridPixels(frame, n, z, widthMm = frame.widthMm) {
  const step = widthMm / (n - 1), xs = new Float64Array(n * n), ys = new Float64Array(n * n), last = 256 * 2 ** z - 0.5;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const { lon, lat } = frame.toLonLat(i * step, (n - 1 - j) * step);
      const p = lonLatToTile(lon, lat, z), k = j * n + i;
      xs[k] = p.x * 256;
      ys[k] = frame.projected ? Math.max(0.5, Math.min(last, p.y * 256)) : p.y * 256;
    }
  }
  return { xs, ys };
}

/** Every tile at zoom z that pixelSampler reads for these pixels, each once, its x wrapped round the date line. */
export function pixelTiles({ xs, ys }, z) {
  const n = 2 ** z, seen = new Map();
  for (let k = 0; k < xs.length; k++) {
    const x0 = Math.floor(xs[k] - 0.5), y0 = Math.floor(ys[k] - 0.5);
    for (const py of [y0, y0 + 1]) {
      const y = Math.floor(py / 256);
      if (y < 0 || y >= n) continue;
      for (const px of [x0, x0 + 1]) {
        const x = ((Math.floor(px / 256) % n) + n) % n;
        if (!seen.has(y * n + x)) seen.set(y * n + x, { x, y, z });
      }
    }
  }
  return [...seen.values()];
}

/** Elevation at fractional global pixels, bilinear across tile edges. tiles is a Map from "z/x/y" to 256 x 256 metres. */
export function pixelSampler(tiles, z) {
  const n = 2 ** z;
  const get = (gx, gy) => {
    const tx = Math.floor(gx / 256), ty = Math.floor(gy / 256);
    const t = tiles.get(`${z}/${((tx % n) + n) % n}/${ty}`);
    if (!t) return 0;
    return t[(gy - ty * 256) * 256 + (gx - tx * 256)];
  };
  return (fx, fy) => {
    const x0 = Math.floor(fx - 0.5), y0 = Math.floor(fy - 0.5);
    const tx = fx - 0.5 - x0, ty = fy - 0.5 - y0;
    return get(x0, y0) * (1 - tx) * (1 - ty) + get(x0 + 1, y0) * tx * (1 - ty) +
      get(x0, y0 + 1) * (1 - tx) * ty + get(x0 + 1, y0 + 1) * tx * ty;
  };
}

/**
 * The deepest zoom whose tiles carry the sea floor. From zoom 11 on, every sea
 * pixel reads 0 (Monterey Canyon is -657 m at zoom 10 and 0 at zoom 11), and
 * lakes are their flat surface at every zoom.
 */
export const SEA_FLOOR_ZOOM = 10;

/**
 * Puts the sea floor back under a detailed reading: where the fine grid is at
 * or below sea level, the coarse one (read at SEA_FLOOR_ZOOM) wins if it is
 * deeper. Land keeps its detail, and land below sea level keeps its own depth.
 */
export function withSeaFloor(fine, coarse) {
  return fine.map((h, k) => (h > 0 ? h : Math.min(h, coarse[k])));
}

/**
 * Scales a height grid to millimetres: the model is widthMm across, the base
 * slab is baseMm thick under the lowest point, and heights are stretched by
 * exaggeration. The sea floor is cut off seaFloorM below sea level (0 cuts it
 * at sea level), and depths are stretched by depthStretch. used (from
 * shapeCells) limits the lowest and highest points to the grid points a shape
 * prints; the rest are scaled the same way and left unused. lowM puts the
 * base under that height instead of this grid's lowest point, so pieces of
 * one print, each under the lowest point of them all, meet at the same height.
 */
export function printHeights(heights, { sideKm, widthMm, exaggeration = 1, baseMm = 3, seaFloorM = 0, depthStretch = exaggeration, lowM = null }, used = null) {
  const floor = seaFloorM ? -seaFloorM : 0; // not -0, which would show as a lowest point of "-0 m"
  const metres = heights.map((h) => Math.max(floor, h));
  let lo = Infinity, hi = -Infinity;
  metres.forEach((h, k) => { if (used && !used[k]) return; if (h < lo) lo = h; if (h > hi) hi = h; });
  if (lowM != null) lo = lowM;
  const mmPerMetre = widthMm / (sideKm * 1000);
  const up = (h) => h * mmPerMetre * (h > 0 ? exaggeration : depthStretch); // mm above sea level
  const toMm = (h) => baseMm + up(Math.max(floor, h)) - up(lo);
  const mm = metres.map(toMm);
  return {
    mm, toMm, lowM: lo, highM: hi, reliefMm: up(hi) - up(lo), mmPerMetre,
    seaMm: lo < 0 ? baseMm - up(lo) : null, // where sea level sits on the model, when anything is below it
  };
}

/**
 * An n x n grid (row 0 at the top) read at m x m points by bilinear
 * interpolation, for a lighter preview. Its edges read only the source's
 * edges, so two grids that shared a side still do. m >= n returns z.
 */
export function resampleGrid(z, n, m) {
  if (m >= n) return z;
  const out = new Array(m * m), s = (n - 1) / (m - 1);
  for (let j = 0; j < m; j++) {
    const fy = j * s, j0 = Math.min(n - 2, Math.floor(fy)), ty = fy - j0;
    for (let i = 0; i < m; i++) {
      const fx = i * s, i0 = Math.min(n - 2, Math.floor(fx)), tx = fx - i0;
      const a = z[j0 * n + i0], b = z[j0 * n + i0 + 1], c = z[(j0 + 1) * n + i0], d = z[(j0 + 1) * n + i0 + 1];
      out[j * m + i] = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
    }
  }
  return out;
}

/**
 * A KML of a print: the square as a polygon, a pin at its centre, and every
 * input and derived figure as ExtendedData, so Google Earth shows the area and
 * the settings, and parsePrintKml can rebuild the same STL from the file.
 * model is optional; without it only the inputs are written.
 */
export function printKml({ centre, set, model = null, stlFile = '', made = new Date() }) {
  const cols = set.cols ?? 1, rows = set.rows ?? 1, split = cols * rows > 1;
  const plan = split ? piecePlan(centre, set) : null;
  const frame = plan ? plan.frame : printFrame(centre, set.sideKm, set.widthMm, set.bearing ?? 0);
  const acrossMm = set.widthMm * cols;
  // a split print's ring is the whole set, its four outside corners
  const setRing = plan && [[0, plan.bottomMm], [acrossMm, plan.bottomMm], [acrossMm, plan.bottomMm + plan.downMm], [0, plan.bottomMm + plan.downMm]];
  const b = !plan ? frame.bounds
    : frame.projected ? projectedBounds(frame, 0, plan.bottomMm, acrossMm, plan.bottomMm + plan.downMm)
      : lonLatBounds(setRing.map(([x, y]) => frame.toLonLat(x, y)));
  const scale = Math.round((set.sideKm * 1e6) / acrossMm);
  const people = set.surface === 'population';
  // kept in the file for going back to terrain
  const notUsed = people ? ', for terrain, not used here' : '';
  const inputs = [
    ['reachFormat', 'Reach print format', PRINT_FORMAT],
    ['centreName', 'Centre', centre.name],
    // in full, so the file rebuilds the grid on the very same points
    ['centreLat', 'Centre latitude', String(centre.lat)],
    ['centreLon', 'Centre longitude', String(centre.lon)],
    ['squareKm', 'Square side (km)', set.sideKm],
    ['modelWidthMm', 'Model width (mm)', set.widthMm],
    ['gridCells', 'Detail (grid points per side)', set.cells],
    ['gridPitchMm', 'Detail (mm between grid points)', set.pitchMm ?? +(set.widthMm / (set.cells - 1)).toFixed(4)],
    ['heightStretch', `Height stretch (x${notUsed})`, set.exaggeration],
    ['surface', `Surface (${Object.keys(SURFACES).join(' or ')})`, set.surface ?? 'terrain'],
    ...(people ? [
      ['densityScale', `Density to height (${Object.keys(DENSITY_SCALES).join(' or ')})`, set.densityScale],
      ['densityTallMm', `Tallest point over empty land (mm${set.fixedDensity ? ', not used on a fixed scale' : ''})`, set.tallMm],
      ['densityFixed', `Fixed scale: people per km² at ${DENSITY_FIXED_MM} mm over empty land (0 fits the tallest point instead)`, set.fixedDensity ?? 0],
    ] : []),
    ['baseMm', people && set.fixedDensity ? 'Base under the level water lies at, just below empty land (mm)' : 'Base under the lowest point (mm)', set.baseMm],
    ['seaFloorM', 'Sea floor down to (m, 0 cuts it at sea level)', set.seaFloorM ?? 0],
    ['depthStretch', `Depth stretch (x${notUsed})`, set.depthStretch ?? set.exaggeration],
    ['shoreMm', 'Shoreline line size (mm, 0 for none)', set.shoreMm ?? 0],
    ['shoreRidge', 'Shoreline as a ridge (1) or a groove (0)', set.shoreRidge ? 1 : 0],
    ['bottomLabel', 'Label cut into the underside (1 yes, 0 no)', set.label ? 1 : 0],
    ['bottomText', 'Own text cut into the underside, a line a line', set.labelText ?? ''],
    ['balanceNotch', 'Notch under the centre of mass to balance it on (1 yes, 0 no)', set.balance ? 1 : 0],
    ['infillPercent', 'Infill the centre of mass is found for (%)', set.infillPercent ?? INFILL_PERCENT],
    ['stampInvert', 'Invert as a stamp to press into snow or sand: heights upside down and mirrored (1 yes, 0 no)', set.invert ? 1 : 0],
    ['cornerMm', 'Corner radius (mm, 0 for square)', set.cornerMm ?? 0],
    ['shape', 'Shape', set.shape ?? 'square'],
    ['aspect', 'Rectangle: long side over short side', set.aspect ?? 2],
    ['bearingDeg', 'Top of the model faces (degrees clockwise from north)', set.bearing ?? 0],
    ['buildings', 'Buildings from OpenStreetMap (1 yes, 0 no)', set.buildings ? 1 : 0],
    ['buildingDefaultM', 'Building height where OSM has none (m)', set.buildingDefaultM ?? DEFAULT_BUILDING_M],
    ...Object.keys(ROAD_CLASSES).map((cls) => [`${cls}Mm`, `${cap(cls)} roads from ${cls === 'motorway' && roadsAt(set.sideKm).far ? 'Natural Earth' : 'OpenStreetMap'} (mm up, negative sunk, 0 for none)`, set.roadMm?.[cls] ?? 0]),
    ...Object.entries(roadWidths(set.roadWidthMm)).map(([cls, mm]) => [`${cls}WidthMm`, `${cap(cls)} road width on the model (mm)`, mm]),
    ['landBridges', 'Bridges over land as level decks, from OpenStreetMap (1 yes, 0 no)', set.landBridges ? 1 : 0],
    ...Object.entries(WATER_KEYS).map(([kind, k]) => [k, `${WATER_KINDS[kind]} from OpenStreetMap (mm up, negative sunk, 0 for none)`, set.waterMm?.[kind] ?? 0]),
    ...Object.entries(BORDER_KEYS).map(([kind, k]) => [`${k}Mm`, `${BORDER_KINDS[kind].name} from Natural Earth (mm up, negative sunk, 0 for none)`, set.borderMm?.[kind] ?? 0]),
    ...Object.entries(borderWidths(set.borderWidthMm)).map(([kind, mm]) => [`${BORDER_KEYS[kind]}WidthMm`, `${BORDER_KINDS[kind].name}' width on the model (mm)`, mm]),
    ['tracks', 'Tracks of your own (each its own placemark, with its level in mm up, negative sunk)', set.tracks?.length ?? 0],
    ['waters', 'Water of your own (each its own placemark, with its level in mm up, negative sunk)', set.waters?.length ?? 0],
    ['bins', 'Bins cut into the top (each its own placemark, at its centre)', set.bins?.length ?? 0],
    ['binClearanceMm', 'Bin clearance added to the length and width (mm)', set.binClearMm ?? BIN_CLEARANCE_MM],
    ['marks', 'Marks (each its own placemark, a point with its marker, size, level and label)', set.marks?.length ?? 0],
    ['piecesAcross', 'Pieces across (each one model width)', cols],
    ['piecesDown', 'Pieces down', rows],
  ];
  const derived = [
    ['boundsNorth', 'North edge', b.north.toFixed(6)],
    ['boundsSouth', 'South edge', b.south.toFixed(6)],
    ['boundsEast', 'East edge', b.east.toFixed(6)],
    ['boundsWest', 'West edge', b.west.toFixed(6)],
    ['mapScale', 'Map scale', `1:${scale}`],
    ['mmPerKmAcross', 'Model mm per km across', +(acrossMm / set.sideKm).toFixed(4)],
    ...(frame.projected ? [['projection', 'Projection', 'Lambert azimuthal equal-area about the centre']] : []),
    people ? ['densitySource', 'Population data', 'WorldPop (www.worldpop.org), University of Southampton, population density 2020, CC BY 4.0']
      : ['elevationSource', 'Elevation data', 'Mapzen Terrain Tiles on AWS (Terrarium)'],
  ];
  if (model) {
    const vertical = 1 / ((acrossMm / (set.sideKm * 1000)) * set.exaggeration);
    derived.push(
      [people ? 'densityZoom' : 'elevationZoom', `${people ? 'Population' : 'Elevation'} tile zoom`, model.zoom],
      ['metresPerPixel', `${people ? 'Population' : 'Elevation'} detail (m per pixel)`, Math.round(model.pixelM)],
      ...(model.seaZoom != null ? [
        ['seaFloorZoom', 'Sea floor tile zoom', model.seaZoom],
        ['seaFloorMetresPerPixel', 'Sea floor detail (m per pixel)', Math.round(model.seaPixelM)],
      ] : []),
      ['gridSpacingM', 'Grid spacing (m)', Math.round((set.sideKm * 1000) / cols / (set.cells - 1))],
      ...(people ? [
        ['lowestDensity', 'Fewest people per km²', +model.people.low.toPrecision(3)],
        ['highestDensity', 'Most people per km²', +model.people.high.toPrecision(3)],
      ] : [
        ['lowestM', 'Lowest point (m)', Math.round(model.lowM)],
        ['highestM', 'Highest point (m)', Math.round(model.highM)],
      ]),
      ['reliefMm', 'Relief on the model (mm)', +model.reliefMm.toFixed(2)],
      ...(model.binRaiseMm ? [['binBaseRaiseMm', 'Base raised for the bins (mm)', +model.binRaiseMm.toFixed(2)]] : []),
      ['modelHeightMm', 'Model height overall (mm)', +(set.baseMm + (model.binRaiseMm || 0) + model.reliefMm).toFixed(2)],
      ...(people ? [] : [['metresPerMmVertical', 'Metres of ground per mm of model height', +vertical.toFixed(2)]]),
      ['triangles', 'STL triangles', model.triangles],
    );
    if (model.label?.depthMm) {
      derived.push(
        ['labelText', 'Label text', model.label.lines.join(' / ')],
        ['labelLetterMm', 'Label letter height (mm)', +(model.label.pxMm * 7).toFixed(2)],
        ['labelDepthMm', 'Label depth (mm)', +model.label.depthMm.toFixed(2)],
      );
    }
    if (model.balance?.depthMm) {
      const b = model.balance;
      derived.push(
        ['notchXMm', 'Balance notch, mm from the west edge of the model', +b.x.toFixed(2)],
        ['notchYMm', 'Balance notch, mm from the south edge of the model', +b.y.toFixed(2)],
        ['notchDepthMm', 'Balance notch depth (mm)', +b.depthMm.toFixed(2)],
        ['massHeightMm', 'Centre of mass, mm above the bed', +b.massZ.toFixed(2)],
      );
    }
    if (model.buildings) {
      const b = model.buildings;
      derived.push(
        ['buildingCount', 'Buildings printed', b.count],
        ['buildingsWithHeight', 'Buildings with their own height in OSM', b.tagged],
        ['buildingsInElevation', 'Buildings already in the elevation data (flattened under)', b.inData],
        ['tallestBuildingM', 'Tallest building (m)', Math.round(b.tallestM)],
        ...(b.liftM != null ? [['groundLiftM', 'Ground under buildings above the open ground near them (m)', +b.liftM.toFixed(1)]] : []),
        ['buildingSource', 'Building data', `OpenStreetMap contributors (ODbL), read ${b.readAt}`],
      );
    }
    if (model.roads) {
      const r = model.roads;
      derived.push(
        ...Object.keys(ROAD_CLASSES).map((cls) => [`${cls}Km`, `${cap(cls)} roads printed (km)`, +(r.km[cls] || 0).toFixed(1)]),
        ['roadSource', 'Road data', r.far ? FAR_ROADS_SOURCE : `OpenStreetMap contributors (ODbL), read ${r.readAt}`],
      );
    }
    if (model.borders) {
      derived.push(
        ...Object.entries(BORDER_KEYS).map(([kind, k]) => [`${k}Km`, `${BORDER_KINDS[kind].name} printed (km)`, Math.round(model.borders.km[kind] || 0)]),
        ['borderSource', 'Border data', BORDER_SOURCE],
      );
    }
    if (model.water) {
      derived.push(
        ['lakesKm2', 'Lakes printed (km²)', +(model.water.lakesKm2 || 0).toFixed(2)],
        ['wideRiversKm2', 'Wide rivers printed (km²)', +(model.water.wideKm2 || 0).toFixed(2)],
        ['riverKm', 'Narrow rivers printed (km)', +(model.water.riverKm || 0).toFixed(1)],
        ['waterSource', 'Water data', `OpenStreetMap contributors (ODbL), read ${model.water.readAt}`],
      );
    }
  }
  if (stlFile) derived.push(['stlFile', 'STL file', stlFile]);
  derived.push(['made', 'Made', made.toISOString()]);

  const data = (rows) => rows.map(([k, label, v]) =>
    `      <Data name="${k}"><displayName>${escapeXml(label)}</displayName><value>${escapeXml(v)}</value></Data>`).join('\n');
  const table = (rows) => rows.filter(([k]) => k !== 'reachFormat')
    .map(([, label, v]) => `<tr><td>${escapeXml(label)}</td><td>${escapeXml(v)}</td></tr>`).join('');
  const shape = set.shape ?? 'square', what = people ? 'population density' : 'terrain';
  const description = split
    ? `<![CDATA[<p>${set.sideKm} km of ${what} across as ${cols} × ${rows} pieces of ${set.widthMm} mm that sit edge to edge. Open this file in Reach's Print tab to build the same STLs.</p>`
    : `<![CDATA[<p>A ${set.sideKm} km ${shape} of ${what} as a ${set.widthMm} mm model. Open this file in Reach's Print tab to build the same STL.</p>`;
  const tables = `<table>${table(inputs)}${table(derived)}</table>]]>`;
  const outline = setRing || shapeOutline(shape, set.widthMm, { aspect: set.aspect, cornerMm: shape === 'square' ? 0 : set.cornerMm }).ring;
  // Google Earth wants longitudes within 180, and draws each side the short way round
  const wrapped = ({ lon, lat }) => [((lon + 540) % 360 + 360) % 360 - 180, lat];
  const closed = (f, corners) => { const r = ringLonLat(f, corners).map(wrapped); return [...r, r[0]]; };
  const ring = frame.projected ? closed(frame, outline) : [...outline, outline[0]].filter((_, k, all) => all.length < 200 || k % 10 === 0 || k === all.length - 1)
    .map(([x, y]) => { const p = frame.toLonLat(x, y); return [p.lon, p.lat]; });
  // A set of pieces adds each piece's own outline, named as its label names it.
  const w = set.widthMm;
  const piecePlacemarks = plan ? plan.pieces.map((p) => {
    const corners = frame.projected ? closed(p.frame, [[0, 0], [w, 0], [w, w], [0, w]]) : [[0, 0], [w, 0], [w, w], [0, w], [0, 0]].map(([x, y]) => { const g = p.frame.toLonLat(x, y); return [g.lon, g.lat]; });
    return `  <Placemark><name>Piece ${p.name}</name><styleUrl>#piece</styleUrl><Polygon><tessellate>1</tessellate><outerBoundaryIs><LinearRing><coordinates>${coordText(corners)}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
`;
  }).join('') : '';
  // in full, as the centre is, so the file prints each track on the very same line
  const trackPlacemarks = (set.tracks || []).map((t) => `  <Placemark><name>${escapeXml(t.name)}</name><styleUrl>#track</styleUrl><ExtendedData><Data name="trackMm"><value>${t.levelMm}</value></Data></ExtendedData><MultiGeometry>${t.lines
    .map((line) => `<LineString><tessellate>1</tessellate><coordinates>${line.map(([lon, lat]) => `${lon},${lat},0`).join(' ')}</coordinates></LineString>`).join('')}</MultiGeometry></Placemark>
`).join('');
  // each area of water as its own polygons, in full as the tracks are
  const ringText = (ring) => [...ring, ring[0]].map(([lon, lat]) => `${lon},${lat},0`).join(' ');
  const waterPlacemarks = (set.waters || []).map((w) => `  <Placemark><name>${escapeXml(w.name)}</name><styleUrl>#water</styleUrl><ExtendedData><Data name="kmlWaterMm"><value>${w.levelMm}</value></Data></ExtendedData><MultiGeometry>${w.rings
    .map((ring) => `<Polygon><outerBoundaryIs><LinearRing><coordinates>${ringText(ring)}</coordinates></LinearRing></outerBoundaryIs></Polygon>`).join('')}</MultiGeometry></Placemark>
`).join('');
  // each bin a pin at its centre, its size and place on the model kept with it
  const mid = acrossMm / 2;
  const binPlacemarks = (set.bins || []).map((bin) => {
    const g = frame.toLonLat(mid + bin.x, mid + bin.y);
    const fields = { binName: bin.name, binShape: bin.shape, binLengthMm: bin.lengthMm, binWidthMm: bin.widthMm, binDepthMm: bin.depthMm, binFrom: bin.from, binXMm: bin.x, binYMm: bin.y, binTurnDeg: bin.turn, ...binPatternFields(bin) };
    const data = Object.entries(fields).map(([k, v]) => `<Data name="${k}"><value>${escapeXml(v)}</value></Data>`).join('');
    return `  <Placemark><name>${escapeXml(`Bin: ${bin.name}`)}</name><ExtendedData>${data}</ExtendedData><Point><coordinates>${g.lon},${g.lat},0</coordinates></Point></Placemark>
`;
  }).join('');
  // each mark a point of its own, where it was put, so it moves with the ground and not with the print
  const markPlacemarks = (set.marks || []).map(markPlacemark).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
<Document>
  <name>${escapeXml(`Reach print: ${centre.name}, ${set.sideKm} km`)}</name>
  <Style id="square"><LineStyle><color>ff24548f</color><width>3</width></LineStyle><PolyStyle><color>2224548f</color></PolyStyle></Style>${set.tracks?.length ? `
  <Style id="track"><LineStyle><color>${kmlColor(TRACK_COLOUR)}</color><width>3</width></LineStyle></Style>` : ''}${set.waters?.length ? `
  <Style id="water"><LineStyle><color>${kmlColor(WATER_COLOUR)}</color><width>2</width></LineStyle><PolyStyle><color>${kmlColor(WATER_COLOUR, 0.4)}</color></PolyStyle></Style>` : ''}${plan ? `
  <Style id="piece"><LineStyle><color>ff24548f</color><width>1.5</width></LineStyle><PolyStyle><fill>0</fill></PolyStyle></Style>` : ''}${set.marks?.length ? `
  <Style id="mark"><IconStyle><color>${kmlColor(MARK_COLOR)}</color></IconStyle></Style>` : ''}
  <Placemark id="reach-print">
    <name>${escapeXml(`${set.sideKm} km print area`)}</name>
    <description>${description}${tables}</description>
    <styleUrl>#square</styleUrl>
    <ExtendedData>
${data(inputs)}
${data(derived)}
    </ExtendedData>
    <Polygon><tessellate>1</tessellate><outerBoundaryIs><LinearRing><coordinates>${coordText(ring)}</coordinates></LinearRing></outerBoundaryIs></Polygon>
  </Placemark>
${piecePlacemarks}${trackPlacemarks}${waterPlacemarks}${binPlacemarks}${markPlacemarks}  <Placemark><name>${escapeXml(centre.name)}</name><Point><coordinates>${centre.lon.toFixed(6)},${centre.lat.toFixed(6)},0</coordinates></Point></Placemark>
</Document>
</kml>
`;
}

export const PRINT_FORMAT = 'reach-print-1';
/** Each kind of water's key in a print's KML. */
const WATER_KEYS = { lakes: 'lakesMm', wide: 'wideRiversMm', narrow: 'narrowRiversMm' };
/** Each kind of border's keys in a print's KML begin with this. */
const BORDER_KEYS = { country: 'countryBorders', state: 'stateLines' };
const cap = (w) => `${w[0].toUpperCase()}${w.slice(1)}`;

const shapeName = (v) => {
  if (!PRINT_SHAPES.includes(v)) throw new Error(`the file's shape "${v}" is not one Reach prints`);
  return v;
};

/** One of the names in list, from a file's value for k, or an Error that says it isn't one. */
const oneOf = (list, k, v) => {
  if (!Object.hasOwn(list, v)) throw new Error(`the file's ${k} "${v}" is not one Reach knows`);
  return v;
};

const unescapeXml = (s) => s.replace(/&(lt|gt|amp|apos|quot);/g, (_, e) => ({ lt: '<', gt: '>', amp: '&', apos: "'", quot: '"' })[e]);

/**
 * The centre and settings from a KML made by printKml. Throws an Error that
 * says what is wrong when the file is not one, or a value is missing or bad.
 */
export function parsePrintKml(text) {
  const values = {};
  for (const m of text.matchAll(/<Data\s+name="([^"]+)"[^>]*>[\s\S]*?<value>([\s\S]*?)<\/value>[\s\S]*?<\/Data>/g)) {
    values[m[1]] = unescapeXml(m[2].trim());
  }
  if (values.reachFormat !== PRINT_FORMAT) throw new Error("this KML was not saved from Reach's Print tab");
  const num = (k, lo, hi) => {
    const v = Number(values[k]);
    if (values[k] == null || !Number.isFinite(v) || v < lo || v > hi) throw new Error(`the file's ${k} is missing or out of range`);
    return v;
  };
  const exaggeration = num('heightStretch', 0.1, 200);
  const widthMm = num('modelWidthMm', 10, 1000);
  const cells = Math.round(num('gridCells', 10, MAX_CELLS));
  return {
    centre: { name: values.centreName || 'Saved print', lat: num('centreLat', -85, 85), lon: num('centreLon', -180, 180) },
    set: {
      sideKm: num('squareKm', SIDE_MIN_KM, SIDE_MAX_KM),
      widthMm,
      cells,
      // files from before detail was a pitch have only the count
      pitchMm: values.gridPitchMm == null ? widthMm / (cells - 1) : num('gridPitchMm', 0.01, 100),
      exaggeration,
      // files from before surfaces are terrain
      surface: values.surface == null ? 'terrain' : oneOf(SURFACES, 'surface', values.surface),
      densityScale: values.densityScale == null ? 'root' : oneOf(DENSITY_SCALES, 'densityScale', values.densityScale),
      tallMm: values.densityTallMm == null ? DENSITY_TALL_MM : num('densityTallMm', 1, 200),
      // 0, or a file from before the fixed scale, fits the print
      fixedDensity: Number(values.densityFixed ?? 0) === 0 ? 0 : num('densityFixed', 100, 1e6),
      baseMm: num('baseMm', 0, 100),
      // files from before the sea floor cut it at sea level
      seaFloorM: values.seaFloorM == null ? 0 : num('seaFloorM', 0, 11100),
      depthStretch: values.depthStretch == null ? exaggeration : num('depthStretch', 0.1, 200),
      // files from before the shoreline have none
      shoreMm: values.shoreMm == null ? 0 : num('shoreMm', 0, 10),
      shoreRidge: values.shoreRidge === '1',
      // files from before the label have none
      label: values.bottomLabel === '1',
      // files from before their own text have none
      labelText: values.bottomText ?? '',
      // files from before the balance notch have none
      balance: values.balanceNotch === '1',
      // files from before Invert are prints, not stamps
      invert: values.stampInvert === '1',
      infillPercent: values.infillPercent == null ? INFILL_PERCENT : num('infillPercent', 1, 100),
      // files from before rounded corners are square
      cornerMm: values.cornerMm == null ? 0 : num('cornerMm', 0, 100),
      // files from before shapes are squares with north up
      shape: values.shape == null ? 'square' : shapeName(values.shape),
      aspect: values.aspect == null ? 2 : num('aspect', 1, 20),
      bearing: values.bearingDeg == null ? 0 : num('bearingDeg', -360, 360),
      // files from before buildings have none
      buildings: values.buildings === '1',
      buildingDefaultM: values.buildingDefaultM == null ? DEFAULT_BUILDING_M : num('buildingDefaultM', 1, 100),
      // files from before roads have none, from before a level for each class have the main ones raised as they were,
      // and from before secondary roads have none of those
      roadMm: Object.fromEntries(Object.keys(ROAD_CLASSES).map((cls) => [cls,
        values[`${cls}Mm`] != null ? num(`${cls}Mm`, -10, 10) : values.roads === '1' && MAIN_ROADS.includes(cls) ? ROAD_LEVELS[cls] : 0])),
      // files from before road widths were typed have each class at its width in ROAD_CLASSES
      roadWidthMm: Object.fromEntries(Object.keys(ROAD_CLASSES).map((cls) => [cls,
        values[`${cls}WidthMm`] != null ? num(`${cls}WidthMm`, ROAD_WIDTH_MIN_MM, ROAD_WIDTH_MAX_MM) : ROAD_WIDTHS[cls]])),
      // files from before bridges over land have their roads follow the ground, as they did
      landBridges: values.landBridges === '1',
      // files from before lakes and rivers have none, and from before a level for each kind have them all sunk one depth
      waterMm: Object.fromEntries(Object.entries(WATER_KEYS).map(([kind, k]) => [kind,
        values[k] != null ? num(k, -10, 10) : values.waterMm != null ? -num('waterMm', 0, 10) : 0])),
      // files from before borders have none
      borderMm: Object.fromEntries(Object.entries(BORDER_KEYS).map(([kind, k]) => [kind, values[`${k}Mm`] == null ? 0 : num(`${k}Mm`, -10, 10)])),
      borderWidthMm: Object.fromEntries(Object.entries(BORDER_KEYS).map(([kind, k]) => [kind,
        values[`${k}WidthMm`] == null ? BORDER_WIDTHS[kind] : num(`${k}WidthMm`, BORDER_WIDTH_MIN_MM, ROAD_WIDTH_MAX_MM)])),
      // files from before pieces are one piece
      cols: values.piecesAcross == null ? 1 : Math.round(num('piecesAcross', 1, PIECES_MAX)),
      rows: values.piecesDown == null ? 1 : Math.round(num('piecesDown', 1, PIECES_MAX)),
      // files from before bins have none
      bins: parseBins(text),
      binClearMm: values.binClearanceMm == null ? BIN_CLEARANCE_MM : num('binClearanceMm', 0, 5),
      // files from before marks have none
      marks: parseMarkKml(text),
      // files from before tracks have none
      tracks: parseTrackKml(text).filter((t) => t.levelMm != null).map(({ name, lines, levelMm }) => {
        if (!Number.isFinite(levelMm) || Math.abs(levelMm) > 10) throw new Error(`the track "${name}"'s level is out of range`);
        return { name, lines, levelMm };
      }),
      // files from before water of your own have none
      waters: parseWaterKml(text).filter((w) => w.levelMm != null).map(({ name, rings, levelMm }) => {
        if (!Number.isFinite(levelMm) || Math.abs(levelMm) > 10) throw new Error(`the water "${name}"'s level is out of range`);
        return { name, rings, levelMm };
      }),
    },
  };
}

/** A ring's or grid's own settings, as a bin's placemark keeps them. */
function binPatternFields(bin) {
  if (bin.pattern === 'ring') return { binPattern: 'ring', binCount: bin.count, binRadiusMm: bin.radiusMm, binFacing: bin.facing };
  if (bin.pattern === 'grid') return { binPattern: 'grid', binCols: bin.cols, binRows: bin.rows, binGapMm: bin.gapMm };
  return {};
}

/** The bins in a print's KML, one placemark each. */
function parseBins(text) {
  const bins = [];
  for (const [, body] of text.matchAll(/<Placemark\b[^>]*>([\s\S]*?)<\/Placemark>/g)) {
    if (!body.includes('name="binShape"')) continue;
    const v = {};
    for (const m of body.matchAll(/<Data\s+name="(bin\w+)"[^>]*>[\s\S]*?<value>([\s\S]*?)<\/value>/g)) v[m[1]] = unescapeXml(m[2].trim());
    const num = (k, lo, hi) => {
      const x = Number(v[k]);
      if (v[k] == null || !Number.isFinite(x) || x < lo || x > hi) throw new Error(`the bin "${v.binName}"'s ${k} is missing or out of range`);
      return x;
    };
    if (!['rect', 'circle', 'oval'].includes(v.binShape)) throw new Error(`the bin "${v.binName}"'s shape is not one Reach cuts`);
    bins.push({
      name: v.binName || 'Bin', shape: v.binShape,
      lengthMm: num('binLengthMm', 0.1, 1000), widthMm: num('binWidthMm', 0.1, 1000), depthMm: num('binDepthMm', 0.1, 500),
      from: BIN_FROM[v.binFrom] ? v.binFrom : 'low',
      x: num('binXMm', -2000, 2000), y: num('binYMm', -2000, 2000), turn: num('binTurnDeg', -360, 360),
      // a bin from before patterns, or just one, has none of these
      ...(v.binPattern === 'ring' ? { pattern: 'ring', count: num('binCount', 2, BIN_COUNT_MAX), radiusMm: num('binRadiusMm', 0.5, 2000), facing: BIN_FACING[v.binFacing] ? v.binFacing : 'centre' } : {}),
      ...(v.binPattern === 'grid' ? { pattern: 'grid', cols: num('binCols', 1, BIN_COUNT_MAX), rows: num('binRows', 1, BIN_COUNT_MAX), gapMm: num('binGapMm', 0, 100) } : {}),
    });
  }
  return bins;
}

/**
 * Sea smaller than this many grid points draws no shoreline: below it, a
 * reading at or under sea level is a quarry, a dip in the data or a polder
 * field, not the sea.
 */
export const SHORE_MIN_SEA = 8;

/**
 * The shoreline on an n x n height grid (row 0 north): a 1 for each land
 * point (above 0 m) beside a sea point (at or below 0 m) to its north,
 * south, east or west, as a Uint8Array. Patches of sea smaller than
 * minSea points don't count.
 */
export function shorePoints(heights, n, minSea = SHORE_MIN_SEA) {
  // Label the sea in 4-connected patches, keeping the ones big enough.
  const sea = new Uint8Array(n * n);
  const seen = new Uint8Array(n * n);
  const stack = [];
  for (let start = 0; start < n * n; start++) {
    if (seen[start] || heights[start] > 0) continue;
    const patch = [];
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const k = stack.pop();
      patch.push(k);
      const i = k % n, j = (k - i) / n;
      for (const q of [i > 0 ? k - 1 : -1, i < n - 1 ? k + 1 : -1, j > 0 ? k - n : -1, j < n - 1 ? k + n : -1]) {
        if (q >= 0 && !seen[q] && !(heights[q] > 0)) { seen[q] = 1; stack.push(q); }
      }
    }
    if (patch.length >= minSea) for (const k of patch) sea[k] = 1;
  }
  const shore = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      if (!(heights[k] > 0)) continue;
      if ((i > 0 && sea[k - 1]) || (i < n - 1 && sea[k + 1]) || (j > 0 && sea[k - n]) || (j < n - 1 && sea[k + n])) shore[k] = 1;
    }
  }
  return shore;
}

/**
 * Marks the shore (from shorePoints) on a millimetre grid: a V-groove sizeMm
 * deep, never leaving less than minMm of model under it, or with ridge set,
 * a ridge sizeMm high. Either is still a height grid, so the STL stays closed.
 */
export function markShore(mm, shore, sizeMm, ridge = false, minMm = 0.6) {
  return mm.map((z, k) => (!shore[k] ? z : ridge ? z + sizeMm : Math.max(Math.min(z, minMm), z - sizeMm)));
}

// ---------- the label under a print ----------

/** A 5 x 7 block font for the label, '#' for ink and row 0 at the top. Narrow glyphs are narrow strings. */
const FONT = {
  ' ': ['...', '...', '...', '...', '...', '...', '...'],
  '.': ['..', '..', '..', '..', '..', '##', '##'],
  '-': ['...', '...', '...', '###', '...', '...', '...'],
  ':': ['..', '##', '##', '..', '##', '##', '..'],
  '°': ['###', '#.#', '###', '...', '...', '...', '...'],
  '×': ['.....', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '.....'],
  ',': ['..', '..', '..', '..', '##', '.#', '#.'],
  "'": ['#', '#', '.', '.', '.', '.', '.'],
  '’': ['#', '#', '.', '.', '.', '.', '.'],
  '!': ['#', '#', '#', '#', '#', '.', '#'],
  '?': ['.###.', '#...#', '....#', '...#.', '..#..', '.....', '..#..'],
  '&': ['.##..', '#..#.', '#.#..', '.#...', '#.#.#', '#..#.', '.##.#'],
  '/': ['....#', '....#', '...#.', '..#..', '.#...', '#....', '#....'],
  '(': ['.#', '#.', '#.', '#.', '#.', '#.', '.#'],
  ')': ['#.', '.#', '.#', '.#', '.#', '.#', '#.'],
  '+': ['.....', '..#..', '..#..', '#####', '..#..', '..#..', '.....'],
  '#': ['.#.#.', '.#.#.', '#####', '.#.#.', '#####', '.#.#.', '.#.#.'],
  0: ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  1: ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  2: ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  3: ['#####', '...#.', '..#..', '...#.', '....#', '#...#', '.###.'],
  4: ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  5: ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  6: ['..##.', '.#...', '#....', '####.', '#...#', '#...#', '.###.'],
  7: ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  8: ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  9: ['.###.', '#...#', '#...#', '.####', '....#', '...#.', '.##..'],
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.####'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['###', '.#.', '.#.', '.#.', '.#.', '.#.', '###'],
  J: ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '#.#.#', '.#.#.'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
};

/** How deep the letters are cut into the underside, and the least model left over them (mm). */
export const LABEL_DEPTH_MM = 0.6;
export const LABEL_ROOF_MM = 0.6;
/** The size of one font pixel on the model (mm): under the least, the strokes are too fine to print. */
const LABEL_MAX_PX = 1;
const LABEL_MIN_PX = 0.5;

/** How much of their own text a label takes: lines, and characters a line. */
export const LABEL_TEXT_LINES = 3;
export const LABEL_TEXT_CHARS = 30;

/** Text typed for a label as its lines: upper case, blank lines dropped, cut to LABEL_TEXT_LINES of LABEL_TEXT_CHARS. */
export function customLines(text = '') {
  return text.split(/\r?\n/).map((l) => l.trim().replace(/\s+/g, ' ').toUpperCase().slice(0, LABEL_TEXT_CHARS))
    .filter(Boolean).slice(0, LABEL_TEXT_LINES);
}

/** The characters in text the label's font doesn't have, once each: they print as spaces. */
export function unprintable(text = '') {
  return [...new Set([...text.toUpperCase()].filter((ch) => !FONT[ch] && !/\s/.test(ch)))];
}

/**
 * What the label under a print says: set.labelText's lines (customLines),
 * then the marks' key (set.keyLines, "1 NAME" each, from keyLines), then
 * with set.label the centre, the ground covered, and the height stretch,
 * with the depth stretch when the sea floor has its own (or, on a population
 * print, how high its peak stands and what it is worth: density.densityLabel, or the fixed scale). wrap is the line
 * the coordinates are on, or null without them.
 */
export function labelLines(centre, set, piece = null) {
  const own = [...(piece ? [pieceLine(piece, set)] : []), ...customLines(set.labelText), ...(set.keyLines || [])];
  return { lines: [...own, ...(set.label ? infoLines(centre, set) : [])], wrap: set.label ? own.length : null };
}

/** Where a piece goes in its set, for its label: "A2 OF 3 × 2". */
export function pieceLine(piece, { cols = 1, rows = 1 }) {
  return `${piece} OF ${cols} × ${rows}`;
}

function infoLines(centre, set) {
  const deg = (v, pos, neg) => `${Math.abs(v).toFixed(4)}°${v >= 0 ? pos : neg}`;
  const shape = set.shape || 'square';
  if (isProjected(set.sideKm)) set = { ...set, sideKm: +set.sideKm.toFixed(2) }; // a size typed in miles
  const ground = shape === 'square' ? `${set.sideKm} × ${+((set.sideKm * (set.rows ?? 1)) / (set.cols ?? 1)).toFixed(2)} KM`
    : shape === 'rectangle' ? `${set.sideKm} × ${+(set.sideKm / set.aspect).toFixed(2)} KM`
      : `${set.sideKm} KM ${shape.toUpperCase()}`;
  const lines = [`${deg(centre.lat, 'N', 'S')} ${deg(centre.lon, 'E', 'W')}`, ground,
    set.surface !== 'population' ? `VERTICAL ×${set.exaggeration}`
      : set.fixedDensity ? `${DENSITY_FIXED_MM} MM: ${set.fixedDensity.toLocaleString('en-US')} PEOPLE/KM2`
      : `${+(set.peakMm ?? set.tallMm).toFixed(1)} MM: ${Number((set.peakDensity || 0).toPrecision(2)).toLocaleString('en-US')} PEOPLE/KM2`];
  // a line of its own, as beside the number it is too long for an 80 mm model
  if (set.surface === 'population' && set.fixedDensity) lines.push(`${set.densityScale.toUpperCase()} SCALE`);
  if (set.seaFloorM > 0 && set.depthStretch !== set.exaggeration) lines.push(`DEPTH ×${set.depthStretch}`);
  if (set.bearing) lines.push(`TOP FACES ${((set.bearing % 360) + 360) % 360}°`);
  return lines;
}

/**
 * Lines of text as an ink grid (row 0 at the top), each line centred with two
 * font pixels between lines, at two cells to the font pixel. Two pixels of a
 * diagonal meet only at a corner, which would pinch the solid to an edge; at
 * two cells a pixel, a cell either side of the corner bridges them evenly.
 */
export function textInk(lines) {
  const glyphs = lines.map((s) => [...s.toUpperCase()].map((ch) => FONT[ch] || FONT[' ']));
  const widths = glyphs.map((g) => g.reduce((w, rows) => w + rows[0].length, 0) + g.length - 1);
  const fw = Math.max(...widths), fh = lines.length * 9 - 2;
  const font = Array.from({ length: fh }, () => new Uint8Array(fw));
  glyphs.forEach((line, l) => {
    let x = Math.floor((fw - widths[l]) / 2);
    for (const rows of line) {
      rows.forEach((row, r) => { for (let c = 0; c < row.length; c++) if (row[c] === '#') font[l * 9 + r][x + c] = 1; });
      x += rows[0].length + 1;
    }
  });
  const w = fw * 2, h = fh * 2;
  const ink = Array.from({ length: h }, (_, r) => Uint8Array.from({ length: w }, (_, c) => font[r >> 1][c >> 1]));
  for (let r = 0; r < fh - 1; r++) {
    for (let c = 0; c < fw - 1; c++) {
      const a = font[r][c], b = font[r][c + 1], d = font[r + 1][c], e = font[r + 1][c + 1];
      const R = 2 * r + 1, C = 2 * c + 1; // the cell up and left of the corner they share
      if (a && e && !b && !d) { ink[R][C + 1] = 1; ink[R + 1][C] = 1; }
      else if (b && d && !a && !e) { ink[R][C] = 1; ink[R + 1][C + 1] = 1; }
    }
  }
  return { ink, w, h };
}

/** How big the north arrow is, in font pixels: about two lines of text. */
const ARROW_PX = 14;

/**
 * An arrow on an ink grid size cells square (row 0 at the top), pointing deg
 * degrees clockwise from up: a shaft and a head. Cells meeting only at a
 * corner are bridged with a third, as the font's are.
 */
export function arrowInk(deg, size) {
  const dx = Math.sin(deg * RAD), dy = -Math.cos(deg * RAD), c = size / 2;
  const ink = Array.from({ length: size }, (_, r) => Uint8Array.from({ length: size }, (_, col) => {
    const px = col + 0.5 - c, py = r + 0.5 - c;
    const along = (px * dx + py * dy) / size, across = Math.abs(px * dy - py * dx) / size;
    const shaft = along >= -0.46 && along <= 0.12 && across <= 0.075;
    const head = along >= 0.08 && along <= 0.48 && across <= 0.27 * ((0.48 - along) / 0.4);
    return shaft || head ? 1 : 0;
  }));
  for (let changed = true; changed;) {
    changed = false;
    for (let r = 0; r < size - 1; r++) {
      for (let col = 0; col < size - 1; col++) {
        const a = ink[r][col], b = ink[r][col + 1], d = ink[r + 1][col], e = ink[r + 1][col + 1];
        if ((a && e && !b && !d) || (b && d && !a && !e)) { ink[r][a ? col + 1 : col] = 1; changed = true; }
      }
    }
  }
  return ink;
}

/**
 * The label's ink: its lines (textInk), and with north given, an arrow
 * pointing north and an N above them. north is the bearing the print's top
 * faces; the ink reads as the label does from underneath, so the arrow leans
 * north degrees clockwise.
 */
export function labelInk(lines, north = null) {
  const text = textInk(lines);
  if (north == null) return text;
  const size = ARROW_PX * 2, gap = 8;
  const arrow = arrowInk(north, size);
  const letter = textInk(['N']);
  const topW = size + gap + letter.w;
  const w = Math.max(text.w, topW), h = size + gap + text.h;
  const ink = Array.from({ length: h }, () => new Uint8Array(w));
  const ax = Math.floor((w - topW) / 2), tx = Math.floor((w - text.w) / 2);
  arrow.forEach((row, r) => row.forEach((v, col) => { if (v) ink[r][ax + col] = 1; }));
  const ly = Math.floor((size - letter.h) / 2);
  letter.ink.forEach((row, r) => row.forEach((v, col) => { if (v) ink[ly + r][ax + size + gap + col] = 1; }));
  text.ink.forEach((row, r) => row.forEach((v, col) => { if (v) ink[size + gap + r][tx + col] = 1; }));
  return { ink, w, h };
}

/**
 * The label to cut into the underside of an n x n print widthMm across: the
 * lines in the font, as large as fits (the coordinates go on two lines when
 * that makes them larger), centred and mirrored so they read when the print
 * is turned over, the model's top still at the top. With north (the bearing
 * the top faces), an arrow above them points north. wrap is the line
 * with the coordinates on it, or null to keep every line whole. notch (from
 * balanceNotch) is a hole the label keeps clear of: the label moves off the
 * middle, above, below or to one side of it, where it is largest. Returns { lines, pxMm,
 * depthMm, cellMm, ink, w, h, mid, midY }: the ink grid with a millimetre or
 * so of bare bed around it, cellMm to a cell, centred on mid, midY; or { why }
 * when the label can't be cut. With stamp set (Invert), the label is cut for a
 * mesh that mirrorTris turns over left to right afterwards: the ink is laid
 * down unmirrored, its arrow leaning the other way, so after the mirror it
 * reads from the back as a normal print's label does (see stampHeights).
 */
export function bottomLabel(lines, zMm, n, widthMm, shape = null, north = null, wrap = 0, notch = null, stamp = false) {
  const layouts = wrap == null ? [lines] : [lines, [...lines.slice(0, wrap), ...lines[wrap].split(' '), ...lines.slice(wrap + 1)]];
  const middle = shape ? shape.centre : [widthMm / 2, widthMm / 2];
  const padOf = (pxMm) => Math.ceil(2 / pxMm); // a millimetre or so of cells
  // Where the box goes: the middle, or beside the notch. The box and a millimetre round it must clear the outline and the notch.
  const place = (text, pxMm) => {
    const pad = padOf(pxMm);
    const hw = ((text.w + 2 * pad) / 2) * (pxMm / 2) + 1, hh = ((text.h + 2 * pad) / 2) * (pxMm / 2) + 1;
    const spots = !notch ? [middle] : [middle, ...[
      [middle[0], notch.y - notch.r - hh], [middle[0], notch.y + notch.r + hh],
      [notch.x - notch.r - hw, middle[1]], [notch.x + notch.r + hw, middle[1]],
    ].sort((a, b) => Math.hypot(a[0] - middle[0], a[1] - middle[1]) - Math.hypot(b[0] - middle[0], b[1] - middle[1]))];
    return spots.find(([x, y]) => {
      if (notch && Math.hypot(Math.max(0, Math.abs(notch.x - x) - hw), Math.max(0, Math.abs(notch.y - y) - hh)) < notch.r - 1e-9) return false;
      if (!shape) return x - hw >= 0 && x + hw <= widthMm && y - hh >= 0 && y + hh <= widthMm;
      const corners = [[x - hw, y - hh], [x + hw, y - hh], [x + hw, y + hh], [x - hw, y + hh]];
      return corners.every((p) => inRing(p, shape.ring)) && !shape.ring.some(([px, py]) => Math.abs(px - x) < hw && Math.abs(py - y) < hh);
    });
  };
  let best = null;
  for (const l of layouts) {
    const text = stamp ? mirrorInk(labelInk(l, north == null ? null : -north)) : labelInk(l, north);
    let pxMm = Math.min(LABEL_MAX_PX, (widthMm * 0.85) / (text.w / 2), (widthMm * 0.6) / (text.h / 2)), spot;
    while (pxMm >= LABEL_MIN_PX && !(spot = place(text, pxMm))) pxMm *= 0.97;
    if (!best || pxMm > best.pxMm) best = { lines: l, text, pxMm, spot };
  }
  const { text, pxMm, spot } = best;
  if (pxMm < LABEL_MIN_PX) return { why: `a ${widthMm} mm ${shape ? 'shape' : 'model'} is too small for letters that print${notch ? ' beside the balance notch' : ''}` };
  const [mid, midY] = spot;
  const cellMm = pxMm / 2;
  const pad = padOf(pxMm);
  const w = text.w + 2 * pad, h = text.h + 2 * pad;
  const ink = Array.from({ length: h }, (_, r) => Uint8Array.from({ length: w }, (_, c) => text.ink[r - pad]?.[c - pad] || 0));
  // the thinnest model over the label, a grid point either side of it
  const x0 = mid - (w / 2) * cellMm, x1 = mid + (w / 2) * cellMm, y0 = midY - (h / 2) * cellMm, y1 = midY + (h / 2) * cellMm;
  const step = widthMm / (n - 1);
  let low = Infinity;
  for (let i = Math.max(0, Math.floor(x0 / step) - 1); i <= Math.min(n - 1, Math.ceil(x1 / step) + 1); i++) {
    for (let j = Math.max(0, Math.floor(n - 1 - y1 / step) - 1); j <= Math.min(n - 1, Math.ceil(n - 1 - y0 / step) + 1); j++) {
      low = Math.min(low, zMm[j * n + i]);
    }
  }
  const depthMm = Math.min(LABEL_DEPTH_MM, low - LABEL_ROOF_MM);
  if (depthMm < 0.3) return { why: `the model is only ${low.toFixed(1)} mm thick over it` };
  return { lines: best.lines, pxMm, depthMm, cellMm, ink, w, h, mid, midY };
}

/** An ink grid ({ ink, w, h }) flipped left to right. */
export function mirrorInk({ ink, w, h }) {
  return { ink: ink.map((row) => Uint8Array.from(row).reverse()), w, h };
}

/**
 * The bottom of a print with a label cut up into it, as triangles. perim is
 * the bottom edge of the walls at z = 0, counter-clockwise from the south-west
 * corner, n - 1 points a side. The label's box is a grid of cells, each on the
 * bed or, under ink, the ceiling of a pocket depthMm up, with a wall wherever
 * the two meet; the strip between the box and the edge is fanned from the
 * corners. Every point on a straight edge is kept, so every edge is matched.
 */
function labelledBottom(label, perim, n) {
  const tris = [];
  const sides = labelSides(label);
  for (let s = 0; s < 4; s++) {
    const edge = Array.from({ length: n }, (_, k) => perim[(s * (n - 1) + k) % perim.length]);
    const box = sides[s];
    for (let k = 0; k < n - 1; k++) tris.push(box[0], edge[k + 1], edge[k]);
    for (let k = 0; k < box.length - 1; k++) tris.push(edge[n - 1], box[k], box[k + 1]);
  }
  return tris.concat(labelCells(label));
}

/** A label grid's corner (gx, gy), counted from its top left as it reads from underneath: mirrored. */
const labelPoint = ({ w, h, cellMm, mid, midY = mid }) => (gx, gy, z = 0) => [mid + (w / 2 - gx) * cellMm, midY + (h / 2 - gy) * cellMm, z];

/** The label box's four sides on the bed, south, east, north, west, counter-clockwise, every grid point kept. */
function labelSides(label) {
  const { w, h } = label;
  const P = labelPoint(label);
  return [
    Array.from({ length: w + 1 }, (_, k) => P(w - k, h)), // south, west to east
    Array.from({ length: h + 1 }, (_, k) => P(0, h - k)), // east, south to north
    Array.from({ length: w + 1 }, (_, k) => P(k, 0)), // north, east to west
    Array.from({ length: h + 1 }, (_, k) => P(w, k)), // west, north to south
  ];
}

/** The label box's cells as triangles: bed, or the ceilings of the letters' pockets, and the pockets' walls. */
function labelCells(label) {
  const { ink, w, h, depthMm } = label;
  const P = labelPoint(label);
  const tris = [];
  const wall = (p, q) => { // facing right of p to q, into the pocket
    const p0 = [p[0], p[1], 0], q0 = [q[0], q[1], 0], pd = [p[0], p[1], depthMm], qd = [q[0], q[1], depthMm];
    tris.push(p0, q0, qd, p0, qd, pd);
  };
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const z = ink[r][c] ? depthMm : 0;
      const ne = P(c, r, z), nw = P(c + 1, r, z), sw = P(c + 1, r + 1, z), se = P(c, r + 1, z);
      tris.push(sw, nw, ne, sw, ne, se); // facing down
      if (!ink[r][c]) continue;
      if (!ink[r - 1][c]) wall(nw, ne);
      if (!ink[r + 1][c]) wall(se, sw);
      if (!ink[r][c - 1]) wall(ne, se);
      if (!ink[r][c + 1]) wall(sw, nw);
    }
  }
  return tris;
}

// ---------- balance ----------
// A cone cut up into the underside at the centre of mass, to balance the
// print on a pencil point. It balances steadily when the cone's tip is above
// the centre of mass, so the print hangs from it, and it is cut as deep as
// the ground over it allows, up to NOTCH_ABOVE_MM over.

/** The notch's walls lean NOTCH_HALF_ANGLE degrees from upright: steep enough to print without support, wider than a sharpened pencil. */
export const NOTCH_HALF_ANGLE = 30;
/** The least model left over the notch, the most and least it is cut, and how far over the centre of mass its tip aims (mm). */
export const NOTCH_ROOF_MM = 1.2;
export const NOTCH_MAX_MM = 12;
export const NOTCH_MIN_MM = 2;
export const NOTCH_ABOVE_MM = 2;
/** How thick a slicer makes the walls and skins (mm), all printed solid round the infill. */
export const SHELL_MM = 1;
/** Infill shares to choose from, in percent: the slicer's, since the skins weigh more than the infill. */
export const INFILL_STOPS = [5, 10, 15, 20, 25, 40, 100];
export const INFILL_PERCENT = 15;
const NOTCH_SIDES = 48;

/**
 * The volume and surface of a closed solid, from its triangles (three points
 * each), as sums: volume and its moments vx, vy, vz, and area and its
 * moments ax, ay, az. Triangles on the bed (z = 0) add no volume, so a
 * flat bottom may be left out of parts and its area added after (withBottom).
 * parts is a list of triangle lists; map, when given, moves each point first.
 */
export function massMoments(parts, map = null) {
  const m = { volume: 0, vx: 0, vy: 0, vz: 0, area: 0, ax: 0, ay: 0, az: 0 };
  for (const tris of parts) {
    for (let t = 0; t < tris.length; t += 3) {
      const [a, b, c] = map ? [map(tris[t]), map(tris[t + 1]), map(tris[t + 2])] : [tris[t], tris[t + 1], tris[t + 2]];
      const sx = a[0] + b[0] + c[0], sy = a[1] + b[1] + c[1], sz = a[2] + b[2] + c[2];
      // the tetrahedron from the origin, signed
      const v = (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
      m.volume += v; m.vx += (v * sx) / 4; m.vy += (v * sy) / 4; m.vz += (v * sz) / 4;
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], wx = c[0] - a[0], wy = c[1] - a[1], wz = c[2] - a[2];
      const area = Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 2;
      m.area += area; m.ax += (area * sx) / 3; m.ay += (area * sy) / 3; m.az += (area * sz) / 3;
    }
  }
  return m;
}

/** moments (massMoments) with a flat bottom on the bed added: area mm² centred on x, y. */
export function withBottom(moments, area, x, y) {
  return { ...moments, area: moments.area + area, ax: moments.ax + area * x, ay: moments.ay + area * y };
}

/**
 * Where a print's weight centres, { x, y, z } in model mm, from its moments
 * (massMoments, bottom included): a shell shellMm thick all round printed
 * solid, and the rest at infill (0 to 1). At 1 it is the centre of volume.
 */
export function centreOfMass(moments, infill = 1, shellMm = SHELL_MM) {
  const { volume, vx, vy, vz, area, ax, ay, az } = moments;
  const shell = Math.min(volume, shellMm * area), k = shell / area; // a thin print is all shell
  const mass = shell + infill * (volume - shell);
  const at = (v, a) => (k * a + infill * (v - k * a)) / mass;
  return { x: at(vx, ax), y: at(vy, ay), z: at(vz, az) };
}

/**
 * The notch to balance a print on, under mass (centreOfMass): a cone up into
 * the bottom at mass.x, mass.y, its tip NOTCH_ABOVE_MM over mass.z or as
 * high as leaves NOTCH_ROOF_MM of model over every point of it, up to
 * NOTCH_MAX_MM. zMm is the n x n top in mm (row 0 north); bins (each
 * { ring, floorMm }) thin the model over them to their floors. ring is a
 * shape's outline, or null for the whole square; the notch keeps a
 * millimetre inside it. Returns { x, y, r, depthMm, massZ, aboveMm },
 * aboveMm negative when the tip is under the centre of mass, or { why }.
 */
export function balanceNotch(mass, zMm, n, widthMm, { ring = null, bins = [] } = {}) {
  const step = widthMm / (n - 1), m = n - 1, slope = Math.tan(NOTCH_HALF_ANGLE * RAD);
  const { x, y } = mass;
  const inside = (r) => (ring ? inRing([x, y], ring) && distanceToRing([x, y], ring) >= r + 1
    : x - r - 1 >= 0 && x + r + 1 <= widthMm && y - r - 1 >= 0 && y + r + 1 <= widthMm);
  if (!inside(0)) return { why: 'its centre of mass is off the print' };
  // the grid points near enough to be over the deepest notch, with the model's top over each
  const reach = NOTCH_MAX_MM * slope + step, near = [];
  for (let j = Math.max(0, Math.floor(m - (y + reach) / step)); j <= Math.min(m, Math.ceil(m - (y - reach) / step)); j++) {
    for (let i = Math.max(0, Math.floor((x - reach) / step)); i <= Math.min(m, Math.ceil((x + reach) / step)); i++) {
      const p = [i * step, (m - j) * step], d = Math.hypot(p[0] - x, p[1] - y);
      if (d > reach) continue;
      let top = zMm[j * n + i];
      for (const b of bins) if (b.floorMm < top && inRing(p, b.ring)) top = b.floorMm;
      near.push([d, top]);
    }
  }
  // a grid point a step beyond the rim counts too, since the ground between grid points slopes from them
  const fits = (h) => inside(h * slope) && near.every(([d, top]) => d > h * slope + step || top - Math.max(0, h - d / slope) >= NOTCH_ROOF_MM);
  let h = Math.min(NOTCH_MAX_MM, Math.round((mass.z + NOTCH_ABOVE_MM) * 10) / 10);
  while (h >= NOTCH_MIN_MM && !fits(h)) h = Math.round((h - 0.1) * 10) / 10;
  if (h < NOTCH_MIN_MM) {
    if (!inside(NOTCH_MIN_MM * slope)) return { why: 'its centre of mass is too near the edge' };
    const thin = Math.min(...near.filter(([d]) => d <= NOTCH_MIN_MM * slope + step).map(([, top]) => top));
    return { why: `the model is only ${thin.toFixed(1)} mm thick over its centre of mass` };
  }
  return { x, y, r: h * slope, depthMm: h, massZ: mass.z, aboveMm: h - mass.z };
}

/** The notch's rim on the bed, counter-clockwise from above. */
function notchRim({ x, y, r }) {
  return Array.from({ length: NOTCH_SIDES }, (_, k) => [x + r * Math.cos((2 * Math.PI * k) / NOTCH_SIDES), y + r * Math.sin((2 * Math.PI * k) / NOTCH_SIDES), 0]);
}

/** The notch's cone from its rim (notchRim) up to its tip, facing down into it. */
function notchCone(rim, { x, y, depthMm }) {
  const tip = [x, y, depthMm], tris = [];
  for (let k = 0; k < rim.length; k++) tris.push(rim[(k + 1) % rim.length], rim[k], tip);
  return tris;
}

/**
 * The bottom of a print with holes for a label's box and a notch, as
 * triangles facing down: the bed from outline (on the bed, counter-clockwise,
 * every point kept) in to them, then the label's cells and the notch's cone.
 */
function holedBottom(outline, label, notch) {
  const rim = notch ? notchRim(notch) : null;
  const holes = [...(label ? [labelSides(label).flatMap((s) => s.slice(0, -1))] : []), ...(rim ? [rim] : [])];
  const bed = triangulate([outline, ...holes]);
  const tris = [];
  for (let t = 0; t < bed.length; t += 3) tris.push(bed[t], bed[t + 2], bed[t + 1]);
  if (label) for (const p of labelCells(label)) tris.push(p);
  if (rim) for (const p of notchCone(rim, notch)) tris.push(p);
  return tris;
}

/**
 * A point of a widthMm square print moved so the square's corners are rounded
 * to radius rMm. Only the rMm x rMm box at each corner moves: each point there
 * slides toward the arc's centre, along its ray, so the box's square outline
 * lands on the arc and its inner sides stay put. One smooth map for every
 * point, so a closed mesh stays closed, walls stay upright, and the ground
 * within a corner is squeezed by at most 0.41 rMm.
 */
export function roundCorner(p, widthMm, rMm, corners = null) {
  const cx = p[0] < rMm ? rMm : p[0] > widthMm - rMm ? widthMm - rMm : null;
  const cy = p[1] < rMm ? rMm : p[1] > widthMm - rMm ? widthMm - rMm : null;
  if (cx == null || cy == null) return p;
  if (corners && !corners[cy === rMm ? (cx === rMm ? 0 : 1) : (cx === rMm ? 3 : 2)]) return p;
  const dx = p[0] - cx, dy = p[1] - cy;
  const len = Math.hypot(dx, dy);
  if (!len) return p;
  const k = Math.max(Math.abs(dx), Math.abs(dy)) / len;
  return [cx + dx * k, cy + dy * k, p[2]];
}

/**
 * A closed, printable binary STL of an n x n height grid (row 0 north): the
 * terrain on top, four walls down to z = 0, and a bottom fanned from its centre.
 * Every edge is shared by exactly two triangles, so slicers take it as solid.
 * extra is more triangles (three points each) to write after the terrain's,
 * such as buildingTriangles. label (from bottomLabel) cuts its letters up
 * into the bottom. cornerMm rounds the corners (roundCorner), so they are
 * slower to lift off the bed; corners (south-west, south-east, north-east,
 * north-west, true to round) limits it to some, the outside corners of a set
 * of pieces. cells (from binCells), when given, marks the grid cells that
 * print, (n - 1)² of them row by row; the rest are left open for extra to
 * fill, as binTriangles does round a bin. label may instead be a function
 * of the solid's massMoments (bottom included) that returns { label, notch }:
 * the label, and a notch (balanceNotch) cut up into the bottom.
 */
export function terrainStl(zMm, n, widthMm, extra = [], label = null, cornerMm = 0, corners = null, cells = null) {
  const step = widthMm / (n - 1);
  const X = (i) => i * step;
  const Y = (j) => (n - 1 - j) * step; // north is +y
  const Z = (i, j) => zMm[j * n + i];
  const tris = [];
  const tri = (a, b, c) => tris.push(a, b, c);
  // top, counter-clockwise seen from above
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      if (cells && !cells[j * (n - 1) + i]) continue;
      const a = [X(i), Y(j), Z(i, j)], b = [X(i + 1), Y(j), Z(i + 1, j)];
      const c = [X(i), Y(j + 1), Z(i, j + 1)], d = [X(i + 1), Y(j + 1), Z(i + 1, j + 1)];
      tri(a, c, b);
      tri(b, c, d);
    }
  }
  // the perimeter, walked counter-clockwise from above: south edge west to east, east edge, north edge, west edge
  const ring = [];
  for (let i = 0; i < n - 1; i++) ring.push([i, n - 1]);
  for (let j = n - 1; j > 0; j--) ring.push([n - 1, j]);
  for (let i = n - 1; i > 0; i--) ring.push([i, 0]);
  for (let j = 0; j < n - 1; j++) ring.push([0, j]);
  const centre = [widthMm / 2, widthMm / 2, 0];
  for (let k = 0; k < ring.length; k++) {
    const [i0, j0] = ring[k];
    const [i1, j1] = ring[(k + 1) % ring.length];
    const top0 = [X(i0), Y(j0), Z(i0, j0)], top1 = [X(i1), Y(j1), Z(i1, j1)];
    const bot0 = [X(i0), Y(j0), 0], bot1 = [X(i1), Y(j1), 0];
    tri(bot0, bot1, top1); // wall, facing outward
    tri(bot0, top1, top0);
  }
  const r = Math.min(cornerMm, widthMm / 2);
  let notch = null;
  if (typeof label === 'function') {
    const moments = massMoments([tris, extra], r > 0 ? (p) => roundCorner(p, widthMm, r, corners) : null);
    ({ label = null, notch = null } = label(withBottom(moments, widthMm * widthMm, widthMm / 2, widthMm / 2)));
  }
  const perim = ring.map(([i, j]) => [X(i), Y(j), 0]);
  if (notch) for (const p of holedBottom(perim, label, notch)) tris.push(p);
  else if (label) for (const p of labelledBottom(label, perim, n)) tris.push(p);
  else for (let k = 0; k < perim.length; k++) tri(centre, perim[(k + 1) % perim.length], perim[k]); // bottom, facing down
  for (const p of extra) tris.push(p);
  if (r > 0) for (let k = 0; k < tris.length; k++) tris[k] = roundCorner(tris[k], widthMm, r, corners);
  return writeStl(tris);
}

/** Triangles (three points each) as a binary STL, each with its normal. */
export function writeStl(tris) {
  const count = tris.length / 3;
  const buf = new ArrayBuffer(84 + count * 50);
  const view = new DataView(buf);
  const header = 'Reach terrain STL';
  for (let k = 0; k < header.length; k++) view.setUint8(k, header.charCodeAt(k));
  view.setUint32(80, count, true);
  let o = 84;
  for (let t = 0; t < count; t++) {
    const [a, b, c] = [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const nx = u[1] * v[2] - u[2] * v[1], ny = u[2] * v[0] - u[0] * v[2], nz = u[0] * v[1] - u[1] * v[0];
    const len = Math.hypot(nx, ny, nz) || 1;
    for (const val of [nx / len, ny / len, nz / len, ...a, ...b, ...c]) { view.setFloat32(o, val, true); o += 4; }
    o += 2; // attribute byte count
  }
  return buf;
}

/** Reads a binary STL back into triangles, for tests and the preview. */
export function readStl(buf) {
  const view = new DataView(buf);
  const count = view.getUint32(80, true);
  const tris = [];
  for (let t = 0, o = 84; t < count; t++, o += 50) {
    const f = (k) => view.getFloat32(o + k * 4, true);
    tris.push({ normal: [f(0), f(1), f(2)], v: [[f(3), f(4), f(5)], [f(6), f(7), f(8)], [f(9), f(10), f(11)]] });
  }
  return tris;
}

// ---------- stamp (Invert) ----------
// A print pressed into snow or sand leaves its own negative: where the model
// stands high it pushes deep, so the mountains come out as pits. And the
// impression is the model's face seen from the other side, so east and west
// swap. A stamp undoes both, and both are needed:
//  - height inverted (stampHeights): the stamp's face is ceilMm minus the
//    print's, so a peak is a pit in the stamp and stands up in the snow;
//  - mirrored left to right (mirrorTris): turning the stamp over to press it
//    swaps east and west, and the mirror puts them back.
// Inverting alone reads mirror-imaged; mirroring alone leaves a negative.
// Inverting the heights also turns the slab over in effect, so the stamp is
// printed face up with its flat back on the bed: that back is the side to
// hold or glue a handle on, and it keeps the label, which reads from the back
// with the terrain under it the right way round (bottomLabel's stamp).
// Turned over and pressed, the stamp's face at x is the print's at x, so the
// impression is the print's top: raised roads and marks come out raised, sunk
// ones sunk, numbers read the right way round.

/**
 * A print's millimetre grid inverted for a stamp: ceilMm - z at each point,
 * so the highest ground (plus anything raised on it, in ceilMm) is the
 * thinnest part of the stamp and the lowest the thickest. ceilMm comes from
 * stampCeilMm, the same for every piece of a set so their faces meet.
 */
export function stampHeights(mm, ceilMm) {
  return mm.map((z) => ceilMm - z);
}

/**
 * The ceiling a stamp's face is measured down from: the highest point of the
 * print (highMm, the whole set's), what stands raised over it (raiseMm, from
 * stampRaiseMm) and a base of baseMm, so the thinnest part of the stamp,
 * under the highest peak or raised road, is baseMm thick, as the lowest
 * point of a print is.
 */
export function stampCeilMm({ highMm, raiseMm = 0, baseMm }) {
  return highMm + Math.max(0, raiseMm) + baseMm;
}

/**
 * The most anything raised stands over the ground on a print with set's
 * settings (mm): raised road classes (when hasRoads), raised borders (when
 * hasBorders), raised water kinds
 * (when hasWater) and raised water of your own, tracks, marks and their
 * numbers, the shoreline ridge, and buildingMm, how far the tallest building
 * stands over the highest ground. The stamp is cut that much deeper.
 * Raised water stands its level over the lowest water near it (carveWater,
 * carveRivers), so never more than that over the highest ground.
 */
export function stampRaiseMm(set, { hasRoads = false, hasBorders = false, hasWater = false, buildingMm = 0, numbered = false } = {}) {
  const ups = [0, buildingMm];
  if (hasRoads) ups.push(...Object.values(set.roadMm || {}));
  if (hasBorders) ups.push(...Object.values(set.borderMm || {}));
  if (hasWater) ups.push(...Object.values(set.waterMm || {}));
  for (const w of set.waters || []) ups.push(w.levelMm);
  for (const t of set.tracks || []) ups.push(t.levelMm);
  for (const m of set.marks || []) if (!MARKERS[m.marker]?.hole) ups.push(m.levelMm);
  if (numbered) ups.push(MARK_NUMBER_MM);
  if (set.shoreRidge) ups.push(set.shoreMm);
  return Math.max(...ups.filter(Number.isFinite));
}

/**
 * The lowest of several grids at each point: the cuts made into a stamp, each
 * measured from the same uncut grid, together. Where a groove crosses a pit
 * the deeper wins, rather than one cut measured from the floor of another.
 */
export function lowestOf(grids) {
  const out = grids[0].slice();
  for (const g of grids.slice(1)) for (let k = 0; k < out.length; k++) if (g[k] < out[k]) out[k] = g[k];
  return out;
}

/**
 * How thin and how thick a stamp is (mm): the lowest and highest of its
 * pieces' grids, counting only the grid points used marks (shapeCells'), the
 * ones a round or hex shape prints; all of them when used is null. A loop,
 * not a spread, so a fine grid's million points fit.
 */
export function stampSpan(grids, used = null) {
  let thinMm = Infinity, thickMm = -Infinity;
  for (const mm of grids) {
    for (let k = 0; k < mm.length; k++) {
      if (used && !used[k]) continue;
      if (mm[k] < thinMm) thinMm = mm[k];
      if (mm[k] > thickMm) thickMm = mm[k];
    }
  }
  return { thinMm, thickMm };
}

/**
 * Why a bin, or a mark (given), that no piece cut was left out: 'stamp' for
 * a bin or hole mark on a stamp (set.invert), which cuts none, else
 * 'outside', its centre or point off the print.
 */
export function leftOutWhy(set, mark = null) {
  return set.invert && (!mark || isHole(mark)) ? 'stamp' : 'outside';
}

/**
 * Whether a stamp has a raised road or track crossing sunk water, which it
 * cuts as a plain groove rather than a bridge: some road class (when
 * hasRoads) or track raised, and some water kind (when hasWater) or water
 * of your own sunk.
 */
export function stampCrossesWater(set, { hasRoads = false, hasWater = false } = {}) {
  const raised = (hasRoads && Object.values(set.roadMm || {}).some((v) => v > 0)) || (set.tracks || []).some((t) => t.levelMm > 0);
  const sunk = (hasWater && Object.values(set.waterMm || {}).some((v) => v < 0)) || (set.waters || []).some((w) => w.levelMm < 0);
  return raised && sunk;
}

/**
 * Levels with each raised one turned into a sink as deep and the rest left
 * out, by key ({ class: mm }) or as a list: a raised road on a print is a
 * groove of the same depth in its stamp, cut by carveRoads or carveMarks.
 */
export function raisedAsSunk(levels) {
  const flip = (v) => (v > 0 ? -v : 0);
  return Array.isArray(levels) ? levels.map(flip) : Object.fromEntries(Object.entries(levels).map(([k, v]) => [k, flip(v)]));
}

/**
 * Buildings (placeBuildings') cut into an inverted grid as pits: each top,
 * toMm(groundM) plus its height, comes out ceilMm minus it, a flat floor
 * across its footprint. The grid points inside each footprint are cut, so a
 * building narrower than a grid step may take none.
 */
export function carveBuildings(inv, buildings, n, { widthMm, toMm, mmPerMetre, exaggeration, ceilMm, minMm = 0.6 }) {
  const items = buildings.map(({ rings, heightM, groundM }) => ({ rings, floorMm: ceilMm - (toMm(groundM) + heightM * mmPerMetre * exaggeration) }));
  return carveRings(inv, items, n, widthMm, { minMm, edge: false });
}

/**
 * Triangles mirrored left to right across a model widthMm wide (x to
 * widthMm - x), each turned round so it still faces out.
 */
export function mirrorTris(tris, widthMm) {
  const out = new Array(tris.length);
  for (let t = 0; t < tris.length; t += 3) {
    const [a, b, c] = [tris[t], tris[t + 1], tris[t + 2]].map((p) => [widthMm - p[0], p[1], p[2]]);
    out[t] = a; out[t + 1] = c; out[t + 2] = b;
  }
  return out;
}

/** A binary STL mirrored left to right across a model widthMm wide, as mirrorTris does. */
export function mirrorStl(buf, widthMm) {
  return writeStl(mirrorTris(readStl(buf).flatMap((t) => t.v), widthMm));
}

// ---------- print shapes ----------

/** The outlines a print can take. A square keeps the whole grid, and its own mesh (terrainStl). */
export const PRINT_SHAPES = ['square', 'rectangle', 'circle', 'hexagon', 'triangle', 'star'];
/** How far out a star's inner corners sit, as a share of its points' reach: fatter than a drawn star, so the points print. */
const STAR_INNER = 0.5;

/**
 * Corner v of an outline running counter-clockwise from p to q, rounded to
 * radius rMm when it turns left (an outward corner), as the points of the
 * arc. A corner too sharp for the radius gets the largest arc that leaves
 * half of each side. A corner turning right, or rMm of 0, stays a point.
 */
function roundVertex(p, v, q, rMm) {
  const ax = p[0] - v[0], ay = p[1] - v[1], bx = q[0] - v[0], by = q[1] - v[1];
  const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
  if (rMm <= 0 || ax * by - ay * bx >= 0) return [v]; // not a left turn
  const half = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb)))) / 2; // half the corner's angle
  const d = Math.min(rMm / Math.tan(half), la / 2, lb / 2); // from the corner to where the arc meets each side
  const r = d * Math.tan(half);
  const ux = ax / la + bx / lb, uy = ay / la + by / lb, ul = Math.hypot(ux, uy);
  const cx = v[0] + (ux / ul) * (r / Math.sin(half)), cy = v[1] + (uy / ul) * (r / Math.sin(half));
  const from = Math.atan2(v[1] + (ay / la) * d - cy, v[0] + (ax / la) * d - cx);
  const sweep = Math.PI - 2 * half;
  const parts = Math.max(2, Math.ceil(sweep / (Math.PI / 32)));
  return Array.from({ length: parts + 1 }, (_, s) => {
    const a = from + (sweep * s) / parts;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  });
}

/** A ring without a point repeated next to itself (or the last on the first). */
function dedupe(ring) {
  return ring.filter((p, k) => {
    const q = ring[(k + 1) % ring.length];
    return Math.abs(p[0] - q[0]) > 1e-9 || Math.abs(p[1] - q[1]) > 1e-9;
  });
}

/**
 * A print's outline in model millimetres, counter-clockwise, centred in the
 * widthMm square and as wide as it: a rectangle aspect times as wide as it is
 * tall, a hexagon flat on top and bottom, and a triangle and five-pointed star
 * pointing up (the star's points reach a circle widthMm across). cornerMm
 * rounds the outward corners; a circle has none, and a star's inner corners
 * stay sharp. Returns { ring, pieces, centre }: pieces are convex polygons
 * that make up the shape, to cut buildings to, and centre is where its label
 * goes (a triangle's sits a third of the way up).
 */
export function shapeOutline(shape, widthMm, { aspect = 2, cornerMm = 0 } = {}) {
  const c = widthMm / 2;
  const polar = (k, count, r, start = 0) => {
    const a = start + (2 * Math.PI * k) / count;
    return [c + r * Math.cos(a), c + r * Math.sin(a)];
  };
  if (shape === 'circle') {
    const ring = Array.from({ length: 720 }, (_, k) => polar(k, 720, c));
    return { ring, pieces: [ring], centre: [c, c] };
  }
  let corners, centre = [c, c];
  if (shape === 'rectangle') {
    const h = widthMm / aspect;
    corners = [[0, c - h / 2], [widthMm, c - h / 2], [widthMm, c + h / 2], [0, c + h / 2]];
  } else if (shape === 'hexagon') {
    corners = Array.from({ length: 6 }, (_, k) => polar(k, 6, c));
  } else if (shape === 'triangle') {
    const h = (widthMm * Math.sqrt(3)) / 2, y0 = c - h / 2;
    corners = [[0, y0], [widthMm, y0], [c, y0 + h]];
    centre = [c, y0 + h / 3];
  } else if (shape === 'star') {
    corners = Array.from({ length: 10 }, (_, k) => polar(k, 10, k % 2 ? c * STAR_INNER : c, Math.PI / 2));
  } else {
    corners = [[0, 0], [widthMm, 0], [widthMm, widthMm], [0, widthMm]];
  }
  const m = corners.length;
  const arcs = corners.map((v, k) => roundVertex(corners[(k + m - 1) % m], v, corners[(k + 1) % m], cornerMm));
  const ring = dedupe(arcs.flat());
  // A star is five kites, each from the middle out to a point and its two inner corners.
  const pieces = shape !== 'star' ? [ring]
    : arcs.flatMap((arc, k) => (k % 2 ? [] : [dedupe([[c, c], ...arcs[(k + m - 1) % m], ...arc, ...arcs[k + 1]])]));
  return { ring, pieces, centre };
}

/** A ring with every side split evenly into parts no longer than maxLen. */
export function densify(ring, maxLen) {
  const out = [];
  for (let k = 0; k < ring.length; k++) {
    const a = ring[k], b = ring[(k + 1) % ring.length];
    const parts = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / maxLen));
    for (let s = 0; s < parts; s++) out.push([a[0] + ((b[0] - a[0]) * s) / parts, a[1] + ((b[1] - a[1]) * s) / parts]);
  }
  return out;
}

/**
 * How a shape's outline lies on an n x n grid widthMm across (row 0 north).
 * ring is the outline split at every grid step, so the walls follow the
 * ground. cells marks the grid cells that print whole, (n - 1)² of them row
 * by row: inside the outline and at least 0.75 of a step clear of it, with no
 * two meeting only at a corner. used marks the grid points the print reads:
 * the corners of those cells and of every cell the outline crosses.
 */
export function shapeCells(outline, n, widthMm) {
  const step = widthMm / (n - 1), m = n - 1;
  const ring = densify(outline, step);
  const cellOf = (x, y) => [Math.max(0, Math.min(m - 1, Math.floor(x / step))), Math.max(0, Math.min(m - 1, Math.floor(m - y / step)))];
  // Cells within a cell of a point every half step along the outline are too near it: the outline is at least 0.75 of a step from the rest.
  const near = new Uint8Array(m * m);
  for (const [x, y] of densify(ring, step / 2)) {
    const [ci, cj] = cellOf(x, y);
    for (let j = Math.max(0, cj - 1); j <= Math.min(m - 1, cj + 1); j++) {
      for (let i = Math.max(0, ci - 1); i <= Math.min(m - 1, ci + 1); i++) near[j * m + i] = 1;
    }
  }
  // The rest are wholly in or out: test each cell's middle against the outline's crossings of its row.
  const cells = new Uint8Array(m * m);
  for (let j = 0; j < m; j++) {
    const y = (m - j - 0.5) * step;
    const xs = [];
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k], b = ring[(k + 1) % ring.length];
      if ((a[1] > y) !== (b[1] > y)) xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
    }
    xs.sort((p, q) => p - q);
    let crossed = 0;
    for (let i = 0; i < m; i++) {
      const x = (i + 0.5) * step;
      while (crossed < xs.length && xs[crossed] < x) crossed++;
      if (crossed % 2 && !near[j * m + i]) cells[j * m + i] = 1;
    }
  }
  unpinch(cells, m);
  const used = new Uint8Array(n * n);
  const corners = (i, j) => { used[j * n + i] = used[j * n + i + 1] = used[(j + 1) * n + i] = used[(j + 1) * n + i + 1] = 1; };
  for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) if (cells[j * m + i]) corners(i, j);
  for (const [x, y] of ring) corners(...cellOf(x, y));
  return { ring, cells, used, n, widthMm };
}

/** Two cells of an m x m set meeting only at a corner would pinch their outline to a point: one of each such pair goes. */
function unpinch(cells, m) {
  for (let changed = true; changed;) {
    changed = false;
    for (let j = 0; j < m - 1; j++) {
      for (let i = 0; i < m - 1; i++) {
        const a = j * m + i, b = a + 1, c = a + m, d = c + 1;
        if (cells[a] && cells[d] && !cells[b] && !cells[c]) { cells[a] = 0; changed = true; }
        if (cells[b] && cells[c] && !cells[a] && !cells[d]) { cells[b] = 0; changed = true; }
      }
    }
  }
  return cells;
}

/** Height on an n x n grid of zMm (row 0 north) at model point (x, y), bilinear, clamped to the square. */
function gridAt(zMm, n, widthMm, x, y) {
  const step = widthMm / (n - 1);
  const gi = Math.max(0, Math.min(n - 1, x / step)), gj = Math.max(0, Math.min(n - 1, n - 1 - y / step));
  const i0 = Math.min(n - 2, Math.floor(gi)), j0 = Math.min(n - 2, Math.floor(gj));
  const ti = gi - i0, tj = gj - j0, z = (i, j) => zMm[j * n + i];
  return z(i0, j0) * (1 - ti) * (1 - tj) + z(i0 + 1, j0) * ti * (1 - tj) + z(i0, j0 + 1) * (1 - ti) * tj + z(i0 + 1, j0 + 1) * ti * tj;
}

/**
 * Triangles covering a polygon with holes, keeping every point of every ring,
 * so each edge meets its neighbour's. rings[0] is the outline, the rest holes;
 * points are [x, y, z] arrays and come back as the same arrays, three to a
 * triangle, counter-clockwise from above. earcut gets only the rings' corners,
 * and also drops points in line with a bridge to a hole, so a triangle with
 * points on its sides is fanned through them again: from its far corner, or,
 * when more than one side has them, from its middle.
 */
function triangulate(rings) {
  // earcut is given only the corners: the points in line between them come back in the fanning,
  // and long straight runs in a thin strip can otherwise lead it to overlap triangles.
  const pts = rings.flat();
  const flat = [], holes = [], keep = [];
  let start = 0;
  for (const [k, r] of rings.entries()) {
    if (k) holes.push(flat.length / 2);
    r.forEach((p, q) => {
      const a = r[(q + r.length - 1) % r.length], b = r[(q + 1) % r.length];
      const ux = p[0] - a[0], uy = p[1] - a[1], vx = b[0] - p[0], vy = b[1] - p[1];
      if (Math.abs(ux * vy - uy * vx) > 1e-9 * (ux * ux + uy * uy + vx * vx + vy * vy) || ux * vx + uy * vy < 0) {
        flat.push(p[0], p[1]);
        keep.push(start + q);
      }
    });
    // earcut 3.0.1 sizes its point hash from the outline less its first point, so a hole past
    // that point hashes wrongly; the first point again at the end (dropped as a repeat) fixes it.
    if (!k) { flat.push(flat[0], flat[1]); keep.push(keep[0]); }
    start += r.length;
  }
  const idx = earcut(flat, holes).map((v) => keep[v]);
  // The points in buckets, to find the ones on a side quickly.
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const B = 64, bw = (x1 - x0) / B || 1, bh = (y1 - y0) / B || 1;
  const bx = (x) => Math.max(0, Math.min(B - 1, Math.floor((x - x0) / bw))), by = (y) => Math.max(0, Math.min(B - 1, Math.floor((y - y0) / bh)));
  const buckets = Array.from({ length: B * B }, () => []);
  pts.forEach(([x, y], k) => buckets[by(y) * B + bx(x)].push(k));
  // the points lying on the segment from a to b, in order from a
  const between = (a, b) => {
    const [ax, ay] = pts[a], dx = pts[b][0] - ax, dy = pts[b][1] - ay, len2 = dx * dx + dy * dy;
    const on = [];
    for (let j = by(Math.min(ay, pts[b][1])); j <= by(Math.max(ay, pts[b][1])); j++) {
      for (let i = bx(Math.min(ax, pts[b][0])); i <= bx(Math.max(ax, pts[b][0])); i++) {
        for (const k of buckets[j * B + i]) {
          const px = pts[k][0] - ax, py = pts[k][1] - ay, t = (px * dx + py * dy) / len2;
          if (t > 1e-9 && t < 1 - 1e-9 && Math.abs(px * dy - py * dx) <= 1e-9 * len2) on.push([t, k]);
        }
      }
    }
    return on.sort((p, q) => p[0] - q[0]).map(([, k]) => k);
  };
  const out = [];
  for (let t = 0; t < idx.length; t += 3) {
    let [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]];
    const ux = pts[b][0] - pts[a][0], uy = pts[b][1] - pts[a][1], vx = pts[c][0] - pts[a][0], vy = pts[c][1] - pts[a][1];
    const cross = ux * vy - vx * uy;
    // A flat triangle along three points in a line covers nothing: the triangles beside it take its points in.
    if (Math.abs(cross) <= 1e-9 * (ux * ux + uy * uy + vx * vx + vy * vy)) continue;
    if (cross < 0) [b, c] = [c, b];
    const sides = [[a, b], [b, c], [c, a]].map(([p, q]) => [p, ...between(p, q)]);
    const lost = sides.filter((s) => s.length > 1).length;
    if (!lost) { out.push(pts[a], pts[b], pts[c]); continue; }
    if (lost === 1) {
      const k = sides.findIndex((s) => s.length > 1);
      const chain = [...sides[k], [b, c, a][k]], far = pts[[c, a, b][k]];
      for (let s = 0; s < chain.length - 1; s++) out.push(pts[chain[s]], pts[chain[s + 1]], far);
      continue;
    }
    const loop = sides.flat().map((v) => pts[v]);
    const middle = [0, 1, 2].map((k) => (pts[a][k] + pts[b][k] + pts[c][k]) / 3);
    for (let s = 0; s < loop.length; s++) out.push(loop[s], loop[(s + 1) % loop.length], middle);
  }
  // A fan through a long straight side reaches a point far along it: a sliver that skims over the
  // ground and leaves the outline standing up like a thin wall. Flipping joins near points instead.
  return delaunayFlips(out);
}

/**
 * Triangles (point arrays, three to a triangle, counter-clockwise) with every
 * side two of them share flipped to the other diagonal of their quadrilateral
 * while that makes them less thin (Lawson's flips, to a Delaunay
 * triangulation). The points and the outline stay as they were.
 */
function delaunayFlips(tris) {
  const ids = new Map(), pts = [];
  const id = (p) => { if (!ids.has(p)) { ids.set(p, pts.length); pts.push(p); } return ids.get(p); };
  const T = [];
  for (let t = 0; t < tris.length; t += 3) T.push([id(tris[t]), id(tris[t + 1]), id(tris[t + 2])]);
  const N = pts.length, key = (u, v) => (u < v ? u * N + v : v * N + u);
  const sides = new Map(); // side -> the triangles that have it
  const link = (t) => T[t].forEach((u, k) => {
    const s = key(u, T[t][(k + 1) % 3]);
    if (sides.has(s)) sides.get(s).push(t); else sides.set(s, [t]);
  });
  const unlink = (t) => T[t].forEach((u, k) => {
    const list = sides.get(key(u, T[t][(k + 1) % 3]));
    list.splice(list.indexOf(t), 1);
  });
  T.forEach((_, t) => link(t));
  const orient = (a, b, c) => {
    const [ax, ay] = pts[a], [bx, by] = pts[b], [cx, cy] = pts[c];
    const ux = bx - ax, uy = by - ay, vx = cx - ax, vy = cy - ay;
    return ux * vy - uy * vx > 1e-9 * (ux * ux + uy * uy + vx * vx + vy * vy);
  };
  // d inside the circle through a, b and c (counter-clockwise), by more than rounding
  const inCircle = (a, b, c, d) => {
    const [dx, dy] = pts[d];
    const [ax, ay] = [pts[a][0] - dx, pts[a][1] - dy], [bx, by] = [pts[b][0] - dx, pts[b][1] - dy], [cx, cy] = [pts[c][0] - dx, pts[c][1] - dy];
    const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
    const det = a2 * (bx * cy - cx * by) - b2 * (ax * cy - cx * ay) + c2 * (ax * by - bx * ay);
    return det > 1e-9 * (a2 + b2 + c2) ** 2;
  };
  const stack = [...sides.keys()];
  while (stack.length) {
    const ts = sides.get(stack.pop());
    if (!ts || ts.length !== 2) continue; // an outline side, or one flipped away
    const [t1, t2] = ts;
    // t1 is (a, b, p) and t2 (b, a, q), both counter-clockwise
    const k = T[t1].findIndex((u) => !T[t2].includes(u));
    const p = T[t1][k], a = T[t1][(k + 1) % 3], b = T[t1][(k + 2) % 3];
    const q = T[t2].find((u) => u !== a && u !== b);
    if (!inCircle(a, b, p, q) || !orient(a, q, p) || !orient(q, b, p)) continue;
    unlink(t1); unlink(t2);
    T[t1] = [a, q, p]; T[t2] = [q, b, p];
    link(t1); link(t2);
    stack.push(key(a, q), key(q, b), key(b, p), key(p, a));
  }
  return T.flatMap((t) => t.map((v) => pts[v]));
}

/**
 * The outlines of a set of cells on an n x n grid of points, as rings of
 * point indices (j * n + i). An outline round cells runs counter-clockwise
 * (seen with north up), a hole among them clockwise. No two cells may meet
 * only at a corner.
 */
function cellOutlines(cells, n) {
  const m = n - 1;
  const inside = (i, j) => i >= 0 && j >= 0 && i < m && j < m && cells[j * m + i];
  const next = new Map();
  for (let j = 0; j < m; j++) {
    for (let i = 0; i < m; i++) {
      if (!inside(i, j)) continue;
      const nw = j * n + i, ne = nw + 1, sw = nw + n, se = sw + 1;
      if (!inside(i, j + 1)) next.set(sw, se);
      if (!inside(i + 1, j)) next.set(se, ne);
      if (!inside(i, j - 1)) next.set(ne, nw);
      if (!inside(i - 1, j)) next.set(nw, sw);
    }
  }
  const loops = [];
  for (const start of next.keys()) {
    if (!next.has(start)) continue;
    const loop = [];
    for (let k = start; next.has(k);) { loop.push(k); const to = next.get(k); next.delete(k); k = to; }
    loops.push(loop);
  }
  return loops;
}

/**
 * A closed solid of a shaped print as triangles (three points each): the
 * whole cells of the grid (from shapeCells) as in terrainStl, the strip from
 * them to the outline, walls down round the outline and a flat bottom, with
 * label (from bottomLabel) cut up into it and extra added at the end.
 * Returns { tris, top }, top being how many triangles the top surface has:
 * they come first. open (from binCells) is the cells that print when bins
 * leave some open for extra to fill; the outline still follows shape's.
 * label may instead be a function of the solid's massMoments, as in
 * terrainStl, that returns { label, notch }.
 */
export function shapeMesh(zMm, shape, extra = [], label = null, open = null) {
  const { ring, n, widthMm } = shape;
  const cells = open || shape.cells;
  const step = widthMm / (n - 1), m = n - 1;
  const point = (k) => { const i = k % n, j = (k - i) / n; return [i * step, (m - j) * step, zMm[k]]; };
  const tris = [];
  for (let j = 0; j < m; j++) {
    for (let i = 0; i < m; i++) {
      if (!cells[j * m + i]) continue;
      const a = point(j * n + i), b = point(j * n + i + 1), c = point((j + 1) * n + i), d = point((j + 1) * n + i + 1);
      tris.push(a, c, b, b, c, d);
    }
  }
  const edge = ring.map(([x, y]) => [x, y, gridAt(zMm, n, widthMm, x, y)]);
  const loops = cellOutlines(shape.cells, n).map((l) => l.map(point));
  const islands = loops.filter((l) => ringArea2(l) > 0);
  for (const p of triangulate([edge, ...islands])) tris.push(p);
  for (const hole of loops.filter((l) => ringArea2(l) < 0)) for (const p of triangulate([hole])) tris.push(p);
  const top = tris.length / 3;
  for (let k = 0; k < edge.length; k++) {
    const t0 = edge[k], t1 = edge[(k + 1) % edge.length];
    const b0 = [t0[0], t0[1], 0], b1 = [t1[0], t1[1], 0];
    tris.push(b0, b1, t1, b0, t1, t0); // wall, facing outward
  }
  let notch = null;
  if (typeof label === 'function') {
    // the outline's area and centroid; ringArea2 is twice the area
    const area2 = ringArea2(ring);
    let cx = 0, cy = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
      cx += (ring[j][0] + ring[i][0]) * f; cy += (ring[j][1] + ring[i][1]) * f;
    }
    ({ label = null, notch = null } = label(withBottom(massMoments([tris, extra]), area2 / 2, cx / (3 * area2), cy / (3 * area2))));
  }
  for (const p of holedBottom(ring.map(([x, y]) => [x, y, 0]), label, notch)) tris.push(p); // facing down
  for (const p of extra) tris.push(p);
  return { tris, top };
}

// ---------- print candidates ----------
// Places worth printing, from the brain's Print candidates list (2026-10-17),
// each at the size it suits, so trying one is a pick instead of a search and a size.

/** What each kind of candidate shows off, in the order the menu groups them. */
export const CANDIDATE_KINDS = { continent: 'Continents', topo: 'Land', sea: 'Sea floor', buildings: 'Buildings' };

/**
 * Print candidates: a name, the centre (lat, lon), the size across in km and
 * the kind. A sea candidate prints the sea floor to full depth, a buildings one
 * raises OpenStreetMap's buildings (so it is BUILDINGS_MAX_KM or less), and a
 * stretch, where given, is the height stretch the place suits best.
 */
export const PRINT_CANDIDATES = {
  unitedstates: { name: 'Contiguous United States', lat: 39, lon: -96.3, sideKm: 4800, kind: 'continent', note: 'The Rockies, the Sierra and the Appalachians, coast to coast.' },
  africa: { name: 'Africa', lat: 1.2, lon: 17, sideKm: 8200, kind: 'continent', note: 'The Atlas, the Ethiopian Highlands and the Rift, Cape to Tunis.' },
  meteor: { name: 'Meteor Crater, AZ', lat: 35.0275, lon: -111.0225, sideKm: 2, kind: 'topo', note: 'A small, clean bowl, a test of zoom 14.' },
  sthelens: { name: 'Mount St. Helens', lat: 46.1912, lon: -122.1944, sideKm: 20, kind: 'topo', note: 'Crater, dome and the blast valley.' },
  yosemite: { name: 'Yosemite Valley', lat: 37.7390, lon: -119.5850, sideKm: 10, kind: 'topo', note: 'Sheer U-shaped walls, Half Dome, El Capitan.' },
  zion: { name: 'Zion Canyon', lat: 37.2700, lon: -112.9480, sideKm: 10, kind: 'topo', note: 'A deep slot between flat mesas.' },
  grandcanyon: { name: 'Grand Canyon Village', lat: 36.0900, lon: -112.1200, sideKm: 20, kind: 'topo', note: 'The canyon from the South Rim.' },
  canyonlands: { name: 'Canyonlands, Island in the Sky', lat: 38.2700, lon: -109.8700, sideKm: 20, kind: 'topo', note: 'Green and Colorado confluence, nested canyons.' },
  rainier: { name: 'Mount Rainier', lat: 46.8529, lon: -121.7604, sideKm: 40, kind: 'topo', note: 'A lone volcano about 3,000 m above its surroundings.' },
  washington: { name: 'Mount Washington, New Hampshire', lat: 44.2706, lon: -71.3033, sideKm: 20, kind: 'topo', note: 'The Presidential Range, which ties to Boston on the Height tab.' },
  matterhorn: { name: 'Matterhorn and Zermatt', lat: 45.9980, lon: 7.7050, sideKm: 20, kind: 'topo', note: 'The Matterhorn with Zermatt below it.' },
  fuji: { name: 'Mount Fuji', lat: 35.3606, lon: 138.7274, sideKm: 40, kind: 'topo', stretch: 1, note: 'A near-perfect cone, best at stretch ×1.' },
  ngorongoro: { name: 'Ngorongoro Crater', lat: -3.1800, lon: 35.5800, sideKm: 40, kind: 'topo', note: 'A huge flat-floored caldera.' },
  everest: { name: 'Everest and the Khumbu', lat: 27.9881, lon: 86.9250, sideKm: 40, kind: 'topo', stretch: 1, note: 'Best without stretch.' },
  monterey: { name: 'Monterey Canyon, CA', lat: 36.7800, lon: -122.0000, sideKm: 80, kind: 'sea', note: 'A Grand Canyon-sized gorge from the beach, NOAA data.' },
  puget: { name: 'Puget Sound', lat: 47.6000, lon: -122.5000, sideKm: 80, kind: 'sea', note: 'Glacier-cut troughs between the Olympics and Cascades, NOAA data.' },
  hudson: { name: 'Hudson Canyon, off New York', lat: 39.6000, lon: -72.5000, sideKm: 160, kind: 'sea', note: 'Cuts through the shelf edge.' },
  hawaii: { name: 'Big Island of Hawaii', lat: 19.6000, lon: -155.5000, sideKm: 160, kind: 'sea', note: 'Mauna Kea about 10 km above the sea floor.' },
  tongue: { name: 'Tongue of the Ocean, Bahamas', lat: 24.5000, lon: -77.3000, sideKm: 160, kind: 'sea', note: 'Very shallow banks dropping to 2 km.' },
  tenerife: { name: 'Tenerife', lat: 28.2700, lon: -16.6000, sideKm: 80, kind: 'sea', note: 'Teide at 3.7 km beside sea 3 km deep.' },
  kaikoura: { name: 'Kaikoura, NZ', lat: -42.3500, lon: 173.6500, sideKm: 40, kind: 'sea', note: 'A canyon within 1 km of shore, 2,600 m mountains behind.' },
  cape: { name: 'Cape Peninsula and Table Mountain', lat: -34.1200, lon: 18.4800, sideKm: 40, kind: 'sea', note: 'With False Bay.' },
  santorini: { name: 'Santorini', lat: 36.4000, lon: 25.4300, sideKm: 20, kind: 'sea', note: 'A flooded caldera, though the source data may be too coarse.' },
  gibraltar: { name: 'Strait of Gibraltar', lat: 35.9500, lon: -5.6000, sideKm: 40, kind: 'sea', note: 'Two continents and the sill between them.' },
  manhattan: { name: 'Lower Manhattan', lat: 40.7075, lon: -74.0110, sideKm: 1, kind: 'buildings', note: 'Checked as bare earth 2026-10-16.' },
  billionaires: { name: "Billionaires' Row, NYC", lat: 40.7650, lon: -73.9780, sideKm: 1, kind: 'buildings', note: 'Super-thin towers beside the flat park.' },
  chicago: { name: 'Chicago Loop', lat: 41.8800, lon: -87.6320, sideKm: 1, kind: 'buildings', note: 'Willis Tower, the river, good OSM heights.' },
  sanfrancisco: { name: 'San Francisco, FiDi and Telegraph Hill', lat: 37.7985, lon: -122.4025, sideKm: 1, kind: 'buildings', note: 'Towers and a steep hill together.' },
  pittsburgh: { name: 'Pittsburgh, Golden Triangle', lat: 40.4370, lon: -80.0060, sideKm: 1, kind: 'buildings', note: 'Three rivers and the Mt Washington bluff, likely the best terrain-plus-buildings combination.' },
  seattle: { name: 'Seattle downtown', lat: 47.6060, lon: -122.3360, sideKm: 1, kind: 'buildings', note: 'Towers stepping up from the waterfront.' },
  boston: { name: 'Boston, Financial District and Beacon Hill', lat: 42.3570, lon: -71.0630, sideKm: 1, kind: 'buildings', note: 'Towers beside the hill.' },
  dubai: { name: 'Downtown Dubai', lat: 25.1972, lon: 55.2744, sideKm: 1, kind: 'buildings', note: 'The Burj Khalifa.' },
  sunnyisles: { name: 'Sunny Isles, FL', lat: 25.9420, lon: -80.1210, sideKm: 1, kind: 'buildings', note: 'A wall of towers on a flat barrier island.' },
};
/** The sea floor a sea candidate prints down to: all the way, Print's "Full depth". */
export const CANDIDATE_SEA_FLOOR_M = 11000;

/**
 * What picking a candidate sets on Print, as a search and a size would: the
 * centre (a place, as a search result is), the size across, the sea floor
 * (full depth for a sea candidate, cut at sea level otherwise) and buildings
 * (on for a buildings candidate, off otherwise), and the height stretch where
 * the candidate names one (null leaves the stretch as it is).
 */
export function candidateSettings(candidate) {
  const { name, lat, lon, sideKm, kind } = candidate;
  return {
    centre: { name, lat, lon },
    sideKm,
    seaFloorM: kind === 'sea' ? CANDIDATE_SEA_FLOOR_M : 0,
    buildings: kind === 'buildings',
    exaggeration: candidate.stretch ?? null,
  };
}

// ---------- bins ----------
// Holes cut down into the top to stand things in (SD cards, batteries), each
// with a flat floor and upright walls, deep enough to hold the thing while
// the rest of it stands clear to grab.

/**
 * Things to stand in a bin, upright: the footprint (lengthMm by widthMm; a
 * circle's lengthMm is its diameter, an oval's its long axis) and how tall each stands.
 */
export const BIN_PRESETS = {
  sd: { name: 'SD card', shape: 'rect', lengthMm: 24, widthMm: 2.1, heightMm: 32 },
  microsd: { name: 'microSD card', shape: 'rect', lengthMm: 11, widthMm: 1, heightMm: 15 },
  aa: { name: 'AA battery', shape: 'circle', lengthMm: 14.5, widthMm: 14.5, heightMm: 50.5 },
  aaa: { name: 'AAA battery', shape: 'circle', lengthMm: 10.5, widthMm: 10.5, heightMm: 44.5 },
  li18650: { name: '18650 cell', shape: 'circle', lengthMm: 18.5, widthMm: 18.5, heightMm: 65 },
  cr2032: { name: 'CR2032 coin cell', shape: 'rect', lengthMm: 20, widthMm: 3.2, heightMm: 20 },
};
/** What a bin adds to the thing's length and width, so it slides in after printing. */
export const BIN_CLEARANCE_MM = 0.4;
/** The least plastic left under a bin's floor; the base grows to keep it. */
export const BIN_FLOOR_MM = 1.5;
/** What a bin's depth is measured down from: the lowest, average or highest ground under it. */
export const BIN_FROM = { low: 'Lowest ground', mid: 'Average ground', high: 'Highest ground' };
/** A bin's colour on the map and in the preview. */
export const BIN_COLOUR = '#7a4fa3';
/** How far roads, tracks and buildings keep clear of a bin's edge. */
export const BIN_CLEAR_MM = 1;

/** A preset's depth: half of it stands in the bin, the rest above to grab. */
export const presetDepth = (preset) => Math.round(preset.heightMm / 2);

/**
 * A bin's outline (rect, circle or oval), counter-clockwise, in a piece's model mm. origin is where
 * the set's centre falls in the piece, and the bin's x and y are mm right and
 * up from it; turn is degrees clockwise. The thing's size gets clearanceMm
 * added, and growMm more each way. Sides are split every step at most, so
 * the walls follow the ground.
 */
export function binRing(bin, { origin, step, clearanceMm = BIN_CLEARANCE_MM, growMm = 0 }) {
  const t = (-(bin.turn || 0) * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  const place = ([u, v]) => [origin[0] + bin.x + u * c - v * s, origin[1] + bin.y + u * s + v * c];
  if (bin.shape === 'circle') {
    const r = (bin.lengthMm + clearanceMm) / 2 + growMm;
    const parts = Math.max(32, Math.ceil((2 * Math.PI * r) / step));
    return Array.from({ length: parts }, (_, k) => place([r * Math.cos((2 * Math.PI * k) / parts), r * Math.sin((2 * Math.PI * k) / parts)]));
  }
  const a = (bin.lengthMm + clearanceMm) / 2 + growMm, b = (bin.widthMm + clearanceMm) / 2 + growMm;
  if (bin.shape === 'oval') {
    // an ellipse, length by width; Ramanujan's perimeter sets how finely it is split
    const h = ((a - b) / (a + b)) ** 2, around = Math.PI * (a + b) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)));
    const parts = Math.max(32, Math.ceil(around / step));
    return Array.from({ length: parts }, (_, k) => place([a * Math.cos((2 * Math.PI * k) / parts), b * Math.sin((2 * Math.PI * k) / parts)]));
  }
  return densify([[-a, -b], [a, -b], [a, b], [-a, b]].map(place), step);
}

/** How a bin repeats: once, round a ring, or in rows and columns. */
export const BIN_PATTERNS = { one: 'Just one', ring: 'In a ring', grid: 'In a grid' };
/** Which way each bin in a ring is turned. */
export const BIN_FACING = { centre: 'Toward the centre', along: 'Along the ring', same: 'All the same way' };
/** The most bins in a ring, or along a grid's rows or columns. */
export const BIN_COUNT_MAX = 60;
/** The gap left between neighbours in a new ring or grid. */
export const BIN_GAP_MM = 3;

/**
 * The bins a bin's pattern makes, each a copy of it with its own x, y and
 * turn. A ring puts count copies radiusMm from the bin's x and y, the first
 * straight up and the rest clockwise, each turned toward the centre, along
 * the ring or all the same way (facing). A grid puts cols by rows copies
 * gapMm apart, the thing's length across and its width down. The bin's turn
 * turns the whole pattern about its centre.
 */
export function binCopies(bin, clearanceMm = BIN_CLEARANCE_MM) {
  const turn = bin.turn || 0;
  if (bin.pattern === 'ring') {
    return Array.from({ length: bin.count }, (_, k) => {
      const at = turn + (360 * k) / bin.count, a = (at * Math.PI) / 180;
      const own = bin.facing === 'same' ? turn : bin.facing === 'along' ? at : at + 90;
      return { ...bin, x: bin.x + bin.radiusMm * Math.sin(a), y: bin.y + bin.radiusMm * Math.cos(a), turn: own };
    });
  }
  if (bin.pattern === 'grid') {
    const t = (-turn * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
    const across = bin.lengthMm + clearanceMm + bin.gapMm;
    const down = (bin.shape === 'circle' ? bin.lengthMm : bin.widthMm) + clearanceMm + bin.gapMm;
    const copies = [];
    for (let j = 0; j < bin.rows; j++) {
      for (let i = 0; i < bin.cols; i++) {
        const u = (i - (bin.cols - 1) / 2) * across, v = ((bin.rows - 1) / 2 - j) * down;
        copies.push({ ...bin, x: bin.x + u * c - v * s, y: bin.y + u * s + v * c, turn });
      }
    }
    return copies;
  }
  return [bin];
}

/**
 * The least radius, to the half millimetre, at which a ring of count bins
 * leaves gapMm between neighbours, measured where they come closest (their
 * inner corners).
 */
export function ringRadius(bin, count, clearanceMm = BIN_CLEARANCE_MM, gapMm = BIN_GAP_MM) {
  const long = bin.lengthMm + clearanceMm, short = (bin.shape === 'circle' ? bin.lengthMm : bin.widthMm) + clearanceMm;
  // turned every way, all that can be counted on is the diagonal
  const any = bin.shape === 'circle' ? long : Math.hypot(long, short);
  const [side, out] = bin.facing === 'centre' ? [short, long] : bin.facing === 'along' ? [long, short] : [any, any];
  const r = (side + gapMm) / (2 * Math.sin(Math.PI / count)) + out / 2;
  return Math.ceil(r * 2 - 1e-9) / 2;
}

/** Whether two convex rings are apart, by a gap along one of their sides' normals. */
export function convexApart(p, q) {
  const span = (r, nx, ny) => r.reduce(([lo, hi], [x, y]) => { const d = x * nx + y * ny; return [Math.min(lo, d), Math.max(hi, d)]; }, [Infinity, -Infinity]);
  for (const poly of [p, q]) {
    for (let k = 0; k < poly.length; k++) {
      const a = poly[k], b = poly[(k + 1) % poly.length];
      const nx = a[1] - b[1], ny = b[0] - a[0];
      if (!nx && !ny) continue;
      const [p0, p1] = span(p, nx, ny), [q0, q1] = span(q, nx, ny);
      if (p1 < q0 || q1 < p0) return true;
    }
  }
  return false;
}

/**
 * Which bins fit on an n x n grid widthMm across, and the grid cells left to
 * print round them. rings are the bins' outlines (binRing), in order. A bin
 * clears every cell within a cell of its outline, so the ground round it is
 * at least 0.75 of a step wide, and fits only with a whole cell of printed
 * ground between those and the print's edge, clear of a square's rounded
 * corners (cornerMm, corners as terrainStl takes them) and of the bins before
 * it. base is the cells the print has (shapeCells' cells), or null for the
 * whole square. Returns { cells, placed, left }: placed lists bin indices,
 * left { index, why } with why 'edge', 'corner' or 'overlap' (and other, the
 * bin it overlaps).
 */
export function binCells(rings, n, widthMm, { base = null, cornerMm = 0, corners = null } = {}) {
  const m = n - 1;
  const removed = new Uint8Array(m * m);
  const placed = [], left = [];
  rings.forEach((ring, index) => {
    const { why, own } = ringFit(ring, n, widthMm, { base, cornerMm, corners });
    if (why) { left.push({ index, why }); return; }
    const other = placed.find((k) => !convexApart(ring, rings[k]));
    if (other != null) { left.push({ index, why: 'overlap', other }); return; }
    for (const k of own) removed[k] = 1;
    placed.push(index);
  });
  const cells = new Uint8Array(m * m);
  for (let k = 0; k < m * m; k++) cells[k] = (!base || base[k]) && !removed[k] ? 1 : 0;
  return { cells: unpinch(cells, m), placed, left };
}

/**
 * Whether a ring (model mm, on an n x n grid widthMm across) sits on the
 * print, as binCells asks of a bin: with a whole cell of printed ground
 * between the cells it covers and the print's edge (or a seam), and clear of a
 * square's rounded corners. base, cornerMm and corners are as binCells takes
 * them. Returns { why, own }: why null, 'edge' or 'corner', and own the cells
 * (index j * (n - 1) + i) within a cell of the ring, when it fits.
 */
export function ringFit(ring, n, widthMm, { base = null, cornerMm = 0, corners = null } = {}) {
  const step = widthMm / (n - 1), m = n - 1;
  const has = (i, j) => i >= 0 && j >= 0 && i < m && j < m && (!base || base[j * m + i]);
  const r = Math.min(cornerMm, widthMm / 2);
  const inCorner = ([x, y]) => {
    const cx = x < r + step ? 0 : x > widthMm - r - step ? 1 : null;
    const cy = y < r + step ? 0 : y > widthMm - r - step ? 1 : null;
    return r > 0 && cx != null && cy != null && (!corners || corners[cy ? (cx ? 2 : 3) : cx]);
  };
  if (ring.some(([x, y]) => x < step || y < step || x > widthMm - step || y > widthMm - step)) return { why: 'edge', own: null };
  const own = new Set();
  for (const [x, y] of densify(ring, step / 2)) {
    const ci = Math.floor(x / step), cj = Math.floor(m - y / step);
    for (let j = cj - 1; j <= cj + 1; j++) for (let i = ci - 1; i <= ci + 1; i++) own.add(j * m + i);
  }
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
  for (let j = Math.floor(m - Math.max(...ys) / step); j <= Math.ceil(m - Math.min(...ys) / step); j++) {
    for (let i = Math.floor(Math.min(...xs) / step); i <= Math.ceil(Math.max(...xs) / step); i++) {
      if (inRing([(i + 0.5) * step, (m - j - 0.5) * step], ring)) own.add(j * m + i);
    }
  }
  const clear = [...own].every((k) => {
    const i = k % m, j = (k - i) / m;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) if (!has(i + di, j + dj)) return false;
    return true;
  });
  if (!clear) return { why: 'edge', own: null };
  if (ring.some(inCorner)) return { why: 'corner', own: null };
  return { why: null, own };
}

/**
 * A bin's floor in mm: depthMm under the lowest, average or highest (from:
 * low, mid, high) of the ground under its outline, read from ground, an
 * n x n grid in mm. The average is of the grid points inside, when there are
 * a few, else of the outline. Returns { floorMm, groundMm, open }: open when
 * the ground at the outline dips under the floor somewhere, leaving that side
 * open.
 */
export function binFloor(ring, ground, n, widthMm, from, depthMm) {
  const step = widthMm / (n - 1), m = n - 1;
  const rim = ring.map(([x, y]) => gridAt(ground, n, widthMm, x, y));
  const inside = [];
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
  for (let j = Math.max(0, Math.ceil(m - Math.max(...ys) / step)); j <= Math.min(m, Math.floor(m - Math.min(...ys) / step)); j++) {
    for (let i = Math.max(0, Math.ceil(Math.min(...xs) / step)); i <= Math.min(m, Math.floor(Math.max(...xs) / step)); i++) {
      if (inRing([i * step, (m - j) * step], ring)) inside.push(ground[j * n + i]);
    }
  }
  const all = [...rim, ...inside];
  const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
  const groundMm = from === 'low' ? Math.min(...all) : from === 'high' ? Math.max(...all) : mean(inside.length >= 4 ? inside : rim);
  const floorMm = groundMm - depthMm;
  return { floorMm, groundMm, open: rim.some((z) => z < floorMm) };
}

/**
 * The triangles that close the top round bins left open by binCells: the
 * ground from the printed cells in to each bin's outline, its walls straight
 * down, and its flat floor. zMm is the terrain in mm, cells binCells' cells,
 * and bins a list of { ring, floorMm }. Where the ground at the outline is
 * under the floor, the outline is lifted to the floor there, so that side
 * stands open.
 */
export function binTriangles(zMm, n, widthMm, cells, bins) {
  const step = widthMm / (n - 1), m = n - 1;
  const point = (k) => { const i = k % n, j = (k - i) / n; return [i * step, (m - j) * step, zMm[k]]; };
  // ground within a hair of the floor counts as on it, so no wall is too short to survive the STL's rounding
  const rims = bins.map(({ ring, floorMm }) => ring.map(([x, y]) => {
    const z = gridAt(zMm, n, widthMm, x, y);
    return [x, y, z < floorMm + 1e-3 ? floorMm : z];
  }));
  const tris = [];
  for (const loop of cellOutlines(cells, n).map((l) => l.map(point))) {
    if (ringArea2(loop) >= 0) continue; // the outline round the cells, not a hole in them
    const within = rims.filter((rim) => inRing(rim[0], loop));
    if (!within.length) continue;
    for (const p of triangulate([loop, ...within])) tris.push(p);
  }
  bins.forEach(({ floorMm }, b) => {
    const rim = rims[b], bed = rim.map(([x, y]) => [x, y, floorMm]);
    for (let k = 0; k < rim.length; k++) {
      const t0 = rim[k], t1 = rim[(k + 1) % rim.length], b0 = bed[k], b1 = bed[(k + 1) % rim.length];
      // facing into the bin; where the outline sits on the floor, the wall there is nothing
      if (t1[2] > floorMm) tris.push(b0, t1, b1);
      if (t0[2] > floorMm) tris.push(b0, t0, t1);
    }
    for (const p of triangulate([bed])) tris.push(p);
  });
  return tris;
}

/** The runs of a line outside a convex ring. */
function outsideRing(line, ring) {
  const runs = [];
  let run = null;
  const at = (p, q, t) => p.map((v, i) => v + t * (q[i] - v));
  for (let s = 0; s + 1 < line.length; s++) {
    const p = line[s], q = line[s + 1];
    const dx = q[0] - p[0], dy = q[1] - p[1], len2 = dx * dx + dy * dy || 1;
    const [inside] = clipLine([p, q], ring);
    const span = inside && [inside[0], inside[inside.length - 1]].map((r) => ((r[0] - p[0]) * dx + (r[1] - p[1]) * dy) / len2);
    if (!span) {
      if (!run) { run = [p]; runs.push(run); }
      run.push(q);
      continue;
    }
    if (span[0] > 1e-9) {
      if (!run) { run = [p]; runs.push(run); }
      run.push(at(p, q, span[0]));
    }
    run = null;
    if (span[1] < 1 - 1e-9) { run = [at(p, q, span[1]), q]; runs.push(run); }
  }
  return runs;
}

/**
 * Roads or tracks (as roadLines and trackLines give them, { line, ... })
 * with the parts inside any of rings (convex) cut out, each run keeping the
 * rest of its way's fields, and runs shorter than minMm, or than the way's
 * own widthMm where it has one, dropped.
 */
export function linesClearOf(ways, rings, minMm = 0) {
  let out = ways;
  for (const ring of rings) out = out.flatMap((w) => outsideRing(w.line, ring).map((line) => ({ ...w, line })));
  return out.filter((w) => lineLength(w.line) >= Math.max(minMm, w.widthMm ?? 0));
}

/** Buildings (placeBuildings') less any whose footprint meets one of rings (convex). */
export function buildingsClearOf(buildings, rings) {
  return buildings.filter(({ rings: [outer] }) => rings.every((ring) => convexApart(convexHull(outer), ring)));
}

// ---------- marks ----------
// Placemarks on a print, each at a GPS point: a marker raised from the ground
// or sunk into it, or a hole cut the way a bin is for a pin, a magnet or an
// LED, and, when asked for, a number beside it with "1 NAME" in the label
// underneath.

/**
 * The markers a mark can take, with the size (mm across on the model) and the
 * level (mm, positive raised, negative sunk) a new one starts at. A hole is
 * cut as a round bin: its size is the thing's diameter, the bins' clearance
 * is added, and its depth is the level's size.
 */
export const MARKERS = {
  dot: { name: 'Dot', sizeMm: 3, levelMm: 0.8 },
  ring: { name: 'Ring', sizeMm: 6, levelMm: 0.8 },
  cross: { name: 'Cross', sizeMm: 6, levelMm: 0.8 },
  star: { name: 'Star', sizeMm: 8, levelMm: 0.8 },
  triangle: { name: 'Triangle', sizeMm: 6, levelMm: 0.8 },
  post: { name: 'Post', sizeMm: 1.6, levelMm: 6 },
  pin: { name: 'Hole for a pin', sizeMm: 1, levelMm: -8, hole: true },
  magnet: { name: 'Hole for a magnet', sizeMm: 6, levelMm: -3, hole: true },
  led: { name: 'Hole for a 5 mm LED', sizeMm: 5, levelMm: -5, hole: true },
};
/** What a mark says in the label underneath: nothing, or its number beside it and "1 NAME" in the key. */
export const MARK_LABELS = { none: 'None', key: 'Numbered' };
/** A mark's color on the map and in the preview. */
export const MARK_COLOR = '#0e8a7d';
/** The narrowest stroke of a ring or a cross (mm): two lines of a 0.4 mm nozzle. */
export const MARK_STROKE_MM = 0.8;
/** The smallest and largest a mark can be across (mm on the model). */
export const MARK_SIZE_MIN_MM = 0.5;
export const MARK_SIZE_MAX_MM = 50;
/** A mark's number: one font pixel (mm), how far it stands over the ground (mm), and its gap from the marker (mm). */
export const MARK_NUMBER_PX_MM = 0.5;
export const MARK_NUMBER_MM = 0.6;
export const MARK_NUMBER_GAP_MM = 0.8;
/** How far a raised marker's solid reaches into the ground under it (mm), so it never floats. */
const MARK_SINK_MM = 0.2;

/** A size typed in, held to MARK_SIZE_MIN_MM to MARK_SIZE_MAX_MM and to 0.1 mm; null when the text isn't a number. */
export function parseMarkSizeMm(text) {
  const t = String(text ?? '').trim().replace(/\s*mm$/i, '').replace(',', '.');
  if (!/^(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  return Math.max(MARK_SIZE_MIN_MM, Math.min(MARK_SIZE_MAX_MM, Math.round(Number(t) * 10) / 10));
}

/** A new mark at a point, with its marker's size and level. */
export function newMark({ name = 'Mark', lat, lon }, marker = 'dot') {
  const key = MARKERS[marker] ? marker : 'dot', m = MARKERS[key];
  return { name, lat, lon, marker: key, sizeMm: m.sizeMm, levelMm: m.levelMm, turn: 0, label: 'none' };
}

/** Whether a mark is a hole, cut as a bin is. */
export const isHole = (mark) => Boolean(MARKERS[mark.marker]?.hole);

/** A ring's or cross's stroke for a marker sizeMm across (mm). */
export const markStroke = (sizeMm) => Math.max(MARK_STROKE_MM, Math.round(sizeMm * 0.2 * 100) / 100);

/**
 * A marker's outline in model mm, centered on at and turned clockwise by turn
 * degrees: a list of rings, the first counter-clockwise and any others
 * clockwise holes (only a ring has one). A dot and a post are circles sizeMm
 * across, a cross a plus sign with arms sizeMm end to end, a star five points
 * reaching a circle sizeMm across, a triangle pointing up with its corners on
 * that circle, and a ring a circle with a hole that leaves a stroke
 * (markStroke) round it, or a dot when it is too small for one. Curves are
 * split every step mm at most.
 */
export function markRings({ marker, sizeMm, turn = 0 }, at, step = 0.5) {
  const r = sizeMm / 2;
  const t = (-turn * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  const place = ([u, v]) => [at[0] + u * c - v * s, at[1] + u * s + v * c];
  const circle = (radius) => {
    const parts = Math.max(24, Math.ceil((2 * Math.PI * radius) / step));
    return Array.from({ length: parts }, (_, k) => [radius * Math.cos((2 * Math.PI * k) / parts), radius * Math.sin((2 * Math.PI * k) / parts)]);
  };
  const polar = (count, reach) => Array.from({ length: count }, (_, k) => {
    const a = Math.PI / 2 + (2 * Math.PI * k) / count;
    return [reach(k) * Math.cos(a), reach(k) * Math.sin(a)];
  });
  const stroke = markStroke(sizeMm);
  let rings;
  if (marker === 'ring' && r - stroke >= 0.3) rings = [circle(r), circle(r - stroke).reverse()];
  else if (marker === 'cross') {
    const h = Math.min(stroke, sizeMm) / 2;
    rings = [[[r, -h], [r, h], [h, h], [h, r], [-h, r], [-h, h], [-r, h], [-r, -h], [-h, -h], [-h, -r], [h, -r], [h, -h]]];
  } else if (marker === 'star') rings = [polar(10, (k) => (k % 2 ? r * STAR_INNER : r))];
  else if (marker === 'triangle') rings = [polar(3, () => r)];
  else rings = [circle(r)];
  return rings.map((ring) => ring.map(place));
}

/**
 * A mark's number as rectangles (model mm, counter-clockwise) to raise: the
 * label's font at pxMm a font pixel, each run of ink in a row its own
 * rectangle, a hair taller so neighboring rows overlap, centered on at.
 * Returns { rects, w, h }: w and h its size in mm.
 */
export function markNumber(text, at, pxMm = MARK_NUMBER_PX_MM) {
  const { ink, w, h } = textInk([String(text)]);
  const cell = pxMm / 2, x0 = at[0] - (w * cell) / 2, yTop = at[1] + (h * cell) / 2;
  const rects = [];
  ink.forEach((row, r) => {
    for (let c = 0; c < w;) {
      if (!row[c]) { c++; continue; }
      let e = c;
      while (e < w && row[e]) e++;
      const ax = x0 + c * cell, bx = x0 + e * cell, top = yTop - r * cell + 0.01, bottom = yTop - (r + 1) * cell - 0.01;
      rects.push([[ax, bottom], [bx, bottom], [bx, top], [ax, top]]);
      c = e;
    }
  });
  return { rects, w: w * cell, h: h * cell };
}

/**
 * Where a mark's number goes: beside a marker radiusMm across from its middle
 * at at, to the right, the left, above or below, whichever box fits the print
 * first (ringFit, with base, cornerMm and corners) and keeps clear of avoid
 * (convex rings). Returns the number's rectangles (markNumber's), or null
 * when none fits.
 */
export function numberBeside(number, at, radiusMm, n, widthMm, { base = null, cornerMm = 0, corners = null, avoid = [] } = {}) {
  const size = markNumber(number, [0, 0]);
  const r = radiusMm + MARK_NUMBER_GAP_MM;
  const spots = [[r + size.w / 2, 0], [-r - size.w / 2, 0], [0, r + size.h / 2], [0, -r - size.h / 2]];
  const spot = spots.map(([u, v]) => [at[0] + u, at[1] + v]).find(([x, y]) => {
    const box = [[x - size.w / 2, y - size.h / 2], [x + size.w / 2, y - size.h / 2], [x + size.w / 2, y + size.h / 2], [x - size.w / 2, y + size.h / 2]];
    return !ringFit(box, n, widthMm, { base, cornerMm, corners }).why && avoid.every((ring) => convexApart(box, ring));
  });
  return spot ? markNumber(number, spot).rects : null;
}

/**
 * Which marks fit on a piece, and where. marks are { mark, at, number } with
 * at the mark's point in the piece's model mm (its frame's toMm) and number
 * its number in the key, or null. Holes are left to the bins and skipped
 * here. A mark is left out when its level is 0 ('level'), its point is off
 * the piece or outside its shape ('outside'), its outline is too near the
 * edge or a seam ('edge') or in a rounded corner ('corner') as ringFit says,
 * or it meets one of avoid, convex rings it keeps clear of (the bins',
 * 'bin'). Its number goes beside it (numberBeside); when there is no room,
 * numberWhy is 'room'. n, widthMm, base, cornerMm and corners are as
 * binCells takes them. Returns { placed, left }: placed { index, rings,
 * number, numberRects }, left { index, why }.
 */
export function fitMarks(marks, n, widthMm, { base = null, cornerMm = 0, corners = null, avoid = [] } = {}) {
  const step = widthMm / (n - 1), m = n - 1;
  const placed = [], left = [];
  marks.forEach(({ mark, at, number = null }, index) => {
    if (isHole(mark)) return;
    if (!mark.levelMm) { left.push({ index, why: 'level' }); return; }
    const off = at[0] < 0 || at[1] < 0 || at[0] > widthMm || at[1] > widthMm;
    const cell = Math.min(m - 1, Math.floor(m - at[1] / step)) * m + Math.min(m - 1, Math.floor(at[0] / step));
    if (off || (base && !base[cell])) { left.push({ index, why: 'outside' }); return; }
    const rings = markRings(mark, at, Math.min(0.5, step));
    const { why } = ringFit(rings[0], n, widthMm, { base, cornerMm, corners });
    if (why) { left.push({ index, why }); return; }
    const hull = convexHull(rings[0]);
    if (avoid.some((ring) => !convexApart(hull, ring))) { left.push({ index, why: 'bin' }); return; }
    const out = { index, rings, number, numberRects: null };
    if (number != null) {
      out.numberRects = numberBeside(number, at, mark.sizeMm / 2, n, widthMm, { base, cornerMm, corners, avoid });
      if (!out.numberRects) out.numberWhy = 'room';
    }
    placed.push(out);
  });
  return { placed, left };
}

/**
 * The ground under a shape (rings, the first its outline): the lowest and
 * highest of zMm at its outline and at the grid points inside it, and
 * cellLow, the lowest grid point of any cell it touches.
 */
function groundUnder(rings, zMm, n, widthMm) {
  const step = widthMm / (n - 1), m = n - 1, outer = rings[0];
  const all = outer.map(([x, y]) => gridAt(zMm, n, widthMm, x, y));
  const xs = outer.map((p) => p[0]), ys = outer.map((p) => p[1]);
  let cellLow = Math.min(...all);
  for (let j = Math.max(0, Math.floor(m - Math.max(...ys) / step)); j <= Math.min(m, Math.ceil(m - Math.min(...ys) / step)); j++) {
    for (let i = Math.max(0, Math.floor(Math.min(...xs) / step)); i <= Math.min(m, Math.ceil(Math.max(...xs) / step)); i++) {
      const z = zMm[j * n + i];
      // the terrain over a grid cell is never below its lowest corner
      cellLow = Math.min(cellLow, z);
      if (inRing([i * step, (m - j) * step], outer)) all.push(z);
    }
  }
  return { low: Math.min(...all), high: Math.max(...all), cellLow };
}

/**
 * The raised marks among placed (fitMarks'), levels[k] the level of placed[k],
 * and every number, as closed solids: STL triangles (three points each) to
 * add to the terrain's. A marker's top is flat, its level over the highest
 * ground under it, so it stands at least that high all round; its floor sits
 * just under the lowest. A number stands MARK_NUMBER_MM over the ground under
 * it, whatever its marker's level.
 */
export function markTriangles(placed, levels, zMm, n, widthMm) {
  const tris = [];
  const add = (rings, rise) => {
    const g = groundUnder(rings, zMm, n, widthMm);
    const bottom = Math.max(0, g.cellLow - MARK_SINK_MM);
    for (const p of prism(rings, bottom, Math.max(bottom + 0.2, g.high + rise))) tris.push(p);
  };
  placed.forEach((p, k) => {
    if (levels[k] > 0) add(p.rings, levels[k]);
    for (const rect of p.numberRects || []) add([rect], MARK_NUMBER_MM);
  });
  return tris;
}

/**
 * The sunk marks among placed (fitMarks'), levels[k] the level of placed[k],
 * cut into an n x n grid in mm (row 0 north): the grid points inside a
 * marker's outline or within half a grid step of it, so a fine stroke still
 * takes a point all along, sunk to a flat floor its level under the lowest
 * ground there, keeping minMm of model under it. Returns { mm, mask } as
 * carveRoads does.
 */
export function carveMarks(mm, placed, levels, n, widthMm, minMm = 0.6) {
  const items = [];
  placed.forEach(({ rings }, k) => {
    if (levels[k] < 0) items.push({ rings, floorMm: groundUnder(rings, mm, n, widthMm).low + levels[k] });
  });
  return carveRings(mm, items, n, widthMm, { minMm });
}

/**
 * Outlines ({ rings, floorMm }) cut into an n x n grid to flat floors: the
 * grid points inside each outer ring and out of its holes, and with edge set,
 * those within half a grid step of any ring too. Returns { mm, mask }.
 */
function carveRings(mm, items, n, widthMm, { minMm = 0.6, edge = true } = {}) {
  const step = widthMm / (n - 1), m = n - 1;
  const bed = new Float64Array(n * n).fill(Infinity);
  for (const { rings, floorMm: floor } of items) {
    const xs = rings[0].map((p) => p[0]), ys = rings[0].map((p) => p[1]);
    for (let j = Math.max(0, Math.floor(m - Math.max(...ys) / step) - 1); j <= Math.min(m, Math.ceil(m - Math.min(...ys) / step) + 1); j++) {
      for (let i = Math.max(0, Math.floor(Math.min(...xs) / step) - 1); i <= Math.min(m, Math.ceil(Math.max(...xs) / step) + 1); i++) {
        const p = [i * step, (m - j) * step];
        const inside = inRing(p, rings[0]) && !rings.slice(1).some((h) => inRing(p, h));
        if (inside || (edge && Math.min(...rings.map((ring) => distanceToRing(p, ring))) <= step / 2 + 1e-9)) {
          const q = j * n + i;
          bed[q] = Math.min(bed[q], floor);
        }
      }
    }
  }
  return setLevels(mm, bed, n, { minMm });
}

/** A hole mark as the round bin it is cut as, x and y mm right and up from the set's center. */
export function holeBin(mark, x, y) {
  return { name: mark.name, shape: 'circle', lengthMm: mark.sizeMm, widthMm: mark.sizeMm, depthMm: Math.max(0.5, Math.abs(mark.levelMm || 0)), from: 'low', x, y, turn: 0 };
}

/** Each mark's number in the key, in card order: its place among the marks labeled with one, or null. */
export function markNumbers(marks) {
  let k = 0;
  return marks.map((m) => (m.label === 'key' ? ++k : null));
}

/** The key's lines for the label underneath, "1 NAME", for marks given as { number, name }, in number order. */
export function keyLines(keyed) {
  return [...keyed].sort((a, b) => a.number - b.number)
    .map(({ number, name }) => `${number} ${String(name).trim().replace(/\s+/g, ' ').toUpperCase()}`.slice(0, LABEL_TEXT_CHARS));
}

/** A mark as a KML placemark: a Point at its spot, its settings beside it in ExtendedData. */
export function markPlacemark(mark) {
  const fields = { markName: mark.name, markMarker: mark.marker, markSizeMm: mark.sizeMm, markLevelMm: mark.levelMm, markTurnDeg: mark.turn || 0, markLabel: mark.label || 'none' };
  const data = Object.entries(fields).map(([k, v]) => `<Data name="${k}"><value>${escapeXml(v)}</value></Data>`).join('');
  return `  <Placemark><name>${escapeXml(mark.name)}</name><styleUrl>#mark</styleUrl><ExtendedData>${data}</ExtendedData><Point><coordinates>${mark.lon},${mark.lat},0</coordinates></Point></Placemark>
`;
}

/**
 * The marks in a KML file, one for each placemark with a Point, as newMark
 * makes them: a mark a print's KML saved keeps its marker, size, level, turn
 * and label (Data mark*), and any other point is a new dot. A bin's pin and a
 * print's own center are left out. Names fall back as parseTrackKml's do.
 * Throws when a saved mark's setting is out of range.
 */
export function parseMarkKml(text, fallback = 'Mark') {
  const marks = [];
  let unnamed = 0;
  const print = text.includes('id="reach-print"');
  for (const [, body] of text.matchAll(/<Placemark\b[^>]*>([\s\S]*?)<\/Placemark>/g)) {
    if (body.includes('name="binShape"')) continue;
    const point = body.match(/<Point\b[^>]*>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/);
    if (!point) continue;
    const [lon, lat] = point[1].trim().split(/\s+/)[0].split(',').map(Number);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const v = {};
    for (const m of body.matchAll(/<Data\s+name="(mark\w+)"[^>]*>[\s\S]*?<value>([\s\S]*?)<\/value>/g)) v[m[1]] = unescapeXml(m[2].trim());
    // in a print's own KML the plain point is its center; its marks carry their fields
    if (print && v.markMarker == null) continue;
    const named = body.match(/<name>([\s\S]*?)<\/name>/)?.[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/, '$1').trim();
    const name = v.markName || (named ? unescapeXml(named) : null);
    const mark = newMark({ name, lat, lon });
    if (v.markMarker != null) {
      const num = (k, lo, hi) => {
        const x = Number(v[k]);
        if (v[k] == null || !Number.isFinite(x) || x < lo || x > hi) throw new Error(`the mark "${name}"'s ${k} is missing or out of range`);
        return x;
      };
      if (!MARKERS[v.markMarker]) throw new Error(`the mark "${name}"'s marker is not one Reach makes`);
      Object.assign(mark, {
        marker: v.markMarker, sizeMm: num('markSizeMm', MARK_SIZE_MIN_MM, MARK_SIZE_MAX_MM), levelMm: num('markLevelMm', -LEVEL_MAX_MM, LEVEL_MAX_MM),
        turn: v.markTurnDeg == null ? 0 : num('markTurnDeg', -360, 360), label: MARK_LABELS[v.markLabel] ? v.markLabel : 'none',
      });
    }
    marks.push(mark);
    if (!name) unnamed++;
  }
  let k = 0;
  for (const m of marks) if (!m.name) m.name = unnamed > 1 ? `${fallback} ${++k}` : fallback;
  return marks;
}

// ---------- buildings ----------

/** Metres a storey adds, for buildings that give floors but no height. */
export const STOREY_M = 3;
/** A building's height when OSM gives neither height nor floors, unless chosen otherwise: two floors. */
export const DEFAULT_BUILDING_M = 7;
/** Buildings come from OpenStreetMap only on squares this size or smaller: past it most are too small to print. */
export const BUILDINGS_MAX_KM = 2;
/**
 * When the ground under the buildings stands this far above the open ground
 * near them, the elevation data holds the city's buildings. Measured on 2 km
 * squares: Manhattan 0.2 m, Dubai Marina 1.3 m, Mong Kok 8 m.
 */
export const LIFTED_M = 4;
/** Footprints smaller than this on the model (mm²) are left out, as too small to print. */
export const MIN_FOOTPRINT_MM2 = 0.4;

/** The Overpass query for every building in a lon/lat box, or in any of a list of them, with its outline. */
export function overpassBuildingsQuery(b) {
  const parts = overpassBoxes(b).map((box) => `way["building"](${box});relation["building"]["type"="multipolygon"](${box});`);
  return `[out:json][timeout:90];(${parts.join('')});out geom;`;
}

/** A lon/lat box, or a list of them, as Overpass bbox strings (south,west,north,east). */
function overpassBoxes(b) {
  return [b].flat().map((x) => [x.south, x.west, x.north, x.east].map((v) => v.toFixed(6)).join(','));
}

/** Metres from an OSM length ("12", "12.5 m", "40 ft", "40'", "12'6\""), or null. */
export function parseMetres(v) {
  if (v == null) return null;
  const s = String(v).trim().replace(',', '.');
  let m = s.match(/^(\d+(?:\.\d+)?)\s*(?:m|metres?|meters?)?$/i);
  if (m) return Number(m[1]);
  m = s.match(/^(\d+(?:\.\d+)?)\s*(?:ft|feet|')$/i);
  if (m) return Number(m[1]) * 0.3048;
  m = s.match(/^(\d+)'\s*(\d+(?:\.\d+)?)"$/);
  if (m) return Number(m[1]) * 0.3048 + Number(m[2]) * 0.0254;
  return null;
}

/**
 * A building's height in metres from its OSM tags: height, or else its floors
 * (building:levels plus roof:levels) at STOREY_M each. null when it has neither.
 */
export function buildingHeight(tags = {}) {
  const h = parseMetres(tags.height);
  if (h > 0) return h;
  const levels = Number(String(tags['building:levels'] ?? '').replace(',', '.'));
  if (levels > 0) return (levels + (Number(tags['roof:levels']) || 0)) * STOREY_M;
  return null;
}

/**
 * Closed rings from ways that meet end to end, as a multipolygon's members do.
 * Points are [x, y] pairs matched exactly; a ring that never closes is dropped.
 */
export function joinRings(ways) {
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];
  const left = ways.filter((w) => w.length > 1);
  const rings = [];
  while (left.length) {
    let ring = left.shift();
    while (!same(ring[0], ring[ring.length - 1])) {
      const end = ring[ring.length - 1];
      const k = left.findIndex((w) => same(w[0], end) || same(w[w.length - 1], end));
      if (k < 0) break;
      const [w] = left.splice(k, 1);
      ring = ring.concat(same(w[0], end) ? w.slice(1) : w.slice(0, -1).reverse());
    }
    if (ring.length >= 4 && same(ring[0], ring[ring.length - 1])) rings.push(ring);
  }
  return rings;
}

/** Twice the signed area of a ring (no repeated last point): positive when counter-clockwise. */
export function ringArea2(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  return a;
}

/** Whether point p is inside a ring, by ray casting. */
export function inRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The distance from point p to a ring's outline. */
export function distanceToRing(p, ring) {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], [bx, by] = ring[i];
    const dx = bx - ax, dy = by - ay;
    const t = dx || dy ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (dx * dx + dy * dy))) : 0;
    best = Math.min(best, Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy));
  }
  return best;
}

/** A ring cut to the square from 0 to w on both axes (Sutherland-Hodgman), without repeated points. */
export function clipToSquare(ring, w) {
  const cut = (pts, k, lim, above) => {
    const inside = (p) => (above ? p[k] >= lim : p[k] <= lim);
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      if (inside(a)) out.push(a);
      if (inside(a) !== inside(b)) {
        const t = (lim - a[k]) / (b[k] - a[k]);
        out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
      }
    }
    return out;
  };
  let pts = ring;
  for (const [k, lim, above] of [[0, 0, true], [0, w, false], [1, 0, true], [1, w, false]]) pts = cut(pts, k, lim, above);
  const out = pts.filter((p, i) => {
    const q = pts[(i + 1) % pts.length];
    return Math.abs(p[0] - q[0]) > 1e-6 || Math.abs(p[1] - q[1]) > 1e-6;
  });
  return out.length >= 3 ? out : null;
}

/** A ring cut to a convex polygon running counter-clockwise (Sutherland-Hodgman), without repeated points. */
export function clipToConvex(ring, clip) {
  let pts = ring;
  for (let k = 0; k < clip.length && pts.length; k++) {
    const a = clip[k], b = clip[(k + 1) % clip.length];
    const side = (p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]); // 0 or more on the inside
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length], sp = side(p), sq = side(q);
      if (sp >= 0) out.push(p);
      if ((sp >= 0) !== (sq >= 0)) {
        const t = sp / (sp - sq);
        out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
      }
    }
    pts = out;
  }
  const out = pts.filter((p, i) => {
    const q = pts[(i + 1) % pts.length];
    return Math.abs(p[0] - q[0]) > 1e-6 || Math.abs(p[1] - q[1]) > 1e-6;
  });
  return out.length >= 3 ? out : null;
}

/** Whether point p is strictly inside a convex polygon running counter-clockwise. */
const inConvex = (p, clip) => clip.every((a, k) => {
  const b = clip[(k + 1) % clip.length];
  return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 1e-9;
});

const NOT_BUILT = new Set(['no', 'roof', 'construction', 'proposed', 'demolished', 'destroyed']);

/**
 * Building footprints from an Overpass reply, in model millimetres (x east, y
 * north, the square's south-west corner at 0,0) and cut to the square. Each is
 * { rings, heightM }: the outline counter-clockwise, then any courtyards
 * clockwise, with heightM null where OSM has no height. Roofs on posts,
 * underground buildings and footprints too small to print are left out.
 * frame (from printFrame) places a turned print; pieces (from shapeOutline)
 * cut them to a shape instead, a footprint across two pieces in two parts.
 */
export function buildingFootprints(osm, bounds, widthMm, { frame = null, pieces = null } = {}) {
  const toMm = frame ? (g) => frame.toMm(g.lon, g.lat) : (g) => [((g.lon - bounds.west) / (bounds.east - bounds.west)) * widthMm,
    ((g.lat - bounds.south) / (bounds.north - bounds.south)) * widthMm];
  const square = [[0, 0], [widthMm, 0], [widthMm, widthMm], [0, widthMm]];
  const cuts = pieces ? pieces.map((piece) => ({ clip: (r) => clipToConvex(r, piece), within: (p) => inConvex(p, piece) }))
    : [{ clip: (r) => clipToSquare(r, widthMm), within: (p) => inConvex(p, square) }];
  const open = (ring) => ring.slice(0, -1); // drop the repeated closing point
  const out = [];
  for (const el of osm.elements || []) {
    const tags = el.tags || {};
    if (!tags.building || NOT_BUILT.has(tags.building) || tags.location === 'underground') continue;
    let outers = [], inners = [];
    if (el.type === 'way') {
      const g = (el.geometry || []).map(toMm);
      if (g.length >= 4 && g[0][0] === g[g.length - 1][0] && g[0][1] === g[g.length - 1][1]) outers = [open(g)];
    } else if (el.type === 'relation') {
      const role = (r) => joinRings((el.members || [])
        .filter((m) => m.type === 'way' && (m.role || 'outer') === r && m.geometry)
        .map((m) => m.geometry.map(toMm))).map(open);
      outers = role('outer');
      inners = role('inner');
    }
    const heightM = buildingHeight(tags);
    for (const outer of outers) {
      for (const { clip, within } of cuts) {
        const shell = clip(outer);
        if (!shell) continue;
        // A courtyard the edge cuts would touch the cut outline, so it is filled in instead.
        const holes = inners.filter((h) => inRing(h[0], outer) && h.every((p) => within(p))).map((h) => h.slice());
        const area = Math.abs(ringArea2(shell)) / 2 - holes.reduce((s, h) => s + Math.abs(ringArea2(h)) / 2, 0);
        if (area < MIN_FOOTPRINT_MM2) continue;
        if (ringArea2(shell) < 0) shell.reverse();
        for (const h of holes) if (ringArea2(h) > 0) h.reverse();
        out.push({ rings: [shell, ...holes], heightM });
      }
    }
  }
  return out;
}

const quantile = (values, q) => {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

/**
 * Stands each footprint on the n x n terrain grid (metres, row 0 north) and
 * finds the buildings the elevation data already holds.
 *
 * A building's ground is the terrain inside its footprint (the median of the
 * grid there), since the elevation data is bare earth under the buildings
 * OpenStreetMap maps in every city tried: Sunny Isles Beach, Midtown Miami,
 * Manhattan and Dubai Marina. A building is in the data when the terrain
 * inside it stands more than max(4 m, 40% of its height) above the upper
 * quartile of the terrain round a box padM outside it: a bump above nearly
 * everything around, which water or a highway ramp on one side can't fake.
 * Its ground is then the median of that ring instead, and the grid within
 * padM of it is lowered to that, so the building doesn't stand twice.
 *
 * Returns the grid, flattened where needed, liftM (how far the ground under
 * the buildings stands above the open ground near them, the median over
 * buildings, or null with too few to tell: over LIFTED_M, the elevation data
 * holds the whole city) and per building { rings, heightM, tagged, groundM,
 * inData }, heightM falling back to defaultM.
 */
export function placeBuildings(footprints, heights, n, { sideKm, widthMm, padM, defaultM }) {
  const step = widthMm / (n - 1);
  const mmPerM = widthMm / (sideKm * 1000);
  const padMm = padM * mmPerM;
  const node = (i, j) => heights[j * n + i];
  const at = (x, y) => { // bilinear on the grid, clamped to the square
    const gi = Math.max(0, Math.min(n - 1, x / step)), gj = Math.max(0, Math.min(n - 1, n - 1 - y / step));
    const i0 = Math.min(n - 2, Math.floor(gi)), j0 = Math.min(n - 2, Math.floor(gj));
    const ti = gi - i0, tj = gj - j0;
    return node(i0, j0) * (1 - ti) * (1 - tj) + node(i0 + 1, j0) * ti * (1 - tj) +
      node(i0, j0 + 1) * (1 - ti) * tj + node(i0 + 1, j0 + 1) * ti * tj;
  };
  // the grid nodes within a box, as [i, j, x, y]
  const nodesIn = (x0, y0, x1, y1) => {
    const list = [];
    for (let i = Math.max(0, Math.ceil(x0 / step)); i <= Math.min(n - 1, Math.floor(x1 / step)); i++) {
      for (let j = Math.max(0, Math.ceil(n - 1 - y1 / step)); j <= Math.min(n - 1, Math.floor(n - 1 - y0 / step)); j++) {
        list.push([i, j, i * step, (n - 1 - j) * step]);
      }
    }
    return list;
  };
  const placed = footprints.map(({ rings, heightM }) => {
    const outer = rings[0];
    const xs = outer.map((p) => p[0]), ys = outer.map((p) => p[1]);
    const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const [x0, y0, x1, y1] = [box[0] - padMm, box[1] - padMm, box[2] + padMm, box[3] + padMm];
    const around = [];
    for (let k = 0; k < 4; k++) {
      const t = k / 4;
      around.push(at(x0 + t * (x1 - x0), y0), at(x1, y0 + t * (y1 - y0)), at(x1 - t * (x1 - x0), y1), at(x0, y1 - t * (y1 - y0)));
    }
    const inside = nodesIn(...box).filter(([, , x, y]) => inRing([x, y], outer)).map(([i, j]) => node(i, j));
    const mid = outer.reduce((s, p) => [s[0] + p[0] / outer.length, s[1] + p[1] / outer.length], [0, 0]);
    const insideM = inside.length ? quantile(inside, 0.5) : at(...mid);
    const h = heightM ?? defaultM;
    const inData = insideM - quantile(around, 0.75) > Math.max(4, 0.4 * h);
    const groundM = inData ? quantile(around, 0.5) : insideM;
    return { rings, heightM: h, tagged: heightM != null, groundM, inData, box: [x0, y0, x1, y1], mid, insideM, measured: inside.length >= 2 };
  });
  const flat = heights.slice();
  for (const b of placed) {
    if (!b.inData) continue;
    for (const [i, j, x, y] of nodesIn(...b.box)) {
      if (inRing([x, y], b.rings[0]) || distanceToRing([x, y], b.rings[0]) <= padMm) {
        flat[j * n + i] = Math.min(flat[j * n + i], b.groundM);
      }
    }
  }
  // A city the elevation holds as a surface model lifts every building's
  // surroundings too, so no one building stands out (Mong Kok reads 11 to 52 m
  // over ground near 5 m). So compare the ground under each building with the
  // open ground, nothing built within 30 m, inside 150 m of it.
  const clearMm = 30 * mmPerM, nearMm = 150 * mmPerM;
  const built = new Uint8Array(n * n);
  for (const { rings: [outer] } of placed) {
    const xs = outer.map((p) => p[0]), ys = outer.map((p) => p[1]);
    for (const [i, j, x, y] of nodesIn(Math.min(...xs) - clearMm, Math.min(...ys) - clearMm, Math.max(...xs) + clearMm, Math.max(...ys) + clearMm)) {
      if (!built[j * n + i] && (inRing([x, y], outer) || distanceToRing([x, y], outer) < clearMm)) built[j * n + i] = 1;
    }
  }
  const lifts = [];
  for (const b of placed) {
    if (!b.measured) continue;
    const open = nodesIn(b.mid[0] - nearMm, b.mid[1] - nearMm, b.mid[0] + nearMm, b.mid[1] + nearMm)
      .filter(([i, j]) => !built[j * n + i]).map(([i, j]) => node(i, j));
    if (open.length >= 5) lifts.push(b.insideM - quantile(open, 0.5));
  }
  const liftM = lifts.length >= 5 ? quantile(lifts, 0.5) : null;
  return { heights: flat, liftM, buildings: placed.map(({ box, mid, insideM, measured, ...b }) => b) };
}

/** The convex hull of points, counter-clockwise (Andrew's monotone chain). */
export function convexHull(points) {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => {
    const h = [];
    for (const p of list) {
      while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop();
      h.push(p);
    }
    h.pop();
    return h;
  };
  return [...half(pts), ...half(pts.reverse())];
}

/** Whether triangles (three points each) close up: every edge in two of them, once each way. */
export function isClosed(tris) {
  const edges = new Map();
  for (let t = 0; t < tris.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = tris[t + k].join(','), b = tris[t + (k + 1) % 3].join(',');
      edges.set(`${a}>${b}`, (edges.get(`${a}>${b}`) || 0) + 1);
    }
  }
  for (const [e, count] of edges) {
    const [a, b] = e.split('>');
    if (count !== 1 || edges.get(`${b}>${a}`) !== 1) return false;
  }
  return tris.length > 0;
}

/**
 * A footprint raised from bottom to top as triangles: the roof and floor
 * from earcut, and the walls. The outline runs counter-clockwise and
 * courtyards clockwise, so every wall faces out of the solid.
 */
function prism(rings, bottom, top) {
  const tris = [];
  const tri = (a, b, c) => tris.push(a, b, c);
  const flat = [], holes = [];
  for (const r of rings) {
    if (flat.length) holes.push(flat.length / 2);
    for (const p of r) flat.push(p[0], p[1]);
  }
  const idx = earcut(flat, holes);
  if (!idx.length) return tris; // no roof, no solid: only walls, folded flat
  const pt = (k, z) => [flat[k * 2], flat[k * 2 + 1], z];
  for (let t = 0; t < idx.length; t += 3) {
    let [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]];
    // earcut doesn't promise a winding: make the roof counter-clockwise from above
    const cross = (flat[b * 2] - flat[a * 2]) * (flat[c * 2 + 1] - flat[a * 2 + 1]) - (flat[c * 2] - flat[a * 2]) * (flat[b * 2 + 1] - flat[a * 2 + 1]);
    if (cross < 0) [b, c] = [c, b];
    tri(pt(a, top), pt(b, top), pt(c, top));
    tri(pt(a, bottom), pt(c, bottom), pt(b, bottom));
  }
  for (const r of rings) {
    for (let k = 0; k < r.length; k++) {
      const p = r[k], q = r[(k + 1) % r.length];
      const b0 = [p[0], p[1], bottom], b1 = [q[0], q[1], bottom], t0 = [p[0], p[1], top], t1 = [q[0], q[1], top];
      tri(b0, b1, t1);
      tri(b0, t1, t0);
    }
  }
  return tris;
}

/**
 * Each placed building as its own closed solid, as STL triangles (three
 * points each) to add to the terrain's. The solid's floor sits just under the
 * lowest terrain beneath it, and its roof is its ground plus its height, at
 * the land's height stretch. zMm is the terrain in mm and toMm turns metres
 * into model height the same way (both from printHeights).
 */
export function buildingTriangles(buildings, zMm, n, { widthMm, toMm, mmPerMetre, exaggeration }) {
  const step = widthMm / (n - 1);
  const tris = [];
  for (const { rings, heightM, groundM } of buildings) {
    const outer = rings[0];
    const xs = outer.map((p) => p[0]), ys = outer.map((p) => p[1]);
    // the terrain over a grid cell is never below its lowest corner
    let low = Infinity;
    for (let i = Math.max(0, Math.floor(Math.min(...xs) / step)); i <= Math.min(n - 1, Math.ceil(Math.max(...xs) / step)); i++) {
      for (let j = Math.max(0, Math.floor(n - 1 - Math.max(...ys) / step)); j <= Math.min(n - 1, Math.ceil(n - 1 - Math.min(...ys) / step)); j++) {
        low = Math.min(low, zMm[j * n + i]);
      }
    }
    const bottom = Math.max(0, low - 0.2);
    const top = Math.max(bottom + 0.4, toMm(groundM) + heightM * mmPerMetre * exaggeration);
    // A broken outline in OSM (crossing itself, or courtyards touching it) can't be
    // closed: try it without its courtyards, then as the outline's convex hull.
    // A sliver with no area closes no way at all, and is left out.
    const solid = [rings, [rings[0]], [convexHull(rings[0])]].map((r) => prism(r, bottom, top)).find(isClosed) || [];
    for (const p of solid) tris.push(p);
  }
  return tris;
}

// ---------- roads ----------

/**
 * The road classes printed, biggest first, each with its width and its level
 * by default (mm on the model, up). A 30 m motorway is 0.36 mm across at 10
 * km on 120 mm, under the nozzle, so widths are set on the model rather than
 * the ground; widthM is a real carriageway, which takes over on prints small
 * enough for it to be wider.
 */
export const ROAD_CLASSES = {
  motorway: { widthMm: 1.6, liftMm: 1.2, widthM: 25 },
  trunk: { widthMm: 1.2, liftMm: 0.8, widthM: 20 },
  primary: { widthMm: 0.8, liftMm: 0.4, widthM: 14 },
  secondary: { widthMm: 0.6, liftMm: 0.4, widthM: 10 },
};
/** The main road classes, fetched as one; secondary roads are fetched on their own, only when asked for. */
export const MAIN_ROADS = ['motorway', 'trunk', 'primary'];
/**
 * The largest print each road class comes from OpenStreetMap on (km across).
 * Overpass's replies round Chicago, one query each on 2026-12-26 (seconds to
 * the last byte, MB of JSON, MB as sent):
 *
 *   motorway and trunk   25 km  1.4 s   1.1 MB  0.1    40 km  1.4 s   1.8 MB  0.2
 *                        80 km  1.7 s   4.8 MB  0.6   160 km  2.0 s   7.6 MB  0.9
 *                       320 km  2.8 s  16.4 MB  2.1
 *   primary              80 km  3.7 s  15.3 MB  1.6
 *
 * So motorways and trunk roads stop at 200 km, about 10 MB there, which leaves
 * room for denser country and a busier hour. Primary roads are three times the
 * two together at 80 km, so they stay at 50. Secondary roads weren't timed.
 */
export const ROAD_MAX_KM = { motorway: 200, trunk: 200, primary: 50, secondary: 25 };
/** Past this many km across no class comes from OpenStreetMap, and a print has Natural Earth's motorways instead. */
export const OSM_ROADS_MAX_KM = Math.max(...Object.values(ROAD_MAX_KM));
/**
 * Natural Earth's motorways, for prints past OSM_ROADS_MAX_KM: their width and
 * level by default (mm on the model), and their file, made by scripts/roads.mjs.
 * Half a motorway's usual width, as 1.6 mm is 64 km of ground on a print of the US.
 */
export const FAR_ROADS = { widthMm: 0.8, liftMm: 0.8, file: 'roads-motorways.json' };
/** Where they come from, for a print's table and KML. */
export const FAR_ROADS_SOURCE = 'Natural Earth 1:10m (public domain)';

/** What roads a print sideKm across can have: the classes, and whether they are Natural Earth's (far) or OpenStreetMap's. */
export function roadsAt(sideKm) {
  const far = sideKm > OSM_ROADS_MAX_KM;
  return { far, classes: far ? ['motorway'] : Object.keys(ROAD_CLASSES).filter((cls) => sideKm <= ROAD_MAX_KM[cls]) };
}

/**
 * A print's roads from the Print tab's inputs: mode, the Roads menu's choice
 * (none, osm or secondary), and levels and widths, each { class: mm } with far
 * for Natural Earth's motorways. Returns { roadMm, roadWidthMm } by class, with
 * 0 for a class not asked for or too much for a print sideKm across.
 */
export function roadSettings(sideKm, mode, levels, widths) {
  const { far, classes } = roadsAt(sideKm), from = (cls) => (far && cls === 'motorway' ? 'far' : cls);
  const on = (cls) => mode !== 'none' && classes.includes(cls) && (cls !== 'secondary' || mode === 'secondary');
  const each = (value) => Object.fromEntries(Object.keys(ROAD_CLASSES).map((cls) => [cls, value(cls)]));
  return { roadMm: each((cls) => (on(cls) ? levels[from(cls)] : 0)), roadWidthMm: roadWidths(each((cls) => widths[from(cls)])) };
}

/**
 * What a saved print's roads put in those inputs: { mode, levels, widths,
 * landBridges }, holding only what is to change (landBridges null to leave it).
 * A file without roads changes the menu, and the widths it has. One too big
 * for a class puts that class back at its default, for when the print is made smaller.
 */
export function roadInputs({ sideKm, roadMm, roadWidthMm, landBridges }) {
  const { far, classes } = roadsAt(sideKm), any = anyLevel(roadMm), big = sideKm > ROAD_MAX_KM.primary;
  const levels = {}, widths = {}, mm = roadWidths(roadWidthMm);
  for (const cls of Object.keys(ROAD_CLASSES)) {
    const to = far && cls === 'motorway' ? 'far' : cls;
    if (any && classes.includes(cls) && (roadMm[cls] || cls !== 'secondary')) levels[to] = roadMm[cls];
    else if (any && big) levels[cls] = ROAD_LEVELS[cls];
    // a far print's file without roads has a motorway width nobody chose for it
    if (!far || any) widths[to] = mm[cls];
  }
  if (far && any) Object.assign(levels, { motorway: ROAD_LEVELS.motorway }), Object.assign(widths, { motorway: ROAD_WIDTHS.motorway });
  return { mode: !any ? 'none' : roadMm.secondary ? 'secondary' : 'osm', levels, widths, landBridges: any ? !big && Boolean(landBridges) : null };
}

/** The classes in each kind of saved road cell: the main roads and secondary ones apart, and highways for prints too big for primary roads. */
export const ROAD_CELLS = { roads: MAIN_ROADS, highways: ['motorway', 'trunk'], secondary: ['secondary'] };

/** The kinds of road cell a print sideKm across reads for its levels: none for one whose motorways are Natural Earth's. */
export function roadCells(sideKm, roadMm) {
  const { far, classes } = roadsAt(sideKm);
  if (far) return [];
  const main = classes.includes('primary') ? 'roads' : 'highways';
  return [main, 'secondary'].filter((kind) => ROAD_CELLS[kind].some((cls) => roadMm[cls]));
}

/** How far a road may move (mm on the model) when its bends are simplified: past the primary roads' cap, where OpenStreetMap's points lie far closer than a print can show. */
export const roadSimplifyMm = (sideKm) => (sideKm > ROAD_MAX_KM.primary ? 0.1 : 0);
/** A road's top follows the ground averaged over this far either way along it (mm on the model), so it reads as graded. */
export const ROAD_SMOOTH_MM = 1.5;
/**
 * How far a road class, kind of water, track or shoreline can be raised or
 * sunk, in mm on the model either way.
 */
export const LEVEL_MAX_MM = 10;

/**
 * A level typed in, as mm on the model: positive raises, negative sinks, 0
 * (or nothing typed) leaves it out. "+1.2", "-0.6 mm" and "-0,6" all read;
 * it is held to LEVEL_MAX_MM either way and to 0.01 mm. null when the text
 * isn't a number.
 */
export function parseLevelMm(text) {
  const t = String(text ?? '').trim().replace(/\s*mm$/i, '').replace(',', '.').replace(/^−/, '-');
  if (!t) return 0;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  const mm = Math.max(-LEVEL_MAX_MM, Math.min(LEVEL_MAX_MM, Math.round(Number(t) * 100) / 100));
  return mm || 0; // never -0
}
/**
 * The narrowest and widest a road class can be typed (mm on the model). Not
 * measured: under 0.2 mm is half a 0.4 mm nozzle's line, and past 5 mm a road
 * is a wall across a small print.
 */
export const ROAD_WIDTH_MIN_MM = 0.2;
export const ROAD_WIDTH_MAX_MM = 5;
/** Each road class's width on the model by default (mm), from ROAD_CLASSES. */
export const ROAD_WIDTHS = Object.fromEntries(Object.entries(ROAD_CLASSES).map(([cls, c]) => [cls, c.widthMm]));

/**
 * A road width typed in, as mm on the model: "0.6", "0.6 mm" and "0,6" all
 * read; it is held between ROAD_WIDTH_MIN_MM and ROAD_WIDTH_MAX_MM and to
 * 0.01 mm. null when the text is blank or isn't a number.
 */
export function parseRoadWidthMm(text) {
  const t = String(text ?? '').trim().replace(/\s*mm$/i, '').replace(',', '.');
  if (!/^\+?(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  return clampRoadWidth(Number(t));
}

/** A width held between ROAD_WIDTH_MIN_MM and ROAD_WIDTH_MAX_MM, to 0.01 mm. */
const clampRoadWidth = (mm) => Math.max(ROAD_WIDTH_MIN_MM, Math.min(ROAD_WIDTH_MAX_MM, Math.round(mm * 100) / 100));

/**
 * Each road class's width on the model (mm), as { class: mm }: the class's
 * own in widths when it is a finite number (not text), held between ROAD_WIDTH_MIN_MM
 * and ROAD_WIDTH_MAX_MM, and its ROAD_CLASSES widthMm otherwise.
 */
export function roadWidths(widths = {}) {
  return Object.fromEntries(Object.keys(ROAD_CLASSES).map((cls) => {
    const mm = widths?.[cls];
    return [cls, typeof mm === 'number' && Number.isFinite(mm) ? clampRoadWidth(mm) : ROAD_WIDTHS[cls]];
  }));
}

/** Each road class's level by default (raised), and no roads at all. */
export const ROAD_LEVELS = Object.fromEntries(Object.entries(ROAD_CLASSES).map(([cls, c]) => [cls, c.liftMm]));
export const NO_ROADS = Object.fromEntries(Object.keys(ROAD_CLASSES).map((cls) => [cls, 0]));
/** The kinds of water printed, biggest first: areas of still water, rivers mapped as areas, and rivers mapped only as lines. */
export const WATER_KINDS = { lakes: 'Lakes', wide: 'Wide rivers', narrow: 'Narrow rivers' };
/** Each kind of water's level by default (sunk), and no water at all. */
export const WATER_LEVELS = { lakes: -0.6, wide: -0.6, narrow: -0.6 };
export const NO_WATER = { lakes: 0, wide: 0, narrow: 0 };
/** True when any class or kind of a set of levels prints. */
export const anyLevel = (levels) => Object.values(levels || {}).some((v) => v !== 0);

/** The Overpass query for every road of the classes (the main ones unless told) in a lon/lat box, or in any of a list of them, with its line. */
export function overpassRoadsQuery(b, classes = MAIN_ROADS) {
  const parts = overpassBoxes(b).map((box) => `way["highway"~"^(${classes.join('|')})$"](${box});`);
  return `[out:json][timeout:90];(${parts.join('')});out geom;`;
}

/**
 * Lines that meet end to end joined into longer ones, either way round.
 * Points are [x, y] pairs matched exactly. Where three or more lines meet,
 * which two join is the first found.
 */
export function joinLines(lines) {
  const left = lines.filter((l) => l.length > 1), used = new Uint8Array(left.length), ends = new Map();
  const key = (p) => `${p[0] + 0},${p[1] + 0}`;
  left.forEach((l, k) => {
    for (const p of [l[0], l.at(-1)]) {
      const at = ends.get(key(p));
      if (at) at.push(k); else ends.set(key(p), [k]);
    }
  });
  /** The first line not yet used with an end at p, or Infinity; those used are dropped from the front as they are met. */
  const first = (p) => {
    const at = ends.get(key(p));
    while (at.length && used[at[0]]) at.shift();
    return at.length ? at[0] : Infinity;
  };
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];
  const out = [];
  left.forEach((start, s) => {
    if (used[s]) return;
    used[s] = 1;
    // the points past the start's own end, and those before its head, last first
    const on = start.slice(), back = [];
    for (;;) {
      const end = on.at(-1), head = back.length ? back.at(-1) : on[0];
      if (same(head, end)) break; // a loop
      const k = Math.min(first(end), first(head));
      if (k === Infinity) break;
      used[k] = 1;
      const l = left[k];
      if (same(l[0], end)) for (let i = 1; i < l.length; i++) on.push(l[i]);
      else if (same(l.at(-1), end)) for (let i = l.length - 2; i >= 0; i--) on.push(l[i]);
      else if (same(l.at(-1), head)) for (let i = l.length - 2; i >= 0; i--) back.push(l[i]);
      else for (let i = 1; i < l.length; i++) back.push(l[i]);
    }
    out.push(back.length ? [...back.reverse(), ...on] : on);
  });
  return out;
}

/**
 * A line cut to a convex polygon running counter-clockwise (Cyrus-Beck on
 * each segment), as the runs of it inside. Points may carry more than x and y,
 * which is cut in proportion.
 */
export function clipLine(line, clip) {
  const runs = [];
  let run = null;
  for (let s = 0; s + 1 < line.length; s++) {
    const p = line[s], q = line[s + 1];
    let t0 = 0, t1 = 1;
    for (let k = 0; k < clip.length && t0 <= t1; k++) {
      const a = clip[k], b = clip[(k + 1) % clip.length];
      const side = (r) => (b[0] - a[0]) * (r[1] - a[1]) - (b[1] - a[1]) * (r[0] - a[0]); // 0 or more on the inside
      const sp = side(p), sq = side(q);
      if (sp < 0 && sq < 0) t1 = -1;
      else if (sp < 0) t0 = Math.max(t0, sp / (sp - sq));
      else if (sq < 0) t1 = Math.min(t1, sp / (sp - sq));
    }
    if (t0 > t1) { run = null; continue; }
    // a planned road's points (x, y and more) come through exactly, so what shares one is still found
    const at = (t) => (t === 1 && q.length > 2 ? q.slice() : p.map((v, i) => v + t * (q[i] - v)));
    if (!run || t0 > 0) { run = [at(t0)]; runs.push(run); }
    run.push(at(t1));
    if (t1 < 1) run = null;
  }
  return runs.map((r) => r.filter((p, i) => !i || Math.hypot(p[0] - r[i - 1][0], p[1] - r[i - 1][1]) > 1e-6)).filter((r) => r.length > 1);
}

/** A line's length. */
export const lineLength = (line) => line.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - line[i - 1][0], p[1] - line[i - 1][1]) : 0), 0);

/**
 * Motorway, trunk, primary and secondary roads from an Overpass reply, in model
 * millimetres (x east, y north, the square's south-west corner at 0,0) and
 * cut to the square, as { cls, line }; a run shorter than its class's width
 * in widths (mm, ROAD_WIDTHS by default) is dropped. Ways of a class that meet end to end
 * are joined first, so a road is one solid rather than a string of them.
 * Tunnels and covered roads are left out; ramps (the _link classes) aren't
 * asked for. frame and pieces place and cut them as buildingFootprints does.
 * simplifyMm is how far a joined road may move to spare it points, 0 for none.
 */
export function roadLines(osm, bounds, widthMm, { frame = null, pieces = null, widths = ROAD_WIDTHS, simplifyMm = 0 } = {}) {
  const toMm = frame ? (g) => frame.toMm(g.lon, g.lat) : (g) => [((g.lon - bounds.west) / (bounds.east - bounds.west)) * widthMm,
    ((g.lat - bounds.south) / (bounds.north - bounds.south)) * widthMm];
  const byClass = new Map(Object.keys(ROAD_CLASSES).map((c) => [c, []]));
  for (const { cls, line } of roadWays(osm, toMm)) byClass.get(cls).push(line);
  const roads = [...byClass].flatMap(([cls, ways]) => joinLines(ways).map((line) => ({ cls, line: simplifyMm ? simplifyLine(line, simplifyMm) : line })));
  return cutRoads(roads, widthMm, pieces, widths);
}

/**
 * Natural Earth's motorways on a whole print, its pieces together, in mm from
 * its lower left corner, as { cls, line }: done once a build, for farRoadLines
 * to cut to each piece. plan is piecePlan's, lines are readBorders', and those
 * past borderZoom for the scale are left out, as a country's state lines are,
 * and so is a ring road too small to have a middle.
 */
export function layFarRoads(lines, plan, { mmPerMetre, widthMm = FAR_ROADS.widthMm }) {
  const zoom = borderZoom(mmPerMetre);
  return layLines(lines.filter((l) => l.zoom <= zoom), plan, nearPrint(plan), widthMm).filter((line) => !tinyLoop(line, widthMm)).map((line) => ({ cls: 'motorway', line }));
}

/** layFarRoads' roads on one piece, whose lower left corner is x0, y0 mm from the print's, cut to it as roadLines cuts roads. */
export function farRoadLines(laid, { x0 = 0, y0 = 0, widthMm, pieces = null, widths = ROAD_WIDTHS }) {
  return cutRoads(laid.map(({ cls, line }) => ({ cls, line: line.map(([x, y]) => [x - x0, y - y0]) })), widthMm, pieces, widths);
}

/** The roads of an Overpass reply that can print, a way each, as { cls, line, tags }, line placed by toMm({ lon, lat }). */
function roadWays(osm, toMm) {
  return (osm.elements || []).filter(({ type, tags = {}, geometry }) => type === 'way' && Object.hasOwn(ROAD_CLASSES, tags.highway) && geometry
    && !(tags.tunnel && tags.tunnel !== 'no') && tags.covered !== 'yes' && tags.area !== 'yes')
    .map(({ tags, geometry }) => ({ cls: tags.highway, line: geometry.map(toMm), tags }));
}

/** Roads cut to a square widthMm across, or to its pieces (convex), each run keeping its road's fields; one shorter than its width is dropped. */
function cutRoads(roads, widthMm, pieces, widths) {
  const clips = pieces || [[[0, 0], [widthMm, 0], [widthMm, widthMm], [0, widthMm]]];
  return roads.flatMap((road) => clips.flatMap((clip) => clipLine(road.line, clip)
    .filter((run) => lineLength(run) >= (widths[road.cls] ?? ROAD_WIDTHS[road.cls])).map((line) => ({ ...road, line }))));
}

/** A bridge's deck, from its top down to its open underside (mm on the model). */
export const BRIDGE_DECK_MM = 0.6;
/**
 * The longest open span between piers (mm on the model). Measured on
 * 2026-11-06 with the bridge ladder, printed without supports: 20 mm printed
 * clean, 25 and 30 mm sagged. A longer crossing stands on piers spaced evenly,
 * no further apart than this.
 */
export const BRIDGE_SPAN_MM = 20;
/** A pier's length along the road (mm on the model), filled down to the riverbed. */
export const PIER_MM = 1;
/**
 * A bridge over land is open underneath only where its deck clears the ground
 * and any road below by this much (mm on the model), and filled where it
 * doesn't: it is what the bridge test's spans clear, and a thinner slit would
 * likely close up. An overpass on flat ground clears it by 1 mm, so it is solid.
 */
export const BRIDGE_CLEAR_MM = 1.2;
/** How far a bridge's deck stands over the top of a road it crosses (mm on the model): two 0.2 mm layers. */
export const BRIDGE_OVER_MM = 0.4;
/** The slope of the ramps up to a deck raised over another road: 1 mm up in this many along. */
export const BRIDGE_RAMP = 3;

/**
 * Each road as its own closed solid, as STL triangles (three points each) to
 * add to the terrain's: a ribbon its class's width, whose top is the ground
 * along it, averaged over ROAD_SMOOTH_MM either way, plus its class's level
 * in levels (a track: its own width and level), and whose floor sits just
 * under the lowest terrain beneath it, so nothing floats. The top stays at least 0.2 mm over the terrain under it, so
 * a road in a cutting still shows. Classes whose level isn't up are left to
 * carveRoads. zMm is the terrain in mm (row 0 north); mmPerMetre is model mm
 * per metre of ground across (both from printHeights).
 *
 * water, a Uint8Array with a 1 for each grid point of sunk water, makes the
 * road a bridge where it crosses it: the ground along the road is averaged
 * over the land only, the top runs straight from one bank's top to the
 * other's, and the floor is BRIDGE_DECK_MM under the top, so the water shows
 * under the deck rather than the road damming it. A crossing longer than
 * BRIDGE_SPAN_MM stands on piers (PIER_MM long, down to the bed) at most that
 * far apart. A crossing that runs off the print keeps its one bank's level.
 *
 * A road from planBridges (cut by plannedRoads) takes its top from the plan
 * where it is on a bridge or raised for one, and is open under a bridge only
 * where that clears the ground and any road below by BRIDGE_CLEAR_MM. bridges
 * ({ plan, at }), for tracks, has a raised track that runs along such a road
 * ride on its deck rather than lie buried under it.
 */
export function roadTriangles(roads, zMm, n, { widthMm, mmPerMetre, levels = ROAD_LEVELS, widths = ROAD_WIDTHS, water = null, bridges = null }) {
  const step = widthMm / (n - 1), ground = gridGround(zMm, n, widthMm, water);
  const tris = [];
  for (const way of roads) {
    const liftMm = wayLevel(way, levels);
    if (liftMm <= 0) continue;
    const pts = roadPoints(way.line, step);
    const m = pts.length;
    if (m < 2) continue;
    const half = wayHalf(way, mmPerMetre, widths);
    const decks = way.deck ? pts.map((p) => way.deck(p[2])) : null;
    const { along, wet, off, sides, tops, bottoms, highs } = roadSection(pts, half, liftMm, ground, decks && decks.map((d) => d.over));
    if (decks) decks.forEach((d, k) => { if (d.top != null) tops[k] = Math.max(d.top, highs[k] + 0.2, bottoms[k] + 0.4); });
    else if (wet) levelDecks(along, wet, tops);
    if (off) {
      openDecks(along, off.map((v, k) => v && (Boolean(wet?.[k]) || tops[k] - BRIDGE_DECK_MM - Math.max(highs[k], decks[k].under) >= BRIDGE_CLEAR_MM)), tops, bottoms);
    }
    if (bridges) rideDecks(pts, along, bridges, tops, bottoms);
    // counter-clockwise looking back along the road: top left, top right, bottom right, bottom left
    const sections = sides.map(([L, R], k) => [[L[0], L[1], tops[k]], [R[0], R[1], tops[k]], [R[0], R[1], bottoms[k]], [L[0], L[1], bottoms[k]]]);
    for (let k = 0; k + 1 < m; k++) {
      const a = sections[k], b = sections[k + 1];
      for (let r = 0; r < 4; r++) {
        const r1 = (r + 1) % 4;
        tris.push(a[r], a[r1], b[r1], a[r], b[r1], b[r]);
      }
    }
    const s0 = sections[0], s1 = sections[m - 1];
    tris.push(s0[0], s0[2], s0[1], s0[0], s0[3], s0[2]); // the start, facing back
    tris.push(s1[0], s1[1], s1[2], s1[0], s1[2], s1[3]); // the end, facing on
  }
  return tris;
}

/**
 * The ground of one square's grid (zMm, row 0 north) as roads read it: at,
 * its height at a point (mm); span, the lowest and highest corner of the grid
 * cell under it, which the terrain over the cell lies between; and wet,
 * whether it is over sunk water (null with none).
 */
function gridGround(zMm, n, widthMm, water = null) {
  const step = widthMm / (n - 1);
  return {
    at: (x, y) => gridAt(zMm, n, widthMm, x, y),
    span: (x, y) => {
      const i = Math.max(0, Math.min(n - 2, Math.floor(x / step))), j = Math.max(0, Math.min(n - 2, Math.floor(n - 1 - y / step)));
      const zs = [zMm[j * n + i], zMm[j * n + i + 1], zMm[(j + 1) * n + i], zMm[(j + 1) * n + i + 1]];
      return [Math.min(...zs), Math.max(...zs)];
    },
    wet: water && ((x, y) => water[nearestPoint(x, y, n, step)] === 1),
  };
}

/**
 * A road's sides ([left, right] at each of its points), tops, bottoms, and
 * highest ground under it, before any deck is levelled; its distance along;
 * and which points are over sunk water (wet, null for none) and off the
 * ground (off: wet, or marked in over, on a bridge).
 */
function roadSection(pts, half, liftMm, ground, over = null) {
  const dir = (a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; return [dx / l, dy / l]; };
  const m = pts.length, along = alongLine(pts);
  const wet = ground.wet ? pts.map(([x, y]) => ground.wet(x, y)) : null;
  const off = over ? over.map((v, k) => v || Boolean(wet?.[k])) : wet;
  const smooth = roadGround(pts, ground, off);
  const sides = [], tops = [], bottoms = [], highs = [];
  for (let k = 0; k < m; k++) {
    // the point's left is square to the mean of the directions either side, pushed out at a bend so the sides stay parallel
    const d0 = dir(pts[Math.max(0, k - 1)], pts[k === 0 ? 1 : k]), d1 = dir(pts[k === m - 1 ? m - 2 : k], pts[Math.min(m - 1, k + 1)]);
    let tx = d0[0] + d1[0], ty = d0[1] + d1[1];
    const tl = Math.hypot(tx, ty);
    if (tl < 1e-9) [tx, ty] = d1; else { tx /= tl; ty /= tl; }
    const miter = 1 / Math.max(0.5, tx * d1[0] + ty * d1[1]); // at most twice out, at a hairpin
    const ox = -ty * half * miter, oy = tx * half * miter;
    const [x, y] = pts[k];
    const L = [x + ox, y + oy], R = [x - ox, y - oy];
    const spans = [ground.span(x, y), ground.span(...L), ground.span(...R)];
    const bottom = Math.max(0, Math.min(...spans.map((s) => s[0])) - 0.2);
    sides.push([L, R]);
    bottoms.push(bottom);
    highs.push(Math.max(...spans.map((s) => s[1])));
    tops.push(Math.max(smooth[k] + liftMm, highs[k] + 0.2, bottom + 0.4));
  }
  return { along, wet, off, sides, tops, bottoms, highs };
}

/** A way's level: its own levelMm (a track's), or its class's in levels. */
const wayLevel = (way, levels) => way.levelMm ?? levels[way.cls] ?? 0;

/**
 * Half a way's width on the model: its own widthMm (a track's), or its
 * class's in widths (ROAD_WIDTHS by default), or the real carriageway where
 * that is wider.
 */
function wayHalf(way, mmPerMetre, widths = ROAD_WIDTHS) {
  if (way.widthMm) return way.widthMm / 2;
  const { widthM } = ROAD_CLASSES[way.cls];
  return Math.max(widths[way.cls] ?? ROAD_WIDTHS[way.cls], widthM * mmPerMetre) / 2;
}

/** A road line's points at most step apart, keeping the line's own corners, and at least two parts to a leg that split(a, b) picks. */
function roadPoints(line, step, split = null) {
  const pts = [line[0]];
  for (let k = 1; k < line.length; k++) {
    const a = line[k - 1], b = line[k];
    const parts = Math.max(split?.(a, b) ? 2 : 1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let s = 1; s <= parts; s++) pts.push(a.map((v, i) => v + ((b[i] - v) * s) / parts));
  }
  return pts;
}

/** The distance along a line at each of its points, from its start. */
function alongLine(pts) {
  const along = [0];
  for (let k = 1; k < pts.length; k++) along.push(along[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]));
  return along;
}

/** The index of the grid point nearest a point on the model (row 0 north). */
const nearestPoint = (x, y, n, step) => Math.max(0, Math.min(n - 1, Math.round(n - 1 - y / step))) * n + Math.max(0, Math.min(n - 1, Math.round(x / step)));

/**
 * The ground under each of a road's points, averaged over ROAD_SMOOTH_MM
 * either way along it, as a sliding window. Points marked in wet (over water)
 * count only where the window holds no dry ground, so a bank isn't pulled
 * down by the water beside it.
 */
function roadGround(pts, groundOf, wet = null) {
  const m = pts.length;
  const along = alongLine(pts);
  const ground = pts.map(([x, y]) => groundOf.at(x, y));
  const out = [];
  let lo = 0, hi = 0, sum = 0, count = 0, dry = 0, dryCount = 0;
  for (let k = 0; k < m; k++) {
    for (; hi < m && along[hi] <= along[k] + ROAD_SMOOTH_MM; hi++) {
      sum += ground[hi]; count++;
      if (!wet?.[hi]) { dry += ground[hi]; dryCount++; }
    }
    for (; along[lo] < along[k] - ROAD_SMOOTH_MM; lo++) {
      sum -= ground[lo]; count--;
      if (!wet?.[lo]) { dry -= ground[lo]; dryCount--; }
    }
    out.push(dryCount ? dry / dryCount : sum / count);
  }
  return out;
}

/** Calls each(a, b, before, after) for every run of points marked in flags: its first and last, and the points either side, null past an end. */
function eachRun(flags, each) {
  const m = flags.length;
  for (let a = 0; a < m; a++) {
    if (!flags[a]) continue;
    let b = a;
    while (b + 1 < m && flags[b + 1]) b++;
    each(a, b, a > 0 ? a - 1 : null, b + 1 < m ? b + 1 : null);
    a = b;
  }
}

/**
 * Levels each run of a road's points off the ground, in place: tops run
 * straight between the tops of the points either side (or level with the one
 * there is), never lower than the top the point had.
 */
function levelDecks(along, off, tops) {
  eachRun(off, (a, b, before, after) => {
    const deckAt = (k) => before != null && after != null
      ? tops[before] + ((tops[after] - tops[before]) * (along[k] - along[before])) / (along[after] - along[before])
      : before != null ? tops[before] : after != null ? tops[after] : Math.max(...tops.slice(a, b + 1));
    for (let k = a; k <= b; k++) tops[k] = Math.max(tops[k], deckAt(k));
  });
}

/**
 * Opens each run of a road's points marked in open, in place: bottoms rise to
 * BRIDGE_DECK_MM under the tops, except at piers, spaced evenly no more than
 * BRIDGE_SPAN_MM apart, which keep the bottom they had.
 */
function openDecks(along, open, tops, bottoms) {
  eachRun(open, (a, b, before, after) => {
    const from = along[before ?? a], spanMm = along[after ?? b] - from;
    const spans = Math.ceil(spanMm / BRIDGE_SPAN_MM - 1e-9);
    const piers = [];
    for (let s = 1; s < spans; s++) piers.push(from + (spanMm * s) / spans);
    for (let k = a; k <= b; k++) {
      if (!piers.some((p) => Math.abs(along[k] - p) <= PIER_MM / 2)) bottoms[k] = Math.max(bottoms[k], tops[k] - BRIDGE_DECK_MM);
    }
  });
}

/** A line's box, [west, south, east, north]. */
const lineBox = (line) => line.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);

/** The legs of roads' lines ({ pts }) by where they are: near(box) gives each [road, leg] that may meet a box, once. */
function legIndex(roads, cellMm = 4) {
  const cells = new Map();
  const over = ([w, s, e, n], each) => {
    for (let x = Math.floor(w / cellMm); x <= Math.floor(e / cellMm); x++) for (let y = Math.floor(s / cellMm); y <= Math.floor(n / cellMm); y++) each(`${x},${y}`);
  };
  for (const road of roads) {
    for (let k = 0; k + 1 < road.pts.length; k++) {
      const leg = [road, k];
      over(lineBox([road.pts[k], road.pts[k + 1]]), (key) => { if (cells.has(key)) cells.get(key).push(leg); else cells.set(key, [leg]); });
    }
  }
  return (box) => {
    const found = new Set();
    over(box, (key) => { for (const leg of cells.get(key) || []) found.add(leg); });
    return found;
  };
}

/** A point's key, for finding where ways share one. */
const nodeKey = (p) => `${p[0]},${p[1]}`;

/**
 * The raised roads' bridges over land (ways tagged bridge=*) as level decks,
 * worked out over the whole print before any of it is cut to pieces, so both
 * sides of a cut agree. grids are the print's squares, each { x0, y0, mm,
 * water }: its south-west corner on the whole print, its terrain in mm, and
 * its sunk water (roadTriangles' water). toMm places { lon, lat } on the
 * whole print.
 *
 * - A bridge runs straight between the roads' tops at its ends, through
 *   changes of road class; where bridges fork, the fork's height is weighed
 *   between the ends it leads to. One that runs off the print keeps the level
 *   of the end that is on it.
 * - A bridge is raised, all of it alike, to stand BRIDGE_OVER_MM over each
 *   raised road it crosses that is on no bridge, or on one of a lower layer
 *   (1 where OSM has none). Ways that share a point there meet, and don't cross.
 * - What a raised road joins is raised as much there, and ramps down away
 *   from it, 1 mm in BRIDGE_RAMP.
 *
 * Returns { roads, along }: roads for plannedRoads, each { cls, line, deck },
 * line's points [x, y, s] with s the distance along the road, and deck(s) its
 * { top, over, under }: its top in mm (null where the bridges leave it alone),
 * whether it is on a bridge, and the top of the road under it (-Infinity for
 * none); and along(x, y, dir), for rideDecks.
 */
export function planBridges(osm, grids, n, { widthMm, mmPerMetre, toMm, levels = ROAD_LEVELS, widths = ROAD_WIDTHS }) {
  const step = widthMm / (n - 1);
  // the box round the squares, whose corner needn't be 0, 0: a set taller than it is wide starts under it
  const [west, south] = [Math.min(...grids.map((g) => g.x0)), Math.min(...grids.map((g) => g.y0))];
  const [east, north] = [Math.max(...grids.map((g) => g.x0)) + widthMm, Math.max(...grids.map((g) => g.y0)) + widthMm];
  const grounds = grids.map((g) => ({ ...g, ...gridGround(g.mm, n, widthMm, g.water) }));
  const mid = widthMm / 2;
  const gridOf = (x, y) => grounds.reduce((a, b) => (Math.max(Math.abs(x - b.x0 - mid), Math.abs(y - b.y0 - mid)) < Math.max(Math.abs(x - a.x0 - mid), Math.abs(y - a.y0 - mid)) - 1e-9 ? b : a));
  const onGrid = (what) => (x, y) => { const g = gridOf(x, y); return g[what] ? g[what](x - g.x0, y - g.y0) : false; };
  const ground = { at: onGrid('at'), span: onGrid('span'), wet: grids.some((g) => g.water) ? onGrid('wet') : null };

  // which ways are bridges, by leg, and what meets at each point
  const layerOf = new Map(), meets = new Map(), byClass = new Map(Object.keys(ROAD_CLASSES).map((c) => [c, []]));
  const legKey = (a, b) => `${nodeKey(a)}|${nodeKey(b)}`;
  for (const { cls, line, tags } of roadWays(osm, toMm)) {
    byClass.get(cls).push(line);
    if (!(levels[cls] > 0)) continue;
    const bridge = Boolean(tags.bridge && tags.bridge !== 'no'), layer = Number.parseInt(tags.layer, 10);
    line.forEach((p, i) => {
      const key = nodeKey(p), at = meets.get(key) || { bridges: 0, ground: 0 };
      meets.set(key, at);
      at[bridge ? 'bridges' : 'ground']++;
      if (bridge && i) for (const leg of [legKey(line[i - 1], p), legKey(p, line[i - 1])]) layerOf.set(leg, Number.isFinite(layer) ? layer : 1);
    });
  }

  const roads = [], items = [];
  for (const [cls, ways] of byClass) {
    for (const joined of joinLines(ways)) {
      const along = alongLine(joined), line = joined.map((p, i) => [p[0], p[1], along[i]]);
      const road = { cls, line, runs: [] };
      road.deck = (s) => deckOf(road.runs, s);
      roads.push(road);
      if (!(levels[cls] > 0)) continue;
      const parts = [];
      for (let i = 1; i < joined.length; i++) {
        const layer = layerOf.get(legKey(joined[i - 1], joined[i]));
        if (layer != null) parts.push({ from: along[i - 1], to: along[i], layer });
      }
      // a point is on a bridge between two of its legs, or where another bridge carries on, unless a road on the ground meets it
      const onBridge = (p) => {
        const legs = parts.filter((r) => p[2] >= r.from - 1e-9 && p[2] <= r.to + 1e-9);
        if (!legs.length) return false;
        if (legs.some((r) => p[2] > r.from + 1e-9 && p[2] < r.to - 1e-9)) return true;
        const at = meets.get(nodeKey(p));
        return !at || (!at.ground && (legs.length > 1 || at.bridges > 1));
      };
      for (const run of clipLine(line, [[west, south], [east, south], [east, north], [west, north]])) {
        // a bridge shorter than a grid step still has a point of its own
        const pts = roadPoints(run, step, (a, b) => parts.some((r) => (a[2] + b[2]) / 2 > r.from && (a[2] + b[2]) / 2 < r.to)), half = wayHalf({ cls }, mmPerMetre, widths);
        const over = pts.map(onBridge);
        const { off, tops } = roadSection(pts, half, levels[cls], ground, over);
        const item = { id: items.length, pts, s: pts.map((p) => p[2]), half, parts, over, off, tops, rise: pts.map(() => 0), under: pts.map(() => -Infinity) };
        road.runs.push(item);
        items.push(item);
      }
    }
  }
  const shared = sharedPoints(items, meets);
  levelTogether(items, shared);
  for (const it of items) it.flat = it.tops.slice();
  const raised = Object.values(levels).filter((v) => v > 0);
  raiseOver(items, shared, step, Math.max(...raised) - Math.min(...raised) + BRIDGE_OVER_MM);
  for (const it of items) it.set = it.pts.map((_, k) => it.off[k] || it.rise[k] > 1e-6);
  const near = legIndex(items.filter((it) => it.set.some(Boolean)));
  return { roads, along: (x, y, dir) => deckAlong(near, x, y, dir) };
}

/** planBridges' roads cut to one of its squares, at its x0, y0, or to that square's pieces, as roadLines gives them. */
export function plannedRoads(plan, [x0, y0], widthMm, { pieces = null, widths = ROAD_WIDTHS } = {}) {
  return cutRoads(plan.roads.map(({ cls, line, deck }) => ({ cls, line: line.map(([x, y, s]) => [x - x0, y - y0, s]), deck })), widthMm, pieces, widths);
}

/** A planned road's { top, over, under } a distance s along it, from its runs on the print (planBridges' items). */
function deckOf(runs, s) {
  const it = runs.find((r) => s >= r.s[0] - 1e-6 && s <= r.s.at(-1) + 1e-6);
  if (!it) return { top: null, over: false, under: -Infinity };
  let a = 0, b = it.s.length - 1;
  while (b - a > 1) { const mid = (a + b) >> 1; if (it.s[mid] <= s) a = mid; else b = mid; }
  const t = Math.max(0, Math.min(1, (s - it.s[a]) / (it.s[b] - it.s[a] || 1)));
  const at = t < 1e-6 ? [a] : t > 1 - 1e-6 ? [b] : [a, b];
  const one = at.length === 1;
  return {
    top: at.some((k) => it.set[k]) ? (one ? it.tops[at[0]] : it.tops[a] + t * (it.tops[b] - it.tops[a])) : null,
    over: at.some((k) => it.over[k]),
    under: Math.max(...at.map((k) => it.under[k])),
  };
}

/** Where planBridges' items share a point, as lists of [item, point index]. */
function sharedPoints(items, meets) {
  const at = new Map();
  for (const it of items) {
    it.pts.forEach((p, k) => {
      const key = nodeKey(p);
      if (!meets.has(key)) return;
      if (at.has(key)) at.get(key).push([it, k]); else at.set(key, [[it, k]]);
    });
  }
  return [...at.values()].filter((l) => l.length > 1);
}

/**
 * Levels the runs of roads off the ground, in place, together where they
 * share a point: each stretch between two such points, or a point and the
 * ground, runs straight, never lower than the tops there were. A shared
 * point's height is the mean of the next ones along, the nearer weighing
 * more, which on a road that only carries on is the straight line through.
 */
function levelTogether(items, shared) {
  const nodes = new Map(), idOf = new Map(items.map((it) => [it, new Map()]));
  shared.forEach((list, i) => {
    const off = list.filter(([it, k]) => it.off[k]);
    if (off.length > 1) for (const [it, k] of off) idOf.get(it).set(k, `n${i}`);
  });
  const node = (id, z, fixed) => {
    if (!nodes.has(id)) nodes.set(id, { z, fixed, next: [] });
    const v = nodes.get(id);
    if (!fixed) v.z = Math.max(v.z, z);
    return v;
  };
  const stretches = [];
  items.forEach((it, i) => {
    eachRun(it.off, (a, b, before, after) => {
      const ids = idOf.get(it), stops = [];
      const stop = (k, fixed) => stops.push([k, node(ids.get(k) ?? `${i},${k}`, it.tops[k], fixed)]);
      if (before != null) stop(before, true);
      for (let k = a; k <= b; k++) if (ids.has(k) || (k === a && before == null) || (k === b && after == null)) stop(k, false);
      if (after != null) stop(after, true);
      for (let j = 1; j < stops.length; j++) {
        const [k0, p] = stops[j - 1], [k1, q] = stops[j], len = it.s[k1] - it.s[k0];
        if (!(len > 0)) continue;
        p.next.push([q, 1 / len]); q.next.push([p, 1 / len]);
        stretches.push([it, k0, k1, p, q]);
      }
    });
  });
  // bridges that reach no ground on the print lie level at their highest
  const seen = new Set();
  for (const v of nodes.values()) {
    if (seen.has(v)) continue;
    const group = [v]; seen.add(v);
    for (const g of group) for (const [q] of g.next) if (!seen.has(q)) { seen.add(q); group.push(q); }
    const fixed = group.filter((g) => g.fixed), free = group.filter((g) => !g.fixed);
    const level = Math.max(...(fixed.length ? fixed : group).map((g) => g.z));
    for (const g of free) g.z = level;
    if (!fixed.length) continue;
    for (let turn = 0, moved = 1; turn < 5000 && moved > 1e-9; turn++) {
      moved = 0;
      for (const g of free) {
        const z = g.next.reduce((t, [q, w]) => t + q.z * w, 0) / g.next.reduce((t, [, w]) => t + w, 0);
        moved = Math.max(moved, Math.abs(z - g.z));
        g.z = z;
      }
    }
  }
  for (const [it, k0, k1, p, q] of stretches) {
    for (let k = k0; k <= k1; k++) if (it.off[k]) it.tops[k] = Math.max(it.tops[k], p.z + ((q.z - p.z) * (it.s[k] - it.s[k0])) / (it.s[k1] - it.s[k0]));
  }
}

/** Raises a road by rise from point from to point to along it, and less by 1 in BRIDGE_RAMP past them; true if that raised it anywhere. */
function raiseRun(it, from, to, rise) {
  let raised = false;
  const lift = (k) => {
    const r = rise - Math.max(0, from - it.s[k], it.s[k] - to) / BRIDGE_RAMP;
    if (r > it.rise[k] + 1e-9) { it.rise[k] = r; it.tops[k] = it.flat[k] + r; raised = true; }
    return r > 0;
  };
  let mid = it.s.findIndex((s) => s >= from - 1e-9);
  if (mid < 0) mid = it.s.length - 1;
  for (let k = mid; k < it.s.length && lift(k); k++);
  for (let k = mid - 1; k >= 0 && lift(k); k--);
  return raised;
}

/**
 * planBridges' raising: each bridge over the roads it crosses, and then what those raised join, until nothing
 * moves. A road that a bridge crosses counts as raised by no more than levelMm
 * for each layer below the bridge's, so roads that loop under themselves
 * don't climb without end.
 */
function raiseOver(items, shared, step, levelMm) {
  if (!items.some((it) => it.parts.length)) return;
  const near = legIndex(items), crossings = [];
  for (const up of items) {
    eachRun(up.over, (a, b, before, after) => {
      const first = before ?? a, last = after ?? b;
      for (let k = first; k < last; k++) {
        const p = up.pts[k], q = up.pts[k + 1], d = [q[0] - p[0], q[1] - p[1]];
        const part = up.parts.find((r) => (up.s[k] + up.s[k + 1]) / 2 >= r.from && (up.s[k] + up.s[k + 1]) / 2 <= r.to);
        if (!part) continue;
        for (const [low, l] of near(lineBox([p, q]))) {
          if (low === up && Math.abs(l - k) <= 1) continue;
          const c = low.pts[l], e = low.pts[l + 1], g = [e[0] - c[0], e[1] - c[1]];
          const det = d[0] * g[1] - d[1] * g[0], size = Math.hypot(...d) * Math.hypot(...g);
          if (Math.abs(det) <= 1e-9 * size || !size) continue; // side by side
          const t = ((c[0] - p[0]) * g[1] - (c[1] - p[1]) * g[0]) / det, u = ((c[0] - p[0]) * d[1] - (c[1] - p[1]) * d[0]) / det;
          if (t < 0 || t > 1 || u < 0 || u > 1) continue;
          const upAt = up.s[k] + t * (up.s[k + 1] - up.s[k]), lowAt = low.s[l] + u * (low.s[l + 1] - low.s[l]);
          // at the bridge's end is a junction, not an overpass
          if ((before != null && upAt - up.s[first] < 0.01) || (after != null && up.s[last] - upAt < 0.01)) continue;
          const layers = low.parts.filter((r) => lowAt >= r.from && lowAt <= r.to).map((r) => r.layer);
          if (layers.length && Math.max(...layers) >= part.layer) continue;
          const sin = Math.max(0.3, Math.abs(det) / size); // a shallow crossing isn't followed for ever
          crossings.push({ up, low, from: up.s[first], to: up.s[last], layer: part.layer, upAt, lowAt, reach: (low.half + up.half) / sin + step, upNear: low.half / sin + step, lowNear: up.half / sin + step, x: p[0] + t * d[0], y: p[1] + t * d[1] });
        }
      }
    });
  }
  // two bridges that share a point meet there
  const joins = new Set(shared.flatMap((list) => list.flatMap(([a, k]) => list.map(([b]) => `${a.id}|${b.id}|${a.pts[k][0].toFixed(4)},${a.pts[k][1].toFixed(4)}`))));
  const real = crossings.filter((c) => !joins.has(`${c.up.id}|${c.low.id}|${c.x.toFixed(4)},${c.y.toFixed(4)}`)).sort((a, b) => a.layer - b.layer);
  // the points within reach of a distance along a road, by index
  const within = (it, at, reach) => {
    let a = 0, b = it.s.length;
    while (a < b) { const m = (a + b) >> 1; if (it.s[m] < at - reach) a = m + 1; else b = m; }
    const ks = [];
    for (; a < it.s.length && it.s[a] <= at + reach; a++) ks.push(a);
    return ks;
  };
  // a road can be raised under a bridge by what it joins, so go round again
  for (let turn = 0, moved = true; turn < 20 && moved; turn++) {
    moved = false;
    for (const { up, low, layer, from, to, upAt, lowAt, reach, upNear, lowNear } of real) {
      const most = levelMm * Math.max(1, layer - 1);
      const rise = Math.max(...within(low, lowAt, lowNear).map((k) => low.flat[k] + Math.min(low.rise[k], most))) + BRIDGE_OVER_MM - Math.min(...within(up, upAt, upNear).map((k) => up.flat[k]));
      if (rise > 1e-9 && raiseRun(up, Math.min(from, upAt - reach), Math.max(to, upAt + reach), rise)) moved = true;
    }
    for (let again = moved; again;) {
      again = false;
      for (const list of shared) {
        const rise = Math.max(...list.map(([it, k]) => it.rise[k]));
        if (rise > 1e-9) for (const [it, k] of list) if (it.rise[k] < rise - 1e-9 && raiseRun(it, it.s[k], it.s[k], rise)) again = true;
      }
    }
  }
  for (const { up, low, upAt, lowAt, upNear, lowNear } of real) {
    const top = Math.max(...within(low, lowAt, lowNear).map((k) => low.tops[k]));
    for (const k of within(up, upAt, upNear)) up.under[k] = Math.max(up.under[k], top);
  }
}

/** How far off a planned road's side a track still counts as on it (mm on the model): a GPS log's wander. */
const RIDE_BESIDE_MM = 0.4;

/** The planned road that a line through x, y heading dir ([dx, dy], a unit) runs along, off the ground or raised, as { top, over }: the highest, or null. */
function deckAlong(near, x, y, dir) {
  let best = null;
  const reach = 6; // wider than half of any road at its widest typed; the real carriageway can be wider only on a small print
  for (const [it, k] of near([x - reach, y - reach, x + reach, y + reach])) {
    if (!it.set[k] && !it.set[k + 1]) continue;
    const [ax, ay] = it.pts[k], dx = it.pts[k + 1][0] - ax, dy = it.pts[k + 1][1] - ay, len = Math.hypot(dx, dy);
    if (!len || Math.abs(dir[0] * dx + dir[1] * dy) < 0.85 * len) continue; // it crosses
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (len * len)));
    if (Math.hypot(ax + t * dx - x, ay + t * dy - y) > it.half + RIDE_BESIDE_MM) continue;
    const top = it.tops[k] + t * (it.tops[k + 1] - it.tops[k]);
    if (!best || top > best.top) best = { top, over: it.over[k] || it.over[k + 1] };
  }
  return best;
}

/**
 * Has a raised track ride on the raised roads it runs along (bridges' plan,
 * at the print's own x0, y0), in place: its top BRIDGE_OVER_MM over theirs,
 * and on a bridge its floor inside the deck, so what is open under it stays
 * open. A break of 2 mm or less in the road under it is run over.
 */
function rideDecks(pts, along, { plan, at }, tops, bottoms) {
  const m = pts.length, ride = pts.map(([x, y], k) => {
    let a = k, b = k;
    while (a > 0 && along[k] - along[a] < 1) a--;
    while (b + 1 < m && along[b] - along[k] < 1) b++;
    const dx = pts[b][0] - pts[a][0], dy = pts[b][1] - pts[a][1], l = Math.hypot(dx, dy);
    return l ? plan.along(x + at[0], y + at[1], [dx / l, dy / l]) : null;
  });
  const on = ride.map(Boolean);
  eachRun(on.map((v) => !v), (a, b, before, after) => {
    if (before == null || after == null || along[after] - along[before] > 2) return;
    for (let k = a; k <= b; k++) {
      const t = (along[k] - along[before]) / (along[after] - along[before]);
      ride[k] = { top: ride[before].top + t * (ride[after].top - ride[before].top), over: ride[before].over && ride[after].over };
    }
  });
  ride.forEach((r, k) => {
    if (!r) return;
    tops[k] = Math.max(tops[k], r.top + BRIDGE_OVER_MM);
    if (r.over) bottoms[k] = Math.max(bottoms[k], r.top - BRIDGE_DECK_MM / 2);
  });
}

// ---------- bridge test ----------

/** The spans a bridge test prints side by side (mm on the model), shortest first. */
export const BRIDGE_LADDER_SPANS_MM = [10, 15, 20, 25, 30];

/**
 * A small test print that sets BRIDGE_SPAN_MM by measuring it: a plate with
 * one bridge for each of spansMm side by side, shortest at the front (y = 0
 * side). Each bridge is built as a real one is: a deck deckMm thick
 * (BRIDGE_DECK_MM) and widthMm wide (a motorway's, the widest road class),
 * resting on a PIER_MM pier at each end, open spanMm between them, its
 * underside clearMm over the plate (1.2 mm: a motorway's 1.2 mm level over
 * banks at the top of water sunk 0.6 mm, less the 0.6 mm deck, is about what a
 * real one clears). Raised dots on the plate left of each bridge count it:
 * one dot for the shortest span, five for the longest. The longest span that
 * prints clean is the BRIDGE_SPAN_MM to set.
 *
 * Returns { solids, rungs, sizeMm }: solids, each a closed solid as STL
 * triangles (three points each) that overlap where they join, so a slicer
 * merges them as it does a print's roads; rungs, each bridge's { spanMm, dots,
 * x0, x1, y0, y1, underMm, topMm } (the open span from x0 to x1, the deck from
 * y0 to y1 across and from underMm to topMm up); and sizeMm, the print's
 * [x, y, z].
 */
export function bridgeLadder({ spansMm = BRIDGE_LADDER_SPANS_MM, deckMm = BRIDGE_DECK_MM, widthMm = ROAD_CLASSES.motorway.widthMm, clearMm = 1.2, plateMm = 1, pierMm = PIER_MM } = {}) {
  const margin = 2, gapY = 4, dot = 0.8, dotGap = 0.6, dotMm = 0.6, sink = 0.2;
  const spans = [...spansMm].sort((a, b) => a - b);
  const dotsX = spans.length * dot + (spans.length - 1) * dotGap;
  const x0 = margin + dotsX + margin;
  const sizeX = x0 + 2 * pierMm + spans[spans.length - 1] + margin;
  const sizeY = 2 * margin + spans.length * widthMm + (spans.length - 1) * gapY;
  const underMm = plateMm + clearMm, topMm = underMm + deckMm;
  const solids = [box(0, 0, 0, sizeX, sizeY, plateMm)];
  const rungs = spans.map((spanMm, k) => {
    const y0 = margin + k * (widthMm + gapY), y1 = y0 + widthMm;
    const a = x0, b = x0 + pierMm, c = b + spanMm, d = c + pierMm, z0 = plateMm - sink;
    // the side view, an upside-down U, counter-clockwise: two piers and the deck across them
    solids.push(sideways([[a, z0], [b, z0], [b, underMm], [c, underMm], [c, z0], [d, z0], [d, topMm], [a, topMm]], y0, y1));
    for (let s = 0; s <= k; s++) {
      const dx = margin + s * (dot + dotGap), dy = y0 + (widthMm - dot) / 2;
      solids.push(box(dx, dy, z0, dx + dot, dy + dot, plateMm + dotMm));
    }
    return { spanMm, dots: k + 1, x0: b, x1: c, y0, y1, underMm, topMm };
  });
  return { solids, rungs, sizeMm: [sizeX, sizeY, topMm] };
}

/** A box from x0, y0, z0 to x1, y1, z1 as a closed solid's triangles. */
function box(x0, y0, z0, x1, y1, z1) {
  return prism([[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]], z0, z1);
}

/**
 * An outline in the x-z plane (counter-clockwise, z up) run across from y0 to
 * y1, as a closed solid's triangles: prism's, with its y and z swapped and
 * each triangle turned round, since swapping two axes turns the solid inside out.
 */
function sideways(outline, y0, y1) {
  const tris = prism([outline], y0, y1).map(([x, z, y]) => [x, y, z]);
  for (let t = 0; t < tris.length; t += 3) [tris[t + 1], tris[t + 2]] = [tris[t + 2], tris[t + 1]];
  return tris;
}

// ---------- road width test ----------

/**
 * A small test print that measures the narrowest road that prints clean,
 * rather than assuming it: a plate with one raised line for each road class
 * in classes (ROAD_CLASSES by default), each as wide as that class's widthMm
 * and raised its liftMm over the plate, as a road is on a print, lengthMm
 * long. The lines lie side by side, narrowest at the front (y = 0 side), and
 * raised dots on the plate left of each line count it: one dot for the
 * narrowest, four for the widest of the four classes. A line that comes out
 * broken or blobbed is a road class too narrow for the printer.
 *
 * Returns { solids, rungs, sizeMm } as bridgeLadder does: solids, each a
 * closed solid as STL triangles that overlap where they join; rungs, each
 * line's { cls, widthMm, liftMm, dots, x0, x1, y0, y1, topMm } (the line from
 * x0 to x1 along and y0 to y1 across, its top at topMm); and sizeMm, the
 * print's [x, y, z].
 */
export function roadLadder({ classes = ROAD_CLASSES, lengthMm = 30, plateMm = 1 } = {}) {
  const margin = 2, gapY = 4, dot = 0.8, dotGap = 0.6, dotMm = 0.6, sink = 0.2;
  const lines = Object.entries(classes).map(([cls, c]) => ({ cls, widthMm: c.widthMm, liftMm: c.liftMm }))
    .sort((a, b) => a.widthMm - b.widthMm || a.liftMm - b.liftMm);
  const dotsX = lines.length * dot + (lines.length - 1) * dotGap;
  const x0 = margin + dotsX + margin, x1 = x0 + lengthMm;
  const sizeX = x1 + margin;
  // each line's row is at least a dot wide, so the dots beside a narrow line fit
  const rowMm = (l) => Math.max(l.widthMm, dot);
  const sizeY = 2 * margin + lines.reduce((s, l) => s + rowMm(l), 0) + (lines.length - 1) * gapY;
  const solids = [box(0, 0, 0, sizeX, sizeY, plateMm)];
  let y = margin;
  const rungs = lines.map((l, k) => {
    const row = rowMm(l), mid = y + row / 2;
    const y0 = mid - l.widthMm / 2, y1 = mid + l.widthMm / 2, topMm = plateMm + l.liftMm;
    solids.push(box(x0, y0, plateMm - sink, x1, y1, topMm));
    for (let s = 0; s <= k; s++) {
      const dx = margin + s * (dot + dotGap), dy = mid - dot / 2;
      solids.push(box(dx, dy, plateMm - sink, dx + dot, dy + dot, plateMm + dotMm));
    }
    y += row + gapY;
    return { ...l, dots: k + 1, x0, x1, y0, y1, topMm };
  });
  const top = Math.max(plateMm + dotMm, ...rungs.map((r) => r.topMm));
  return { solids, rungs, sizeMm: [sizeX, sizeY, top] };
}

// ---------- marks test ----------

/** The marker sizes a marks test prints (mm across), smallest first. */
export const MARKS_LADDER_SIZES_MM = [2, 3, 4, 6];
/** How deep a marks test sinks its sunk markers (mm): the raised markers' 0.8 mm, turned down. */
export const MARKS_LADDER_SUNK_MM = -0.8;

/**
 * A test print that sets the smallest marker that prints clean and the
 * default sizes, rather than guessing them: a flat square plate plateMm thick
 * with every marker that isn't a hole (dot, ring, cross, star, triangle,
 * post) in a row of its own, raised at its MARKERS level in the left four
 * columns and sunk MARKS_LADDER_SUNK_MM in the right four, at each of sizesMm
 * across. "RAISED" and "SUNK" head the two halves, each column's size heads
 * it, the marker's name starts its row, and a last row "NUMBERS" holds the
 * digits 0 to 9 and 10, as a numbered mark's are. Every word and digit is a
 * mark's number, raised MARK_NUMBER_MM at MARK_NUMBER_PX_MM a font pixel.
 *
 * It is built as a print with marks is, on flat ground: fitMarks places the
 * markers on a grid pitchMm apart (the Detail setting, 0.6 mm Standard by
 * default), carveMarks cuts the sunk ones, markTriangles raises the rest and
 * the text, and terrainStl closes it, its corners rounded cornerMm. So a sunk
 * marker comes out as coarse as it would on a print at that detail.
 *
 * Returns { stl, extra, cells, texts, sizeMm, n, pitchMm }: stl the binary
 * STL; extra the raised solids' triangles (closed solids, overlapping the
 * plate); cells each marker's { marker, sizeMm, levelMm, at, rings }; texts
 * each word's { text, at, rects }; sizeMm the print's [x, y, z]; n the grid
 * points a side. Throws when the layout leaves a marker out (it never should).
 */
export function marksLadder({ sizesMm = MARKS_LADDER_SIZES_MM, sunkMm = MARKS_LADDER_SUNK_MM, pitchMm = 0.6, plateMm = 2, cornerMm = 5 } = {}) {
  const markers = Object.keys(MARKERS).filter((k) => !MARKERS[k].hole);
  const sizes = [...sizesMm].sort((a, b) => a - b);
  const textSize = (t) => markNumber(t, [0, 0]);
  const margin = cornerMm + 3, gap = 4, groupGap = 4;
  const colMm = sizes[sizes.length - 1] + gap, rowMm = colMm; // a row as tall as a column is wide
  const textRowMm = textSize('0').h + 2;
  const names = [...markers.map((k) => MARKERS[k].name.toUpperCase()), 'NUMBERS'];
  const nameMm = Math.max(...names.map((t) => textSize(t).w)) + gap;
  const cols = 2 * sizes.length;
  const gridW = nameMm + cols * colMm + groupGap;
  const gridH = 2 * textRowMm + markers.length * rowMm + textRowMm + gap;
  const widthMm = Math.ceil(Math.max(gridW, gridH) + 2 * margin);
  const n = gridCells(widthMm, pitchMm);
  // the grid's left and top edges, centered on the plate
  const left = (widthMm - gridW) / 2, top = widthMm - (widthMm - gridH) / 2;
  const colX = (c) => left + nameMm + (c + 0.5) * colMm + (c >= sizes.length ? groupGap : 0);
  const half = (g) => (colX(g * sizes.length) + colX(g * sizes.length + sizes.length - 1)) / 2;
  const texts = [];
  const text = (t, at) => texts.push({ text: String(t), at, rects: markNumber(t, at).rects });
  // the heads: RAISED and SUNK, then each column's size
  let y = top - textRowMm / 2;
  text('RAISED', [half(0), y]);
  text('SUNK', [half(1), y]);
  y -= textRowMm;
  for (let c = 0; c < cols; c++) text(sizes[c % sizes.length], [colX(c), y]);
  y -= textRowMm / 2;
  const nameX = (t) => left + textSize(t).w / 2;
  const cells = [];
  markers.forEach((marker, r) => {
    const cy = y - (r + 0.5) * rowMm;
    text(names[r], [nameX(names[r]), cy]);
    for (let c = 0; c < cols; c++) {
      const sizeMm = sizes[c % sizes.length], levelMm = c < sizes.length ? MARKERS[marker].levelMm : sunkMm;
      cells.push({ marker, sizeMm, levelMm, at: [colX(c), cy] });
    }
  });
  // the numbers, as a numbered mark's: 0 to 9, and 10 for a number of two digits
  const ny = y - markers.length * rowMm - gap / 2 - textRowMm / 2;
  text('NUMBERS', [nameX('NUMBERS'), ny]);
  const digits = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'];
  const x0 = left + nameMm + colMm / 2, x1 = colX(cols - 1);
  digits.forEach((d, k) => text(d, [x0 + ((x1 - x0) * k) / (digits.length - 1), ny]));

  const fit = fitMarks(cells.map(({ marker, sizeMm, levelMm, at }) => ({ mark: { marker, sizeMm, levelMm, turn: 0 }, at })), n, widthMm, { cornerMm });
  if (fit.left.length) throw new Error(`marks test: ${fit.left.length} markers left out (${fit.left.map((l) => `${cells[l.index].marker} ${cells[l.index].sizeMm} mm: ${l.why}`).join(', ')})`);
  fit.placed.forEach((p) => { cells[p.index].rings = p.rings; });
  const levels = fit.placed.map((p) => cells[p.index].levelMm);
  const ground = carveMarks(new Array(n * n).fill(plateMm), fit.placed, levels, n, widthMm).mm;
  const words = texts.map((t) => ({ rings: [], numberRects: t.rects }));
  const extra = markTriangles([...fit.placed, ...words], [...levels, ...words.map(() => 0)], ground, n, widthMm);
  const stl = terrainStl(ground, n, widthMm, extra, null, cornerMm);
  const height = Math.max(...extra.map((p) => p[2]));
  return { stl, extra, cells, texts, sizeMm: [widthMm, widthMm, height], n, pitchMm: widthMm / (n - 1) };
}

/**
 * Cuts the roads whose class's level in levels (a track: its own) is down into a millimetre grid
 * (row 0 north) as grooves: the grid points within half the road's width of
 * its line, and the point nearest it all along, sink by the level under the
 * ground along the road, averaged over ROAD_SMOOTH_MM either way, so the
 * groove's floor is graded as a raised road's top is. Points in skip (the
 * water, which a road crosses on a bridge) and at or under sea level (heights
 * in metres, at most 0) are left alone, and no point is left with less than
 * minMm of model under it. Returns { mm, mask }: the new grid and a Uint8Array
 * with a 1 for each point cut.
 */
export function carveRoads(mm, roads, n, { widthMm, mmPerMetre, levels = ROAD_LEVELS, widths = ROAD_WIDTHS, skip = null, heights = null, minMm = 0.6 }) {
  const step = widthMm / (n - 1);
  const bed = new Float64Array(n * n).fill(Infinity);
  for (const way of roads) {
    const depthMm = -wayLevel(way, levels);
    if (depthMm <= 0) continue;
    const half = wayHalf(way, mmPerMetre, widths);
    // half a grid step apart, so the nearest grid point moves at most one step each way between them
    const pts = roadPoints(way.line, step / 2);
    const smooth = roadGround(pts, gridGround(mm, n, widthMm));
    stampLine(pts.map(([x, y], k) => ({ x, y, half, z: smooth[k] - depthMm })), n, widthMm, bed);
  }
  return setLevels(mm, bed, n, { skip, heights, minMm });
}

/**
 * Marks a line of { x, y, half, z } samples (mm on the model, at most half a
 * grid step apart) into bed, keeping the lowest z at each grid point: the
 * points within half of each sample, and the grid point nearest the line all
 * along it, with a diagonal move filled in so what it marks stays 4-connected.
 * A sample off the model, or without a finite z, breaks the line.
 */
function stampLine(samples, n, widthMm, bed) {
  const step = widthMm / (n - 1);
  const put = (i, j, z) => {
    if (i < 0 || i >= n || j < 0 || j >= n) return;
    const k = j * n + i;
    if (z < bed[k]) bed[k] = z;
  };
  let prev = null;
  for (const { x, y, half, z } of samples) {
    if (!Number.isFinite(z) || x < 0 || x > widthMm || y < 0 || y > widthMm) { prev = null; continue; }
    const gi = x / step, gj = n - 1 - y / step;
    const ni = Math.round(gi), nj = Math.round(gj);
    put(ni, nj, z);
    if (prev && prev[0] !== ni && prev[1] !== nj) put(ni, prev[1], z); // a diagonal move, filled in so the line stays 4-connected
    prev = [ni, nj];
    const r = half / step;
    for (let j = Math.ceil(gj - r); j <= Math.floor(gj + r); j++) {
      for (let i = Math.ceil(gi - r); i <= Math.floor(gi + r); i++) if (Math.hypot(i - gi, j - gj) <= r) put(i, j, z);
    }
  }
}

/**
 * A grid with each point marked in bed moved to its level there: sunk to it,
 * keeping minMm of model under it, or with raise, lifted to it where it is
 * above the ground, never cut. Points in skip, and at or under sea level in
 * heights, are left alone. Returns { mm, mask }, mask a Uint8Array with a 1
 * for each point marked.
 */
function setLevels(mm, bed, n, { skip = null, heights = null, minMm = 0.6, raise = false }) {
  const out = mm.slice(), mask = new Uint8Array(n * n);
  for (let k = 0; k < n * n; k++) {
    if (!(bed[k] < Infinity) || skip?.[k] || (heights && !(heights[k] > 0))) continue;
    out[k] = raise ? Math.max(mm[k], bed[k]) : Math.max(Math.min(mm[k], minMm), Math.min(mm[k], bed[k]));
    mask[k] = 1;
  }
  return { mm: out, mask };
}

// ---------- tracks ----------

/** A track's width on the model (mm), and its level when it is first imported (mm up). */
export const TRACK_WIDTH_MM = 1.2;
export const TRACK_LEVEL_MM = 0.8;
/** A track's colour on the map, in the preview and in Google Earth. */
export const TRACK_COLOUR = '#c4472d';

/**
 * The tracks in a KML file, one for each placemark with lines in it, as
 * { name, lines, levelMm }: lines a list of [lon, lat] lines, from its
 * LineStrings and its gx:Tracks (a GPS log's), and levelMm the level a print's
 * KML saved with it (Data trackMm), or undefined. Placemarks with no line, and
 * lines of fewer than two good points, are left out. A placemark without a name
 * takes fallback, numbered when there are more than one.
 */
export function parseTrackKml(text, fallback = 'Track') {
  const tracks = [];
  let unnamed = 0;
  for (const [, body] of text.matchAll(/<Placemark\b[^>]*>([\s\S]*?)<\/Placemark>/g)) {
    const lines = [];
    for (const [, coords] of body.matchAll(/<LineString\b[^>]*>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/g)) {
      lines.push(coords.trim().split(/\s+/).map((t) => t.split(',').map(Number)));
    }
    for (const [, track] of body.matchAll(/<gx:Track\b[^>]*>([\s\S]*?)<\/gx:Track>/g)) {
      lines.push([...track.matchAll(/<gx:coord>([\s\S]*?)<\/gx:coord>/g)].map(([, c]) => c.trim().split(/\s+/).map(Number)));
    }
    const good = lines.map((line) => line.filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180)
      .map(([lon, lat]) => [lon, lat])).filter((line) => line.length > 1);
    if (!good.length) continue;
    const name = body.match(/<name>([\s\S]*?)<\/name>/)?.[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/, '$1').trim();
    const level = body.match(/<Data\s+name="trackMm"[^>]*>[\s\S]*?<value>([\s\S]*?)<\/value>/)?.[1];
    tracks.push({ name: name ? unescapeXml(name) : null, lines: good, levelMm: level == null ? undefined : Number(level) });
    if (!name) unnamed++;
  }
  let k = 0;
  for (const t of tracks) if (!t.name) t.name = unnamed > 1 ? `${fallback} ${++k}` : fallback;
  return tracks;
}

/** A track's length on the ground (km). */
export const trackKm = (track) => track.lines.reduce((s, line) =>
  s + line.reduce((t, [lon, lat], i) => (i ? t + haversineKm({ lat: line[i - 1][1], lon: line[i - 1][0] }, { lat, lon }) : t), 0), 0);

/**
 * The tracks printed (those with a level) on the model, in millimetres as
 * roadLines places roads and cut to the print as it cuts them, as { cls:
 * 'track', track, line, levelMm, widthMm }, track the index into tracks. They
 * go to roadTriangles and carveRoads as roads do, at their own width and level.
 */
export function trackLines(tracks, { frame, widthMm, pieces = null }) {
  const clips = pieces || [[[0, 0], [widthMm, 0], [widthMm, widthMm], [0, widthMm]]];
  const out = [];
  tracks.forEach(({ lines, levelMm }, track) => {
    if (!levelMm) return;
    for (const line of lines) {
      for (const clip of clips) {
        for (const run of nearSide(line, frame).flatMap((part) => clipLine(part.map(([lon, lat]) => frame.toMm(lon, lat)), clip))) {
          if (lineLength(run) >= TRACK_WIDTH_MM) out.push({ cls: 'track', track, line: run, levelMm, widthMm: TRACK_WIDTH_MM });
        }
      }
    }
  });
  return out;
}

/** A line of [lon, lat] points, or the parts of it left when those on a projected print's far side are taken out. */
function nearSide(line, frame) {
  if (!frame.projected) return [line];
  const parts = [[]];
  for (const p of line) {
    if (onFarSide(frame, p[0], p[1])) parts.push([]);
    else parts.at(-1).push(p);
  }
  return parts.filter((part) => part.length > 1);
}

// ---------- borders ----------

/**
 * The kinds of border printed, each with its width and its level by default
 * (mm on the model, up). A border has no width of its own on the ground.
 * file is where its lines are, made by scripts/borders.mjs.
 */
export const BORDER_KINDS = {
  country: { name: 'Country borders', widthMm: 1, liftMm: 0.6, file: 'borders-countries.json' },
  state: { name: 'State and province lines', widthMm: 0.6, liftMm: 0.4, file: 'borders-states.json' },
};
/** The Borders menu's choices, and the kinds each prints. */
export const BORDER_CHOICES = { none: [], countries: ['country'], states: ['country', 'state'] };
export const BORDER_LEVELS = Object.fromEntries(Object.entries(BORDER_KINDS).map(([kind, b]) => [kind, b.liftMm]));
export const BORDER_WIDTHS = Object.fromEntries(Object.entries(BORDER_KINDS).map(([kind, b]) => [kind, b.widthMm]));
export const NO_BORDERS = { country: 0, state: 0 };
/** The narrowest a border can be typed (mm on the model): one line of a 0.4 mm nozzle, as anything thinner doesn't print. */
export const BORDER_WIDTH_MIN_MM = 0.4;
/** Borders are for prints over this many km across, the ones laid out on laea. */
export const BORDERS_MIN_KM = FLAT_MAX_KM;
/** Where the lines come from, for a print's table and KML. */
export const BORDER_SOURCE = 'Natural Earth 1:10m (public domain)';
/** Bends smaller than this share of a border's width are smoothed away, as they would only smudge its edges. */
const BORDER_SMOOTH = 0.2;
/** The longest a border may follow a drawn shoreline (mm on the model) before that stretch is left to the shoreline. */
export const BORDER_COAST_MM = 4;
/** The longest step along a border in degrees, as a parallel (the 49th) is a curve on the model. */
const BORDER_STEP_DEG = 1;

/** A border width typed in, as parseRoadWidthMm reads one but never under BORDER_WIDTH_MIN_MM. */
export function parseBorderWidthMm(text) {
  const mm = parseRoadWidthMm(text);
  return mm == null ? null : Math.max(BORDER_WIDTH_MIN_MM, mm);
}

/** Each kind of border's width on the model (mm): its own in widths where that is a number, held as a typed one is, or its default. */
export function borderWidths(widths = {}) {
  return Object.fromEntries(Object.keys(BORDER_KINDS).map((kind) => {
    const mm = widths?.[kind];
    return [kind, typeof mm === 'number' && Number.isFinite(mm) ? Math.max(BORDER_WIDTH_MIN_MM, clampRoadWidth(mm)) : BORDER_WIDTHS[kind]];
  }));
}

/**
 * A line of [x, y] points with those it can spare left out: none of the line
 * moves more than tolerance (Douglas and Peucker's way). Its ends stay, and a
 * loop keeps the point farthest from its start.
 */
export function simplifyLine(line, tolerance) {
  const keep = new Uint8Array(line.length), stack = [[0, line.length - 1]];
  keep[0] = keep[line.length - 1] = 1;
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = line[a], dx = line[b][0] - ax, dy = line[b][1] - ay, long2 = dx * dx + dy * dy;
    let far = tolerance, at = -1;
    for (let k = a + 1; k < b; k++) {
      const px = line[k][0] - ax, py = line[k][1] - ay;
      const t = long2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / long2)) : 0;
      const d = Math.hypot(px - t * dx, py - t * dy);
      if (d > far) { far = d; at = k; }
    }
    if (at < 0) continue;
    keep[at] = 1;
    stack.push([a, at], [at, b]);
  }
  return line.filter((_, k) => keep[k]);
}

/**
 * The lines in one of scripts/borders.mjs's files, as { zoom, line }: line
 * [lon, lat] points, running on past 180 degrees over the antimeridian, and
 * zoom the web map zoom Natural Earth first draws it at. The file has each
 * point as its step on from the last, in whole parts of a degree.
 */
export function readBorders({ perDegree, lines }) {
  return lines.map(([zoom, ...steps]) => {
    const line = [];
    let x = 0, y = 0;
    for (let k = 0; k < steps.length; k += 2) line.push([(x += steps[k]) / perDegree, (y += steps[k + 1]) / perDegree]);
    return { zoom, line };
  });
}

/**
 * The Natural Earth zoom a print's state lines go down to: the web map zoom at
 * the print's scale (a pixel is 0.26 mm of screen), and one more, since a
 * print is looked at closely. The contiguous US on 120 mm is 4.9, which has
 * the states of the US, Canada, Russia, China and India but not Mexico's.
 */
export function borderZoom(mmPerMetre) {
  return Math.log2((2 * Math.PI * EARTH_KM * 1000) / 256 * (mmPerMetre / 0.26)) + 1;
}

/**
 * The parts of a line of [x, y] mm that don't follow points marked in mask (an
 * n x n grid, row 0 north): each run nearest marked points for more than runMm
 * is cut out, so with a runMm a line that only crosses or meets them stays whole.
 */
export function cutAlong(line, mask, n, widthMm, runMm = 0) {
  const step = widthMm / (n - 1), pts = roadPoints(line, step / 2), along = alongLine(pts);
  const on = pts.map(([x, y]) => mask[nearestPoint(x, y, n, step)] === 1);
  const drop = new Uint8Array(pts.length);
  for (let a = 0; a < pts.length; a++) {
    if (!on[a]) continue;
    let b = a;
    while (b + 1 < pts.length && on[b + 1]) b++;
    if (along[b] - along[a] >= runMm) drop.fill(1, a, b + 1);
    a = b;
  }
  if (!drop.includes(1)) return [line];
  const parts = [[]];
  pts.forEach((p, k) => { if (drop[k]) parts.push([]); else parts.at(-1).push(p); });
  return parts.filter((part) => part.length > 1).map((part) => simplifyLine(part, 1e-9));
}

/** A mask with the points beside its marked ones marked too, corners included. */
function widened(mask, n) {
  const out = mask.slice();
  for (let k = 0; k < n * n; k++) {
    if (!mask[k]) continue;
    const i = k % n, j = (k - i) / n;
    for (let q = Math.max(0, j - 1); q <= Math.min(n - 1, j + 1); q++) for (let p = Math.max(0, i - 1); p <= Math.min(n - 1, i + 1); p++) out[q * n + p] = 1;
  }
  return out;
}

/** A line of [lon, lat] points with more along its long sides, each straight in degrees, so a parallel follows its curve on the model. */
function alongDegrees(line) {
  const out = [line[0]];
  for (let k = 1; k < line.length; k++) {
    const [a, b] = [line[k - 1], line[k]];
    const parts = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / BORDER_STEP_DEG));
    for (let s = 1; s <= parts; s++) out.push([a[0] + ((b[0] - a[0]) * s) / parts, a[1] + ((b[1] - a[1]) * s) / parts]);
  }
  return out;
}

/**
 * The borders on a whole print, its pieces together, in mm from its lower left
 * corner, as { kind, line, levelMm, widthMm }: the slow part, done once a
 * build, for pieceBorders to cut to each piece. plan is piecePlan's, borders is
 * { kind: readBorders' lines }, and a kind at level 0 is left out. mmPerMetre is
 * the model's scale: a kind's lines past borderZoom for it are left out, as
 * they would lie too close together. Lines that meet are joined and smoothed to
 * the width they print at, and a loop too small to have a middle is dropped.
 *
 * The lines are over land and lakes, never the sea, and the coast is no
 * border, so nothing here asks the terrain where the sea is: land below sea
 * level (the Jordan valley) reads the same as sea. shores (each piece's
 * shorePoints on its n x n grid, when the print draws a shoreline) takes out a
 * stretch that follows it for BORDER_COAST_MM, so the line isn't there twice.
 */
export function layBorders(borders, plan, { mmPerMetre, levels = BORDER_LEVELS, widths = BORDER_WIDTHS, n = 0, shores = null }) {
  const { acrossMm, downMm, pieces } = plan;
  const box = [[0, 0], [acrossMm, 0], [acrossMm, downMm], [0, downMm]];
  const zoom = borderZoom(mmPerMetre), out = [];
  const onPrint = nearPrint(plan);
  let coast = null, points = 0;
  if (shores) {
    const wide = Math.max(plan.cols, plan.rows);
    points = wide * (n - 1) + 1;
    coast = widened(shoresTogether(pieces, shores, n, points), points);
  }
  for (const kind of Object.keys(BORDER_KINDS)) {
    const levelMm = levels[kind], widthMm = widths[kind] ?? BORDER_WIDTHS[kind];
    if (!levelMm || !borders[kind]) continue;
    for (const line of layLines(borders[kind].filter((b) => kind === 'country' || b.zoom <= zoom), plan, onPrint, widthMm)) {
      if (tinyLoop(line, widthMm)) continue;
      let lines = [line];
      if (coast) lines = clipLine(line, box).flatMap((run) => cutAlong(run, coast, points, Math.max(acrossMm, downMm), BORDER_COAST_MM));
      for (const l of lines) out.push({ kind, line: l, levelMm, widthMm });
    }
  }
  return out;
}

/**
 * Natural Earth's lines ({ line }, [lon, lat] points) that may reach a print
 * (onPrint, nearPrint's), joined where they meet, placed in mm from its lower
 * left corner and smoothed to the width they print at.
 */
function layLines(lines, { frame, bottomMm }, onPrint, widthMm) {
  const near = lines.filter((l) => onPrint(l.line)).flatMap(({ line }) => nearSide(line, frame));
  return joinLines(near).map((joined) => simplifyLine(alongDegrees(joined)
    .map(([lon, lat]) => { const [x, y] = frame.toMm(lon, lat); return [x, y - bottomMm]; }), widthMm * BORDER_SMOOTH));
}

/**
 * Whether a border may reach a print, from a line of [lon, lat] points: false
 * only when a circle round the print holds none of it. Joining and laying out
 * the rest of the world is most of the work.
 */
function nearPrint({ frame, acrossMm, downMm, bottomMm }) {
  const centre = frame.toLonLat(acrossMm / 2, bottomMm + downMm / 2);
  const corners = [[0, bottomMm], [acrossMm, bottomMm], [acrossMm, bottomMm + downMm], [0, bottomMm + downMm]].map(([x, y]) => frame.toLonLat(x, y));
  const reachKm = Math.max(...corners.map((p) => haversineKm(centre, p)));
  const flat = kmPerDegree(0).lat;
  return (line) => {
    let near = Infinity, longest = 0;
    line.forEach(([lon, lat], k) => {
      near = Math.min(near, haversineKm(centre, { lon, lat }));
      // no longer on the ground than this, as a degree is widest at the equator
      if (k) longest = Math.max(longest, Math.hypot(lon - line[k - 1][0], lat - line[k - 1][1]) * flat);
    });
    return near <= reachKm + longest / 2;
  };
}

/** Every piece's shore on one points x points grid (row 0 north) from the print's lower left corner. */
function shoresTogether(pieces, shores, n, points) {
  const all = new Uint8Array(points * points), rows = Math.max(...pieces.map((p) => p.row)) + 1;
  pieces.forEach(({ col, row }, p) => {
    const top = points - 1 - (rows - row) * (n - 1), left = col * (n - 1);
    for (let k = 0; k < n * n; k++) if (shores[p][k]) all[(top + Math.floor(k / n)) * points + left + (k % n)] = 1;
  });
  return all;
}

/**
 * layBorders' lines on one piece, whose lower left corner is x0, y0 mm from the
 * print's, cut to it as roadLines cuts roads, as { cls: 'border', kind, line,
 * levelMm, widthMm }, to go to roadTriangles and carveRoads as tracks do. A run
 * shorter than its width is dropped. water (points of your own water on the
 * piece's n x n grid) takes out what crosses it.
 */
export function pieceBorders(laid, { x0 = 0, y0 = 0, widthMm, pieces = null, n = 0, water = null }) {
  const square = [[0, 0], [widthMm, 0], [widthMm, widthMm], [0, widthMm]], clips = pieces || [square], out = [];
  for (const { kind, line, levelMm, widthMm: wide } of laid) {
    let lines = [x0 || y0 ? line.map(([x, y]) => [x - x0, y - y0]) : line];
    // off the piece there is no water to cut along
    if (water) lines = lines.flatMap((l) => clipLine(l, square)).flatMap((l) => cutAlong(l, water, n, widthMm));
    for (const l of lines) {
      for (const clip of clips) for (const run of clipLine(l, clip)) if (lineLength(run) >= wide) out.push({ cls: 'border', kind, line: run, levelMm, widthMm: wide });
    }
  }
  return out;
}

/** The borders on a print in one piece, laid and cut: layBorders and pieceBorders together, shore its one piece's. */
export function borderLines(borders, { frame, widthMm, mmPerMetre, levels, widths, pieces = null, n = 0, shore = null, water = null }) {
  const plan = { frame, acrossMm: widthMm, downMm: widthMm, bottomMm: 0, cols: 1, rows: 1, pieces: [{ col: 0, row: 0 }] };
  return pieceBorders(layBorders(borders, plan, { mmPerMetre, levels, widths, n, shores: shore && [shore] }), { widthMm, pieces, n, water });
}

/** Whether a line is a loop that would print as a dot, under twice its width across. */
function tinyLoop(line, wide) {
  const end = line.at(-1);
  if (line[0][0] !== end[0] || line[0][1] !== end[1]) return false;
  return [0, 1].every((k) => Math.max(...line.map((p) => p[k])) - Math.min(...line.map((p) => p[k])) < 2 * wide);
}

// ---------- water of your own ----------

/** An area of water's level when it is first imported (mm up: sunk as lakes are), and its colour on the map. */
export const KML_WATER_LEVEL_MM = -0.6;
export const WATER_COLOUR = '#3b7fc4';

/**
 * The areas of water in a KML file, one for each placemark with polygons in
 * it, as { name, rings, levelMm }: rings every LinearRing of its polygons,
 * outer and inner together as [lon, lat] points without the repeated last
 * one, to be filled even-odd as OpenStreetMap's water is, and levelMm the
 * level a print's KML saved with it (Data kmlWaterMm), or undefined. The
 * outline and pieces of a print's own KML are left out, as are rings of
 * fewer than three good points. Names fall back as parseTrackKml's do.
 */
export function parseWaterKml(text, fallback = 'Water') {
  const waters = [];
  let unnamed = 0;
  for (const [, body] of text.matchAll(/<Placemark\b[^>]*>([\s\S]*?)<\/Placemark>/g)) {
    if (/<styleUrl>#(square|piece)<\/styleUrl>/.test(body)) continue;
    const rings = [];
    for (const [, poly] of body.matchAll(/<Polygon\b[^>]*>([\s\S]*?)<\/Polygon>/g)) {
      for (const [, coords] of poly.matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/g)) {
        const ring = coords.trim().split(/\s+/).map((t) => t.split(',').map(Number))
          .filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180)
          .map(([lon, lat]) => [lon, lat]);
        if (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring.pop();
        if (ring.length > 2) rings.push(ring);
      }
    }
    if (!rings.length) continue;
    const name = body.match(/<name>([\s\S]*?)<\/name>/)?.[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/, '$1').trim();
    const level = body.match(/<Data\s+name="kmlWaterMm"[^>]*>[\s\S]*?<value>([\s\S]*?)<\/value>/)?.[1];
    waters.push({ name: name ? unescapeXml(name) : null, rings, levelMm: level == null ? undefined : Number(level) });
    if (!name) unnamed++;
  }
  let k = 0;
  for (const w of waters) if (!w.name) w.name = unnamed > 1 ? `${fallback} ${++k}` : fallback;
  return waters;
}

/**
 * An area of water's size on the ground (km²), on a flat projection about its
 * first point. Its rings fill even-odd, so a ring inside an odd number of the
 * others is a hole, whichever way round it runs.
 */
export function waterKm2({ rings }) {
  const [lon0, lat0] = rings[0][0];
  const { lon: kx, lat: ky } = kmPerDegree(lat0);
  const flat = rings.map((ring) => ring.map(([lon, lat]) => [(lon - lon0) * kx, (lat - lat0) * ky]));
  return Math.max(0, flat.reduce((s, ring, k) => {
    const depth = flat.filter((other, o) => o !== k && inRing(ring[0], other)).length;
    return s + (depth % 2 ? -1 : 1) * Math.abs(ringArea2(ring)) / 2;
  }, 0));
}

/**
 * Each area of water printed (those with a level) on an n x n grid, as
 * waterPoints finds OpenStreetMap's, as { water, levelMm, points }: water the
 * index into waters and points a Uint8Array with a 1 for each grid point in it.
 */
export function kmlWaterPoints(waters, heights, n, widthMm, frame) {
  const out = [];
  waters.forEach(({ rings, levelMm }, water) => {
    if (levelMm) out.push({ water, levelMm, points: waterPoints({ elements: [{ rings }] }, heights, n, widthMm, frame) });
  });
  return out;
}

// ---------- lakes and wide rivers ----------

/**
 * Whether a lon/lat is inside a set of rings ([lon, lat] points), as a function
 * of (lon, lat): even-odd over them all, so an island is out, their sides
 * straight in degrees as on a flat map. A side over 180 degrees of longitude
 * goes the short way, over the antimeridian, except one of a whole 360, which
 * is the edge of a box round the world. A ring round a pole takes in the pole
 * it lies nearer.
 */
export function lonLatFill(rings) {
  const bands = Array.from({ length: 181 }, () => []); // the sides that cross each degree of latitude
  const side = ([x0, y0], [x1, y1]) => {
    if (y0 === y1) return;
    for (let b = Math.floor(Math.min(y0, y1)) + 90; b <= Math.floor(Math.max(y0, y1)) + 90; b++) bands[b]?.push([x0, y0, x1, y1]);
  };
  for (const ring of rings) {
    const run = [ring[0]];
    for (let k = 1; k <= ring.length; k++) {
      const [lon, lat] = ring[k % ring.length], d = lon - ring[k - 1][0];
      run.push([run.at(-1)[0] + (Math.abs(d) > 180 && Math.abs(d) < 360 ? d - 360 * Math.sign(d) : d), lat]);
    }
    const [first, last] = [run[0], run.at(-1)];
    if (Math.abs(last[0] - first[0]) > 1) {
      const pole = ring.reduce((s, p) => s + p[1], 0) < 0 ? -90 : 90;
      run.push([last[0], pole], [first[0], pole], first);
    }
    for (let k = 1; k < run.length; k++) side(run[k - 1], run[k]);
  }
  return (lon, lat) => {
    const x = ((((lon + 180) % 360) + 360) % 360) - 180;
    let inside = false;
    for (const [x0, y0, x1, y1] of bands[Math.floor(lat) + 90]) {
      if ((y0 <= lat) === (y1 <= lat)) continue;
      const cross = x0 + ((lat - y0) * (x1 - x0)) / (y1 - y0);
      for (const turn of [-360, 0, 360]) if (cross > x + turn) inside = !inside;
    }
    return inside;
  };
}

/** Lakes and rivers come from OpenStreetMap only on prints this size across or smaller, as roads do. */
export const WATER_MAX_KM = 50;
/** A patch of water smaller than this on the model (mm²) stays land: the grid could only show it as a pit. */
export const WATER_MIN_MM2 = 4;
/** How far round a water point (grid steps) its level looks for the lowest water, so the blur at a shore doesn't lift it. */
export const WATER_REACH = 2;
const NOT_WATER = new Set(['wastewater']);

/** The Overpass query for every lake, pond, reservoir and river area, and every river line, in a lon/lat box, or in any of a list of them, with its outline. */
export function overpassWaterQuery(b) {
  const parts = overpassBoxes(b).map((box) => ['natural"="water', 'waterway"="riverbank']
    .map((tag) => `way["${tag}"](${box});relation["${tag}"]["type"="multipolygon"](${box});`).join('') + `way["waterway"="river"](${box});`);
  return `[out:json][timeout:90];(${parts.join('')});out geom;`;
}

/** River and canal water mapped as an area: a riverbank, or natural=water tagged as a river, canal or stream. The rest is a lake. */
export const wideRiver = (tags = {}) => tags.waterway === 'riverbank' || ['river', 'canal', 'stream', 'rapids'].includes(tags.water);

/**
 * A water area's rings from an OSM element, as [lon, lat] points without the
 * repeated last one: a closed way's outline, or a multipolygon's outer and
 * inner rings together, to be filled even-odd so islands stay land. Empty for
 * anything that isn't open water at the surface.
 */
export function waterRings(el) {
  const tags = el.tags || {};
  if (NOT_WATER.has(tags.water) || tags.covered === 'yes' || (tags.tunnel && tags.tunnel !== 'no') || tags.location === 'underground') return [];
  const pts = (g) => g.map((p) => [p.lon, p.lat]);
  const open = (ring) => ring.slice(0, -1);
  if (el.type === 'way') {
    const g = el.geometry || [];
    const closed = g.length >= 4 && g[0].lon === g[g.length - 1].lon && g[0].lat === g[g.length - 1].lat;
    return closed ? [open(pts(g))] : [];
  }
  if (el.type !== 'relation') return [];
  return joinRings((el.members || [])
    .filter((m) => m.type === 'way' && ['outer', 'inner', ''].includes(m.role || '') && m.geometry)
    .map((m) => pts(m.geometry))).map(open);
}

/**
 * An Overpass water reply shared out among the cells it was asked for, as
 * elementsByCell does, but each water area cut to the cell it is kept in, as
 * { type: 'water', id, rings, wide }, wide for a river's area rather than a
 * lake's (wideRiver). One lake can be a great many points (all of
 * Lake Michigan comes back for a print on its shore), and each cell keeps only
 * its own piece of it. A ring cut to a cell still fills even-odd as the whole
 * did within the cell, so the pieces of every cell together are the area.
 * A river line is kept whole in every cell it may cross, as
 * { type: 'river', id, line }, since its level runs along it from the source.
 */
export function waterByCell(osm, cells, z) {
  const out = new Map(cells.map((c) => [`${c.x}/${c.y}`, []]));
  for (const el of osm.elements || []) {
    const line = riverLine(el);
    if (line) {
      const lb = lonLatBounds(line.map(([lon, lat]) => ({ lon, lat })));
      for (const c of cellsForBounds(lb, z)) out.get(`${c.x}/${c.y}`)?.push({ type: 'river', id: `way${el.id}`, line });
      continue;
    }
    const rings = waterRings(el);
    if (!rings.length) continue;
    const wide = wideRiver(el.tags);
    // by a loop, not lonLatBounds: a big lake's points are too many to spread into Math.min
    const b = { west: Infinity, east: -Infinity, south: Infinity, north: -Infinity };
    for (const ring of rings) {
      for (const [lon, lat] of ring) {
        if (lon < b.west) b.west = lon; if (lon > b.east) b.east = lon;
        if (lat < b.south) b.south = lat; if (lat > b.north) b.north = lat;
      }
    }
    for (const c of cellsForBounds(b, z)) {
      const list = out.get(`${c.x}/${c.y}`);
      if (!list) continue;
      const cb = cellBounds(c, z);
      const box = [[cb.west, cb.south], [cb.east, cb.south], [cb.east, cb.north], [cb.west, cb.north]];
      const cut = rings.map((r) => clipToConvex(r, box)).filter(Boolean);
      if (cut.length) list.push({ type: 'water', id: `${el.type}${el.id}@${c.x}/${c.y}`, rings: cut, wide });
    }
  }
  return out;
}

/**
 * The water on an n x n grid (row 0 along the model's top), as a Uint8Array
 * with a 1 for each point inside a water area of osm (from waterByCell) and
 * above sea level: water at or under it is the sea's, cut flat already.
 * frame places the lon/lat rings on the model; on a projected print, where a
 * ring can run round the far side of the world, each point is looked up in the
 * rings instead (lonLatFill). Patches smaller than
 * minMm2 are left out.
 */
export function waterPoints(osm, heights, n, widthMm, frame, minMm2 = WATER_MIN_MM2) {
  const step = widthMm / (n - 1);
  const water = new Uint8Array(n * n);
  for (const el of osm.elements || []) {
    if (frame.projected) {
      const wet = lonLatFill(el.rings || []);
      for (let k = 0; k < n * n; k++) {
        if (water[k] || !(heights[k] > 0)) continue;
        const { lon, lat } = frame.toLonLat((k % n) * step, (n - 1 - Math.floor(k / n)) * step);
        if (wet(lon, lat)) water[k] = 1;
      }
      continue;
    }
    // Every ring's crossings of each row together, filled in pairs: even-odd, so an island stays land.
    const rows = new Map();
    for (const ring of el.rings || []) {
      const g = ring.map(([lon, lat]) => { const [x, y] = frame.toMm(lon, lat); return [x / step, n - 1 - y / step]; });
      for (let a = 0, b = g.length - 1; a < g.length; b = a++) {
        const [x0, y0] = g[b], [x1, y1] = g[a];
        if (y0 === y1) continue;
        const lo = Math.max(0, Math.ceil(Math.min(y0, y1))), hi = Math.min(n - 1, Math.ceil(Math.max(y0, y1)) - 1);
        for (let j = lo; j <= hi; j++) (rows.get(j) || rows.set(j, []).get(j)).push(x0 + ((j - y0) * (x1 - x0)) / (y1 - y0));
      }
    }
    for (const [j, xs] of rows) {
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        for (let i = Math.max(0, Math.ceil(xs[k])); i <= Math.min(n - 1, Math.floor(xs[k + 1])); i++) water[j * n + i] = 1;
      }
    }
  }
  for (let k = 0; k < n * n; k++) if (!(heights[k] > 0)) water[k] = 0;
  // Drop the patches too small to show, in 4-connected pieces as the shoreline finds the sea.
  const minPoints = minMm2 / (step * step);
  const seen = new Uint8Array(n * n);
  for (let start = 0; start < n * n; start++) {
    if (!water[start] || seen[start]) continue;
    const patch = [], stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const k = stack.pop();
      patch.push(k);
      const i = k % n, j = (k - i) / n;
      for (const q of [i > 0 ? k - 1 : -1, i < n - 1 ? k + 1 : -1, j > 0 ? k - n : -1, j < n - 1 ? k + n : -1]) {
        if (q >= 0 && water[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    if (patch.length < minPoints) for (const k of patch) water[k] = 0;
  }
  return water;
}

/**
 * The water on an n x n grid as waterPoints finds it, split into { lakes,
 * wide }: a Uint8Array each, wide for the points of a river's area (wideRiver)
 * and lakes for the rest. Where a lake and a river's area overlap, the lake
 * has it. The patches too small to show are found in the two together, so a
 * river's short reach into a lake isn't lost for being short.
 */
export function waterKinds(osm, heights, n, widthMm, frame) {
  const all = waterPoints(osm, heights, n, widthMm, frame);
  const still = waterPoints({ elements: (osm.elements || []).filter((el) => !el.wide) }, heights, n, widthMm, frame, 0);
  const lakes = new Uint8Array(n * n), wide = new Uint8Array(n * n);
  for (let k = 0; k < n * n; k++) if (all[k]) (still[k] ? lakes : wide)[k] = 1;
  return { lakes, wide };
}

/**
 * Sinks the water (from waterPoints) into a millimetre grid: each water point
 * to depthMm under the lowest water within WATER_REACH grid steps of it, so
 * a lake is one flat level under its shore and a river steps down with its
 * valley, never leaving less than minMm of model under it. A negative depthMm
 * raises it that far over the same level instead, as a flat top, lifting
 * only what is under it. Still a height grid, so the STL stays closed.
 */
export function carveWater(mm, water, n, depthMm, minMm = 0.6) {
  const r = WATER_REACH;
  return mm.map((z, k) => {
    if (!water[k]) return z;
    const i = k % n, j = (k - i) / n;
    let low = z;
    for (let jj = Math.max(0, j - r); jj <= Math.min(n - 1, j + r); jj++) {
      for (let ii = Math.max(0, i - r); ii <= Math.min(n - 1, i + r); ii++) {
        const q = jj * n + ii;
        if (water[q] && mm[q] < low) low = mm[q];
      }
    }
    return depthMm < 0 ? Math.max(z, low - depthMm) : Math.max(Math.min(z, minMm), Math.min(z, low - depthMm));
  });
}

// ---------- narrow rivers ----------

/** A river mapped only as a line is cut at least this wide (mm on the model), or its real width where a small print makes that wider. */
export const RIVER_WIDTH_MM = 0.8;
/** A river's width where OpenStreetMap gives none (m). */
export const RIVER_WIDTH_M = 20;

/**
 * A river line's points from an OSM way, as [lon, lat, width m] in the way's
 * own order, which OpenStreetMap draws downstream. Null for anything that
 * isn't a river at the surface.
 */
export function riverLine(el) {
  const tags = el.tags || {};
  if (el.type !== 'way' || tags.waterway !== 'river' || !el.geometry || el.geometry.length < 2) return null;
  if ((tags.tunnel && tags.tunnel !== 'no') || tags.covered === 'yes' || tags.location === 'underground') return null;
  const w = parseFloat(tags.width);
  const widthM = w > 0 && w < 5000 ? w : RIVER_WIDTH_M;
  return el.geometry.map((p) => [p.lon, p.lat, widthM]);
}

/** The river lines of osm (from waterByCell) on the model, as [x mm, y mm, width m] points, downstream. */
export function riverLines(osm, frame) {
  return (osm.elements || []).filter((el) => el.type === 'river')
    .map((el) => el.line.map(([lon, lat, w]) => [...frame.toMm(lon, lat), w]));
}

/**
 * Cuts the rivers (from riverLines) into a millimetre grid (row 0 north) as
 * channels: the grid points within half a river's width of its line, and
 * the point nearest it all along, so the channel never breaks, sink to
 * depthMm under the lowest ground the river has passed over since its
 * source. So a channel only ever steps down, however the elevation data
 * wobbles under it. Where rivers share a point (one joining another, or a
 * river drawn in several ways), the lowest level reaching it goes on down
 * each of them. With local set the bed (or ridge) goes by the ground at each
 * point instead: people don't thin out downstream as land falls, so the
 * lowest since the source would be a trench through every city. Points in skip (the lakes and wide rivers, sunk on their own)
 * and at or under sea level (heights in metres, at most 0) are left alone,
 * and no point is left with less than minMm of model under it. A negative
 * depthMm raises the river that far over the same level instead, as a ridge,
 * lifting only what is under it. Returns { mm, mask, km }: the new grid, a
 * Uint8Array with a 1 for each point cut, and the length of river on the grid
 * in km.
 */
export function carveRivers(mm, rivers, n, { widthMm, mmPerMetre, depthMm, skip = null, heights = null, minMm = 0.6, local = false }) {
  const step = widthMm / (n - 1);
  const inside = (x, y) => x >= 0 && x <= widthMm && y >= 0 && y <= widthMm;
  let lengthMm = 0;
  // each line as samples at most half a grid step apart, so its nearest grid point moves at most one step each way between them
  const lines = rivers.map((line) => {
    const out = [];
    for (let k = 0; k < line.length; k++) {
      const [x, y, w] = line[k];
      const half = Math.max(RIVER_WIDTH_MM, w * mmPerMetre) / 2;
      out.push({ x, y, half, key: `${x},${y}` });
      if (k + 1 === line.length) break;
      const [bx, by] = line[k + 1], len = Math.hypot(bx - x, by - y);
      const parts = Math.max(1, Math.ceil(len / (step / 2)));
      for (let s = 1; s < parts; s++) out.push({ x: x + ((bx - x) * s) / parts, y: y + ((by - y) * s) / parts, half, key: null });
      for (let s = 0; s < parts; s++) {
        const t = (s + 0.5) / parts; // the length on the grid, measured a piece at a time
        if (inside(x + (bx - x) * t, y + (by - y) * t)) lengthMm += len / parts;
      }
    }
    for (const p of out) p.ground = inside(p.x, p.y) ? gridAt(mm, n, widthMm, p.x, p.y) : Infinity;
    return out;
  });
  // The lowest level reaching each shared point, carried on until nothing lowers.
  const level = new Map();
  if (local) for (const line of lines) for (const p of line) p.run = p.ground;
  for (let pass = 0, changed = !local; changed && pass < 100; pass++) {
    changed = false;
    for (const line of lines) {
      let run = Infinity;
      for (const p of line) {
        if (p.key) { const l = level.get(p.key); if (l < run) run = l; }
        if (p.ground < run) run = p.ground;
        p.run = run;
        if (p.key && !(level.get(p.key) <= run)) { level.set(p.key, run); changed = true; }
      }
    }
  }
  const bed = new Float64Array(n * n).fill(Infinity);
  for (const line of lines) stampLine(line.map((p) => ({ x: p.x, y: p.y, half: p.half, z: p.run - depthMm })), n, widthMm, bed);
  return { ...setLevels(mm, bed, n, { skip, heights, minMm, raise: depthMm < 0 }), km: lengthMm / mmPerMetre / 1000 };
}

// ---------- zip ----------

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** The CRC-32 of a Uint8Array, as ZIP files carry it. */
export function crc32(bytes) {
  let c = 0xffffffff;
  for (let k = 0; k < bytes.length; k++) c = CRC_TABLE[(c ^ bytes[k]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Files ({ name, data: Uint8Array }) as a ZIP archive, stored rather than
 * compressed, so it needs no library and every unzipper reads it. Without
 * ZIP64 it holds up to 4 GB, far past a set of print pieces.
 */
export function zipFiles(files, made = new Date()) {
  const enc = new TextEncoder();
  const time = (made.getHours() << 11) | (made.getMinutes() << 5) | (made.getSeconds() >> 1);
  const date = ((Math.max(1980, made.getFullYear()) - 1980) << 9) | ((made.getMonth() + 1) << 5) | made.getDate();
  const parts = [], central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBytes = enc.encode(name), crc = crc32(data);
    // the fields a local header and its central directory entry share, from "version needed" on
    const common = (v) => {
      v.setUint16(0, 20, true); v.setUint16(2, 0x0800, true); // version 2.0, names in UTF-8
      v.setUint16(4, 0, true); v.setUint16(6, time, true); v.setUint16(8, date, true); // stored
      v.setUint32(10, crc, true); v.setUint32(14, data.length, true); v.setUint32(18, data.length, true);
      v.setUint16(22, nameBytes.length, true); v.setUint16(24, 0, true);
    };
    const local = new Uint8Array(30 + nameBytes.length), lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    common(new DataView(local.buffer, 4));
    local.set(nameBytes, 30);
    const entry = new Uint8Array(46 + nameBytes.length), ev = new DataView(entry.buffer);
    ev.setUint32(0, 0x02014b50, true);
    ev.setUint16(4, 20, true); // made by version 2.0
    common(new DataView(entry.buffer, 6));
    ev.setUint32(42, offset, true); // comment, disk, attributes: all 0
    entry.set(nameBytes, 46);
    parts.push(local, data);
    central.push(entry);
    offset += local.length + data.length;
  }
  const size = central.reduce((s, e) => s + e.length, 0);
  const end = new Uint8Array(22), endv = new DataView(end.buffer);
  endv.setUint32(0, 0x06054b50, true);
  endv.setUint16(8, files.length, true); endv.setUint16(10, files.length, true);
  endv.setUint32(12, size, true); endv.setUint32(16, offset, true);
  const out = new Uint8Array(offset + size + 22);
  let at = 0;
  for (const p of [...parts, ...central, end]) { out.set(p, at); at += p.length; }
  return out;
}

// ---------- saved OpenStreetMap areas ----------

/**
 * OpenStreetMap data is fetched and kept by web-mercator cell rather than by
 * print, so a print that moves, grows or turns over ground already read needs
 * no new query. Buildings come in zoom 16 cells (610 m across at the equator,
 * 450 m at Boston), so the box asked for is at most a cell wider each way than
 * a 2 km print; roads and water in zoom 13 cells (4.9 km, 3.6 km). Motorways
 * and trunk roads alone (highways), for prints too big for primary roads, come
 * in zoom 11 cells (20 km, 14 km), as a 200 km print would be thousands of the others.
 */
export const OSM_CELL_ZOOM = { buildings: 16, roads: 13, secondary: 13, highways: 11, water: 13 };
/** Saved cells older than this many days are read again. */
export const OSM_CELL_DAYS = 90;

/** Every cell at zoom z that a lon/lat box touches, as { x, y }, row by row from the north. */
export function cellsForBounds(b, z) {
  const nw = lonLatToTile(b.west, b.north, z), se = lonLatToTile(b.east, b.south, z);
  const last = 2 ** z - 1;
  const clamp = (v) => Math.max(0, Math.min(last, Math.floor(v)));
  const out = [];
  for (let y = clamp(nw.y); y <= clamp(se.y); y++) for (let x = clamp(nw.x); x <= clamp(se.x); x++) out.push({ x, y });
  return out;
}

/** The lon/lat box of one cell at zoom z. */
export function cellBounds({ x, y }, z) {
  const nw = tileToLonLat(x, y, z), se = tileToLonLat(x + 1, y + 1, z);
  return { west: nw.lon, east: se.lon, south: se.lat, north: nw.lat };
}

/**
 * Cells covered by as few lon/lat boxes as a simple sweep finds: runs along
 * each row, then runs of the same columns in rows one under another joined.
 * Asking Overpass for these, not the one box round them all, leaves out the
 * cells already saved between them.
 */
export function cellBoxes(cells, z) {
  const rows = new Map();
  for (const c of cells) (rows.get(c.y) || rows.set(c.y, []).get(c.y)).push(c.x);
  const open = new Map(); // "x0/x1" -> { x0, x1, y0, y1 } still growing down
  const done = [];
  for (const y of [...rows.keys()].sort((a, b) => a - b)) {
    const xs = [...new Set(rows.get(y))].sort((a, b) => a - b);
    const runs = [];
    for (const x of xs) {
      const run = runs[runs.length - 1];
      if (run && x === run.x1 + 1) run.x1 = x; else runs.push({ x0: x, x1: x });
    }
    const next = new Map();
    for (const { x0, x1 } of runs) {
      const key = `${x0}/${x1}`, prev = open.get(key);
      if (prev && prev.y1 === y - 1) { prev.y1 = y; next.set(key, prev); open.delete(key); } else next.set(key, { x0, x1, y0: y, y1: y });
    }
    done.push(...open.values());
    open.clear();
    for (const [k, v] of next) open.set(k, v);
  }
  done.push(...open.values());
  return done.map(({ x0, x1, y0, y1 }) => {
    const nw = cellBounds({ x: x0, y: y0 }, z), se = cellBounds({ x: x1, y: y1 }, z);
    return { west: nw.west, north: nw.north, east: se.east, south: se.south };
  });
}

/** The lon/lat box round an OSM element's geometry (a way's points, or a relation's members'), or null. */
export function elementBounds(el) {
  const points = el.geometry || (el.members || []).flatMap((m) => m.geometry || []);
  if (points.length) return lonLatBounds(points);
  const b = el.bounds;
  return b ? { west: b.minlon, east: b.maxlon, south: b.minlat, north: b.maxlat } : null;
}

/**
 * An Overpass reply shared out among the cells it was asked for, as a Map
 * from "x/y" to that cell's elements. An element goes to every cell its box
 * touches, so one that crosses a cell edge is kept in both.
 */
export function elementsByCell(osm, cells, z) {
  const out = new Map(cells.map((c) => [`${c.x}/${c.y}`, []]));
  for (const el of osm.elements || []) {
    const b = elementBounds(el);
    if (!b) continue;
    for (const { x, y } of cellsForBounds(b, z)) out.get(`${x}/${y}`)?.push(el);
  }
  return out;
}

/** Saved cells' elements as one Overpass-like reply, each element once. */
export function mergeElements(lists) {
  const seen = new Set(), elements = [];
  for (const list of lists) {
    for (const el of list) {
      const id = `${el.type}/${el.id}`;
      if (!seen.has(id)) { seen.add(id); elements.push(el); }
    }
  }
  return { elements };
}

/**
 * What went wrong in an Overpass reply that came back as a success, or null.
 * A query that runs out of time or memory is answered with whatever it had
 * found by then and a remark, so its data is not to be used or kept.
 */
export function overpassFailure({ remark } = {}) {
  if (!remark || !/error|timed out|out of memory/i.test(remark)) return null;
  return /timed out/i.test(remark) ? 'Overpass ran out of time' : /out of memory/i.test(remark) ? 'Overpass ran out of memory' : 'Overpass stopped partway';
}

/** Whether a cell read on readAt (YYYY-MM-DD) is due to be read again on today. */
export function cellStale(readAt, today, days = OSM_CELL_DAYS) {
  return (Date.parse(today) - Date.parse(readAt)) / 86400000 > days;
}
