import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core.js';

// Invert: a stamp to press into snow or sand, heights inverted and mirrored left to right.

const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} not within ${tol} of ${b}`);

/** The volume a closed mesh holds, by the divergence theorem: negative if it is inside out. */
const volume = (tris) => {
  let v = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const [a, b, c] = [tris[t], tris[t + 1], tris[t + 2]];
    v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  return v;
};
const stlTris = (buf) => core.readStl(buf).flatMap((t) => t.v);

/** Lopsided ground, row 0 north: higher to the east, with a peak in the north-west, so a mirror or a flip shows. */
const n = 21, w = 40, step = w / (n - 1);
const ground = Array.from({ length: n * n }, (_, k) => {
  const i = k % n, j = (k - i) / n;
  return 3 + i * 0.2 + 8 * Math.exp(-((i - 5) ** 2 + (j - 4) ** 2) / 6);
});
const high = Math.max(...ground);

/**
 * Presses a stamp STL into flat snow: turned over left to right (x to w - x,
 * z to -z, a rotation, as hands do), face down. The snow takes the stamp's
 * face: at each grid point, the snow's surface is the face's lowest point
 * there, as a grid in the print's own layout (row 0 north).
 */
function press(stl) {
  const top = new Map();
  for (const p of stlTris(stl)) {
    const key = `${Math.round(p[0] / step)},${Math.round(p[1] / step)}`;
    if (Math.abs(p[0] / step - Math.round(p[0] / step)) > 1e-3 || Math.abs(p[1] / step - Math.round(p[1] / step)) > 1e-3) continue;
    top.set(key, Math.max(top.get(key) ?? -Infinity, p[2]));
  }
  return Array.from({ length: n * n }, (_, k) => {
    const i = k % n, j = (k - i) / n;
    const x = w - i * step, y = (n - 1 - j) * step; // the world point (i, j) lies under the stamp's x after turning
    return -top.get(`${Math.round(x / step)},${Math.round(y / step)}`); // the face's z, upside down
  });
}

/** Whether b is a + some constant everywhere (the same shape, at any depth). */
const sameShape = (a, b, tol = 1e-3) => a.every((v, k) => Math.abs(b[k] - v - (b[0] - a[0])) <= tol);

test('an inverted and mirrored stamp, pressed face down, leaves the print\'s own ground', () => {
  const ceil = core.stampCeilMm({ highMm: high, baseMm: 3 });
  const stamp = core.mirrorStl(core.terrainStl(core.stampHeights(ground, ceil), n, w), w);
  assert.ok(sameShape(ground, press(stamp)));
});

test('either transform alone leaves the wrong impression', () => {
  const ceil = core.stampCeilMm({ highMm: high, baseMm: 3 });
  // inverted only: the mountains come out east-west mirrored
  const unmirrored = core.terrainStl(core.stampHeights(ground, ceil), n, w);
  assert.ok(!sameShape(ground, press(unmirrored)));
  const flipped = ground.map((_, k) => { const i = k % n, j = (k - i) / n; return ground[j * n + (n - 1 - i)]; });
  assert.ok(sameShape(flipped, press(unmirrored)));
  // mirrored only: a negative, the peak a pit
  const negative = press(core.mirrorStl(core.terrainStl(ground, n, w), w));
  assert.ok(sameShape(ground.map((z) => -z), negative));
});

test('the stamp is baseMm thick under the highest ground and thickest under the lowest', () => {
  const ceil = core.stampCeilMm({ highMm: high, baseMm: 3 });
  const inv = core.stampHeights(ground, ceil);
  near(Math.min(...inv), 3, 1e-9);
  near(Math.max(...inv), high - Math.min(...ground) + 3, 1e-9);
  // raised features add to the ceiling, so a road on the peak cut in as a groove still leaves the base
  near(core.stampCeilMm({ highMm: high, baseMm: 3, raiseMm: 1.2 }), high + 4.2, 1e-9);
  near(core.stampCeilMm({ highMm: high, baseMm: 3, raiseMm: -1 }), high + 3, 1e-9);
});

test('mirrorTris keeps a closed mesh right side out, its volume unchanged', () => {
  const tris = stlTris(core.terrainStl(ground, n, w));
  const mirrored = core.mirrorTris(tris, w);
  near(volume(mirrored), volume(tris), 1e-3 * volume(tris));
  assert.ok(volume(mirrored) > 0);
  assert.deepEqual(mirrored[0], [w - tris[0][0], tris[0][1], tris[0][2]]);
  assert.deepEqual(mirrored[1], [w - tris[2][0], tris[2][1], tris[2][2]]);
});

test('stampRaiseMm is the most anything stands raised: roads only when fetched, no hole marks', () => {
  const set = {
    roadMm: { ...core.NO_ROADS, motorway: 1.6, secondary: -0.6 },
    tracks: [{ levelMm: 0.8 }, { levelMm: -2 }],
    marks: [{ marker: 'dot', levelMm: 1 }, { marker: Object.keys(core.MARKERS).find((k) => core.MARKERS[k].hole), levelMm: -5 }],
    shoreMm: 0.6, shoreRidge: false,
  };
  assert.equal(core.stampRaiseMm(set), 1);
  assert.equal(core.stampRaiseMm(set, { hasRoads: true }), 1.6);
  assert.equal(core.stampRaiseMm(set, { buildingMm: 7.5 }), 7.5);
  assert.equal(core.stampRaiseMm({ ...set, marks: [], tracks: [] }, { numbered: true }), core.MARK_NUMBER_MM);
  assert.equal(core.stampRaiseMm({ shoreMm: 2, shoreRidge: true }), 2);
  assert.equal(core.stampRaiseMm({}), 0);
});

test('raisedAsSunk turns each raised level into a sink as deep and leaves the rest out', () => {
  assert.deepEqual(core.raisedAsSunk({ motorway: 1.6, trunk: 0, secondary: -0.6 }), { motorway: -1.6, trunk: 0, secondary: 0 });
  assert.deepEqual(core.raisedAsSunk([2, -1, 0]), [-2, 0, 0]);
});

test('a raised road on a print is a groove as deep in its stamp', () => {
  const flat = new Array(n * n).fill(5);
  const ceil = core.stampCeilMm({ highMm: 5, baseMm: 3, raiseMm: 1 });
  const ways = [{ cls: 'motorway', line: [[2, 20], [38, 20]] }];
  const cut = core.carveRoads(core.stampHeights(flat, ceil), ways, n, { widthMm: w, mmPerMetre: 0.004, levels: core.raisedAsSunk({ ...core.NO_ROADS, motorway: 1 }) });
  const mid = 10 * n + 10;
  near(cut.mm[mid], 3, 1e-9); // the base left under the road
  near(cut.mm[0], 4, 1e-9); // the ground beside it
  assert.equal(cut.mask[mid], 1);
});

test('a raised mark and its number are pits in the stamp, sunk from the ground under them', () => {
  const flat = new Array(n * n).fill(4);
  const ring = [[16, 16], [24, 16], [24, 24], [16, 24]];
  const number = [[2, 2], [6, 2], [6, 6], [2, 6]];
  const cut = core.carveMarks(flat, [{ rings: [ring] }, { rings: [number] }], [...core.raisedAsSunk([2]), -core.MARK_NUMBER_MM], n, w);
  near(cut.mm[10 * n + 10], 2, 1e-9);
  near(cut.mm[(n - 1 - 2) * n + 2], 4 - core.MARK_NUMBER_MM, 1e-9);
  near(cut.mm[0], 4, 1e-9);
});

test('carveBuildings cuts each building into the stamp as a flat pit, its top upside down', () => {
  const ceil = 20;
  const inv = new Array(n * n).fill(ceil - 5); // the print's ground at 5 mm
  const building = { rings: [[[9, 9], [21, 9], [21, 21], [9, 21]]], heightM: 100, groundM: 0 };
  const cut = core.carveBuildings(inv, [building], n, { widthMm: w, toMm: () => 5, mmPerMetre: 0.02, exaggeration: 1.5, ceilMm: ceil });
  const inside = (n - 1 - 7) * n + 7; // (14, 14) mm
  near(cut.mm[inside], ceil - (5 + 3), 1e-9); // 100 m at 0.02 mm a metre, x 1.5
  near(cut.mm[0], 15, 1e-9);
  assert.equal(cut.mask.reduce((s, v) => s + v, 0), 36); // the 6 x 6 grid points inside, 10 to 20 mm
});

test('a stamp\'s label is laid down unmirrored, so the mirror after leaves it reading from the back', () => {
  const lines = ['PARK CITY'];
  const flat = new Array(101 * 101).fill(8);
  const print = core.bottomLabel(lines, flat, 101, 100);
  const stamp = core.bottomLabel(lines, flat, 101, 100, null, null, 0, null, true);
  assert.equal(stamp.w, print.w);
  assert.deepEqual(stamp.ink, core.mirrorInk(print).ink);
  // with a north arrow, the arrow leans the other way before the mirror
  const north = core.bottomLabel(lines, flat, 101, 100, null, 30, 0, null, true);
  const plain = core.bottomLabel(lines, flat, 101, 100, null, -30);
  assert.deepEqual(north.ink, core.mirrorInk(plain).ink);
});

test('a stamp is still one closed solid, label and all, after the mirror', () => {
  const ceil = core.stampCeilMm({ highMm: high, baseMm: 3 });
  const inv = core.stampHeights(ground, ceil);
  const label = core.bottomLabel(['A'], inv, n, w, null, null, 0, null, true);
  assert.ok(!label.why, label.why);
  const tris = stlTris(core.mirrorStl(core.terrainStl(inv, n, w, [], label), w));
  const edges = new Map();
  const key = (p) => p.map((v) => v.toFixed(3)).join(',');
  for (let t = 0; t < tris.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = key(tris[t + e]), b = key(tris[t + (e + 1) % 3]);
      edges.set(`${a}|${b}`, (edges.get(`${a}|${b}`) || 0) + 1);
    }
  }
  for (const [e, count] of edges) {
    const [a, b] = e.split('|');
    assert.equal(edges.get(`${b}|${a}`), count, `edge ${e} unmatched`);
  }
  assert.ok(volume(tris) > 0);
});

test('a print KML keeps Invert, and a file from before it is a print', () => {
  const set = { sideKm: 8, widthMm: 120, cells: 201, pitchMm: 0.6, exaggeration: 2, surface: 'terrain', densityScale: 'root', tallMm: 20, fixedDensity: 0, baseMm: 3, seaFloorM: 0, depthStretch: 2, shoreMm: 0, shoreRidge: false, label: true, labelText: '', balance: false, invert: true, infillPercent: 15, cornerMm: 0, shape: 'square', aspect: 2, bearing: 0, buildings: false, buildingDefaultM: 7, roadMm: core.NO_ROADS, landBridges: false, borderMm: core.NO_BORDERS, borderWidthMm: core.BORDER_WIDTHS, roadWidthMm: core.ROAD_WIDTHS, waterMm: core.NO_WATER, cols: 1, rows: 1, tracks: [], waters: [], bins: [], binClearMm: 0.4, marks: [] };
  const text = core.printKml({ centre: { name: 'Park City', lat: 40.6514, lon: -111.508 }, set });
  assert.match(text, /<Data name="stampInvert">.*<value>1<\/value>/);
  assert.deepEqual(core.parsePrintKml(text).set, set);
  const old = text.replace(/\s*<Data name="stampInvert">.*<\/Data>/, '');
  assert.equal(core.parsePrintKml(old).set.invert, false);
});

test('a track along a raised road is cut once, as deep as the deeper, not one groove on the other', () => {
  const flat = new Array(n * n).fill(5);
  const ceil = core.stampCeilMm({ highMm: 5, baseMm: 3, raiseMm: 1.2 });
  const base = core.stampHeights(flat, ceil); // 4.2 mm thick
  const line = [[2, 20], [38, 20]];
  const road = core.carveRoads(base, [{ cls: 'motorway', line }], n, { widthMm: w, mmPerMetre: 0.004, levels: core.raisedAsSunk({ ...core.NO_ROADS, motorway: 1.2 }) });
  const track = core.carveRoads(base, [{ cls: 'track', line, levelMm: -0.8, widthMm: core.TRACK_WIDTH_MM }], n, { widthMm: w, mmPerMetre: 0.004 });
  const mid = 10 * n + 10;
  near(core.lowestOf([base, road.mm, track.mm])[mid], 3, 1e-9); // the road's 1.2 mm, not 1.2 + 0.8
  // cut one after the other, as before, the track went on down from the road's floor
  const stacked = core.carveRoads(road.mm, [{ cls: 'track', line, levelMm: -0.8, widthMm: core.TRACK_WIDTH_MM }], n, { widthMm: w, mmPerMetre: 0.004 });
  near(stacked.mm[mid], 2.2, 1e-9);
  near(core.lowestOf([base, road.mm, track.mm])[0], 4.2, 1e-9);
});

test('a mark on a building is a pit as deep as the deeper of the two, measured from the uncut stamp', () => {
  const ceil = 20;
  const base = new Array(n * n).fill(ceil - 5);
  const ring = [[9, 9], [21, 9], [21, 21], [9, 21]];
  const built = core.carveBuildings(base, [{ rings: [ring], heightM: 100, groundM: 0 }], n, { widthMm: w, toMm: () => 5, mmPerMetre: 0.02, exaggeration: 1, ceilMm: ceil });
  const mark = core.carveMarks(base, [{ rings: [ring] }], core.raisedAsSunk([1]), n, w);
  const inside = (n - 1 - 7) * n + 7;
  near(core.lowestOf([base, built.mm, mark.mm])[inside], ceil - 7, 1e-9); // the building's 2 mm, not 2 + 1
});

test('stampSpan counts only the points a round or hex shape prints, and copes with a fine grid', () => {
  const grid = new Array(n * n).fill(5);
  grid[0] = 0.5; grid[n - 1] = 40; // the corners, outside a circle
  const outline = core.shapeOutline('circle', w);
  const { used } = core.shapeCells(outline.ring, n, w);
  assert.equal(used[0], 0);
  assert.deepEqual(core.stampSpan([grid], used), { thinMm: 5, thickMm: 5 });
  assert.deepEqual(core.stampSpan([grid]), { thinMm: 0.5, thickMm: 40 });
  const hex = core.shapeCells(core.shapeOutline('hexagon', w).ring, n, w).used;
  assert.deepEqual(core.stampSpan([grid, grid.map((z) => z + 1)], hex), { thinMm: 5, thickMm: 6 });
  // a spread over this many points throws RangeError in Math.min(...)
  const big = new Float64Array(2_000_000).fill(3);
  big[1_500_000] = 9;
  assert.deepEqual(core.stampSpan([big]), { thinMm: 3, thickMm: 9 });
});

test('raised water adds to the stamp\'s ceiling, OpenStreetMap\'s when fetched and your own always', () => {
  const set = { roadMm: core.NO_ROADS, waterMm: { lakes: 1.5, wide: -0.6, narrow: 0.4 }, waters: [{ levelMm: 2.5 }, { levelMm: -0.6 }], tracks: [], marks: [] };
  assert.equal(core.stampRaiseMm({ ...set, waters: [] }), 0);
  assert.equal(core.stampRaiseMm({ ...set, waters: [] }, { hasWater: true }), 1.5);
  assert.equal(core.stampRaiseMm(set), 2.5);
  // a lake raised on the highest ground still leaves the base under it in the stamp
  const ground = new Array(n * n).fill(5);
  const lake = new Uint8Array(n * n).fill(1);
  const raised = core.carveWater(ground, lake, n, -1.5);
  const ceil = core.stampCeilMm({ highMm: 5, baseMm: 3, raiseMm: core.stampRaiseMm(set, { hasWater: true }) });
  near(Math.min(...core.stampHeights(raised, ceil)), 4, 1e-9); // 3 mm base, plus the own water's extra 1 mm
});

test('a bin or hole mark left off a stamp says so, not that it is off the print', () => {
  const hole = { marker: Object.keys(core.MARKERS).find((k) => core.MARKERS[k].hole) };
  const dot = { marker: 'dot' };
  assert.equal(core.leftOutWhy({ invert: true }), 'stamp');
  assert.equal(core.leftOutWhy({ invert: true }, hole), 'stamp');
  assert.equal(core.leftOutWhy({ invert: true }, dot), 'outside'); // a raised mark still prints on a stamp
  assert.equal(core.leftOutWhy({ invert: false }), 'outside');
  assert.equal(core.leftOutWhy({ invert: false }, hole), 'outside');
});

test('stampCrossesWater needs a raised road or track and sunk water, OpenStreetMap\'s or your own', () => {
  const set = { roadMm: { ...core.NO_ROADS, motorway: 1.2 }, waterMm: { lakes: -0.6, wide: 0, narrow: 0 }, tracks: [], waters: [] };
  assert.equal(core.stampCrossesWater(set, { hasRoads: true, hasWater: true }), true);
  assert.equal(core.stampCrossesWater(set, { hasRoads: false, hasWater: true }), false);
  assert.equal(core.stampCrossesWater(set, { hasRoads: true, hasWater: false }), false);
  assert.equal(core.stampCrossesWater({ ...set, roadMm: { ...core.NO_ROADS, motorway: -1 } }, { hasRoads: true, hasWater: true }), false);
  // a raised track over your own sunk water
  assert.equal(core.stampCrossesWater({ ...set, roadMm: core.NO_ROADS, waterMm: core.NO_WATER, tracks: [{ levelMm: 0.8 }], waters: [{ levelMm: -0.6 }] }), true);
  assert.equal(core.stampCrossesWater({ ...set, tracks: [{ levelMm: 0.8 }], waters: [{ levelMm: 1 }] }), false);
});
