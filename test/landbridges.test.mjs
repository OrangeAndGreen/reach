import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core.js';

// Bridges over land: overpasses and viaducts from OpenStreetMap's bridge and layer tags.

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} not within ${tol} of ${b}`);
const n = 81, widthMm = 40, bounds = { west: 0, east: 40, south: 0, north: 40 }; // a degree a mm, half a mm a grid step
const opts = { widthMm, mmPerMetre: 0.001 };
const way = (highway, line, tags = {}) => ({ type: 'way', tags: { highway, ...tags }, geometry: line.map(([lon, lat]) => ({ lon, lat })) });
const toMm = ({ lon, lat }) => [lon, lat];
const osmOf = (ways) => ({ elements: ways });
/** The roads as triangles with their bridges as level decks, on one square, and with them following the ground. */
const build = (ways, zMm, { water = null, cut = (l) => l } = {}) => {
  const plan = core.planBridges(osmOf(ways), [{ x0: 0, y0: 0, mm: zMm, water }], n, { ...opts, toMm });
  return core.roadTriangles(cut(core.plannedRoads(plan, [0, 0], widthMm)), zMm, n, { ...opts, water });
};
const buildOff = (ways, zMm) => core.roadTriangles(core.roadLines(osmOf(ways), bounds, widthMm), zMm, n, opts);
const flat = () => new Array(n * n).fill(5);
/** 5 mm of ground with a valley down the middle, deepMm deep between x = 16 and 24. */
const valley = (deepMm) => flat().map((z, k) => { const x = (k % n) * 0.5; return x >= 16 && x <= 24 ? z - deepMm : z; });
const at = (tris, x, tol = 0.01) => tris.filter((p) => Math.abs(p[0] - x) < tol).map((p) => p[2]);
const top = (tris, x, tol) => Math.max(...at(tris, x, tol)), floor = (tris, x, tol) => Math.min(...at(tris, x, tol));
/** A road west to east at y = 20.2, on a bridge from x = a to b. */
const across = (cls, a, b, tags = { bridge: 'yes' }) => [way(cls, [[2, 20.2], [a, 20.2]]), way(cls, [[a, 20.2], [b, 20.2]], tags), way(cls, [[b, 20.2], [38, 20.2]])];

test('a planned road says where it is on a bridge, and lies where roadLines puts it', () => {
  const ways = across('trunk', 14, 26, { bridge: 'viaduct', layer: '2' });
  const [road, ...rest] = core.planBridges(osmOf(ways), [{ x0: 0, y0: 0, mm: valley(3) }], n, { ...opts, toMm }).roads;
  assert.equal(rest.length, 0);
  assert.deepEqual(road.line.map(([x, y]) => [x, y]), core.roadLines(osmOf(ways), bounds, widthMm)[0].line);
  near(road.deck(18).top, 5.8); // 16 mm on from x = 2
  assert.equal(road.deck(18).over, true);
  assert.equal(road.deck(3).top, null);
  assert.equal(road.deck(3).over, false);
  const no = core.planBridges(osmOf(across('trunk', 14, 26, { bridge: 'no' })), [{ x0: 0, y0: 0, mm: valley(3) }], n, { ...opts, toMm }).roads[0];
  assert.equal(no.deck(18).top, null);
});

test('a bridge over a valley is a level deck, open where it clears the ground', () => {
  const zMm = valley(3), ways = across('primary', 14, 26);
  const dips = buildOff(ways, zMm);
  near(top(dips, 20), 2 + 0.4, 1e-9);
  const deck = build(ways, zMm);
  assert.ok(core.isClosed(deck));
  for (const x of [14, 16, 20, 24, 26]) near(top(deck, x), 5.4);
  near(floor(deck, 20), 5.4 - core.BRIDGE_DECK_MM);
  near(floor(deck, 5), 4.8); // on the ground either side it is as it was
  near(top(deck, 5), 5.4);
});

test('a bridge that barely clears the ground is level but filled', () => {
  const zMm = valley(0.8), deck = build(across('primary', 14, 26), zMm);
  assert.ok(core.isClosed(deck));
  near(top(deck, 20), 5.4);
  near(floor(deck, 20), 4.2 - 0.2);
});

test('a bridge runs straight between ends at different heights, and stands on piers when long', () => {
  const zMm = flat().map((z, k) => { const x = (k % n) * 0.5; return x > 5 && x < 35 ? 1 : x >= 35 ? 7 : 5; });
  const deck = build(across('primary', 4.5, 35.5), zMm);
  assert.ok(core.isClosed(deck));
  const xs = [...new Set(deck.map((p) => p[0]))].filter((x) => x > 6 && x < 34).sort((a, b) => a - b);
  const rise = xs.slice(1).map((x, i) => (top(deck, x, 1e-6) - top(deck, xs[i], 1e-6)) / (x - xs[i]));
  assert.ok(rise.every((r) => r > 0 && Math.abs(r - rise[0]) < 0.02), 'one slope all along');
  const down = xs.filter((x) => floor(deck, x) < 1);
  assert.ok(down.length && down.every((x) => Math.abs(x - 20) < 1), `one pier, in the middle: ${down}`);
});

test('an overpass stands over the road it crosses, ramped either side, and that road is untouched', () => {
  const zMm = flat(), under = way('motorway', [[20.1, 2], [20.1, 38]]);
  const tris = build([...across('primary', 19, 21), under], zMm);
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
  const plain = build([...across('primary', 19, 21, {}), under], zMm);
  near(Math.max(...plain.map((p) => p[2])), 6.2);
});

test('an overpass over several carriageways rises once, not once for each', () => {
  const under = [17, 18.1, 19.2, 20.3, 21.4, 22.5].map((x) => way('motorway', [[x, 2], [x, 38]]));
  const tris = build([...across('primary', 16, 23.5), ...under], flat());
  near(Math.max(...tris.map((p) => p[2])), 6.2 + core.BRIDGE_OVER_MM);
});

test('where two bridges cross, the higher layer is on top, and one layer is a junction', () => {
  const other = (layer) => way('primary', [[20.1, 12], [20.1, 28]], { bridge: 'yes', layer });
  const highest = (a, b) => {
    const tris = build([...across('primary', 14, 26, { bridge: 'yes', layer: a }), other(b)], flat());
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
    const tris = build(order, flat());
    assert.ok(core.isClosed(tris));
    near(top(tris, 10), 5.4 + 2 * core.BRIDGE_OVER_MM, 1e-6);
  }
});

test('a road met at the end of a bridge is a junction, and is not climbed over', () => {
  const tris = build([...across('primary', 14, 20), way('motorway', [[20, 2], [20, 20.2], [20, 38]])], flat());
  near(top(tris, 14), 5.4);
  near(top(tris, 5), 5.4);
});

test('a bridge cut by the edge of the print or by a bin keeps its deck', () => {
  const zMm = valley(3);
  const off = build([way('primary', [[2, 20.2], [14, 20.2]]), way('primary', [[14, 20.2], [60, 20.2]], { bridge: 'yes' })], zMm);
  assert.ok(core.isClosed(off));
  near(top(off, 20), 5.4);
  near(top(off, 40), 5.4);
  const tris = build(across('primary', 14, 26), zMm, { cut: (l) => {
    const cut = core.linesClearOf(l, [[[19, 19], [21, 19], [21, 21], [19, 21]]], 1);
    assert.equal(cut.length, 2);
    return cut;
  } });
  assert.ok(core.isClosed(tris));
  near(top(tris, 18), 5.4);
  near(top(tris, 22), 5.4);
});

test('a tagged bridge over sunk water is still open over all of it, and the whole print is watertight', () => {
  const zMm = valley(0.6), water = new Uint8Array(zMm.map((z) => (z < 5 ? 1 : 0)));
  const tris = build(across('motorway', 12, 28), zMm, { water });
  near(top(tris, 20), 6.2);
  near(floor(tris, 20), 6.2 - core.BRIDGE_DECK_MM);
  near(floor(tris, 13), 4.8);
  assert.ok(core.isClosed(core.readStl(core.terrainStl(zMm, n, widthMm, tris, null, 0)).flatMap((t) => t.v)));
});

/** Two squares side by side, their ground from z(x) with x across both, and the roads of each with the plan over both. */
const pair = (ways, z) => {
  const grids = [0, 40].map((x0) => ({ x0, y0: 0, mm: flat().map((_, k) => z(x0 + (k % n) * 0.5)) }));
  const plan = core.planBridges(osmOf(ways), grids, n, { ...opts, toMm });
  return grids.map((g) => core.roadTriangles(core.plannedRoads(plan, [g.x0, 0], widthMm), g.mm, n, opts));
};
const long = (cls, a, b) => [way(cls, [[2, 20.2], [a, 20.2]]), way(cls, [[a, 20.2], [b, 20.2]], { bridge: 'yes' }), way(cls, [[b, 20.2], [78, 20.2]])];

test('a bridge cut by a seam between pieces meets itself there', () => {
  const [west, east] = pair(long('primary', 24, 56), (x) => (x <= 24 ? 5 : x >= 56 ? 9 : 1));
  assert.ok(core.isClosed(west) && core.isClosed(east));
  near(top(west, 40), top(east, 0));
  near(top(west, 40), 7.4, 0.01); // half way from 5.4 to 9.4
  near(floor(west, 40), floor(east, 0));
  // and so does one whose crossing is all on the other piece, ramp included
  for (const x of [40.5, 43, 45]) {
    const [a, b] = pair([...long('primary', x - 1, x + 1), way('motorway', [[x, 2], [x, 38]])], () => 5);
    near(top(a, 40), top(b.filter((p) => Math.abs(p[1] - 20.2) < 0.5), 0), 1e-6);
    assert.ok(top(a, 40) > 5.41);
  }
});

test('a set whose lowest square starts under 0 has its bridges there too', () => {
  const plan = core.planBridges(osmOf(across('primary', 14, 26).map((w) => ({ ...w, geometry: w.geometry.map(({ lon, lat }) => ({ lon, lat: lat - 40 })) }))),
    [{ x0: 0, y0: -40, mm: valley(3) }, { x0: 0, y0: 0, mm: valley(3) }], n, { ...opts, toMm });
  near(top(core.roadTriangles(core.plannedRoads(plan, [0, -40], widthMm), valley(3), n, opts), 20), 5.4);
});

test('a bridge across a star is one deck over all its kites', () => {
  const { pieces } = core.shapeOutline('star', widthMm);
  const zMm = flat().map((z, k) => { const x = (k % n) * 0.5; return x <= 12 ? 5 : x >= 28 ? 9 : 1; });
  const plan = core.planBridges(osmOf(across('primary', 12, 28)), [{ x0: 0, y0: 0, mm: zMm }], n, { ...opts, toMm });
  const cut = core.plannedRoads(plan, [0, 0], widthMm, { pieces });
  assert.ok(cut.length > 1, 'cut to more than one kite');
  for (const run of cut) {
    const tris = core.roadTriangles([run], zMm, n, opts);
    for (const [x] of run.line) if (x > 12.5 && x < 27.5) near(top(tris, x), 5.4 + ((x - 12) * 4) / 16, 0.02);
  }
});

test('a bridge carries on through a change of road class, and a fork', () => {
  const zMm = valley(4);
  const two = build([way('trunk', [[2, 20.2], [14, 20.2]]), way('trunk', [[14, 20.2], [20, 20.2]], { bridge: 'yes' }), way('primary', [[20, 20.2], [26, 20.2]], { bridge: 'yes' }), way('primary', [[26, 20.2], [38, 20.2]])], zMm);
  assert.ok(core.isClosed(two));
  for (const x of [14, 17, 20, 23, 26]) near(top(two, x), 5.8 - (0.4 * (x - 14)) / 12, 1e-6);
  const fork = build([...across('primary', 14, 20).slice(0, 2), way('primary', [[20, 20.2], [26, 24]], { bridge: 'yes' }), way('primary', [[20, 20.2], [26, 16]], { bridge: 'yes' }), way('primary', [[26, 24], [38, 24]]), way('primary', [[26, 16], [38, 16]])], zMm);
  assert.ok(core.isClosed(fork));
  for (const x of [17, 20, 22]) { near(top(fork, x, 0.4), 5.4, 1e-6); near(Math.min(...fork.filter((p) => Math.abs(p[0] - x) < 0.4 && p[2] > 3).map((p) => p[2])), 4.8, 1e-6); }
});

test('what joins a raised bridge is raised with it: a change of class, a fork and a side street on the ramp', () => {
  const under = way('motorway', [[20.1, 2], [20.1, 38]]), up = 1.2; // from 5.4 to 6.6
  const topNear = (tris, x, y) => Math.max(...tris.filter((p) => Math.hypot(p[0] - x, p[1] - y) < 0.8).map((p) => p[2]));
  const [a, b] = across('primary', 17, 23);
  const cls = build([a, b, way('trunk', [[23, 20.2], [38, 20.2]]), under], flat());
  near(topNear(cls, 23.5, 20.2), 5.8 + up, 0.2);
  near(topNear(cls, 25, 20.2), 5.8 + up - 2 / 3, 0.3);
  near(topNear(cls, 36, 20.2), 5.8);
  const fork = build([a, b, way('primary', [[23, 20.2], [38, 24]]), way('primary', [[23, 20.2], [38, 16]]), under], flat());
  near(topNear(fork, 25, 20.7), topNear(fork, 25, 19.64), 0.05);
  assert.ok(topNear(fork, 25, 19.64) > 5.8);
  const side = build([...across('primary', 17, 23).slice(0, 2), way('primary', [[23, 20.2], [24, 20.2], [38, 20.2]]), way('secondary', [[24, 10], [24, 20.2], [24, 30]]), under], flat());
  assert.ok(core.isClosed(side));
  // level with the ramp where they meet, and down at the ramp's slope from there
  const street = (y) => Math.max(...side.filter((p) => Math.abs(Math.abs(p[0] - 24) - 0.3) < 1e-6 && Math.abs(p[1] - y) < 0.26).map((p) => p[2]));
  near(street(21.7), 5.4 + up - 1 / 3 - 1.5 / 3, 0.1);
  near(topNear(side, 24, 29), 5.4);
});

test('a track along a bridge rides on its deck, and one under it stays under', () => {
  const ride = (ways, zMm, line) => {
    const plan = core.planBridges(osmOf(ways), [{ x0: 0, y0: 0, mm: zMm }], n, { ...opts, toMm });
    const tris = core.roadTriangles([{ cls: 'track', line, levelMm: 0.8, widthMm: 1.2 }], zMm, n, { ...opts, bridges: { plan, at: [0, 0] } });
    assert.ok(core.isClosed(tris));
    return tris;
  };
  const over = ride(across('primary', 14, 26), valley(4), [[2, 20.4], [38, 20.4]]);
  for (const x of [15, 20, 25]) near(top(over, x, 0.3), 5.8, 1e-6);
  near(floor(over, 20), 5.1); // in the deck, so the valley under it stays open
  near(top(over, 5, 0.3), 5.8);
  const flyover = [...across('primary', 19, 21), way('motorway', [[20.1, 2], [20.1, 38]])];
  near(top(ride(flyover, flat(), [[2, 20.2], [38, 20.2]]), 20, 0.3), 6.6 + 0.4, 1e-6);
  near(Math.max(...ride(flyover, flat(), [[20.1, 2], [20.1, 38]]).map((p) => p[2])), 5.8);
});

test('an overpass on flat ground is solid, slight noise or none, and so is a deck close over a road in a valley', () => {
  const under = way('motorway', [[20.1, 2], [20.1, 38]]);
  for (const noise of [0, 0.02, 0.1]) {
    const zMm = flat().map((z, k) => z + noise * Math.sin(k * 12.9898));
    const deck = build([...across('primary', 17, 23), under], zMm).filter((p) => Math.abs(p[1] - 20.2) < 0.5 && Math.abs(p[0] - 20) < 6);
    const xs = [...new Set(deck.map((p) => p[0]))];
    assert.ok(xs.every((x) => floor(deck, x, 1e-6) < 5), `solid all along with ${noise} mm of noise`);
  }
  const zMm = valley(1.7), deck = build([...across('primary', 14, 26), under], zMm).filter((p) => Math.abs(p[1] - 20.2) < 0.5);
  near(floor(deck, 20), 3.1); // down through the motorway, whose top is 0.3 under the deck
  near(floor(deck, 17.5), 4.8); // and open beside it
});

test('two bridges that share a point meet there, whatever their layers', () => {
  const tris = build([way('primary', [[10, 20], [20, 20], [30, 20]], { bridge: 'yes', layer: '2' }), way('primary', [[20, 10], [20, 20], [20, 30]], { bridge: 'yes', layer: '1' })], flat());
  near(Math.max(...tris.map((p) => p[2])), 5.4);
});

test('a bridge mapped as two ways goes up as one', () => {
  const ways = [way('primary', [[2, 20.2], [14, 20.2]]), way('primary', [[14, 20.2], [21, 20.2]], { bridge: 'yes' }), way('primary', [[21, 20.2], [30, 20.2]], { bridge: 'yes' }), way('primary', [[30, 20.2], [38, 20.2]]), way('motorway', [[17, 2], [17, 38]])];
  const tris = build(ways, flat());
  for (const x of [14, 21, 30]) near(top(tris, x), 6.6);
});

test('a bridge shorter than a grid step still goes over', () => {
  const tris = build([...across('primary', 20, 20.2), way('motorway', [[20.1, 2], [20.1, 38]])], flat());
  near(Math.max(...tris.map((p) => p[2])), 6.6);
});

test('the setting is kept in a print\'s KML, and an older file follows the ground', () => {
  const set = { sideKm: 10, widthMm: 120, cells: 201, pitchMm: 0.6, exaggeration: 1, baseMm: 3, landBridges: true };
  const kml = core.printKml({ centre: { name: 'Interchange', lat: 41.8, lon: -87.6 }, set });
  assert.equal(core.parsePrintKml(kml).set.landBridges, true);
  assert.equal(core.parsePrintKml(kml.replace(/<Data name="landBridges[\s\S]*?<\/Data>/, '')).set.landBridges, false);
});
