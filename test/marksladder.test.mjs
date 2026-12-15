import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core.js';

// The marks test print: every marker raised and sunk at each test size, and the numbers, on a flat plate.

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} not within ${tol} of ${b}`);
const ladder = core.marksLadder();
const markers = Object.keys(core.MARKERS).filter((k) => !core.MARKERS[k].hole);
const bounds = (rings) => {
  const xs = rings.flat().map((p) => p[0]), ys = rings.flat().map((p) => p[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};
const apart = (a, b, gap) => a.x1 + gap <= b.x0 || b.x1 + gap <= a.x0 || a.y1 + gap <= b.y0 || b.y1 + gap <= a.y0;

test('the marks test has every marker but the holes, raised and sunk at 2, 3, 4 and 6 mm', () => {
  assert.deepEqual(markers, ['dot', 'ring', 'cross', 'star', 'triangle', 'post']);
  assert.deepEqual(core.MARKS_LADDER_SIZES_MM, [2, 3, 4, 6]);
  assert.equal(ladder.cells.length, markers.length * 4 * 2);
  for (const marker of markers) {
    for (const sizeMm of core.MARKS_LADDER_SIZES_MM) {
      const both = ladder.cells.filter((c) => c.marker === marker && c.sizeMm === sizeMm);
      assert.deepEqual(both.map((c) => c.levelMm), [core.MARKERS[marker].levelMm, core.MARKS_LADDER_SUNK_MM], `${marker} ${sizeMm} mm`);
    }
  }
});

test('each marker is laid out in its row, raised left of sunk, sizes growing to the right', () => {
  for (const marker of markers) {
    const row = ladder.cells.filter((c) => c.marker === marker);
    for (const c of row) near(c.at[1], row[0].at[1]);
    for (let k = 1; k < row.length; k++) assert.ok(row[k].at[0] > row[k - 1].at[0]);
    assert.deepEqual(row.map((c) => c.sizeMm), [2, 3, 4, 6, 2, 3, 4, 6]);
  }
  // rows in MARKERS order, top down
  const ys = markers.map((m) => ladder.cells.find((c) => c.marker === m).at[1]);
  for (let k = 1; k < ys.length; k++) assert.ok(ys[k] < ys[k - 1]);
  // a column's markers share an x
  for (let c = 0; c < 8; c++) {
    const col = markers.map((m) => ladder.cells.filter((x) => x.marker === m)[c].at[0]);
    for (const x of col) near(x, col[0]);
  }
});

test('each marker is its size across, as markRings draws it', () => {
  for (const c of ladder.cells) {
    assert.deepEqual(c.rings, core.markRings({ marker: c.marker, sizeMm: c.sizeMm }, c.at, Math.min(0.5, ladder.pitchMm)));
    const b = bounds(c.rings);
    assert.ok(Math.max(b.x1 - b.x0, b.y1 - b.y0) <= c.sizeMm + 1e-9);
    assert.ok(Math.max(b.x1 - b.x0, b.y1 - b.y0) >= c.sizeMm * 0.8, `${c.marker} ${c.sizeMm} mm`);
  }
});

test('the heads, names and numbers are all there, at 0.5 mm a font pixel', () => {
  const words = ladder.texts.map((t) => t.text);
  for (const w of ['RAISED', 'SUNK', 'DOT', 'RING', 'CROSS', 'STAR', 'TRIANGLE', 'POST', 'NUMBERS']) assert.ok(words.includes(w), w);
  for (let d = 0; d <= 10; d++) assert.ok(words.includes(String(d)), `digit ${d}`);
  // a size heads each column, over its markers
  for (const sizeMm of core.MARKS_LADDER_SIZES_MM) {
    const heads = ladder.texts.filter((t) => t.text === String(sizeMm) && t.at[1] > ladder.cells[0].at[1]);
    const xs = ladder.cells.filter((c) => c.marker === 'dot' && c.sizeMm === sizeMm).map((c) => c.at[0]);
    assert.deepEqual(heads.map((t) => t.at[0]), xs);
  }
  const one = ladder.texts.find((t) => t.text === '1');
  assert.deepEqual(one.rects, core.markNumber('1', one.at).rects);
  near(core.MARK_NUMBER_PX_MM, 0.5);
});

test('nothing on the plate touches anything else, and all of it keeps clear of the edge', () => {
  const things = [...ladder.cells.map((c) => bounds(c.rings)), ...ladder.texts.map((t) => bounds(t.rects))];
  for (let a = 0; a < things.length; a++) {
    for (let b = a + 1; b < things.length; b++) assert.ok(apart(things[a], things[b], 1), `${a} and ${b} overlap`);
  }
  const [w] = ladder.sizeMm;
  for (const t of things) assert.ok(t.x0 > 5 && t.y0 > 5 && t.x1 < w - 5 && t.y1 < w - 5);
});

test('the plate fits a printer bed, and stands as high as the tallest post', () => {
  const [x, y, z] = ladder.sizeMm;
  assert.equal(x, y);
  assert.ok(x <= 150, `${x} mm across`);
  near(z, 2 + core.MARKERS.post.levelMm);
  near(ladder.pitchMm, x / (ladder.n - 1));
});

test('the marks test STL is closed and right side out, its raised parts each closed solids', () => {
  assert.ok(core.isClosed(ladder.extra));
  const tris = core.readStl(ladder.stl).flatMap((t) => t.v);
  assert.ok(core.isClosed(tris));
  const { volume } = core.massMoments([tris]);
  const [w] = ladder.sizeMm;
  // most of a 2 mm plate (less its rounded corners and sunk marks), plus what stands on it
  assert.ok(volume > w * w * 2 * 0.95 && volume < w * w * 2 * 1.2, `${volume} mm³`);
});

test('a sunk marker is cut 0.8 mm into the plate, and a raised one stands its level over it', () => {
  const tris = core.readStl(ladder.stl).flatMap((t) => t.v);
  const zAt = (x, y) => {
    const zs = [];
    for (let t = 0; t < tris.length; t += 3) {
      const [a, b, c] = [tris[t], tris[t + 1], tris[t + 2]];
      const s = (p, q) => (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
      const d1 = s(a, b), d2 = s(b, c), d3 = s(c, a);
      if (((d1 >= 0 && d2 >= 0 && d3 >= 0) || (d1 <= 0 && d2 <= 0 && d3 <= 0)) && Math.abs(d1) + Math.abs(d2) + Math.abs(d3) > 0) zs.push((a[2] + b[2] + c[2]) / 3);
    }
    return Math.max(...zs);
  };
  const sunk = ladder.cells.find((c) => c.marker === 'dot' && c.sizeMm === 6 && c.levelMm < 0);
  near(zAt(...sunk.at), 2 - 0.8, 1e-4);
  const raised = ladder.cells.find((c) => c.marker === 'dot' && c.sizeMm === 6 && c.levelMm > 0);
  near(zAt(...raised.at), 2 + core.MARKERS.dot.levelMm, 1e-4);
});

test('other sizes and a finer detail are laid out the same way', () => {
  const fine = core.marksLadder({ sizesMm: [5, 1], pitchMm: 0.4 });
  assert.equal(fine.cells.length, markers.length * 2 * 2);
  assert.deepEqual(fine.cells.filter((c) => c.marker === 'dot').map((c) => c.sizeMm), [1, 5, 1, 5]);
  near(fine.pitchMm, 0.4, 0.01);
  assert.ok(core.isClosed(core.readStl(fine.stl).flatMap((t) => t.v)));
});
