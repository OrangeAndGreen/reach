import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core.js';

// Marks: a marker at a GPS point, raised, sunk or a hole, with an optional numbered key.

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
const area = (ring) => core.ringArea2(ring) / 2; // counter-clockwise is positive
const mark = (over = {}) => ({ ...core.newMark({ name: 'Summit', lat: 44.27, lon: -71.3 }, over.marker || 'dot'), ...over });

test('a new mark takes its marker\'s size and level, and starts unlabeled and unturned', () => {
  const m = core.newMark({ name: 'Hut', lat: 1, lon: 2 }, 'post');
  assert.deepEqual(m, { name: 'Hut', lat: 1, lon: 2, marker: 'post', sizeMm: 1.6, levelMm: 6, turn: 0, label: 'none' });
  assert.equal(core.newMark({ lat: 0, lon: 0 }, 'nonsense').marker, 'dot');
  assert.ok(core.isHole(core.newMark({ lat: 0, lon: 0 }, 'magnet')));
  assert.ok(!core.isHole(m));
  // every hole starts sunk, every other marker raised
  for (const [k, v] of Object.entries(core.MARKERS)) assert.equal(v.levelMm < 0, Boolean(v.hole), k);
});

test('a typed mark size reads as mm, held to its bounds', () => {
  assert.equal(core.parseMarkSizeMm('4'), 4);
  assert.equal(core.parseMarkSizeMm(' 2,5 mm'), 2.5);
  assert.equal(core.parseMarkSizeMm('0.1'), core.MARK_SIZE_MIN_MM);
  assert.equal(core.parseMarkSizeMm('900'), core.MARK_SIZE_MAX_MM);
  assert.equal(core.parseMarkSizeMm('-3'), null);
  assert.equal(core.parseMarkSizeMm('big'), null);
});

test('a dot and a post are circles their size across, centered on the point', () => {
  for (const marker of ['dot', 'post']) {
    const [ring, ...holes] = core.markRings({ marker, sizeMm: 4 }, [10, 20]);
    assert.equal(holes.length, 0);
    for (const [x, y] of ring) near(Math.hypot(x - 10, y - 20), 2, 1e-9);
    assert.ok(area(ring) > 0, 'counter-clockwise');
    near(area(ring), Math.PI * 4, 0.15);
  }
});

test('a ring has a hole that leaves its stroke, and a ring too small for one is a dot', () => {
  const [outer, hole] = core.markRings({ marker: 'ring', sizeMm: 8 }, [0, 0]);
  assert.ok(area(outer) > 0 && area(hole) < 0, 'the hole runs clockwise');
  const stroke = core.markStroke(8);
  assert.equal(stroke, 1.6);
  for (const [x, y] of hole) near(Math.hypot(x, y), 4 - stroke, 1e-9);
  assert.equal(core.markStroke(2), core.MARK_STROKE_MM);
  assert.equal(core.markRings({ marker: 'ring', sizeMm: 2 }, [0, 0]).length, 1);
});

test('a cross, a star and a triangle reach their size, the triangle and star pointing up', () => {
  const [cross] = core.markRings({ marker: 'cross', sizeMm: 6 }, [0, 0]);
  assert.equal(cross.length, 12);
  near(Math.max(...cross.map((p) => p[0])), 3, 1e-9);
  near(Math.max(...cross.map((p) => p[1])), 3, 1e-9);
  near(area(cross), 2 * 6 * 1.2 - 1.2 * 1.2, 1e-9);
  const [star] = core.markRings({ marker: 'star', sizeMm: 8 }, [0, 0]);
  assert.equal(star.length, 10);
  near(star[0][0], 0, 1e-9);
  near(star[0][1], 4, 1e-9);
  near(Math.hypot(...star[1]), 2, 1e-9);
  assert.ok(area(star) > 0);
  const [tri] = core.markRings({ marker: 'triangle', sizeMm: 6 }, [5, 5]);
  assert.equal(tri.length, 3);
  near(tri[0][0], 5, 1e-9);
  near(tri[0][1], 8, 1e-9);
  assert.ok(area(tri) > 0);
});

test('a mark\'s turn turns its outline clockwise about its point', () => {
  const [tri] = core.markRings({ marker: 'triangle', sizeMm: 6, turn: 90 }, [0, 0]);
  // pointing up, turned a quarter clockwise, it points right
  near(tri[0][0], 3, 1e-9);
  near(tri[0][1], 0, 1e-9);
  assert.ok(area(tri) > 0);
});

