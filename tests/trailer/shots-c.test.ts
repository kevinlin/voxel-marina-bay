import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ASPECT, FOV_DEG, MAX_DRONE_SPEED, cross, dist, inCentralView, lookPose, normalize, peakSpeed, sampleCamera, screenOf } from '../../trailer/camera';
import { clearanceProblems } from '../../trailer/clearance';
import { evaluateSpread, validateExpectations } from '../../trailer/payoff';
import { buildingFootprints } from '../../trailer/places';
import {
  C2_PLAN, C3_FALL_AZIMUTH, LAYOUTS, LYING_LENGTH, PODIUM_TOP, PRIMER, RING_Y, SUN_AT, c1Route, candidate, dominoNeighbours, goneSamples, lyingCentre, lyingMiddle, planC2, primerAim, streetEye, sunward, toppleSites, windowsC,
  type CandidateId,
} from '../../trailer/shots-c';
import { HANDLE, cutFrames, cutRange, scheduleActions, validateTimeline, windowFrames, windowRange } from '../../trailer/timeline';

const CANDIDATES: CandidateId[] = ['t3', 't2', 'one-shenton'];

type V3 = [number, number, number];

/**
 * What a COLS x ROWS grid of rays through the frame hits first, as shares of the frame: each building's side walls (keyed by its
 * footprint's index, so two unnamed buildings don't add up), the roofs, the ground at 2 m and the sky. The footprints are the OSM
 * ones extruded from the ground to their height; only those within `range` m of the eye are cast against.
 */
function frameShares(eye: V3, forward: V3, up: V3, cols = 32, rows = 18, range = 800): { wall: number; roof: number; ground: number; sky: number; perBuilding: Map<number, number> } {
  const right = cross(forward, up) as V3, tv = Math.tan((FOV_DEG * Math.PI) / 360), th = tv * ASPECT;
  const all = buildingFootprints();
  const near = all.flatMap((f, id) => {
    const xs = f.outer.map((q) => q[0]), zs = f.outer.map((q) => q[1]);
    const dx = Math.max(Math.min(...xs) - eye[0], 0, eye[0] - Math.max(...xs)), dz = Math.max(Math.min(...zs) - eye[2], 0, eye[2] - Math.max(...zs));
    return Math.hypot(dx, dz) < range ? [{ f, id }] : [];
  });
  const out = { wall: 0, roof: 0, ground: 0, sky: 0, perBuilding: new Map<number, number>() };
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const nx = ((c + 0.5) / cols) * 2 - 1, ny = 1 - ((r + 0.5) / rows) * 2;
    const d = normalize([forward[0] + right[0] * nx * th + up[0] * ny * tv, forward[1] + right[1] * nx * th + up[1] * ny * tv, forward[2] + right[2] * nx * th + up[2] * ny * tv] as V3);
    let best = d[1] < 0 ? (2 - eye[1]) / d[1] : Infinity, kind: 'wall' | 'roof' | 'ground' | 'sky' = d[1] < 0 ? 'ground' : 'sky', hit = -1;
    for (const { f, id } of near) {
      const n = f.outer.length;
      for (let i = 0; i < n; i++) {
        const a = f.outer[i], b = f.outer[(i + 1) % n], ex = b[0] - a[0], ez = b[1] - a[1], den = d[0] * ez - d[2] * ex;
        if (Math.abs(den) < 1e-9) continue;
        const t = ((a[0] - eye[0]) * ez - (a[1] - eye[2]) * ex) / den;
        if (t <= 0.5 || t >= best) continue;
        const u = ((a[0] - eye[0]) * d[2] - (a[1] - eye[2]) * d[0]) / den, y = eye[1] + d[1] * t;
        if (u < 0 || u > 1 || y < 2 || y > f.height) continue;
        best = t; kind = 'wall'; hit = id;
      }
      if (d[1] < 0 && eye[1] > f.height) {
        const t = (f.height - eye[1]) / d[1];
        if (t > 0.5 && t < best) {
          const px = eye[0] + d[0] * t, pz = eye[2] + d[2] * t;
          let inside = false;
          for (let i = 0, j = n - 1; i < n; j = i++) {
            const [xi, zi] = f.outer[i], [xj, zj] = f.outer[j];
            if (zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi) inside = !inside;
          }
          if (inside) { best = t; kind = 'roof'; hit = id; }
        }
      }
    }
    out[kind] += 1;
    if (kind === 'wall') out.perBuilding.set(hit, (out.perBuilding.get(hit) ?? 0) + 1);
  }
  const total = rows * cols;
  for (const k of ['wall', 'roof', 'ground', 'sky'] as const) out[k] /= total;
  for (const [id, v] of out.perBuilding) out.perBuilding.set(id, v / total);
  return out;
}

