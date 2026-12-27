// Makes the border lines the Print tab downloads, src/borders-countries.json and
// src/borders-states.json, from Natural Earth's 1:10m lines (public domain): node scripts/borders.mjs
// Its GeoJSON is read from a tagged release and kept in output/natural-earth, about 45 MB in all,
// so a second run fetches none. It takes a minute or two, most of it telling land from sea.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import * as core from '../src/core.js';

const VERSION = 'v5.1.2';
const KEPT = 'output/natural-earth';
/** How far a line may move when it is simplified (km): 0.12 mm on a 500 km print 120 mm wide, and finer than 1:10m maps are drawn. */
const TOLERANCE_KM = 0.5;
/** Steps to a degree in the files: 0.005 degrees, 550 m, so a point is at most 280 m off north or south. */
const PER_DEGREE = 200;
/** Lines from this Natural Earth zoom on are too close together for any print, so they are left out. */
const ZOOM_MAX = 10;
/** A border this near the coast (km) for this far (km) is the coast, which the print has already. */
const COAST_KM = 2;
const COAST_RUN_KM = 15;
/** A stretch over the sea shorter than this (km) is a river mouth or the two maps' coasts differing, and stays. */
const SEA_RUN_KM = 3;
/** What a cut leaves shorter than this (km) goes too. */
const SCRAP_KM = 3;

/**
 * Natural Earth's classes of line printed. Its own view is who holds the ground, so
 * disputed borders and lines of control print as any other. Leases and buffer
 * zones lie inside a country, and its indicators run over the sea.
 */
export const COUNTRY_CLASSES = ['International boundary (verify)', 'Disputed (please verify)', 'Indefinite (please verify)',
  'Line of control (please verify)', 'Indeterminant frontier'];
export const STATE_CLASSES = ['Admin-1 boundary', 'Admin-1 region boundary', 'Admin-1 statistical boundary', 'Admin-1 statistical meta bounds'];

/** The lines of the classes in a Natural Earth layer, as { zoom, line }, line [lon, lat] points and zoom the web map zoom each is first drawn at. */
export function layerLines(geojson, classes) {
  const out = [];
  for (const { properties: p, geometry: g } of geojson.features) {
    if (!g || !classes.includes(p.FEATURECLA)) continue;
    for (const line of g.type === 'LineString' ? [g.coordinates] : g.coordinates) if (line.length > 1) out.push({ zoom: p.MIN_ZOOM ?? 0, line });
  }
  return out;
}

/** A point's key, the same for 180 and -180 degrees. */
const keyOf = ([lon, lat]) => `${Math.round((lon <= -180 ? lon + 360 : lon) * 1e5)},${Math.round(lat * 1e5)}`;

/**
 * Lines of one zoom that meet two at a point joined into one, so each can be
 * simplified whole; where three or more meet, all end, so they still meet
 * after. Longitudes run on over the antimeridian (181 for -179), and the same
 * line given twice comes out once.
 */
export function joinBorders(items) {
  const lines = [], seen = new Set();
  for (const { zoom, line } of items) {
    const keys = line.map(keyOf);
    const id = [keys.join(' '), keys.slice().reverse().join(' ')].sort()[0];
    if (!seen.has(id)) { seen.add(id); lines.push({ zoom, line }); }
  }
  const ends = new Map();
  lines.forEach(({ line }, k) => {
    for (const p of [line[0], line.at(-1)]) {
      const key = keyOf(p);
      if (!ends.has(key)) ends.set(key, []);
      ends.get(key).push(k);
    }
  });
  const used = new Uint8Array(lines.length), out = [];
  const grow = (path, zoom) => {
    for (;;) {
      const key = keyOf(path.at(-1)), at = ends.get(key);
      const next = at.length === 2 ? at.find((k) => !used[k] && lines[k].zoom === zoom) : undefined;
      if (next === undefined) return path;
      used[next] = 1;
      const l = lines[next].line, on = keyOf(l[0]) === key ? l : l.slice().reverse();
      for (const p of on.slice(1)) path.push(p);
    }
  };
  lines.forEach(({ zoom, line }, k) => {
    if (used[k]) return;
    used[k] = 1;
    const path = grow(grow(line.slice(), zoom).reverse(), zoom);
    const run = [path[0].slice(0, 2)];
    for (const [lon, lat] of path.slice(1)) run.push([lon - 360 * Math.round((lon - run.at(-1)[0]) / 360), lat]);
    out.push({ zoom, line: run });
  });
  return out;
}

const kmBetween = (a, b) => core.haversineKm({ lon: a[0], lat: a[1] }, { lon: b[0], lat: b[1] });

/** A line's points no more than a km apart. */
function fine(line) {
  const out = [line[0]];
  for (let k = 1; k < line.length; k++) {
    const [a, b] = [line[k - 1], line[k]], parts = Math.max(1, Math.ceil(kmBetween(a, b)));
    for (let s = 1; s <= parts; s++) out.push([a[0] + ((b[0] - a[0]) * s) / parts, a[1] + ((b[1] - a[1]) * s) / parts]);
  }
  return out;
}

/**
 * The parts of a line left when it is cut where it runs over the sea (atSea)
 * for more than SEA_RUN_KM, or along the coast (byCoast) for more than
 * COAST_RUN_KM. A border that only comes down to the coast is left whole.
 */