test('a number is the label font\'s ink as rectangles, centered on its spot', () => {
  const { rects, w, h } = core.markNumber(1, [10, 10]);
  // one glyph 5 font pixels wide and 7 tall, at 0.5 mm a pixel
  near(w, 2.5, 1e-9);
  near(h, 3.5, 1e-9);
  const xs = rects.flat().map((p) => p[0]), ys = rects.flat().map((p) => p[1]);
  assert.ok(Math.min(...xs) >= 10 - w / 2 - 1e-9 && Math.max(...xs) <= 10 + w / 2 + 1e-9);
  assert.ok(Math.min(...ys) >= 10 - h / 2 - 0.02 && Math.max(...ys) <= 10 + h / 2 + 0.02);
  for (const r of rects) assert.ok(area(r) > 0);
  assert.ok(core.markNumber(12, [0, 0]).w > w);
});

test('fitMarks leaves out a mark at 0, off the piece, on the edge, in a corner or over a bin, and skips holes', () => {
  const n = 101, w = 50;
  const binRing = core.binRing({ shape: 'rect', lengthMm: 6, widthMm: 6, x: 0, y: 0, turn: 0 }, { origin: [35, 35], step: 0.5 });
  const marks = [
    { mark: mark(), at: [25, 25] },
    { mark: mark({ levelMm: 0 }), at: [25, 25] },
    { mark: mark(), at: [-5, 25] },
    { mark: mark({ sizeMm: 4 }), at: [1, 25] },
    { mark: mark({ sizeMm: 3 }), at: [3, 3] },
    { mark: mark({ sizeMm: 3 }), at: [36, 35] },
    { mark: mark({ marker: 'magnet' }), at: [25, 25] },
    { mark: mark({ levelMm: -0.6 }), at: [10, 40] },
  ];
  const fit = core.fitMarks(marks, n, w, { cornerMm: 5, avoid: [binRing] });
  assert.deepEqual(fit.placed.map((p) => p.index), [0, 7]);
  assert.deepEqual(fit.left, [
    { index: 1, why: 'level' }, { index: 2, why: 'outside' }, { index: 3, why: 'edge' },
    { index: 4, why: 'corner' }, { index: 5, why: 'bin' },
  ]);
});

test('a mark outside a shaped print is off it, and one inside it prints', () => {
  const n = 101, w = 50;
  const outline = core.shapeOutline('circle', w);
  const { cells } = core.shapeCells(outline.ring, n, w);
  const fit = core.fitMarks([{ mark: mark(), at: [3, 3] }, { mark: mark(), at: [25, 25] }, { mark: mark({ sizeMm: 4 }), at: [25, 48] }], n, w, { base: cells });
  assert.deepEqual(fit.placed.map((p) => p.index), [1]);
  assert.deepEqual(fit.left, [{ index: 0, why: 'outside' }, { index: 2, why: 'edge' }]);
});

test('a number beside a hole keeps clear of what it is told to avoid, or has no room', () => {
  const n = 101, w = 50;
  const right = core.numberBeside(5, [25, 25], 3, n, w);
  assert.ok(Math.min(...right.flat().map((p) => p[0])) >= 25 + 3 + core.MARK_NUMBER_GAP_MM - 1e-9);
  // something just to the right sends it to the left
  const block = [[29, 20], [34, 20], [34, 30], [29, 30]];
  const left = core.numberBeside(5, [25, 25], 3, n, w, { avoid: [block] });
  assert.ok(Math.max(...left.flat().map((p) => p[0])) <= 25 - 3 - core.MARK_NUMBER_GAP_MM + 1e-9);
  const boxed = [[10, 10], [40, 10], [40, 40], [10, 40]];
  assert.equal(core.numberBeside(5, [25, 25], 3, n, w, { avoid: [boxed] }), null);
});