describe('the C2 plan', () => {
  const plan = planC2();
  const pose = (rel: number) => { const k = sampleCamera(plan.camera, rel); return lookPose(k.eye, k.target); };

  it('hovers 25 m up over Central Boulevard and keeps 8 m clear of every footprint', () => {
    expect(plan.eye[1]).toBe(25);
    expect(clearanceProblems('C2', plan.camera)).toEqual([]);
    expect(peakSpeed(plan.camera)).toBeLessThan(MAX_DRONE_SPEED);
  });

  it('selects the six tools in order inside the cut, meteor and air strike first, and ends on G', () => {
    const cut = { first: 30, end: 30 + cutFrames(6) };
    const selects = plan.actions.flatMap((a) => (a.do.kind === 'select' ? [{ at: a.at, tool: a.do.tool }] : []));
    expect(selects.map((s) => s.tool)).toEqual(['meteor', 'airstrike', 'rocket', 'cannon', 'satchel', 'charge']);
    for (const s of selects) expect(s.at >= cut.first && s.at < cut.end, s.tool).toBe(true);
    const uses = plan.actions.flatMap((a) => (a.do.kind === 'use' ? [{ at: a.at, tool: a.do.tool }] : []));
    expect(uses.slice(0, 2).map((u) => u.tool)).toEqual(['meteor', 'airstrike']);
    // every tool is selected before its first use
    for (const s of selects) expect(uses.find((u) => u.tool === s.tool)!.at, s.tool).toBeGreaterThan(s.at);
    const last = plan.actions[plan.actions.length - 1];
    expect(last.do.kind).toBe('detonate');
    expect(last.at).toBe(C2_PLAN.detonate);
    expect(last.at).toBeLessThan(cut.end);
  });

  it('has an expected impact for every weapon action, inside the window', () => {
    const count = (tool: string) => plan.impacts.filter((x) => x.tool === tool).length;
    expect(count('meteor')).toBe(1);
    expect(count('airstrike')).toBe(3);
    expect(count('rocket')).toBe(1);
    expect(count('cannon')).toBeGreaterThanOrEqual(5);
    expect(count('satchel')).toBe(1); // G logs one satchel sound for the three
    expect(count('charge')).toBe(1); // one charge_detonate per batch
    expect(validateExpectations([windowsC()[1]])).toEqual([]);
  });

  it('lands every satchel before G, and G inside the cut leaves the blast on screen', () => {
    for (const landing of plan.satchelLanding) expect(landing).toBeLessThan(C2_PLAN.detonate - 10);
    expect(C2_PLAN.detonate + 6).toBeLessThan(30 + cutFrames(6));
  });

  it('keeps every planned impact in the central view of its frame, within the framing targets', () => {
    for (const x of plan.impacts) {
      const frame = x.from + 3;
      const ps = pose(frame);
      expect(inCentralView(ps, x.p), `${x.tool} at ${x.from}`).toBe(true);
      const limit = { meteor: 110, satchel: 50, rocket: 40, cannon: 30, charge: 50, airstrike: Infinity }[x.tool];
      expect(dist(x.p, ps.eye), x.tool).toBeLessThanOrEqual(limit + 4); // the eye sits 25 m up: the lone cannon bores are 27-29 m away
    }
  });

  it('spreads the air strike across the frame (12%) and the charges in a group (15%)', () => {
    const strike = plan.impacts.filter((x) => x.tool === 'airstrike').map((x) => x.p);
    const first = plan.impacts.find((x) => x.tool === 'airstrike')!;
    expect(evaluateSpread({ min: 3, share: 0.12 }, strike, pose(first.from + 2)).pass).toBe(true);
    expect(evaluateSpread({ min: 4, share: 0.15, within: 50 }, plan.chargeSites, pose(C2_PLAN.detonate)).pass).toBe(true);
    const bores = plan.impacts.filter((x) => x.tool === 'cannon');
    expect(bores.length).toBeGreaterThanOrEqual(5);
    for (const b of bores) expect(dist(b.p, plan.eye)).toBeLessThanOrEqual(30);
  });
});

