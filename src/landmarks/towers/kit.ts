import type { Landmark } from '../../types';
import { MATERIALS, materialId, type LogoRect, type Surface } from '../../voxel/materials';
import type { VoxelWriter } from '../../voxel/writer';
import { drawTower, visitLogo } from './geometry';
import type { TowerConfig } from './types';

type LogoRow = Pick<Surface, 'name' | 'logo'>;

function paintRows(w: VoxelWriter, rows: LogoRow[]): void {
  const logos = new Map<string, { rect: LogoRect; substrates: Map<string, number> }>();
  for (const row of rows) {
    const rect = row.logo;
    if (!rect) continue;
    const key = row.name.slice(0, -(rect.wall.length + 1));
    let logo = logos.get(key);
    if (!logo) {
      logo = { rect, substrates: new Map() };
      logos.set(key, logo);
    }
    logo.substrates.set(rect.wall, materialId(row.name));
  }
  for (const { rect, substrates } of logos.values()) {
    visitLogo(w, rect, (m) => {
      const material = MATERIALS[m];
      return substrates.get(material.logo?.wall ?? material.name) ?? -1;
    });
  }
}

export function paintLogo(w: VoxelWriter, rows: Surface[]): void {
  paintRows(w, rows);
}

export function tower(c: TowerConfig): Landmark {
  return {
    id: c.id,
    layer: 'backdrop',
    placement: { ...c.origin, rotY: 0, replacesOsm: c.osm },
    selfSupporting: true,
    build(w) {
      drawTower(c, w, materialId);
      if (c.logos?.length) {
        const names = c.logos.map((_, i) => `logo:${c.id}:${i}@`);
        paintRows(w, MATERIALS.filter((m) => m.logo && names.some((name) => m.name.startsWith(name))));
      }
    },
  };
}
