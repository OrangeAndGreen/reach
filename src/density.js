// density.js - the population density surface: WorldPop's grid read as map
// tiles, softened to what a printer can draw, and turned into heights a print
// takes in place of the terrain's. Pure: app.js does the fetching.
import { pixelMetres, pixelTiles, printZoom, tileToLonLat, DENSITY_FIXED, DENSITY_FIXED_MM, DENSITY_SCALES } from './core.js';

const SERVICE = 'https://worldpop.arcgis.com/arcgis/rest/services/WorldPop_Population_Density_';
/** The year read, WorldPop's latest here, as the service's time (ms). */
export const DENSITY_YEAR = 2020;
const WORLD_M = 20037508.342789244; // half the web mercator map's width

/** The deepest zoom worth reading: about 76 m a pixel at the equator, just under the finest grid's 93 m. */
export const DENSITY_ZOOM_MAX = 11;
/** Up to this zoom (1.2 km a pixel at the equator) the 1 km grid is read, past it the 100 m one. */
export const DENSITY_COARSE_ZOOM = 7;
/** The finer grid's own spacing at the equator (m): pixels smaller than this only smooth what is there. */
export const DENSITY_DATA_M = 93;

/** The grid a zoom-z tile is read from. */
export const densityService = (z) => (z <= DENSITY_COARSE_ZOOM ? '1km' : '100m');

/** Where one 256 x 256 tile of people per km2 comes from: raw floats, then a bit a pixel for where there is data. */
export function densityTileUrl(z, x, y, service = densityService(z)) {
  const side = (2 * WORLD_M) / 2 ** z;
  const bbox = [x * side - WORLD_M, WORLD_M - (y + 1) * side, (x + 1) * side - WORLD_M, WORLD_M - y * side].join(',');
  return `${SERVICE}${service}/ImageServer/exportImage?bbox=${bbox}&bboxSR=3857&imageSR=3857&size=256,256`
    + `&pixelType=F32&format=bip&interpolation=RSP_BilinearInterpolation&f=image&time=${Date.UTC(DENSITY_YEAR, 0, 1)}`;
}

const TILE_PX = 256 * 256;
/**
 * A tile's reply (an ArrayBuffer) as 256 x 256 people per km2, NaN where
 * the grid has no data: the sea, big lakes and wide rivers, and on the 100 m
 * grid whole blocks of land it lacks (fillHoles). Throws
 * on anything else: the service answers its errors as JSON with a 200.
 */
export function parseDensityTile(buf) {
  if (buf.byteLength !== TILE_PX * 4 + TILE_PX / 8) {
    const text = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(300, buf.byteLength)));
    throw new Error(`WorldPop's reply is not a tile${text.startsWith('{') ? `: ${text.slice(0, 120)}` : ''}`);
  }
  const view = new DataView(buf), mask = new Uint8Array(buf, TILE_PX * 4), out = new Float32Array(TILE_PX);
  for (let k = 0; k < TILE_PX; k++) {
    const v = view.getFloat32(k * 4, true);
    out[k] = (mask[k >> 3] >> (7 - (k & 7))) & 1 && v >= 0 && v < 1e30 ? v : NaN;
  }
  return out;
}

// The 100 m service lacks whole blocks of land (Denver and Beijing are in
// them), sent as no data just as the sea is. The 1 km grid has them, but it
// can't fill every gap: its cells take in the rivers and harbors they
// straddle. What tells a hole from water is that a 1 km cell only straddles
// near land the 100 m grid has. So a hole is where the 1 km grid has people
// counted farther than HOLE_REACH pixels from any 100 m data, found at one
// zoom, so every print and every piece finds the same ones.

/** The zoom holes are looked for at: about 470 m a pixel at 40 degrees. */
export const HOLE_ZOOM = 8;
/** 100 m data within this many zoom-8 pixels makes a gap water, not a hole. Checked on 16 coasts, deltas and lakelands: under 0.02% mistaken. */
export const HOLE_REACH = 4;
/** Over this many zoom-8 pixels outside a hole the 100 m grid gives way to the 1 km one, so the hole's straight edge doesn't show. */
export const HOLE_BLEND = 4;
const HOLE_MARGIN = 2 * HOLE_REACH + HOLE_BLEND + 4;

