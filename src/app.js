// app.js - Reach's page: the map, the two tools and their network calls.
// The maths lives in core.js; this file fetches, wires and draws.
import * as core from './core.js';
import * as density from './density.js';
import { lineChart, focusSeries } from './chart.js';
import * as store from './store.js';
import * as sun from './sun.js';

const TERRARIUM = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const OSRM = 'https://router.project-osrm.org/table/v1/driving/';
const GEOCODE = 'https://geocoding-api.open-meteo.com/v1/search';
const REVERSE = 'https://nominatim.openstreetmap.org/reverse';
const OVERPASS = 'https://overpass-api.de/api/interpreter';
// beside this file, and asked for by its version, so a deploy's code never reads the last one's lines
const LINES = (file) => new URL(`${file}${new URL(import.meta.url).search}`, import.meta.url);
const MAX_PLACES = 8;
const BATCH = 299; // destinations per OSRM call, plus the start
const SERIES = ['--s1', '--s2', '--s3', '--s4', '--s5', '--s6', '--s7', '--s8'];
const BANDS = ['#1c5cab', '#3987e5', '#86b6ef', '#b7d3f6']; // map overlays sit on light tiles in either theme
const BAND_LINE = '#0d366b';

const $ = (id) => document.getElementById(id);
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// ---------- remembered settings ----------

const STORE = 'reach.v1';
function loadSettings() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; }
}
function saveSettings() {
  try {
    localStorage.setItem(STORE, JSON.stringify({
      units: state.units,
      tab: state.tab,
      radius: state.radius,
      places: state.places.map(({ name, lat, lon, slot }) => ({ name, lat, lon, slot })),
      origin: state.origin,
      print: state.print,
      printTab: state.printTab,
      limits: $('limits').value,
      detail: $('detail').value,
      sunMeasure: state.sun?.measure,
      sunScale: state.sun?.scale,
    }));
  } catch { /* storage blocked: settings just aren't remembered */ }
}

// Imported tracks, and areas of water (with rings in place of lines), are kept apart, as they can run to thousands of points.
const TRACKS = 'reach.tracks';
function loadTracks() {
  try { return JSON.parse(localStorage.getItem(TRACKS)) || []; } catch { return []; }
}
function saveTracks() {
  try {
    localStorage.setItem(TRACKS, JSON.stringify(state.tracks.map(({ name, lines, rings, levelMm }) => ({ name, lines, rings, levelMm }))));
  } catch { /* storage blocked or full: the tracks just aren't remembered */ }
}

// Bins are kept apart too, as the tracks are.
const BINS = 'reach.bins';
function loadBins() {
  try { return JSON.parse(localStorage.getItem(BINS)) || []; } catch { return []; }
}
function saveBins() {
  try {
    localStorage.setItem(BINS, JSON.stringify(state.bins.map(({ id, ...bin }) => bin)));
  } catch { /* storage blocked: the bins just aren't remembered */ }
}

// Marks are kept apart too, as the bins are: each at its own point, so it stays put when the print moves.
const MARKS = 'reach.marks';
function loadMarks() {
  try { return (JSON.parse(localStorage.getItem(MARKS)) || []).filter((m) => Number.isFinite(m.lat) && Number.isFinite(m.lon)); } catch { return []; }
}
function saveMarks() {
  try {
    localStorage.setItem(MARKS, JSON.stringify(state.marks.map(({ id, ...mark }) => mark)));
  } catch { /* storage blocked: the marks just aren't remembered */ }
}

// Sun pins are kept apart too: a name and a spot each, measured again for whatever date is picked.
const SUN_PINS = 'reach.sunpins';
function loadSunPins() {
  try { return (JSON.parse(localStorage.getItem(SUN_PINS)) || []).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon)); } catch { return []; }
}
function saveSunPins() {
  try {
    localStorage.setItem(SUN_PINS, JSON.stringify(state.sun.pins.map(({ name, lat, lon }) => ({ name, lat, lon }))));
  } catch { /* storage blocked: the pins just aren't remembered */ }
}

const saved = loadSettings();
const state = {
  units: saved.units || 'metric',
  tab: saved.tab || 'height',
  radius: saved.radius || 500,
  places: saved.places || [
    { name: 'Boston, Massachusetts', lat: 42.3601, lon: -71.0589, slot: 0 },
    { name: 'Miami, Florida', lat: 25.7617, lon: -80.1918, slot: 1 },
    { name: 'Cape Town, South Africa', lat: -33.9249, lon: 18.4241, slot: 2 },
  ],
  origin: saved.origin || { name: 'Boston, Massachusetts', lat: 42.3601, lon: -71.0589 },
  drive: null,
  driveMeasure: 'far',
  print: saved.print || { name: 'Mount Washington, New Hampshire', lat: 44.2706, lon: -71.3033 },
  printTab: saved.printTab || 'shape',
  model: null,
  busy: false,
  // { id, name, lines: [[lon, lat], ...] each, levelMm }, the id only for the list
  tracks: loadTracks().map((t, id) => ({ ...t, id })),
  // { id, name, shape, lengthMm, widthMm, depthMm, from, x, y, turn }: x and y mm right and up from the print's centre
  bins: loadBins().map((b, id) => ({ ...b, id })),
  // { id, name, lat, lon, marker, sizeMm, levelMm, turn, label }, as core.newMark makes them
  marks: loadMarks().map((m, id) => ({ ...m, id })),
};
if (saved.limits) $('limits').value = saved.limits;
if (saved.detail) $('detail').value = saved.detail;
$('radius').value = String(state.radius);

// ---------- map ----------

const map = L.map('map', { worldCopyJump: true, zoomControl: true }).setView([30, -40], 3);
// credit is the attribution as plain text, for the corner of a downloaded map image.
const streets = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 18, attribution: '&copy; OpenStreetMap contributors', credit: '© OpenStreetMap contributors',
});
const topo = L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
  maxZoom: 17, attribution: 'Map: &copy; OpenTopoMap (CC-BY-SA), data &copy; OpenStreetMap contributors',
  credit: 'Map © OpenTopoMap (CC-BY-SA), data © OpenStreetMap contributors',
});
topo.addTo(map);
L.control.layers({ Terrain: topo, Streets: streets }, null, { position: 'topright' }).addTo(map);
L.control.scale({ imperial: true, metric: true }).addTo(map);
map.attributionControl.addAttribution('Elevation: Mapzen Terrain Tiles on AWS · Population: <a href="https://www.worldpop.org">WorldPop</a> (CC BY 4.0) · Routing: OSRM');

const heightLayer = L.layerGroup().addTo(map);
const hoverLayer = L.layerGroup().addTo(map);
const driveLayer = L.layerGroup();
const printLayer = L.layerGroup();

// The print's step arrows sit a fixed few pixels outside it, whatever the zoom.
map.on('zoomend', () => { if (state.tab === 'print' && !drag) drawPrintSquare(false); });

map.on('click', async (e) => {
  if (justDragged) return;
  const lat = e.latlng.lat;
  const lon = ((e.latlng.lng + 540) % 360) - 180;
  if (state.tab === 'sun') { addSunPin(lat, lon); return; }
  const name = await placeName(lat, lon);
  if (state.tab === 'height') addPlace({ name, lat, lon });
  else if (state.tab === 'drive') setOrigin({ name, lat, lon });
  else setPrintCentre({ name, lat, lon });
});

async function placeName(lat, lon) {
  const fallback = `${lat.toFixed(3)}, ${lon.toFixed(3)}`;
  try {
    const r = await fetch(`${REVERSE}?format=jsonv2&zoom=10&lat=${lat}&lon=${lon}`, { headers: { Accept: 'application/json' } });
    const j = await r.json();
    const a = j.address || {};
    const town = a.city || a.town || a.village || a.county || j.name;
    const region = a.state || a.country;
    return town ? [town, region].filter(Boolean).join(', ') : fallback;
  } catch {
    return fallback;
  }
}

// ---------- tabs and units ----------

function setTab(tab) {
  state.tab = tab;
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  for (const t of ['height', 'drive', 'print', 'sun']) $(`pane-${t}`).hidden = tab !== t;
  for (const layer of [heightLayer, hoverLayer, driveLayer, printLayer, sunLayer]) map.removeLayer(layer);
  if (tab !== 'sun') stopSunPlay();
  if (tab !== 'print') setPreviewBig(false);
  if (tab === 'height') {
    heightLayer.addTo(map);
    hoverLayer.addTo(map);
    fitPlaces();
  } else if (tab === 'drive') {
    driveLayer.addTo(map);
    drawDrive();
    fitDrive();
  } else if (tab === 'print') {
    printLayer.addTo(map);
    drawPrintSquare(true);
    if (!state.model) buildModel();
  } else {
    sunLayer.addTo(map);
    drawSun();
  }
  saveSettings();
}
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));

// the print settings split in two: the piece's shape, and what is drawn on it
const subtabs = [...document.querySelectorAll('.subtabs button')];
function setPrintTab(tab) {
  state.printTab = tab;
  for (const b of subtabs) {
    const on = b.dataset.subtab === tab;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
    $(b.getAttribute('aria-controls')).hidden = !on;
  }
  saveSettings();
}
subtabs.forEach((b, i) => {
  b.addEventListener('click', () => setPrintTab(b.dataset.subtab));
  b.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const next = subtabs[(i + step + subtabs.length) % subtabs.length];
    setPrintTab(next.dataset.subtab);
    next.focus();
  });
});

function setUnits(units) {
  state.units = units;
  for (const b of document.querySelectorAll('.units button')) b.setAttribute('aria-pressed', String(b.dataset.units === units));
  for (const o of $('radius').options) o.textContent = core.formatDistance(Number(o.value), units).replace(/\.0 /, ' ');
  for (const o of $('print-sea').options) {
    const m = Number(o.value);
    if (m > 0 && m < 11000) o.textContent = `Down to ${core.formatHeight(m, units)}`;
  }
  for (const o of $('print-default').options) {
    o.textContent = `${o.textContent.split(' (')[0]} (${core.formatHeight(Number(o.value), units)})`;
  }
  for (const o of $('print-candidate').options) {
    const c = core.PRINT_CANDIDATES[o.value];
    if (c) o.textContent = candidateLabel(c, units);
  }
  for (const o of $('print-fixed').options) o.textContent = fixedLabel(Number(o.value));
  showFixedHint();
  renderHeight();
  renderDrive();
  renderPrintTable();
  saveSettings();
}
document.querySelectorAll('.units button').forEach((b) => b.addEventListener('click', () => setUnits(b.dataset.units)));

const xFactor = () => (state.units === 'imperial' ? 0.621371 : 1);
const yFactor = () => (state.units === 'imperial' ? 3.28084 : 1);
const distUnit = () => (state.units === 'imperial' ? 'mi' : 'km');
const heightUnit = () => (state.units === 'imperial' ? 'ft' : 'm');

// ---------- search ----------

function searchBox(inputId, listId, onPick) {
  const input = $(inputId);
  const list = $(listId);
  let timer = null;
  let results = [];
  let active = -1;
  const close = () => { list.hidden = true; active = -1; };
  const pick = (r) => {
    const name = [r.name, r.admin1 || r.country].filter(Boolean).join(', ');
    onPick({ name, lat: r.latitude, lon: r.longitude });
    input.value = '';
    close();
  };
  const show = () => {
    list.innerHTML = '';
    results.forEach((r, k) => {
      const li = document.createElement('li');
      li.innerHTML = `${escapeHtml(r.name)} <small>${escapeHtml([r.admin1, r.country].filter(Boolean).join(', '))}</small>`;
      if (k === active) li.className = 'active';
      li.addEventListener('mousedown', (e) => { e.preventDefault(); pick(r); });
      list.append(li);
    });
    list.hidden = results.length === 0;
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) { results = []; close(); return; }
    timer = setTimeout(async () => {
      try {
        const r = await fetch(`${GEOCODE}?name=${encodeURIComponent(q)}&count=6&language=en`);
        results = (await r.json()).results || [];
      } catch { results = []; }
      active = -1;
      show();
    }, 250);
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown') { active = Math.min(results.length - 1, active + 1); show(); e.preventDefault(); }
    if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); show(); e.preventDefault(); }
    if (e.key === 'Enter' && results.length) { pick(results[Math.max(0, active)]); e.preventDefault(); }
    if (e.key === 'Escape') close();
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
}

// ---------- elevation tiles ----------

const tileCache = new Map();
let inFlight = 0;
const waiting = [];
async function limited(fn) {
  if (inFlight >= 6) await new Promise((r) => waiting.push(r));
  inFlight++;
  try { return await fn(); } finally { inFlight--; waiting.shift()?.(); }
}

/** The most elevation tiles ('tiles', a few hundred MB) and population tiles ('people', 270 KB each) kept between visits; past it the oldest go first. */
const TILES_KEPT = { tiles: 3000, people: 600 };
const tilesKept = { tiles: null, people: null };
let keptTimer = 0;
/** One elevation tile's PNG, from those kept between visits or else fetched and kept. The tiles don't change, so a kept one never goes stale. */
async function tileBlob(key) {
  const saved = await store.get('tiles', key);
  if (saved?.blob) return saved.blob;
  const blob = await limited(async () => {
    const res = await fetch(TERRARIUM(...key.split('/')));
    if (!res.ok) throw new Error(`elevation tile ${key}: ${res.status}`);
    return res.blob();
  });
  keepTile('tiles', key, blob);
  return blob;
}

async function keepTile(kind, key, blob) {
  if (!(await store.putMany(kind, [[key, { blob, savedAt: Date.now() }]]))) return;
  tilesKept[kind] = (tilesKept[kind] ?? await store.count(kind)) + 1;
  if (tilesKept[kind] > TILES_KEPT[kind]) {
    const drop = Math.round(TILES_KEPT[kind] / 10);
    tilesKept[kind] -= drop;
    await store.dropOldest(kind, 'savedAt', drop);
  }
  clearTimeout(keptTimer);
  keptTimer = setTimeout(showKept, 1000); // once a run of tiles settles, not for each
}

/** Elevations of one tile as a Float32Array of 256 x 256 metres, despiked as a coarse one if asked (core.keepsIslands). */
function elevationTile(z, x, y, coarse = false) {
  const tile = `${z}/${x}/${y}`, key = coarse ? `${tile} coarse` : tile;
  if (!tileCache.has(key)) {
    const p = (async () => {
      const bmp = await createImageBitmap(await tileBlob(tile));
      const canvas = new OffscreenCanvas(256, 256);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0);
      const px = ctx.getImageData(0, 0, 256, 256).data;
      const out = new Float32Array(256 * 256);
      for (let k = 0; k < out.length; k++) out[k] = core.terrariumElevation(px[k * 4], px[k * 4 + 1], px[k * 4 + 2]);
      return core.despike(out, 256, coarse);
    })();
    p.catch(() => tileCache.delete(key));
    tileCache.set(key, p);
    if (tileCache.size > 600) tileCache.delete(tileCache.keys().next().value);
  }
  return tileCache.get(key);
}

/**
 * One tile of one of WorldPop's two grids just as it was sent, holes and all
 * (density.parseDensityTile), kept between visits like the elevation's.
 */
function densityReply(service, z, x, y) {
  const key = `${density.DENSITY_YEAR}/${service}/${z}/${x}/${y}`;
  if (!tileCache.has(key)) {
    const p = (async () => {
      const saved = await store.get('people', key);
      if (saved?.blob) return density.parseDensityTile(await saved.blob.arrayBuffer());
      const blob = await limited(async () => {
        let res;
        try {
          res = await fetch(density.densityTileUrl(z, x, y, service), { signal: AbortSignal.timeout(60000) });
        } catch { throw new Error("WorldPop can't be reached"); }
        if (!res.ok) throw new Error(`WorldPop can't be reached: it answered ${res.status}`);
        return res.blob();
      });
      const people = density.parseDensityTile(await blob.arrayBuffer()); // throws on a reply not worth keeping
      keepTile('people', key, blob);
      return people;
    })();
    p.catch(() => tileCache.delete(key));
    tileCache.set(key, p);
    if (tileCache.size > 600) tileCache.delete(tileCache.keys().next().value);
  }
  return tileCache.get(key);
}

/** People per km2 on one tile, NaN on water, the 100 m grid's holes filled from the 1 km one (density.holeWeights). */
async function densityTile(z, x, y) {
  const service = density.densityService(z);
  if (service === '1km') return densityReply(service, z, x, y);
  const read = async (from) => new Map(await Promise.all(density.holeTiles({ z, x, y })
    .map(async (t) => [`${t.z}/${t.x}/${t.y}`, await densityReply(from, t.z, t.x, t.y)])));
  const [people, fine, coarse] = await Promise.all([densityReply('100m', z, x, y), read('100m'), read('1km')]);
  const weights = density.holeWeights({ z, x, y }, fine, coarse);
  return weights ? density.fillHoles(people, await densityReply('1km', z, x, y), weights) : people;
}

/** Calls visit(lon, lat, metres) for every pixel of every tile, with progress. */
async function eachPixel(tiles, visit, onProgress) {
  let done = 0;
  await Promise.all(tiles.map(async (t) => {
    const elev = await elevationTile(t.z, t.x, t.y);
    const lons = new Float64Array(256);
    const lats = new Float64Array(256);
    for (let k = 0; k < 256; k++) {
      lons[k] = core.tileToLonLat(t.x + (k + 0.5) / 256, 0, t.z).lon;
      lats[k] = core.tileToLonLat(0, t.y + (k + 0.5) / 256, t.z).lat;
    }
    for (let py = 0; py < 256; py++) {
      const lat = lats[py];
      for (let px = 0; px < 256; px++) visit(lons[px], lat, elev[py * 256 + px]);
    }
    onProgress(++done, tiles.length);
    await new Promise((r) => setTimeout(r)); // let the page breathe between tiles
  }));
}

// ---------- height tool ----------

function placeColor(p) { return cssVar(SERIES[p.slot]); }

function addPlace(place) {
  if (state.places.length >= MAX_PLACES) {
    status('height', `Eight places at most. Remove one to add ${place.name}.`, true);
    return;
  }
  const used = new Set(state.places.map((p) => p.slot));
  const slot = SERIES.findIndex((_, s) => !used.has(s));
  state.places.push({ ...place, slot });
  renderPlaces();
  saveSettings();
  measure();
}

function removePlace(k) {
  state.places.splice(k, 1);
  renderPlaces();
  renderHeight();
  saveSettings();
}

function renderPlaces() {
  const ul = $('places');
  ul.innerHTML = '';
  state.places.forEach((p, k) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="swatch" style="background:${placeColor(p)}"></span>
      <span class="name">${escapeHtml(p.name)}</span><span class="coords">${p.lat.toFixed(2)}, ${p.lon.toFixed(2)}</span>
      <button aria-label="Remove ${escapeHtml(p.name)}">×</button>`;
    li.querySelector('button').addEventListener('click', () => removePlace(k));
    li.addEventListener('pointerenter', () => focusSeries($('height-chart'), p.name));
    li.addEventListener('pointerleave', () => focusSeries($('height-chart'), null));
    ul.append(li);
  });
  heightLayer.clearLayers();
  // A shaded circle for each radius in the table, largest first; nested ones darken toward the place.
  const rings = state.places.map((p) => (p.points ? core.tableRings(p.points, tableHeights(), p.radius) : null));
  state.places.forEach((p, k) => {
    for (const r of [...(rings[k]?.radii || [])].reverse()) {
      L.circle([p.lat, p.lon], { radius: r * 1000, color: placeColor(p), weight: 1, opacity: 0.6, fillColor: placeColor(p), fillOpacity: 0.06, interactive: false })
        .addTo(heightLayer);
    }
  });
  state.places.forEach((p, k) => {
    L.circleMarker([p.lat, p.lon], { radius: 7, color: '#fff', weight: 2, fillColor: placeColor(p), fillOpacity: 1 })
      .bindTooltip(p.name).addTo(heightLayer);
    for (const top of rings[k]?.summits || []) {
      L.circleMarker([top.lat, top.lon], { radius: 5, color: placeColor(p), weight: 2, fillColor: '#fff', fillOpacity: 1 })
        .bindTooltip(`Highest within ${distanceRange(top.minKm, top.maxKm)} of ${p.name.split(',')[0]}: ${core.formatHeight(top.metres, state.units)}`)
        .addTo(heightLayer);
    }
  });
}

/** The heights the table asks about, round numbers in the units on show. */
function tableHeights() {
  return state.units === 'imperial' ? [500, 1000, 3000, 5000, 10000].map((ft) => ft / 3.28084) : [100, 500, 1000, 2000, 3000];
}

/** "40 km", or "40–100 km" when a summit is the highest over a span of radii. */
function distanceRange(minKm, maxKm) {
  const hi = core.formatDistance(maxKm, state.units);
  if (minKm === maxKm) return hi;
  return `${core.formatDistance(minKm, state.units).replace(/ (km|mi)$/, '')}–${hi}`;
}

function fitPlaces() {
  if (!state.places.length) return;
  const bounds = L.latLngBounds(state.places.map((p) => [p.lat, p.lon]));
  if (state.places.length === 1) map.setView(bounds.getCenter(), 7);
  else map.fitBounds(bounds.pad(0.25));
}

let measureRun = 0;
async function measure() {
  const run = ++measureRun;
  const radius = Number($('radius').value);
  state.radius = radius;
  saveSettings();
  $('measure').disabled = true;
  try {
    for (const [k, p] of state.places.entries()) {
      if (p.points && p.radius === radius) continue;
      const z = core.pickZoom(p, radius, 160);
      const tiles = core.tilesForRadius(p, radius, z);
      const profile = core.makeProfile(p, radius, 300);
      const res = Math.round(core.pixelMetres(p.lat, z));
      await eachPixel(tiles, (lon, lat, m) => core.addSample(profile, lon, lat, m), (done, total) => {
        if (run !== measureRun) return;
        progress('height', `Reading the ground around ${p.name.split(',')[0]} (${k + 1} of ${state.places.length}) at ${res} m per pixel`, done / total);
      });
      if (run !== measureRun) return;
      // Sharpen each step of the running maximum, the points the curve and table are made of.
      // A step that was a glitch drops out, which can expose new steps, so go round until
      // every step has been read up close.
      const seen = new Set();
      for (let round = 0; round < 6; round++) {
        const steps = [...new Map(core.finishProfile(profile).filter((q) => q.at).map((q) => [`${q.at.lon},${q.at.lat}`, q.at])).entries()]
          .filter(([key]) => !seen.has(key)).slice(-25);
        if (!steps.length) break;
        for (const [s, [key, c]] of steps.entries()) {
          if (run !== measureRun) return;
          progress('height', `Sharpening the peaks around ${p.name.split(',')[0]}: ${s + 1} of ${steps.length}`, s / steps.length);
          const top = await refinePeak(c, z);
          core.replacePeak(profile, c, top);
          seen.add(key);
          seen.add(`${top.lon},${top.lat}`);
        }
      }
      p.points = core.finishProfile(profile);
      p.radius = radius;
      p.zoom = z;
      renderHeight();
    }
    status('height', state.places.length ? `Elevation from the Mapzen terrain tiles on AWS. Each step of the curve is re-read at about 30 m, so summits come out true.` : '');
  } catch (err) {
    status('height', `Couldn't read the elevation tiles (${err.message}). Check the connection and press Measure again.`, true);
  } finally {
    if (run === measureRun) $('measure').disabled = false;
  }
}
$('measure').addEventListener('click', () => {
  for (const p of state.places) p.points = null;
  measure();
});
$('radius').addEventListener('change', measure);
$('xscale').addEventListener('change', renderHeight);

function renderHeight() {
  renderPlaces();
  const xf = xFactor(), yf = yFactor();
  const ready = state.places.filter((p) => p.points);
  const log = $('xscale').value === 'log';
  $('height-legend').innerHTML = ready.map((p) => `<span data-name="${escapeHtml(p.name)}"><i style="background:${placeColor(p)}"></i>${escapeHtml(p.name)}</span>`).join('');
  for (const span of $('height-legend').children) {
    span.addEventListener('pointerenter', () => focusSeries($('height-chart'), span.dataset.name));
    span.addEventListener('pointerleave', () => focusSeries($('height-chart'), null));
  }
  lineChart($('height-chart'), {
    series: ready.map((p) => ({
      name: p.name,
      color: placeColor(p),
      points: p.points.map((q) => ({ x: q.km * xf, y: q.max == null ? null : q.max * yf })),
    })),
    x: { label: `Distance from the place (${distUnit()})`, log, format: (d, exact) => fmtNum(d, exact) + (exact ? ` ${distUnit()}` : '') },
    y: { label: `Highest point (${heightUnit()})`, format: (d, exact) => fmtNum(d, exact) + (exact ? ` ${heightUnit()}` : ` ${heightUnit()}`) },
    steps: true,
    empty: 'Add a place and press Measure.',
    onHover: (xv) => showHeightHover(xv == null ? null : xv / xf),
  });

  // Distance needed to reach each height, and the top within the whole radius.
  const heights = tableHeights();
  const head = `<thead><tr><th>To stand this high</th>${ready.map((p) => `<th>${escapeHtml(p.name.split(',')[0])}</th>`).join('')}</tr></thead>`;
  const rows = heights.map((m) => `<tr><td>${core.formatHeight(m, state.units)}</td>${ready.map((p) => {
    const d = core.distanceToReach(p.points, m);
    return d == null ? `<td class="none" title="Not within ${core.formatDistance(p.radius, state.units)}">&gt; ${core.formatDistance(p.radius, state.units)}</td>` : `<td>${core.formatDistance(d, state.units)}</td>`;
  }).join('')}</tr>`).join('');
  const top = `<tr><td>Highest within ${core.formatDistance(state.radius, state.units)}</td>${ready.map((p) => {
    const s = core.summitWithin(p.points, p.radius);
    return `<td>${s ? `${core.formatHeight(s.metres, state.units)}<br><small>${core.formatDistance(s.km, state.units)} away</small>` : '-'}</td>`;
  }).join('')}</tr>`;
  $('height-table').innerHTML = ready.length ? head + `<tbody>${rows}${top}</tbody>` : '';
}

function showHeightHover(km) {
  hoverLayer.clearLayers();
  if (km == null) return;
  for (const p of state.places) {
    if (!p.points) continue;
    const s = core.summitWithin(p.points, km);
    L.circle([p.lat, p.lon], { radius: km * 1000, color: placeColor(p), weight: 1.5, fill: false, dashArray: '4 4', interactive: false }).addTo(hoverLayer);
    if (s) {
      L.marker([s.lat, s.lon], {
        interactive: false,
        icon: L.divIcon({ className: 'peak-pin', html: '▲', iconSize: [18, 18], iconAnchor: [9, 12] }),
      }).addTo(hoverLayer);
      L.tooltip({ permanent: true, direction: 'top', offset: [0, -10] })
        .setLatLng([s.lat, s.lon]).setContent(core.formatHeight(s.metres, state.units)).addTo(hoverLayer);
    }
  }
}

$('height-csv').addEventListener('click', () => {
  const ready = state.places.filter((p) => p.points);
  if (ready.length) download('reach-heights.csv', core.profilesCsv(ready), 'text/csv');
});

// ---------- drive tool ----------

function setOrigin(origin) {
  state.origin = origin;
  state.drive = null;
  $('origin-name').textContent = `Starting from ${origin.name}.`;
  saveSettings();
  drawDrive();
  renderDrive();
  map.setView([origin.lat, origin.lon], Math.max(map.getZoom(), 6));
}

function parseLimits() {
  const limits = $('limits').value.split(/[,\s]+/).map(Number).filter((h) => h > 0 && h <= 24);
  return [...new Set(limits)].sort((a, b) => a - b).slice(0, 4);
}

