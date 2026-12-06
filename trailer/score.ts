// The score's length rules (docs/specs/design_marketing-trailer.md, "Edit"): at least as long as the film and at most 3 s
// longer; a longer one is trimmed to the film's length with a 1.5 s fade at the end. The film's length comes from the cut
// list: v1's 78 s takes a score of 78-81 s, v2's 95 s one of 95-98 s.
import { V1_CUT } from './cuts';
import { FPS } from './timeline';

/** How much longer than the film a score may be (and still be trimmed to it). */
export const SCORE_EXTRA_SECONDS = 3;
/** v1's film and the range its score is held to; `scoreRules(V1_CUT)` gives the same numbers. */
export const FILM_SECONDS = V1_CUT.total / FPS;
export const SCORE_MIN = FILM_SECONDS;
export const SCORE_MAX = FILM_SECONDS + SCORE_EXTRA_SECONDS;
/** Fade-out at the end of a trimmed score. */
export const SCORE_FADE_SECONDS = 1.5;
/** ffprobe durations of an mp3 or a rounded WAV are good to about a millisecond. */
const EPSILON = 0.001;

/** What the rules need of a cut list: the film's length in 60 Hz frames (`V1_CUT`, `V2_CUT`). */
export interface FilmLength { total: number }

export interface ScoreRules { filmSeconds: number; min: number; max: number }

/** The film's length and the lengths of score it accepts, from the cut list. */
export function scoreRules(list: FilmLength = V1_CUT): ScoreRules {
  const filmSeconds = list.total / FPS;
  return { filmSeconds, min: filmSeconds, max: filmSeconds + SCORE_EXTRA_SECONDS };
}

export type ScoreVerdict = { ok: true; trim: boolean } | { ok: false; reason: string };

/** `trim`: the score is longer than the film and is cut to it with a fade. Without a cut list the rules are v1's. */
export function checkScoreLength(seconds: number, list: FilmLength = V1_CUT): ScoreVerdict {
  const { filmSeconds, min, max } = scoreRules(list);
  if (!Number.isFinite(seconds) || seconds <= 0) return { ok: false, reason: `the score's length is not a positive number (${seconds})` };
  if (seconds < min - EPSILON) return { ok: false, reason: `the score is ${seconds.toFixed(2)} s; it must be at least ${min} s` };
  if (seconds > max + EPSILON) return { ok: false, reason: `the score is ${seconds.toFixed(2)} s; it must be at most ${max} s` };
  return { ok: true, trim: seconds > filmSeconds + EPSILON };
}
