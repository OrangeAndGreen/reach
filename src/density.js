// density.js - the population density surface: WorldPop's grid read as map
// tiles, softened to what a printer can draw, and turned into heights a print
// takes in place of the terrain's. Pure: app.js does the fetching.
import { pixelTiles, DENSITY_SCALES } from './core.js';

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

/** Where one 256 x 256 tile of people per km2 comes from: raw floats, then a bit a pixel for where there is data. */
export function densityTileUrl(z, x, y) {
  const side = (2 * WORLD_M) / 2 ** z;
  const bbox = [x * side - WORLD_M, WORLD_M - (y + 1) * side, (x + 1) * side - WORLD_M, WORLD_M - y * side].join(',');
  return `${SERVICE}${z <= DENSITY_COARSE_ZOOM ? '1km' : '100m'}/ImageServer/exportImage?bbox=${bbox}&bboxSR=3857&imageSR=3857&size=256,256`
    + `&pixelType=F32&format=bip&interpolation=RSP_BilinearInterpolation&f=image&time=${Date.UTC(DENSITY_YEAR, 0, 1)}`;
}

const TILE_PX = 256 * 256;
/**
 * A tile's reply (an ArrayBuffer) as 256 x 256 people per km2, NaN where
 * WorldPop has no data, which is the sea, big lakes and wide rivers. Throws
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

/** How far either side of a point (mm on the model) people are averaged over, so a crowded block is a tower wide enough to print and not a needle. */
export const DENSITY_SOFT_MM = 1.2;

/** DENSITY_SOFT_MM as tile pixels, for a print widthMm across sideKm of ground at pixelM a pixel. */
export const softenPixels = ({ sideKm, widthMm }, pixelM) => (DENSITY_SOFT_MM * sideKm * 1000) / widthMm / pixelM;

const reach = (radius) => (radius < 0.5 ? 0 : Math.ceil(radius));

/** Every tile densityGrid reads for these pixels: the ones under them and the ones its softening reaches into, so pieces agree along a seam. */
export function densityTiles({ xs, ys }, z, radius) {
  const m = reach(radius), seen = new Map();
  for (const [dx, dy] of m ? [[-m, -m], [m, -m], [-m, m], [m, m]] : [[0, 0]]) {
    for (const t of pixelTiles({ xs: xs.map((v) => v + dx), ys: ys.map((v) => v + dy) }, z)) seen.set(`${t.x}/${t.y}`, t);
  }
  return [...seen.values()];
}

/** Each row, then each column, of a w x h raster averaged with the weights in kernel (its middle is the point itself). */
function blur(src, w, h, kernel) {
  const m = (kernel.length - 1) / 2;
  let from = src;
  for (const [step, last, at] of [[1, w, (k) => k % w], [w, h, (k) => Math.floor(k / w)]]) {
    const to = new Float32Array(w * h);
    for (let k = 0; k < to.length; k++) {
      const p = at(k);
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
 * land within about radius pixels, weighted to the middle. Water counts
 * neither as people nor as empty ground, so a crowded shore isn't thinned by
 * the sea beside it, and the coast stays as sharp as the data.
 */
export function densityGrid(tiles, { xs, ys }, z, radius) {
  const n = 2 ** z, m = reach(radius);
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
    const kernel = Array.from({ length: 2 * m + 1 }, (_, i) => Math.exp(-2 * ((i - m) / radius) ** 2));
    sums = blur(people, w, h, kernel);
    weights = blur(land, w, h, kernel);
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
 * A density grid as the metres core.printHeights takes, at a height stretch
 * of 1: water at 0, as the sea is, and land above it, empty land
 * DENSITY_LAND_MM up on the model and the tallest point tallMm over that. So
 * whatever a print does with the sea and the land (the shoreline, roads,
 * lakes, a stamp) works on it unchanged. lowM is what the base goes under.
 */
export function densityHeights(grid, { sideKm, widthMm, densityScale, tallMm }, { high, water }) {
  const metresPerMm = (sideKm * 1000) / widthMm;
  return {
    heights: grid.map((d) => (Number.isNaN(d) ? 0 : (DENSITY_LAND_MM + tallMm * densityShare(d, high, densityScale)) * metresPerMm)),
    lowM: water ? 0 : DENSITY_LAND_MM * metresPerMm,
  };
}

/**
 * What heights over empty land mean, as [people per km2, mm]: each power of
 * ten the print reaches, and its peak. The tens are of people per unitKm2,
 * so a key in square miles has round numbers too.
 */
export function densityKey({ densityScale, tallMm }, high, unitKm2 = 1) {
  const steps = [];
  for (let d = 10 / unitKm2; d < high * 0.8; d *= 10) steps.push(d);
  return [...steps, high].map((d) => [d, tallMm * densityShare(d, high, densityScale)]);
}

/** People per km2 to about three figures: 0.12, 4.5, 38, 1,230, 48,900. */
export function formatDensity(d) {
  return Number(d.toPrecision(d < 1 ? 2 : 3)).toLocaleString('en-US');
}