function cacheKey(grid) {
  return `reach.osrm.${grid.center.lat.toFixed(3)},${grid.center.lon.toFixed(3)},${grid.halfKm},${grid.n}`;
}

async function runDrive() {
  const limits = parseLimits();
  if (!limits.length) {
    status('drive', 'Give one to four drive times in hours, like "4, 8, 12".', true);
    return;
  }
  const n = Number($('detail').value);
  const grid = core.makeGrid(state.origin, core.gridHalfWidthKm(limits.at(-1)), n);
  $('drive-run').disabled = true;
  saveSettings();
  try {
    let hours = null;
    try { hours = JSON.parse(localStorage.getItem(cacheKey(grid)))?.map((h) => (h == null ? Infinity : h)); } catch { /* no cache */ }
    if (!hours || hours.length !== grid.points.length) {
      const batches = core.chunk(grid.points, BATCH);
      const durations = [];
      const snaps = [];
      for (const [k, batch] of batches.entries()) {
        progress('drive', `Asking OSRM for road times: batch ${k + 1} of ${batches.length}`, k / batches.length);
        const coords = [state.origin, ...batch].map((p) => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
        const res = await fetchRetry(`${OSRM}${coords}?sources=0`);
        const j = await res.json();
        if (j.code !== 'Ok') throw new Error(j.message || j.code);
        durations.push(...j.durations[0].slice(1));
        snaps.push(...j.destinations.slice(1).map((d) => d.distance));
        if (k < batches.length - 1) await new Promise((r) => setTimeout(r, 700)); // gentle on the demo server
      }
      hours = core.cleanDurations(durations, snaps, Math.min(20, grid.step * 0.5));
      try { localStorage.setItem(cacheKey(grid), JSON.stringify(hours.map((h) => (Number.isFinite(h) ? +h.toFixed(4) : null)))); } catch { /* full */ }
    }
    state.drive = buildDrive(grid, hours, limits);
    status('drive', `${grid.points.length.toLocaleString('en-US')} points ${core.formatDistance(grid.step, state.units)} apart. Find the high ground for the tallest point in each band.`);
    drawDrive();
    fitDrive();
    renderDrive();
  } catch (err) {
    status('drive', `Routing failed (${err.message}). The OSRM demo server may be busy; try again in a minute.`, true);
  } finally {
    $('drive-run').disabled = false;
  }
}
$('drive-run').addEventListener('click', runDrive);

async function fetchRetry(url, tries = 3) {
  for (let k = 1; ; k++) {
    try {
      const res = await fetch(url);
      if (res.status === 429 && k < tries) throw new Error('rate limited');
      return res;
    } catch (err) {
      if (k >= tries) throw err;
      await new Promise((r) => setTimeout(r, 1500 * k));
    }
  }
}

function buildDrive(grid, hours, limits) {
  const values = core.contourValues(hours).map((v) => -v);
  const contours = d3.contours().size([grid.n, grid.n]).thresholds(limits.map((h) => -h))(values);
  const bands = limits.map((h, k) => ({
    hours: h,
    label: `${core.formatHours(h)} drive`,
    color: BANDS[k],
    // d3 sorts thresholds, so match each contour by its value, not its position.
    polygons: core.contourToLonLat(grid, contours.find((c) => c.value === -h).coordinates),
  }));
  const steps = [];
  for (let h = 0.25; h <= limits.at(-1) + 1e-9; h += 0.25) steps.push(+h.toFixed(2));
  return { grid, hours, limits, bands, curve: core.reachCurve(grid, hours, steps), heights: null };
}

function drawDrive() {
  driveLayer.clearLayers();
  L.circleMarker([state.origin.lat, state.origin.lon], { radius: 7, color: '#fff', weight: 2, fillColor: cssVar('--accent'), fillOpacity: 1 })
    .bindTooltip(state.origin.name).addTo(driveLayer);
  const d = state.drive;
  if (!d) return;
  // Widest band first, so the nearer ones paint on top and the colours stack.
  [...d.bands].reverse().forEach((b) => {
    const latlngs = b.polygons.map((poly) => poly.map((ring) => ring.map(([lon, lat]) => [lat, lon])));
    L.polygon(latlngs, { color: BAND_LINE, weight: 1.5, fillColor: b.color, fillOpacity: 0.28, interactive: false }).addTo(driveLayer);
  });
  for (const pin of drivePins()) {
    L.marker([pin.lat, pin.lon], {
      icon: L.divIcon({ className: pin.peak ? 'peak-pin' : 'band-label', html: pin.peak ? '▲' : escapeHtml(pin.short), iconSize: null }),
    }).bindTooltip(`${pin.name}: ${pin.description}`).addTo(driveLayer);
  }
}

/** The placemarks a drive run earns: the farthest point in each band, and its highest ground. */
function drivePins() {
  const d = state.drive;
  if (!d) return [];
  const pins = [];
  for (const h of d.limits) {
    const far = core.atLimit(d.curve, 'hours', h);
    if (far?.at) {
      pins.push({ name: `Farthest within ${core.formatHours(h)}`, short: core.formatHours(h), lon: far.at.lon, lat: far.at.lat,
        description: `${core.formatDistance(far.farthestKm, state.units)} in a straight line` });
    }
    const high = d.heights && core.atLimit(d.heights, 'hours', h);
    if (high?.at) {
      pins.push({ name: `Highest within ${core.formatHours(h)}`, peak: true, lon: high.at.lon, lat: high.at.lat,
        description: `${core.formatHeight(high.max, state.units)}, ${core.formatHours(high.at.hours)} away` });
    }
  }
  return pins;
}

function fitDrive() {
  const d = state.drive;
  if (!d) { map.setView([state.origin.lat, state.origin.lon], 6); return; }
  const outer = d.bands.at(-1).polygons.flat(2).map(([lon, lat]) => [lat, lon]);
  if (outer.length) map.fitBounds(L.latLngBounds(outer).pad(0.05));
}

document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
  state.driveMeasure = b.dataset.measure;
  for (const o of document.querySelectorAll('.seg button')) o.setAttribute('aria-pressed', String(o === b));
  renderDrive();
}));

function renderDrive() {
  $('origin-name').textContent = `Starting from ${state.origin.name}.`;
  const d = state.drive;
  const m = state.driveMeasure;
  const titles = { far: 'Farthest point reached, straight line', area: 'Ground within reach', high: 'Highest point within reach' };
  $('drive-chart-title').textContent = titles[m];
  const xf = xFactor(), yf = yFactor();
  let points = [];
  let yLabel = '';
  let yFormat = (v) => fmtNum(v);
  if (d && m === 'far') {
    points = [{ x: 0, y: 0 }, ...d.curve.map((c) => ({ x: c.hours, y: c.farthestKm * xf }))];
    yLabel = distUnit();
    yFormat = (v, exact) => fmtNum(v, exact) + ` ${distUnit()}`;
  } else if (d && m === 'area') {
    const af = state.units === 'imperial' ? 0.386102 : 1;
    points = [{ x: 0, y: 0 }, ...d.curve.map((c) => ({ x: c.hours, y: c.areaKm2 * af }))];
    yFormat = (v, exact) => (exact ? core.formatArea(v / af, state.units) : fmtNum(v));
  } else if (d?.heights && m === 'high') {
    points = d.heights.map((c) => ({ x: c.hours, y: c.max == null ? null : c.max * yf }));
    yFormat = (v, exact) => fmtNum(v, exact) + ` ${heightUnit()}`;
  }
  lineChart($('drive-chart'), {
    series: [{ name: state.origin.name, color: cssVar('--s1'), points }],
    x: { label: 'Hours of driving', format: (v, exact) => (exact ? core.formatHours(v) : `${fmtNum(v)} h`) },
    y: { label: yLabel, format: yFormat },
    steps: m === 'high',
    empty: !d ? 'Press "Map drive times" to route from the start.' : 'Press "Find the high ground" to read the elevation inside each band.',
  });

  if (!d) { $('drive-table').innerHTML = ''; $('drive-kml').disabled = true; $('drive-high').disabled = true; return; }
  $('drive-kml').disabled = false;
  $('drive-high').disabled = false;
  const head = `<thead><tr><th>Within</th><th>Ground</th><th>Farthest</th><th>Highest</th></tr></thead>`;
  const rows = d.limits.map((h) => {
    const c = core.atLimit(d.curve, 'hours', h);
    const high = d.heights && core.atLimit(d.heights, 'hours', h);
    return `<tr><td>${core.formatHours(h)}</td><td>${core.formatArea(c.areaKm2, state.units)}</td><td>${core.formatDistance(c.farthestKm, state.units)}</td>` +
      `<td${high ? '' : ' class="none"'}>${high ? core.formatHeight(high.max, state.units) : 'not read yet'}</td></tr>`;
  }).join('');
  $('drive-table').innerHTML = head + `<tbody>${rows}</tbody>`;
}

$('drive-high').addEventListener('click', async () => {
  const d = state.drive;
  if (!d) return;
  $('drive-high').disabled = true;
  try {
    const z = core.pickZoom(d.grid.center, d.grid.halfKm, 320);
    const tiles = core.tilesForRadius(d.grid.center, d.grid.halfKm, z);
    const acc = core.makeDriveHeights(d.limits.at(-1));
    await eachPixel(tiles, (lon, lat, m) => core.addDriveSample(acc, core.hoursAt(d.grid, d.hours, lon, lat), lon, lat, m),
      (done, total) => progress('drive', `Reading the ground: tile ${done} of ${total}`, done / total));
    // The coarse pass finds where the high ground is; re-read each candidate up close for its true top.
    const candidates = [...new Map(acc.at.filter(Boolean).map((c) => [`${c.lon},${c.lat}`, c])).values()];
    for (const [k, c] of candidates.entries()) {
      progress('drive', `Sharpening the peaks: ${k + 1} of ${candidates.length}`, k / candidates.length);
      const top = await refinePeak(c, z);
      core.addDriveSample(acc, core.hoursAt(d.grid, d.hours, top.lon, top.lat), top.lon, top.lat, top.metres);
    }
    d.heights = core.finishDriveHeights(acc);
    status('drive', `Found the high ground at ${Math.round(core.pixelMetres(d.grid.center.lat, z))} m per pixel, then re-read each peak at about 30 m. Hover a ▲ on the map for its height.`);
    state.driveMeasure = 'high';
    for (const o of document.querySelectorAll('.seg button')) o.setAttribute('aria-pressed', String(o.dataset.measure === 'high'));
    drawDrive();
    renderDrive();
  } catch (err) {
    status('drive', `Couldn't read the elevation tiles (${err.message}).`, true);
  } finally {
    $('drive-high').disabled = false;
  }
});

/**
 * The highest pixel near a coarse find, read at zoom 12 (about 30 m). A coarse
 * pixel is an average, so a summit inside it reads low until looked at closely.
 */
async function refinePeak(c, coarseZoom) {
  const radiusKm = core.pixelMetres(c.lat, coarseZoom) / 1000;
  const z = Math.min(12, coarseZoom + 5);
  let best = { lon: c.lon, lat: c.lat, metres: -Infinity };
  await eachPixel(core.tilesForRadius(c, radiusKm, z), (lon, lat, m) => {
    if (m > best.metres && core.haversineKm(c, { lon, lat }) <= radiusKm) best = { lon, lat, metres: m };
  }, () => {});
  return best;
}

$('drive-kml').addEventListener('click', () => {
  const d = state.drive;
  if (!d) return;
  const kml = core.driveKml({ name: `Drive times from ${state.origin.name}`, origin: state.origin, bands: d.bands, placemarks: drivePins() });
  const slug = state.origin.name.split(',')[0].toLowerCase().replace(/[^a-z0-9]+/g, '-');
  download(`reach-drive-${slug}.kml`, kml, 'application/vnd.google-earth.kml+xml');
});

// ---------- print tool ----------

/** Whether the print's heights are its people rather than its terrain. */
const onPeople = () => $('print-surface').value === 'population';
/** Whether its people stand at a fixed scale, the same on every print, rather than fitted to this one. */
const fixedScale = () => $('print-scale-mode').value === 'fixed';

function printSettings() {
  const widthMm = Number($('print-width').value), pitchMm = Number($('print-pitch').value);
  // Only a square splits into pieces; every other shape is one.
  const [cols, rows] = $('print-shape').value === 'square' ? $('print-pieces').value.split('x').map(Number) : [1, 1];
  return {
    sideKm: Number($('print-side').value),
    widthMm,
    cells: core.gridCells(widthMm, pitchMm),
    pitchMm,
    surface: $('print-surface').value,
    densityScale: $('print-density-scale').value,
    tallMm: Number($('print-tall').value),
    fixedDensity: fixedScale() ? Number($('print-fixed').value) : 0,
    exaggeration: stretch(),
    baseMm: Number($('print-base').value),
    // people have no sea floor under them, nor buildings with a height in their scale
    seaFloorM: onPeople() ? 0 : Number($('print-sea').value),
    depthStretch: Number($('print-depth').value),
    ...shoreSetting(levelOf($('print-shore'))),
    label: ['on', 'both'].includes($('print-label').value),
    labelText: ['text', 'both'].includes($('print-label').value) ? $('print-text').value : '',
    // a stamp is pressed, not balanced on a pencil, so Invert leaves the notch out
    balance: $('print-balance').value === 'on' && $('print-invert').value !== 'on',
    invert: $('print-invert').value === 'on',
    infillPercent: Number($('print-infill').value),
    cornerMm: Number($('print-corner').value),
    shape: $('print-shape').value,
    aspect: Number($('print-aspect').value),
    bearing: Number($('print-turn').value),
    buildings: !onPeople() && $('print-buildings').value === 'osm' && Number($('print-side').value) <= core.BUILDINGS_MAX_KM,
    buildingDefaultM: Number($('print-default').value),
    roadMm: roadSetting(),
    roadWidthMm: roadWidthSetting(),
    landBridges: $('print-land-bridges').value === 'on' && Number($('print-side').value) <= core.ROAD_MAX_KM.primary,
    borderMm: borderSetting(),
    borderWidthMm: core.borderWidths(Object.fromEntries(Object.keys(core.BORDER_KINDS).map((kind) => [kind, widthOf($(`print-border-${kind}-width`))]))),
    waterMm: $('print-water').value === 'osm' && Number($('print-side').value) <= core.WATER_MAX_KM ? levelsOf('water', core.WATER_KINDS) : core.NO_WATER,
    tracks: state.tracks.filter((t) => t.lines && t.levelMm).map(({ name, lines, levelMm }) => ({ name, lines, levelMm })),
    waters: state.tracks.filter((t) => t.rings && t.levelMm).map(({ name, rings, levelMm }) => ({ name, rings, levelMm })),
    bins: state.bins.map((b) => ({ ...b })),
    binClearMm: binClearance(),
    marks: state.marks.map((m) => ({ ...m })),
    cols,
    rows,
  };
}

/**
 * A print's outline on the map as one shape: a set of pieces is a rectangle
 * around them all, so it outlines, drags and steps as one.
 */
function wholeShape(set) {
  if (set.cols * set.rows === 1) return set;
  return { ...set, widthMm: set.widthMm * set.cols, shape: 'rectangle', aspect: set.cols / set.rows, cols: 1, rows: 1 };
}

/**
 * The roads menu and level inputs as { class: mm }: only the classes a print
 * this size can have (core.roadsAt), secondary roads only when asked for too,
 * and motorways alone, at their own level, on a print too big for OpenStreetMap's.
 */
function roadSetting() {
  const mode = $('print-roads').value, { far, classes } = core.roadsAt(Number($('print-side').value));
  if (mode === 'none') return core.NO_ROADS;
  if (far) return { ...core.NO_ROADS, motorway: levelOf($('print-road-far')) };
  const level = levelsOf('road', core.ROAD_CLASSES);
  return Object.fromEntries(Object.entries(level).map(([cls, mm]) => [cls, classes.includes(cls) && (cls !== 'secondary' || mode === 'secondary') ? mm : 0]));
}

/** The road width inputs as { class: mm }, each held to the bounds core.roadWidths sets; Natural Earth's motorways have their own. */
function roadWidthSetting() {
  const { far } = core.roadsAt(Number($('print-side').value));
  return core.roadWidths(Object.fromEntries(Object.keys(core.ROAD_CLASSES).map((cls) => [cls, widthOf($(`print-road-${far && cls === 'motorway' ? 'far' : cls}-width`))])));
}

/** The borders menu and level inputs as { kind: mm }: none on a print too small for them. */
function borderSetting() {
  if (Number($('print-side').value) <= core.BORDERS_MIN_KM) return core.NO_BORDERS;
  const level = levelsOf('border', core.BORDER_KINDS), kinds = core.BORDER_CHOICES[$('print-borders').value];
  return Object.fromEntries(Object.entries(level).map(([kind, mm]) => [kind, kinds.includes(kind) ? mm : 0]));
}

/** Reads a width typed in: a border's own way for a border, a road's for a road. */
const parseWidth = (el) => (el.classList.contains('border-width') ? core.parseBorderWidthMm : core.parseRoadWidthMm)(el.value);

/** A road or border width input's mm on the model, or its last good value when what is typed isn't a number. */
function widthOf(el) {
  return parseWidth(el) ?? Number(el.dataset.mm ?? el.defaultValue);
}

/** Puts mm in a width input, as the value it goes back to if what is typed next isn't a number. */
function setWidth(el, mm) {
  el.dataset.mm = String(mm);
  el.value = String(mm);
}

/**
 * Wires a road or border width input: on a change it is tidied to the mm it reads as,
 * held to the narrowest and widest it can be, or put back to its last good value, then onChange runs.
 */
function widthInput(el, onChange) {
  setWidth(el, widthOf(el));
  el.addEventListener('change', () => {
    const mm = el.validity.badInput ? null : parseWidth(el);
    setWidth(el, mm ?? Number(el.dataset.mm));
    onChange();
  });
}

/** The level inputs of roads, borders or water (prefix), as { class or kind: mm }. */
function levelsOf(prefix, kinds) {
  return Object.fromEntries(Object.keys(kinds).map((k) => [k, levelOf($(`print-${prefix}-${k}`))]));
}

/** A level input's mm on the model: positive raises, negative sinks, 0 leaves it out. */
function levelOf(el) {
  return core.parseLevelMm(el.value) ?? Number(el.dataset.mm ?? 0);
}

/** Puts mm in a level input, as the value it goes back to if what is typed next isn't a number. */
function setLevel(el, mm) {
  el.dataset.mm = String(mm);
  el.value = String(mm);
}

/**
 * Wires a level input: on a change it is tidied to the mm it reads as, or put
 * back to its last good value when it isn't a number, then onChange runs.
 */
function levelInput(el, onChange) {
  setLevel(el, levelOf(el));
  el.addEventListener('change', () => {
    const mm = el.validity.badInput ? null : core.parseLevelMm(el.value);
    setLevel(el, mm ?? Number(el.dataset.mm));
    onChange();
  });
}

/** "Raised 0.8 mm", "Sunk 0.6 mm" or "Left out", for the table and the hints. */
function levelText(mm) {
  return mm > 0 ? `Raised ${mm} mm` : mm < 0 ? `Sunk ${-mm} mm` : 'Left out';
}

/** The shoreline's level, a ridge if positive and a groove if negative, as settings. */
function shoreSetting(mm) {
  return { shoreMm: Math.abs(mm), shoreRidge: mm > 0 };
}

function setPrintCentre(place, fit = true) {
  state.print = place;
  $('print-fit-hint').hidden = true;
  $('print-candidate-hint').hidden = true;
  saveSettings();
  drawPrintSquare(fit);
  buildModel();
}

/** The print's outline on the map, as Leaflet lat/lngs: the shape, turned. */
function printOutline(set, centre) {
  set = wholeShape(set);
  const frame = core.printFrame(centre, set.sideKm, set.widthMm, set.bearing);
  const { ring } = core.shapeOutline(set.shape, set.widthMm, { aspect: set.aspect, cornerMm: set.shape === 'square' ? 0 : set.cornerMm });
  return core.ringLonLat(frame, ring).map((p) => [p.lat, p.lon]);
}

function drawPrintSquare(fit) {
  printLayer.clearLayers();
  // While the outline is dragged it shows where it would go, and how big.
  const set = { ...printSettings(), ...drag?.now };
  const centre = drag?.now?.centre || state.print;
  $('print-name').textContent = !drag?.now ? `Centred on ${state.print.name}.`
    : set.shape === 'rectangle' ? `${core.formatSide(set.sideKm, state.units)} × ${core.formatSide(set.sideKm / set.aspect, state.units)}`
    : `${core.formatSide(set.sideKm, state.units)} across`;
  const outline = printOutline(set, centre);
  // A white casing under the line keeps the outline readable over busy city maps.
  L.polygon(outline, { color: '#ffffff', weight: 7, opacity: 0.9, fill: false, interactive: false }).addTo(printLayer);
  const rect = L.polygon(outline, { color: cssVar('--accent'), weight: 3, fill: true, fillOpacity: 0.06, interactive: false });
  rect.addTo(printLayer);
  // The lines between pieces, thin, so the set still reads as one print.
  if (set.cols * set.rows > 1) {
    const plan = core.piecePlan(centre, set), w = set.widthMm;
    const at = (...ends) => core.lineLonLat(plan.frame, ...ends).map((p) => [p.lat, p.lon]);
    const lines = [];
    for (let c = 1; c < set.cols; c++) lines.push(at([c * w, plan.bottomMm], [c * w, plan.bottomMm + plan.downMm]));
    for (let r = 1; r < set.rows; r++) lines.push(at([0, plan.bottomMm + r * w], [plan.acrossMm, plan.bottomMm + r * w]));
    L.polyline(lines, { color: cssVar('--accent'), weight: 1.5, dashArray: '5 5', interactive: false }).addTo(printLayer);
  }
  // Every imported track and area of water, printed or left out, so it's plain where each lies against the print.
  for (const t of state.tracks) {
    if (t.rings) {
      const rings = t.rings.map((ring) => ring.map(([lon, lat]) => [lat, lon]));
      L.polygon(rings, { color: core.WATER_COLOUR, weight: 2, fillOpacity: t.levelMm ? 0.3 : 0.08, dashArray: t.levelMm ? null : '4 5', interactive: false }).addTo(printLayer);
      continue;
    }
    const lines = t.lines.map((line) => line.map(([lon, lat]) => [lat, lon]));
    L.polyline(lines, { color: '#ffffff', weight: 5, opacity: 0.8, interactive: false }).addTo(printLayer);
    L.polyline(lines, { color: core.TRACK_COLOUR, weight: 2.5, dashArray: t.levelMm ? null : '4 5', interactive: false }).addTo(printLayer);
  }
  L.circleMarker([centre.lat, centre.lon], { radius: 5, color: '#fff', weight: 2, fillColor: cssVar('--accent'), fillOpacity: 1, interactive: false })
    .addTo(printLayer);
  drawBins(set, centre);
  // Wider, unseen grips over the line and the dot, so a finger can take hold of them.
  const edge = L.polygon(outline, { opacity: 0, weight: 18, fill: false, className: 'print-grip print-edge' }).addTo(printLayer);
  edge.getElement().addEventListener('pointerdown', (e) => startDrag(e, false));
  const dot = L.circleMarker([centre.lat, centre.lon], { radius: 14, opacity: 0, fillOpacity: 0, className: 'print-grip print-dot' }).addTo(printLayer);
  dot.getElement().addEventListener('pointerdown', (e) => startDrag(e, true));
  // the marks over the centre's grip, so a mark just added at the centre can be dragged off it
  drawMarks(set, centre);
  // two projected prints share no side, so there is no stepping one over: split the print into pieces instead
  if (!drag && !core.isProjected(set.sideKm) && (set.shape === 'square' || set.shape === 'rectangle')) drawStepArrows(wholeShape(set), centre);
  if (fit) map.fitBounds(rect.getBounds().pad(0.6));
}

// ---------- stepping the print one over ----------
// An arrow just outside each side of a square or rectangle moves the print
// one whole shape across that side, so the two print to sit edge to edge.

const STEP_GAP_PX = 22; // how far outside the side its arrow sits
const STEP_NAMES = { left: 'left', right: 'right', top: 'up', bottom: 'down' };

function drawStepArrows(set, centre) {
  const frame = core.printFrame(centre, set.sideKm, set.widthMm, set.bearing);
  const c = set.widthMm / 2, h = set.shape === 'rectangle' ? set.widthMm / set.aspect : set.widthMm;
  const mids = { left: [0, c], right: [set.widthMm, c], top: [c, c + h / 2], bottom: [c, c - h / 2] };
  const middle = map.latLngToContainerPoint([centre.lat, centre.lon]);
  for (const [side, [x, y]] of Object.entries(mids)) {
    const p = frame.toLonLat(x, y);
    const at = map.latLngToContainerPoint([p.lat, p.lon]);
    const out = at.subtract(middle);
    const len = out.distanceTo(L.point(0, 0)) || 1;
    const spot = map.containerPointToLatLng(at.add(out.multiplyBy(STEP_GAP_PX / len)));
    const turn = (Math.atan2(out.y, out.x) * 180) / Math.PI;
    const icon = L.divIcon({
      className: 'print-step', iconSize: [28, 28],
      html: `<svg viewBox="0 0 24 24" style="transform: rotate(${turn}deg)"><path d="M9 5l7 7-7 7"/></svg>`,
    });
    L.marker(spot, { icon, title: `Move the print one over, ${STEP_NAMES[side]}`, alt: `Move the print one over, ${STEP_NAMES[side]}` })
      .on('click', () => stepPrint(side))
      .addTo(printLayer);
  }
}

function stepPrint(side) {
  const set = wholeShape(printSettings());
  const next = core.neighbourCentre({ centre: state.print, sideKm: set.sideKm, widthMm: set.widthMm, bearing: set.bearing, aspect: set.aspect }, set.shape, side);
  // When the print steps out of view the map follows it as far, so the arrow stays under the pointer.
  const shift = map.latLngToContainerPoint([next.lat, next.lon]).subtract(map.latLngToContainerPoint([state.print.lat, state.print.lon]));
  const seen = map.getBounds().contains(L.latLngBounds(printOutline(set, next)));
  movePrint(next);
  if (!seen) map.panBy(shift);
}

// ---------- dragging the outline ----------
// The centre dot moves the whole print. The outline resizes it about its
// centre, except a rectangle, whose side moves alone. Sizes snap (core.snapSideKm),
// and the model is built once the pointer lets go.

let drag = null; // { edge, start, from, print, now } while the outline is held
let justDragged = false; // swallows the click that ends a drag, so it doesn't re-centre the print

function startDrag(e, centreDot) {
  if (e.button > 0) return;
  e.preventDefault();
  e.stopPropagation();
  map.dragging.disable();
  const set = printSettings();
  const at = map.mouseEventToLatLng(e);
  const from = { lat: at.lat, lon: at.lng };
  const print = { centre: state.print, sideKm: set.sideKm, widthMm: set.widthMm, bearing: set.bearing, aspect: set.aspect };
  const edge = centreDot ? 'centre'
    : core.outlineEdge(set.shape, set.widthMm, set.aspect, core.printFrame(state.print, set.sideKm, set.widthMm, set.bearing).toMm(from.lon, from.lat));
  drag = { edge, start: map.mouseEventToContainerPoint(e), from, print, now: null };
  map.getContainer().classList.add('print-dragging');
  document.addEventListener('pointermove', moveDrag);
  document.addEventListener('pointerup', endDrag);
  document.addEventListener('pointercancel', endDrag);
}

