// The edit's command line (see trailer/edit.ts). Pure, so it can be tested.
import path from 'node:path';

export interface EditOptions {
  /** Capture run directories, in the order given. */
  runs: string[];
  out: string;
  preview: boolean;
  /** Which film: v1's 78 s cut (the default) or v2's 95 s one. */
  cut: 'v1' | 'v2';
  /** Preview only: a window no run has becomes a labelled slate and a bill part that is missing is left out. */
  allowMissing: boolean;
  score?: string;
  beats?: string;
  preset?: string;
}

const USAGE = 'usage: npx tsx trailer/edit.ts --run <capture-run-dir> [--run <another>] [--cut v1|v2] [--score <audio> --beats <beats.json>] [--preview [--allow-missing]] [--preset <x264 preset>] --out <new dir>';

export function parseEditArgs(argv: string[]): EditOptions {
  const o: Partial<EditOptions> & { runs: string[] } = { runs: [], preview: false, allowMissing: false, cut: 'v1' };
  for (let i = 0; i < argv.length; i++) {
    const eq = argv[i].indexOf('=');
    const flag = eq < 0 ? argv[i] : argv[i].slice(0, eq);
    const inline = eq < 0 ? undefined : argv[i].slice(eq + 1);
    const value = () => inline ?? argv[++i];
    switch (flag) {
      case '--run': o.runs.push(value()); break;
      case '--out': o.out = value(); break;
      case '--score': o.score = value(); break;
      case '--beats': o.beats = value(); break;
      case '--preset': o.preset = value(); break;
      case '--preview': o.preview = true; break;
      case '--allow-missing': o.allowMissing = true; break;
      case '--cut': {
        const v = value();
        if (v !== 'v1' && v !== 'v2') throw new Error(`--cut must be v1 or v2, not "${v}"`);
        o.cut = v;
        break;
      }
      default: throw new Error(`unknown argument "${argv[i]}"\n${USAGE}`);
    }
  }
  if (!o.runs.length) throw new Error(`--run <capture-run-dir> is required\n${USAGE}`);
  if (!o.out) throw new Error(`--out <new dir> is required\n${USAGE}`);
  const resolved = o.runs.map((r) => path.resolve(r));
  const dup = resolved.find((r, i) => resolved.indexOf(r) !== i);
  if (dup) throw new Error(`--run ${path.relative('.', dup) || dup} is given twice`);
  if (o.allowMissing && !o.preview) throw new Error('--allow-missing is for a preview: a final edit refuses missing windows and bill parts');
  if (o.cut === 'v2' && (o.score || o.beats)) throw new Error('--score and --beats are for the v1 cut: v2 has no 95 s score yet');
  return o as EditOptions;
}
