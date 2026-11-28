// Writes public/version.json with the commit being built, so a deployment can be matched to a commit.
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

let commit = process.env.VERCEL_GIT_COMMIT_SHA ?? 'unknown';
try {
  commit = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
} catch {
  // no git (e.g. a remote build without .git): keep the env value or 'unknown'
}
writeFileSync(new URL('../public/version.json', import.meta.url), JSON.stringify({ commit, builtAt: new Date().toISOString() }) + '\n');
