// Generates the landmark swatches data/tex-src/gen/<surface>.png from the reference photos in
// data/texture-refs/<surface>/*.jpg (local only, gitignored) via baoyu-image-gen with the codex-cli
// provider. Existing outputs are skipped. Costs image-generation quota: run deliberately.
// Prompt files data/tex-src/gen/prompts/<surface>.md are written from the merged texture sources
// only when missing, so hand-edited prompts survive.
// Usage: npm run gen-textures
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTextureSources } from './texture-math.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sources = readTextureSources(root);
const genDir = resolve(root, 'data/tex-src/gen');
const promptDir = resolve(genDir, 'prompts');
const main = resolve(homedir(), '.claude/skills/baoyu-image-gen/scripts/main.ts');
mkdirSync(promptDir, { recursive: true });

const promptFor = (surface, description, span) =>
  `Seamless tileable ${span ? 'front-on' : 'top-down'} material swatch, square, flat even lighting, no shadows, no perspective, no borders, no text, no vignette. ` +
  `Every edge must continue into the opposite edge when repeated. Surface: ${surface}. ${description} ` +
  (span ? `The square swatch covers exactly ${span} metres horizontally and ${span} metres vertically. ` : '') +
  `Match the look of the reference photos as they appear today, but show only the surface texture itself, filling the whole frame.\n`;

let failed = 0;
for (const { surface, description, refs: referenceDir = surface, span } of Object.values(sources.generated)) {
  const out = resolve(genDir, `${surface}.png`);
  if (existsSync(out)) {
    console.log(`skip ${surface} (present)`);
    continue;
  }
  const prompt = resolve(promptDir, `${surface}.md`);
  if (!existsSync(prompt)) writeFileSync(prompt, promptFor(surface, description, span));
  const refDir = resolve(root, 'data/texture-refs', referenceDir);
  const refs = existsSync(refDir)
    ? readdirSync(refDir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort().map((f) => resolve(refDir, f))
    : [];
  const args = [main, '--provider', 'codex-cli', '--ar', '1:1'];
  if (refs.length) args.push('--ref', ...refs);
  args.push('--promptfiles', prompt, '--image', out);
  console.log(`gen  ${surface} (${refs.length} refs)`);
  const r = spawnSync('bun', args, { stdio: 'inherit', cwd: root });
  if (r.status !== 0) {
    failed++;
    console.error(`FAILED ${surface} (exit ${r.status})`);
  }
}
if (failed) process.exit(1);