describe('the topple layouts', () => {
  it('knows the street each candidate must cross and the way it falls', () => {
    for (const id of CANDIDATES) {
      const c = candidate(id);
      expect(c.streetDistance).toBeGreaterThan(20);
      expect(Math.hypot(c.fall[0], c.fall[1])).toBeCloseTo(1, 6);
    }
    expect(candidate('t3').height).toBe(239);
    expect(candidate('t2').height).toBe(245);
    expect(candidate('one-shenton').height).toBe(214);
  });

  it('puts at most 24 charges on the street side of the base, each on the outline, outward normal pointing off the tower', () => {
    for (const id of CANDIDATES) {
      const c = candidate(id);
      for (const l of Object.values(LAYOUTS)) {
        const s = toppleSites(c, l);
        expect(s.charges.length, `${id} ${l.id}`).toBeLessThanOrEqual(24);
        expect(s.charges.length, `${id} ${l.id}`).toBeGreaterThan(0);
        expect(s.meteors.length).toBe(l.meteors);
        // the back strip is on the side away from the street: no skin charge sits behind the centroid
        for (const site of s.charges.slice(0, s.charges.length - l.core)) {
          const behind = (site.p[0] - c.centroid[0]) * c.fall[0] + (site.p[2] - c.centroid[1]) * c.fall[1];
          expect(behind, `${id} ${l.id}`).toBeGreaterThan(-c.height);
          expect(Math.hypot(site.n[0], site.n[2])).toBeCloseTo(1, 6);
        }
      }
    }
  });

  it('puts the ring layouts 2 to 4 m above the podium roof, centred on the street side', () => {
    expect(RING_Y - PODIUM_TOP).toBeGreaterThanOrEqual(2);
    expect(RING_Y - PODIUM_TOP).toBeLessThanOrEqual(4);
    for (const id of ['t3', 't2'] as const) {
      const c = candidate(id);
      for (const l of Object.values(LAYOUTS).filter((x) => x.id.startsWith('ring'))) {
        const s = toppleSites(c, l);
        for (const site of [...s.charges, ...s.meteors.map((m) => ({ ...m, p: [m.p[0], m.p[1] - 1, m.p[2]] as [number, number, number] }))]) expect(site.p[1], `${id} ${l.id}`).toBeCloseTo(RING_Y, 6);
        // heavy on the street side: the mean direction of the skin charges from the centroid points the way the tower falls
        const skin = s.charges.slice(0, s.charges.length - l.core);
        const mx = skin.reduce((a, q) => a + (q.p[0] - c.centroid[0]), 0) / skin.length, mz = skin.reduce((a, q) => a + (q.p[2] - c.centroid[1]), 0) / skin.length;
        expect((mx * c.fall[0] + mz * c.fall[1]) / Math.hypot(mx, mz), `${id} ${l.id}`).toBeGreaterThan(0.9);
      }
    }
  });

  it('streets the strip camera 150 m or more from the tower, 8 to 20 m up, on the tower street', () => {
    for (const id of CANDIDATES) {
      const c = candidate(id);
      const eye = streetEye(c);
      expect(eye[1]).toBeGreaterThanOrEqual(8);
      expect(eye[1]).toBeLessThanOrEqual(20);
      expect(Math.hypot(eye[0] - c.centroid[0], eye[2] - c.centroid[1])).toBeGreaterThanOrEqual(150);
    }
  });

  it('finds neighbours on the fall side', () => {
    expect(dominoNeighbours(candidate('t3')).map((n) => n.osm)).toContain('way/463858904');
    for (const id of CANDIDATES) for (const n of dominoNeighbours(candidate(id))) expect(n.height).toBeGreaterThanOrEqual(100);
  });
});

