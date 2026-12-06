// Fixtures: the windows a capture run holds, as the edit reads them (not a test file: vitest only collects *.test.ts).
import type { WindowInfo } from '../../trailer/plan';
import { cutFrames, windowFrames } from '../../trailer/timeline';

export const V1_RUN = { run: '2026-12-05T14-38-07-625Z', runManifestSha256: 'manifest-v1' };
export const NEW_RUN = { run: '2026-12-07T10-00-00-000Z', runManifestSha256: 'manifest-nc' };

export const V1_SECONDS: Record<string, number> = {
  S1: 4, S2: 12, S3a: 2.5, S3b: 2.5, S3c: 2.5, S3d: 2.5, S4: 3, S5: 5, S6a: 5, S6b: 5,
  S7a: 2.2, S7b: 2.2, S7c: 2.2, S7d: 2.2, S7e: 2.2, 'S7f-1': 1.5, 'S7f-2': 1.5, 'S7f-3': 1.5, S8: 8, S9: 4,
};
export const NEW_SECONDS: Record<string, number> = { N1: 6, N2: 10, C1: 10, C2: 6, C3: 8, C4: 4 };
const SESSION: Record<string, string> = { N1: 'N', N2: 'N', C1: 'C', C2: 'C', C3: 'C', C4: 'C' };

/** A full-quality clip has `clipStride` 1 and is 2560x1440; a preview's has 2 and is 960x540. */
export const windowAt = (id: string, seconds: number, who: typeof V1_RUN, clipStride: number, bill?: number): [string, WindowInfo] => {
  const cut = cutFrames(seconds);
  return [id, {
    id, session: SESSION[id] ?? (/^S[5-9]/.test(id) ? 'M' : 'D'), cutFrames: cut, windowFrames: windowFrames(cut), start: 1000,
    clip: `trailer/build/${who.run}/${id}/clip.mp4`, clipSha256: `sha-${who.run}-${id}`, clipFrames: windowFrames(cut) / clipStride, clipStride,
    size: clipStride === 1 ? { width: 2560, height: 1440 } : { width: 960, height: 540 },
    run: who.run, runManifestSha256: who.runManifestSha256, statsSha256: `stats-${who.run}-${id}`, bill,
  }];
};
export const v1Windows = (clipStride: number): Map<string, WindowInfo> =>
  new Map(Object.entries(V1_SECONDS).map(([id, s]) => windowAt(id, s, V1_RUN, clipStride, id === 'S9' ? 6_520_503_460 : undefined)));
export const newWindows = (clipStride: number, bills: Record<string, number> = { N2: 1_000_000, C4: 250_000 }): Map<string, WindowInfo> =>
  new Map(Object.entries(NEW_SECONDS).map(([id, s]) => windowAt(id, s, NEW_RUN, clipStride, bills[id])));
/** v1's windows at stride `a` and the new ones at stride `b`. */
export const both = (a: number, b: number): Map<string, WindowInfo> => new Map([...v1Windows(a), ...newWindows(b)]);
