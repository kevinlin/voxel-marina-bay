// The score's length rules (docs/specs/design_marketing-trailer.md, "Edit"): at least 78 s, at most 81 s; a longer one
// is trimmed to 78 s with a 1.5 s fade at the end.

export const FILM_SECONDS = 78;
export const SCORE_MIN = 78;
export const SCORE_MAX = 81;
/** Fade-out at the end of a trimmed score. */
export const SCORE_FADE_SECONDS = 1.5;
/** ffprobe durations of an mp3 or a rounded WAV are good to about a millisecond. */
const EPSILON = 0.001;

export type ScoreVerdict = { ok: true; trim: boolean } | { ok: false; reason: string };

export function checkScoreLength(seconds: number): ScoreVerdict {
  if (!Number.isFinite(seconds) || seconds <= 0) return { ok: false, reason: `the score's length is not a positive number (${seconds})` };
  if (seconds < SCORE_MIN - EPSILON) return { ok: false, reason: `the score is ${seconds.toFixed(2)} s; it must be at least ${SCORE_MIN} s` };
  if (seconds > SCORE_MAX + EPSILON) return { ok: false, reason: `the score is ${seconds.toFixed(2)} s; it must be at most ${SCORE_MAX} s` };
  return { ok: true, trim: seconds > FILM_SECONDS + EPSILON };
}
