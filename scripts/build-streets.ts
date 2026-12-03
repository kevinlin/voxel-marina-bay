// Offline build from the frozen OSM inputs and the exact land used by the game.
import { readFile, writeFile } from 'node:fs/promises';
import type { Footprint, GroundData } from '../src/types';
import type { OsmElement } from '../src/world/osm';
import { buildStreets, type OsmNode } from '../src/world/streets';

const file = (path: string) => new URL(`../${path}`, import.meta.url);
const readJson = async <T>(path: string): Promise<T> => JSON.parse(await readFile(file(path), 'utf8'));

const [raw, nodes, ground, buildings] = await Promise.all([
  readJson<{ elements: OsmElement[] }>('data/osm/raw.json'),
  readJson<{ elements: OsmNode[] }>('data/osm/nodes.json'),
  readJson<GroundData>('public/data/ground.json'),
  readJson<Footprint[]>('public/data/buildings.json'),
]);
const { data, bin, stats } = buildStreets(raw.elements, nodes.elements, ground, buildings);
const json = JSON.stringify(data);
const bytes = Buffer.byteLength(json);
const total = bytes + bin.byteLength;
const format = (counts: Record<string, number>) => Object.entries(counts).map(([kind, count]) => `${kind} ${count}`).join(', ');
console.log(`Junctions: ${stats.junctions}; dropped controls: ${stats.droppedControls}/${nodes.elements.length}`);
console.log(`Signs: ${format(stats.signs)}; park pole pads: ${stats.pavedPolePads}`);
console.log(`Markings: ${format(stats.markings)}`);
console.log(`Surface areas (m²): ${format(Object.fromEntries(Object.entries(stats.areas).map(([kind, area]) => [kind, Math.round(area)])))}`);
console.log(`Output bytes: streets.json ${bytes}, streets.bin ${bin.byteLength}, total ${total}`);
if (total > 8_000_000) throw new Error(`Street data is ${total} bytes, over the 8 MB budget`);
const controlled = new Set(data.signs.map(sign => sign.junction)).size;
if (controlled !== stats.junctions) throw new Error(`Only ${controlled}/${stats.junctions} junctions have controls`);

await writeFile(file('public/data/streets.json'), json);
await writeFile(file('public/data/streets.bin'), Buffer.from(bin.buffer, bin.byteOffset, bin.byteLength));