function moveDrag(e) {
  // A press that wanders a few pixels is still a tap, not a drag.
  if (!drag.now && map.mouseEventToContainerPoint(e).distanceTo(drag.start) < 4) return;
  const at = map.mouseEventToLatLng(e);
  const to = { lat: at.lat, lon: at.lng };
  const { print, from } = drag;
  drag.now = drag.edge === 'centre'
    ? { centre: { lat: Math.max(-85, Math.min(85, print.centre.lat + to.lat - from.lat)), lon: print.centre.lon + to.lon - from.lon } }
    : core.dragOutline(print, drag.edge, from, to);
  drawPrintSquare(false);
}

function endDrag() {
  document.removeEventListener('pointermove', moveDrag);
  document.removeEventListener('pointerup', endDrag);
  document.removeEventListener('pointercancel', endDrag);
  map.getContainer().classList.remove('print-dragging');
  map.dragging.enable();
  const { now, print } = drag;
  drag = null;
  if (!now) return;
  justDragged = true;
  setTimeout(() => { justDragged = false; }, 0);
  const set = printSettings();
  if (now.sideKm && now.sideKm !== set.sideKm) {
    addSide(now.sideKm, null, true);
    sideTaken();
    $('print-side-field').hidden = true;
    showBuildingControls();
  }
  if (now.aspect && now.aspect !== set.aspect) addAspect(now.aspect);
  if (now.centre === print.centre) {
    drawPrintSquare(false);
    buildModel();
    return;
  }
  movePrint(now.centre);
}

// ---------- bins on the map ----------
// Each bin is outlined where it sits on the print, with a dot to drag it by.

/** Every bin to cut: each card's copies (one, unless it is a ring or grid), with an id each and the card's as group. */
function binCuts(set) {
  return set.bins.flatMap((b) => core.binCopies(b, set.binClearMm).map((c, k) => ({ ...c, id: `${b.id}.${k}`, group: b.id })));
}

/**
 * Every hole mark as the round bin it is cut as (core.holeBin), placed from
 * where its point falls on the print centered on centre, with an id ("m" and
 * the mark's) apart from the bins'.
 */
function holeCuts(set, centre = state.print) {
  const holes = (set.marks || []).filter(core.isHole);
  if (!holes.length) return [];
  const { frame, mid } = binFrame(set, centre);
  return holes.map((m) => {
    const [x, y] = frame.toMm(m.lon, m.lat);
    return { ...core.holeBin(m, x - mid, y - mid), id: `m${m.id}`, group: `m${m.id}` };
  });
}

/** Where a set's centre sits on its frame, and the frame: bins are placed from there. */
function binFrame(set, centre) {
  const plan = core.piecePlan(centre, set);
  return { frame: plan.frame, mid: plan.acrossMm / 2 };
}

function drawBins(set, centre) {
  const { frame, mid } = binFrame(set, centre);
  const at = ([x, y]) => { const p = frame.toLonLat(x, y); return [p.lat, p.lon]; };
  const left = state.model?.bins;
  for (const cut of binCuts({ ...set, bins: state.bins })) {
    const ring = core.binRing(cut, { origin: [mid, mid], step: 1, clearanceMm: set.binClearMm }).map(at);
    const out = left?.get(cut.id)?.why != null;
    L.polygon(ring, { color: '#ffffff', weight: 4, opacity: 0.9, fill: false, interactive: false }).addTo(printLayer);
    L.polygon(ring, { color: core.BIN_COLOUR, weight: 2, dashArray: out ? '3 4' : null, fill: true, fillOpacity: 0.25, interactive: false }).addTo(printLayer);
  }
  // a ring or grid moves as one, by the dot at its centre
  for (const bin of state.bins) {
    const dot = at([mid + bin.x, mid + bin.y]);
    L.circleMarker(dot, { radius: 4, color: '#fff', weight: 1.5, fillColor: core.BIN_COLOUR, fillOpacity: 1, interactive: false }).addTo(printLayer);
    const grip = L.circleMarker(dot, { radius: 12, opacity: 0, fillOpacity: 0, className: 'print-grip print-dot' }).addTo(printLayer);
    grip.bindTooltip(bin.name, { direction: 'top', offset: [0, -8] });
    grip.getElement().addEventListener('pointerdown', (e) => startBinDrag(e, bin));
  }
}

let binDrag = null; // { bin, start, from, x, y, moved } while a bin is held

function startBinDrag(e, bin) {
  if (e.button > 0) return;
  e.preventDefault();
  e.stopPropagation();
  map.dragging.disable();
  const at = map.mouseEventToLatLng(e);
  const { frame } = binFrame(printSettings(), state.print);
  binDrag = { bin, start: map.mouseEventToContainerPoint(e), from: frame.toMm(at.lng, at.lat), x: bin.x, y: bin.y, moved: false };
  map.getContainer().classList.add('print-dragging');
  document.addEventListener('pointermove', moveBinDrag);
  document.addEventListener('pointerup', endBinDrag);
  document.addEventListener('pointercancel', endBinDrag);
}

function moveBinDrag(e) {
  if (!binDrag.moved && map.mouseEventToContainerPoint(e).distanceTo(binDrag.start) < 4) return;
  binDrag.moved = true;
  const at = map.mouseEventToLatLng(e);
  const { frame } = binFrame(printSettings(), state.print);
  const [x, y] = frame.toMm(at.lng, at.lat);
  // to the half millimetre, as the inputs step
  binDrag.bin.x = Math.round((binDrag.x + x - binDrag.from[0]) * 2) / 2;
  binDrag.bin.y = Math.round((binDrag.y + y - binDrag.from[1]) * 2) / 2;
  drawPrintSquare(false);
}

function endBinDrag() {
  document.removeEventListener('pointermove', moveBinDrag);
  document.removeEventListener('pointerup', endBinDrag);
  document.removeEventListener('pointercancel', endBinDrag);
  map.getContainer().classList.remove('print-dragging');
  map.dragging.enable();
  const { moved } = binDrag;
  binDrag = null;
  if (!moved) return;
  justDragged = true;
  setTimeout(() => { justDragged = false; }, 0);
  binsChanged();
}

// ---------- marks on the map ----------
// Each mark is drawn at its point as the print will have it, its marker's
// outline turned with the print, with a dot to drag it by.

function drawMarks(set, centre) {
  if (!state.marks.length) return;
  const { frame } = binFrame(set, centre);
  const at = ([x, y]) => { const p = frame.toLonLat(x, y); return [p.lat, p.lon]; };
  const results = state.model?.marks;
  for (const mark of state.marks) {
    const point = frame.toMm(mark.lon, mark.lat), hole = core.isHole(mark);
    const rings = hole
      ? [core.binRing(core.holeBin(mark, 0, 0), { origin: point, step: 1, clearanceMm: set.binClearMm })]
      : core.markRings(mark, point, 1);
    const outline = rings.map((r) => r.map(at));
    const out = results?.get(mark.id)?.why != null;
    L.polygon(outline, { color: '#ffffff', weight: 4, opacity: 0.9, fill: false, interactive: false }).addTo(printLayer);
    L.polygon(outline, { color: core.MARK_COLOR, weight: 2, dashArray: out ? '3 4' : null, fill: true, fillOpacity: hole ? 0.1 : 0.45, interactive: false }).addTo(printLayer);
    const dot = [mark.lat, mark.lon];
    L.circleMarker(dot, { radius: 4, color: '#fff', weight: 1.5, fillColor: core.MARK_COLOR, fillOpacity: 1, interactive: false }).addTo(printLayer);
    const grip = L.circleMarker(dot, { radius: 12, opacity: 0, fillOpacity: 0, className: 'print-grip print-dot' }).addTo(printLayer);
    grip.bindTooltip(mark.name, { direction: 'top', offset: [0, -8] });
    grip.getElement().addEventListener('pointerdown', (e) => startMarkDrag(e, mark));
  }
}

let markDrag = null; // { mark, start, from, lat, lon, moved } while a mark is held

function startMarkDrag(e, mark) {
  if (e.button > 0) return;
  e.preventDefault();
  e.stopPropagation();
  map.dragging.disable();
  const at = map.mouseEventToLatLng(e);
  markDrag = { mark, start: map.mouseEventToContainerPoint(e), from: at, lat: mark.lat, lon: mark.lon, moved: false };
  map.getContainer().classList.add('print-dragging');
  document.addEventListener('pointermove', moveMarkDrag);
  document.addEventListener('pointerup', endMarkDrag);
  document.addEventListener('pointercancel', endMarkDrag);
}

function moveMarkDrag(e) {
  if (!markDrag.moved && map.mouseEventToContainerPoint(e).distanceTo(markDrag.start) < 4) return;
  markDrag.moved = true;
  const at = map.mouseEventToLatLng(e);
  // to a millionth of a degree, about 10 cm, as a GPS point is written
  const round = (v) => Math.round(v * 1e6) / 1e6;
  markDrag.mark.lat = round(Math.max(-85, Math.min(85, markDrag.lat + at.lat - markDrag.from.lat)));
  markDrag.mark.lon = round(((markDrag.lon + at.lng - markDrag.from.lng + 540) % 360) - 180);
  drawPrintSquare(false);
}

function endMarkDrag() {
  document.removeEventListener('pointermove', moveMarkDrag);
  document.removeEventListener('pointerup', endMarkDrag);
  document.removeEventListener('pointercancel', endMarkDrag);
  map.getContainer().classList.remove('print-dragging');
  map.dragging.enable();
  const { moved } = markDrag;
  markDrag = null;
  if (!moved) return;
  justDragged = true;
  setTimeout(() => { justDragged = false; }, 0);
  marksChanged();
}

/** Centres the print on a point moved to on the map, named once the lookup answers. */
function movePrint(centre, fit = false) {
  const lat = centre.lat, lon = ((centre.lon + 540) % 360) - 180;
  const place = { name: `${lat.toFixed(3)}, ${lon.toFixed(3)}`, lat, lon };
  setPrintCentre(place, fit);
  // The name follows when the lookup answers, unless the print has moved on by then.
  placeName(lat, lon).then((name) => {
    if (state.print !== place) return;
    place.name = name;
    saveSettings();
    if (!drag) $('print-name').textContent = `Centred on ${name}.`;
  });
}

/** Chooses a rectangle's aspect dragged on the map, which replaces the last one dragged in the list. */
function addAspect(aspect) {
  const el = $('print-aspect');
  for (const o of [...el.options]) if (o.dataset.dragged && Number(o.value) !== aspect) o.remove();
  let option = [...el.options].find((o) => Number(o.value) === aspect);
  if (!option) {
    option = new Option(`${Number(aspect.toFixed(2))} : 1`, aspect);
    option.dataset.dragged = '1';
    el.insertBefore(option, [...el.options].find((o) => Number(o.value) > aspect));
  }
  el.value = option.value;
}

/**
 * The print square's n x n grid of heights (row 0 along the model's top,
 * north unless it is turned), sampled from the zoom-z tiles at frame's points.
 * centre and set.sideKm say which tiles to read, or, on a projected print,
 * the points themselves. Returns null when a newer build has started meanwhile.
 */
async function readPrintGrid(frame, centre, set, z, run, what) {
  const pixels = core.gridPixels(frame, set.cells, z, set.widthMm);
  const list = frame.projected ? core.pixelTiles(pixels, z) : core.tilesForRadius(centre, set.sideKm * 0.71, z);
  const tiles = new Map();
  let done = 0;
  await Promise.all(list.map(async (t) => {
    tiles.set(`${t.z}/${t.x}/${t.y}`, await elevationTile(t.z, t.x, t.y, core.keepsIslands(frame, z)));
    if (run === modelRun && run !== failedRun) progress('print', `Reading the ${what}: tile ${++done} of ${list.length}`, done / list.length);
  }));
  if (run !== modelRun) return null;
  const at = core.pixelSampler(tiles, z);
  return Array.from(pixels.xs, (x, k) => at(x, pixels.ys[k]));
}

/** People per km2 at the same points, NaN on water, softened to what prints (density.js). Null when a newer build has started. */
async function readDensityGrid(frame, set, z, pixel, run, what) {
  const pixels = core.gridPixels(frame, set.cells, z, set.widthMm), radius = density.softenRadius(set, pixel, z, frame.projected);
  const list = density.densityTiles(pixels, z, radius);
  const tiles = new Map();
  let done = 0;
  await Promise.all(list.map(async (t) => {
    tiles.set(`${t.z}/${t.x}/${t.y}`, await densityTile(t.z, t.x, t.y));
    if (run === modelRun && run !== failedRun) progress('print', `Reading the ${what}: tile ${++done} of ${list.length}`, done / list.length);
  }));
  return run === modelRun ? density.densityGrid(tiles, pixels, z, radius) : null;
}

const osmCache = new Map();
/** An Overpass query's reply from OpenStreetMap, as { osm, readAt }. Kept for the session. */
function overpass(query) {
  if (!osmCache.has(query)) {
    const p = (async () => {
      const res = await fetch(OVERPASS, { method: 'POST', body: new URLSearchParams({ data: query }) });
      if ([429, 502, 504].includes(res.status)) throw new Error(`Overpass is busy (${res.status}), try again in a minute`);
      if (!res.ok) throw new Error(`Overpass ${res.status}`);
      return { osm: await res.json(), readAt: new Date().toISOString().slice(0, 10) };
    })();
    p.catch(() => osmCache.delete(query));
    osmCache.set(query, p);
  }
  return osmCache.get(query);
}

const OSM_QUERY = {
  buildings: core.overpassBuildingsQuery,
  roads: core.overpassRoadsQuery,
  secondary: (b) => core.overpassRoadsQuery(b, ['secondary']),
  highways: (b) => core.overpassRoadsQuery(b, ['motorway', 'trunk']),
  water: core.overpassWaterQuery,
};
/**
 * OpenStreetMap's buildings, main roads, secondary roads, highways (motorways and trunk roads alone) or water in a lon/lat box, as { osm, readAt }:
 * the cells kept from earlier visits, with only the ones missing or older
 * than core.OSM_CELL_DAYS asked of Overpass (onFetch is called first), and
 * kept in turn. readAt is the oldest cell's.
 */
async function osmArea(kind, bounds, onFetch) {
  const z = core.OSM_CELL_ZOOM[kind];
  const cells = core.cellsForBounds(bounds, z);
  const keyOf = (c) => `${kind}/${z}/${c.x}/${c.y}`;
  const saved = await store.getMany('osm', cells.map(keyOf));
  const today = new Date().toISOString().slice(0, 10);
  // water cells kept from before river lines were fetched, or lakes told from rivers' areas, are read again
  const missing = cells.filter((c, i) => !saved[i] || core.cellStale(saved[i].readAt, today) || (kind === 'water' && !saved[i].kinds));
  if (missing.length) {
    onFetch?.();
    const { osm, readAt } = await overpass(OSM_QUERY[kind](core.cellBoxes(missing, z)));
    const parts = (kind === 'water' ? core.waterByCell : core.elementsByCell)(osm, missing, z);
    const fresh = missing.map((c) => [keyOf(c), { elements: parts.get(`${c.x}/${c.y}`), readAt, ...(kind === 'water' && { kinds: true }) }]);
    const got = new Map(fresh);
    cells.forEach((c, i) => { saved[i] = got.get(keyOf(c)) || saved[i]; });
    store.putMany('osm', fresh).then(showKept);
  }
  return {
    osm: core.mergeElements(saved.map((s) => s.elements)),
    readAt: saved.map((s) => s.readAt).sort()[0],
  };
}

/** The lines in one of the page's own Natural Earth files, as core.readBorders reads them. */
async function readLines(file) {
  const res = await fetch(LINES(file));
  if (!res.ok) throw new Error(`the site answered ${res.status}`);
  return core.readBorders(await res.json());
}

let farRoads = null; // a promise of Natural Earth's motorways, for the session
/** Natural Earth's motorways; onFetch is called before the download. */
function readFarRoads(onFetch) {
  if (!farRoads) {
    onFetch();
    farRoads = readLines(core.FAR_ROADS.file);
    farRoads.catch(() => { farRoads = null; }); // so the next build asks again
  }
  return farRoads;
}

const borderCache = new Map(); // kind → a promise of its lines, for the session
/** The border lines of the kinds printed, as { kind: core.readBorders' lines }; onFetch is called before a download. */
async function readBorderLines(kinds, onFetch) {
  if (kinds.some((kind) => !borderCache.has(kind))) onFetch();
  const lists = await Promise.all(kinds.map((kind) => {
    if (!borderCache.has(kind)) {
      const read = readLines(core.BORDER_KINDS[kind].file);
      borderCache.set(kind, read);
      read.catch(() => borderCache.delete(kind)); // so the next build asks again
    }
    return borderCache.get(kind);
  }));
  return Object.fromEntries(kinds.map((kind, k) => [kind, lists[k]]));
}

/** The line under the Print tool that says how much is kept between visits. */
async function showKept() {
  const [tiles, people, cells] = await Promise.all(['tiles', 'people', 'osm'].map(store.count));
  Object.assign(tilesKept, { tiles, people });
  $('kept-text').textContent = tiles || people || cells
    ? `Kept for next time: ${tiles.toLocaleString()} elevation tile${tiles === 1 ? '' : 's'}${people ? `, ${people.toLocaleString()} population tile${people === 1 ? '' : 's'}` : ''} and ${cells.toLocaleString()} OpenStreetMap area${cells === 1 ? '' : 's'}.`
    : 'Nothing kept for next time yet.';
  $('kept-clear').hidden = !(tiles || people || cells);
}
$('kept-clear').addEventListener('click', async () => {
  await Promise.all(['tiles', 'people', 'osm'].map(store.clear));
  osmCache.clear();
  showKept();
});
showKept();
try { navigator.storage?.persist?.(); } catch { /* best effort */ }