/** A tile's own square in zoom-8 pixels, with the margin its holes are judged by. */
function holeBox({ z, x, y }) {
  const side = 256 / 2 ** (z - HOLE_ZOOM);
  return { left: Math.floor(x * side) - HOLE_MARGIN, top: Math.floor(y * side) - HOLE_MARGIN, size: Math.ceil(side) + 2 * HOLE_MARGIN + 1 };
}

/** The zoom-8 tiles, wanted from both grids, that say where a tile's holes are. */
export function holeTiles(tile) {
  const { left, top, size } = holeBox(tile), n = 2 ** HOLE_ZOOM, out = [];
  for (let ty = Math.max(0, Math.floor(top / 256)); ty <= Math.min(n - 1, Math.floor((top + size - 1) / 256)); ty++) {
    for (let tx = Math.floor(left / 256); tx <= Math.floor((left + size - 1) / 256); tx++) out.push({ z: HOLE_ZOOM, x: ((tx % n) + n) % n, y: ty });
  }
  return out;
}

/** The points of a size x size mask within r of a set one, each way. */
function grown(mask, size, r) {
  let from = mask;
  for (const step of [1, size]) {
    const to = new Uint8Array(size * size);
    for (let k = 0; k < to.length; k++) {
      const p = step === 1 ? k % size : Math.floor(k / size);
      for (let d = Math.max(-r, -p); d <= Math.min(r, size - 1 - p); d++) if (from[k + d * step]) { to[k] = 1; break; }
    }
    from = to;
  }
  return from;
}

/**
 * How far each pixel of a tile (z past DENSITY_COARSE_ZOOM) is given to the
 * 1 km grid, 0 to 1: 1 in a hole of the 100 m grid, falling to 0 over
 * HOLE_BLEND outside it. fine and coarse are Maps from "8/x/y" to the two
 * grids' tiles, those holeTiles lists. Null for a tile with no hole near.
 */
export function holeWeights(tile, fine, coarse) {
  const { left, top, size } = holeBox(tile), n = 2 ** HOLE_ZOOM;
  const has = (tiles) => {
    const out = new Uint8Array(size * size);
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        const gx = (((left + i) % (n * 256)) + n * 256) % (n * 256), gy = top + j;
        const t = tiles.get(`${HOLE_ZOOM}/${Math.floor(gx / 256)}/${Math.floor(gy / 256)}`);
        if (t && t[(gy & 255) * 256 + (gx & 255)] >= 0) out[j * size + i] = 1;
      }
    }
    return out;
  };
  const data = has(fine), near = grown(data, size, HOLE_REACH);
  const core = has(coarse).map((v, k) => (v && !near[k] ? 1 : 0));
  if (!core.includes(1)) return null;
  const hole = grown(core, size, HOLE_REACH + 1).map((v, k) => (v && !data[k] ? 1 : 0));
  const r = HOLE_BLEND + 1, band = grown(hole, size, r);
  const weight = Float32Array.from(hole);
  for (let k = 0; k < weight.length; k++) {
    if (hole[k] || !band[k]) continue;
    const i = k % size, j = Math.floor(k / size);
    let nearest = Infinity;
    for (let b = Math.max(0, j - r); b <= Math.min(size - 1, j + r); b++) {
      for (let a = Math.max(0, i - r); a <= Math.min(size - 1, i + r); a++) if (hole[b * size + a]) nearest = Math.min(nearest, Math.hypot(a - i, b - j));
    }
    // the first pixel outside is still all 1 km, as the hole's edge falls somewhere in it
    weight[k] = Math.max(0, 1 - (nearest - 1) / HOLE_BLEND);
  }
  const scale = 2 ** (tile.z - HOLE_ZOOM), out = new Float32Array(TILE_PX);
  let any = false;
  for (let py = 0; py < 256; py++) {
    const fy = (tile.y * 256 + py + 0.5) / scale - 0.5 - top, j = Math.floor(fy), ty = fy - j;
    for (let px = 0; px < 256; px++) {
      const fx = (tile.x * 256 + px + 0.5) / scale - 0.5 - left, i = Math.floor(fx), tx = fx - i, q = j * size + i;
      const w = (weight[q] * (1 - tx) + weight[q + 1] * tx) * (1 - ty) + (weight[q + size] * (1 - tx) + weight[q + size + 1] * tx) * ty;
      if (w > 0) { out[py * 256 + px] = w; any = true; }
    }
  }
  return any ? out : null;
}

