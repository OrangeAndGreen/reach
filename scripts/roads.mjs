// Makes the motorways the Print tab downloads for prints past core.OSM_ROADS_MAX_KM, src/roads-motorways.json,
// from Natural Earth's 1:10m roads (public domain): node scripts/roads.mjs
// Prepared as scripts/borders.mjs prepares the borders, whose release, folder and simplifying it uses. The roads are a
// 50 MB download, kept in output/natural-earth. A road along the coast or over the sea is a road, so none is cut.
import { pathToFileURL } from 'node:url';
import * as core from '../src/core.js';
import { joinBorders, layer, packBorder, writeLines } from './borders.mjs';

/**
 * The motorways in Natural Earth's roads layer, as { zoom, line }, as
 * borders.mjs' layerLines gives borders: its expressways, and the few stretches
 * of US interstate it doesn't count as one. Ferries are left out.
 */
export function motorwayLines(geojson) {
  const out = [];
  for (const { properties: p, geometry: g } of geojson.features) {
    if (!g || !(p.expressway || p.level === 'Interstate') || /^Ferry/.test(p.type)) continue;
    for (const line of g.type === 'LineString' ? [g.coordinates] : g.coordinates) if (line.length > 1) out.push({ zoom: p.min_zoom ?? 0, line });
  }
  return out;
}

async function main() {
  const read = motorwayLines(await layer('ne_10m_roads'));
  writeLines(core.FAR_ROADS.file, joinBorders(read).map(packBorder).filter(Boolean), read);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
