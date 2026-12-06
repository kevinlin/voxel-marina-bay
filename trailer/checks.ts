// A window's payoff checks (docs/specs/design_marketing-trailer.md, "Sessions and shots"; docs/specs/design_trailer-v2.md,
// "Payoff evidence"), judged from what the runner recorded while the window played. Pure: capture.ts feeds it.
import type { CameraPose, SoundEntry } from '../src/types';
import { ASPECT, FOV_DEG, cross, dist, dot, sub, type Vec3 } from './camera';
import {
  BLAST_SOUNDS, attributeImpacts, blastInFrame, dropInWindow, evaluateGone, evaluateImpacts, evaluateSpread, settled,
  type AttributedImpact, type CheckResult, type GoneReading,
} from './payoff';
import type { ShotWindow } from './shots';
import { HANDLE, WARMUP, windowFrames } from './timeline';

/** What the runner did for an action, by the window it belongs to. */
export interface ActionLog { rel: number; session: number; kind: string; tool?: string; detail?: string; ok: boolean }

/** What the runner recorded for one window. */
export interface CheckRecord {
  w: ShotWindow;
  /** The camera the page reported on each window frame. */
  poses: ReadonlyMap<number, CameraPose>;
  series: { top: { rel: number; value: number }[]; crown: { rel: number; value: number }[] };
  awake: { rel: number; value: number }[];
  actions: ActionLog[];
  /** What was read for each `gone` check, by the check's index in `w.checks`. */
  gone: ReadonlyMap<number, GoneReading>;
}

export interface CheckOutcome { name: string; required: boolean; result: CheckResult }

export interface WindowVerdict {
  checks: CheckOutcome[];
  /** The window's expected impacts that a logged blast was matched to, and the indexes of the ones none was. */
  impacts: { counted: AttributedImpact[]; missed: number[] };
}

/** Where `q` lands across the frame of `pose` (FOV 55 degrees, 16:9): x from -1 (left edge) to 1 (right edge); undefined behind the lens. */
function frameX(pose: CameraPose, q: Vec3): number | undefined {
  const d = sub(q, pose.eye);
  const depth = dot(d, pose.forward);
  if (!(depth > 0.1)) return undefined;
  return dot(d, cross(pose.forward, pose.up)) / (depth * Math.tan((FOV_DEG * Math.PI) / 360) * ASPECT);
}

