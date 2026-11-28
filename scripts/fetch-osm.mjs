// Fetches raw OpenStreetMap data for the Marina Bay world box from Overpass.
// Usage: npm run fetch-osm   (writes data/osm/raw.json)
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const S = 1.274, N = 1.295, W = 103.844, E = 103.873; // keep in sync with WORLD_BOX in src/config.ts
const bbox = `${S},${W},${N},${E}`;

const ENDPOINTS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];

const both = (filter) => `way${filter}(${bbox});\n  relation${filter}(${bbox});`;
const query = `[out:json][timeout:180];
(
  ${both('["building"]')}
  ${both('["building:part"]')}
  ${both('["natural"="water"]')}
  ${both('["water"]')}
  ${both('["place"="sea"]')}
  way["natural"="coastline"](${bbox});
  ${both('["leisure"~"^(park|garden)$"]')}
  ${both('["landuse"~"^(grass|construction)$"]')}
  way["highway"](${bbox});
);
out geom;`;

const out = resolve(dirname(fileURLToPath(import.meta.url)), '../data/osm/raw.json');
const headers = {
  'Content-Type': 'application/x-www-form-urlencoded',
  'User-Agent': 'Mozilla/5.0 (compatible; osm-data-fetch/1.0)',
  Accept: 'application/json',
};

let lastErr;
for (const url of ENDPOINTS) {
  try {
    console.log(`Querying ${url} ...`);
    const res = await fetch(url, { method: 'POST', headers, body: 'data=' + encodeURIComponent(query),
      signal: AbortSignal.timeout(240_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (!Array.isArray(json.elements) || json.elements.length === 0) throw new Error('no elements in response');
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, JSON.stringify(json));
    const hasGeom = (e) => Array.isArray(e.geometry) || (e.members ?? []).some((m) => Array.isArray(m.geometry));
    const buildings = json.elements.filter((e) => e.tags?.building && hasGeom(e));
    const parts = json.elements.filter((e) => e.tags?.['building:part'] && !e.tags?.building && hasGeom(e));
    console.log(
      `Wrote ${out}: ${json.elements.length} elements, ${buildings.length} with a building tag and geometry ` +
        `(+ ${parts.length} building:part-only = ${buildings.length + parts.length})`,
    );
    process.exit(0);
  } catch (err) {
    lastErr = err;
    console.warn(`  failed: ${err.message}`);
  }
}
console.error('All Overpass endpoints failed:', lastErr?.message);
process.exit(1);