describe('session C', () => {
  const [c1, c2, c3, c4] = windowsC();
  const all = [c1, c2, c3, c4];
  const t3 = candidate('t3');
  const placements = c3.actions.filter((a) => a.do.kind === 'place');
  const view = (w: typeof c1, rel: number) => { const k = sampleCamera(w.camera, rel); return lookPose(k.eye, k.target); };

  it('has the four windows of the shot list, one camera frame per saved frame, HUD only in C2', () => {
    expect(all.map((w) => [w.id, w.session, w.kind, w.cut])).toEqual([
      ['C1', 'C', 'drone', cutFrames(10)], ['C2', 'C', 'pov', cutFrames(6)], ['C3', 'C', 'drone', cutFrames(8)], ['C4', 'C', 'drone', cutFrames(4)],
    ]);
    for (const w of all) expect(w.camera.frames, w.id).toBe(windowFrames(w.cut));
  });

  it('keeps every drone camera 8 m clear of tall footprints, handles included, and under 120 m/s', () => {
    for (const w of all) {
      expect(clearanceProblems(w.id, w.camera), w.id).toEqual([]);
      expect(peakSpeed(w.camera), `${w.id} peak m/s`).toBeLessThanOrEqual(MAX_DRONE_SPEED);
    }
  });

  it('sits on a valid timeline, declares nothing the runner would refuse, and has C4 follow C3 by 6 unsaved frames', () => {
    expect(validateTimeline(all)).toEqual([]);
    expect(validateExpectations(all)).toEqual([]);
    expect(c4.start - windowRange(c3).end).toBe(6);
  });

  describe('C1', () => {
    const first = sampleCamera(c1.camera, 0), last = sampleCamera(c1.camera, c1.camera.frames - 1);
    const heading = (w: typeof c1, rel: number) => { const k = sampleCamera(w.camera, rel); const d = [k.target[0] - k.eye[0], k.target[2] - k.eye[2]]; return Math.atan2(d[1], d[0]) * 180 / Math.PI; };

    it('starts over Central Boulevard near the Marina Way junction at 30 to 40 m, flying north-west', () => {
      expect(Math.hypot(first.eye[0] + 609, first.eye[2] - 631)).toBeLessThan(30);
      expect(first.eye[1]).toBeGreaterThanOrEqual(30);
      expect(first.eye[1]).toBeLessThanOrEqual(40);
      const d = sub2(sampleCamera(c1.camera, HANDLE + 60).eye, first.eye);
      expect(d[0]).toBeLessThan(0); // west
      expect(d[1]).toBeLessThan(0); // and north (z is south)
    });

    it('turns left into Shenton Way, and ends about 90 m up over Robinson Road looking south-west', () => {
      expect(last.eye[1]).toBeGreaterThanOrEqual(85);
      expect(last.eye[1]).toBeLessThanOrEqual(95);
      // Robinson Road's axis runs (-1261, 430) to (-1344, 563): the end is within 30 m of it, looking along it to the south-west
      const ax: [number, number] = [-83 / Math.hypot(83, 133), 133 / Math.hypot(83, 133)];
      const off = Math.abs((last.eye[0] + 1261) * ax[1] - (last.eye[2] - 430) * ax[0]);
      expect(off).toBeLessThan(30);
      const h = heading(c1, c1.camera.frames - 1);
      expect(h).toBeGreaterThan(105); // south-west is about 122 degrees (atan2(z, x)), Guoco Tower from here about 145
      expect(h).toBeLessThan(150);
      expect(last.target[1]).toBeLessThan(last.eye[1]); // looking down the street
      // the heading turned left at Raffles Quay: from north-west (about 217 degrees) round to south-west
      const canyon = Array.from({ length: c1.camera.frames }, (_, f) => f).find((f) => { const e = sampleCamera(c1.camera, f).eye; return Math.hypot(e[0] + 1153, e[2] - 446) < 12; })!;
      expect(canyon).toBeDefined();
      expect(heading(c1, canyon)).toBeGreaterThan(105);
      expect(heading(c1, canyon)).toBeLessThan(135);
    });

    it('holds the view south-west while the eye climbs over the block and comes back up Robinson Road', () => {
      // from the canyon's end on, the heading stays between south and west-south-west whatever the eye does
      const cut = cutRange(c1);
      for (let f = cut.end - 160; f < cut.end; f += 10) expect(heading(c1, f), `heading at ${f}`).toBeGreaterThan(105), expect(heading(c1, f), `heading at ${f}`).toBeLessThan(150);
      expect(sampleCamera(c1.camera, cut.end - 1).eye[1]).toBeGreaterThanOrEqual(85);
    });

    it('keeps every building wall under a third of the frame in the last 60 cut frames, with Guoco Tower and the street ahead', () => {
      const cut = cutRange(c1);
      let worst = 0;
      for (let f = cut.end - 60; f < cut.end; f += 10) {
        const k = sampleCamera(c1.camera, f), pose = lookPose(k.eye, k.target);
        const s = frameShares(k.eye as V3, pose.forward as V3, pose.up as V3);
        const top = Math.max(0, ...s.perBuilding.values());
        worst = Math.max(worst, top);
        expect(top, `biggest wall at ${f}`).toBeLessThan(1 / 3);
        // Guoco Tower (180 m, about (-1669, 724)), its top included, and a stretch of Robinson Road at its south-west end are in the frame
        for (const p of [[-1669, 120, 724], [-1669, 180, 724], [-1433, 2, 709]] as V3[]) {
          const sc = screenOf(pose, p)!;
          expect(Math.abs(sc.x) <= 0.95 && Math.abs(sc.y) <= 0.95, `${p} in view at ${f}`).toBe(true);
        }
      }
      expect(worst).toBeGreaterThan(0); // the cast hits something
    });

    it('fits the route in the cut at the flight speed, with the peak at or under 120 m/s', () => {
      const { length, cruise } = c1Route();
      expect(length).toBeGreaterThan(900);
      expect(length).toBeLessThan(1150);
      expect(cruise).toBeLessThanOrEqual(MAX_DRONE_SPEED);
      expect(Math.abs(peakSpeed(c1.camera) - cruise) / cruise).toBeLessThan(0.06); // the spline's slack, most of it in the turn back over the block
    });

    it('leaves no roll, and has no actions or checks', () => {
      for (let f = 0; f < c1.camera.frames; f += 20) { const k = sampleCamera(c1.camera, f); expect(lookPose(k.eye, k.target).up[1], `frame ${f}`).toBeGreaterThan(0.5); }
      expect(c1.actions).toEqual([]);
      expect(c1.checks).toEqual([]);
    });
  });

  describe('C2', () => {
    it('is the probed plan with the primer in front of it, and its checks all required', () => {
      const plan = planC2();
      expect(c2.camera).toEqual(plan.camera);
      expect(c2.impacts).toEqual(plan.impacts);
      expect(c2.actions.filter((a) => a.at >= 0)).toEqual(plan.actions);
      expect(c2.checks.every((c) => 'required' in c && c.required)).toBe(true);
      const impacts = c2.checks.find((c) => c.kind === 'impacts')!;
      expect(impacts).toMatchObject({
        eachOf: ['meteor', 'airstrike', 'rocket', 'cannon', 'satchel', 'charge'], within: { meteor: 110, satchel: 50, rocket: 40, cannon: 30 },
      });
      expect(c2.checks).toContainEqual({ kind: 'spread', tool: 'airstrike', min: 3, share: 0.12, required: true });
      expect(c2.checks).toContainEqual({ kind: 'spread', tool: 'charge', min: 4, share: 0.15, within: 50, required: true });
    });

    it('puts the primer in the unsaved gap, one cannon bore into the back face, well before the first aimed action', () => {
      const pre = c2.actions.filter((a) => a.at < 0);
      expect(pre.map((a) => a.do.kind)).toEqual(['select', 'use']);
      expect(pre.map((a) => a.at)).toEqual([PRIMER.select, PRIMER.use]);
      expect(c2.start + PRIMER.select).toBeGreaterThanOrEqual(windowRange(c1).end);
      const use = pre[1].do as Extract<(typeof pre)[number]['do'], { kind: 'use' }>;
      expect(use.tool).toBe('cannon');
      // the bore lands on the face away from the street, above the podium roof
      const aim = primerAim(t3);
      expect(use.aim).toEqual(aim);
      expect(aim[1]).toBeGreaterThan(PODIUM_TOP + 5);
      expect((aim[0] - t3.centroid[0]) * t3.fall[0] + (aim[2] - t3.centroid[1]) * t3.fall[1]).toBeLessThan(-15);
    });
  });

  describe('C3', () => {
    const g = c3.actions.find((a) => a.do.kind === 'detonate')!;

    it('places all 24 charges of ring-s40 in the unsaved frames before the window, after the gap that lets C2 settle', () => {
      expect(placements.length).toBe(24);
      const toppleSites_ = toppleSites(t3, LAYOUTS['ring-s40']).charges;
      expect(placements.map((a) => (a.do as { p: number[] }).p)).toEqual(toppleSites_.map((s) => s.p));
      const end = windowRange(c2).end;
      for (const a of placements) {
        const frame = c3.start + a.at;
        expect(a.at, 'before the window').toBeLessThan(0);
        expect(frame, 'after C2').toBeGreaterThanOrEqual(end);
      }
      expect(scheduleActions(all).filter((x) => x.window === 'C3' && x.action.kind === 'place').length).toBe(24);
      expect(Math.min(...c3.actions.map((a) => a.at))).toBe(-39);
      expect(c3.start - end).toBe(99);
      // no meteors, no primer: the charge select, the 24 placements and G
      expect(c3.actions.map((a) => a.do.kind).filter((k, i, a) => a.indexOf(k) === i)).toEqual(['select', 'place', 'detonate']);
      expect(c3.actions.filter((a) => a.do.kind === 'select').length).toBe(1);
      expect(placements.every((a) => a.at >= -31 && a.at <= -8)).toBe(true);
    });

    it('fires G at window frame 40 (cut frame 10), the only action inside the window', () => {
      expect(g.at).toBe(40);
      expect(c3.actions.filter((a) => a.at >= 0)).toEqual([g]);
    });

    it('checks that 60% of Tower 3 samples turn to air, read before C2 and after the primer woke the tower', () => {
      expect(c3.checks.length).toBe(1);
      const gone = c3.checks[0];
      expect(gone.kind).toBe('gone');
      if (gone.kind !== 'gone') return;
      expect(gone).toMatchObject({ required: true, share: 0.6, item: 'landmark:mbfc-t3' });
      expect(gone.points.length).toBeGreaterThan(100);
      expect(gone.min).toBe(Math.ceil(gone.points.length * 0.8));
      // the reference is C2's window frame 20: after the primer fires, before C2's first aimed action (the meteor at 36)
      expect(c3.start + gone.reference!).toBe(c2.start + PRIMER.reference);
      expect(PRIMER.reference).toBeGreaterThan(PRIMER.use + 60);
      expect(PRIMER.reference).toBeLessThan(36);
      expect(gone.reference!).toBeLessThan(-100);
    });

    it('samples the street half of the upper shaft: inside the outline, 52% to 85% of the height, clear of the primer by 30 m', () => {
      const pts = goneSamples(t3);
      const aim = primerAim(t3);
      for (const p of pts) {
        expect(p[1]).toBeGreaterThanOrEqual(0.52 * 239 - 4);
        expect(p[1]).toBeLessThanOrEqual(0.85 * 239 + 4);
      }
      const zs = pts.map((p) => p[2]);
      expect(Math.min(...zs) - 30).toBeGreaterThan(aim[2]);
    });

    it('has the street camera 8 to 20 m up and 150 m or more from the tower all the way, pushing in', () => {
      const eyes = Array.from({ length: c3.camera.frames }, (_, f) => sampleCamera(c3.camera, f).eye);
      for (const e of eyes) {
        expect(e[1]).toBeGreaterThanOrEqual(8);
        expect(e[1]).toBeLessThanOrEqual(20);
        expect(Math.hypot(e[0] - t3.centroid[0], e[2] - t3.centroid[1])).toBeGreaterThanOrEqual(150);
      }
      expect(dist(eyes[0], streetEye(t3))).toBeLessThan(1e-6);
      const near = (e: number[]) => Math.hypot(e[0] - t3.centroid[0], e[2] - t3.centroid[1]);
      expect(near(eyes[0]) - near(eyes[eyes.length - 1])).toBeGreaterThan(10);
    });

    it('keeps the crown in the central 80% of the frame through its swing, and the ring blast and the lying tower in frame', () => {
      // the crown as the V3b preview's footage puts it: window frame, metres out from the tower's middle, azimuth in degrees (atan2(z, x)), height
      const crown = (out: number, deg: number, h: number): [number, number, number] => [t3.centroid[0] + Math.cos((deg * Math.PI) / 180) * out, h, t3.centroid[1] + Math.sin((deg * Math.PI) / 180) * out];
      for (const [f, out, deg, h] of [[96, 64, 85, 229], [108, 76, 86, 226], [126, 85, 93, 221]]) {
        const s = screenOf(view(c3, f), crown(out, deg, h))!;
        expect(Math.abs(s.x), `crown x at ${f}`).toBeLessThanOrEqual(0.8);
        expect(Math.abs(s.y), `crown y at ${f}`).toBeLessThanOrEqual(0.8);
      }
      expect(C3_FALL_AZIMUTH).toBeGreaterThanOrEqual(85);
      expect(C3_FALL_AZIMUTH).toBeLessThanOrEqual(93);
      // a 219 m rod leaning 15 to 40 degrees along the real azimuth, from just after the crown has crossed the street to window frame 190
      for (const f of [100, 130, 160, 190]) {
        for (const lean of [15, 25, 40]) {
          const l = (lean * Math.PI) / 180;
          const s = screenOf(view(c3, f), crown(219 * Math.sin(l), C3_FALL_AZIMUTH, 20 + 219 * Math.cos(l)))!;
          expect(Math.abs(s.x), `rod x at ${f}, lean ${lean}`).toBeLessThanOrEqual(0.8);
          expect(Math.abs(s.y), `rod y at ${f}, lean ${lean}`).toBeLessThanOrEqual(0.8);
        }
      }
      // the ring's blast (y 20.5) as G fires and for the 5 frames after
      for (const f of [40, 45]) {
        const s = screenOf(view(c3, f), [t3.centroid[0], 20.5, t3.centroid[1]])!;
        expect(Math.abs(s.y), `ring at ${f}`).toBeLessThanOrEqual(0.8);
      }
      // the tower lying about 120 m long across the street, the last 4 s
      const [lx, lz] = lyingCentre(t3);
      for (const f of [300, 420, c3.camera.frames - 1]) {
        for (const m of [-60, 60]) {
          const s = screenOf(view(c3, f), [lx + t3.fall[0] * m, 8, lz + t3.fall[1] * m])!;
          expect(Math.abs(s.x), `lying ${m} at ${f}`).toBeLessThanOrEqual(1);
          expect(Math.abs(s.y), `lying ${m} at ${f}`).toBeLessThanOrEqual(1);
        }
      }
    });
  });

  describe('C4', () => {
    const [lx, lz] = lyingCentre(t3);

    it('has no actions or checks', () => {
      expect(c4.actions).toEqual([]);
      expect(c4.checks).toEqual([]);
    });

    it('is a wide drone 30 to 60 m up and 150 to 300 m out on the sunlit side of the fallen tower, drifting slowly', () => {
      const [mx, mz] = lyingMiddle(t3), [sx, sz] = sunward();
      const eyes = Array.from({ length: c4.camera.frames }, (_, f) => sampleCamera(c4.camera, f).eye);
      for (const e of eyes) {
        const out = Math.hypot(e[0] - mx, e[2] - mz);
        expect(e[1], 'height').toBeGreaterThanOrEqual(30);
        expect(e[1], 'height').toBeLessThanOrEqual(60);
        expect(out, 'out').toBeGreaterThanOrEqual(150);
        expect(out, 'out').toBeLessThanOrEqual(300);
        // within 30 degrees of the direction to the sun, seen from the tower's middle
        expect(((e[0] - mx) * sx + (e[2] - mz) * sz) / out, 'sun side').toBeGreaterThan(Math.cos((30 * Math.PI) / 180));
      }
      // slow: the eye moves under 40 m over the 4 s cut
      expect(dist(eyes[0], eyes[eyes.length - 1])).toBeLessThan(40);
    });

    it('keeps the 219 m lying tower spanning at least 40% of the frame width throughout, both ends in frame', () => {
      const [mx, mz] = lyingMiddle(t3), az = (C3_FALL_AZIMUTH * Math.PI) / 180;
      for (let f = 0; f < c4.camera.frames; f += 30) {
        const k = sampleCamera(c4.camera, f), pose = lookPose(k.eye, k.target);
        // the body's two ends, 8 m up
        const [a, b] = [-LYING_LENGTH / 2, LYING_LENGTH / 2].map((m) => screenOf(pose, [mx + Math.cos(az) * m, 8, mz + Math.sin(az) * m])!);
        expect(Math.abs(a.x) <= 1 && Math.abs(b.x) <= 1, `both ends in frame at ${f}`).toBe(true);
        expect(Math.abs(b.x - a.x) / 2, `span at ${f}`).toBeGreaterThanOrEqual(0.4);
      }
    });

    it('uses the sun of the game', () => {
      // src/render/scene.ts pulls in three's post-processing, so read the constant rather than import it
      const src = readFileSync('src/render/scene.ts', 'utf8');
      const m = /export const SUN = \{ elevationDeg: ([\d.]+), bearingDeg: ([\d.]+) \}/.exec(src)!;
      expect([SUN_AT.elevationDeg, SUN_AT.bearingDeg]).toEqual([Number(m[1]), Number(m[2])]);
      expect(Math.hypot(...sunward())).toBeCloseTo(1, 6);
    });
  });
});

function sub2(a: number[], b: number[]): [number, number] {
  return [a[0] - b[0], a[2] - b[2]];
}