/** A 100 m tile with its holes filled from the same tile of the 1 km grid, by holeWeights. Water where neither has data. */
export function fillHoles(fine, coarse, weights) {
  return fine.map((f, k) => {
    const c = coarse[k], w = weights[k];
    if (!w || Number.isNaN(c)) return f;
    if (Number.isNaN(f)) return w >= 0.5 ? c : f;
    return f * (1 - w) + c * w;
  });
}

/** How far either side of a point (mm on the model) people are averaged over, so a crowded block is a tower wide enough to print and not a needle. */
export const DENSITY_SOFT_MM = 1.2;

/**
 * How far either side (m on the ground) a print on a fixed scale averages
 * instead. The averaging sets how high a peak reads (Miami's is 98,000 people
 * per km2 on a 5 km print and 41,000 on a 20 km one at DENSITY_SOFT_MM), so
 * prints compare only when they average over the same ground. 500 m is about
 * a km2 around each point, and what 50 km across 120 mm needs to print.
 */
export const DENSITY_FIXED_SOFT_M = 500;

/** How far either side of a point its people are averaged over, in metres on the ground. On a fixed scale DENSITY_FIXED_SOFT_M, unless that is too fine to print. */
export function softenMetres({ sideKm, widthMm, fixedDensity }) {
  const printable = (DENSITY_SOFT_MM * sideKm * 1000) / widthMm;
  return fixedDensity ? Math.max(DENSITY_FIXED_SOFT_M, printable) : printable;
}

/** softenMetres as tile pixels, at pixelM a pixel. */
export const softenPixels = (set, pixelM) => softenMetres(set) / pixelM;

/** The most ground to a mm of model (m) a fixed scale prints at DENSITY_FIXED_SOFT_M: 417 m, 50 km across 120 mm. */
export const DENSITY_FIXED_M_PER_MM = DENSITY_FIXED_SOFT_M / DENSITY_SOFT_MM;

/**
 * The zoom a print's people are read at: as fine as its grid, as the terrain
 * is. On a fixed scale it follows the ground averaged over and not the grid,
 * so a small or coarse print reads the same people as a big fine one: as fine
 * as the data within DENSITY_FIXED_SOFT_M, and past it, where only prints at
 * one map scale compare, half the averaging, about what a fitted print reads.
 */
export function densityZoom(centre, set, frames) {
  const softM = softenMetres(set), spacingM = softM > DENSITY_FIXED_SOFT_M ? softM / 2 : DENSITY_FIXED_SOFT_M / 5;
  const cells = set.fixedDensity ? Math.ceil((set.sideKm * 1000) / spacingM) : set.cells;
  return Math.min(printZoom(centre, set.sideKm, cells, undefined, frames), DENSITY_ZOOM_MAX);
}

/**
 * The softening's radius in pixels at each pixel row y of zoom z, as a
 * function of it. A pixel covers less ground away from the equator, so on a
 * projected print, which can run from one to the pole, the radius grows to
 * stay the same on the model (DENSITY_SOFT_MM, or a fixed scale's more). A print even in degrees keeps the one at
 * its middle (pixelM).
 */
export function softenRadius(set, pixelM, z, projected) {
  if (!projected) { const r = softenPixels(set, pixelM); return () => r; }
  // half a tile at most, which only the last rows by a pole could pass
  return (y) => Math.min(128, softenPixels(set, pixelMetres(tileToLonLat(0, Math.max(0, Math.min(2 ** z, y / 256)), z).lat, z)));
}

const reach = (radius) => (radius < 0.5 ? 0 : Math.ceil(radius));
/** How far the softening of a point on row y reads, counting the rows it takes in, whose own radius may be larger. */
const reachFrom = (radius, y) => {
  const m = reach(radius(y));
  return m && Math.max(m, reach(radius(y - m)), reach(radius(y + m)));
};

/** Every tile densityGrid reads for these pixels: the ones under them and the ones its softening reaches into, so pieces agree along a seam. */
export function densityTiles({ xs, ys }, z, radius) {
  const m = ys.map((y) => reachFrom(radius, y)), seen = new Map();
  for (const [a, b] of m.some((v) => v) ? [[-1, -1], [1, -1], [-1, 1], [1, 1]] : [[0, 0]]) {
    for (const t of pixelTiles({ xs: xs.map((v, k) => v + a * m[k]), ys: ys.map((v, k) => v + b * m[k]) }, z)) seen.set(`${t.x}/${t.y}`, t);
  }
  return [...seen.values()];
}

