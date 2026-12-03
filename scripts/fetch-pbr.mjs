// Downloads the CC0 ambientCG 1K-JPG sets named in scripts/texture-sources.json (`scanned` and the street `ground` map) into data/tex-src/pbr/<id>/.
// Existing folders are skipped. Needs network and the `unzip` command.
// Usage: npm run fetch-pbr
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sources = JSON.parse(readFileSync(resolve(root, 'scripts/texture-sources.json'), 'utf8'));
const ids = [...new Set([...Object.values(sources.scanned), ...Object.values(sources.ground ?? {})])];

for (const id of ids) {
  const dir = resolve(root, 'data/tex-src/pbr', id);
  if (existsSync(dir) && readdirSync(dir).some((f) => f.endsWith('_Color.jpg'))) {
    console.log(`skip ${id} (present)`);
    continue;
  }
  const url = `https://ambientcg.com/get?file=${id}_1K-JPG.zip`;
  const res = await fetch(url, { headers: { 'User-Agent': 'texture-build-script/1.0' }, redirect: 'follow' });
  if (!res.ok) throw new Error(`${id}: HTTP ${res.status} from ${url}`);
  mkdirSync(dir, { recursive: true });
  const zip = resolve(dir, `${id}.zip`);
  writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
  execFileSync('unzip', ['-o', '-q', zip, '-d', dir]);
  rmSync(zip);
  const files = readdirSync(dir);
  for (const need of ['_Color.jpg', '_NormalGL.jpg', '_Roughness.jpg']) {
    if (!files.some((f) => f.endsWith(need))) throw new Error(`${id}: no *${need} in zip (got ${files.join(', ')})`);
  }
  console.log(`ok   ${id}`);
}
