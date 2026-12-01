import type { Polygon, Vec2, Vec3 } from '../../types';

export type { Polygon } from '../../types';

export interface FacadeFamily {
  name: string;
  base: 'Glass' | 'Concrete' | 'Steel' | 'Stone' | 'White' | 'Frame';
  layer: string;
  rgb: [number, number, number];
  tile: number;
  roughness: number;
  metalness: number;
}

export interface Section {
  outline: Polygon;
  base: number; // Metres above land.
  top: number;
  setbacks?: { from: number; inset: number }[];
  facade: string;
  solid?: boolean;
}

export type Crown =
  | { kind: 'flat' }
  | { kind: 'stepped'; steps: { inset: number; rise: number }[] }
  | { kind: 'sloped' | 'arc'; bearing: number; rise: number }
  | { kind: 'pyramid'; apex: number }
  | { kind: 'disc'; radius: number; at: number; thickness: number }
  | { kind: 'frame'; rise: number; depth: number }
  | { kind: 'garden'; rise: number };

export interface LogoPlacement {
  layer: string;
  section: number;
  facing: number; // Compass bearing of the outward normal.
  along?: number; // Metres toward image right from the midpoint.
  centre: number; // Metres above land.
  width: number;
  aspect: number;
}

/** The named-material subset of VoxelWriter. Custom part y coordinates are metres above land. */
export interface PartWriter {
  box(min: Vec3, max: Vec3, material: string): void;
  prism(poly: Vec2[], y0: number, y1: number, material: string, opts?: { shell?: number }): void;
  cylinder(base: Vec3, radius: number, height: number, material: string, opts?: { shell?: number }): void;
  sphere(centre: Vec3, radius: number, material: string): void;
  tube(a: Vec3, b: Vec3, radius: number, material: string): void;
  fill(min: Vec3, max: Vec3, inside: (p: Vec3) => string | 0): void;
  at(offset: Vec3, rotY?: number): PartWriter;
}

export interface CustomPart {
  name: string;
  overhang?: boolean;
  build(p: PartWriter): void;
}

export interface TowerConfig {
  id: string;
  osm: string[];
  origin: { lat: number; lon: number };
  sections: Section[];
  crown: Crown & { section?: number }; // Defaults to the last section.
  logos?: LogoPlacement[];
  custom?: CustomPart[];
}
