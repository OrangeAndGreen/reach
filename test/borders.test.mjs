import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as core from '../src/core.js';
import { joinBorders, layerLines, offCoast, packBorder, STATE_CLASSES } from '../scripts/borders.mjs';

// Country and state lines on prints over 500 km.

const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} not within ${tol} of ${b}`);
const file = (kind) => JSON.parse(readFileSync(new URL(`../src/${core.BORDER_KINDS[kind].file}`, import.meta.url), 'utf8'));
const borders = { country: core.readBorders(file('country')), state: core.readBorders(file('state')) };
const us = { lat: 39, lon: -96.3 };
const on = (centre, sideKm, widthMm = 120) => ({ frame: core.printFrame(centre, sideKm, widthMm), widthMm, mmPerMetre: widthMm / sideKm / 1000 });
/** How near a set of printed lines comes to a place (mm). */
const nearest = (lines, frame, lon, lat) => {
  const [x, y] = frame.toMm(lon, lat);
  let best = Infinity;
  for (const { line } of lines) {
    for (let k = 1; k < line.length; k++) {
      const [ax, ay] = line[k - 1], dx = line[k][0] - ax, dy = line[k][1] - ay;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
    }
  }
  return best;
};

test('simplifyLine keeps the ends and every bend past the tolerance, a loop\'s too', () => {
  assert.deepEqual(core.simplifyLine([[0, 0], [1, 0.05], [2, 0], [3, 2], [4, 0]], 0.1), [[0, 0], [2, 0], [3, 2], [4, 0]]);
  assert.equal(core.simplifyLine([[0, 0], [5, 0], [5, 5], [0, 5], [0, 0]], 0.1).length, 5);
});

test('a line packed for the page reads back within half a kilometre or so, past 180 degrees too', () => {
  const line = [[179.5, 60.123], [180.4, 61.003], [181.25, 61.5]];
  const [back] = core.readBorders({ perDegree: 200, lines: [packBorder({ zoom: 4.6, line })] });
  assert.equal(back.zoom, 4.6);
  assert.equal(back.line.length, 3);
  back.line.forEach((p, k) => { near(p[0], line[k][0], 0.0026); near(p[1], line[k][1], 0.0026); });
});

test('joinBorders joins lines two at a point, once each, over the antimeridian, and stops where three meet', () => {
  const b = (line, zoom = 0) => ({ zoom, line });
  const joined = joinBorders([b([[179, 60], [180, 60]]), b([[-179, 60], [-180, 60]]), b([[-180, 60], [-179, 60]])]);
  assert.equal(joined.length, 1);
  const lons = joined[0].line.map((p) => p[0]).sort((x, y) => x - y);
  near(lons[2] - lons[0], 2, 1e-9);
  assert.equal(joinBorders([b([[0, 0], [1, 0]]), b([[1, 0], [2, 0]]), b([[1, 0], [1, 1]])]).length, 3);
  assert.equal(joinBorders([b([[0, 0], [1, 0]], 2), b([[1, 0], [2, 0]], 6)]).length, 2);
});

test('layerLines keeps the classes asked for', () => {
  const f = (FEATURECLA, geometry) => ({ properties: { FEATURECLA, MIN_ZOOM: 3 }, geometry });
  const geojson = { features: [
    f('Admin-1 boundary', { type: 'MultiLineString', coordinates: [[[0, 0], [1, 1]], [[2, 2], [3, 3]]] }),
    f('Admin-1 boundary indicator', { type: 'LineString', coordinates: [[0, 0], [1, 1]] }),
    f('Admin-1 boundary', null),
  ] };
  assert.deepEqual(layerLines(geojson, STATE_CLASSES), [{ zoom: 3, line: [[0, 0], [1, 1]] }, { zoom: 3, line: [[2, 2], [3, 3]] }]);
});

test('offCoast cuts what runs on the sea or along the coast, and leaves a border that only reaches it', () => {
  const dry = () => false, line = [[0, 0], [1, 0]]; // 111 km
  assert.deepEqual(offCoast(line, dry, dry), [line]);
  assert.deepEqual(offCoast(line, dry, ([lon]) => lon > 0.95), [line]); // 5 km of coast at its end
  assert.deepEqual(offCoast(line, ([lon]) => lon > 0.5 && lon < 0.52, dry), [line]); // a river mouth
  const [a, ...more] = offCoast(line, dry, ([lon]) => lon > 0.5);
  assert.equal(more.length, 0);
  near(a.at(-1)[0], 0.5, 0.01);
  assert.equal(offCoast(line, ([lon]) => lon > 0.4 && lon < 0.6, dry).length, 2);
});

test('a contiguous US print has its states, the 49th parallel on its curve, and no line down its coast', () => {
  const set = on(us, 4800), lines = core.borderLines(borders, set);
  assert.ok(lines.length > 40 && lines.length < 150, `${lines.length} lines`);
  assert.ok(lines.every(({ line }) => line.every(([x, y]) => x > -1e-6 && x < 120 + 1e-6 && y > -1e-6 && y < 120 + 1e-6)));
  assert.ok(lines.every(({ line, widthMm }) => core.lineLength(line) >= widthMm));
  const country = lines.filter((l) => l.kind === 'country'), state = lines.filter((l) => l.kind === 'state');
  for (const lon of [-120, -110, -100]) assert.ok(nearest(country, set.frame, lon, 49) < 0.3, `49 N at ${lon}`);
  assert.ok(nearest(country, set.frame, -106.45, 31.76) < 0.4, 'El Paso');
  assert.ok(nearest(state, set.frame, -109.05, 37) < 0.3, 'Four Corners');
  for (const [name, lon, lat] of [['Big Sur', -121.9, 36.3], ['Cape Hatteras', -75.6, 35.3], ['Daytona', -81, 29.2]]) assert.ok(nearest(lines, set.frame, lon, lat) > 2, name);
});

test('the borders of a US print stand on it as closed solids', () => {
  const n = 201, set = on(us, 4800), mm = Array.from({ length: n * n }, (_, k) => 4 + Math.sin(k / 9) + Math.cos((k % n) / 7));
  const lines = core.borderLines(borders, set), tris = core.roadTriangles(lines, mm, n, set);
  assert.ok(core.isClosed(core.readStl(core.terrainStl(mm, n, 120, tris, null, 5)).flatMap((t) => t.v)));
  const down = lines.map((l) => ({ ...l, levelMm: -0.6 }));
  const cut = core.carveRoads(mm, down, n, set);
  assert.ok(cut.mask.includes(1));
  assert.ok(core.isClosed(core.readStl(core.terrainStl(cut.mm, n, 120, [], null, 5)).flatMap((t) => t.v)));
});

test('the state lines a print has room for follow its scale', () => {
  near(core.borderZoom(120 / 4800e3), 4.9, 0.05);
  const kinds = (centre, sideKm, widthMm) => new Set(core.borderLines(borders, on(centre, sideKm, widthMm)).map((l) => l.kind));
  assert.ok(!kinds({ lat: 1.2, lon: 17 }, 8200).has('state'), "Africa's");
  assert.ok(kinds({ lat: 9, lon: 8 }, 1300).has('state'), "Nigeria's on its own");
});

test('a print over the antimeridian has its borders on both sides of it, and none along it', () => {
  const chukotka = { lat: 66, lon: 180 }, set = on(chukotka, 3500), lines = core.borderLines(borders, set);
  assert.ok(nearest(lines, set.frame, -141, 65) < 0.3, 'Alaska and the Yukon');
  assert.ok(lines.some((l) => l.kind === 'state' && l.line.some(([x]) => x < 40)), "Chukotka's");
  assert.ok(nearest(lines, set.frame, 180, 67.5) > 5);
  assert.ok(lines.every(({ line }) => core.lineLength(line) < 200), 'no streak across the model');
  const west = on({ lat: 66, lon: -180 }, 3500);
  near(core.borderLines(borders, west).length, lines.length, 0);
});

test('a border below sea level is kept, and one of your own lakes takes out what crosses it', () => {
  const line = [[-1, 0], [1, 0]], n = 61, set = { ...on({ lat: 0, lon: 0 }, 1000, 60), n, levels: { country: 0.8, state: 0 } };
  const one = { country: [{ zoom: 0, line }] };
  assert.equal(core.borderLines(one, set).length, 1);
  const water = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 28; i <= 32; i++) water[j * n + i] = 1;
  const parts = core.borderLines(one, { ...set, water });
  assert.equal(parts.length, 2);
  assert.ok(parts.every(({ line: l }) => l.every(([x]) => x < 28 || x > 32)));
});

test('with a shoreline drawn, a border along it is left to it and one that comes down to it is not', () => {
  const n = 61, set = { ...on({ lat: 0, lon: 0 }, 1000, 60), n, levels: { country: 0.8, state: 0 } };
  const shore = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) shore[j * n + 30] = 1; // north to south down the middle
  const along = { country: [{ zoom: 0, line: [[0.03, -3], [0.03, 3]] }] }, to = { country: [{ zoom: 0, line: [[-3, 0], [0, 0]] }] };
  assert.equal(core.borderLines(along, set).length, 1);
  assert.equal(core.borderLines(along, { ...set, shore }).length, 0);
  assert.deepEqual(core.borderLines(to, { ...set, shore }), core.borderLines(to, set));
});

test('a border along a drawn shoreline is left to it across a seam too', () => {
  const centre = { lat: 0, lon: 0 }, n = 61, set = { sideKm: 2000, widthMm: 60, cols: 2, rows: 2 };
  const plan = core.piecePlan(centre, set), mmPerMetre = 60 / 1000e3, levels = { country: 0.8, state: 0 };
  const shores = plan.pieces.map(({ col }) => {
    const shore = new Uint8Array(n * n);
    for (let j = 0; j < n; j++) shore[j * n + (col === 0 ? 60 : 0)] = 1; // down the seam between the columns
    return shore;
  });
  const deg = 1 / (mmPerMetre * 111195); // a mm on the model
  const printed = (from, to, opts = { shores }) => {
    const laid = core.layBorders({ country: [{ zoom: 0, line: [[0.3 * deg, from * deg], [0.3 * deg, to * deg]] }] }, plan, { mmPerMetre, levels, n, ...opts });
    return plan.pieces.flatMap((p) => core.pieceBorders(laid, { x0: p.x0, y0: p.y0 - plan.bottomMm, widthMm: 60, n }));
  };
  assert.equal(printed(-3, 3, {}).length, 2);
  assert.equal(printed(-3, 3).length, 0, '6 mm of it, 3 on each side of the seam');
  assert.equal(printed(-1.5, 1.5).length, 2, '3 mm of it is too short to leave out');
});

test('borders laid once for a set of pieces meet at their seams, on wide and tall sets', () => {
  for (const [cols, rows] of [[3, 1], [1, 3], [2, 2]]) {
    const plan = core.piecePlan(us, { sideKm: 3000, widthMm: 120, cols, rows }), mmPerMetre = 120 / (plan.pieceKm * 1000);
    const laid = core.layBorders(borders, plan, { mmPerMetre });
    const ends = plan.pieces.map((p) => core.pieceBorders(laid, { x0: p.x0, y0: p.y0 - plan.bottomMm, widthMm: 120 }).flatMap(({ line }) => [line[0], line.at(-1)]));
    const across = (a, b, k, side) => {
      const at = (list, v) => list.filter((q) => Math.abs(q[k] - v) < 1e-6).map((q) => q[1 - k].toFixed(4)).sort();
      const [one, other] = [at(ends[a], side), at(ends[b], 120 - side)];
      assert.ok(one.length > 0, 'some border crosses the seam');
      assert.deepEqual(one, other);
    };
    if (cols > 1) across(0, 1, 0, 120);
    if (rows > 1) across(0, cols, 1, 0);
    // each piece's lines lie where its own frame puts the ground
    plan.pieces.forEach((p) => {
      const one = core.borderLines(borders, { frame: p.frame, widthMm: 120, mmPerMetre });
      const km = (lines) => lines.reduce((s, l) => s + core.lineLength(l.line), 0);
      near(km(core.pieceBorders(laid, { x0: p.x0, y0: p.y0 - plan.bottomMm, widthMm: 120 })), km(one), 2);
    });
  }
});

test('a border with no point near the print still crosses it', () => {
  const set = { ...on({ lat: 0, lon: 0 }, 600), levels: { country: 0.8, state: 0 } };
  const [{ line }] = core.borderLines({ country: [{ zoom: 0, line: [[-40, 0], [40, 0]] }] }, set);
  near(core.lineLength(line), 120, 1e-6);
  assert.equal(core.borderLines({ country: [{ zoom: 0, line: [[-40, 20], [40, 20]] }] }, set).length, 0);
});

test('joinLines joins thousands of lines in order without searching them all each time', () => {
  const lines = Array.from({ length: 20000 }, (_, k) => [[k, 0], [k + 1, 0]]);
  const mixed = lines.map((l, k) => (k % 3 ? l : l.slice().reverse())).sort((a, b) => ((a[0][0] * 7919) % 20011) - ((b[0][0] * 7919) % 20011));
  const start = performance.now(), joined = core.joinLines(mixed);
  assert.ok(performance.now() - start < 2000, 'it took over 2 s');
  assert.equal(joined.length, 1);
  assert.equal(joined[0].length, 20001);
  assert.ok(joined[0].every((p, k, all) => !k || Math.abs(p[0] - all[k - 1][0]) === 1));
  // where three meet, the first in the list is the one joined, and a loop stops at its start
  assert.deepEqual(core.joinLines([[[0, 0], [1, 0]], [[1, 0], [2, 1]], [[1, 0], [2, -1]]]), [[[0, 0], [1, 0], [2, 1]], [[1, 0], [2, -1]]]);
  assert.equal(core.joinLines([[[0, 0], [1, 0], [1, 1]], [[1, 1], [0, 0]], [[0, 0], [5, 5]]]).length, 2);
});

test('a scrap of border shorter than its width is not left beside a bin', () => {
  const way = { cls: 'border', kind: 'country', line: [[0, 5], [10, 5]], levelMm: 0.6, widthMm: 1 };
  const bin = (x0) => [[x0, 0], [9.5, 0], [9.5, 10], [x0, 10]];
  assert.deepEqual(core.linesClearOf([way], [bin(3)]).map((w) => w.line.map((p) => p[0])), [[0, 3]]);
  assert.equal(core.linesClearOf([way], [bin(0.5)]).length, 0);
  assert.equal(core.linesClearOf([{ cls: 'primary', line: way.line }], [bin(3)]).length, 2, 'a road goes by minMm alone');
});

test('an enclave too small to have a middle is left out', () => {
  const ring = (r) => [[-r, -r], [r, -r], [r, r], [-r, r], [-r, -r]], set = { ...on({ lat: 0, lon: 0 }, 5000), levels: { country: 0.8, state: 0 } };
  assert.equal(core.borderLines({ country: [{ zoom: 0, line: ring(0.1) }] }, set).length, 0);
  assert.equal(core.borderLines({ country: [{ zoom: 0, line: ring(1.5) }] }, set).length, 1);
});

test('a border width is never under one line of the nozzle', () => {
  assert.equal(core.parseBorderWidthMm('0.2'), 0.4);
  assert.equal(core.parseBorderWidthMm('0,9 mm'), 0.9);
  assert.equal(core.parseBorderWidthMm('thin'), null);
  assert.deepEqual(core.borderWidths({ country: 0.1 }), { country: 0.4, state: 0.6 });
});

test('the borders go into a print\'s KML and come back, and an older file has none', () => {
  const set = { sideKm: 4800, widthMm: 120, cells: 201, pitchMm: 0.6, exaggeration: 45, baseMm: 3, borderMm: { country: -0.6, state: 0.5 }, borderWidthMm: { country: 1.5, state: 0.7 } };
  const kml = core.printKml({ centre: { name: 'US', ...us }, set });
  const back = core.parsePrintKml(kml).set;
  assert.deepEqual(back.borderMm, set.borderMm);
  assert.deepEqual(back.borderWidthMm, set.borderWidthMm);
  const old = core.parsePrintKml(kml.replace(/<Data name="(countryBorders|stateLines)[\s\S]*?<\/Data>/g, '')).set;
  assert.deepEqual(old.borderMm, core.NO_BORDERS);
  assert.deepEqual(old.borderWidthMm, core.BORDER_WIDTHS);
});

test('a stamp is cut deeper for raised borders', () => {
  const set = { borderMm: { country: 0.8, state: 0.4 } };
  assert.equal(core.stampRaiseMm(set, { hasBorders: true }), 0.8);
  assert.equal(core.stampRaiseMm(set), 0);
});
