import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core.js';
import * as density from '../src/density.js';

// The population density surface: WorldPop's tiles read, softened, and turned into heights.

const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} not within ${tol} of ${b}`);
const PX = 256 * 256;

/** A tile as the service sends it: valueAt(px, py) people per km2, or null where it has no data. */
function reply(valueAt) {
  const buf = new ArrayBuffer(PX * 4 + PX / 8), view = new DataView(buf), mask = new Uint8Array(buf, PX * 4);
  for (let k = 0; k < PX; k++) {
    const v = valueAt(k % 256, Math.floor(k / 256));
    if (v == null) continue;
    view.setFloat32(k * 4, v, true);
    mask[k >> 3] |= 128 >> (k & 7);
  }
  return buf;
}
const tile = (valueAt) => density.parseDensityTile(reply(valueAt));

test('a tile url asks for its own box, year and grid', () => {
  const world = new URL(density.densityTileUrl(0, 0, 0));
  assert.deepEqual(world.searchParams.get('bbox').split(',').map((v) => Math.round(Number(v))), [-20037508, -20037508, 20037508, 20037508]);
  assert.equal(new Date(Number(world.searchParams.get('time'))).toISOString().slice(0, 10), '2020-01-01');
  // the north-west tile of zoom 1 is west of 0 and north of 0
  assert.deepEqual(new URL(density.densityTileUrl(1, 0, 0)).searchParams.get('bbox').split(',').map((v) => Math.round(Number(v))), [-20037508, 0, 0, 20037508]);
  assert.match(density.densityTileUrl(density.DENSITY_COARSE_ZOOM, 0, 0), /Density_1km/);
  assert.match(density.densityTileUrl(density.DENSITY_COARSE_ZOOM + 1, 0, 0), /Density_100m/);
});

test('parseDensityTile reads people row by row and water where the mask is off', () => {
  const t = tile((x, y) => (x === 9 ? null : x + y * 1000));
  assert.equal(t[0], 0);
  assert.equal(t[8], 8);
  assert.ok(Number.isNaN(t[9]));
  assert.equal(t[10], 10);
  assert.equal(t[2 * 256 + 7], 2007);
});

test('parseDensityTile takes a no-data value for water even where the mask is on', () => {
  const t = tile((x) => (x === 0 ? 3.4e38 : x === 1 ? -3.4e38 : 5));
  assert.ok(Number.isNaN(t[0]) && Number.isNaN(t[1]));
  assert.equal(t[2], 5);
});

test("parseDensityTile says what the service's error was", () => {
  const err = new TextEncoder().encode('{"error":{"code":500,"message":"busy"}}').buffer;
  assert.throws(() => density.parseDensityTile(err), /not a tile.*busy/);
  assert.throws(() => density.parseDensityTile(new ArrayBuffer(0)), /not a tile/);
});

/** Zoom 2's tiles 1/1 and 2/1, side by side at the prime meridian, from one valueAt in global pixels. */
const pair = (valueAt) => new Map([1, 2].map((x) => [`2/${x}/1`, tile((px, py) => valueAt(x * 256 + px, 256 + py))]));
const even = (r) => () => r;
const points = (list) => ({ xs: Float64Array.from(list, (p) => p[0]), ys: Float64Array.from(list, (p) => p[1]) });

test('densityGrid reads the middle of a pixel as itself, and halfway as the average', () => {
  const tiles = pair((x) => x);
  const [a, b, c] = density.densityGrid(tiles, points([[300.5, 300.5], [301, 300.5], [512, 300.5]]), 2, even(0));
  near(a, 300, 1e-3);
  near(b, 300.5, 1e-3);
  near(c, 511.5, 1e-3); // across the two tiles
});

test('softening keeps an even density even, on a coast too, and leaves the coast where it is', () => {
  const tiles = pair((x) => (x < 500 ? 4000 : null));
  const grid = density.densityGrid(tiles, points([[400.5, 380.5], [498.5, 380.5], [499.5, 380.5], [500.5, 380.5]]), 2, even(3));
  for (const d of grid.slice(0, 3)) near(d, 4000, 0.5);
  assert.ok(Number.isNaN(grid[3]));
});

test('softening spreads a lone crowded pixel without losing its people', () => {
  const tiles = pair((x, y) => (x === 400 && y === 400 ? 100000 : 0));
  const list = [];
  for (let y = 390; y <= 410; y++) for (let x = 390; x <= 410; x++) list.push([x + 0.5, y + 0.5]);
  const grid = density.densityGrid(tiles, points(list), 2, even(3));
  near(grid.reduce((s, v) => s + v, 0), 100000, 5);
  const top = Math.max(...grid);
  assert.equal(grid.indexOf(top), 10 * 21 + 10);
  assert.ok(top < 20000, `${top}`);
});

test('two pieces read their shared side alike, softened and across a tile edge', () => {
  const tiles = pair((x, y) => ((x * 7 + y * 13) % 50) * 100);
  const seam = [[511.7, 300.2], [511.7, 340.9]];
  const west = density.densityGrid(tiles, points([[420, 300], ...seam]), 2, even(4)), east = density.densityGrid(tiles, points([...seam, [600, 350]]), 2, even(4));
  near(west[1], east[0], 1e-2);
  near(west[2], east[1], 1e-2);
});

test('densityTiles adds the tiles softening reaches into', () => {
  const edge = points([[510, 300]]);
  assert.deepEqual(density.densityTiles(edge, 2, even(0)).map((t) => t.x), [1]);
  assert.deepEqual(density.densityTiles(edge, 2, even(3)).map((t) => t.x).sort(), [1, 2]);
});

test('softenPixels is the same width on the model at any size', () => {
  const at = (sideKm) => density.softenPixels({ sideKm, widthMm: 120 }, sideKm * 1000 / 240); // two pixels a mm
  near(at(20), 2 * density.DENSITY_SOFT_MM, 1e-9);
  near(at(4000), 2 * density.DENSITY_SOFT_MM, 1e-9);
});

test('densityShare: root doubles for four times the people, log steps up for ten times', () => {
  near(density.densityShare(40000, 40000, 'root') / density.densityShare(10000, 40000, 'root'), 2, 1e-9);
  const step = (d) => density.densityShare(d * 10, 100000, 'log') - density.densityShare(d, 100000, 'log');
  near(step(1000), step(10000), 1e-4);
  for (const scale of Object.keys(core.DENSITY_SCALES)) {
    assert.equal(density.densityShare(0, 5000, scale), 0);
    assert.equal(density.densityShare(5000, 5000, scale), 1);
  }
  assert.ok(density.densityShare(10, 30000, 'log') > density.densityShare(10, 30000, 'root'));
  assert.throws(() => density.densityShare(1, 1, 'cube'), /no density scale/);
});

test('a desert with a handful of people stays nearly flat', () => {
  assert.ok(density.densityShare(0.2, 0.2, 'root') < 0.05);
  assert.equal(density.densityShare(0, 0, 'root'), 0);
});

test('densitySpan skips water and the points a shape leaves out', () => {
  assert.deepEqual(density.densitySpan([[NaN, 5, 90], [2, 7, 8]]), { low: 2, high: 90, water: true });
  assert.deepEqual(density.densitySpan([[NaN, 5, 90]], [0, 1, 0]), { low: 5, high: 5, water: false });
  assert.deepEqual(density.densitySpan([[NaN, NaN]]), { low: 0, high: 0, water: true });
});

test('densityHeights prints at the size asked for: water, empty land, then the peak', () => {
  const set = { sideKm: 20, widthMm: 120, baseMm: 3, exaggeration: 1, densityScale: 'root', tallMm: 20 };
  const grid = [NaN, 0, 2500, 10000];
  const { heights, lowM } = density.densityHeights(grid, set, density.densitySpan([grid]));
  const { mm, reliefMm } = core.printHeights(heights, { ...set, lowM });
  const land = 3 + density.DENSITY_LAND_MM;
  [3, land, land + 10, land + 20].forEach((want, k) => near(mm[k], want, 1e-9));
  near(reliefMm, 20 + density.DENSITY_LAND_MM, 1e-9);
  // the sea rules read it as they read terrain
  assert.ok(heights[0] <= 0 && heights[1] > 0);
});

test('with no water the base goes under empty land', () => {
  const set = { sideKm: 20, widthMm: 120, baseMm: 3, exaggeration: 1, densityScale: 'log', tallMm: 10 };
  const grid = [0, 10000];
  const { heights, lowM } = density.densityHeights(grid, set, density.densitySpan([grid]));
  const { mm } = core.printHeights(heights, { ...set, lowM });
  near(mm[0], 3, 1e-9);
  near(mm[1], 13, 1e-9);
});

test('a population print closes, with a shoreline at its water', () => {
  const n = 30, set = { sideKm: 20, widthMm: 60, baseMm: 3, exaggeration: 1, densityScale: 'root', tallMm: 15 };
  const grid = Array.from({ length: n * n }, (_, k) => (k % n < 8 ? NaN : ((k * 37) % 101) * 200));
  const { heights, lowM } = density.densityHeights(grid, set, density.densitySpan([grid]));
  const stl = core.terrainStl(core.printHeights(heights, { ...set, lowM }).mm, n, set.widthMm);
  assert.ok(core.isClosed(core.readStl(stl).flatMap((t) => t.v)));
  const shore = core.shorePoints(heights, n);
  assert.equal(shore.reduce((s, v) => s + v, 0), n);
  assert.equal(shore[8], 1);
});

test('densityKey lists each power of ten under the peak, then the peak', () => {
  const key = density.densityKey({ densityScale: 'root', tallMm: 20 }, 40000);
  assert.deepEqual(key.map(([d]) => d), [10, 100, 1000, 10000, 40000]);
  near(key[3][1], 10, 1e-9);
  near(key[4][1], 20, 1e-9);
  const miles = density.densityKey({ densityScale: 'root', tallMm: 20 }, 40000, 2.589988).map(([d]) => Math.round(d * 2.589988));
  assert.deepEqual(miles, [10, 100, 1000, 10000, 103600]);
});

test('formatDensity keeps about three figures', () => {
  assert.deepEqual([0, 0.1234, 4.5, 1234, 48873.2].map(density.formatDensity), ['0', '0.12', '4.5', '1,230', '48,900']);
});

const centre = { name: 'Boston', lat: 42.36, lon: -71.06 };
const saved = { sideKm: 20, widthMm: 120, cells: 201, exaggeration: 1.5, baseMm: 3, surface: 'population', densityScale: 'log', tallMm: 30 };

test('a population print round-trips through its KML and credits WorldPop', () => {
  const people = { low: 0, high: 21234.5, water: true };
  const kml = core.printKml({ centre, set: saved, model: { zoom: 10, pixelM: 113, lowM: 0, highM: 5133, people, reliefMm: 30.8, triangles: 1 } });
  const { set } = core.parsePrintKml(kml);
  assert.equal(set.surface, 'population');
  assert.equal(set.densityScale, 'log');
  assert.equal(set.tallMm, 30);
  assert.equal(set.exaggeration, 1.5); // kept for the terrain
  assert.match(kml, /WorldPop.*CC BY 4\.0/);
  assert.match(kml, /name="highestDensity".*<value>21200</);
  assert.doesNotMatch(kml, /Mapzen|highestM"|metresPerMmVertical/);
});

test('a KML from before surfaces opens as terrain, and an unknown surface is refused', () => {
  const kml = core.printKml({ centre, set: { ...saved, surface: undefined } });
  assert.match(kml, /Mapzen/);
  const old = kml.replace(/\s*<Data name="surface">.*<\/Data>/, '');
  assert.equal(core.parsePrintKml(old).set.surface, 'terrain');
  assert.throws(() => core.parsePrintKml(core.printKml({ centre, set: { ...saved, surface: 'rainfall' } })), /surface "rainfall"/);
});

test("a population print's label says what its height is worth, not a stretch", () => {
  const { lines } = core.labelLines(centre, { ...saved, label: true, peakDensity: 21234 });
  assert.ok(lines.includes('30 MM: 21,000 PEOPLE/KM2'), lines.join('|'));
  assert.ok(!lines.some((l) => l.includes('VERTICAL')));
  assert.deepEqual(core.unprintable(lines.join(' ')), []);
});

test("a sparse print's label gives the height its peak really has", () => {
  const set = { ...saved, densityScale: 'root', tallMm: 20, label: true };
  const lineFor = (high) => core.labelLines(centre, { ...set, ...density.densityLabel(set, high) }).lines.find((l) => l.includes('PEOPLE'));
  assert.equal(lineFor(3), '3.5 MM: 3 PEOPLE/KM2');
  assert.equal(lineFor(21234), '20 MM: 21,000 PEOPLE/KM2');
  assert.equal(lineFor(0), '0 MM: 0 PEOPLE/KM2');
  // the same height the model gets
  const grid = [0, 3], { heights, lowM } = density.densityHeights(grid, { ...set, exaggeration: 1 }, density.densitySpan([grid]));
  const { mm } = core.printHeights(heights, { ...set, exaggeration: 1, lowM });
  near(mm[1] - mm[0], density.densityLabel(set, 3).peakMm, 1e-9);
});

test('softening is as wide on the model at 60 degrees as at the equator', () => {
  const set = { sideKm: 8000, widthMm: 120 }, z = 4;
  const row = (lat) => core.lonLatToTile(0, lat, z).y * 256;
  const radius = density.softenRadius(set, core.pixelMetres(0, z), z, true);
  const onModel = (lat) => (radius(row(lat)) * core.pixelMetres(lat, z) * set.widthMm) / (set.sideKm * 1000);
  near(onModel(0), density.DENSITY_SOFT_MM, 1e-6);
  near(onModel(60), density.DENSITY_SOFT_MM, 1e-6);
  near(radius(row(60)) / radius(row(0)), 2, 1e-6);
  // so equal small cities come out equally high, where one radius made the northern one a needle
  const city = (lat, soften = radius) => {
    const y0 = Math.floor(row(lat)), ty = Math.floor(y0 / 256), half = 60000 / core.pixelMetres(lat, z);
    const tiles = new Map();
    for (const y of [ty - 1, ty, ty + 1]) for (const x of [7, 8]) tiles.set(`${z}/${x}/${y}`, tile((px, py) => (Math.hypot(x * 256 + px - 2100, y * 256 + py - y0) <= half ? 5000 : 0)));
    return density.densityGrid(tiles, points([[2100.5, y0 + 0.5]]), z, soften)[0];
  };
  near(city(60) / city(0), 1, 0.03);
  assert.ok(city(60, even(radius(row(0)))) / city(0) > 1.2);
  // an unprojected print keeps one radius
  const flat = density.softenRadius({ sideKm: 400, widthMm: 120 }, 1000, 7, false);
  assert.equal(flat(3000), flat(9000));
});

// ---------- holes in the 100 m grid ----------

const HZ = density.HOLE_ZOOM;
/** Both grids round tile 9/100/90 (8/50/45) at zoom 8 and at zoom 9, from what each has at a zoom-8 pixel. */
function grids(fineAt, coarseAt) {
  const at = (z, x, y, has) => tile((px, py) => has(((x * 256 + px + 0.5) / 2 ** (z - HZ)) - 0.5, ((y * 256 + py + 0.5) / 2 ** (z - HZ)) - 0.5));
  const read = (t) => {
    const near8 = (has) => new Map(density.holeTiles(t).map((h) => [`${h.z}/${h.x}/${h.y}`, at(h.z, h.x, h.y, has)]));
    const weights = density.holeWeights(t, near8(fineAt), near8(coarseAt));
    const fine = at(t.z, t.x, t.y, fineAt);
    return weights ? density.fillHoles(fine, at(t.z, t.x, t.y, coarseAt), weights) : fine;
  };
  return { read };
}
const X = 50 * 256, Y = 45 * 256;

test('holeTiles lists the zoom-8 tile a tile is in, and the neighbors its margin reaches', () => {
  assert.deepEqual(density.holeTiles({ z: 11, x: 50 * 8 + 4, y: 45 * 8 + 4 }), [{ z: 8, x: 50, y: 45 }]);
  assert.equal(density.holeTiles({ z: 11, x: 50 * 8, y: 45 * 8 }).length, 4);
  // round the date line, and not off the top
  assert.deepEqual([...new Set(density.holeTiles({ z: 8, x: 0, y: 0 }).map((t) => t.x))].sort((a, b) => a - b), [0, 1, 255]);
  assert.ok(density.holeTiles({ z: 8, x: 0, y: 0 }).every((t) => t.y >= 0));
});

test('a tile all in a hole of the 100 m grid is the 1 km grid, its lakes still water', () => {
  const { read } = grids(() => null, (x) => (x > X + 40 && x < X + 50 ? null : 700));
  const t = read({ z: 9, x: 100, y: 90 });
  assert.equal(t[0], 700);
  assert.ok(Number.isNaN(t[90])); // 45 zoom-8 pixels in
  assert.equal(t[65535], 700);
});

test('water the 1 km grid covers beside 100 m land stays water', () => {
  // a river 3 zoom-8 pixels wide, and a coast the 1 km cells spill 3 pixels over
  const river = (x) => x > X + 30 && x < X + 34, sea = (x) => x > X + 80;
  const { read } = grids((x) => (river(x) || sea(x) ? null : 2000), (x) => (x > X + 83 ? null : 1900));
  const t = read({ z: 9, x: 100, y: 90 });
  assert.ok(Number.isNaN(t[64]) && Number.isNaN(t[165]) && Number.isNaN(t[200]));
  assert.equal(t[20], 2000);
});

test("a hole's straight edge neither shows a gap nor steps", () => {
  const edge = X + 60; // the 100 m grid ends here, reading 1,000 where the 1 km grid reads 600
  const { read } = grids((x) => (x < edge ? 1000 : null), () => 600);
  const row = [...read({ z: 9, x: 100, y: 90 }).slice(256 * 128, 256 * 129)];
  assert.ok(row.every((v) => v >= 600 - 1e-3 && v <= 1000 + 1e-3), 'no water, nothing outside the two');
  assert.equal(row[0], 1000);
  near(row[255], 600, 1e-3);
  for (let k = 1; k < 256; k++) assert.ok(Math.abs(row[k] - row[k - 1]) <= 60, `a step of ${row[k] - row[k - 1]} at ${k}`);
});

test('neighboring tiles agree where a hole crosses their edge', () => {
  // a hole's corner just short of the edge between tiles 100 and 101 (zoom-8 pixel X + 128)
  const { read } = grids((x, y) => (x > X + 126 && y > Y + 60 ? null : 1000), () => 600);
  const west = read({ z: 9, x: 100, y: 90 }), east = read({ z: 9, x: 101, y: 90 });
  for (let y = 0; y < 256; y++) assert.ok(Math.abs(west[y * 256 + 255] - east[y * 256]) <= 60, `${west[y * 256 + 255]} beside ${east[y * 256]} at ${y}`);
});

test('a sunk river follows the density surface, and never trenches a city', () => {
  const n = 41, widthMm = 20;
  const mm = Array.from({ length: n * n }, (_, k) => (k % n < 20 ? 3.8 : 23));
  const river = [[0, 10, 0], [20, 10, 0]], at = (i) => 20 * n + i;
  const cut = (local, depthMm = 0.6) => core.carveRivers(mm, [river], n, { widthMm, mmPerMetre: 0.001, depthMm, local }).mm;
  const out = cut(true);
  near(out[at(5)], 3.2, 1e-9);
  near(out[at(30)], 22.4, 1e-9);
  near(cut(true, -0.6)[at(30)], 23.6, 1e-9); // raised, it stands over the city and not under it
  near(cut(false)[at(30)], 3.2, 1e-9); // terrain still only steps down
});

test('a population KML says the terrain stretches are not used', () => {
  const kml = core.printKml({ centre, set: saved });
  assert.match(kml, /Height stretch \(x, for terrain, not used here\)/);
  assert.match(core.printKml({ centre, set: { ...saved, surface: 'terrain' } }), /Height stretch \(x\)/);
});

// ---------- a fixed scale ----------

const fixed = { sideKm: 20, widthMm: 120, baseMm: 3, exaggeration: 1, densityScale: 'root', tallMm: 20, fixedDensity: 5000 };

test('a fixed scale stands its number of people 10 mm up, the rest by the density scale', () => {
  const root = (d) => density.densityMm(d, fixed, 123), log = (d) => density.densityMm(d, { ...fixed, densityScale: 'log' }, 123);
  near(root(5000), core.DENSITY_FIXED_MM, 1e-9);
  near(root(20000), 20, 1e-9);
  near(root(1250), 5, 1e-9);
  near(log(5000), core.DENSITY_FIXED_MM, 1e-9);
  near(log(50000) - log(5000), log(5000) - log(500), 0.01);
  assert.equal(root(0), 0);
  near(root(500000), 100, 1e-9); // told on screen, never capped
});

test('the first fixed scale prints a metropolis, a city and a small town at sensible heights', () => {
  for (const densityScale of Object.keys(core.DENSITY_SCALES)) {
    const [stowe, miami, manhattan] = [430, 20000, 72000].map((d) => density.densityMm(d, { densityScale, fixedDensity: core.DENSITY_FIXED_FIRST }, d));
    assert.ok(stowe < miami && miami < manhattan);
    for (const mm of [stowe, miami, manhattan]) assert.equal(density.fixedHeightNote(mm), null, `${densityScale} ${mm}`);
  }
  assert.ok(core.DENSITY_FIXED.includes(core.DENSITY_FIXED_FIRST));
});

test('fixedHeightNote tells a nearly flat print and a very tall one', () => {
  assert.deepEqual([0, 1.9, 2, 60, 60.1].map(density.fixedHeightNote), ['flat', 'flat', null, null, 'tall']);
});

/** One place on a print made as app.js makes it, from the same made-up city: { over: mm over empty land there, land: mm of empty land over the bed }. */
function printed(change) {
  const set = { ...fixed, pitchMm: 0.6, ...change }, centre = { lat: change.lat ?? 40, lon: -100 };
  set.cells = core.gridCells(set.widthMm, set.pitchMm);
  const { frame } = core.piecePlan(centre, set).pieces[0], z = density.densityZoom(centre, set, [frame]);
  const pixels = core.gridPixels(frame, set.cells, z, set.widthMm), radius = density.softenRadius(set, core.pixelMetres(centre.lat, z), z, false);
  // a downtown 300 m across in a town 2 km across, both about the centre, and nobody else but for what sits in the corner
  const mid = core.lonLatToTile(centre.lon, centre.lat, z), px = core.pixelMetres(centre.lat, z), tiles = new Map();
  for (const t of density.densityTiles(pixels, z, radius)) {
    tiles.set(`${z}/${t.x}/${t.y}`, tile((x, y) => {
      const m = Math.hypot((t.x - mid.x) * 256 + x + 0.5, (t.y - mid.y) * 256 + y + 0.5) * px;
      return m < 150 ? 90000 : m < 1000 ? 8000 : 0;
    }));
  }
  const grid = density.densityGrid(tiles, pixels, z, radius);
  if (set.rival) grid[0] = set.rival;
  if (set.water) grid[1] = NaN;
  const { heights, lowM } = density.densityHeights(grid, set, density.densitySpan([grid]));
  const { mm, toMm } = core.printHeights(heights, { ...set, exaggeration: 1, lowM });
  const land = toMm(density.DENSITY_LAND_MM * (set.sideKm * 1000) / set.widthMm);
  assert.equal(set.cells % 2, 1, 'an odd grid has a point right at the centre');
  return { over: mm[(set.cells ** 2 - 1) / 2] - land, land };
}

test('on a fixed scale one place stands as high on every print of it', () => {
  const same = printed({});
  assert.ok(same.over > 10, `${same.over}`);
  for (const change of [
    { sideKm: 5 }, { sideKm: 10 }, { sideKm: 40 }, { widthMm: 80, pitchMm: 1 }, { widthMm: 250, pitchMm: 1 }, { sideKm: 5, widthMm: 250, pitchMm: 1 }, // size
    { pitchMm: 1 }, { pitchMm: 0.4 }, { pitchMm: 1, widthMm: 40, sideKm: 10 }, // detail
    { baseMm: 1 }, { baseMm: 10 }, { exaggeration: 6 }, { tallMm: 40 }, // settings that must not matter
    { rival: 400000 }, { water: true }, // what else is on the print
  ]) {
    const p = printed(change);
    assert.ok(Math.abs(p.over - same.over) < 0.01, `${JSON.stringify(change)}: ${p.over} mm, not ${same.over}`);
    near(p.land, (change.baseMm ?? 3) + density.DENSITY_LAND_MM, 1e-9);
  }
});

test('fitted prints of one place do not compare, which is what the fixed scale is for', () => {
  const same = printed({ fixedDensity: 0 });
  assert.ok(Math.abs(printed({ fixedDensity: 0, rival: 400000 }).over - same.over) > 5);
});

test('a fixed scale averages over the same ground until that is too fine to print', () => {
  const at = (sideKm, widthMm = 120, fixedDensity = 5000) => density.softenMetres({ sideKm, widthMm, fixedDensity });
  assert.deepEqual([at(1), at(20), at(20, 250), at(50)], [500, 500, 500, 500]);
  near(at(100), 1000, 1e-9);
  near(at(20, 120, 0), 200, 1e-9);
});

test('a fixed scale reads one zoom whatever the size and detail, and a fitted one as before', () => {
  const centre = { lat: 40.76, lon: -73.98 }, at = (set) => density.densityZoom(centre, { widthMm: 120, fixedDensity: 5000, ...set }, []);
  assert.deepEqual([at({ sideKm: 2, cells: 301 }), at({ sideKm: 20, cells: 41 }), at({ sideKm: 50, cells: 626, widthMm: 250 })], [11, 11, 11]);
  for (const sideKm of [5, 50, 400]) for (const cells of [41, 201]) {
    assert.equal(at({ sideKm, cells, fixedDensity: 0 }), Math.min(core.printZoom(centre, sideKm, cells), density.DENSITY_ZOOM_MAX));
  }
});

test('a fixed scale round-trips through the KML, and a file without one fits the print', () => {
  const kml = core.printKml({ centre, set: { ...saved, fixedDensity: 2000 } });
  assert.equal(core.parsePrintKml(kml).set.fixedDensity, 2000);
  assert.equal(core.parsePrintKml(kml).set.tallMm, 30); // kept for going back to a fitted print
  assert.equal(core.parsePrintKml(core.printKml({ centre, set: saved })).set.fixedDensity, 0);
  assert.equal(core.parsePrintKml(kml.replace(/\s*<Data name="densityFixed">.*<\/Data>/, '')).set.fixedDensity, 0);
  assert.throws(() => core.parsePrintKml(kml.replace('<value>2000</value>', '<value>-5</value>')), /densityFixed/);
});

test("a fixed scale's label is the same on every print, and its key gives real heights", () => {
  const set = { ...saved, ...fixed, label: true };
  const lineFor = (high) => core.labelLines(centre, { ...set, ...density.densityLabel(set, high) }).lines.find((l) => l.includes('PEOPLE'));
  assert.equal(lineFor(400), '10 MM: 5,000 PEOPLE/KM2');
  const { lines } = core.labelLines(centre, set);
  assert.equal(lines[lines.indexOf(lineFor(400)) + 1], 'ROOT SCALE');
  assert.equal(lineFor(70000), lineFor(400));
  assert.deepEqual(core.unprintable(lineFor(400)), []);
  const key = density.densityKey(set, 20000);
  assert.deepEqual(key.map(([d]) => d), [10, 100, 1000, 10000, 20000]);
  near(key.at(-1)[1], 20, 1e-9);
});

test('a place at another latitude stands as high at any size, though the zoom may differ', () => {
  const same = printed({ lat: 52 });
  near(same.over, printed({}).over, 0.5); // the same city, at 40 degrees
  for (const change of [{ sideKm: 5 }, { sideKm: 40 }, { pitchMm: 1 }, { widthMm: 250, pitchMm: 1 }]) near(printed({ lat: 52, ...change }).over, same.over, 0.3);
});

test("a fixed scale's label fits wherever a fitted one does, 80 mm models too", () => {
  const n = 81, thick = new Array(n * n).fill(10);
  for (const widthMm of [80, 120]) for (const shape of ['square', 'circle']) for (const densityScale of ['root', 'log']) for (const fixedDensity of [0, ...core.DENSITY_FIXED]) {
    const set = { ...fixed, widthMm, shape, densityScale, fixedDensity, label: true };
    const { lines, wrap } = core.labelLines(centre, { ...set, ...density.densityLabel(set, 20000) });
    const label = core.bottomLabel(lines, thick, n, widthMm, shape === 'square' ? null : core.shapeOutline(shape, widthMm, set), 0, wrap);
    assert.equal(label.why, undefined, `${shape} ${widthMm} mm ${fixedDensity}: ${label.why}`);
  }
});

test('past its limit a fixed scale reads about the zoom a fitted print does, whatever the detail', () => {
  const at = (set) => density.densityZoom({ lat: 40, lon: -100 }, { sideKm: 500, widthMm: 250, fixedDensity: 5000, ...set }, []);
  assert.equal(at({ cells: 417 }), at({ cells: 417, fixedDensity: 0 }));
  assert.equal(at({ cells: 251 }), at({ cells: 626 }));
  near(density.DENSITY_FIXED_M_PER_MM * 120, 50000, 1e-6);
});

test('advice on a fixed height never asks for a number the menu lacks', () => {
  const advice = (fixedDensity, high) => density.fixedHeightAdvice({ densityScale: 'root', fixedDensity }, high);
  assert.match(advice(5000, 100), /nearly flat: a smaller number/);
  assert.match(advice(1000, 30), /nearly flat, and no smaller number/);
  assert.match(advice(5000, 0), /Nobody lives here/);
  assert.match(advice(1000, 70000), /nothing is cut off: a larger number/);
  assert.match(advice(20000, 1e6), /nothing is cut off\.$/);
  assert.equal(advice(5000, 20000), '');
});

test("a fixed print's KML says its base goes under the water's level", () => {
  assert.match(core.printKml({ centre, set: { ...saved, fixedDensity: 5000 } }), /Base under the level water lies at/);
  for (const set of [saved, { ...saved, surface: 'terrain', fixedDensity: 5000 }]) assert.match(core.printKml({ centre, set }), /Base under the lowest point/);
});
