// The capture runner's command line (see trailer/capture.ts). Pure, so it can be tested.
import { SESSION_IDS, type SessionId } from './shots';

export interface CaptureOptions {
  preview: boolean;
  probe: boolean;
  /** In the order they are played in the run. */
  sessions: SessionId[];
  only?: Set<string>;
  skipBuild: boolean;
  maxMinutes: number;
}

export function parseCaptureArgs(argv: string[]): CaptureOptions {
  const o: CaptureOptions = { preview: false, probe: false, sessions: ['D', 'M'], skipBuild: false, maxMinutes: 60 };
  let explicit: SessionId[] | undefined;
  for (let i = 0; i < argv.length; i++) {
    const eq = argv[i].indexOf('=');
    const flag = eq < 0 ? argv[i] : argv[i].slice(0, eq);
    const inline = eq < 0 ? undefined : argv[i].slice(eq + 1);
    const value = () => inline ?? argv[++i];
    switch (flag) {
      case '--preview': o.preview = true; break;
      case '--probe': o.probe = true; break;
      case '--session': {
        const names = (value() ?? '').split(',');
        const list: SessionId[] = [];
        for (const n of names) {
          if (!(SESSION_IDS as readonly string[]).includes(n)) throw new Error(`--session takes ${SESSION_IDS.join(', ')} or a comma list of them (--session N,C), not "${n}"`);
          if (list.includes(n as SessionId)) throw new Error(`--session names ${n} twice`);
          list.push(n as SessionId);
        }
        explicit = list;
        break;
      }
      case '--only': o.only = new Set(value().split(',').filter(Boolean)); break;
      case '--skip-build': o.skipBuild = true; break;
      case '--max-minutes': o.maxMinutes = Number(value()); break;
      default: throw new Error(`unknown argument "${argv[i]}"`);
    }
  }
  if (o.probe) {
    if (explicit && (explicit.length !== 1 || explicit[0] !== 'M')) throw new Error('--probe times session M (START_M in shots.ts); it cannot probe another session');
    o.sessions = ['M'];
  } else if (explicit) o.sessions = explicit;
  return o;
}