/** Each row, then each column, of a w x h raster averaged with the weights in its row's kernel (whose middle is the point itself). */
function blur(src, w, h, kernels) {
  let from = src;
  for (const [step, last] of [[1, w], [w, h]]) {
    const to = new Float32Array(w * h);
    for (let k = 0; k < to.length; k++) {
      const row = Math.floor(k / w), p = step === 1 ? k - row * w : row, kernel = kernels[row], m = (kernel.length - 1) / 2;
      let s = 0;
      for (let d = Math.max(-m, -p); d <= Math.min(m, last - 1 - p); d++) s += from[k + d * step] * kernel[d + m];
      to[k] = s;
    }
    from = to;
  }
  return from;
}

/**
 * People per km2 at each of a print's points (pixels from core.gridPixels),
 * NaN on water. tiles is a Map from "z/x/y" to parseDensityTile's grids, those
 * densityTiles lists; one missing is water. Each point is the average of the
 * land within about radius(y) pixels (softenRadius), weighted to the middle. Water counts
 * neither as people nor as empty ground, so a crowded shore isn't thinned by
 * the sea beside it, and the coast stays as sharp as the data.
 */
export function densityGrid(tiles, { xs, ys }, z, radius) {
  const n = 2 ** z, m = ys.reduce((most, y) => Math.max(most, reachFrom(radius, y)), 0);
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (let k = 0; k < xs.length; k++) {
    if (xs[k] < left) left = xs[k];
    if (xs[k] > right) right = xs[k];
    if (ys[k] < top) top = ys[k];
    if (ys[k] > bottom) bottom = ys[k];
  }
  left = Math.floor(left) - m - 1; top = Math.floor(top) - m - 1;
  const w = Math.ceil(right) + m + 2 - left, h = Math.ceil(bottom) + m + 2 - top;
  const people = new Float32Array(w * h), land = new Float32Array(w * h);
  for (let ty = Math.floor(top / 256); ty * 256 < top + h; ty++) {
    for (let tx = Math.floor(left / 256); tx * 256 < left + w; tx++) {
      const tile = tiles.get(`${z}/${((tx % n) + n) % n}/${ty}`);
      if (!tile) continue;
      for (let gy = Math.max(top, ty * 256); gy < Math.min(top + h, (ty + 1) * 256); gy++) {
        for (let gx = Math.max(left, tx * 256); gx < Math.min(left + w, (tx + 1) * 256); gx++) {
          const v = tile[(gy - ty * 256) * 256 + gx - tx * 256];
          if (v >= 0) { const k = (gy - top) * w + gx - left; people[k] = v; land[k] = 1; }
        }
      }
    }
  }
  let sums = people, weights = land;
  if (m) {
    const kernels = Array.from({ length: h }, (_, row) => {
      const r = radius(top + row + 0.5), half = reach(r);
      return Array.from({ length: 2 * half + 1 }, (_, i) => (half ? Math.exp(-2 * ((i - half) / r) ** 2) : 1));
    });
    sums = blur(people, w, h, kernels);
    weights = blur(land, w, h, kernels);
  }
  return Array.from(xs, (x, k) => {
    const fx = x - 0.5 - left, fy = ys[k] - 0.5 - top, i = Math.floor(fx), j = Math.floor(fy), tx = fx - i, ty = fy - j, q = j * w + i;
    const at = (g) => (g[q] * (1 - tx) + g[q + 1] * tx) * (1 - ty) + (g[q + w] * (1 - tx) + g[q + w + 1] * tx) * ty;
    return at(land) < 0.5 ? NaN : at(sums) / at(weights);
  });
}

/** Empty land stands this far over water (mm), so a coast shows where nobody lives. */
export const DENSITY_LAND_MM = 0.8;
/** The tallest point is worth at least this many people per km2, so the full height is never one farmhouse in a desert. */
export const DENSITY_PEAK_MIN = 100;

/** The lowest and highest people per km2 over a print's grids (used as in core.printHeights), and whether any of it is water. */
export function densitySpan(grids, used = null) {
  let low = Infinity, high = 0, water = false;
  for (const grid of grids) {
    for (let k = 0; k < grid.length; k++) {
      if (used && !used[k]) continue;
      if (Number.isNaN(grid[k])) { water = true; continue; }
      if (grid[k] < low) low = grid[k];
      if (grid[k] > high) high = grid[k];
    }
  }
  return { low: Number.isFinite(low) ? low : 0, high, water };
}