let modelRun = 0;
let failedRun = 0; // a build whose tiles still on their way say nothing over its error
/** The edge skew past which a print says its square isn't square on the ground. */
const SKEW_WARN = 0.05;
async function buildModel() {
  const run = ++modelRun;
  const set = printSettings();
  const centre = state.print;
  $('print-run').disabled = true;
  showFixedHint(false);
  try {
    // A print in pieces is a print of each piece's ground, all read through the set's one frame.
    const plan = core.piecePlan(centre, set);
    const split = plan.pieces.length > 1;
    const people = set.surface === 'population';
    // people come as heights already at their size on the model (density.densityHeights), so nothing stretches them again
    const pieceSet = { ...set, sideKm: plan.pieceKm, ...(people && { exaggeration: 1, depthStretch: 1 }) };
    const n = set.cells;
    // One zoom for every piece, so the side two pieces share is read alike.
    const frames = plan.pieces.map((p) => p.frame);
    const z = people ? density.densityZoom(centre, pieceSet, frames) : core.printZoom(centre, pieceSet.sideKm, n, undefined, frames);
    const pixel = core.printPixelMetres(centre, z, frames);
    // Past zoom 10 the tiles have no sea floor, so it comes from zoom 10, under the detailed land.
    const seaZoom = set.seaFloorM > 0 ? Math.min(z, core.SEA_FLOOR_ZOOM) : null;
    // A square keeps the whole grid and its own rounded corners; any other shape is cut from the grid.
    const outline = set.shape === 'square' ? null : core.shapeOutline(set.shape, set.widthMm, set);
    const cut = outline && core.shapeCells(outline.ring, n, set.widthMm);
    let reply = null, missed = '';
    if (set.buildings) {
      const corner = plan.pieces.flatMap(({ frame: { bounds: b } }) => [{ lon: b.west, lat: b.south }, { lon: b.east, lat: b.north }]);
      try {
        reply = await osmArea('buildings', core.lonLatBounds(corner), () => status('print', 'Fetching the buildings from OpenStreetMap…'));
      } catch (err) {
        missed = ` Couldn't fetch the buildings (${err.message}), so this is the terrain alone.`;
      }
      if (run !== modelRun) return;
    }
    let roadReply = null, farLines = null;
    const roadsAt = core.roadsAt(set.sideKm);
    if (roadsAt.far && core.anyLevel(set.roadMm)) {
      try {
        farLines = await readFarRoads(() => status('print', 'Fetching the motorways…'));
      } catch (err) {
        missed += ` Couldn't fetch the motorways (${err.message}), so the print has none.`;
      }
      if (run !== modelRun) return;
    } else if (core.anyLevel(set.roadMm)) {
      const corner = plan.pieces.flatMap(({ frame: { bounds: b } }) => [{ lon: b.west, lat: b.south }, { lon: b.east, lat: b.north }]);
      const bounds = core.lonLatBounds(corner);
      // the main roads and the secondary ones are kept apart, so asking for secondary roads leaves the main ones' saved areas as they are
      const replies = [];
      if (core.MAIN_ROADS.some((cls) => set.roadMm[cls])) {
        try {
          replies.push(await osmArea(roadsAt.classes.includes('primary') ? 'roads' : 'highways', bounds, () => status('print', 'Fetching the roads from OpenStreetMap…')));
        } catch (err) {
          missed += ` Couldn't fetch the main roads (${err.message}), so the print has none.`;
        }
        if (run !== modelRun) return;
      }
      if (set.roadMm.secondary) {
        try {
          replies.push(await osmArea('secondary', bounds, () => status('print', 'Fetching the secondary roads from OpenStreetMap…')));
        } catch (err) {
          missed += ` Couldn't fetch the secondary roads (${err.message}), so the print has none.`;
        }
        if (run !== modelRun) return;
      }
      if (replies.length) {
        roadReply = { osm: core.mergeElements(replies.map((r) => r.osm.elements)), readAt: replies.map((r) => r.readAt).sort()[0] };
      }
    }
    let borders = null;
    if (core.anyLevel(set.borderMm)) {
      try {
        borders = await readBorderLines(Object.keys(core.BORDER_KINDS).filter((kind) => set.borderMm[kind]), () => status('print', 'Fetching the borders…'));
      } catch (err) {
        missed += ` Couldn't fetch the borders (${err.message}), so the print has none.`;
      }
      if (run !== modelRun) return;
    }
    let waterReply = null;
    if (core.anyLevel(set.waterMm)) {
      const corner = plan.pieces.flatMap(({ frame: { bounds: b } }) => [{ lon: b.west, lat: b.south }, { lon: b.east, lat: b.north }]);
      try {
        waterReply = await osmArea('water', core.lonLatBounds(corner), () => status('print', 'Fetching the lakes and rivers from OpenStreetMap…'));
      } catch (err) {
        missed += ` Couldn't fetch the lakes and rivers (${err.message}), so the print has none.`;
      }
      if (run !== modelRun) return;
    }
    const read = [];
    for (const piece of plan.pieces) {
      const where = split ? { ...piece.centre, name: centre.name } : centre;
      const of = split ? ` of ${piece.name}` : '';
      let heights = people ? await readDensityGrid(piece.frame, pieceSet, z, pixel, run, `population${of}`)
        : await readPrintGrid(piece.frame, where, pieceSet, z, run, `terrain${of}`);
      if (!heights) return;
      if (seaZoom != null && seaZoom < z) {
        const floor = await readPrintGrid(piece.frame, where, pieceSet, seaZoom, run, `sea floor${of}`);
        if (!floor) return;
        heights = core.withSeaFloor(heights, floor);
      }
      let placed = null, buildings = null;
      if (reply) {
        const { osm, readAt } = reply;
        const footprints = core.buildingFootprints(osm, piece.frame.bounds, set.widthMm, { frame: piece.frame, pieces: outline?.pieces });
        // Around a building the terrain may hold, its surroundings are read a pixel and a half out, clear of the blur.
        placed = core.placeBuildings(footprints, heights, n, { ...pieceSet, padM: 1.5 * pixel, defaultM: set.buildingDefaultM });
        heights = placed.heights;
        const list = placed.buildings;
        buildings = {
          count: list.length, tagged: list.filter((b) => b.tagged).length, inData: list.filter((b) => b.inData).length,
          tallestM: list.reduce((m, b) => Math.max(m, b.heightM), 0), liftM: placed.liftM, readAt, triangles: 0,
        };
      }
      read.push({ piece, heights, placed, buildings });
    }
    // People become heights once every piece is read, as the most crowded point of them all sets the scale.
    const span = people ? density.densitySpan(read.map((r) => r.heights), cut?.used) : null;
    let peopleLowM = null;
    if (people) for (const r of read) ({ heights: r.heights, lowM: peopleLowM } = density.densityHeights(r.heights, pieceSet, span));
    // Every piece stands on the base under the lowest point of them all, so their sides meet at one height.
    const lowM = people ? peopleLowM : Math.min(...read.map((r) => core.printHeights(r.heights, pieceSet, cut?.used).lowM));
    // Each bin goes in the piece its centre falls in, its depth measured on the bare ground.
    const step = set.widthMm / (n - 1);
    const fitBins = (piece, groundMm) => {
      const mid = plan.acrossMm / 2, origin = [mid - piece.x0, mid - piece.y0];
      const mine = [...binCuts(set), ...holeCuts(set, centre)].filter((b) => [origin[0] + b.x, origin[1] + b.y].every((v) => v >= 0 && v <= set.widthMm));
      const ring = (bin, growMm = 0) => core.binRing(bin, { origin, step, clearanceMm: set.binClearMm, growMm });
      const rings = mine.map((bin) => ring(bin));
      const fit = core.binCells(rings, n, set.widthMm, { base: cut?.cells, cornerMm: cut ? 0 : set.cornerMm, corners: split ? piece.corners : null });
      return {
        cells: fit.cells,
        placed: fit.placed.map((k) => ({
          id: mine[k].id, ring: rings[k], clear: ring(mine[k], core.BIN_CLEAR_MM),
          ...core.binFloor(rings[k], groundMm, n, set.widthMm, mine[k].from, mine[k].depthMm),
        })),
        left: fit.left.map(({ index, why, other }) => ({ id: mine[index].id, why, other: other == null ? null : mine[other].id })),
      };
    };
    // The base grows, the same on every piece, until the deepest floor has enough under it.
    let binRaiseMm = 0;
    // A stamp cuts no bins or holes: a hole in its face would stand up in the snow as a block.
    const anyCuts = !set.invert && (set.bins.length > 0 || set.marks.some(core.isHole));
    if (anyCuts) {
      for (const { piece, heights } of read) {
        for (const b of fitBins(piece, core.printHeights(heights, { ...pieceSet, lowM }, cut?.used).mm).placed) {
          binRaiseMm = Math.max(binRaiseMm, Math.ceil((core.BIN_FLOOR_MM - b.floorMm) * 10 - 1e-6) / 10);
        }
      }
    }
    const builtSet = binRaiseMm > 0 ? { ...pieceSet, baseMm: pieceSet.baseMm + binRaiseMm } : pieceSet;
    // Invert: one ceiling for the whole set, over its highest ground and whatever stands raised on it (core's stamp section).
    let ceilMm = null;
    if (set.invert) {
      let highMm = -Infinity, buildingMm = 0;
      for (const { heights, placed } of read) {
        const s = core.printHeights(heights, { ...builtSet, lowM }, cut?.used);
        highMm = Math.max(highMm, s.toMm(s.highM));
        for (const b of placed?.buildings || []) buildingMm = Math.max(buildingMm, s.toMm(b.groundM) + b.heightM * s.mmPerMetre * set.exaggeration - s.toMm(s.highM));
      }
      const numbered = core.markNumbers(set.marks).some((v) => v != null);
      ceilMm = core.stampCeilMm({ highMm, baseMm: builtSet.baseMm, raiseMm: core.stampRaiseMm(set, { hasRoads: Boolean(roadReply || farLines), hasBorders: Boolean(borders), hasWater: Boolean(waterReply), buildingMm, numbered }) });
    }
    const shores = set.shoreMm > 0 ? read.map((r) => core.shorePoints(r.heights, n)) : null;
    // laid out once for the whole set, then cut to each piece
    const laidRoads = farLines && core.layFarRoads(farLines, plan, { mmPerMetre: set.widthMm / (plan.pieceKm * 1000), widthMm: set.roadWidthMm.motorway });
    const laidBorders = borders && core.layBorders(borders, plan, { mmPerMetre: set.widthMm / (plan.pieceKm * 1000), levels: set.borderMm, widths: set.borderWidthMm, n, shores });
    // Each piece's ground with its water in it, all of them before any road, as a bridge is levelled over the whole set.
    const grounds = read.map(({ piece, heights, placed, buildings }, k) => {
      const scaled = core.printHeights(heights, { ...builtSet, lowM }, cut?.used);
      // the preview's blue: water lies at the base, under even empty land
      if (span?.water) scaled.seaMm = builtSet.baseMm + density.DENSITY_LAND_MM / 2;
      const bins = anyCuts ? fitBins(piece, scaled.mm) : null;
      const binClear = bins?.placed.map((b) => b.clear) || [];
      const shore = shores?.[k] ?? null;
      if (shore) scaled.mm = core.markShore(scaled.mm, shore, set.shoreMm, set.shoreRidge);
      // Water and sunk roads are cut before the buildings and raised roads are stood on the ground, so they reach down into it rather than float.
      let water = null;
      const own = core.kmlWaterPoints(set.waters, heights, n, set.widthMm, piece.frame);
      if (waterReply || own.length) {
        const level = waterReply ? set.waterMm : core.NO_WATER;
        const none = new Uint8Array(n * n);
        const { lakes, wide } = waterReply ? core.waterKinds(waterReply.osm, heights, n, set.widthMm, piece.frame) : { lakes: none, wide: none };
        const areas = lakes.map((v, k) => v | wide[k] | (own.some((w) => w.points[k]) ? 1 : 0));
        const before = scaled.mm;
        let rivers = { mm: scaled.mm, mask: none, km: 0 };
        if (level.narrow) {
          rivers = core.carveRivers(scaled.mm, core.riverLines(waterReply.osm, piece.frame), n,
            { widthMm: set.widthMm, mmPerMetre: scaled.mmPerMetre, depthMm: -level.narrow, skip: areas, heights, local: people });
        }
        let mm = rivers.mm;
        if (level.lakes) mm = core.carveWater(mm, lakes, n, -level.lakes);
        if (level.wide) mm = core.carveWater(mm, wide, n, -level.wide);
        for (const w of own) mm = core.carveWater(mm, w.points, n, -w.levelMm);
        scaled.mm = mm;
        // blue in the preview: the water printed
        const mask = areas.map((_, k) => (level.lakes && lakes[k]) || (level.wide && wide[k]) || rivers.mask[k] || own.some((w) => w.points[k]) ? 1 : 0);
        // what the water sank, which a raised road or track crosses as a bridge
        const sunk = mask.map((v, k) => (v && mm[k] < before[k] - 1e-9 ? 1 : 0));
        const cellKm = set.widthMm / (n - 1) / scaled.mmPerMetre / 1000;
        const km2 = (points) => points.reduce((s, v) => s + v, 0) * cellKm * cellKm;
        const ownKm2 = set.waters.map(() => 0);
        for (const w of own) ownKm2[w.water] = km2(w.points);
        water = { mask, areas, sunk, lakesKm2: level.lakes ? km2(lakes) : 0, wideKm2: level.wide ? km2(wide) : 0, riverKm: rivers.km, ownKm2, readAt: waterReply?.readAt };
      }
      return { piece, heights, placed, buildings, scaled, bins, binClear, shore, water };
    });
    const bridgePlan = roadReply && set.landBridges && !set.invert ? core.planBridges(roadReply.osm,
      grounds.map(({ piece, scaled, water }) => ({ x0: piece.x0, y0: piece.y0, mm: scaled.mm, water: water?.sunk })), n, {
        widthMm: set.widthMm, mmPerMetre: grounds[0].scaled.mmPerMetre, levels: set.roadMm, widths: set.roadWidthMm,
        toMm: ({ lon, lat }) => { const { frame, x0, y0 } = plan.pieces[0], [x, y] = frame.toMm(lon, lat); return [x + x0, y + y0]; },
      }) : null;
    const pieces = grounds.map(({ piece, heights, placed, buildings, scaled, bins, binClear, shore, water }) => {
      const at = [piece.x0, piece.y0];
      let ways = null, roadMask = null;
      if (roadReply || laidRoads) {
        ways = (laidRoads ? core.farRoadLines(laidRoads, { x0: piece.x0, y0: piece.y0 - plan.bottomMm, widthMm: set.widthMm, pieces: outline?.pieces, widths: set.roadWidthMm })
          : bridgePlan ? core.plannedRoads(bridgePlan, at, set.widthMm, { pieces: outline?.pieces, widths: set.roadWidthMm })
          : core.roadLines(roadReply.osm, piece.frame.bounds, set.widthMm, { frame: piece.frame, pieces: outline?.pieces, widths: set.roadWidthMm, simplifyMm: core.roadSimplifyMm(set.sideKm) }))
          .filter(({ cls }) => set.roadMm[cls]);
        if (binClear.length) ways = core.linesClearOf(ways, binClear, 1);
        const sunk = core.carveRoads(scaled.mm, ways, n, { ...pieceSet, ...scaled, levels: set.roadMm, widths: set.roadWidthMm, skip: water?.areas, heights });
        scaled.mm = sunk.mm;
        roadMask = sunk.mask;
      }
      // Borders leave the heights out of it: land below sea level (the Jordan valley, the Caspian's shore) has borders too.
      let borderWays = null, borderMask = null;
      if (borders) {
        borderWays = core.pieceBorders(laidBorders, { x0: piece.x0, y0: piece.y0 - plan.bottomMm, widthMm: set.widthMm, pieces: outline?.pieces, n, water: water?.areas });
        if (binClear.length) borderWays = core.linesClearOf(borderWays, binClear);
        const sunk = core.carveRoads(scaled.mm, borderWays, n, { ...pieceSet, ...scaled });
        scaled.mm = sunk.mm;
        borderMask = sunk.mask;
      }
      let trackWays = null, trackMask = null;
      if (set.tracks.length) {
        trackWays = core.trackLines(set.tracks, { frame: piece.frame, widthMm: set.widthMm, pieces: outline?.pieces });
        if (binClear.length) trackWays = core.linesClearOf(trackWays, binClear, core.TRACK_WIDTH_MM);
        const sunk = core.carveRoads(scaled.mm, trackWays, n, { ...pieceSet, ...scaled, skip: water?.areas, heights });
        scaled.mm = sunk.mm;
        trackMask = sunk.mask;
      }
      // the sunk marks cut now, the raised ones and every number stood on the ground last
      const marks = set.marks.length ? fitPieceMarks(set, piece, bins, binClear, { n, cut, split }) : null;
      if (marks) {
        const sunk = core.carveMarks(scaled.mm, marks.fit.placed, marks.levels, n, set.widthMm);
        scaled.mm = sunk.mm;
        marks.mask = sunk.mask;
      }
      // Invert: everything sunk so far stands up on the stamp; what a print raises as solids is cut into it instead.
      // Each cut is measured from the same uncut stamp and the deepest kept, so a track along a road or a road past a building doesn't stack.
      if (set.invert) {
        const base = core.stampHeights(scaled.mm, ceilMm);
        const cuts = [base];
        const or = (a, b) => (a ? a.map((v, k) => v | b[k]) : b);
        if (placed) {
          const standing = placed.buildings;
          cuts.push(core.carveBuildings(base, standing, n, { ...pieceSet, ...scaled, ceilMm }).mm);
          buildings.count = standing.length;
        }
        if (ways) {
          const cutIn = core.carveRoads(base, ways, n, { ...pieceSet, ...scaled, levels: core.raisedAsSunk(set.roadMm), widths: set.roadWidthMm, heights });
          cuts.push(cutIn.mm);
          roadMask = or(roadMask, cutIn.mask);
        }
        if (borderWays) {
          const cutIn = core.carveRoads(base, borderWays.map((w) => ({ ...w, levelMm: Math.min(0, -w.levelMm) })), n, { ...pieceSet, ...scaled });
          cuts.push(cutIn.mm);
          borderMask = or(borderMask, cutIn.mask);
        }
        if (trackWays) {
          const cutIn = core.carveRoads(base, trackWays.map((w) => ({ ...w, levelMm: w.levelMm > 0 ? -w.levelMm : 0 })), n, { ...pieceSet, ...scaled, heights });
          cuts.push(cutIn.mm);
          trackMask = or(trackMask, cutIn.mask);
        }
        if (marks) {
          const items = [...marks.fit.placed, ...marks.fit.placed.flatMap((p) => (p.numberRects || []).map((rect) => ({ rings: [rect] })))];
          const levels = [...core.raisedAsSunk(marks.levels), ...items.slice(marks.fit.placed.length).map(() => -core.MARK_NUMBER_MM)];
          const cutIn = core.carveMarks(base, items, levels, n, set.widthMm);
          cuts.push(cutIn.mm);
          marks.mask = or(marks.mask, cutIn.mask);
        }
        scaled.mm = core.lowestOf(cuts);
      }
      // the bins first, closing the ground round them, then the buildings clear of them
      const binTris = bins?.placed.length ? core.binTriangles(scaled.mm, n, set.widthMm, bins.cells, bins.placed) : [];
      const binCount = binTris.length / 3;
      const extra = binTris;
      if (placed && !set.invert) {
        const standing = binClear.length ? core.buildingsClearOf(placed.buildings, binClear) : placed.buildings;
        for (const p of core.buildingTriangles(standing, scaled.mm, n, { ...pieceSet, ...scaled })) extra.push(p);
        buildings.count = standing.length;
        buildings.triangles = extra.length / 3 - binCount;
      }
      let roads = null;
      if (ways) {
        const roadTris = set.invert ? [] : core.roadTriangles(ways, scaled.mm, n, { ...pieceSet, ...scaled, levels: set.roadMm, widths: set.roadWidthMm, water: water?.sunk });
        for (const p of roadTris) extra.push(p);
        const km = {};
        for (const { cls, line } of ways) km[cls] = (km[cls] || 0) + core.lineLength(line) / scaled.mmPerMetre / 1000;
        roads = { count: ways.length, km, triangles: roadTris.length / 3, mask: roadMask, far: roadsAt.far, readAt: roadReply?.readAt };
      }
      let border = null;
      if (borderWays) {
        const borderTris = set.invert ? [] : core.roadTriangles(borderWays, scaled.mm, n, { ...pieceSet, ...scaled });
        for (const p of borderTris) extra.push(p);
        const km = {};
        for (const { kind, line } of borderWays) km[kind] = (km[kind] || 0) + core.lineLength(line) / scaled.mmPerMetre / 1000;
        border = { km, triangles: borderTris.length / 3, mask: borderMask };
      }
      // written last, after the roads and borders, so the preview finds them at the end
      let tracks = null;
      if (trackWays) {
        const trackTris = set.invert ? [] : core.roadTriangles(trackWays, scaled.mm, n, { ...pieceSet, ...scaled, water: water?.sunk, bridges: bridgePlan && { plan: bridgePlan, at } });
        for (const p of trackTris) extra.push(p);
        const km = set.tracks.map(() => 0);
        for (const { track, line } of trackWays) km[track] += core.lineLength(line) / scaled.mmPerMetre / 1000;
        tracks = { km, triangles: trackTris.length / 3, mask: trackMask };
      }
      // written after the tracks, so the preview finds them at the very end
      if (marks) {
        const standing = [...marks.fit.placed, ...marks.holeNumbers];
        const markTris = set.invert ? [] : core.markTriangles(standing, [...marks.levels, ...marks.holeNumbers.map(() => 0)], scaled.mm, n, set.widthMm);
        for (const p of markTris) extra.push(p);
        marks.triangles = markTris.length / 3;
      }
      const { lines, wrap } = core.labelLines(centre, { ...set, keyLines: marks?.keyLines || [], ...(people && density.densityLabel(set, span.high)) }, split ? piece.name : null);
      const labelFor = (notch) => (lines.length ? core.bottomLabel(lines, scaled.mm, n, set.widthMm, outline, set.bearing, wrap, notch, set.invert) : null);
      // With a notch, the label waits for the centre of mass, which the mesh builders find from the solid.
      let label = set.balance ? null : labelFor(null), balance = null;
      const under = !set.balance ? (label?.why ? null : label) : (moments) => {
        const mass = core.centreOfMass(moments, set.infillPercent / 100);
        balance = core.balanceNotch(mass, scaled.mm, n, set.widthMm, { ring: cut?.ring, bins: bins?.placed });
        const notch = balance.why ? null : balance;
        label = labelFor(notch);
        return { label: label?.why ? null : label, notch };
      };
      const open = bins?.placed.length ? bins.cells : null;
      let stl, top = 2 * (open ? open.reduce((s, v) => s + v, 0) : (n - 1) ** 2);
      if (cut) {
        const mesh = core.shapeMesh(scaled.mm, cut, extra, under, open);
        stl = core.writeStl(mesh.tris);
        top = mesh.top;
      } else {
        stl = core.terrainStl(scaled.mm, n, set.widthMm, extra, under, set.cornerMm, split ? piece.corners : null, open);
      }
      // Invert: turned left to right last, the label with it, so pressed face down the impression reads the right way round.
      if (set.invert) stl = core.mirrorStl(stl, set.widthMm);
      const binned = bins && {
        placed: bins.placed.map(({ id, floorMm, groundMm, open: side }) => ({ id, floorMm, groundMm, open: side })),
        left: bins.left, triangles: binCount,
      };
      const marked = marks && {
        placed: marks.fit.placed.map((p) => ({ id: set.marks[p.index].id, numberWhy: p.numberWhy })),
        left: marks.fit.left.map((l) => ({ id: set.marks[l.index].id, why: l.why })),
        holeNumberWhy: marks.holeNumberWhy, keyed: marks.keyLines.length, triangles: marks.triangles, mask: marks.mask,
      };
      return { name: piece.name, col: piece.col, row: piece.row, corners: piece.corners, stl, top, outline, scaled, set: pieceSet, ceilMm, buildings, roads, borders: border, water, tracks, shore, label, balance, bins: binned, marks: marked };
    });
    state.model = {
      set, centre, plan, pieces, zoom: z, pixel, seaZoom, seaPixel: seaZoom == null ? null : core.printPixelMetres(centre, seaZoom, frames),
      lowM, highM: Math.max(...pieces.map((p) => p.scaled.highM)), reliefMm: Math.max(...pieces.map((p) => p.scaled.reliefMm)),
      buildings: sumBuildings(pieces),
      roads: sumRoads(pieces),
      borders: sumBorders(pieces),
      water: sumWater(pieces),
      tracks: sumTracks(pieces),
      bins: sumBins(pieces, set),
      marks: sumMarks(pieces, set),
      binRaiseMm,
      people: span,
      // the grid points a round or hex shape prints, for the stamp's thinnest and thickest
      used: cut?.used || null,
    };
    showPieceChoice();
    showModel();
    showFixedHint(true);
    renderBins();
    renderMarks();
    const sea = seaZoom != null && seaZoom < z ? `, the sea floor at ${Math.round(state.model.seaPixel)} m,` : '';
    const lifted = state.model.buildings?.liftM > core.LIFTED_M
      ? ` The elevation data here holds the buildings: the ground under them reads about ${core.formatHeight(state.model.buildings.liftM, state.units)} above the open ground nearby, so the land prints lumpy under them.`
      : '';
    // Under about 40 pixels across, the ground is a smooth blur of a few readings.
    const across = Math.round((pieceSet.sideKm * 1000) / pixel);
    const smooth = people
      ? (pieceSet.sideKm * 1000 < 40 * density.DENSITY_DATA_M ? ` The ${split ? 'piece' : 'print'} is only a few dozen of WorldPop's 100 m squares across, so it prints smooth.` : '')
      : across < 40
      ? ` The ${split ? 'piece' : 'square'} is only ${across} pixels of elevation data across, so its ground prints smooth: a square this small is for buildings.`
      : '';
    const skew = core.edgeSkew(centre, set.sideKm);
    const pole = centre.lat >= 0 ? 'north' : 'south', equator = centre.lat >= 0 ? 'south' : 'north';
    const skewed = skew <= SKEW_WARN ? ''
      : set.shape === 'square' && !set.bearing && !split
        ? ` The square is even in latitude and longitude, so on the ground its ${pole} edge is ${Math.round(skew * 100)}% shorter than its ${equator} edge, and the print stretches it to match.`
        : ` The print is even in latitude and longitude, so on the ground its ${pole}ern part is up to ${Math.round(skew * 100)}% narrower east to west than its ${equator}ern part, and the print stretches it to match.`;
    const laid = plan.frame.projected ? ' Laid out on an equal-area projection about its centre, so every part of it has its true share of the ground.' : '';
    const grid = split
      ? `sampled on ${pieces.length} pieces of ${n} × ${n}, each with its base under ${people ? 'the same level' : `${core.formatHeight(lowM, state.units)}, the lowest point of the set`}, so their sides meet.`
      : `sampled on a ${n} × ${n} grid.`;
    const empty = people && !span.high ? ' Nobody lives here in the data, so the print is flat.' : '';
    status('print', `${people ? `Population density (WorldPop ${density.DENSITY_YEAR}, CC BY 4.0)` : 'Terrain'} read at ${plan.frame.projected ? 'up to ' : ''}${Math.round(pixel)} m per pixel${sea} and ${grid}${empty}${smooth}${skewed}${laid}${lifted}${missed}`, Boolean(missed));
    $('print-stl').disabled = false;
    $('print-kml').disabled = false;
  } catch (err) {
    if (run !== modelRun) return;
    failedRun = run;
    status('print', `Couldn't build the model (${err.message}).`, true);
  } finally {
    if (run === modelRun) $('print-run').disabled = false;
  }
}

/** The buildings of every piece together, or null without them. A building on a seam counts in both pieces. */
function sumBuildings(pieces) {
  const all = pieces.map((p) => p.buildings).filter(Boolean);
  if (!all.length) return null;
  const sum = (k) => all.reduce((s, b) => s + b[k], 0);
  const lifts = all.map((b) => b.liftM).filter((v) => v != null);
  return {
    count: sum('count'), tagged: sum('tagged'), inData: sum('inData'), triangles: sum('triangles'),
    tallestM: Math.max(...all.map((b) => b.tallestM)), liftM: lifts.length ? Math.max(...lifts) : null, readAt: all[0].readAt,
  };
}

/** The roads of every piece together, or null without them. */
function sumRoads(pieces) {
  const all = pieces.map((p) => p.roads).filter(Boolean);
  if (!all.length) return null;
  const km = {};
  for (const r of all) for (const [cls, v] of Object.entries(r.km)) km[cls] = (km[cls] || 0) + v;
  return { count: all.reduce((s, r) => s + r.count, 0), km, triangles: all.reduce((s, r) => s + r.triangles, 0), far: all[0].far, readAt: all[0].readAt };
}

/** The borders of every piece together, or null without them. */
function sumBorders(pieces) {
  const all = pieces.map((p) => p.borders).filter(Boolean);
  if (!all.length) return null;
  return { km: Object.fromEntries(Object.keys(core.BORDER_KINDS).map((kind) => [kind, all.reduce((s, b) => s + (b.km[kind] || 0), 0)])) };
}

/** The lakes and rivers of every piece together, and each area of water of your own, or null without any. */
function sumWater(pieces) {
  const all = pieces.map((p) => p.water).filter(Boolean);
  if (!all.length) return null;
  const sum = (k) => all.reduce((s, w) => s + w[k], 0);
  const ownKm2 = all[0].ownKm2.map((_, k) => all.reduce((s, w) => s + w.ownKm2[k], 0));
  return { lakesKm2: sum('lakesKm2'), wideKm2: sum('wideKm2'), riverKm: sum('riverKm'), ownKm2, readAt: all[0].readAt };
}

/** The length of each track printed, over every piece together (km), or null without tracks. */
function sumTracks(pieces) {
  const all = pieces.map((p) => p.tracks).filter(Boolean);
  if (!all.length) return null;
  return { km: all[0].km.map((_, k) => all.reduce((s, t) => s + t.km[k], 0)) };
}

/**
 * What came of each bin, by id: { piece, floorMm, open } where it was cut, or
 * { why, other } where it was left out ('outside' when its centre is off the
 * print, 'stamp' on a stamp, which cuts none). Null without bins.
 */
function sumBins(pieces, set) {
  if (!set.bins.length) return null;
  const each = new Map(binCuts(set).map((b) => [b.id, { why: core.leftOutWhy(set) }]));
  for (const p of pieces) {
    if (!p.bins) continue;
    for (const l of p.bins.left) if (each.has(l.id)) each.set(l.id, { why: l.why, other: l.other, piece: p.name });
    for (const b of p.bins.placed) if (each.has(b.id)) each.set(b.id, { piece: p.name, floorMm: b.floorMm, open: b.open });
  }
  return each;
}

/**
 * The marks on one piece: fitMarks' placed and left, with each placed mark's
 * level, the numbers beside the holes cut here (as fitMarks' placed, with no
 * rings), and the key's lines for the marks printed on this piece.
 */
function fitPieceMarks(set, piece, bins, binClear, { n, cut, split }) {
  const numbers = core.markNumbers(set.marks);
  const where = { base: cut?.cells, cornerMm: cut ? 0 : set.cornerMm, corners: split ? piece.corners : null };
  const fit = core.fitMarks(set.marks.map((mark, k) => ({ mark, at: piece.frame.toMm(mark.lon, mark.lat), number: numbers[k] })), n, set.widthMm, { ...where, avoid: binClear });
  const levels = fit.placed.map((p) => set.marks[p.index].levelMm);
  const keyed = fit.placed.filter((p) => p.number != null).map((p) => ({ number: p.number, name: set.marks[p.index].name }));
  // a hole cut here gets its number beside it too, clear of every other bin, hole and mark
  const holeNumbers = [], holeNumberWhy = new Map();
  for (const b of bins?.placed || []) {
    const k = set.marks.findIndex((m) => `m${m.id}` === b.id);
    if (k < 0 || numbers[k] == null) continue;
    const mark = set.marks[k], at = piece.frame.toMm(mark.lon, mark.lat);
    const avoid = [...bins.placed.filter((o) => o !== b).map((o) => o.clear), ...fit.placed.map((p) => core.convexHull(p.rings[0]))];
    const rects = core.numberBeside(numbers[k], at, (mark.sizeMm + set.binClearMm) / 2, n, set.widthMm, { ...where, avoid });
    if (rects) holeNumbers.push({ rings: null, numberRects: rects });
    else holeNumberWhy.set(mark.id, 'room');
    keyed.push({ number: numbers[k], name: mark.name });
  }
  return { fit, levels, holeNumbers, holeNumberWhy, keyLines: core.keyLines(keyed) };
}

/**
 * What came of each mark, by id: { piece, numberWhy } where it printed (a
 * hole where it was cut, with open as a bin's), or { why } where it was left
 * out ('outside' when no piece has it, 'stamp' for a hole on a stamp). Null without marks.
 */
function sumMarks(pieces, set) {
  if (!set.marks.length) return null;
  const each = new Map(set.marks.map((m) => [m.id, { why: core.leftOutWhy(set, m) }]));
  for (const p of pieces) {
    for (const l of p.marks?.left || []) if (l.why !== 'outside') each.set(l.id, { why: l.why, piece: p.name });
    for (const m of p.marks?.placed || []) each.set(m.id, { piece: p.name, numberWhy: m.numberWhy });
    for (const l of p.bins?.left || []) {
      if (String(l.id)[0] === 'm') each.set(Number(l.id.slice(1)), { why: l.why === 'overlap' ? 'bin' : l.why, piece: p.name });
    }
    for (const b of p.bins?.placed || []) {
      if (String(b.id)[0] !== 'm') continue;
      const id = Number(b.id.slice(1));
      each.set(id, { piece: p.name, open: b.open, numberWhy: p.marks?.holeNumberWhy.get(id) });
    }
  }
  return each;
}

/** The preview's piece list: the whole set, then each piece. Hidden for a print in one piece. */
function showPieceChoice() {
  const el = $('print-view'), { pieces } = state.model;
  const was = el.value;
  el.hidden = pieces.length < 2;
  el.replaceChildren(new Option('All pieces', 'all'), ...pieces.map((p, k) => new Option(`Piece ${p.name}`, String(k))));
  el.value = [...el.options].some((o) => o.value === was) ? was : 'all';
}
$('print-view').addEventListener('change', showModel);
$('print-run').addEventListener('click', buildModel);
// "Your own…" opens a box for a side typed by hand, which joins the list in order.
let lastSide = $('print-side').value;
let stretchOwn = false; // whether the height stretch was set by hand, so a size never changes it
let stretchWas = null; // the stretch to go back to when a continent's default has taken its place
/** Takes note of the size now chosen, and moves a height stretch not set by hand to a continent's default, or back from it. */
function sideTaken() {
  const next = core.stretchForSide({ stretch: stretch(), own: stretchOwn, was: stretchWas }, Number($('print-side').value));
  stretchWas = next.was;
  if (next.stretch !== stretch()) setStretch(next.stretch);
  lastSide = $('print-side').value;
}
function sideChanged() {
  sideTaken();
  $('print-fit-hint').hidden = true;
  drawPrintSquare(true);
  showBuildingControls();
  showRoadControls();
  showBorderControls();
  showWaterControls();
  buildModel();
}
function addSide(km, label, dragged) {
  const el = $('print-side');
  // A size dragged on the map replaces the last one dragged, so drags don't pile up in the list.
  if (dragged) for (const o of [...el.options]) if (o.dataset.dragged && Number(o.value) !== km) o.remove();
  let option = [...el.options].find((o) => Number(o.value) === km);
  if (!option) {
    label ||= km < 1 ? `${Number((km * 1000).toPrecision(4))} m` : `${Number(km.toPrecision(4))} km`;
    option = new Option(label, km);
    option.dataset[dragged ? 'dragged' : 'own'] = '1';
    el.insertBefore(option, [...el.options].find((o) => o.value === 'custom' || Number(o.value) > km));
  }
  el.value = option.value;
}
$('print-side').addEventListener('change', () => {
  const el = $('print-side');
  if (el.value === 'custom') {
    el.value = lastSide;
    $('print-side-field').hidden = false;
    $('print-side-own').value = el.selectedOptions[0].textContent;
    $('print-side-own').focus();
    $('print-side-own').select();
    return;
  }
  $('print-side-field').hidden = !el.selectedOptions[0].dataset.own;
  $('print-side-hint').hidden = true;
  sideChanged();
});
$('print-side-own').addEventListener('change', () => {
  const side = core.parseSide($('print-side-own').value, state.units);
  const hint = $('print-side-hint');
  hint.hidden = !!side;
  if (!side) {
    const [lo, hi] = [core.SIDE_MIN_KM, core.SIDE_MAX_KM].map((km) => core.formatSide(km, state.units));
    hint.textContent = `A size across reads as a number, in ${distUnit()} or with m, km, ft or mi after it, from ${lo} to ${hi}.`;
    return;
  }
  addSide(side.km, side.label);
  sideChanged();
});
// The slider moves through stops, so x1-x10 keeps its quarter steps beside x200.
let stretchStops = core.STRETCH_STOPS;
$('print-exag').max = String(stretchStops.length - 1);
function stretch() { return stretchStops[Number($('print-exag').value)]; }
function setStretch(value) {
  stretchStops = core.withStop(stretchStops, value);
  $('print-exag').max = String(stretchStops.length - 1);
  $('print-exag').value = String(stretchStops.indexOf(value));
  $('print-exag-value').textContent = `× ${value}`;
}
$('print-exag').addEventListener('input', () => { stretchOwn = true; $('print-exag-value').textContent = `× ${stretch()}`; });
$('print-exag').addEventListener('change', buildModel);
for (const id of ['print-pitch', 'print-base', 'print-default']) $(id).addEventListener('change', buildModel);

