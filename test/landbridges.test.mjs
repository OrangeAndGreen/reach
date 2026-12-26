import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core.js';

// Bridges over land: overpasses and viaducts from OpenStreetMap's bridge and layer tags.

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} not within ${tol} of ${b}`);
const n = 81, widthMm = 40, bounds = { west: 0, east: 40, south: 0, north: 40 }; // a degree a mm, half a mm a grid step
const opts = { widthMm, mmPerMetre: 0.001 };
const way = (highway, line, tags = {}) => ({ type: 'way', tags: { highway, ...tags }, geometry: line.map(([lon, lat]) => ({ lon, lat })) });
const lines = (ways, more = {}) => core.roadLines({ elements: ways }, bounds, widthMm, { bridges: true, ...more });
const flat = () => new Array(n * n).fill(5);
/** 5 mm of ground with a valley down the middle, deepMm deep between x = 16 and 24. */
const valley = (deepMm) => flat().map((z, k) => { const x = (k % n) * 0.5; return x >= 16 && x <= 24 ? z - deepMm : z; });
const at = (tris, x, tol = 0.01) => tris.filter((p) => Math.abs(p[0] - x) < tol).map((p) => p[2]);
const top = (tris, x) => Math.max(...at(tris, x)), floor = (tris, x) => Math.min(...at(tris, x));
/** A road west to east at y = 20.2, on a bridge from x = a to b. */
const across = (cls, a, b, tags = { bridge: 'yes' }) => [way(cls, [[2, 20.2], [a, 20.2]]), way(cls, [[a, 20.2], [b, 20.2]], tags), way(cls, [[b, 20.2], [38, 20.2]])];

test('a road carries its tagged bridges, cut and joined with the rest of it, only when asked', () => {
  const ways = across('trunk', 14, 26, { bridge: 'viaduct', layer: '2' });
  const [road, ...rest] = lines(ways);
  assert.equal(rest.length, 0);
  assert.equal(road.line.length, 4);
  assert.deepEqual(road.decks, [{ line: [[14, 20.2], [26, 20.2]], layer: 2 }]);
  assert.equal(lines(ways, { bridges: false })[0].decks, undefined);
  assert.equal(lines(across('trunk', 14, 26, { bridge: 'no' }))[0].decks, undefined);
  assert.equal(lines(across('trunk', 14, 26))[0].decks[0].layer, 1);
  assert.equal(lines(across('trunk', 14, 26, { bridge: 'yes', layer: 'up' }))[0].decks[0].layer, 1);
  // drawn the other way round it is still the road's
  const turned = across('trunk', 14, 26);
  turned[1].geometry.reverse();
  assert.equal(lines(turned)[0].decks.length, 1);
});

test('a bridge over a valley is a level deck, open where it clears the ground', () => {
  const zMm = valley(3), ways = across('primary', 14, 26);
  const dips = core.roadTriangles(lines(ways, { bridges: false }), zMm, n, opts);
  near(top(dips, 20), 2 + 0.4, 1e-9);
  const deck = core.roadTriangles(lines(ways), zMm, n, opts);
  assert.ok(core.isClosed(deck));
  for (const x of [14, 16, 20, 24, 26]) near(top(deck, x), 5.4);
  near(floor(deck, 20), 5.4 - core.BRIDGE_DECK_MM);
  near(floor(deck, 5), 4.8); // on the ground either side it is as it was
  near(top(deck, 5), 5.4);
});

test('a bridge that barely clears the ground is level but filled', () => {
  const zMm = valley(0.8), deck = core.roadTriangles(lines(across('primary', 14, 26)), zMm, n, opts);
  assert.ok(core.isClosed(deck));
  near(top(deck, 20), 5.4);
  near(floor(deck, 20), 4.2 - 0.2);
});

test('a bridge runs straight between ends at different heights, and stands on piers when long', () => {
  const zMm = flat().map((z, k) => { const x = (k % n) * 0.5; return x > 5 && x < 35 ? 1 : x >= 35 ? 7 : 5; });
  const deck = core.roadTriangles(lines(across('primary', 4.5, 35.5)), zMm, n, opts);
  assert.ok(core.isClosed(deck));
  const xs = [...new Set(deck.map((p) => p[0]))].filter((x) => x > 6 && x < 34).sort((a, b) => a - b);
  const rise = xs.slice(1).map((x, i) => (top(deck, x, 1e-6) - top(deck, xs[i], 1e-6)) / (x - xs[i]));
  assert.ok(rise.every((r) => r > 0 && Math.abs(r - rise[0]) < 0.02), 'one slope all along');
  const down = xs.filter((x) => floor(deck, x) < 1);
  assert.ok(down.length && down.every((x) => Math.abs(x - 20) < 1), `one pier, in the middle: ${down}`);
});

test('an overpass stands over the road it crosses, ramped either side, and that road is untouched', () => {
  const zMm = flat(), under = way('motorway', [[20.1, 2], [20.1, 38]]);
  const tris = core.roadTriangles(lines([...across('primary', 19, 21), under]), zMm, n, opts);
  assert.ok(core.isClosed(tris));
  const east = tris.filter((p) => Math.abs(p[1] - 20.2) < 1), topAt = (x) => top(east, x);
  near(topAt(19), 5 + 1.2 + core.BRIDGE_OVER_MM, 1e-9);
  near(topAt(21), 5 + 1.2 + core.BRIDGE_OVER_MM, 1e-9);
  near(topAt(5), 5.4);
  const xs = [...new Set(east.map((p) => p[0]))].filter((x) => x > 22.5).sort((a, b) => a - b);
  for (let k = 1; k < xs.length; k++) assert.ok(topAt(xs[k]) <= topAt(xs[k - 1]) + 1e-9 && topAt(xs[k - 1]) - topAt(xs[k]) <= (xs[k] - xs[k - 1]) / core.BRIDGE_RAMP + 1e-6, 'a ramp down');
  const north = tris.filter((p) => Math.abs(p[0] - 20.1) < 0.9 && (p[1] < 17 || p[1] > 23)).map((p) => p[2]);
  near(Math.max(...north), 6.2);
  // without the tags they cross on one level
  const plain = core.roadTriangles(lines([...across('primary', 19, 21, {}), under]), zMm, n, opts);
  near(Math.max(...plain.map((p) => p[2])), 6.2);
});

test('an overpass over several carriageways rises once, not once for each', () => {
  const under = [17, 18.1, 19.2, 20.3, 21.4, 22.5].map((x) => way('motorway', [[x, 2], [x, 38]]));
  const tris = core.roadTriangles(lines([...across('primary', 16, 23.5), ...under]), flat(), n, opts);
  near(Math.max(...tris.map((p) => p[2])), 6.2 + core.BRIDGE_OVER_MM);
});

test('where two bridges cross, the higher layer is on top, and one layer is a junction', () => {
  const other = (layer) => way('primary', [[20.1, 12], [20.1, 28]], { bridge: 'yes', layer });
  const highest = (a, b) => {
    const tris = core.roadTriangles(lines([...across('primary', 14, 26, { bridge: 'yes', layer: a }), other(b)]), flat(), n, opts);
    assert.ok(core.isClosed(tris));
    return [Math.max(...tris.filter((p) => Math.abs(p[0] - 14) < 0.01).map((p) => p[2])), Math.max(...tris.filter((p) => Math.abs(p[1] - 28) < 0.01).map((p) => p[2]))];
  };
  const up = 5.4 + core.BRIDGE_OVER_MM;
  const [a, b] = highest('2', '1');
  near(a, up); near(b, 5.4);
  const [c, d] = highest('1', '2');
  near(c, 5.4); near(d, up);
  const [e, f] = highest('1', '1');
  near(e, 5.4); near(f, 5.4);
});

test('three levels stack in the order of their layers, whatever order they come in', () => {
  const ways = [way('primary', [[10, 20.2], [30, 20.2]], { bridge: 'yes', layer: '2' }), way('primary', [[20.1, 10], [20.1, 30]], { bridge: 'yes', layer: '1' }), way('primary', [[10, 10.3], [30, 30.5]])];
  for (const order of [ways, [...ways].reverse()]) {
    const tris = core.roadTriangles(lines(order), flat(), n, opts);
    assert.ok(core.isClosed(tris));
    near(top(tris, 10), 5.4 + 2 * core.BRIDGE_OVER_MM, 1e-6);
  }
});

test('a road met at the end of a bridge is a junction, and is not climbed over', () => {
  const tris = core.roadTriangles(lines([...across('primary', 14, 20), way('motorway', [[20, 2], [20, 20.2], [20, 38]])]), flat(), n, opts);
  near(top(tris, 14), 5.4);
  near(top(tris, 5), 5.4);
});

test('a bridge cut by the edge of the print or by a bin keeps its deck', () => {
  const zMm = valley(3);
  const off = core.roadTriangles(lines([way('primary', [[2, 20.2], [14, 20.2]]), way('primary', [[14, 20.2], [60, 20.2]], { bridge: 'yes' })]), zMm, n, opts);
  assert.ok(core.isClosed(off));
  near(top(off, 20), 5.4);
  near(top(off, 40), 5.4);
  const cut = core.linesClearOf(lines(across('primary', 14, 26)), [[[19, 19], [21, 19], [21, 21], [19, 21]]], 1);
  assert.equal(cut.length, 2);
  const tris = core.roadTriangles(cut, zMm, n, opts);
  assert.ok(core.isClosed(tris));
  near(top(tris, 18), 5.4);
  near(top(tris, 22), 5.4);
});

test('a tagged bridge over sunk water is still open over all of it, and the whole print is watertight', () => {
  const zMm = valley(0.6), water = new Uint8Array(zMm.map((z) => (z < 5 ? 1 : 0)));
  const tris = core.roadTriangles(lines(across('motorway', 12, 28)), zMm, n, { ...opts, water });
  near(top(tris, 20), 6.2);
  near(floor(tris, 20), 6.2 - core.BRIDGE_DECK_MM);
  near(floor(tris, 13), 4.8);
  assert.ok(core.isClosed(core.readStl(core.terrainStl(zMm, n, widthMm, tris, null, 0)).flatMap((t) => t.v)));
});

test('the setting is kept in a print\'s KML, and an older file follows the ground', () => {
  const set = { sideKm: 10, widthMm: 120, cells: 201, pitchMm: 0.6, exaggeration: 1, baseMm: 3, landBridges: true };
  const kml = core.printKml({ centre: { name: 'Interchange', lat: 41.8, lon: -87.6 }, set });
  assert.equal(core.parsePrintKml(kml).set.landBridges, true);
  assert.equal(core.parsePrintKml(kml.replace(/<Data name="landBridges[\s\S]*?<\/Data>/, '')).set.landBridges, false);
});
