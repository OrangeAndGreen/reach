// Writes the marks test print (core.marksLadder) as an STL: node scripts/marks-ladder.mjs [file] [pitch mm]
// The same file downloads from the Print tab's "Download marks test" button.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import * as core from '../src/core.js';

const file = process.argv[2] || 'output/reach-marks-test.stl';
const pitchMm = Number(process.argv[3]) || 0.6;
const { stl, cells, sizeMm, n } = core.marksLadder({ pitchMm });
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, new Uint8Array(stl));
console.log(`${file}: ${sizeMm.map((v) => +v.toFixed(1)).join(' x ')} mm, ${n} grid points a side, ${(stl.byteLength / 1e6).toFixed(1)} MB`);
const markers = [...new Set(cells.map((c) => c.marker))];
const sizes = [...new Set(cells.map((c) => c.sizeMm))];
console.log(`  ${markers.join(', ')}: raised and sunk at ${sizes.join(', ')} mm; numbers 0 to 10 at ${core.MARK_NUMBER_PX_MM} mm a pixel`);
for (const m of markers) {
  const [up, down] = [cells.find((c) => c.marker === m && c.levelMm > 0), cells.find((c) => c.marker === m && c.levelMm < 0)];
  console.log(`  ${m}: raised ${up.levelMm} mm, sunk ${-down.levelMm} mm`);
}