/** Names each detail with the grid it makes at the chosen width. */
function labelPitches() {
  const widthMm = Number($('print-width').value);
  for (const o of $('print-pitch').options) {
    if (!o.dataset.name) continue;
    const n = core.gridCells(widthMm, Number(o.value));
    o.textContent = `${o.dataset.name}, ${o.value} mm (${n} × ${n})`;
  }
}
labelPitches();
// The width sets the corner radius against the outline, so the map's outline follows it.
$('print-width').addEventListener('change', () => { labelPitches(); showShapeControls(); drawPrintSquare(false); buildModel(); });
levelInput($('print-shore'), () => { $('print-shore-hint').hidden = !levelOf($('print-shore')); buildModel(); });
$('print-label').addEventListener('change', () => { showLabelControls(); buildModel(); });
for (const v of core.INFILL_STOPS) $('print-infill').append(new Option(`${v}%`, v));
$('print-infill').value = String(core.INFILL_PERCENT);
$('print-balance').addEventListener('change', () => { showBalanceControls(); buildModel(); });
$('print-infill').addEventListener('change', buildModel);
/** What Invert made: how the stamp is cut and pressed, and what it left out. */
function stampText(m) {
  const { set } = m;
  const thin = core.stampSpan(m.pieces.map((p) => p.scaled.mm), m.used).thinMm;
  const out = [set.bins.length && 'bins', set.marks.some(core.isHole) && 'hole marks'].filter(Boolean);
  return `Heights inverted and mirrored left to right, so pressed face down into snow or sand it leaves the ground the right way round, the print's top still at the top; `
    + `${thin.toFixed(1)} mm at its thinnest, under the highest ground. The flat back is the side to hold or glue a handle to${m.pieces[0].label ? ', and the label reads from it' : ''}. `
    + `Raised roads, borders, tracks, marks, numbers and buildings are cut in as grooves and pits, so they stand up in the impression.`
    + (out.length ? ` A stamp leaves out ${out.join(' and ')}.` : '')
    + (core.stampCrossesWater(set, { hasRoads: Boolean(m.roads), hasWater: Boolean(m.water?.readAt) }) ? ' Where a raised road or track crosses sunk water it is a plain groove, not an open span.' : '');
}

function showInvertControls() {
  const on = $('print-invert').value === 'on';
  $('print-invert-hint').hidden = !on;
  $('print-balance').disabled = on;
}
$('print-invert').addEventListener('change', () => { showInvertControls(); buildModel(); });

function showBalanceControls() {
  const on = $('print-balance').value === 'on';
  $('print-infill-field').hidden = !on;
  $('print-balance-hint').hidden = !on;
}
$('print-text').addEventListener('input', showLabelControls);
$('print-text').addEventListener('change', buildModel);
function showLabelControls() {
  const mode = $('print-label').value;
  const own = mode === 'text' || mode === 'both';
  $('print-text-field').hidden = !own;
  $('print-label-hint').hidden = mode === 'none';
  const what = { on: 'The centre, the ground covered and the height stretch', text: 'Your text', both: 'Your text, then the centre, the ground covered and the height stretch,' }[mode];
  const missing = own ? core.unprintable($('print-text').value) : [];
  $('print-label-hint').textContent = `${what} under an arrow pointing north, cut 0.6 mm up into the underside and mirrored, so it reads when the print is turned over. Print it flat side down as usual: each letter is a short bridge. Turn the preview over to see it.` +
    (own ? ` The letters are capitals; the font has digits and . , - : ' ! ? & / ( ) + # ° ×.` : '') +
    (missing.length ? ` It has no ${missing.join(' ')}, which print as spaces.` : '');
}
showLabelControls();
$('print-corner').addEventListener('change', () => { showShapeControls(); drawPrintSquare(false); buildModel(); });
function showShapeControls() {
  const shape = $('print-shape').value;
  $('print-aspect-field').hidden = shape !== 'rectangle';
  $('print-pieces-field').hidden = shape !== 'square';
  const [cols, rows] = $('print-pieces').value.split('x').map(Number);
  const split = shape === 'square' && cols * rows > 1, w = Number($('print-width').value);
  $('print-pieces-hint').hidden = !split;
  $('print-pieces-hint').textContent = `${cols} across by ${rows} down. Size across is the whole set's ground, and each piece is the model width, so together they are ${cols * w} × ${rows * w} mm. ` +
    'Every piece stands on the base under the lowest point of the whole set, so their sides meet at the same height, and the label underneath names each one (A1 at the top left). Only the outside corners are rounded.';
  $('print-corner-field').hidden = shape === 'circle';
  $('print-corner-hint').hidden = shape === 'circle' || $('print-corner').value === '0';
  $('print-corner-hint').textContent = shape === 'square'
    ? 'Rounded corners are slower to lift off the bed as the print cools. The ground within a corner is squeezed to fit, by up to 0.4 of the radius.'
    : 'Rounded corners are slower to lift off the bed as the print cools. The ground beyond the curve is left off.';
  const turn = Number($('print-turn').value);
  $('print-turn-value').textContent = turn ? `${(turn + 360) % 360}° (${compass(turn)})` : 'north up';
}
for (const id of ['print-shape', 'print-aspect', 'print-pieces']) $(id).addEventListener('change', () => { showShapeControls(); drawPrintSquare(false); buildModel(); });
// The outline turns on the map as the slider moves; the model builds once it is let go.
$('print-turn').addEventListener('input', () => { showShapeControls(); drawPrintSquare(false); });
$('print-turn').addEventListener('change', buildModel);
showShapeControls();
setStretch(core.DEFAULT_STRETCH);
function showSeaControls() {
  const on = !onPeople() && Number($('print-sea').value) > 0;
  $('print-depth-field').hidden = !on;
  $('print-sea-hint').hidden = !on;
  $('print-depth-value').textContent = `× ${$('print-depth').value}`;
}
for (const [value, label] of Object.entries(core.SURFACES)) $('print-surface').append(new Option(label, value));
for (const [value, label] of Object.entries(core.DENSITY_SCALES)) $('print-density-scale').append(new Option(label, value));
const fixedLabel = (d) => `${densityIn(d)} people per ${densityUnit()}`;
for (const d of core.DENSITY_FIXED) $('print-fixed').append(new Option(fixedLabel(d), d));
$('print-fixed').value = String(core.DENSITY_FIXED_FIRST);
/** What the fixed scale means and, once the model is built, how high its tallest point stands. */
function showFixedHint(built = !$('print-run').disabled && failedRun !== modelRun) {
  const el = $('print-fixed-hint');
  el.hidden = !onPeople() || !fixedScale();
  if (el.hidden) return;
  const set = printSettings();
  const times = set.densityScale === 'log' ? 10 : 4, less = times === 10 ? 'a tenth' : 'a quarter';
  const ground = (m) => core.formatSide(+(m / 1000).toFixed(3), state.units), usual = ground(density.DENSITY_FIXED_SOFT_M);
  const mm = (d) => `${+density.densityMm(d, set, 0).toFixed(1)} mm`;
  const softM = density.softenMetres({ ...set, sideKm: set.sideKm / set.cols }), wide = softM > density.DENSITY_FIXED_SOFT_M;
  let text = `${fixedLabel(set.fixedDensity)} stand ${core.DENSITY_FIXED_MM} mm over empty land on every print. It isn't so many people to each mm: ${times} times as many stand ${mm(set.fixedDensity * times)} and ${less} as many ${mm(set.fixedDensity / times)}. `
    + `Two prints with this number and the same Density to height compare by height over empty land${wide ? '. ' : `, whatever their size, detail or base, as long as neither covers more ground for its width than ${ground(density.DENSITY_FIXED_M_PER_MM * 120)} across 120 mm. `}`;
  text += wide
    ? `This one covers so much ground for its width that its people are averaged over ${ground(softM)} around each point, not the usual ${usual}, so its peaks read lower: compare it with prints at the same map scale. `
    : `People are averaged over ${usual} around each point, so a small print is smoother than a fitted one. `;
  const people = built && state.model?.set.fixedDensity ? state.model.people : null;
  if (people) {
    const peakMm = density.densityMm(people.high, state.model.set, people.high);
    text += `The tallest point here stands ${peakMm.toFixed(1)} mm over empty land. ${density.fixedHeightAdvice(state.model.set, people.high)}`;
  }
  el.textContent = text.trim();
}
/** Shows the settings of the surface chosen: the terrain's stretch, sea floor and buildings, or the people's scale and height. */
function showSurfaceControls() {
  const people = onPeople();
  for (const id of ['print-exag-field', 'print-sea-field']) $(id).hidden = people;
  for (const id of ['print-density-scale-field', 'print-scale-mode-field', 'print-surface-hint']) $(id).hidden = !people;
  $('print-tall-field').hidden = !people || fixedScale();
  $('print-fixed-field').hidden = !people || !fixedScale();
  showFixedHint(false);
  $('print-surface-hint').textContent = `The height is how many people live on each km², from WorldPop's ${density.DENSITY_YEAR} grid, not the ground's own height. `
    + ($('print-density-scale').value === 'log'
      ? 'On the log scale ten times the people is one step up, so villages and farmland show beside the cities. '
      : 'On the root scale four times the people is twice the height. ')
    + `Water lies flat, ${density.DENSITY_LAND_MM} mm under land where nobody lives. Roads, water, tracks and marks go on it as on terrain; buildings and the sea floor are left out.`;
  showSeaControls();
  showBuildingControls();
}
$('print-surface').addEventListener('change', () => { showSurfaceControls(); buildModel(); });
$('print-density-scale').addEventListener('change', () => { showSurfaceControls(); buildModel(); });
$('print-tall').addEventListener('change', buildModel);
$('print-scale-mode').addEventListener('change', () => { showSurfaceControls(); buildModel(); });
$('print-fixed').addEventListener('change', buildModel);
$('print-sea').addEventListener('change', () => { showSeaControls(); buildModel(); });
$('print-depth').addEventListener('input', showSeaControls);
$('print-depth').addEventListener('change', buildModel);
showSeaControls();
function showBuildingControls() {
  const wanted = $('print-buildings').value === 'osm';
  const fits = Number($('print-side').value) <= core.BUILDINGS_MAX_KM;
  $('print-buildings-field').hidden = onPeople();
  $('print-default-field').hidden = onPeople() || !wanted || !fits;
  $('print-buildings-hint').hidden = onPeople() || !wanted;
  $('print-buildings-hint').textContent = fits
    ? 'Each building is its own solid, raised from the ground under it by its height in OpenStreetMap, or its floors at 3 m each, at the same height stretch as the land. Where the elevation data already holds a building, the ground under it is flattened first.'
    : `Buildings need a square of ${core.BUILDINGS_MAX_KM} km or less, so this one is the terrain alone.`;
}
$('print-buildings').addEventListener('change', () => { showBuildingControls(); buildModel(); });
showSurfaceControls();
// Each road class and kind of water takes its level in mm, starting at its own default.
for (const el of document.querySelectorAll('#print-road-levels input.level, #print-road-far, #print-water-levels input.level')) {
  levelInput(el, () => { showRoadControls(); showWaterControls(); buildModel(); });
}
// Each road class takes its width in mm on the model, starting at its ROAD_CLASSES width.
for (const el of document.querySelectorAll('#print-road-widths input.road-width, #print-road-far-width')) widthInput(el, () => { showRoadControls(); buildModel(); });
function showRoadControls() {
  const { far, classes } = core.roadsAt(Number($('print-side').value));
  const mode = $('print-roads').value, wanted = mode !== 'none';
  const secondaryWanted = mode === 'secondary', secondaryFits = classes.includes('secondary'), primaryFits = classes.includes('primary');
  const c = roadWidthSetting(), level = roadSetting();
  $('print-road-levels').hidden = !wanted || far;
  $('print-road-widths').hidden = !wanted || far;
  $('print-road-far-row').hidden = !wanted || !far;
  for (const el of document.querySelectorAll('#print-road-levels .primary, #print-road-widths .primary')) el.hidden = !primaryFits;
  $('print-road-secondary-field').hidden = !secondaryWanted || !secondaryFits;
  $('print-road-secondary-width-field').hidden = !secondaryWanted || !secondaryFits;
  $('print-land-bridges-row').hidden = !wanted || !primaryFits;
  $('print-roads-hint').hidden = !wanted;
  const raised = Object.values(level).some((v) => v > 0), sunk = Object.values(level).some((v) => v < 0);
  const widths = secondaryWanted && secondaryFits
    ? `Motorways, trunk, primary and secondary roads are ${c.motorway}, ${c.trunk}, ${c.primary} and ${c.secondary} mm wide`
    : !primaryFits ? `Motorways and trunk roads are ${c.motorway} and ${c.trunk} mm wide`
    : `Motorways, trunk and primary roads are ${c.motorway}, ${c.trunk} and ${c.primary} mm wide`;
  const max = core.ROAD_MAX_KM;
  $('print-roads-hint').textContent = !raised && !sunk ? 'Every class is at 0, so the print has no roads. A positive level in mm raises a class, a negative one sinks it.'
    : [far ? `The level is in mm: positive raises, negative sinks, 0 leaves them out. Past ${max.motorway} km across a print has motorways alone, from Natural Earth. The lesser ones are left out where they would lie too close together: a wider model or a smaller area brings in more.`
      : `Each level is in mm: positive raises, negative sinks, 0 leaves the class out. ${widths} (each width ${core.ROAD_WIDTH_MIN_MM} to ${core.ROAD_WIDTH_MAX_MM} mm, wider on a print small enough for the real road to be), each class at its own level over or under the ground along it, smoothed so it reads as graded.`,
      secondaryWanted && !secondaryFits && primaryFits && `Secondary roads need a print of ${max.secondary} km or less across, so this one has the main roads alone.`,
      !primaryFits && !far && `Past ${max.primary} km across a print has motorways and trunk roads alone, and past ${max.motorway} km motorways.`,
      raised && !far && 'A raised road is its own solid standing on the ground.',
      raised && primaryFits && $('print-land-bridges').value === 'on' && `A bridge in OpenStreetMap is a level deck, over any raised road it crosses, with ramps on the roads that meet it, and open underneath where it clears the ground and any road below by ${core.BRIDGE_CLEAR_MM} mm. A track of your own along it rides on the deck.`,
      sunk && 'A sunk road is a groove cut into the ground, which leaves the water it crosses alone.',
      !far && 'Tunnels and ramps are left out.'].filter(Boolean).join(' ');
}
for (const id of ['print-roads', 'print-land-bridges']) $(id).addEventListener('change', () => { showRoadControls(); buildModel(); });
showRoadControls();
// Each kind of border takes its level and its width in mm on the model, as a road class does.
for (const el of document.querySelectorAll('#print-border-levels input.level')) levelInput(el, () => { showBorderControls(); buildModel(); });
for (const el of document.querySelectorAll('#print-border-levels input.border-width')) widthInput(el, () => { showBorderControls(); buildModel(); });
function showBorderControls() {
  const fits = Number($('print-side').value) > core.BORDERS_MIN_KM;
  const kinds = core.BORDER_CHOICES[$('print-borders').value], level = borderSetting();
  $('print-border-levels').hidden = !kinds.length || !fits;
  for (const kind of Object.keys(core.BORDER_KINDS)) for (const el of document.querySelectorAll(`#print-border-levels .${kind}`)) el.hidden = !kinds.includes(kind);
  $('print-borders-hint').hidden = !kinds.length;
  const raised = Object.values(level).some((v) => v > 0), sunk = Object.values(level).some((v) => v < 0);
  $('print-borders-hint').textContent = !fits
    ? `Borders need a print of more than ${core.BORDERS_MIN_KM} km across, so this one has none.`
    : !raised && !sunk ? 'Every kind is at 0, so the print has no borders. A positive level in mm raises a kind, a negative one sinks it.'
    : [`Each level is in mm: positive raises, negative sinks, 0 leaves the kind out. Widths are on the model, ${core.BORDER_WIDTH_MIN_MM} to ${core.ROAD_WIDTH_MAX_MM} mm, as a line thinner than the nozzle doesn't print.`,
      'The lines are Natural Earth\'s, which draws who holds the ground, disputed borders included. The coast is no border, and gets a line only from Shoreline.',
      kinds.includes('state') && 'A country\'s states are left out where they would lie too close together: a wider model or a smaller area brings in more.'].filter(Boolean).join(' ');
}
$('print-borders').addEventListener('change', () => { showBorderControls(); buildModel(); });
showBorderControls();
function showWaterControls() {
  const fits = Number($('print-side').value) <= core.WATER_MAX_KM;
  const wanted = $('print-water').value === 'osm';
  const level = levelsOf('water', core.WATER_KINDS);
  $('print-water-levels').hidden = !wanted || !fits;
  $('print-water-hint').hidden = !wanted;
  const how = (mm) => (mm > 0 ? `raised ${mm} mm over` : `sunk ${-mm} mm under`);
  $('print-water-hint').textContent = !fits
    ? `Lakes and rivers need a print of ${core.WATER_MAX_KM} km or less across, so this one has none.`
    : !core.anyLevel(level) ? 'Every kind is at 0, so the print has no water. A positive level in mm raises a kind, a negative one sinks it.'
    : ['Each level is in mm: positive raises, negative sinks, 0 leaves the kind out.',
      level.lakes && `Lakes, ponds and reservoirs are ${how(level.lakes)} the lowest water near each point, so each prints as one flat level.`,
      level.wide && `Rivers and canals mapped as areas are ${how(level.wide)} the lowest water near each point, so they step down their valleys.`,
      (level.lakes || level.wide) && `Islands stay land, and water under ${core.WATER_MIN_MM2} mm² on the model is left out.`,
      level.narrow && `Rivers mapped only as lines are ${level.narrow > 0 ? 'ridges' : 'channels'} at least ${core.RIVER_WIDTH_MM} mm wide, ${how(level.narrow)} the lowest ground upstream, so they never climb.`,
      'Raised water only lifts the ground; it never cuts it. Streams are left out.'].filter(Boolean).join(' ');
}
$('print-water').addEventListener('change', () => { showWaterControls(); buildModel(); });
showWaterControls();

// Tracks and areas of water of your own, from KML files: each in the list with its level and a button to take it out.
let nextTrack = state.tracks.length;
function renderTracks() {
  const ul = $('print-tracks');
  $('print-track-fit').hidden = !state.tracks.length;
  ul.innerHTML = '';
  ul.hidden = !state.tracks.length;
  for (const t of state.tracks) {
    const li = document.createElement('li');
    li.innerHTML = `<span class="swatch" style="background:${t.rings ? core.WATER_COLOUR : core.TRACK_COLOUR}"></span>
      <span class="name" title="${escapeHtml(t.name)}">${escapeHtml(t.name)}</span><span class="coords">${t.rings ? waterArea(core.waterKm2(t)) : trackLength(core.trackKm(t))}</span>
      <input class="level" type="number" step="0.1" min="-${core.LEVEL_MAX_MM}" max="${core.LEVEL_MAX_MM}" aria-label="Level of ${escapeHtml(t.name)}, mm" title="mm: positive raises, negative sinks, 0 leaves it out">
      <button type="button" aria-label="Remove ${escapeHtml(t.name)}" title="Remove from the model">×</button>`;
    const level = li.querySelector('input');
    level.value = String(t.levelMm);
    levelInput(level, () => { t.levelMm = levelOf(level); tracksChanged(); });
    li.querySelector('button').addEventListener('click', () => {
      state.tracks = state.tracks.filter((x) => x !== t);
      tracksChanged();
    });
    ul.append(li);
  }
  const printed = state.tracks.filter((t) => t.levelMm);
  const water = state.tracks.some((t) => t.rings), lines = state.tracks.some((t) => t.lines);
  $('print-tracks-hint').textContent = !state.tracks.length
    ? "From a KML file: lines (a hike, a ride, a route drawn in Google Earth) printed on the ground, and polygons as water, to fill gaps in OpenStreetMap's, each raised or sunk by its own amount. Its points come in as marks, on the Marks tab."
    : !printed.length ? 'Everything here is at 0, so the print has none of it. Left out, a track is dashed on the map, and water outlined faintly.'
    : ["Each one's level is in mm: positive raises, negative sinks, 0 leaves it out.",
      lines && `Each track is ${core.TRACK_WIDTH_MM} mm wide, at its level over or under the ground along it, smoothed so it reads as graded. A raised track is its own solid standing on the ground; a sunk one is a groove, which leaves the water it crosses alone.`,
      water && "An area of water sinks flat as a lake does (or, raised, lifts flat), with OpenStreetMap's lakes and rivers or without them.",
      'Raised roads and tracks cross sunk water as bridges, open underneath. The heights in the file are not used.'].filter(Boolean).join(' ');
}
function waterArea(km2) {
  return state.units === 'imperial' ? `${(km2 / 2.589988).toFixed(2)} sq mi` : `${km2.toFixed(2)} km²`;
}
function trackLength(km) {
  return state.units === 'imperial' ? `${(km / 1.609344).toFixed(1)} mi` : `${km.toFixed(1)} km`;
}
function tracksChanged() {
  $('print-fit-hint').hidden = true;
  saveTracks();
  renderTracks();
  drawPrintSquare(false);
  buildModel();
}
$('print-track-add').addEventListener('click', () => $('print-track-file').click());
// Centres the print on every track and area of water, printed or left out, at the smallest size across that holds
// them all in its shape as it is turned, with a little room round them; the size joins the list as a dragged one does.
$('print-track-fit').addEventListener('click', () => {
  const set = wholeShape(printSettings());
  const fit = core.fitPrint(core.trackPoints(state.tracks), {
    shape: set.shape, widthMm: set.widthMm, aspect: set.aspect, cornerMm: set.shape === 'square' ? 0 : set.cornerMm, bearing: set.bearing,
  });
  if (!fit) return;
  addSide(fit.sideKm, null, true);
  sideTaken();
  $('print-side-field').hidden = true;
  $('print-side-hint').hidden = true;
  showBuildingControls();
  showRoadControls();
  showBorderControls();
  showWaterControls();
  movePrint(fit.centre, true);
  const hint = $('print-fit-hint');
  hint.textContent = fit.clamped
    ? `The tracks need ${core.formatSide(fit.needKm, state.units)} across, more than the largest print, so it is ${core.formatSide(fit.sideKm, state.units)} and some of them lie outside it.`
    : `Fitted to the tracks: ${core.formatSide(fit.sideKm, state.units)} across, with a little room round them.`;
  hint.hidden = false;
});
$('print-track-file').addEventListener('change', async () => {
  const files = [...$('print-track-file').files];
  $('print-track-file').value = '';
  const added = [], marks = [], empty = [];
  for (const file of files) {
    let found = [], points = [];
    try {
      const text = await file.text(), fallback = file.name.replace(/\.kml$/i, '');
      found = [...core.parseTrackKml(text, fallback).map(({ name, lines }) => ({ name, lines, levelMm: core.TRACK_LEVEL_MM })),
        ...core.parseWaterKml(text, `${fallback} water`).map(({ name, rings }) => ({ name, rings, levelMm: core.KML_WATER_LEVEL_MM }))];
      // its points come in as marks, on the Marks tab
      points = core.parseMarkKml(text, fallback);
    } catch { /* unreadable: counts as nothing in it */ }
    if (!found.length && !points.length) empty.push(file.name);
    for (const t of found) added.push({ id: nextTrack++, ...t });
    for (const m of points) marks.push({ ...m, id: nextMark++ });
  }
  state.tracks.push(...added);
  state.marks.push(...marks);
  const none = empty.length ? ` No points, lines or polygons in ${empty.join(', ')}.` : '';
  if (!added.length && !marks.length) { status('print', `Nothing imported.${none}`, true); return; }
  const count = (k, one, many) => (k === 1 ? `1 ${one}` : `${k} ${many}`);
  const lineCount = added.filter((t) => t.lines).length, waterCount = added.length - lineCount;
  const what = added.length + marks.length === 1 ? (added[0] || marks[0]).name
    : [lineCount && count(lineCount, 'track', 'tracks'), waterCount && count(waterCount, 'area of water', 'areas of water'), marks.length && count(marks.length, 'mark', 'marks')].filter(Boolean).join(', ');
  status('print', `Imported ${what}.${none}`, Boolean(empty.length));
  if (marks.length) {
    saveMarks();
    renderMarks();
  }
  // tracksChanged draws the map and builds the model, the marks with it
  tracksChanged();
});
renderTracks();

// Bins: one card each, with the thing's size, the depth and where it sits.
let nextBin = state.bins.length;
const BIN_SIZE_MAX = 500;

function binClearance() {
  const v = Number($('print-bin-clear').value);
  return Number.isFinite(v) && v >= 0 && v <= 5 ? v : core.BIN_CLEARANCE_MM;
}

$('print-bin-preset').append(
  ...Object.entries(core.BIN_PRESETS).map(([k, p]) => new Option(`${p.name} (${p.heightMm} mm tall)`, k)),
  new Option('Something else', 'custom'),
);

/**
 * A spot for a new bin, mm from the centre: the centre if it is free, else
 * the nearest point on a 2 mm grid that keeps 3 mm from every other bin and
 * from the edge of the print's square.
 */
function freeSpot(bin) {
  const set = printSettings(), across = set.widthMm * set.cols, down = set.widthMm * set.rows;
  const grown = (b) => core.binRing(b, { origin: [0, 0], step: 2, clearanceMm: set.binClearMm, growMm: 1.5 });
  const others = binCuts({ ...set, bins: state.bins }).map(grown);
  const spots = [];
  for (let y = -down / 2; y <= down / 2; y += 2) for (let x = -across / 2; x <= across / 2; x += 2) spots.push([x, y]);
  spots.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
  for (const [x, y] of spots) {
    const ring = grown({ ...bin, x, y });
    if (ring.some(([u, v]) => Math.abs(u) > across / 2 - 1.5 || Math.abs(v) > down / 2 - 1.5)) continue;
    if (others.every((o) => core.convexApart(ring, o))) return [x, y];
  }
  return [0, 0];
}

$('print-bin-add').addEventListener('click', () => {
  const key = $('print-bin-preset').value;
  const p = core.BIN_PRESETS[key] || { name: 'Bin', shape: 'rect', lengthMm: 20, widthMm: 10, heightMm: 20 };
  const bin = { id: nextBin++, name: p.name, shape: p.shape, lengthMm: p.lengthMm, widthMm: p.widthMm, depthMm: core.presetDepth(p), from: 'low', x: 0, y: 0, turn: 0 };
  [bin.x, bin.y] = freeSpot(bin);
  state.bins.push(bin);
  binsChanged();
});
$('print-bin-clear').addEventListener('change', () => {
  $('print-bin-clear').value = String(binClearance());
  drawPrintSquare(false);
  buildModel();
});

const BIN_WHY = {
  outside: 'Its centre is off the print, so it is left out.',
  edge: 'Too near the edge of the print (or a seam between pieces), so it is left out.',
  corner: 'In a rounded corner, so it is left out.',
  stamp: 'Not on a stamp: bins and hole marks are left out of an inverted print.',
};

