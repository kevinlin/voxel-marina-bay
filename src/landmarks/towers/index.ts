import type { Landmark } from '../../types';
import { TOWERS as collyerQuay } from './collyer-quay';
import { tower } from './kit';
import { TOWERS as marinaCentre } from './marina-centre';
import { TOWERS as marinaSouth } from './marina-south';
import { TOWERS as rafflesCity } from './raffles-city';
import { TOWERS as rafflesPlace } from './raffles-place';

/** Hand-built hero buildings (backdrop layer), one per tower, made by the tower kit from the group configs. */
export const HERO_LANDMARKS: Landmark[] = [...marinaSouth, ...collyerQuay, ...rafflesPlace, ...marinaCentre, ...rafflesCity].map(tower);
