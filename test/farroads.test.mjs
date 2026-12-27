import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as core from '../src/core.js';
import { motorwayLines } from '../scripts/roads.mjs';

// Roads on prints over 50 km: fewer classes from OpenStreetMap, then Natural Earth's motorways.

const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} not within ${tol} of ${b}`);
const text = readFileSync(new URL(`../src/${core.FAR_ROADS.file}`, import.meta.url), 'utf8');
const motorways = core.readBorders(JSON.parse(text));
const us = { lat: 39, lon: -96.3 }, widths = { motorway: core.FAR_ROADS.widthMm }, levels = { motorway: core.FAR_ROADS.liftMm };
/** A one-piece print's plan, scale and motorways. */
const printed = (centre, sideKm, widthMm = 120, lines = motorways) => {
  const plan = core.piecePlan(centre, { sideKm, widthMm }), mmPerMetre = widthMm / sideKm / 1000;
  return { plan, mmPerMetre, widthMm, roads: core.farRoadLines(core.layFarRoads(lines, plan, { mmPerMetre }), { widthMm, widths }) };
};
/** How near a print's roads come to a place (km on the ground). */
const awayKm = ({ plan, mmPerMetre, roads }, lon, lat) => {
  const [x, y] = plan.frame.toMm(lon, lat);
  let best = Infinity;
  for (const { line } of roads) {
    for (let k = 1; k < line.length; k++) {
      const [ax, ay] = line[k - 1], dx = line[k][0] - ax, dy = line[k][1] - ay;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
    }
  }
  return best / mmPerMetre / 1000;
};
const closed = (tris, mm, n) => core.isClosed(core.readStl(core.terrainStl(mm, n, 120, tris, null, 5)).flatMap((t) => t.v));

test('roadsAt gives each size its classes, unchanged up to 50 km', () => {
  const main = ['motorway', 'trunk', 'primary'];
  for (const [km, classes, far] of [[1, [...main, 'secondary'], false], [25, [...main, 'secondary'], false], [26, main, false], [50, main, false],
    [51, ['motorway', 'trunk'], false], [200, ['motorway', 'trunk'], false], [201, ['motorway'], true], [4800, ['motorway'], true]]) {
    assert.deepEqual(core.roadsAt(km), { far, classes }, `${km} km`);
  }
  assert.equal(core.roadSimplifyMm(50), 0);
  assert.ok(core.roadSimplifyMm(100) > 0);
});

test('roadLines simplifies a road only when told to, and keeps its ends', () => {
  const bounds = { west: 0, east: 1, south: 0, north: 1 };
  const geometry = Array.from({ length: 101 }, (_, k) => ({ lon: k / 100, lat: 0.5 + (k % 2) * 0.0002 }));
  const osm = { elements: [{ type: 'way', id: 1, tags: { highway: 'motorway' }, geometry }] };
  assert.equal(core.roadLines(osm, bounds, 100)[0].line.length, 101);
  const [{ line }] = core.roadLines(osm, bounds, 100, { simplifyMm: 0.1 });
  assert.equal(line.length, 2);
  near(line[0][0], 0, 1e-9);
  near(line[1][0], 100, 1e-9);
});

test('motorwayLines keeps expressways and interstates, and no ferry or plain highway', () => {
  const f = (p, coordinates = [[0, 0], [1, 1]]) => ({ properties: { type: 'Major Highway', expressway: 0, level: null, min_zoom: 4, ...p }, geometry: { type: 'LineString', coordinates } });
  const features = [f({ expressway: 1 }), f({ level: 'Interstate', min_zoom: 6 }), f({}), f({ type: 'Ferry Route', expressway: 1 }), { ...f({ expressway: 1 }), geometry: null },
    { ...f({ expressway: 1 }), geometry: { type: 'MultiLineString', coordinates: [[[0, 0], [1, 1]], [[2, 2], [3, 3]]] } }];
  assert.deepEqual(motorwayLines({ features }).map((l) => l.zoom), [4, 6, 4, 4]);
});

test('the motorways file is light enough to serve', () => {
  assert.ok(text.length < 400 * 1024, `${text.length} bytes`);
  assert.ok(motorways.length > 3000);
});

test('a US print has the interstates where they are, out to its edges', () => {
  const set = printed(us, 4800);
  assert.ok(set.roads.length > 100 && set.roads.length < 300, `${set.roads.length} roads`);
  assert.ok(set.roads.every(({ cls, line }) => cls === 'motorway' && line.every(([x, y]) => x > -1e-6 && x < 120 + 1e-6 && y > -1e-6 && y < 120 + 1e-6)));
  // 10 km is a quarter of a millimetre on this print
  for (const [name, lon, lat] of [['I-90 at Wall, SD', -102.24, 43.99], ['I-40 at Tucumcari, NM', -103.72, 35.16], ['I-80 at Elko, NV', -115.76, 40.84],
    ['I-5 at Redding, CA', -122.36, 40.58], ['I-95 at Bangor, ME', -68.79, 44.81], ['I-10 at Tallahassee, FL', -84.28, 30.49]]) {
    const km = awayKm(set, lon, lat);
    assert.ok(km < 10, `${name}: ${km.toFixed(1)} km off`);
  }
  assert.ok(awayKm(set, -98.5, 48.2) > 80, 'none across the north of North Dakota');
});

test('the motorways are where they should be on a flat 300 km print too, more of them than on a bigger one', () => {
  const chicago = { lat: 41.8781, lon: -87.6298 }, set = printed(chicago, 300);
  assert.ok(!set.plan.frame.projected);
  for (const [name, lon, lat] of [['I-94 at Milwaukee', -87.92, 43.03], ['I-55 at Joliet', -88.19, 41.52], ['I-65 at Merrillville', -87.32, 41.47]]) {
    const km = awayKm(set, lon, lat);
    assert.ok(km < 5, `${name}: ${km.toFixed(1)} km off`);
  }
  const zooms = (scale) => motorways.filter((l) => l.zoom <= core.borderZoom(scale)).length;
  assert.ok(zooms(set.mmPerMetre) > zooms(120 / 4.8e6));
});

test('a road over the antimeridian or on the far side of the world leaves no streak', () => {
  const lines = [{ zoom: 0, line: [[178, 60], [182, 61]] }, { zoom: 0, line: [[-10, -60], [10, -60]] }];
  const { roads } = printed({ lat: 60, lon: 180 }, 3000, 120, lines);
  assert.equal(roads.length, 1);
  near(core.lineLength(roads[0].line) / 120 * 3000, core.haversineKm({ lon: 178, lat: 60 }, { lon: 182, lat: 61 }), 5);
});

test('motorways laid once for a set of pieces meet at their seams', () => {
  for (const [cols, rows] of [[2, 2], [3, 1], [1, 3]]) {
    const plan = core.piecePlan(us, { sideKm: 3000, widthMm: 120, cols, rows }), mmPerMetre = 120 / (plan.pieceKm * 1000);
    const laid = core.layFarRoads(motorways, plan, { mmPerMetre });
    const ends = plan.pieces.map((p) => core.farRoadLines(laid, { x0: p.x0, y0: p.y0 - plan.bottomMm, widthMm: 120, widths: { motorway: 0 } }).flatMap(({ line }) => [line[0], line.at(-1)]));
    const meet = (a, b, axis, side) => {
      const at = (list, v) => list.filter((q) => Math.abs(q[axis] - v) < 1e-6).map((q) => q[1 - axis].toFixed(4)).sort();
      assert.ok(at(ends[a], side).length > 0, 'some road crosses the seam');
      assert.deepEqual(at(ends[a], side), at(ends[b], 120 - side));
    };
    if (cols > 1) meet(0, 1, 0, 120);
    if (rows > 1) meet(0, cols, 1, 0);
    // each piece's roads lie where its own frame puts the ground
    const one = plan.pieces.at(-1), at = one.frame.toMm(...Object.values(one.frame.toLonLat(30, 40)));
    near(at[0], 30, 1e-6);
    near(at[1], 40, 1e-6);
  }
});

test('the motorways of a US print stand on it or are cut into it, closed either way', () => {
  const n = 201, set = printed(us, 4800), mm = Array.from({ length: n * n }, (_, k) => 4 + Math.sin(k / 9) + Math.cos((k % n) / 7));
  const tris = core.roadTriangles(set.roads, mm, n, { widthMm: 120, mmPerMetre: set.mmPerMetre, levels, widths });
  assert.ok(tris.length > 0 && closed(tris, mm, n));
  const cut = core.carveRoads(mm, set.roads, n, { widthMm: 120, mmPerMetre: set.mmPerMetre, levels: { motorway: -0.6 }, widths });
  assert.ok(cut.mask.includes(1) && closed([], cut.mm, n));
});

test('a big print\'s KML keeps its motorways and says whose they are', () => {
  const set = { sideKm: 4800, widthMm: 120, cells: 201, pitchMm: 0.6, exaggeration: 45, baseMm: 3, roadMm: { ...core.NO_ROADS, motorway: 0.8 }, roadWidthMm: { ...core.ROAD_WIDTHS, motorway: 0.7 } };
  const roads = { count: 2, km: { motorway: 60000 }, far: true };
  const kml = core.printKml({ centre: { name: 'US', ...us }, set, model: { zoom: 5, pixelM: 3000, lowM: 0, highM: 3630, reliefMm: 4, triangles: 1000, roads } });
  assert.match(kml, /Motorway roads from Natural Earth/);
  assert.match(kml, new RegExp(core.FAR_ROADS_SOURCE.replace(/[()]/g, '\\$&')));
  assert.doesNotMatch(kml, /ODbL/);
  const back = core.parsePrintKml(kml).set;
  assert.deepEqual(back.roadMm, set.roadMm);
  assert.equal(back.roadWidthMm.motorway, 0.7);
});