/** A bin's number field: [key, label, step, min, max]. */
const BIN_FIELDS = [
  ['lengthMm', 'Length, mm', 0.1, 0.5, BIN_SIZE_MAX],
  ['widthMm', 'Width, mm', 0.1, 0.5, BIN_SIZE_MAX],
  ['depthMm', 'Depth, mm', 0.5, 0.5, BIN_SIZE_MAX],
  ['x', 'Right, mm', 0.5, -2000, 2000],
  ['y', 'Up, mm', 0.5, -2000, 2000],
  ['turn', 'Turn, °', 1, -180, 180],
];
/** A ring's or grid's number fields, as BIN_FIELDS, with the pattern they show for. */
const PATTERN_FIELDS = [
  ['count', 'How many', 1, 2, core.BIN_COUNT_MAX, 'ring'],
  ['radiusMm', 'Radius, mm', 0.5, 0.5, 2000, 'ring'],
  ['cols', 'Across', 1, 1, core.BIN_COUNT_MAX, 'grid'],
  ['rows', 'Down', 1, 1, core.BIN_COUNT_MAX, 'grid'],
  ['gapMm', 'Gap, mm', 0.5, 0, 100, 'grid'],
];
const BIN_WHY_SOME = { outside: 'off the print', edge: 'too near the edge', corner: 'in a rounded corner', stamp: 'not on a stamp' };

/** A ring's radius follows this, as its count, size or facing change, until another is typed. */
const suggestedRadius = (bin) => core.ringRadius(bin, bin.count, binClearance());

/** Starts a ring or grid with room for its bins, keeping what it had if it was one before. */
function startPattern(bin) {
  if (bin.pattern === 'ring') {
    bin.count ??= 8;
    bin.facing ??= 'centre';
    bin.radiusMm ??= suggestedRadius(bin);
  } else if (bin.pattern === 'grid') {
    bin.cols ??= 3;
    bin.rows ??= 2;
    bin.gapMm ??= core.BIN_GAP_MM;
  }
}

/** Each bin of a ring or grid as a card of its own, where it was. */
function splitBin(bin) {
  const round = (v) => Math.round(v * 100) / 100;
  const { pattern, count, radiusMm, facing, cols, rows, gapMm, ...one } = bin;
  return core.binCopies(bin, binClearance()).map((c, k) => ({
    ...one, id: nextBin++, name: `${bin.name} ${k + 1}`,
    x: round(c.x), y: round(c.y), turn: round(((((c.turn + 180) % 360) + 360) % 360) - 180),
  }));
}

/** What a card says of its bins: why any are left out, or which stand open. */
function binWhy(bin, results) {
  if (!results) return '';
  const copies = core.binCopies(bin, binClearance()).map((_, k) => results.get(`${bin.id}.${k}`)).filter(Boolean);
  const groupOf = (id) => state.bins.find((b) => String(b.id) === String(id).split('.')[0]);
  if (copies.length === 1) {
    const [result] = copies;
    const other = result.other != null ? groupOf(result.other) : null;
    return result.why === 'overlap' ? `Overlaps ${other ? other.name : 'another bin'}, so it is left out.`
      : result.why ? BIN_WHY[result.why]
      : result.open ? 'The ground dips under its floor on the low side, so that side stands open.' : '';
  }
  const left = copies.filter((r) => r.why);
  if (!left.length) {
    const open = copies.filter((r) => r.open).length;
    return !open ? '' : `The ground dips under the floor of ${open} of them on the low side, so ${open === 1 ? 'that side stands' : 'those sides stand'} open.`;
  }
  // counted by reason, in the order they come up
  const why = new Map();
  let crowded = false;
  for (const r of left) {
    let key = BIN_WHY_SOME[r.why];
    if (r.why === 'overlap') {
      const other = groupOf(r.other);
      crowded ||= other === bin;
      key = other === bin ? 'over each other' : `over ${other ? other.name : 'another bin'}`;
    }
    why.set(key, (why.get(key) || 0) + 1);
  }
  const fix = !crowded ? '' : bin.pattern === 'ring' ? ` A radius of ${suggestedRadius(bin)} mm keeps them apart.` : ' A wider gap keeps them apart.';
  return `${left.length} of ${copies.length} are left out: ${[...why].map(([k, v]) => `${v} ${k}`).join(', ')}.${fix}`;
}

function renderBins() {
  const ul = $('print-bins');
  ul.innerHTML = '';
  ul.hidden = !state.bins.length;
  const results = state.model?.bins;
  for (const bin of state.bins) {
    const li = document.createElement('li');
    const field = ([k, label, step, min, max, show]) => `<label data-k="${k}"${show ? ` data-show="${show}"` : ''}><span>${label}</span><input type="number" step="${step}" min="${min}" max="${max}" data-k="${k}"></label>`;
    const fields = BIN_FIELDS.map(field);
    const options = (o) => Object.entries(o).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
    li.innerHTML = `<div class="head"><span class="swatch" style="background:${core.BIN_COLOUR}"></span>
        <input class="name" aria-label="Bin name" maxlength="40"><button type="button" class="split" title="Make each bin of the ring or grid a card of its own, to move or change alone">Split</button><button type="button" class="remove" aria-label="Remove this bin" title="Remove the bin">×</button></div>
      <div class="grid">
        <label><span>Shape</span><select data-k="shape"><option value="rect">Rectangle</option><option value="circle">Circle</option><option value="oval">Oval</option></select></label>
        ${fields.slice(0, 3).join('')}
        <label><span>Depth from</span><select data-k="from">${Object.entries(core.BIN_FROM).map(([k, v]) => `<option value="${k}">${v.replace(' ground', '')}</option>`).join('')}</select></label>
        ${fields.slice(3).join('')}
        <label><span>Repeat</span><select data-k="pattern">${options(core.BIN_PATTERNS)}</select></label>
        ${PATTERN_FIELDS.slice(0, 2).map(field).join('')}
        <label data-k="facing" data-show="ring"><span>Facing</span><select data-k="facing">${options(core.BIN_FACING)}</select></label>
        ${PATTERN_FIELDS.slice(2).map(field).join('')}
      </div>
      <p class="why" hidden></p>`;
    const name = li.querySelector('.name');
    name.value = bin.name;
    name.addEventListener('change', () => { bin.name = name.value.trim() || 'Bin'; binsChanged(false); });
    li.querySelector('.head .remove').addEventListener('click', () => {
      state.bins = state.bins.filter((b) => b !== bin);
      binsChanged();
    });
    li.querySelector('.head .split').addEventListener('click', () => {
      state.bins.splice(state.bins.indexOf(bin), 1, ...splitBin(bin));
      binsChanged();
    });
    // a ring's radius stays on the suggestion through a change, if it was on it, unless the change is to the radius
    const change = (apply, typed = null) => {
      const follow = typed !== 'radiusMm' && bin.pattern === 'ring' && bin.radiusMm === suggestedRadius(bin);
      apply();
      startPattern(bin);
      if (follow && bin.pattern === 'ring') bin.radiusMm = suggestedRadius(bin);
      binsChanged();
    };
    for (const sel of li.querySelectorAll('select')) {
      sel.value = bin[sel.dataset.k] ?? 'one';
      sel.addEventListener('change', () => change(() => {
        bin[sel.dataset.k] = sel.value;
        if (sel.dataset.k === 'shape' && sel.value === 'circle') bin.widthMm = bin.lengthMm;
      }));
    }
    const shown = (k) => (bin[k] == null ? '' : String(bin[k]));
    for (const input of li.querySelectorAll('input[type="number"]')) {
      const k = input.dataset.k;
      input.value = shown(k);
      input.addEventListener('change', () => {
        const v = Number(input.value);
        // counts are whole
        const whole = input.step !== '1' || k === 'turn' || Number.isInteger(v);
        if (input.value.trim() === '' || !Number.isFinite(v) || v < Number(input.min) || v > Number(input.max) || !whole) {
          input.value = shown(k);
          return;
        }
        change(() => {
          bin[k] = v;
          if (bin.shape === 'circle' && k === 'lengthMm') bin.widthMm = v;
        }, k);
      });
    }
    // a ring's or grid's own fields show only for it, as Split does
    const pattern = bin.pattern || 'one';
    for (const el of li.querySelectorAll('[data-show]')) el.hidden = el.dataset.show !== pattern;
    if (bin.shape === 'circle') li.querySelector('label[data-k="facing"]').hidden = true;
    li.querySelector('.head .split').hidden = pattern === 'one';
    // a circle has one size, its diameter
    const round = bin.shape === 'circle';
    li.querySelector('label[data-k="lengthMm"] span').textContent = round ? 'Diameter, mm' : 'Length, mm';
    li.querySelector('label[data-k="widthMm"]').hidden = round;
    const why = binWhy(bin, results);
    const p = li.querySelector('.why');
    p.textContent = why;
    p.hidden = !why;
    ul.append(li);
  }
  $('print-bins-hint').textContent = !state.bins.length
    ? 'Pick a thing and add a bin for it; it starts at the middle of the print, or as near as is free.'
    : `Sizes are the thing's own: each bin adds the clearance to its length and width. The depth is how far the floor sits under the lowest, average or highest ground round it, so the rest of the thing stands clear. Right and up are mm from the print's centre on the model, and the turn is clockwise. Repeat makes a ring or a grid of the same bin: right, up and the turn are then its centre's, and turn it whole, a ring starts straight up from its centre, and Split makes each of its bins a card of its own. Drag a bin's dot on the map to move it. Raised roads, tracks and buildings keep ${core.BIN_CLEAR_MM} mm clear of a bin, and the base grows if a floor would leave less than ${core.BIN_FLOOR_MM} mm under it.`;
}

/** After a bin is added, changed or removed: kept, listed, drawn and the model rebuilt (unless only its name changed). */
function binsChanged(rebuild = true) {
  saveBins();
  renderBins();
  drawPrintSquare(false);
  if (rebuild) buildModel();
}
renderBins();

// Marks: one card each, at a point, with its marker, size, level and label.
let nextMark = state.marks.length;

/** A name Reach gave a mark, which a place picked on its card replaces. */
const givenMarkName = (name) => /^Mark( \d+)?$/.test(name);

$('print-mark-add').addEventListener('click', () => {
  const k = state.marks.length + 1;
  state.marks.push({ ...core.newMark({ name: `Mark ${k}`, lat: state.print.lat, lon: state.print.lon }, $('print-mark-marker').value), id: nextMark++ });
  marksChanged();
});
$('print-mark-marker').append(...Object.entries(core.MARKERS).map(([k, m]) => new Option(m.name, k)));
// Import KML on this tab is the one on Features: it reads points as marks, lines as tracks and polygons as water.
$('print-mark-import').addEventListener('click', () => $('print-track-file').click());

const MARK_WHY = {
  level: 'Its level is 0, so it is left out.',
  outside: 'Its point is off the print, so it is left out.',
  edge: 'Too near the edge of the print (or a seam between pieces), so it is left out.',
  corner: 'In a rounded corner, so it is left out.',
  bin: 'Over a bin, or another hole, so it is left out.',
  stamp: 'Not on a stamp: bins and hole marks are left out of an inverted print.',
};

/** What a card says of its mark: why it is left out, or what came of its number or its hole. */
function markWhy(mark, results) {
  const r = results?.get(mark.id);
  if (!r) return '';
  if (r.why) return MARK_WHY[r.why] || '';
  return [r.open && 'The ground dips under its floor on the low side, so that side stands open.',
    r.numberWhy && 'There is no room beside it for its number, so only the key underneath has it.'].filter(Boolean).join(' ');
}

function renderMarks() {
  const ul = $('print-marks');
  ul.innerHTML = '';
  ul.hidden = !state.marks.length;
  const results = state.model?.marks;
  const numbers = core.markNumbers(state.marks);
  state.marks.forEach((mark, k) => {
    const li = document.createElement('li');
    const hole = core.isHole(mark), round = hole || mark.marker === 'dot' || mark.marker === 'post' || mark.marker === 'ring';
    const options = (o) => Object.entries(o).map(([key, v]) => `<option value="${key}">${escapeHtml(v.name ?? v)}</option>`).join('');
    li.innerHTML = `<div class="head"><span class="swatch" style="background:${core.MARK_COLOR}"></span>
        <input class="name" aria-label="Mark name" maxlength="40"><span class="number" hidden></span><button type="button" class="remove" aria-label="Remove this mark" title="Remove the mark">×</button></div>
      <div class="grid">
        <label><span>Marker</span><select data-k="marker">${options(core.MARKERS)}</select></label>
        <label><span>${hole ? 'Diameter, mm' : 'Size, mm'}</span><input type="number" step="0.1" min="${core.MARK_SIZE_MIN_MM}" max="${core.MARK_SIZE_MAX_MM}" data-k="sizeMm"></label>
        <label><span>${hole ? 'Depth, mm' : 'Level, mm'}</span><input class="level" type="number" step="0.1" min="${hole ? 0.5 : -core.LEVEL_MAX_MM}" max="${core.LEVEL_MAX_MM}" data-k="levelMm" title="${hole ? 'mm deep' : 'mm: positive raises, negative sinks, 0 leaves it out'}"></label>
        <label data-k="turn"${round ? ' hidden' : ''}><span>Turn, °</span><input type="number" step="1" min="-180" max="180" data-k="turn"></label>
        <label><span>Label</span><select data-k="label">${options(core.MARK_LABELS)}</select></label>
      </div>
      <div class="search place">
        <input type="search" id="print-mark-search-${mark.id}" placeholder="Move to a place…" autocomplete="off" aria-label="Move ${escapeHtml(mark.name)} to a place">
        <ul id="print-mark-results-${mark.id}" class="results" hidden></ul>
      </div>
      <p class="coords">${mark.lat.toFixed(5)}, ${mark.lon.toFixed(5)}</p>
      <p class="why" hidden></p>`;
    const name = li.querySelector('.name');
    name.value = mark.name;
    name.addEventListener('change', () => { mark.name = name.value.trim() || `Mark ${k + 1}`; marksChanged(mark.label === 'key'); });
    const number = li.querySelector('.head .number');
    number.hidden = numbers[k] == null;
    number.textContent = numbers[k] == null ? '' : `No. ${numbers[k]}`;
    li.querySelector('.head .remove').addEventListener('click', () => {
      state.marks = state.marks.filter((m) => m !== mark);
      marksChanged();
    });
    for (const sel of li.querySelectorAll('select')) {
      sel.value = mark[sel.dataset.k];
      sel.addEventListener('change', () => {
        // a new marker starts at its own size and level, as a new mark would
        if (sel.dataset.k === 'marker') Object.assign(mark, { marker: sel.value, sizeMm: core.MARKERS[sel.value].sizeMm, levelMm: core.MARKERS[sel.value].levelMm });
        else mark[sel.dataset.k] = sel.value;
        marksChanged();
      });
    }
    const size = li.querySelector('input[data-k="sizeMm"]');
    size.value = String(mark.sizeMm);
    size.addEventListener('change', () => {
      const mm = size.validity.badInput ? null : core.parseMarkSizeMm(size.value);
      if (mm == null) { size.value = String(mark.sizeMm); return; }
      mark.sizeMm = mm;
      marksChanged();
    });
    const level = li.querySelector('input[data-k="levelMm"]');
    if (hole) {
      level.value = String(-mark.levelMm);
      level.addEventListener('change', () => {
        const mm = level.validity.badInput ? null : core.parseLevelMm(level.value);
        if (!mm) { level.value = String(-mark.levelMm); return; }
        mark.levelMm = -Math.max(0.5, Math.abs(mm));
        marksChanged();
      });
    } else {
      setLevel(level, mark.levelMm);
      levelInput(level, () => { mark.levelMm = levelOf(level); marksChanged(); });
    }
    const turn = li.querySelector('input[data-k="turn"]');
    turn.value = String(mark.turn || 0);
    turn.addEventListener('change', () => {
      const v = Number(turn.value);
      if (turn.value.trim() === '' || !Number.isFinite(v) || v < -180 || v > 180) { turn.value = String(mark.turn || 0); return; }
      mark.turn = v;
      marksChanged();
    });
    const why = markWhy(mark, results);
    const p = li.querySelector('.why');
    p.textContent = why;
    p.hidden = !why;
    ul.append(li);
    // a place picked here moves the mark there, and names it if it had only the name it was given
    searchBox(`print-mark-search-${mark.id}`, `print-mark-results-${mark.id}`, (place) => {
      Object.assign(mark, { lat: place.lat, lon: place.lon });
      if (givenMarkName(mark.name)) mark.name = place.name.split(',')[0];
      marksChanged();
    });
  });
  const keyed = numbers.some((v) => v != null);
  $('print-marks-hint').textContent = !state.marks.length
    ? 'Add a mark at the middle of the print and drag its dot on the map, search a place on its card, or import a KML: its points come in as marks.'
    : `Each mark stays at its own point on the ground, so moving the print leaves it where it is. A marker's size is its width across on the model; its level is mm over the highest ground under it, or under the lowest when negative. A hole is cut as a round bin, its diameter the thing's plus the bins' clearance (${binClearance()} mm). Drag a mark's dot on the map to move it.${keyed
      ? ' A numbered mark gets its number raised beside it, and a line "1 NAME" in the label underneath.' : ''}`;
}

/** After a mark is added, changed or removed: kept, listed, drawn and the model rebuilt (unless only a name that prints nowhere changed). */
function marksChanged(rebuild = true) {
  saveMarks();
  renderMarks();
  drawPrintSquare(false);
  if (rebuild) buildModel();
}
renderMarks();

// Enlarged, the preview moves into the map's place (the whole screen on a phone),
// and the settings stay beside it. Its ResizeObserver sizes the view to fit.
const previewHome = $('print-preview').parentElement;
function setPreviewBig(big) {
  const el = $('print-preview');
  if (big === el.classList.contains('big')) return;
  el.classList.toggle('big', big);
  (big ? document.querySelector('.map-wrap') : previewHome).append(el);
  const b = $('print-preview-size');
  const what = big ? 'Put the map back' : 'Enlarge the preview';
  b.setAttribute('aria-pressed', String(big));
  b.setAttribute('aria-label', what);
  b.title = what;
  $('print-preview-hint').textContent = big ? '(in place of the map: Esc puts it back)' : '(drag to turn, scroll to zoom)';
}
$('print-preview-size').addEventListener('click', () => setPreviewBig(!$('print-preview').classList.contains('big')));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setPreviewBig(false); });

let viewer = null;
function showModel() {
  const m = state.model;
  const el = $('print-preview');
  if (!window.THREE) {
    el.innerHTML = '<div class="empty">The 3D preview needs three.js, which did not load.</div>';
    renderPrintTable();
    return;
  }
  if (!viewer) {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    el.prepend(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(35, 1, 1, 5000);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x445544, 0.55));
    const sun = new THREE.DirectionalLight(0xffffff, 0.85);
    sun.position.set(-1, 1.2, -1.4); // low from the north-west, like a shaded relief map
    scene.add(sun);
    const controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    viewer = { renderer, scene, camera, controls, mesh: null };
    const size = () => {
      const w = el.clientWidth || 300, h = el.clientHeight || 300;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    new ResizeObserver(size).observe(el);
    size();
    const loop = () => { controls.update(); renderer.render(scene, camera); requestAnimationFrame(loop); };
    loop();
  }
  const shown = previewGeometry(m);
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(shown.pos, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(shown.nrm, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(shown.colours, 3));
  geom.rotateX(-Math.PI / 2); // STL is z-up, three is y-up: north (+y) becomes -z, away from the camera
  geom.translate(-shown.acrossMm / 2, 0, shown.downMm / 2);
  if (viewer.mesh) { viewer.scene.remove(viewer.mesh); viewer.mesh.geometry.dispose(); }
  viewer.mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 }));
  viewer.scene.add(viewer.mesh);
  const w = Math.max(shown.acrossMm, shown.downMm);
  viewer.camera.position.set(0, w * 0.95, w * 1.35);
  viewer.controls.target.set(0, m.set.baseMm + m.reliefMm / 3, 0);
  viewer.controls.update();
  renderPrintTable();
}

/** About this many grid points across a whole set in the preview keeps it near a million triangles. */
const PREVIEW_POINTS = 700;
/** The gap between pieces laid out in the preview, so each one shows. */
const PREVIEW_GAP_MM = 1;

/**
 * What the preview shows: the print, one piece picked from a set, or the
 * whole set laid out. Laid out, a set too fine for the preview shows each
 * piece's ground on a lighter grid, without its buildings or label.
 */
function previewGeometry(m) {
  const view = m.pieces.length > 1 ? $('print-view').value : '0';
  if (view !== 'all') {
    const p = m.pieces[Number(view)];
    return { ...pieceGeometry(p), acrossMm: p.set.widthMm, downMm: p.set.widthMm };
  }
  const { cols, rows, widthMm: w, cells: n } = m.set;
  const lite = Math.min(n, Math.floor(PREVIEW_POINTS / Math.max(cols, rows)));
  const asPrinted = (stl) => (m.set.invert ? core.mirrorStl(stl, w) : stl);
  const step = w + PREVIEW_GAP_MM;
  const parts = m.pieces.map((p) => {
    const q = lite >= n ? p : {
      ...p, top: 2 * (lite - 1) ** 2, set: { ...p.set, cells: lite }, shore: null, water: null, label: null, buildings: null, roads: null, borders: null,
      stl: asPrinted(core.terrainStl(core.resampleGrid(p.scaled.mm, n, lite), lite, w, [], null, p.set.cornerMm, p.corners)),
    };
    // a stamp set lies face up mirrored, so its first column is on the right
    const col = m.set.invert ? cols - 1 - p.col : p.col;
    return { ...pieceGeometry(q), x: col * step, y: (rows - 1 - p.row) * step };
  });
  const size = parts.reduce((s, p) => s + p.pos.length, 0);
  const pos = new Float32Array(size), nrm = new Float32Array(size), colours = new Float32Array(size);
  let at = 0;
  for (const part of parts) {
    for (let k = 0; k < part.pos.length; k += 3) {
      pos[at + k] = part.pos[k] + part.x;
      pos[at + k + 1] = part.pos[k + 1] + part.y;
      pos[at + k + 2] = part.pos[k + 2];
    }
    nrm.set(part.nrm, at);
    colours.set(part.colours, at);
    at += part.pos.length;
  }
  return { pos, nrm, colours, acrossMm: cols * step - PREVIEW_GAP_MM, downMm: rows * step - PREVIEW_GAP_MM };
}

/** One piece's STL as the preview's points, normals and colours. */
function pieceGeometry(m) {
  const view = new DataView(m.stl);
  const count = view.getUint32(80, true);
  const pos = new Float32Array(count * 9);
  const nrm = new Float32Array(count * 9);
  for (let t = 0, o = 84; t < count; t++, o += 50) {
    for (let k = 0; k < 9; k++) pos[t * 9 + k] = view.getFloat32(o + 12 + k * 4, true);
    for (let v = 0; v < 3; v++) for (let k = 0; k < 3; k++) nrm[t * 9 + v * 3 + k] = view.getFloat32(o + k * 4, true);
  }
  // The sea floor in blue: top-surface vertices below sea level (the top comes first in the STL).
  // The shoreline line dark, lakes and rivers blue like the sea, sunk roads dark grey, sunk tracks in their colour, buildings in grey,
  // then raised roads darker, borders darker still, and raised tracks, written last, in their colour.
  const colours = new Float32Array(count * 9);
  const binned = new THREE.Color(core.BIN_COLOUR);
  const land = new THREE.Color(0xc9b79c), sea = new THREE.Color(0x6f9bc7), built = new THREE.Color(0x9a9da3), groove = new THREE.Color(0x4a3f33), road = new THREE.Color(0x55595f), frontier = new THREE.Color(0x2f3338), trail = new THREE.Color(core.TRACK_COLOUR);
  const n = m.set.cells, step = m.set.widthMm / (n - 1);
  const topVertices = m.top * 3;
  const firstMark = (count - (m.marks?.triangles || 0)) * 3;
  const firstTrack = firstMark - (m.tracks?.triangles || 0) * 3;
  const firstBorder = firstTrack - (m.borders?.triangles || 0) * 3;
  const firstRoad = firstBorder - (m.roads?.triangles || 0) * 3;
  const firstBuilt = firstRoad - (m.buildings?.triangles || 0) * 3;
  const firstBin = firstBuilt - (m.bins?.triangles || 0) * 3;
  // a stamp's STL is mirrored left to right, its grid and masks not
  const gridX = (v) => (m.set.invert ? m.set.widthMm - pos[v * 3] : pos[v * 3]);
  const gridIndex = (v) => (n - 1 - Math.round(pos[v * 3 + 1] / step)) * n + Math.round(gridX(v) / step);
  // under the sea: below sea level on a print, above its inverse on a stamp
  const seaMm = m.scaled.seaMm;
  const underSea = (z) => seaMm != null && (m.set.invert ? z > m.ceilMm - seaMm + 1e-3 : z < seaMm - 1e-3);
  const onShore = (v) => m.shore[gridIndex(v)];
  const onWater = (v) => m.water.mask[gridIndex(v)];
  const onRoad = (v) => m.roads.mask[gridIndex(v)];
  const onBorder = (v) => m.borders.mask[gridIndex(v)];
  const onTrack = (v) => m.tracks.mask[gridIndex(v)];
  const onMark = (v) => m.marks.mask[gridIndex(v)];
  const marked = new THREE.Color(core.MARK_COLOR);
  // a label pocket: a triangle with no point above the pocket's depth, and one off the bed
  const depth = m.label?.depthMm;
  const inPocket = (t) => depth && [0, 1, 2].every((k) => pos[(t * 3 + k) * 3 + 2] <= depth + 1e-4) && [0, 1, 2].some((k) => pos[(t * 3 + k) * 3 + 2] > 1e-4);
  for (let v = 0; v < count * 3; v++) {
    const c = v >= firstMark ? marked : v >= firstTrack ? trail : v >= firstBorder ? frontier : v >= firstRoad ? road : v >= firstBuilt ? built : v >= firstBin ? binned
      : (m.shore && v < topVertices && onShore(v)) || (v >= topVertices && inPocket(Math.floor(v / 3))) ? groove
      : m.marks?.mask && v < topVertices && onMark(v) ? marked
      : m.tracks?.mask && v < topVertices && onTrack(v) ? trail
      : m.borders?.mask && v < topVertices && onBorder(v) ? frontier
      : m.roads?.mask && v < topVertices && onRoad(v) ? road
      : (v < topVertices && underSea(pos[v * 3 + 2])) || (m.water && v < topVertices && onWater(v)) ? sea : land;
    colours[v * 3] = c.r; colours[v * 3 + 1] = c.g; colours[v * 3 + 2] = c.b;
  }
  return { pos, nrm, colours };
}

