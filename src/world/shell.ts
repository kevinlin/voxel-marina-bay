// Concrete is id 2 in the frozen C0 table. Logo registration samples shells before MATERIALS is initialized.
export const CONCRETE = 2;

/** Material for a cell in an OSM shell, with level and top relative to its first slab. */
export function shellCell(level: number, top: number, storey: number, edge: boolean, core: boolean, wall: number, roof: number): number {
  if (level === top) return roof;
  if (level < 0 || level > top) return -1;
  if (level % storey === 0) return CONCRETE;
  if (edge) return wall;
  return core ? CONCRETE : -1;
}