test('a numbered mark gets its number to the right, or to the left when the right is off the print', () => {
  const n = 101, w = 50;
  const fit = core.fitMarks([{ mark: mark(), at: [25, 25], number: 3 }, { mark: mark(), at: [46, 25], number: 4 }], n, w);
  const [a, b] = fit.placed;
  const xs = (p) => p.numberRects.flat().map((q) => q[0]);
  assert.ok(Math.min(...xs(a)) > 25 + 1.5, 'right of the first');
  assert.ok(Math.max(...xs(b)) < 46 - 1.5, 'left of the second');
  // a mark with no room anywhere for its number still prints, without it
  const tight = core.fitMarks([{ mark: mark({ sizeMm: 44 }), at: [25, 25], number: 1 }], n, w);
  assert.equal(tight.placed.length, 1);
  assert.equal(tight.placed[0].numberRects, null);
  assert.equal(tight.placed[0].numberWhy, 'room');
});

test('a raised dot on flat ground is a closed solid its level over the ground, and the print with it is closed', () => {
  const n = 51, w = 50, z = new Array(n * n).fill(5);
  const fit = core.fitMarks([{ mark: mark({ sizeMm: 4, levelMm: 1 }), at: [25, 25] }], n, w);
  const tris = core.markTriangles(fit.placed, [1], z, n, w);
  assert.ok(core.isClosed(tris));
  const top = Math.max(...tris.map((p) => p[2])), bottom = Math.min(...tris.map((p) => p[2]));
  near(top, 6, 1e-9);
  near(bottom, 4.8, 1e-9);
  near(volume(tris), area(fit.placed[0].rings[0]) * 1.2, 1e-6);
  const stl = stlTris(core.terrainStl(z, n, w, tris));
  assert.ok(volume(stl) > 50 * 50 * 5);
});

test('on a slope a raised mark stands its level over the highest ground under it', () => {
  const n = 51, w = 50;
  const z = Array.from({ length: n * n }, (_, k) => 2 + (k % n) * 0.1); // rising to the east, 0.1 mm a mm
  const fit = core.fitMarks([{ mark: mark({ marker: 'star', sizeMm: 8, levelMm: 0.8 }), at: [20, 25] }], n, w);
  const tris = core.markTriangles(fit.placed, [0.8], z, n, w);
  assert.ok(core.isClosed(tris));
  const top = Math.max(...tris.map((p) => p[2]));
  const east = Math.max(...fit.placed[0].rings[0].map((p) => p[0]));
  near(top, 2 + east * 0.1 + 0.8, 1e-6);
});

test('a ring, a cross, a triangle and a post each make a closed solid, and so does a number', () => {
  const n = 51, w = 50, z = new Array(n * n).fill(3);
  const marks = ['ring', 'cross', 'triangle', 'post'].map((marker, k) => ({ mark: mark({ marker, sizeMm: marker === 'post' ? 1.6 : 6, levelMm: 1 }), at: [10 + 10 * k, 25] }));
  const fit = core.fitMarks(marks, n, w);
  assert.equal(fit.placed.length, 4);
  for (const p of fit.placed) assert.ok(core.isClosed(core.markTriangles([p], [1], z, n, w)), core.MARKERS[marks[p.index].mark.marker].name);
  // a ring's hole is left open: less than a disc
  const ring = core.markTriangles([fit.placed[0]], [1], z, n, w);
  assert.ok(volume(ring) < Math.PI * 9 * 1.2 - 1);
  const numbered = core.fitMarks([{ mark: mark(), at: [25, 25], number: 8 }], n, w).placed;
  const tris = core.markTriangles(numbered, [1], z, n, w);
  near(Math.max(...tris.map((p) => p[2])), 4, 1e-9);
  // the number stands MARK_NUMBER_MM over the ground, whatever its mark's level
  const numberOnly = core.markTriangles([{ ...numbered[0], rings: numbered[0].rings }], [0], z, n, w);
  near(Math.max(...numberOnly.map((p) => p[2])), 3 + core.MARK_NUMBER_MM, 1e-9);
});