function renderPrintTable() {
  const m = state.model;
  if (!m) { $('print-table').innerHTML = ''; return; }
  const { set, pieces } = m;
  const split = pieces.length > 1, first = pieces[0], scaled = first.scaled;
  // a stamp is thickest under the lowest ground
  const tallMm = set.invert ? core.stampSpan(pieces.map((p) => p.scaled.mm), m.used).thickMm : set.baseMm + (m.binRaiseMm || 0) + m.reliefMm;
  const acrossMm = set.widthMm * set.cols, downMm = set.widthMm * set.rows;
  const scale = Math.round((set.sideKm * 1e6) / acrossMm);
  const side = (km) => core.formatSide(km, state.units);
  const ground = split ? `${side(set.sideKm)} × ${side((set.sideKm * set.rows) / set.cols)}`
    : set.shape === 'rectangle' ? `${side(set.sideKm)} × ${side(set.sideKm / set.aspect)} rectangle` : `${side(set.sideKm)} ${set.shape}`;
  const ring = first.outline ? first.outline.ring : [[0, 0], [set.widthMm, set.widthMm]];
  const across = (k) => +(Math.max(...ring.map((p) => p[k])) - Math.min(...ring.map((p) => p[k]))).toFixed(1);
  const corners = set.cornerMm && set.shape !== 'circle' ? `, ${split ? 'outside ' : ''}corners rounded ${set.cornerMm} mm` : '';
  const tallest = pieces.reduce((a, b) => (b.scaled.reliefMm > a.scaled.reliefMm ? b : a));
  const stlMb = pieces.reduce((s, p) => s + p.stl.byteLength, 0) / 1048576;
  const triangles = pieces.reduce((s, p) => s + new DataView(p.stl).getUint32(80, true), 0);
  const rows = [
    ['Ground covered', `${ground}${set.bearing ? `, its top facing ${(set.bearing + 360) % 360}° (${compass(set.bearing)})` : ''}`],
    ['Model', split
      ? `${set.cols} × ${set.rows} pieces of ${set.widthMm} × ${set.widthMm} mm, ${acrossMm} × ${downMm} mm together; the tallest ${tallMm.toFixed(1)} mm (${tallest.name})${corners}`
      : `${across(0)} × ${across(1)} × ${tallMm.toFixed(1)} mm${corners}`],
    ...(split ? [['Base', `${set.baseMm} mm under ${m.people ? 'the same level' : `${core.formatHeight(m.lowM, state.units)}, the lowest point of the set`}, on every piece, so their sides meet at the same height`]] : []),
    ...(m.people ? [['People', peopleText(m)]] : [['Lowest to highest', `${core.formatHeight(m.lowM, state.units)} to ${core.formatHeight(m.highM, state.units)}`]]),
    ['Map scale', `1 : ${scale.toLocaleString('en-US')}`],
    ...(m.people ? [['Heights', densityKeyText(m)]] : [['Height stretch', `× ${set.exaggeration}, so 1 mm of model is ${core.formatHeight(1 / (scaled.mmPerMetre * set.exaggeration), state.units)}${suggestText(m)}`]]),
    ...(set.seaFloorM > 0 ? [['Sea floor', seaFloorText(set, scaled)]] : []),
    ...(set.shoreMm > 0 ? [['Shoreline', shoreText(set, pieces.some((p) => p.shore.includes(1)))]] : []),
    ...(first.label ? [['Label underneath', `${split ? `On ${first.name}: ` : ''}${labelText(first.label)}`]] : []),
    ...(set.invert ? [['Stamp', stampText(m)]] : []),
    ...(first.balance ? [['Balance notch', `${split ? `On ${first.name}: ` : ''}${balanceText(first.balance, set, first.outline)}`]] : []),
    ...(m.buildings ? [['Buildings', buildingsText(m)]] : []),
    ...(m.roads ? [['Roads', roadsText(m)]] : []),
    ...(m.borders ? [['Borders', bordersText(m)]] : []),
    ...(m.water ? [[m.water.readAt ? 'Lakes and rivers' : 'Water', waterText(m)]] : []),
    ...(m.tracks ? [['Tracks', tracksText(m)]] : []),
    ...(m.bins ? [['Bins', binsText(m)]] : []),
    ...(m.marks ? [['Marks', marksText(m)]] : []),
    ['STL', `${split ? `${pieces.length} files in one ZIP, ` : ''}${stlMb.toFixed(1)} MB, ${triangles.toLocaleString('en-US')} triangles`],
  ];
  $('print-table').innerHTML = `<tbody>${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</tbody>`;
}

/** The fewest and most people per km² (or per square mile) on a population print. */
function peopleText({ people }) {
  return `${densityIn(people.low)} to ${densityIn(people.high)} people per ${densityUnit()}, WorldPop ${density.DENSITY_YEAR}`;
}
// declared as functions, as the fixed scale's menu is filled before this line runs
function densityUnit() { return state.units === 'imperial' ? 'sq mi' : 'km²'; }
function densityUnitKm2() { return state.units === 'imperial' ? 2.589988 : 1; }
function densityIn(d) { return density.formatDensity(d * densityUnitKm2()); }

/** What each height over empty land is worth, so a print can be read like a map with a key. */
function densityKeyText({ set, people }) {
  if (!people.high) return 'Flat: nobody lives here in the data';
  return `${set.fixedDensity ? 'Fixed scale. ' : ''}Over empty land, ${density.densityKey(set, people.high, densityUnitKm2()).map(([d, mm]) => `${densityIn(d)} per ${densityUnit()} is ${mm.toFixed(1)} mm`).join(', ')}`;
}

/** The stretch this ground suggests, with a button to use it, or nothing when it is already in use. */
function suggestText({ set, lowM, highM }) {
  // Only the land counts: the sea floor has its own stretch.
  const want = core.suggestStretch(highM - Math.max(lowM, 0), set.sideKm);
  if (want == null) return '';
  if (want === set.exaggeration) return '; the stretch suggested for ground this steep';
  return `; ground this steep suggests × ${want} <button type="button" class="suggest" data-stretch="${want}">Use × ${want}</button>`;
}
$('print-table').addEventListener('click', (e) => {
  const value = Number(e.target.closest('button.suggest')?.dataset.stretch);
  if (!value) return;
  stretchOwn = true;
  setStretch(value);
  buildModel();
});

/** A bearing as the nearest of the 16 compass points. */
function compass(deg) {
  const names = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  return names[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

function seaFloorText(set, scaled) {
  const limit = set.seaFloorM >= 11000 ? 'Full depth' : `Down to ${core.formatHeight(set.seaFloorM, state.units)}`;
  const stretch = `× ${set.depthStretch}, so 1 mm of model is ${core.formatHeight(1 / (scaled.mmPerMetre * set.depthStretch), state.units)}`;
  const level = scaled.seaMm != null ? `sea level is ${scaled.seaMm.toFixed(1)} mm up` : 'nothing here is below sea level';
  return `${limit} at ${stretch}; ${level}`;
}

function shoreText(set, coast) {
  const what = set.shoreRidge ? 'ridge' : 'groove';
  if (!coast) return `No coast in this print, so no ${what}`;
  const wide = set.widthMm / (set.cells - 1);
  return set.shoreRidge
    ? `A ridge ${set.shoreMm} mm high along the coast, ${wide.toFixed(2)} mm from each side to its top`
    : `A groove ${set.shoreMm} mm deep along the coast, ${wide.toFixed(2)} mm from each side to its bottom`;
}

function labelText(label) {
  if (label.why) return `None: ${label.why}`;
  return `${label.lines.map(escapeHtml).join(' / ')} under a north arrow, letters ${(label.pxMm * 7).toFixed(1)} mm tall, ${label.depthMm.toFixed(1)} mm deep`;
}

function balanceText(b, set, outline) {
  if (b.why) return `None: ${b.why}`;
  const [mx, my] = outline ? outline.centre : [set.widthMm / 2, set.widthMm / 2];
  const off = (v, pos, neg) => (Math.abs(v) < 0.05 ? '' : `${Math.abs(v).toFixed(1)} mm ${v > 0 ? pos : neg}`);
  const where = [off(b.y - my, 'up', 'down'), off(b.x - mx, 'right', 'left')].filter(Boolean).join(' and ');
  const steady = b.aboveMm >= 0
    ? `its tip ${b.aboveMm.toFixed(1)} mm over the centre of mass, so it hangs level from a pencil point`
    : `its tip ${(-b.aboveMm).toFixed(1)} mm under the centre of mass, as high as leaves ${core.NOTCH_ROOF_MM} mm over it, so it balances only with a steady hand`;
  return `${b.depthMm.toFixed(1)} mm deep and ${(2 * b.r).toFixed(1)} mm across, ${where ? `${where} from the middle` : 'in the middle'} as seen from the top, at ${set.infillPercent}% infill; ${steady}`;
}

function buildingsText({ buildings: b, set }) {
  if (!b.count) return 'None in OpenStreetMap here';
  const fmt = (v) => v.toLocaleString('en-US');
  const rest = b.count - b.tagged;
  const parts = [`${fmt(b.count)} from OpenStreetMap, the tallest ${core.formatHeight(b.tallestM, state.units)}`,
    rest ? `${fmt(rest)} with no height there, so ${core.formatHeight(set.buildingDefaultM, state.units)}` : 'every one with its own height'];
  if (b.inData) parts.push(`${fmt(b.inData)} already in the elevation data, flattened under`);
  if (b.liftM > core.LIFTED_M) parts.push(`the elevation data holds the city, about ${core.formatHeight(b.liftM, state.units)} up under the buildings`);
  return parts.join('; ');
}

function roadsText({ roads: r, set }) {
  if (!r.count) return r.far ? 'No motorway in Natural Earth here, or too small to print at this size' : 'No road of the classes printed in OpenStreetMap here';
  const length = (km) => (r.far ? `${Math.round(state.units === 'imperial' ? km / 1.609344 : km).toLocaleString('en-US')} ${state.units === 'imperial' ? 'mi' : 'km'}` : state.units === 'imperial' ? `${(km / 1.609344).toFixed(1)} mi` : `${km.toFixed(1)} km`);
  const widths = core.roadWidths(set.roadWidthMm);
  return Object.keys(core.ROAD_CLASSES).filter((cls) => r.km[cls])
    .map((cls) => `${cls} ${length(r.km[cls])}, ${widths[cls]} mm wide, ${levelText(set.roadMm[cls]).toLowerCase()}`).join('; ');
}

function bordersText({ borders: b, set }) {
  const length = (km) => `${Math.round(state.units === 'imperial' ? km / 1.609344 : km).toLocaleString('en-US')} ${state.units === 'imperial' ? 'mi' : 'km'}`;
  const widths = core.borderWidths(set.borderWidthMm);
  return Object.entries(core.BORDER_KINDS).filter(([kind]) => set.borderMm[kind]).map(([kind, { name }]) => (b.km[kind]
    ? `${name} ${length(b.km[kind])}, ${widths[kind]} mm wide, ${levelText(set.borderMm[kind]).toLowerCase()}`
    : kind === 'state' ? 'No state or province lines here, or too close together to print at this size' : 'No country borders here')).join('; ');
}

function waterText(m) {
  const { lakesKm2, wideKm2, riverKm, ownKm2 } = m.water, level = m.set.waterMm;
  const area = (km2) => (state.units === 'imperial' ? `${(km2 / 2.589988).toFixed(2)} sq mi` : `${km2.toFixed(2)} km²`);
  const length = state.units === 'imperial' ? `${(riverKm / 1.609344).toFixed(1)} mi` : `${riverKm.toFixed(1)} km`;
  const parts = [lakesKm2 >= 1e-9 && `${area(lakesKm2)} of lake ${levelText(level.lakes).toLowerCase()}`,
    wideKm2 >= 1e-9 && `${area(wideKm2)} of wide river ${levelText(level.wide).toLowerCase()}`,
    riverKm >= 0.05 && `${length} of narrow river ${levelText(level.narrow).toLowerCase()}`].filter(Boolean);
  const osm = !m.water.readAt ? [] : parts.length ? [parts.join('; ')] : ['None of the kinds printed in OpenStreetMap here, or none big enough to show'];
  const own = m.set.waters.map((w, k) => `${escapeHtml(w.name)}: ${ownKm2[k] < 1e-9 ? 'not on the print, or too small to show'
    : `${area(ownKm2[k])} ${levelText(w.levelMm).toLowerCase()}`}`);
  const raised = !m.set.invert && ((m.roads && Object.values(m.set.roadMm).some((v) => v > 0)) || m.set.tracks.some((t) => t.levelMm > 0));
  const bridges = raised && m.set.waters.concat(Object.values(level)).some((w) => (w.levelMm ?? w) < 0) ? [`raised roads and tracks cross sunk water on a deck ${core.BRIDGE_DECK_MM} mm thick, open underneath, on piers at most ${core.BRIDGE_SPAN_MM} mm apart`] : [];
  return [...osm, ...own, ...bridges].join('; ');
}

function binsText({ bins, binRaiseMm }) {
  const cut = [...bins.values()].filter((b) => b.why == null).length, left = bins.size - cut;
  const raise = binRaiseMm ? `; the base is ${binRaiseMm.toFixed(1)} mm thicker, so ${core.BIN_FLOOR_MM} mm stays under the deepest floor` : '';
  return `${cut} cut${left ? `, ${left} left out (see the Bins tab)` : ''}${raise}`;
}

function marksText({ marks }) {
  const printed = [...marks.values()].filter((r) => r.why == null).length, left = marks.size - printed;
  return `${printed} printed${left ? `, ${left} left out (see the Marks tab)` : ''}`;
}

function tracksText({ tracks: t, set }) {
  const length = (km) => (state.units === 'imperial' ? `${(km / 1.609344).toFixed(1)} mi` : `${km.toFixed(1)} km`);
  return set.tracks.map((track, k) => `${escapeHtml(track.name)}: ${t.km[k] < 0.005 ? 'not on the print'
    : `${length(t.km[k])}, ${core.TRACK_WIDTH_MM} mm wide, ${levelText(track.levelMm).toLowerCase()}`}`).join('; ');
}

/** A print's file name; a set of pieces adds its layout, and one piece of it its name. */
function printFileName(m, ext, piece = '') {
  const slug = m.centre.name.split(',')[0].toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'print';
  const shape = m.set.shape && m.set.shape !== 'square' ? `-${m.set.shape}` : '';
  const layout = m.set.cols * m.set.rows > 1 ? `-${m.set.cols}x${m.set.rows}` : '';
  const surface = m.set.surface === 'population' ? '-people' : '';
  return `reach-${slug}-${m.set.sideKm}km${surface}${shape}${layout}${piece ? `-${piece}` : ''}.${ext}`;
}

/** A print in pieces downloads as one ZIP of their STLs. */
const stlFileName = (m) => printFileName(m, m.pieces.length > 1 ? 'zip' : 'stl');

$('print-stl').addEventListener('click', () => {
  const m = state.model;
  if (!m) return;
  if (m.pieces.length === 1) {
    download(stlFileName(m), m.pieces[0].stl, 'model/stl');
    return;
  }
  const zip = core.zipFiles(m.pieces.map((p) => ({ name: printFileName(m, 'stl', p.name), data: new Uint8Array(p.stl) })));
  download(stlFileName(m), zip, 'application/zip');
});

$('print-bridge-test').addEventListener('click', () => {
  download('reach-bridge-test.stl', core.writeStl(core.bridgeLadder().solids.flat()), 'model/stl');
});

$('print-road-test').addEventListener('click', () => {
  download('reach-road-width-test.stl', core.writeStl(core.roadLadder().solids.flat()), 'model/stl');
});

$('print-marks-test').addEventListener('click', () => {
  download('reach-marks-test.stl', core.marksLadder({ pitchMm: Number($('print-pitch').value) }).stl, 'model/stl');
});

$('print-kml').addEventListener('click', () => {
  const m = state.model;
  if (!m) return;
  const triangles = m.pieces.reduce((s, p) => s + new DataView(p.stl).getUint32(80, true), 0);
  const kml = core.printKml({
    centre: m.centre,
    set: m.set,
    // a set's label differs piece to piece, so only a print in one piece keeps it
    model: { zoom: m.zoom, pixelM: m.pixel, seaZoom: m.seaZoom, seaPixelM: m.seaPixel, lowM: m.lowM, highM: m.highM, people: m.people, reliefMm: m.reliefMm, binRaiseMm: m.binRaiseMm, triangles, buildings: m.buildings, roads: m.roads, borders: m.borders, water: m.water?.readAt && { lakesKm2: m.water.lakesKm2, wideKm2: m.water.wideKm2, riverKm: m.water.riverKm, readAt: m.water.readAt }, label: m.pieces.length === 1 ? m.pieces[0].label : null, balance: m.pieces.length === 1 ? m.pieces[0].balance : null },
    stlFile: stlFileName(m),
  });
  download(printFileName(m, 'kml'), kml, 'application/vnd.google-earth.kml+xml');
});

/** Selects value in a <select>, adding it as an option when a saved file asks for one the list lacks. */
function choose(id, value, label) {
  const el = $(id);
  if (![...el.options].some((o) => Number(o.value) === value)) el.append(new Option(label, value));
  el.value = [...el.options].find((o) => Number(o.value) === value).value;
}

/** A w x h canvas, each pixel the one of tctx's canvas that where(px, py) says; past the tiles' edge stays clear. */
function bentMap(tctx, w, h, where) {
  const { width, height } = tctx.canvas;
  const from = new Uint32Array(tctx.getImageData(0, 0, width, height).data.buffer);
  const image = new ImageData(w, h), to = new Uint32Array(image.data.buffer);
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      const [x, y] = where(px, py).map(Math.floor);
      if (x >= 0 && y >= 0 && x < width && y < height) to[py * w + px] = from[y * width + x];
    }
  }
  const out = new OffscreenCanvas(w, h);
  out.getContext('2d').putImageData(image, 0, 0);
  return out;
}

/**
 * The map layer on show, cropped to the print, as a PNG: tiles fetched at the
 * most detailed zoom that keeps the print within 2,048 px. A turned print's
 * map is turned to match, its top at the image's top, and a shape other than
 * a square leaves the image clear outside it.
 */
$('print-map').addEventListener('click', async () => {
  const layer = map.hasLayer(streets) ? streets : topo;
  const set = printSettings();
  // A set of pieces is one image of the whole set, from the frame its pieces share.
  const plan = core.piecePlan(state.print, set), frame = plan.frame;
  const lowY = plan.bottomMm, highY = plan.bottomMm + plan.downMm, W = plan.acrossMm;
  const b = frame.projected ? core.projectedBounds(frame, 0, lowY, W, highY)
    : core.lonLatBounds([[0, lowY], [W, lowY], [W, highY], [0, highY]].map(([x, y]) => frame.toLonLat(x, y)));
  const z = core.mapImageZoom(b, layer.options.maxZoom);
  const box = core.pixelBox(b, z);
  $('print-map').disabled = true;
  try {
    const tiles = new OffscreenCanvas(Math.round(box.width), Math.round(box.height));
    const tctx = tiles.getContext('2d', { willReadFrequently: Boolean(frame.projected) });
    let done = 0;
    await Promise.all(box.tiles.map((t, k) => limited(async () => {
      const url = L.Util.template(layer._url, { s: 'abc'[k % 3], z: t.z, x: t.x, y: t.y });
      const res = await fetch(url);
      if (!res.ok) throw new Error(`map tile ${t.z}/${t.x}/${t.y}: ${res.status}`);
      tctx.drawImage(await createImageBitmap(await res.blob()), t.left - box.left, t.top - box.top);
      progress('print', `Fetching the map: tile ${++done} of ${box.tiles.length}`, done / box.tiles.length);
    })));
    // Where the model's corners fall among the tiles: its top left, top right and bottom left.
    const at = (x, y) => { const g = frame.toLonLat(x, y), p = core.lonLatToTile(g.lon, g.lat, z); return [p.x * 256 - box.left, p.y * 256 - box.top]; };
    const [o, u, v] = [at(0, highY), at(W, highY), at(0, lowY)];
    // a projected print is bent on the tiles, so its image is as wide as they are and each of its pixels is looked up
    const w = Math.round(frame.projected ? tiles.width : Math.hypot(u[0] - o[0], u[1] - o[1]));
    const h = Math.round(frame.projected ? (w * plan.downMm) / W : Math.hypot(v[0] - o[0], v[1] - o[1]));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.save();
    if (set.shape !== 'square') {
      const { ring } = core.shapeOutline(set.shape, W, set);
      ctx.beginPath();
      ring.forEach(([x, y], k) => ctx[k ? 'lineTo' : 'moveTo']((x / W) * w, ((W - y) / W) * h));
      ctx.closePath();
      ctx.clip();
    }
    if (frame.projected) {
      ctx.drawImage(bentMap(tctx, w, h, (px, py) => at(((px + 0.5) / w) * W, highY - ((py + 0.5) / h) * plan.downMm)), 0, 0);
    } else {
      // The image's pixels to the tiles' is the turn; drawing the tiles takes its inverse.
      ctx.setTransform(new DOMMatrix([(u[0] - o[0]) / w, (u[1] - o[1]) / w, (v[0] - o[0]) / h, (v[1] - o[1]) / h, o[0], o[1]]).inverse());
      ctx.drawImage(tiles, 0, 0);
    }
    ctx.restore();
    // A set of pieces shows where it splits, dashed like the outline's seams on the map.
    if (plan.pieces.length > 1) {
      const pw = (set.widthMm / W) * w, ph = h / set.rows;
      ctx.save();
      ctx.strokeStyle = cssVar('--accent');
      ctx.lineWidth = Math.max(2, Math.round(w / 500));
      ctx.setLineDash([ctx.lineWidth * 4, ctx.lineWidth * 4]);
      ctx.beginPath();
      for (let c = 1; c < set.cols; c++) { ctx.moveTo(c * pw, 0); ctx.lineTo(c * pw, h); }
      for (let r = 1; r < set.rows; r++) { ctx.moveTo(0, r * ph); ctx.lineTo(w, r * ph); }
      ctx.stroke();
      ctx.restore();
    }
    // The tiles' licence asks for the credit on the image.
    const credit = layer.options.credit;
    ctx.font = `${Math.max(11, Math.round(w / 110))}px sans-serif`;
    const pad = 4, tw = ctx.measureText(credit).width, th = parseInt(ctx.font, 10);
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.fillRect(w - tw - pad * 2, h - th - pad * 2, tw + pad * 2, th + pad * 2);
    ctx.fillStyle = '#333';
    ctx.textBaseline = 'bottom';
    ctx.fillText(credit, w - tw - pad, h - pad);
    const name = printFileName({ centre: state.print, set }, 'png').replace(/\.png$/, '-map.png');
    download(name, await canvas.convertToBlob({ type: 'image/png' }), 'image/png');
    status('print', `Saved ${name}: ${w} × ${h} px, about ${(set.sideKm * 1000 / w).toFixed(1)} m per pixel.`);
  } catch (err) {
    status('print', `Couldn't make the map image (${err.message}).`, true);
  } finally {
    $('print-map').disabled = false;
  }
});

$('print-open').addEventListener('click', () => $('print-file').click());
$('print-file').addEventListener('change', async () => {
  const file = $('print-file').files[0];
  $('print-file').value = '';
  if (!file) return;
  let saved;
  try {
    saved = core.parsePrintKml(await file.text());
  } catch (err) {
    status('print', `Couldn't open ${file.name}: ${err.message}.`, true);
    return;
  }
  const { centre, set } = saved;
  addSide(set.sideKm);
  lastSide = $('print-side').value;
  $('print-side-field').hidden = !$('print-side').selectedOptions[0].dataset.own;
  choose('print-width', set.widthMm, `${set.widthMm} mm`);
  labelPitches();
  // A file whose count no detail here makes keeps it, as the pitch that makes exactly that count.
  const pitch = core.gridCells(set.widthMm, set.pitchMm) === set.cells ? set.pitchMm : set.widthMm / (set.cells - 1);
  choose('print-pitch', pitch, `${set.cells} × ${set.cells}, from the file`);
  choose('print-base', set.baseMm, `${set.baseMm} mm`);
  $('print-surface').value = set.surface;
  $('print-density-scale').value = set.densityScale;
  choose('print-tall', set.tallMm, `${set.tallMm} mm`);
  $('print-scale-mode').value = set.fixedDensity ? 'fixed' : 'auto';
  if (set.fixedDensity) choose('print-fixed', set.fixedDensity, fixedLabel(set.fixedDensity));
  showSurfaceControls();
  setStretch(set.exaggeration);
  ({ own: stretchOwn, was: stretchWas } = core.stretchFromFile(set.exaggeration, set.sideKm));
  choose('print-sea', set.seaFloorM, `Down to ${core.formatHeight(set.seaFloorM, state.units)}`);
  const depth = $('print-depth');
  if (set.depthStretch > Number(depth.max)) depth.max = String(set.depthStretch);
  depth.value = String(set.depthStretch);
  showSeaControls();
  setLevel($('print-shore'), set.shoreRidge ? set.shoreMm : -set.shoreMm || 0);
  $('print-shore-hint').hidden = set.shoreMm === 0;
  $('print-text').value = set.labelText;
  $('print-label').value = set.labelText.trim() ? (set.label ? 'both' : 'text') : set.label ? 'on' : 'none';
  showLabelControls();
  $('print-balance').value = set.balance ? 'on' : 'none';
  $('print-invert').value = set.invert ? 'on' : 'none';
  showInvertControls();
  choose('print-infill', set.infillPercent, `${set.infillPercent}%`);
  showBalanceControls();
  choose('print-corner', set.cornerMm, set.cornerMm ? `Rounded ${set.cornerMm} mm` : 'Square');
  $('print-shape').value = set.shape;
  choose('print-aspect', set.aspect, `${set.aspect} : 1`);
  const layout = `${set.cols}x${set.rows}`;
  if (![...$('print-pieces').options].some((o) => o.value === layout)) $('print-pieces').append(new Option(`${set.cols} × ${set.rows}`, layout));
  $('print-pieces').value = layout;
  $('print-turn').value = String(Math.max(-90, Math.min(90, set.bearing)));
  showShapeControls();
  $('print-buildings').value = set.buildings ? 'osm' : 'none';
  choose('print-default', set.buildingDefaultM, core.formatHeight(set.buildingDefaultM, state.units));
  showBuildingControls();
  // a file with every class or kind left out keeps the inputs at their defaults
  $('print-roads').value = !core.anyLevel(set.roadMm) ? 'none' : set.roadMm.secondary ? 'secondary' : 'osm';
  // a file without secondary roads leaves their input at its default, ready for when they're asked for
  // and so does one too big for a class; Natural Earth's motorways have inputs of their own
  const roadsAt = core.roadsAt(set.sideKm), roadInput = (cls) => (roadsAt.far && cls === 'motorway' ? 'far' : cls);
  if (core.anyLevel(set.roadMm)) for (const [cls, mm] of Object.entries(set.roadMm)) if (mm || (cls !== 'secondary' && roadsAt.classes.includes(cls))) setLevel($(`print-road-${roadInput(cls)}`), mm);
  // a file this big from before it could have roads has the usual motorway width, which nobody chose for it
  for (const [cls, mm] of Object.entries(core.roadWidths(set.roadWidthMm))) if (!roadsAt.far || core.anyLevel(set.roadMm)) setWidth($(`print-road-${roadInput(cls)}-width`), mm);
  // a file without roads leaves the menu as it is, ready for when they're asked for
  if (core.anyLevel(set.roadMm) && roadsAt.classes.includes('primary')) $('print-land-bridges').value = set.landBridges ? 'on' : 'off';
  showRoadControls();
  $('print-borders').value = set.borderMm.state ? 'states' : set.borderMm.country ? 'countries' : 'none';
  // a kind the file leaves out keeps its input at its default, unless the menu's choice prints it
  for (const [kind, mm] of Object.entries(set.borderMm)) if (mm || core.BORDER_CHOICES[$('print-borders').value].includes(kind)) setLevel($(`print-border-${kind}`), mm);
  for (const [kind, mm] of Object.entries(core.borderWidths(set.borderWidthMm))) setWidth($(`print-border-${kind}-width`), mm);
  showBorderControls();
  $('print-water').value = core.anyLevel(set.waterMm) ? 'osm' : 'none';
  if (core.anyLevel(set.waterMm)) for (const [kind, mm] of Object.entries(set.waterMm)) setLevel($(`print-water-${kind}`), mm);
  showWaterControls();
  // the file's tracks and water take the place of the ones imported here, so the model is the file's
  state.tracks = [...set.tracks, ...set.waters].map((t) => ({ ...t, id: nextTrack++ }));
  saveTracks();
  renderTracks();
  // and its bins those made here
  $('print-bin-clear').value = String(set.binClearMm);
  state.bins = set.bins.map((b) => ({ ...b, id: nextBin++ }));
  saveBins();
  renderBins();
  // and its marks those made here
  state.marks = set.marks.map((m) => ({ ...m, id: nextMark++ }));
  saveMarks();
  renderMarks();
  setPrintCentre(centre);
  status('print', `Opened ${file.name}. Building the same model.`);
});

