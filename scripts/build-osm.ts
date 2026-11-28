// Turns data/osm/raw.json into the compact data the skyline is built from. No network.
// Usage: npm run build-osm   (writes public/data/buildings.json and public/data/ground.json)
import { project } from '../src/geo/project';
import type { GroundData, Polygon, Vec2 } from '../src/types';
import { pointInPolygons, polygonArea } from '../src/world/ground';
import { buildFootprints, buildGroundWithStats, type OsmElement } from '../src/world/osm';

// tsconfig has no @types/node (package.json belongs to T1), so Node built-ins are loaded untyped.
const nodeImport = (name: string): Promise<any> => import(name);
const { mkdir, readFile, writeFile } = await nodeImport('node:fs/promises');
const { dirname, resolve } = await nodeImport('node:path');
const { fileURLToPath } = await nodeImport('node:url');
const proc = (globalThis as any).process;

const root: string = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = async <T>(p: string) => JSON.parse(await readFile(resolve(root, p), 'utf8')) as T;

const r2 = (n: number) => Math.round(n * 100) / 100; // centimetres
const ring = (r: Vec2[]): Vec2[] => r.map(([x, z]) => [r2(x), r2(z)]);
const poly = (p: Polygon): Polygon => ({ outer: ring(p.outer), holes: p.holes.map(ring) });

const raw = await readJson<{ elements: OsmElement[] }>('data/osm/raw.json');
const overrides = await readJson<Record<string, number>>('data/height-overrides.json');

const { footprints, stats } = buildFootprints(raw.elements, overrides);
const { ground, stats: gstats } = buildGroundWithStats(raw.elements);

const failures: string[] = [];
const ratio = stats.kept / stats.raw;
if (ratio < 0.9) failures.push(`kept ${(ratio * 100).toFixed(1)}% of raw buildings, need at least 90%`);
const bad = footprints.filter((f) => !(f.height > 0));
if (bad.length) failures.push(`${bad.length} footprints with height <= 0 (first: ${bad[0].osm})`);
const ids = new Set(footprints.map((f) => f.osm));
for (const id of Object.keys(overrides)) if (!ids.has(id)) failures.push(`override ${id} matches no kept footprint`);

const [bx, bz] = project(1.285, 103.858);
if (!pointInPolygons(ground.water, bx, bz) || pointInPolygons(ground.land, bx, bz)) failures.push('mid-bay (1.2850, 103.8580) is not water');
const [rx, rz] = project(1.2841, 103.8515);
if (!pointInPolygons(ground.land, rx, rz) || pointInPolygons(ground.water, rx, rz)) failures.push('Raffles Place is not land');

const out: GroundData = {
  land: ground.land.map(poly),
  water: ground.water.map(poly),
  parks: ground.parks.map(poly),
  construction: ground.construction.map(poly),
  roads: ground.roads.map((r) => ({ pts: ring(r.pts), width: r.width })),
};
const buildings = footprints.map((f) => ({ ...f, outer: ring(f.outer), holes: f.holes.map(ring) }));

await mkdir(resolve(root, 'public/data'), { recursive: true });
await writeFile(resolve(root, 'public/data/buildings.json'), JSON.stringify(buildings));
await writeFile(resolve(root, 'public/data/ground.json'), JSON.stringify(out));

const area = (ps: Polygon[]) => Math.round(ps.reduce((s, p) => s + polygonArea(p), 0));
console.log(`buildings: raw ${stats.raw}, kept ${stats.kept} (${(ratio * 100).toFixed(1)}%), footprints written ${buildings.length}`);
console.log(`  dropped: ${JSON.stringify(stats.dropped)}`);
console.log(`  heights: min ${Math.min(...footprints.map((f) => f.height))} m, max ${Math.max(...footprints.map((f) => f.height))} m, overrides applied ${Object.keys(overrides).length}`);
console.log(
  `ground: land ${out.land.length} polygons ${area(out.land)} m2, water ${out.water.length} polygons ${area(out.water)} m2, ` +
    `parks ${out.parks.length}, construction ${out.construction.length}, roads ${out.roads.length}`,
);
console.log(`  sea rings ${gstats.seaRings}, coastline chains ${gstats.coastlineChains}, small water dropped ${gstats.smallWaterDropped}`);

if (failures.length) {
  console.error('FAILED:\n  ' + failures.join('\n  '));
  proc.exit(1);
}
