// Writes a print candidate's STL as the Print tab makes it at its first settings (120 mm, Standard
// detail, 3 mm base, 5 mm corners, cut at sea level): node scripts/continent.mjs [africa unitedstates ...]
// With no names, every continent. --borders=countries or --borders=states adds the borders as that choice does,
// and --roads the motorways. The elevation tiles are the app's own, at most six at a time,
// kept in output/tiles so a second run fetches none.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import * as core from '../src/core.js';

const TILES = 'output/tiles';
const FETCHES = 6;
const args = process.argv.slice(2), choice = args.find((a) => a.startsWith('--borders='))?.split('=')[1] ?? 'none';
const kinds = core.BORDER_CHOICES[choice];
if (!kinds) throw new Error(`--borders is one of ${Object.keys(core.BORDER_CHOICES).join(', ')}`);
const borders = Object.fromEntries(kinds.map((kind) => [kind, core.readBorders(JSON.parse(readFileSync(new URL(`../src/${core.BORDER_KINDS[kind].file}`, import.meta.url), 'utf8')))]));
const motorways = args.includes('--roads') ? core.readBorders(JSON.parse(readFileSync(new URL(`../src/${core.FAR_ROADS.file}`, import.meta.url), 'utf8'))) : null;
const asked = args.filter((a) => !a.startsWith('--'));
const names = asked.length ? asked
  : Object.keys(core.PRINT_CANDIDATES).filter((k) => core.PRINT_CANDIDATES[k].kind === 'continent');
let fetched = 0;

/** An 8-bit RGB or RGBA PNG's pixels, as { data, channels }: all the elevation tiles are. */
function readPng(file) {
  const parts = [];
  let width = 0, channels = 0;
  for (let at = 8; at < file.length;) {
    const size = file.readUInt32BE(at), type = file.toString('latin1', at + 4, at + 8), body = file.subarray(at + 8, at + 8 + size);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      channels = { 2: 3, 6: 4 }[body[9]];
      if (body[8] !== 8 || !channels || body[12]) throw new Error('not a plain 8-bit RGB PNG');
    }
    if (type === 'IDAT') parts.push(body);
    at += size + 12;
  }
  const raw = inflateSync(Buffer.concat(parts)), row = width * channels, data = new Uint8Array((raw.length / (row + 1)) * row);
  for (let y = 0; y * (row + 1) < raw.length; y++) {
    const filter = raw[y * (row + 1)];
    for (let x = 0; x < row; x++) {
      const o = y * row + x;
      const a = x >= channels ? data[o - channels] : 0, b = y ? data[o - row] : 0, c = x >= channels && y ? data[o - row - channels] : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      const guess = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
      data[o] = raw[y * (row + 1) + 1 + x] + guess;
    }
  }
  return { data, channels };
}

async function tile({ z, x, y }, coarse) {
  const path = `${TILES}/${z}-${x}-${y}.png`;
  if (!existsSync(path)) {
    const res = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`);
    if (!res.ok) throw new Error(`elevation tile ${z}/${x}/${y}: ${res.status}`);
    writeFileSync(path, Buffer.from(await res.arrayBuffer()));
    fetched++;
  }
  const { data, channels } = readPng(readFileSync(path));
  return core.despike(Float32Array.from({ length: 65536 }, (_, k) => core.terrariumElevation(data[k * channels], data[k * channels + 1], data[k * channels + 2])), 256, coarse);
}

mkdirSync(TILES, { recursive: true });
for (const name of names) {
  const candidate = core.PRINT_CANDIDATES[name];
  if (!candidate) throw new Error(`no print candidate called ${name}: ${Object.keys(core.PRINT_CANDIDATES).join(', ')}`);
  const start = performance.now(), before = fetched;
  const { centre, sideKm, exaggeration } = core.candidateSettings(candidate);
  const widthMm = 120, n = core.gridCells(widthMm, 0.6);
  const set = { sideKm, widthMm, baseMm: 3, exaggeration: exaggeration ?? core.defaultStretch(sideKm) ?? 1.5 };
  const frame = core.printFrame(centre, sideKm, widthMm);
  const z = core.printZoom(centre, sideKm, n, undefined, [frame]);
  const pixels = core.gridPixels(frame, n, z, widthMm), list = core.pixelTiles(pixels, z), tiles = new Map();
  const queue = [...list];
  await Promise.all(Array.from({ length: FETCHES }, async () => {
    for (let t = queue.shift(); t; t = queue.shift()) tiles.set(`${t.z}/${t.x}/${t.y}`, await tile(t, core.keepsIslands(frame, z)));
  }));
  const read = performance.now();
  const at = core.pixelSampler(tiles, z);
  const scaled = core.printHeights(Array.from(pixels.xs, (x, k) => at(x, pixels.ys[k])), set);
  const lines = core.borderLines(borders, { frame, widthMm, mmPerMetre: scaled.mmPerMetre });
  const widths = { motorway: core.FAR_ROADS.widthMm }, levels = { motorway: core.FAR_ROADS.liftMm };
  const roads = motorways ? core.farRoadLines(core.layFarRoads(motorways, core.piecePlan(centre, set), scaled), { widthMm, widths }) : [];
  const solids = [...core.roadTriangles(roads, scaled.mm, n, { ...set, ...scaled, levels, widths }), ...core.roadTriangles(lines, scaled.mm, n, { ...set, ...scaled })];
  const stl = core.terrainStl(scaled.mm, n, widthMm, solids, null, 5);
  const file = `output/reach-${name}-${sideKm}km${kinds.length ? `-${choice}` : ''}${motorways ? '-roads' : ''}.stl`;
  writeFileSync(file, new Uint8Array(stl));
  const done = performance.now();
  console.log(`${file}: ${candidate.name}, ${sideKm} km on ${widthMm} mm, stretch x${set.exaggeration}`);
  console.log(`  ${list.length} tiles at zoom ${z} (${fetched - before} fetched), up to ${Math.round(core.printPixelMetres(centre, z, [frame]) / 1000)} km a pixel, ${n} x ${n} grid ${(sideKm / (n - 1)).toFixed(0)} km a step`);
  console.log(`  ${Math.round(scaled.lowM)} to ${Math.round(scaled.highM)} m, ${scaled.reliefMm.toFixed(1)} mm of relief over a ${set.baseMm} mm base; suggested for this ground x${core.suggestStretch(scaled.highM - Math.max(scaled.lowM, 0), sideKm)}`);
  for (const kind of kinds) console.log(`  ${core.BORDER_KINDS[kind].name}: ${Math.round(lines.filter((l) => l.kind === kind).reduce((s, l) => s + core.lineLength(l.line), 0) / scaled.mmPerMetre / 1000).toLocaleString('en-US')} km`);
  if (motorways) console.log(`  Motorways: ${Math.round(roads.reduce((s, l) => s + core.lineLength(l.line), 0) / scaled.mmPerMetre / 1000).toLocaleString('en-US')} km`);
  if (!core.isClosed(core.readStl(stl).flatMap((t) => t.v))) throw new Error(`${file} is not watertight`);
  console.log(`  ${new DataView(stl).getUint32(80, true).toLocaleString('en-US')} triangles, ${(stl.byteLength / 1048576).toFixed(1)} MB; tiles ${((read - start) / 1000).toFixed(1)} s, model ${((done - read) / 1000).toFixed(1)} s`);
}
