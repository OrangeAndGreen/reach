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
const points = (list) => ({ xs: Float64Array.from(list, (p) => p[0]), ys: Float64Array.from(list, (p) => p[1]) });

test('densityGrid reads the middle of a pixel as itself, and halfway as the average', () => {
  const tiles = pair((x) => x);
  const [a, b, c] = density.densityGrid(tiles, points([[300.5, 300.5], [301, 300.5], [512, 300.5]]), 2, 0);
  near(a, 300, 1e-3);
  near(b, 300.5, 1e-3);
  near(c, 511.5, 1e-3); // across the two tiles
});

test('softening keeps an even density even, on a coast too, and leaves the coast where it is', () => {
  const tiles = pair((x) => (x < 500 ? 4000 : null));
  const grid = density.densityGrid(tiles, points([[400.5, 380.5], [498.5, 380.5], [499.5, 380.5], [500.5, 380.5]]), 2, 3);
  for (const d of grid.slice(0, 3)) near(d, 4000, 0.5);
  assert.ok(Number.isNaN(grid[3]));
});

test('softening spreads a lone crowded pixel without losing its people', () => {
  const tiles = pair((x, y) => (x === 400 && y === 400 ? 100000 : 0));
  const list = [];
  for (let y = 390; y <= 410; y++) for (let x = 390; x <= 410; x++) list.push([x + 0.5, y + 0.5]);
  const grid = density.densityGrid(tiles, points(list), 2, 3);
  near(grid.reduce((s, v) => s + v, 0), 100000, 5);
  const top = Math.max(...grid);
  assert.equal(grid.indexOf(top), 10 * 21 + 10);
  assert.ok(top < 20000, `${top}`);
});

test('two pieces read their shared side alike, softened and across a tile edge', () => {
  const tiles = pair((x, y) => ((x * 7 + y * 13) % 50) * 100);
  const seam = [[511.7, 300.2], [511.7, 340.9]];
  const west = density.densityGrid(tiles, points([[420, 300], ...seam]), 2, 4), east = density.densityGrid(tiles, points([...seam, [600, 350]]), 2, 4);
  near(west[1], east[0], 1e-2);
  near(west[2], east[1], 1e-2);
});

test('densityTiles adds the tiles softening reaches into', () => {
  const edge = points([[510, 300]]);
  assert.deepEqual(density.densityTiles(edge, 2, 0).map((t) => t.x), [1]);
  assert.deepEqual(density.densityTiles(edge, 2, 3).map((t) => t.x).sort(), [1, 2]);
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
