import type { BackdropTiles } from '../render/backdrop-tiles';
import type { SimClient } from '../sim/client';
import type { ActivateItem, BackdropItemId, CarveShape, Footprint, Vec3 } from '../types';
import { closure } from '../world/activate';
import { BACKDROP_LANDMARKS, backdropFootprints } from '../world/registry';
import type { Aabb, BackdropIndex } from './raycast';
import { LEVELS } from '../config';

/** Metres above the land below which moving debris does not activate backdrop items (see forBoxes). */
const AT_GRADE = 3;

type Status = 'ok' | 'stale';
interface Pending {
  id: BackdropItemId;
  work: Promise<Status>;
  supports: Set<Pending>;
}

export class Activator {
  private readonly catalog = new Map<BackdropItemId, ActivateItem>();
  private readonly active = new Set<BackdropItemId>();
  private readonly pending = new Map<BackdropItemId, Pending>();
  private generation = 0;

  constructor(private readonly deps: {
    client: SimClient;
    tiles: BackdropTiles;
    index: () => BackdropIndex;
    footprints: Footprint[];
  }) {
    for (const footprint of backdropFootprints(deps.footprints)) {
      const id = `osm:${footprint.osm}`;
      const previous = this.catalog.get(id);
      if (previous?.kind === 'building') previous.footprints.push(footprint);
      else this.catalog.set(id, { id, kind: 'building', footprints: [footprint] });
    }
    for (const { id: landmark } of BACKDROP_LANDMARKS) {
      const id = `landmark:${landmark}`;
      this.catalog.set(id, { id, kind: 'landmark', landmark });
    }
  }

  bounds(id: BackdropItemId): Aabb | undefined { return this.deps.tiles.bounds(id); }

  /** An optional first-hit continuation runs inside the worker reply for its single target. */
  ensure(ids: BackdropItemId[]): Promise<Status>;
  ensure(ids: [BackdropItemId], onApplied: () => void): Promise<Status>;
  async ensure(ids: BackdropItemId[], onApplied?: () => void): Promise<Status> {
    const { client, index, tiles, footprints } = this.deps;
    const generation = this.generation;
    const apply = () => { if (this.generation === generation) onApplied?.(); };
    const existing = this.pending.get(ids[0]);
    if (onApplied && existing) {
      const reply = await this.join(existing, new Set(), apply);
      return !reply || 'stale' in reply || this.generation !== generation ? 'stale' : 'ok';
    }

    const requested: ActivateItem[] = [];
    const waits = new Set<Promise<Status>>();
    const joined = new Set<Pending>();
    const include = (id: BackdropItemId) => {
      const pending = this.pending.get(id);
      if (pending) {
        void this.join(pending, joined);
        waits.add(pending.work);
      }
      return !pending && !this.active.has(id);
    };
    for (const id of new Set(ids)) {
      const item = this.catalog.get(id);
      if (item && include(id)) requested.push(item);
    }

    const supports = new Set<Pending>();
    const items = closure(requested, {
      footprints, landmarks: BACKDROP_LANDMARKS, landmarkBounds: (id) => tiles.bounds(id),
    }).filter(({ id }) => {
      const pending = this.pending.get(id);
      if (pending) supports.add(pending);
      return include(id);
    });
    if (items.length) {
      const activated = items.map((item) => item.id);
      const work = client.activate(items, () => {
        if (this.generation !== generation) return;
        tiles.hide(activated);
        index().hide(activated);
        for (const id of activated) {
          this.active.add(id);
          this.pending.delete(id);
        }
        apply();
      }).then((reply): Status => 'stale' in reply || this.generation !== generation ? 'stale' : 'ok')
        .finally(() => {
          for (const id of activated) if (this.pending.get(id)?.work === work) this.pending.delete(id);
        });
      const batch = { id: activated[0], work, supports };
      for (const id of activated) if (!this.active.has(id)) this.pending.set(id, batch);
      waits.add(work);
    } else if (onApplied && this.active.has(ids[0])) apply();

    const statuses = await Promise.all(waits);
    return this.generation !== generation || statuses.includes('stale') ? 'stale' : 'ok';
  }

  forShapes(shapes: CarveShape[]): void {
    this.activateOverlaps(shapes.map(shapeBounds), true);
  }

  /**
   * Moving debris activates what it would otherwise pass through. Contact within AT_GRADE of the land is left out: at-grade
   * roads, ramps and plazas add nothing the ground collider does not already hold, and one of them (the Benjamin Sheares
   * approach, 71 m from T3) would otherwise rebuild a whole kilometre-long bridge mid-collapse.
   */
  forBoxes(boxes: Aabb[]): void {
    const floor = LEVELS.land + AT_GRADE;
    const above: Aabb[] = [];
    for (const { min, max } of boxes) if (max[1] > floor) above.push({ min: [min[0], Math.max(min[1], floor), min[2]], max });
    this.activateOverlaps(above, false);
  }

  activated(): BackdropItemId[] { return [...this.active].sort(); }
  busy(): boolean { return this.pending.size > 0; }
  async settled(): Promise<void> { await Promise.allSettled([...new Set(this.pending.values())].map((batch) => batch.work)); }

  reset(): void {
    this.generation++;
    this.active.clear();
    this.pending.clear();
    this.deps.tiles.showAll();
    this.deps.index().showAll();
  }

  /** A joined activation can move ahead of a carve during onApplied. Move its queued supports first. */
  private join(batch: Pending, seen: Set<Pending>, onApplied: () => void = () => {}) {
    if (seen.has(batch) || this.pending.get(batch.id) !== batch) return;
    seen.add(batch);
    for (const support of batch.supports) void this.join(support, seen);
    return this.deps.client.joinActivation(batch.id, onApplied);
  }

  private activateOverlaps(boxes: Aabb[], includePending: boolean): void {
    if (!boxes.length) return;
    const ids = new Set<BackdropItemId>();
    for (const { min, max } of boxes) {
      for (const id of this.deps.index().itemsIn(min, max)) {
        if (includePending || !this.pending.has(id)) ids.add(id);
      }
    }
    if (ids.size) void this.ensure([...ids]).catch((err) => console.error('[marina] activation failed', err));
  }
}

function shapeBounds(shape: CarveShape): Aabb {
  if (shape.kind === 'sphere') {
    return { min: shape.c.map((x) => x - shape.r) as Vec3, max: shape.c.map((x) => x + shape.r) as Vec3 };
  }
  // Same orthogonal axes as the worker's slot. The depth starts at the surface and runs inward.
  const [nx, ny, nz] = shape.normal;
  const length = Math.hypot(nx, ny, nz);
  const horizontal = Math.hypot(nx, nz);
  const n = shape.normal.map((x) => x / length) as Vec3;
  const u: Vec3 = horizontal ? [nz / horizontal, 0, -nx / horizontal] : [1, 0, 0];
  const v: Vec3 = [n[1] * u[2], n[2] * u[0] - n[0] * u[2], -n[1] * u[0]];
  const centre = shape.c.map((x, i) => x - n[i] * shape.depth / 2) as Vec3;
  const extent = n.map((x, i) => (Math.abs(x) * shape.depth + Math.abs(u[i]) * shape.width + Math.abs(v[i]) * shape.height) / 2);
  return { min: centre.map((x, i) => x - extent[i]) as Vec3, max: centre.map((x, i) => x + extent[i]) as Vec3 };
}