test('a sunk mark cuts its outline to a flat floor under the lowest ground there, and a ring leaves its middle', () => {
  const n = 101, w = 50, step = w / (n - 1);
  const z = Array.from({ length: n * n }, (_, k) => 5 + (k % n) * 0.01);
  const at = [25, 25];
  const dot = core.fitMarks([{ mark: mark({ sizeMm: 4, levelMm: -1 }), at }], n, w).placed;
  const { mm, mask } = core.carveMarks(z, dot, [-1], n, w);
  const centre = 50 * n + 50;
  assert.equal(mask[centre], 1);
  const cut = [...mask].map((v, k) => (v ? mm[k] : null)).filter((v) => v != null);
  const floor = Math.min(...cut);
  for (const v of cut) near(v, floor, 1e-9);
  // the lowest ground under it is its west edge, 23 mm along
  near(floor, 5 + (23 / step) * 0.01 - 1, 0.011);
  // the ground well away is untouched
  assert.equal(mm[10 * n + 10], z[10 * n + 10]);
  const ring = core.fitMarks([{ mark: mark({ marker: 'ring', sizeMm: 10, levelMm: -1 }), at }], n, w).placed;
  const r = core.carveMarks(z, ring, [-1], n, w);
  assert.equal(r.mask[centre], 0);
  assert.equal(r.mm[centre], z[centre]);
  assert.equal(r.mask[50 * n + 50 + Math.round(4.5 / step)], 1);
  // a raised mark cuts nothing
  assert.equal(core.carveMarks(z, dot, [1], n, w).mask.reduce((s, v) => s + v, 0), 0);
});

test('a sunk mark keeps the least model under it', () => {
  const n = 51, w = 50, z = new Array(n * n).fill(1);
  const placed = core.fitMarks([{ mark: mark({ sizeMm: 6, levelMm: -3 }), at: [25, 25] }], n, w).placed;
  const { mm, mask } = core.carveMarks(z, placed, [-3], n, w);
  for (let k = 0; k < n * n; k++) if (mask[k]) assert.equal(mm[k], 0.6);
});

test('a hole is the round bin it is cut as, its depth the level\'s size', () => {
  const m = mark({ marker: 'magnet', sizeMm: 6, levelMm: -3 });
  assert.deepEqual(core.holeBin(m, 4, -2), { name: 'Summit', shape: 'circle', lengthMm: 6, widthMm: 6, depthMm: 3, from: 'low', x: 4, y: -2, turn: 0 });
  assert.equal(core.holeBin({ ...m, levelMm: 0 }, 0, 0).depthMm, 0.5);
});

test('marks with a numbered key are counted in card order, and the key reads "1 NAME"', () => {
  const marks = [mark({ label: 'key' }), mark(), mark({ label: 'key', name: 'Lakes  of the Clouds' })];
  assert.deepEqual(core.markNumbers(marks), [1, null, 2]);
  assert.deepEqual(core.keyLines([{ number: 2, name: 'Lakes  of the Clouds' }, { number: 1, name: 'Summit' }]), ['1 SUMMIT', '2 LAKES OF THE CLOUDS']);
  assert.equal(core.keyLines([{ number: 1, name: 'x'.repeat(60) }])[0].length, core.LABEL_TEXT_CHARS);
  const centre = { name: 'Mt Washington', lat: 44.27, lon: -71.3 };
  const set = { sideKm: 20, exaggeration: 1.5, label: true, labelText: 'Our hike', keyLines: ['1 SUMMIT'] };
  const { lines, wrap } = core.labelLines(centre, set);
  assert.deepEqual(lines.slice(0, 2), ['OUR HIKE', '1 SUMMIT']);
  assert.equal(wrap, 2);
  assert.deepEqual(core.labelLines(centre, { ...set, label: false, labelText: '' }).lines, ['1 SUMMIT']);
});

const set = { sideKm: 20, widthMm: 120, cells: 201, pitchMm: 0.6, exaggeration: 1.5, surface: 'terrain', densityScale: 'root', tallMm: 20, fixedDensity: 0, baseMm: 3, seaFloorM: 0, depthStretch: 1.5, shoreMm: 0, shoreRidge: false, label: false, labelText: '', balance: false, invert: false, infillPercent: 15, cornerMm: 5, shape: 'square', aspect: 2, bearing: 0, buildings: false, buildingDefaultM: 7, roadMm: core.NO_ROADS, landBridges: false, borderMm: core.NO_BORDERS, borderWidthMm: core.BORDER_WIDTHS, roadWidthMm: core.ROAD_WIDTHS, waterMm: core.NO_WATER, cols: 1, rows: 1, tracks: [], waters: [], bins: [], binClearMm: 0.4 };
const centre = { name: 'Mount Washington, New Hampshire', lat: 44.2706, lon: -71.3033 };