export function evaluateChecks(rec: CheckRecord, sounds: SoundEntry[]): WindowVerdict {
  const { w } = rec;
  const frames = windowFrames(w.cut);
  const lastRel = frames - 1;
  const inWindow = sounds
    .map((s) => ({ name: s.name, p: s.p as Vec3 | undefined, rel: s.frame - WARMUP - w.start }))
    .filter((s) => s.rel >= 0 && s.rel < frames);
  const impacts = attributeImpacts(w.impacts ?? [], inWindow, { cut: w.cut, poseAt: (rel) => rec.poses.get(rel) });
  const out: CheckOutcome[] = [];
  w.checks.forEach((c, index) => {
    if (c.kind === 'blast') {
      const base = blastInFrame(inWindow, { names: c.names, frames, cut: w.cut, poseAt: (rel) => rec.poses.get(rel) });
      out.push({ name: 'blast in frame', required: c.required, result: base });
      if (c.within !== undefined || c.minHits !== undefined) {
        // close and stacked: blasts in the cut, in the central view, no farther than `within` m from that frame's camera
        const metres = base.hits.map((h) => ({ h, d: dist(h.p, rec.poses.get(h.rel)!.eye) })).filter(({ h }) => h.inCut);
        const near = metres.filter(({ d }) => c.within === undefined || d <= c.within);
        const need = c.minHits ?? 1;
        const frameCount = new Set(near.map(({ h }) => h.rel)).size; // one blast can log several sounds on a frame
        const range = metres.length ? `${Math.min(...metres.map((m) => m.d)).toFixed(0)}-${Math.max(...metres.map((m) => m.d)).toFixed(0)} m` : 'none in the cut';
        out.push({
          name: `blasts in the cut${c.within !== undefined ? ` within ${c.within} m` : ''}`,
          required: c.required,
          result: { pass: frameCount >= need, detail: `${frameCount} blast frames (needs ${need}) of ${new Set(metres.map(({ h }) => h.rel)).size} in the central view in the cut; distances ${range}${near.length ? `; at window frames ${[...new Set(near.map(({ h }) => h.rel))].join(', ')}` : ''}` },
        });
        if (c.spread !== undefined) {
          // a line across the frame: the first and the last blast of the cut, seen from the camera of the cut's last frame
          const blasts = base.hits.filter((h) => h.inCut && BLAST_SOUNDS.includes(h.name)).sort((a, b) => a.rel - b.rel);
          const pose = rec.poses.get(HANDLE + w.cut - 1);
          const xs = pose && blasts.length >= 2 ? [blasts[0], blasts[blasts.length - 1]].map((h) => frameX(pose, h.p)) : [];
          const inFrame = xs.length === 2 && xs.every((x) => x !== undefined && Math.abs(x) <= 1);
          const share = xs.length === 2 && xs[0] !== undefined && xs[1] !== undefined ? Math.abs(xs[1] - xs[0]) / 2 : 0;
          out.push({
            name: `blasts spread across the frame`,
            required: c.required,
            result: { pass: inFrame && share >= c.spread, detail: `first to last blast of the cut (window frames ${blasts.length ? `${blasts[0].rel} and ${blasts[blasts.length - 1].rel}` : 'none'}) span ${(share * 100).toFixed(0)}% of the frame's width on the cut's last frame (needs ${(c.spread * 100).toFixed(0)}%)${inFrame ? '' : '; an end is out of frame'}` },
          });
        }
      }
    } else if (c.kind === 'drop') {
      const series = c.what === 'T1' ? rec.series.top : rec.series.crown;
      out.push({ name: c.what === 'T1' ? 'trackedTop(T1) falls' : 'ir2CrownTop() falls', required: true, result: dropInWindow(series, c.min) });
    } else if (c.kind === 'gone') {
      const reading = rec.gone.get(index) ?? { activated: [], atReference: undefined, atEnd: undefined };
      out.push({ name: 'structure gone', required: c.required, result: evaluateGone({ points: c.points, min: c.min, share: c.share, item: c.item }, reading) });
    } else if (c.kind === 'impacts') {
      out.push({ name: 'attributed impacts', required: c.required, result: evaluateImpacts({ min: c.min, within: c.within, eachOf: c.eachOf }, impacts.counted) });
    } else if (c.kind === 'spread') {
      let points: Vec3[];
      let pose: CameraPose | undefined;
      let what: string;
      if (c.tool === 'charge') {
        // the charges this window places before its first detonation, through the camera of the frame the detonation fires on
        const detonation = w.actions.filter((a) => a.do.kind === 'detonate').map((a) => a.at).sort((a, b) => a - b)[0];
        // a charge is placed directly (`place`) or clicked on a surface like a player (`use` with the charge tool, aimed at a point)
        const site = (d: ShotWindow['actions'][number]['do']): Vec3 | undefined =>
          d.kind === 'place' ? d.p : d.kind === 'use' && d.tool === 'charge' && Array.isArray(d.aim) ? d.aim : undefined;
        points = w.actions.flatMap((a) => { const p = site(a.do); return p && (detonation === undefined || a.at < detonation) ? [p] : []; });
        pose = rec.poses.get(Math.max(0, detonation ?? lastRel)); // a detonation before the window is judged on its first frame
        what = `${points.length} charges placed before the detonation`;
      } else {
        // the tool's attributed impacts in the cut, through the camera of the cut's last frame
        points = impacts.counted.filter((i) => i.tool === c.tool && i.inCut).map((i) => i.p);
        pose = rec.poses.get(HANDLE + w.cut - 1);
        what = `${points.length} attributed ${c.tool} impacts in the cut`;
      }
      const result = evaluateSpread({ min: c.min, share: c.share, within: c.within }, points, pose);
      out.push({ name: `${c.tool} spread across the frame`, required: c.required, result: { pass: result.pass, detail: `${what}: ${result.detail}` } });
    } else {
      const first = rec.awake[0]?.value, last = rec.awake[rec.awake.length - 1]?.value;
      const a = settled(first ?? -1), b = settled(last ?? -1);
      out.push({ name: 'debris settled', required: true, result: { pass: a.pass && b.pass, detail: `awake ${first} on the first frame, ${last} on the last` } });
    }
  });
  const bad = rec.actions.filter((a) => !a.ok);
  if (rec.actions.some((a) => a.kind === 'place' || a.detail !== undefined)) {
    out.push({
      name: 'charges and hits landed where aimed',
      required: true,
      result: { pass: bad.length === 0, detail: bad.length === 0 ? `${rec.actions.filter((a) => a.kind === 'place' || a.detail !== undefined).length} placements checked` : bad.map((a) => `${a.kind} at window frame ${a.rel}: ${a.detail ?? 'refused'}`).join('; ') },
    });
  }
  return { checks: out, impacts };
}