/**
 * How far d people per km2 stand over empty land, 0 to 1 of the tallest
 * point's height at peak. Density runs from none to 50,000 and more, so as it
 * is, one city would be a spike on a flat plate: 'root' takes the square root
 * (four times the people, twice the height) and 'log' the logarithm (ten times
 * the people, one step up), which lifts towns and farmland more still.
 */
export function densityShare(d, peak, scale = 'root') {
  if (!DENSITY_SCALES[scale]) throw new Error(`no density scale called ${scale}`);
  const top = Math.max(peak, DENSITY_PEAK_MIN);
  return scale === 'log' ? Math.log1p(d) / Math.log1p(top) : Math.sqrt(d / top);
}

/**
 * How far d people per km2 stand over empty land (mm) on a print whose most
 * crowded point is high: a share of tallMm, or with a fixedDensity, the same
 * on every print, that many people per km2 at DENSITY_FIXED_MM and the rest
 * by the density scale, with no cap.
 */
export function densityMm(d, { densityScale, tallMm, fixedDensity }, high) {
  return fixedDensity ? DENSITY_FIXED_MM * densityShare(d, fixedDensity, densityScale) : tallMm * densityShare(d, high, densityScale);
}

/** A fixed scale's tallest point under this (mm) is a nearly flat print: a few layers. */
export const DENSITY_FLAT_MM = 2;
/** And over this (mm) it is a slow print of thin towers. */
export const DENSITY_TOWER_MM = 60;

/** What to watch for in a fixed scale's tallest point: 'flat', 'tall' or null. It is only told, never capped, as a cap would break the comparison. */
export const fixedHeightNote = (peakMm) => (peakMm < DENSITY_FLAT_MM ? 'flat' : peakMm > DENSITY_TOWER_MM ? 'tall' : null);

/** fixedHeightNote in words for a print whose most crowded point is high, with what to change only where the menu has it, or ''. */
export function fixedHeightAdvice(set, high) {
  const note = fixedHeightNote(densityMm(high, set, high));
  if (note === 'flat') {
    if (!high) return 'Nobody lives here in the data, so it is flat at any number.';
    return `That is nearly flat${set.fixedDensity > Math.min(...DENSITY_FIXED) ? ': a smaller number stands taller, if the other prints use it too' : ', and no smaller number is offered'}.`;
  }
  if (note === 'tall') {
    return `That is tall for a print, with thin towers, and nothing is cut off${set.fixedDensity < Math.max(...DENSITY_FIXED) ? ': a larger number stands lower, if the other prints use it too' : ''}.`;
  }
  return '';
}

/**
 * A density grid as the metres core.printHeights takes, at a height stretch
 * of 1: water at 0, as the sea is, and land above it, empty land
 * DENSITY_LAND_MM up on the model and the people over that (densityMm). So
 * whatever a print does with the sea and the land (the shoreline, roads,
 * lakes, a stamp) works on it unchanged. lowM is what the base goes under: on
 * a fixed scale the water's level even without water, so empty land is as
 * high on every print with the same base.
 */
export function densityHeights(grid, set, { high, water }) {
  const metresPerMm = (set.sideKm * 1000) / set.widthMm;
  return {
    heights: grid.map((d) => (Number.isNaN(d) ? 0 : (DENSITY_LAND_MM + densityMm(d, set, high)) * metresPerMm)),
    lowM: water || set.fixedDensity ? 0 : DENSITY_LAND_MM * metresPerMm,
  };
}

/**
 * What heights over empty land mean, as [people per km2, mm]: each power of
 * ten the print reaches, and its peak. The tens are of people per unitKm2,
 * so a key in square miles has round numbers too.
 */
export function densityKey(set, high, unitKm2 = 1) {
  const steps = [];
  for (let d = 10 / unitKm2; d < high * 0.8; d *= 10) steps.push(d);
  return [...steps, high].map((d) => [d, densityMm(d, set, high)]);
}

/** What a population print's label says of its scale (core.labelLines): its peak, and how high that really stands, which under DENSITY_PEAK_MIN is less than tallMm. A fixed scale's label gives the scale instead. */
export function densityLabel(set, high) {
  return { peakDensity: high, peakMm: densityMm(high, set, high) };
}

/** People per km2 to about three figures: 0.12, 4.5, 38, 1,230, 48,900. */
export function formatDensity(d) {
  return Number(d.toPrecision(d < 1 ? 2 : 3)).toLocaleString('en-US');
}