test('a print KML keeps each mark as a point of its own, and reads them back', () => {
  const marks = [
    { name: 'Summit & <Tip>', lat: 44.2706, lon: -71.3033, marker: 'star', sizeMm: 8, levelMm: 1.2, turn: 15, label: 'key' },
    { name: 'Hut', lat: 44.259, lon: -71.315, marker: 'magnet', sizeMm: 6, levelMm: -3, turn: 0, label: 'none' },
  ];
  const kml = core.printKml({ centre, set: { ...set, marks } });
  assert.match(kml, /<Style id="mark">/);
  assert.match(kml, /<Point><coordinates>-71.315,44.259,0<\/coordinates><\/Point>/);
  assert.equal(core.parsePrintKml(kml).set.marks.length, 2);
  assert.deepEqual(core.parsePrintKml(kml).set, { ...set, marks });
  // a print from before marks has none, and its center point isn't one
  const old = core.printKml({ centre, set: { ...set, marks: [] } }).replace(/\s*<Data name="marks">.*<\/Data>/, '');
  assert.deepEqual(core.parsePrintKml(old).set.marks, []);
  assert.doesNotMatch(core.printKml({ centre, set: { ...set, marks: [] } }), /<Style id="mark">/);
});

test('parseMarkKml reads any KML\'s points as dots, named or numbered, and leaves out lines and polygons', () => {
  const kml = `<?xml version="1.0"?><kml><Document>
    <Placemark><name><![CDATA[Lakes of the Clouds]]></name><Point><coordinates>-71.318,44.259,1540</coordinates></Point></Placemark>
    <Placemark><Point><coordinates> -71.30,44.27 </coordinates></Point></Placemark>
    <Placemark><Point><coordinates>-71.31,44.28,0</coordinates></Point></Placemark>
    <Placemark><name>Trail</name><LineString><coordinates>-71.3,44.2 -71.31,44.21</coordinates></LineString></Placemark>
    <Placemark><name>Pond</name><Polygon><outerBoundaryIs><LinearRing><coordinates>-71.3,44.2 -71.31,44.21 -71.3,44.21 -71.3,44.2</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
    <Placemark><name>Nowhere</name><Point><coordinates>200,44,0</coordinates></Point></Placemark>
  </Document></kml>`;
  const marks = core.parseMarkKml(kml);
  assert.deepEqual(marks.map((m) => [m.name, m.lat, m.lon, m.marker]), [
    ['Lakes of the Clouds', 44.259, -71.318, 'dot'], ['Mark 1', 44.27, -71.3, 'dot'], ['Mark 2', 44.28, -71.31, 'dot'],
  ]);
  assert.equal(core.parseMarkKml('<kml><Placemark><Point><coordinates>1,2</coordinates></Point></Placemark></kml>', 'Hikes')[0].name, 'Hikes');
  // a print's own KML gives back its marks, not its center or its bins
  const bins = [{ name: 'SD', shape: 'rect', lengthMm: 24, widthMm: 2.1, depthMm: 16, from: 'low', x: 0, y: 0, turn: 0 }];
  const print = core.printKml({ centre, set: { ...set, bins, marks: [core.newMark({ name: 'Summit', lat: 44.27, lon: -71.3 }, 'cross')] } });
  assert.deepEqual(core.parseMarkKml(print).map((m) => [m.name, m.marker]), [['Summit', 'cross']]);
});

test('parseMarkKml refuses a saved mark with a bad marker or size', () => {
  const one = (data) => `<kml><Placemark><name>X</name><ExtendedData>${data}</ExtendedData><Point><coordinates>1,2,0</coordinates></Point></Placemark></kml>`;
  assert.throws(() => core.parseMarkKml(one('<Data name="markMarker"><value>flag</value></Data>')), /marker/);
  assert.throws(() => core.parseMarkKml(one('<Data name="markMarker"><value>dot</value></Data><Data name="markSizeMm"><value>99</value></Data><Data name="markLevelMm"><value>1</value></Data>')), /markSizeMm/);
  const ok = core.parseMarkKml(one('<Data name="markMarker"><value>ring</value></Data><Data name="markSizeMm"><value>5</value></Data><Data name="markLevelMm"><value>-0.4</value></Data><Data name="markLabel"><value>odd</value></Data>'));
  assert.deepEqual(ok[0], { name: 'X', lat: 2, lon: 1, marker: 'ring', sizeMm: 5, levelMm: -0.4, turn: 0, label: 'none' });
});