// A candidate from the Print candidates list sets the centre and size (and the sea floor,
// buildings and stretch it suits) as a search and a size would, then the menu goes back to its prompt.
function candidateLabel(c, units) { return `${c.name}, ${core.formatSide(c.sideKm, units)}`; }
$('print-candidate').append(
  new Option('Pick one…', ''),
  ...Object.entries(core.CANDIDATE_KINDS).map(([kind, label]) => {
    const group = Object.assign(document.createElement('optgroup'), { label });
    group.append(...Object.entries(core.PRINT_CANDIDATES).filter(([, c]) => c.kind === kind)
      .map(([k, c]) => new Option(candidateLabel(c, state.units), k)));
    return group;
  }),
);
$('print-candidate').addEventListener('change', () => {
  const el = $('print-candidate'), candidate = core.PRINT_CANDIDATES[el.value];
  el.value = '';
  if (!candidate) return;
  const c = core.candidateSettings(candidate);
  addSide(c.sideKm);
  sideTaken();
  $('print-side-field').hidden = !$('print-side').selectedOptions[0].dataset.own;
  $('print-side-hint').hidden = true;
  // a mountain, a sea floor or a skyline is terrain; a continent is worth printing as people too, so it keeps the surface chosen
  if (candidate.kind !== 'continent') $('print-surface').value = 'terrain';
  choose('print-sea', c.seaFloorM, `Down to ${core.formatHeight(c.seaFloorM, state.units)}`);
  showSurfaceControls();
  $('print-buildings').value = c.buildings ? 'osm' : 'none';
  showBuildingControls();
  showRoadControls();
  showBorderControls();
  showWaterControls();
  if (c.exaggeration != null) {
    setStretch(c.exaggeration);
    stretchOwn = false; // the place's stretch, not one set by hand
    stretchWas = null;
  }
  setPrintCentre(c.centre);
  const extras = [c.seaFloorM && 'the sea floor to full depth', c.buildings && 'buildings', c.exaggeration != null && !onPeople() && `stretch × ${c.exaggeration}`].filter(Boolean);
  const hint = $('print-candidate-hint');
  hint.textContent = `${candidate.note} Set to ${core.formatSide(c.sideKm, state.units)} across${extras.length ? `, with ${extras.join(' and ')}` : ''}.`;
  hint.hidden = false;
});

// ---------- sun tool ----------

// The map colored by one measure of the sun on one date, worked out cell by
// cell for the view on show: no server, so it redraws as the map moves.
const SUN_CELL = 6; // px per colored cell
const SEQ = ['#fde4cf', '#fbc59c', '#f8a266', '#f47230', '#d4561a', '#a63f10', '#76290a']; // orange, light to dark: blue would vanish into the sea
const DIV = ['#0e3d7e', '#2370cd', '#6aabf1', '#cce3fd', '#efefef', '#fcd9cc', '#f5a98f', '#e0583c', '#a3200f'];
const SUN_STATES = {
  day: { label: 'Sun never sets', color: '#ffe95c' },
  night: { label: 'Sun never rises', color: '#333333' },
  white: { label: 'Never gets that dark', color: '#c7b8e8' },
};
const lut = (colors) => {
  const f = d3.piecewise(d3.interpolateLab, colors);
  return Array.from({ length: 256 }, (_, i) => d3.rgb(f(i / 255)));
};
const SEQ_LUT = lut(SEQ), DIV_LUT = lut(DIV);

function clockText(min) {
  const m = Math.round(min) % 1440, h = Math.floor(m / 60), mm = String(m % 60).padStart(2, '0');
  return `${(h + 11) % 12 + 1}:${mm} ${h < 12 ? 'am' : 'pm'}`;
}
function hourText(min) {
  const h = Math.round(min / 60) % 24;
  return h === 0 ? 'midnight' : h === 12 ? 'noon' : `${(h + 11) % 12 + 1} ${h < 12 ? 'am' : 'pm'}`;
}
function lengthText(min) {
  const m = Math.round(min);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} m`;
}
const signed = (v, text) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${text(Math.abs(v))}`;
const changeText = (v) => signed(v, (a) => {
  const s = Math.round(a * 60);
  return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
});
const behindText = (v) => (Math.abs(v) < 0.5 ? 'on the clock' : `${Math.round(Math.abs(v))} min ${v > 0 ? 'behind' : 'ahead of'} the clock`);
const degText = (v) => `${v.toFixed(1)}°`;

// Each measure: how to read it from sun.measures, its color range and its ticks.
// A twilight or the golden hour reads a state when that light doesn't happen.
const light = (pick) => (m) => (pick(m).minutes == null ? { state: pick(m).state } : { value: pick(m).minutes });
const SUN_MEASURES = {
  sunrise: { title: 'Sunrise on the clock', ramp: 'seq', lo: 240, hi: 600, fmt: clockText, tick: hourText, ticks: [240, 360, 480, 600],
    read: (m) => (m.state ? { state: m.state } : { value: m.sunrise }), about: "Light to dark: earlier to later. A time zone's west edge sees the sun last." },
  sunset: { title: 'Sunset on the clock', ramp: 'seq', lo: 900, hi: 1320, fmt: clockText, tick: hourText, ticks: [900, 1020, 1140, 1260],
    read: (m) => (m.state ? { state: m.state } : { value: m.sunset }), about: 'Light to dark: earlier to later.' },
  dayLength: { title: 'Day length', ramp: 'seq', lo: 0, hi: 1440, fmt: lengthText, tick: (v) => `${v / 60} h`, ticks: [0, 360, 720, 1080, 1440],
    read: (m) => ({ value: m.dayLength }), about: 'Sunrise to sunset.' },
  nightLength: { title: 'Night length', ramp: 'seq', lo: 0, hi: 1440, fmt: lengthText, tick: (v) => `${v / 60} h`, ticks: [0, 360, 720, 1080, 1440],
    read: (m) => ({ value: m.nightLength }), about: 'Sunset to sunrise.' },
  noonAltitude: { title: "Sun's highest angle", ramp: 'seq', lo: 0, hi: 90, fmt: degText, tick: (v) => `${v}°`, ticks: [0, 30, 60, 90],
    read: (m) => ({ value: m.noonAltitude }), about: 'How high the sun stands above the horizon at solar noon. Below 0 it stays down all day.' },
  noon: { title: 'Solar noon on the clock', ramp: 'div', lo: 600, hi: 840, fmt: clockText, tick: clockText, ticks: [600, 660, 720, 780, 840],
    read: (m) => ({ value: m.noon }), about: 'When the sun is highest. Red: the sun runs behind the clock (west in its zone, or on daylight time). Blue: it runs ahead.' },
  civil: { title: 'Civil twilight', ramp: 'seq', lo: 20, hi: 120, fmt: lengthText, tick: lengthText, ticks: [20, 60, 120],
    read: light((m) => m.twilight.civil), about: 'Sunset until the sun is 6° down: light enough to see by.' },
  nautical: { title: 'Nautical twilight', ramp: 'seq', lo: 40, hi: 160, fmt: lengthText, tick: lengthText, ticks: [40, 100, 160],
    read: light((m) => m.twilight.nautical), about: 'Sunset until the sun is 12° down: the horizon at sea fades out.' },
  astronomical: { title: 'Astronomical twilight', ramp: 'seq', lo: 60, hi: 200, fmt: lengthText, tick: lengthText, ticks: [60, 120, 200],
    read: light((m) => m.twilight.astronomical), about: 'Sunset until the sun is 18° down: the sky fully dark.' },
  golden: { title: 'Golden hour', ramp: 'seq', lo: 30, hi: 180, fmt: lengthText, tick: lengthText, ticks: [30, 90, 180],
    read: light((m) => m.golden), about: 'The sun from 6° up to 4° below the horizon, in the evening.' },
  dayChange: { title: 'Change in day length since yesterday', ramp: 'div', lo: -6, hi: 6, fmt: changeText, tick: (v) => signed(v, (a) => `${a} min`), ticks: [-6, -3, 0, 3, 6],
    read: (m) => ({ value: m.dayChange }), about: 'Red: days growing. Blue: shrinking. Fastest near the equinoxes, far from the equator.' },
  now: { title: "Sun's height right now", ramp: 'div', lo: -60, hi: 60, fmt: degText, tick: (v) => `${v}°`, ticks: [-60, -30, 0, 30, 60],
    read: null, about: "At this minute's time of day (UTC) on the date picked. Gray is the day/night line, red is daylight." },
};

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
state.sun = { measure: SUN_MEASURES[saved.sunMeasure] ? saved.sunMeasure : 'dayLength', scale: saved.sunScale === 'view' ? 'view' : 'full', date: todayIso(), pins: [] };
$('sun-measure').value = state.sun.measure;
$('sun-scale').value = state.sun.scale;
$('sun-date').value = state.sun.date;

const sunLayer = L.layerGroup();
let sunOverlay = null;
let sunGrid = null; // the view's cells: lat, lon and time zone each, kept while the map stays put
const sunOffsets = new Map(); // `${zone}|${day}` -> minutes

function zoneAt(lat, lon) {
  try { return tzlookup(Math.max(-89.9, Math.min(89.9, lat)), lon); } catch { return 'Etc/GMT'; }
}
function offsetOn(zone, day) {
  const key = `${zone}|${day}`;
  if (!sunOffsets.has(key)) {
    let off;
    try { off = sun.zoneOffset(zone, day + 43200000); } catch { off = 0; }
    sunOffsets.set(key, off);
  }
  return sunOffsets.get(key);
}
const wrapLon = (lon) => ((lon + 540) % 360) - 180;
const utcMinuteNow = () => {
  const t = new Date();
  return (t.getUTCHours() * 60 + t.getUTCMinutes()) * 60000;
};

function sunCells() {
  const size = map.getSize();
  const w = Math.ceil(size.x / SUN_CELL), h = Math.ceil(size.y / SUN_CELL);
  const nw = map.containerPointToLatLng([0, 0]);
  const key = `${w}x${h}|${map.getZoom()}|${nw.lat.toFixed(6)},${nw.lng.toFixed(6)}`;
  if (sunGrid && sunGrid.key === key) return sunGrid;
  const lat = new Float32Array(w * h), lon = new Float32Array(w * h), zone = new Uint16Array(w * h);
  const zones = [], index = new Map();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = map.containerPointToLatLng([(x + 0.5) * SUN_CELL, (y + 0.5) * SUN_CELL]);
      const i = y * w + x;
      lat[i] = Math.max(-89.9, Math.min(89.9, p.lat));
      lon[i] = wrapLon(p.lng);
      const z = zoneAt(lat[i], lon[i]);
      if (!index.has(z)) { index.set(z, zones.length); zones.push(z); }
      zone[i] = index.get(z);
    }
  }
  const se = map.containerPointToLatLng([w * SUN_CELL, h * SUN_CELL]);
  sunGrid = { key, w, h, lat, lon, zone, zones, bounds: L.latLngBounds(nw, se), values: new Float32Array(w * h), states: [] };
  return sunGrid;
}

// One cell's reading: { value } or { state }.
function sunRead(lat, lon, zone, day, def, nowMs) {
  if (!def.read) return { value: sun.altitude(lat, lon, day + nowMs) };
  return def.read(sun.measures(lat, lon, day, offsetOn(zone, day)));
}

function drawSun() {
  if (state.tab !== 'sun') return;
  const def = SUN_MEASURES[state.sun.measure];
  const day = sun.dayMs(state.sun.date);
  const nowMs = utcMinuteNow();
  const g = sunCells();
  const canvas = document.createElement('canvas');
  canvas.width = g.w; canvas.height = g.h;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(g.w, g.h);
  const table = def.ramp === 'div' ? DIV_LUT : SEQ_LUT;
  const stateRgb = Object.fromEntries(Object.entries(SUN_STATES).map(([k, s]) => [k, d3.rgb(s.color)]));
  const seen = new Set();
  for (let i = 0; i < g.w * g.h; i++) {
    const r = sunRead(g.lat[i], g.lon[i], g.zones[g.zone[i]], day, def, nowMs);
    g.values[i] = r.state ? NaN : r.value;
    g.states[i] = r.state || null;
    if (r.state) seen.add(r.state);
  }
  // The full range, or just what's on show, so the colors stretch across the view.
  const range = state.sun.scale === 'view'
    ? sun.viewRange(g.values, { lo: def.lo, hi: def.hi, diverging: def.ramp === 'div' })
    : { lo: def.lo, hi: def.hi };
  for (let i = 0; i < g.w * g.h; i++) {
    let c;
    if (g.states[i]) c = stateRgb[g.states[i]];
    else c = table[Math.round(Math.max(0, Math.min(1, (g.values[i] - range.lo) / (range.hi - range.lo))) * 255)];
    img.data.set([c.r, c.g, c.b, 255], i * 4);
  }
  ctx.putImageData(img, 0, 0);
  const url = canvas.toDataURL();
  if (!sunOverlay) {
    sunOverlay = L.imageOverlay(url, g.bounds, { opacity: 0.78, interactive: false, className: 'sun-overlay' });
    sunLayer.addLayer(sunOverlay);
  } else {
    sunOverlay.setUrl(url);
    sunOverlay.setBounds(g.bounds);
  }
  drawSunKey(def, seen, range);
  for (const pin of state.sun.pins) refreshSunCard(pin);
}

function drawSunKey(def, seen, range) {
  const full = range.lo === def.lo && range.hi === def.hi;
  $('sun-key-title').textContent = full ? def.title : `${def.title}, in this view`;
  const colors = def.ramp === 'div' ? DIV : SEQ;
  $('sun-ramp').style.background = `linear-gradient(to right, ${colors.join(', ')})`;
  // The view's range has no round numbers to mark, so its ends and middle are marked to the minute or tenth of a degree.
  const ticks = full ? def.ticks.map((v) => [v, def.tick(v)])
    : [range.lo, (range.lo + range.hi) / 2, range.hi].map((v) => [v, def.fmt(v)]);
  $('sun-ticks').replaceChildren(...ticks.map(([v, text]) => {
    const s = document.createElement('span');
    s.style.left = `${((v - range.lo) / (range.hi - range.lo)) * 100}%`;
    s.textContent = text;
    return s;
  }));
  $('sun-states').replaceChildren(...[...seen].map((k) => {
    const s = document.createElement('span');
    s.style.setProperty('--swatch', SUN_STATES[k].color);
    s.textContent = SUN_STATES[k].label;
    return s;
  }));
  $('sun-about').textContent = def.about;
}

map.on('mousemove', (e) => {
  if (state.tab !== 'sun' || !sunGrid) return;
  const p = e.containerPoint;
  const x = Math.floor(p.x / SUN_CELL), y = Math.floor(p.y / SUN_CELL);
  if (x < 0 || y < 0 || x >= sunGrid.w || y >= sunGrid.h) return;
  const i = y * sunGrid.w + x;
  const def = SUN_MEASURES[state.sun.measure];
  const st = sunGrid.states[i];
  const value = st ? SUN_STATES[st].label : def.fmt(sunGrid.values[i]);
  $('sun-hover').textContent = `${value} · ${sunGrid.lat[i].toFixed(1)}, ${sunGrid.lon[i].toFixed(1)} · ${sunGrid.zones[sunGrid.zone[i]]}`;
});
map.on('moveend resize', () => { if (state.tab === 'sun') drawSun(); });

// Every measure at a pin on the picked date, as [key, label, text] rows, with its zone and offset.
function sunRows(pin) {
  const day = sun.dayMs(state.sun.date);
  const zone = zoneAt(pin.lat, pin.lon);
  const off = offsetOn(zone, day);
  const m = sun.measures(pin.lat, pin.lon, day, off);
  const now = sun.altitude(pin.lat, pin.lon, day + utcMinuteNow());
  const when = (v) => (v == null ? SUN_STATES[m.state].label : clockText(v));
  const lightText = (l) => (l.minutes == null ? SUN_STATES[l.state].label : lengthText(l.minutes));
  const rows = [
    ['sunrise', 'Sunrise', when(m.sunrise)],
    ['sunset', 'Sunset', when(m.sunset)],
    ['dayLength', 'Day length', lengthText(m.dayLength)],
    ['nightLength', 'Night length', lengthText(m.nightLength)],
    ['noonAltitude', 'Highest angle', degText(m.noonAltitude)],
    ['noon', 'Solar noon', clockText(m.noon)],
    ['behind', 'Sun against the clock', behindText(m.behind)],
    ['civil', 'Civil twilight', lightText(m.twilight.civil)],
    ['nautical', 'Nautical twilight', lightText(m.twilight.nautical)],
    ['astronomical', 'Astronomical twilight', lightText(m.twilight.astronomical)],
    ['golden', 'Golden hour', lightText(m.golden)],
    ['dayChange', 'Day length since yesterday', changeText(m.dayChange)],
    ['now', 'Sun now (this time of day)', degText(now)],
  ];
  return { rows, zone, off };
}

// The bubble on a pin: a small card. Sunrise, day length and sunset across the
// top, the day's light as a strip from midnight to midnight, then the rest as
// small figures. The measure the map is colored by is picked out.
const BAND_COLORS = { day: '#fbd977', low: '#f2a65a', civil: '#8197cc', nautical: '#4a5d9e', astronomical: '#2e3b70', night: '#1a2142' };
const BAND_NAMES = { day: 'Sun 6° up or more', low: 'Sun up, under 6°', civil: 'Civil twilight', nautical: 'Nautical twilight', astronomical: 'Astronomical twilight', night: 'Night' };
function sunBubble(pin) {
  const day = sun.dayMs(state.sun.date);
  const zone = zoneAt(pin.lat, pin.lon);
  const off = offsetOn(zone, day);
  const m = sun.measures(pin.lat, pin.lon, day, off);
  const now = sun.altitude(pin.lat, pin.lon, day + utcMinuteNow());
  const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const on = (...keys) => (keys.includes(state.sun.measure) ? ' on' : '');
  const a = Math.abs(off);
  const utc = `UTC${off < 0 ? '−' : '+'}${Math.floor(a / 60)}${a % 60 ? `:${String(a % 60).padStart(2, '0')}` : ''}`;
  // A clock time with a small am/pm; a length as "9h 13m".
  const clock = (v) => {
    const [t, ap] = clockText(v).split(' ');
    return `${t}<small>${ap}</small>`;
  };
  const len = (v) => {
    const r = Math.round(v);
    return r < 60 ? `${r}<small>m</small>` : `${Math.floor(r / 60)}<small>h</small> ${String(r % 60).padStart(2, '0')}<small>m</small>`;
  };
  const lightLen = (l) => (l.minutes == null ? `<span class="none">${l.state === 'white' ? 'never ends' : '—'}</span>` : len(l.minutes));
  const fig = (keys, value, label, title = '') =>
    `<div class="fig${on(...keys)}"${title ? ` title="${esc(title)}"` : ''}><b>${value}</b><span>${label}</span></div>`;
  // The change since yesterday, short: "+2m 05s", or "+23s" under a minute.
  const change = signed(m.dayChange, (v) => {
    const s = Math.round(v * 60);
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  });

  // Top row: a polar day or night has no sunrise or sunset, so the middle says so.
  const top = m.state
    ? `<div class="top polar"><b>${SUN_STATES[m.state].label}</b></div>`
    : `<div class="top">${fig(['sunrise'], `<i>↑</i>${clock(m.sunrise)}`, 'sunrise')}`
      + fig(['dayLength', 'nightLength'], len(m.dayLength), `day <em class="${on('dayChange')}">${change}</em>`,
        `Night ${lengthText(m.nightLength)}; ${changeText(m.dayChange)} since yesterday`)
      + fig(['sunset'], `${clock(m.sunset)}<i>↓</i>`, 'sunset') + '</div>';

  // The strip: each light as a hard-edged stretch of color, with solar noon and this minute marked.
  const bands = sun.dayBands(pin.lat, pin.lon, day, off);
  const pct = (v) => `${((v / 1440) * 100).toFixed(2)}%`;
  const stops = bands.map((b) => `${BAND_COLORS[b.light]} ${pct(b.from)} ${pct(b.to)}`).join(', ');
  const nowAt = (((utcMinuteNow() / 60000 + off) % 1440) + 1440) % 1440;
  const strip = `<div class="strip" style="background: linear-gradient(to right, ${stops})" title="${esc(bands.map((b) =>
    `${clockText(b.from)}–${clockText(b.to % 1440)}  ${BAND_NAMES[b.light]}`).join('\n'))}">`
    + `<span class="noon" style="left: ${pct(m.noon)}"></span><span class="now" style="left: ${pct(nowAt)}"></span></div>`
    + '<div class="hours"><span>12a</span><span>6a</span><span>12p</span><span>6p</span><span>12a</span></div>';

  const behind = Math.abs(m.behind) < 0.5 ? 'on time' : `${Math.round(Math.abs(m.behind))}m ${m.behind > 0 ? 'late' : 'early'}`;
  const figs = '<div class="figs">'
    + fig(['noon', 'behind'], clock(m.noon), `solar noon · ${behind}`, `Solar noon, ${behindText(m.behind)}`)
    + fig(['noonAltitude'], degText(m.noonAltitude), 'highest', "The sun's highest angle")
    + fig(['now'], degText(now), 'sun now', "The sun's height at this time of day on the date picked")
    + '</div><div class="figs four">'
    + fig(['civil'], lightLen(m.twilight.civil), 'civil', 'Civil twilight: sunset until the sun is 6° down')
    + fig(['nautical'], lightLen(m.twilight.nautical), 'nautical', 'Nautical twilight: sunset until 12° down')
    + fig(['astronomical'], lightLen(m.twilight.astronomical), 'astro', 'Astronomical twilight: sunset until 18° down')
    + fig(['golden'], lightLen(m.golden), 'golden', 'Golden hour: the sun from 6° up to 4° down')
    + '</div>';

  return `<div class="sun-bubble"><h3 title="${esc(pin.name)}">${esc(pin.name)}</h3>${top}${strip}${figs}`
    + `<p class="zone"><span>${esc(state.sun.date)} · ${esc(zone)}, ${utc}</span>`
    + `<button class="sun-remove" type="button" data-pin="${state.sun.pins.indexOf(pin)}">Remove</button></p></div>`;
}

// A card's new content, without the pan to fit it that Leaflet makes on every
// update: the pan redraws the map, the redraw refreshes every open card, and two
// cards cut off at opposite edges would pan back and forth for ever. A card
// still pans into view when it opens.
function refreshSunCard(pin) {
  if (!pin.marker.isPopupOpen()) return;
  const popup = pin.marker.getPopup();
  popup.options.autoPan = false;
  popup.setContent(sunBubble(pin));
  popup.options.autoPan = true;
}

function placeSunPin(pin) {
  pin.marker = L.circleMarker([pin.lat, pin.lon], { radius: 6, color: '#ffffff', weight: 2, fillColor: '#8f5424', fillOpacity: 1 })
    // Several bubbles can stand open at once, to compare places: opening one, or clicking the map for a new pin, leaves the rest.
    .bindPopup(() => sunBubble(pin), { minWidth: 256, maxWidth: 256, autoClose: false, closeOnClick: false })
    .addTo(sunLayer);
  state.sun.pins.push(pin);
  return pin;
}

async function addSunPin(lat, lon) {
  const pin = placeSunPin({ lat, lon, name: `${lat.toFixed(3)}, ${lon.toFixed(3)}` });
  saveSunPins();
  sunPinsChanged();
  pin.marker.openPopup();
  pin.name = await placeName(lat, lon);
  saveSunPins();
  refreshSunCard(pin);
}

function removeSunPin(pin) {
  sunLayer.removeLayer(pin.marker);
  state.sun.pins = state.sun.pins.filter((p) => p !== pin);
  saveSunPins();
  sunPinsChanged();
}

function sunPinsChanged() {
  const n = state.sun.pins.length;
  $('sun-kml').disabled = n === 0;
  $('sun-clear').disabled = n === 0;
  $('sun-count').textContent = n ? `${n} pin${n === 1 ? '' : 's'} kept.` : '';
}

for (const p of loadSunPins()) placeSunPin(p);
sunPinsChanged();
// Caught on the way down, as Leaflet stops clicks in a popup from bubbling, and the bubble's content is rebuilt as it redraws.
document.addEventListener('click', (e) => {
  const btn = e.target.closest?.('.sun-remove');
  if (!btn) return;
  const pin = state.sun.pins[Number(btn.dataset.pin)];
  if (pin) removeSunPin(pin);
}, true);

function setSunDate(iso) {
  state.sun.date = iso;
  $('sun-date').value = iso;
  drawSun();
}

// Play steps two days a frame through the date's year, round and round.
let sunTimer = null;
function stopSunPlay() {
  clearInterval(sunTimer);
  sunTimer = null;
  $('sun-play').setAttribute('aria-pressed', 'false');
  $('sun-play').textContent = 'Play the year';
}
$('sun-play').addEventListener('click', () => {
  if (sunTimer) { stopSunPlay(); return; }
  $('sun-play').setAttribute('aria-pressed', 'true');
  $('sun-play').textContent = 'Pause';
  sunTimer = setInterval(() => {
    const year = Number(state.sun.date.slice(0, 4));
    let next = sun.dayMs(state.sun.date) + 2 * 86400000;
    if (new Date(next).getUTCFullYear() !== year) next = Date.UTC(year, 0, 1);
    setSunDate(sun.isoDay(next));
  }, 120);
});
$('sun-today').addEventListener('click', () => setSunDate(todayIso()));
$('sun-date').addEventListener('change', () => { if ($('sun-date').value) setSunDate($('sun-date').value); });
$('sun-scale').addEventListener('change', () => {
  state.sun.scale = $('sun-scale').value;
  saveSettings();
  drawSun();
});
$('sun-measure').addEventListener('change', () => {
  state.sun.measure = $('sun-measure').value;
  saveSettings();
  drawSun();
});
$('sun-clear').addEventListener('click', () => {
  for (const pin of state.sun.pins) sunLayer.removeLayer(pin.marker);
  state.sun.pins = [];
  saveSunPins();
  sunPinsChanged();
});
$('sun-kml').addEventListener('click', () => {
  if (!state.sun.pins.length) return;
  const pins = state.sun.pins.map((pin) => {
    const { rows, zone } = sunRows(pin);
    return { name: pin.name, lat: pin.lat, lon: pin.lon, rows: [...rows.map(([, label, v]) => [label, v]), ['Time zone', zone]] };
  });
  const kml = core.sunKml({ name: `Sun on ${state.sun.date}`, date: state.sun.date, pins });
  download(`reach-sun-${state.sun.date}.kml`, kml, 'application/vnd.google-earth.kml+xml');
});
// The "now" measure moves with the clock.
setInterval(() => { if (state.tab === 'sun' && state.sun.measure === 'now' && !sunTimer) drawSun(); }, 60000);

// ---------- small helpers ----------

function status(which, text, error = false) {
  const el = $(`${which}-status`);
  el.className = error ? 'status error' : 'status';
  el.textContent = text;
}

function progress(which, text, fraction) {
  const el = $(`${which}-status`);
  el.className = 'status';
  el.innerHTML = `${escapeHtml(text)}<div class="progress"><div style="width:${Math.round(fraction * 100)}%"></div></div>`;
}

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function fmtNum(v, exact) {
  if (v == null) return '-';
  const abs = Math.abs(v);
  const digits = exact ? (abs < 10 ? 1 : 0) : (abs < 10 && abs % 1 ? 1 : 0);
  return v.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

function escapeHtml(s) {
  return String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
}

// Re-colour on a theme change, since series colours come from CSS variables.
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { renderHeight(); renderDrive(); });

// ---------- start ----------

searchBox('place-search', 'place-results', addPlace);
searchBox('origin-search', 'origin-results', setOrigin);
searchBox('print-search', 'print-results', setPrintCentre);
setUnits(state.units);
setPrintTab(state.printTab);
setTab(state.tab);
measure();

// For poking at a run from the browser console.
window.reach = { state, map, core };