export function offCoast(line, atSea, byCoast) {
  const pts = fine(line), along = [0], drop = new Uint8Array(pts.length);
  for (let k = 1; k < pts.length; k++) along.push(along[k - 1] + kmBetween(pts[k - 1], pts[k]));
  for (const [test, runKm] of [[atSea, SEA_RUN_KM], [byCoast, COAST_RUN_KM]]) {
    for (let a = 0; a < pts.length; a++) {
      if (!test(pts[a])) continue;
      let b = a;
      while (b + 1 < pts.length && test(pts[b + 1])) b++;
      if (along[b] - along[a] > runKm) drop.fill(1, a, b + 1);
      a = b;
    }
  }
  if (!drop.includes(1)) return [line];
  const parts = [];
  for (let a = 0; a < pts.length; a++) {
    if (drop[a]) continue;
    let b = a;
    while (b + 1 < pts.length && !drop[b + 1]) b++;
    if (along[b] - along[a] > SCRAP_KM) parts.push(pts.slice(a, b + 1));
    a = b;
  }
  return parts;
}

/** A line simplified to TOLERANCE_KM and written as core.readBorders reads it: its zoom, then its first point and each step on from it. */
export function packBorder({ zoom, line }) {
  const { lon: kx, lat: ky } = core.kmPerDegree(line.reduce((s, p) => s + p[1], 0) / line.length);
  const flat = core.simplifyLine(line.map(([lon, lat]) => [lon * kx, lat * ky]), TOLERANCE_KM);
  const out = [zoom];
  let x = 0, y = 0;
  for (const p of flat) {
    const nx = Math.round((p[0] / kx) * PER_DEGREE), ny = Math.round((p[1] / ky) * PER_DEGREE);
    if (out.length > 1 && nx === x && ny === y) continue;
    out.push(nx - x, ny - y);
    [x, y] = [nx, ny];
  }
  return out.length > 3 ? out : null;
}

/** A Natural Earth layer's GeoJSON, downloaded the first time it is asked for. */
export async function layer(name) {
  mkdirSync(KEPT, { recursive: true });
  const path = `${KEPT}/${VERSION}-${name}.geojson`;
  if (!existsSync(path)) {
    const res = await fetch(`https://raw.githubusercontent.com/nvkelso/natural-earth-vector/${VERSION}/geojson/${name}.geojson`);
    if (!res.ok) throw new Error(`${name}: ${res.status}`);
    writeFileSync(path, Buffer.from(await res.arrayBuffer()));
  }
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** Whether a [lon, lat] is within COAST_KM of any of the coastlines, looked up in squares of a fifth of a degree. */
function nearCoast(coasts) {
  const squares = new Map(), at = (v) => Math.floor(v * 5), wrap = (lon) => (((lon + 180) % 360) + 360) % 360 - 180;
  for (const line of coasts) {
    for (const p of fine(line)) {
      const key = `${at(p[0])},${at(p[1])}`;
      if (!squares.has(key)) squares.set(key, []);
      squares.get(key).push(p);
    }
  }
  return ([lon, lat]) => {
    const p = [wrap(lon), lat];
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) for (const q of squares.get(`${at(p[0]) + i},${at(p[1]) + j}`) || []) if (kmBetween(p, q) < COAST_KM) return true;
    }
    return false;
  };
}

/** Writes packed lines to a file in src/ as core.readBorders reads them, the ones drawn first on top, and says what it came to. */
export function writeLines(file, lines, read) {
  lines.sort((a, b) => a[0] - b[0]);
  const text = `{"source":"Natural Earth ${VERSION.slice(1)}, 1:10m, public domain","perDegree":${PER_DEGREE},"lines":[\n${lines.map((l) => JSON.stringify(l)).join(',\n')}\n]}\n`;
  writeFileSync(`src/${file}`, text);
  const kb = (n) => `${Math.round(n / 1024)} KB`;
  console.log(`src/${file}: ${lines.length} lines of ${lines.reduce((s, l) => s + (l.length - 1) / 2, 0)} points, from ${read.length} of ${read.reduce((s, l) => s + l.line.length, 0)}; ${kb(text.length)}, ${kb(gzipSync(text).length)} as sent (gzip)`);
}

async function main() {
  const flat = ({ features }) => features.flatMap(({ geometry: g }) => (/^Multi/.test(g.type) ? g.coordinates : [g.coordinates]));
  const inLand = core.lonLatFill(flat(await layer('ne_10m_land')).flat().map((ring) => ring.slice(0, -1)));
  const byCoast = nearCoast(flat(await layer('ne_10m_coastline')));
  for (const [name, file, classes] of [
    ['countries', 'ne_10m_admin_0_boundary_lines_land', COUNTRY_CLASSES],
    ['states', 'ne_10m_admin_1_states_provinces_lines', STATE_CLASSES],
  ]) {
    const read = layerLines(await layer(file), classes).filter((l) => l.zoom <= ZOOM_MAX);
    const lines = joinBorders(read).flatMap(({ zoom, line }) => offCoast(line, ([lon, lat]) => !inLand(lon, lat), byCoast).map((part) => ({ zoom, line: part })))
      .map(packBorder).filter(Boolean);
    writeLines(`borders-${name}.json`, lines, read);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
