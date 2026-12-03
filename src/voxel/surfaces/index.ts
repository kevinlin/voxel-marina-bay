// Render variants appended to MATERIALS after the base rows. These imports stay independent of materials.ts.
import { FULLERTON_LETTERING } from '../../landmarks/fullerton-lettering';
import * as collyerQuay from '../../landmarks/towers/collyer-quay';
import { towerSurfaces } from '../../landmarks/towers/geometry';
import * as marinaCentre from '../../landmarks/towers/marina-centre';
import * as marinaSouth from '../../landmarks/towers/marina-south';
import * as rafflesCity from '../../landmarks/towers/raffles-city';
import * as rafflesPlace from '../../landmarks/towers/raffles-place';
import type { Surface } from '../materials';
import { FACADES } from './facades';
import { DOME_SURFACES } from './landmark-domes';
import { FULLERTON_SURFACES } from './landmark-fullerton';
import { IR2_SURFACES } from './landmark-ir2';

export const SURFACES: Surface[] = [
  ...FACADES,
  ...towerSurfaces(marinaSouth.FAMILIES, marinaSouth.TOWERS),
  ...towerSurfaces(collyerQuay.FAMILIES, collyerQuay.TOWERS),
  ...towerSurfaces(rafflesPlace.FAMILIES, rafflesPlace.TOWERS),
  ...towerSurfaces(marinaCentre.FAMILIES, marinaCentre.TOWERS),
  ...towerSurfaces(rafflesCity.FAMILIES, rafflesCity.TOWERS),
  ...DOME_SURFACES,
  ...FULLERTON_SURFACES,
  ...FULLERTON_LETTERING,
  ...IR2_SURFACES,
];
