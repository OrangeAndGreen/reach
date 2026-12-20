import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as core from '../src/core.js';

// Prints past FLAT_MAX_KM, laid out on Lambert azimuthal equal-area about their
// centre, and the ones under it, which must come out as they always have.

const near = (a, b, tol, what = '') => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} is not within ${tol} of ${b}`);
const RAD = Math.PI / 180;
const africa = core.PRINT_CANDIDATES.africa, us = core.PRINT_CANDIDATES.unitedstates;
/** a and b the same longitude, whole turns apart or not */
const nearLon = (a, b, tol, what) => near(((((a - b) % 360) + 540) % 360) - 180, 0, tol, what);

// ---------- under the threshold ----------

test('a print up to 500 km across is laid out even in degrees, to the last digit', () => {
  for (const [lat, lon] of [[44.27, -71.3], [-16.85, 179.9], [0, 0], [70, 20]]) {
    for (const sideKm of [0.05, 20, 160, 500]) {
      for (const bearing of [0, 29, -90]) {
        const f = core.printFrame({ lat, lon }, sideKm, 120, bearing);
        assert.equal(f.projected, undefined);
        // the layout as it was before there was a projection
        const deg = core.kmPerDegree(lat), s = Math.sin(bearing * RAD), c = Math.cos(bearing * RAD), kmPerMm = sideKm / 120;
        for (const [x, y] of [[0, 0], [120, 0], [33.3, 101], [60, 60]]) {
          const u = (x - 60) * kmPerMm, v = (y - 60) * kmPerMm;
          assert.deepEqual(f.toLonLat(x, y), { lon: lon + (u * c + v * s) / deg.lon, lat: lat + (v * c - u * s) / deg.lat });
        }
      }
    }
  }
  assert.equal(core.isProjected(500), false);
  assert.equal(core.isProjected(501), true);
});

/** Made-up ground: tiles of hills over any place, the same every time. */
const madeTiles = (list) => new Map(list.map(({ x, y, z }) => [`${z}/${x}/${y}`, Float32Array.from({ length: 65536 }, (_, k) =>
  900 * Math.sin((x * 256 + (k % 256)) / 37) * Math.cos((y * 256 + Math.floor(k / 256)) / 23) + 300)]));

test('prints up to 500 km come out byte for byte as before the projection', () => {
  const made = (centre, sideKm, bearing, cols) => {
    const n = 101, widthMm = 120, plan = core.piecePlan(centre, { sideKm, widthMm, bearing, cols, rows: 1 });
    const z = core.printZoom(centre, plan.pieceKm, n, undefined, plan.pieces.map((p) => p.frame));
    const hash = createHash('sha256');
    for (const { frame } of plan.pieces) {
      const px = core.gridPixels(frame, n, z, widthMm), at = core.pixelSampler(madeTiles(core.pixelTiles(px, z)), z);
      const heights = Array.from(px.xs, (x, k) => at(x, px.ys[k]));
      const { mm } = core.printHeights(heights, { sideKm: plan.pieceKm, widthMm, exaggeration: 3 });
      hash.update(new Uint8Array(core.terrainStl(mm, n, widthMm, [], null, 5)));
    }
    return hash.digest('hex').slice(0, 16);
  };
  // from the code on master before the projection (869d945), its own grid loop and sampler
  assert.deepEqual([
    made({ lat: 44.2706, lon: -71.3033 }, 20, 0, 1),
    made({ lat: 46.5, lon: 8.1 }, 500, 29, 1),
    made({ lat: -16.85, lon: 179.95 }, 160, 0, 2),
  ], ['dd4b98c61fbdabfb', 'f41761e643b02e18', '6c24bd781d9c5a22']);
});

// ---------- the projection ----------

test('the projection puts its centre at 0, 0 and takes it back', () => {
  for (const c of [{ lat: 39, lon: -96.3 }, { lat: 0, lon: 180 }, { lat: -85, lon: 10 }, { lat: 90, lon: 0 }]) {
    const p = core.laea(c), [e, n] = p.toKm(c.lon, c.lat);
    near(e, 0, 1e-6); near(n, 0, 1e-6);
    assert.deepEqual(p.toLonLat(0, 0), { lon: c.lon, lat: c.lat });
  }
});

test('distances along the axes are the chord from the centre, and near it the ground distance', () => {
  const c = { lat: 1.2, lon: 17 }, p = core.laea(c);
  for (const deg of [1, 10, 36, 90]) {
    const chord = 2 * core.EARTH_KM * Math.sin((deg / 2) * RAD);
    const [e, n] = p.toKm(c.lon, c.lat + deg > 90 ? 90 : c.lat + deg);
    near(e, 0, 1e-6, 'due north stays on the axis');
    if (c.lat + deg <= 90) near(n, chord, 1e-6, `${deg} degrees north`);
    // due east of a centre on the equator
    const [x, y] = core.laea({ lat: 0, lon: 170 }).toKm(170 + deg, 0);
    near(x, chord, 1e-6, `${deg} degrees east`); near(y, 0, 1e-6);
  }
  near(p.toKm(c.lon, c.lat + 1)[1], core.haversineKm(c, { lat: c.lat + 1, lon: c.lon }), 0.01);
});

test('any bearing from the centre is kept, at the chord of its distance', () => {
  const c = { lat: 39, lon: -96.3 }, p = core.laea(c);
  for (const [lon, lat] of [[-124.7, 48.4], [-80.1, 25.8], [-67, 44.9], [10, 50]]) {
    const [e, n] = p.toKm(lon, lat), km = core.haversineKm(c, { lon, lat });
    near(Math.hypot(e, n), 2 * core.EARTH_KM * Math.sin(km / core.EARTH_KM / 2), 1e-6);
    const d = (lon - c.lon) * RAD;
    const bearing = Math.atan2(Math.sin(d) * Math.cos(lat * RAD), Math.cos(c.lat * RAD) * Math.sin(lat * RAD) - Math.sin(c.lat * RAD) * Math.cos(lat * RAD) * Math.cos(d));
    near(Math.atan2(e, n), bearing, 1e-9);
  }
});

test('the projection keeps areas true far from its centre', () => {
  const p = core.laea({ lat: 1.2, lon: 17 });
  for (const [lon, lat] of [[17, 1], [50, 35], [-40, -30], [90, 60]]) {
    const h = 0.01, pt = (a, b) => p.toKm(lon + a * h, lat + b * h);
    const [w, e, s, n] = [pt(-1, 0), pt(1, 0), pt(0, -1), pt(0, 1)];
    const area = ((e[0] - w[0]) * (n[1] - s[1]) - (e[1] - w[1]) * (n[0] - s[0])) / 4;
    near(area / ((core.EARTH_KM * h * RAD) ** 2 * Math.cos(lat * RAD)), 1, 1e-5, `${lon}, ${lat}`);
  }
});

test('a projected print goes to lon/lat and back, over the antimeridian and a pole too', () => {
  for (const [centre, sideKm] of [[us, 4800], [africa, 8200], [{ lat: -15, lon: 178 }, 10000], [{ lat: 80, lon: -40 }, 6000], [{ lat: -85, lon: 0 }, 10000]]) {
    for (const bearing of [0, 33]) {
      const f = core.printFrame(centre, sideKm, 120, bearing);
      assert.equal(f.projected, true);
      for (let x = 0; x <= 120; x += 15) {
        for (let y = 0; y <= 120; y += 15) {
          const p = f.toLonLat(x, y);
          assert.ok(Math.abs(p.lat) <= 90 && Math.abs(p.lon - centre.lon) <= 180);
          for (const lon of [p.lon, p.lon - 360]) {
            const [bx, by] = f.toMm(lon, p.lat);
            near(bx, x, 1e-6); near(by, y, 1e-6);
          }
        }
      }
    }
  }
});

test('past the rim and opposite the centre the projection stays finite', () => {
  const p = core.laea({ lat: 10, lon: 20 });
  for (const v of p.toKm(-160, -10)) assert.ok(Number.isFinite(v));
  const far = p.toLonLat(2e4, 2e4);
  near(far.lat, -10, 1e-6); nearLon(far.lon, -160, 1e-6);
});

test('the two continents fit on their prints, and their frames agree just past the threshold', () => {
  const on = (c, pts) => {
    const f = core.printFrame(c, c.sideKm, 120);
    for (const [name, lon, lat] of pts) {
      const [x, y] = f.toMm(lon, lat);
      assert.ok(x > 1 && x < 119 && y > 1 && y < 119, `${name} at ${x.toFixed(1)}, ${y.toFixed(1)}`);
    }
  };
  on(us, [['Cape Flattery', -124.73, 48.38], ['Cape Mendocino', -124.41, 40.44], ['Quoddy Head', -66.95, 44.82], ['Key West', -81.8, 24.55], ['Northwest Angle', -95.15, 49.38]]);
  on(africa, [['Cape Agulhas', 20, -34.83], ['Ras ben Sakka', 9.74, 37.35], ['Dakar', -17.53, 14.74], ['Ras Hafun', 51.41, 10.43], ['Cape Town', 18.4, -34.2]]);
  // the two layouts differ by under 2% of the print at 500 km, so nothing jumps much as a size crosses it
  const c = { lat: 40, lon: 0 }, flat = core.printFrame(c, 500, 120, 0, false), bent = core.printFrame(c, 500, 120, 0, true);
  const p = flat.toLonLat(120, 120), [x, y] = bent.toMm(p.lon, p.lat);
  near(x, 120, 2.5); near(y, 120, 2.5);
});

test('a projected print has no skew to warn of', () => {
  assert.ok(core.edgeSkew({ lat: 45, lon: 0 }, 500) > 0.07);
  assert.equal(core.edgeSkew({ lat: 45, lon: 0 }, 501), 0);
});

// ---------- its box, its outline, its tiles ----------

test('the box of a projected print holds its curved edges, and every longitude over a pole', () => {
  const f = core.printFrame(us, 4800, 120), b = f.bounds;
  const top = f.toLonLat(60, 120), corner = f.toLonLat(0, 120);
  assert.ok(top.lat > corner.lat + 3, 'the top edge bows north in the middle');
  near(b.north, top.lat, 0.01);
  for (let k = 0; k <= 120; k += 10) for (const p of [f.toLonLat(k, 0), f.toLonLat(0, k), f.toLonLat(120, k), f.toLonLat(k, 120)]) {
    assert.ok(p.lon >= b.west - 0.05 && p.lon <= b.east + 0.05 && p.lat >= b.south - 0.05 && p.lat <= b.north + 0.05);
  }
  const polar = core.printFrame({ lat: 80, lon: 10 }, 4000, 120).bounds;
  assert.deepEqual([polar.north, polar.west, polar.east], [90, -170, 190]);
});

test('an outline is drawn along its curve and never jumps round the world', () => {
  const square = [[0, 0], [120, 0], [120, 120], [0, 120]];
  assert.equal(core.ringLonLat(core.printFrame(us, 500, 120), square).length, 4);
  for (const c of [us, { lat: 0, lon: 179 }, { lat: 75, lon: 100 }, { lat: -80, lon: -100 }]) {
    const ring = core.ringLonLat(core.printFrame(c, 6000, 120, 20), square);
    assert.ok(ring.length >= 4 * 48);
    const overPole = Math.abs(c.lat) > 70;
    // the last three points of a ring round a pole run out to the map's edge and back
    const line = overPole ? ring.slice(0, -2) : ring;
    line.forEach((p, k) => { if (k) assert.ok(Math.abs(p.lon - line[k - 1].lon) <= 90, `${c.lat}: ${line[k - 1].lon} to ${p.lon}`); });
    if (overPole) near(Math.abs(line.at(-1).lon - line[0].lon), 360, 1e-9);
    else assert.ok(Math.abs(ring.at(-1).lon - ring[0].lon) < 90);
  }
});

test('a line across the model bends on the map as the projection does', () => {
  const f = core.printFrame(africa, 8200, 120);
  const line = core.lineLonLat(f, [0, 110], [120, 110]);
  assert.equal(line.length, 49);
  assert.ok(line[24].lat > line[0].lat + 1);
  assert.equal(core.lineLonLat(core.printFrame(africa, 20, 120), [0, 110], [120, 110]).length, 2);
});

test('pieces of a projected set share their ground along a seam', () => {
  const { pieces } = core.piecePlan(africa, { sideKm: 8200, widthMm: 120, cols: 2, rows: 2, bearing: 12 });
  assert.ok(pieces.every((p) => p.frame.projected)); // though each is under the threshold times two
  for (let k = 0; k <= 120; k += 20) {
    const a = pieces[0].frame.toLonLat(120, k), b = pieces[1].frame.toLonLat(0, k);
    near(a.lon, b.lon, 1e-9); near(a.lat, b.lat, 1e-9);
  }
  // a set past the threshold stays projected when its pieces are under it
  assert.ok(core.piecePlan(us, { sideKm: 900, widthMm: 120, cols: 3, rows: 1 }).pieces.every((p) => p.frame.projected));
});

test('a continent reads a few dozen tiles at most, from a zoom that suits its grid', () => {
  for (const c of [us, africa, { lat: 0, lon: 180, sideKm: 10000 }, { lat: 85, lon: 0, sideKm: 10000 }, { lat: 50, lon: 10, sideKm: 501 }]) {
    for (const n of [41, 201, 626]) {
      const f = core.printFrame(c, c.sideKm, 120), z = core.printZoom(c, c.sideKm, n, undefined, [f]);
      const tiles = core.pixelTiles(core.gridPixels(f, n, z), z);
      assert.ok(tiles.length <= 110, `${c.sideKm} km, ${n}: ${tiles.length} tiles at zoom ${z}`);
      assert.ok(tiles.every((t) => t.z === z && t.x >= 0 && t.x < 2 ** z && t.y >= 0 && t.y < 2 ** z));
      assert.equal(new Set(tiles.map((t) => `${t.x}/${t.y}`)).size, tiles.length);
    }
  }
});

test('the map image of a continent finds its zoom without listing every tile', () => {
  for (const c of [us, africa]) {
    const b = core.printFrame(c, c.sideKm, 120).bounds, z = core.mapImageZoom(b, 17);
    const box = core.pixelBox(b, z);
    assert.ok(box.width <= 2048 && box.width > 1024);
    assert.ok(box.tiles.length <= 100);
  }
});

test('sampling crosses the antimeridian and runs on over a pole without a hole', () => {
  for (const c of [{ lat: 0, lon: 180 }, { lat: 88, lon: 0 }, { lat: -85, lon: 120 }]) {
    const f = core.printFrame(c, 3000, 120), n = 61, z = 3;
    const px = core.gridPixels(f, n, z);
    const tiles = new Map(core.pixelTiles(px, z).map((t) => [`${z}/${t.x}/${t.y}`, new Float32Array(65536).fill(2500)]));
    const at = core.pixelSampler(tiles, z);
    // a tile not asked for, or a row past the map's end, would read 0 and drag these down
    for (let k = 0; k < n * n; k++) near(at(px.xs[k], px.ys[k]), 2500, 1e-6, `${c.lat}, ${c.lon}`);
  }
});

test('a continent keeps its one-pixel islands and volcanoes, and loses the glitches', () => {
  const big = core.printFrame(africa, 8200, 120), small = core.printFrame(africa, 500, 120);
  assert.equal(core.keepsIslands(big, 3), true);
  assert.equal(core.keepsIslands(big, 8), false);
  assert.equal(core.keepsIslands(small, 3), false);
  const sea = new Float32Array(64).fill(-3000);
  sea[27] = 1400; sea[50] = NaN;
  assert.equal(core.despike(sea, 8)[27], -3000); // what a finer tile's glitch gets
  const kept = core.despike(sea, 8, true);
  assert.equal(kept[27], 1400);
  assert.equal(kept[50], -3000);
  const land = new Float32Array(64).fill(900);
  land[27] = 3800; // a lone volcano
  land[45] = 7796; // Baffin Island's glitch
  const out = core.despike(land, 8, true);
  assert.equal(out[27], 3800);
  assert.equal(out[45], 900);
});

// ---------- what else is placed on a print ----------

test('marks, tracks and water of your own land where the terrain puts them', () => {
  const f = core.printFrame(africa, 8200, 120), n = 121, kili = [37.3556, -3.0674];
  const [x, y] = f.toMm(...kili);
  const px = core.gridPixels(f, n, 5), i = Math.round(x), j = 120 - Math.round(y);
  const t = core.lonLatToTile(...kili, 5);
  const mmPx = (px.xs[j * n + i + 1] - px.xs[j * n + i]);
  near(px.xs[j * n + i], t.x * 256, mmPx); near(px.ys[j * n + i], t.y * 256, mmPx);
  const tracks = [{ name: 'a', lines: [[kili, [30, 0], [25, 10]]], levelMm: 1 }];
  const [line] = core.trackLines(tracks, { frame: f, widthMm: 120 });
  near(line.line[0][0], x, 1e-9); near(line.line[0][1], y, 1e-9);
  const lake = [{ name: 'Victoria', rings: [[[31.7, 0.3], [34, 0.3], [34, -2.5], [31.7, -2.5]]], levelMm: -0.6 }];
  const [{ points }] = core.kmlWaterPoints(lake, new Array(n * n).fill(1100), n, 120, f);
  const [lx, ly] = f.toMm(33, -1);
  assert.equal(points[(120 - Math.round(ly)) * n + Math.round(lx)], 1);
  near(points.reduce((s, v) => s + v, 0) * (8200 / 120) ** 2 / (core.haversineKm({ lat: -1.1, lon: 31.7 }, { lat: -1.1, lon: 34 }) * 311.3), 1, 0.25);
});

test('a track or water on the far side of the world does not streak across the print', () => {
  const f = core.printFrame(africa, 8200, 120);
  const far = [[-165, -1], [-161, -1.4]]; // across the point opposite the centre
  assert.deepEqual(core.trackLines([{ name: 'p', lines: [far], levelMm: 1 }], { frame: f, widthMm: 120 }), []);
  const ring = [[-165, -3], [-161, -3], [-161, 1], [-165, 1]];
  const [{ points }] = core.kmlWaterPoints([{ name: 'p', rings: [ring], levelMm: -1 }], new Array(3721).fill(50), 61, 120, f);
  assert.equal(points.reduce((s, v) => s + v, 0), 0);
});

// ---------- sizes, stretch, saved files ----------

test('fitting tracks a continent apart uses the projection', () => {
  const pts = [[-124.7, 48.4], [-67, 44.9], [-81.8, 24.6], [-117.1, 32.5]];
  const fit = core.fitPrint(pts, { shape: 'square', widthMm: 120 });
  assert.equal(fit.clamped, false);
  assert.ok(fit.sideKm > 4500 && fit.sideKm < 5500, String(fit.sideKm));
  const f = core.printFrame(fit.centre, fit.sideKm, 120), mm = pts.map((p) => f.toMm(...p));
  for (const [x, y] of mm) assert.ok(x > 4 && x < 116 && y > 4 && y < 116, `${x}, ${y}`);
  for (const k of [0, 1]) {
    const v = mm.map((p) => p[k]);
    near((Math.min(...v) + Math.max(...v)) / 2, 60, 0.05, 'centred');
  }
  // over the antimeridian
  const pacific = core.fitPrint([[170, -20], [-160, 10]], { shape: 'circle', widthMm: 120 });
  nearLon(pacific.centre.lon, -175, 3);
  assert.ok(pacific.sideKm < 5500);
});

test('a continent starts stretched so a 4,000 m range stands about 4% of the width', () => {
  assert.equal(core.defaultStretch(500), null);
  for (const side of [501, 1000, 2000, 4800, 8200, 10000]) {
    const x = core.defaultStretch(side);
    assert.ok(core.STRETCH_STOPS.includes(x));
    near((4000 * x) / (side * 1000), 0.038, 0.003, `${side} km at x${x}`);
  }
  assert.equal(core.defaultStretch(us.sideKm), 45);
  assert.equal(core.defaultStretch(africa.sideKm), 80);
  // flatter ground is still stretched further, within what the slider takes
  assert.ok(core.suggestStretch(1500, 4000) > core.suggestStretch(4000, 4000));
  assert.ok(core.suggestStretch(1, 10000) <= core.STRETCH_STOPS.at(-1));
});

test('the stretch goes to the default as a print passes 500 km, and back as it returns', () => {
  let s = core.stretchForSide({ stretch: 1.5, own: false, was: null }, 4800);
  assert.deepEqual(s, { stretch: 45, own: false, was: 1.5 });
  s = core.stretchForSide(s, 8200);
  assert.deepEqual(s, { stretch: 80, own: false, was: 1.5 });
  assert.deepEqual(core.stretchForSide(s, 20), { stretch: 1.5, own: false, was: null });
  assert.deepEqual(core.stretchForSide({ stretch: 1, own: false, was: null }, 160), { stretch: 1, own: false, was: null });
});

test('a stretch set by hand is never changed by the size, over 500 km or back', () => {
  for (const stretch of [1.5, 10, 60]) {
    for (const km of [20, 500, 501, 4800, 10000]) assert.equal(core.stretchForSide({ stretch, own: true, was: null }, km).stretch, stretch);
  }
  // set by hand on a continent, it stays on the way back too
  assert.deepEqual(core.stretchForSide({ stretch: 60, own: true, was: 1.5 }, 20), { stretch: 60, own: true, was: null });
});

test('a continent opened from a file at its default stretch goes back like one never saved', () => {
  const opened = core.stretchFromFile(45, 4800);
  assert.deepEqual(opened, { stretch: 45, own: false, was: core.DEFAULT_STRETCH });
  assert.equal(core.stretchForSide(opened, 20).stretch, 1.5);
  // any other stretch in a file was chosen, so it stays
  assert.equal(core.stretchForSide(core.stretchFromFile(60, 4800), 20).stretch, 60);
  assert.equal(core.stretchForSide(core.stretchFromFile(3, 20), 4800).stretch, 3);
  assert.equal(core.stretchForSide(core.stretchFromFile(1.5, 20), 4800).stretch, 45);
});

test('a continent saves to a KML and opens the same, its ring closed and within 180 degrees', () => {
  for (const [centre, cols] of [[africa, 1], [{ name: 'Fiji', lat: -17, lon: 179 }, 2]]) {
    const set = { sideKm: 8200, widthMm: 120, cells: 201, pitchMm: 0.6, exaggeration: 110, baseMm: 3, cols, rows: 1 };
    const kml = core.printKml({ centre, set });
    assert.ok(kml.includes('Lambert azimuthal equal-area'));
    const saved = core.parsePrintKml(kml);
    assert.equal(saved.set.sideKm, 8200);
    assert.equal(saved.set.exaggeration, 110);
    assert.equal(saved.centre.lon, centre.lon);
    const pts = kml.match(/<LinearRing><coordinates>([^<]+)/)[1].trim().split(/\s+/).map((p) => p.split(',').map(Number));
    assert.ok(pts.length > 140);
    assert.deepEqual(pts[0], pts.at(-1));
    assert.ok(pts.every(([lon, lat]) => Math.abs(lon) <= 180 && Math.abs(lat) <= 90));
  }
  assert.ok(!core.printKml({ centre: us, set: { sideKm: 500, widthMm: 120, cells: 201, exaggeration: 2, baseMm: 3 } }).includes('Lambert'));
});

// ---------- from the review of 2026-12-20 ----------

test('pixels are as fine as the grid over the whole of a projected print, near a pole too', () => {
  for (const [c, sideKm] of [[{ lat: -85, lon: 0 }, 6000], [{ lat: 80, lon: 0 }, 6000], [{ lat: 85, lon: 0 }, 10000], [{ lat: 72, lon: -42 }, 3000], [us, 4800], [africa, 8200]]) {
    const n = 201, frames = [core.printFrame(c, sideKm, 120)], z = core.printZoom(c, sideKm, n, undefined, frames);
    const px = core.gridPixels(frames[0], n, z);
    let widest = 0;
    for (const y of px.ys) widest = Math.max(widest, core.pixelMetres(core.tileToLonLat(0, y / 256, z).lat, z));
    assert.ok(widest <= (sideKm * 1000) / (n - 1), `${c.lat}: ${Math.round(widest)} m at zoom ${z}`);
    // the figure the page and the KML give is the widest one
    near(core.printPixelMetres(c, z, frames) / widest, 1, 0.01);
    assert.ok(core.pixelTiles(px, z).length <= 100);
  }
  assert.equal(core.printPixelMetres(us, 8, [core.printFrame(us, 500, 120)]), core.pixelMetres(us.lat, 8));
});

test('dragging one side of a projected rectangle leaves the middle of the opposite side where it is', () => {
  const mids = (p) => { const h = 120 / p.aspect; return { left: [0, 60], right: [120, 60], bottom: [60, 60 - h / 2], top: [60, 60 + h / 2] }; };
  const across = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };
  for (const [centre, sideKm, toMm] of [
    [us, 4800, 30], [us, 4800, -25], [africa, 8200, 12], [{ lat: -30, lon: 178 }, 3000, 40], // all projected
    [us, 450, 30], [us, 560, -25], // over the 500 km threshold, each way
  ]) {
    for (const bearing of [0, 25, -90]) {
      for (const edge of Object.keys(across)) {
        const print = { centre: { lat: centre.lat, lon: centre.lon }, sideKm, widthMm: 120, bearing, aspect: 2 };
        const f = core.printFrame(print.centre, sideKm, 120, bearing), at = mids(print)[edge];
        const out = { left: [-1, 0], right: [1, 0], bottom: [0, -1], top: [0, 1] }[edge];
        const next = core.dragOutline(print, edge, f.toLonLat(...at), f.toLonLat(at[0] + out[0] * toMm, at[1] + out[1] * toMm));
        assert.ok(next.sideKm !== sideKm || next.aspect !== 2, 'it moved');
        if (!core.isProjected(sideKm) && !core.isProjected(next.sideKm)) continue; // flat both ways, as it always was
        const was = f.toLonLat(...mids(print)[across[edge]]);
        const now = core.printFrame(next.centre, next.sideKm, 120, bearing).toLonLat(...mids(next)[across[edge]]);
        const km = core.haversineKm(was, now);
        assert.ok(km < 1e-3, `${sideKm} km at ${bearing}, ${edge}: the side opposite moved ${km.toFixed(1)} km`);
      }
    }
  }
});

test('a side dragged to where no print could keep the opposite side leaves the print as it was', () => {
  const print = { centre: { lat: 84, lon: 0 }, sideKm: 3000, widthMm: 120, bearing: 0, aspect: 2 };
  const f = core.printFrame(print.centre, 3000, 120);
  const next = core.dragOutline(print, 'top', f.toLonLat(60, 90), f.toLonLat(60, 120));
  assert.deepEqual(next, { centre: print.centre, sideKm: 3000, aspect: 2 });
});

test('an ocean round the world keeps the land its island rings leave dry', () => {
  const n = 61, high = new Array(n * n).fill(50), f = core.printFrame(africa, 8200, 120);
  const land = [[-18, 15], [-5, 36], [32, 31], [52, 11], [35, -25], [20, -35], [9, 0]];
  const box = [];
  for (let lon = -180; lon < 180; lon += 10) box.push([lon, -85]);
  box.push([180, -85]);
  for (let lon = 180; lon > -180; lon -= 10) box.push([lon, 85]);
  box.push([-180, 85]);
  for (const outer of [box, [[-180, -90], [180, -90], [180, 90], [-180, 90]]]) {
    const [{ points }] = core.kmlWaterPoints([{ name: 'Ocean', rings: [outer, land], levelMm: -1 }], high, n, 120, f);
    const at = (lon, lat) => { const [x, y] = f.toMm(lon, lat); return points[(n - 1 - Math.round(y / 2)) * n + Math.round(x / 2)]; };
    assert.equal(at(22, 0), 0, 'the Congo is dry');
    assert.equal(at(20, 20), 0, 'the Sahara is dry');
    assert.equal(at(-5, -15), 1, 'the Atlantic is water');
    assert.equal(at(50, -20), 1, 'the Indian Ocean is water');
  }
});

test('a far ocean drawn across the antimeridian or round a pole stays where it is', () => {
  const n = 61, high = new Array(n * n).fill(50), f = core.printFrame(africa, 8200, 120);
  const count = (ring) => core.kmlWaterPoints([{ name: 'w', rings: [ring], levelMm: -1 }], high, n, 120, f)[0].points.reduce((s, v) => s + v, 0);
  assert.equal(count([[150, -25], [-120, -25], [-120, 25], [150, 25]]), 0); // the Pacific
  const southern = Array.from({ length: 36 }, (_, k) => [((k * 10 + 180) % 360) - 180, -60]);
  assert.equal(count(southern), 0); // no part of it is on this print
  const polar = core.printFrame({ lat: 70, lon: 0 }, 9000, 120);
  const [{ points }] = core.kmlWaterPoints([{ name: 'w', rings: [southern.map(([lon]) => [lon, -70])], levelMm: -1 }], high, n, 120, polar);
  assert.equal(points.reduce((s, v) => s + v, 0), 0);
});

test('a size in miles reads to two places on a continent label, and as it always has on a smaller one', () => {
  const lines = (sideKm, shape) => core.labelLines(us, { sideKm, widthMm: 120, shape, aspect: 2, exaggeration: 45, label: true }).lines;
  const mi = (v) => v * 1.609344;
  assert.ok(lines(mi(3000), 'square').includes('4828.03 × 4828.03 KM'), lines(mi(3000), 'square').join('|'));
  assert.ok(lines(mi(3000), 'rectangle').includes('4828.03 × 2414.01 KM'));
  assert.ok(lines(mi(2), 'square').includes('3.218688 × 3.22 KM'));
});
