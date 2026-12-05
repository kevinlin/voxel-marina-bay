// The score's composition plan (docs/specs/design_marketing-trailer.md, "Audio" -> "Score"): one chunk per section of the
// cut, 80 s in all, instrumental, 120 BPM. Pure data and checks; the request and the spend rules live elsewhere.
//
// The REST schema for `music_v2` / `music_v2_5` (https://api.elevenlabs.io/openapi.json, `CompositionPlan`): `chunks[]` of
// `{ text, duration_ms, positive_styles, negative_styles, context_adherence }`. There are no global styles: the first
// chunk's styles "set the overall tone and genre", so the three variants differ there. In `text`, a line in [brackets]
// names the section, a line in {braces} is a direction, and any other line is sung, so nothing else goes in.

export type VariantId = 'A' | 'B' | 'C';

export const MODEL_ID = 'music_v2_5';
export const BPM = 120;
/** The API's floor for one chunk. */
export const MIN_CHUNK_MS = 3000;
/** The cut is 78 s and the edit takes a score of 78-81 s, so ask for 80. */
export const TOTAL_MS = 80_000;
/** Chunk boundaries whose strongest onsets go into `hits` (the cut's Hold, Drop, Mayhem, Climax and Outro). */
export const HIT_BOUNDARIES_S = [26, 29, 44, 58, 70] as const;
export const REQUIRED_NEGATIVES = ['vocals', 'singing', 'lyrics', 'choir'] as const;

interface Section {
  name: string;
  ms: number;
  direction: string;
  styles: string[];
  /** On top of REQUIRED_NEGATIVES. */
  avoid: string[];
}

export const SECTIONS: readonly Section[] = [
  { name: 'Flight', ms: 16000, direction: 'rising, slow arpeggio pulse',
    styles: ['airy', 'wide', 'cinematic synth pads', 'slow arpeggio pulse', 'rising'], avoid: ['heavy drums', 'distorted bass'] },
  { name: 'Tour', ms: 10000, direction: 'light percussion joins, momentum',
    styles: ['light percussion joins', 'building momentum', 'steady pulse'], avoid: ['distortion', 'chaotic'] },
  { name: 'Hold', ms: 3000, direction: 'near silence, tension riser into a hit',
    styles: ['near silence', 'tension riser', 'rising tension into a single hit'], avoid: ['busy drums', 'bright melody', 'loud'] },
  { name: 'Drop', ms: 15000, direction: 'heavy percussion, sub hits, driving',
    styles: ['heavy hybrid percussion', 'sub hits', 'driving'], avoid: ['sparse', 'ambient'] },
  { name: 'Mayhem', ms: 14000, direction: 'faster, denser, aggressive',
    styles: ['faster rhythmic subdivisions', 'denser', 'aggressive synth bass', 'intense'], avoid: ['slow', 'sparse'] },
  { name: 'Climax', ms: 12000, direction: 'biggest hits, then a held chord',
    styles: ['biggest hits', 'massive impacts', 'held final chord'], avoid: ['fade out', 'thin'] },
  { name: 'Outro', ms: 10000, direction: 'resolve, sparse, long tail',
    styles: ['resolving', 'sparse', 'long reverb tail'], avoid: ['heavy drums', 'distortion', 'abrupt ending'] },
];

/** Generic quality styles the docs suggest appending ("Generic styles like 'great production quality' are good default styles"). */
const QUALITY = ['great production quality', 'professional mastering'];

export const VARIANTS: Record<VariantId, { label: string; styles: string[] }> = {
  A: { label: 'hybrid trailer', styles: ['hybrid orchestral trailer music', 'orchestral strings', 'synth pads', 'epic drums', 'braams on the drop'] },
  B: { label: 'electronic', styles: ['electronic', 'pulsing synth arps', 'sub bass', 'driving drums'] },
  C: { label: 'percussive', styles: ['percussive cinematic', 'taiko drums', 'big toms', 'stomps', 'minimal synth'] },
};

export interface PlanChunk {
  text: string;
  duration_ms: number;
  positive_styles: string[];
  negative_styles: string[];
  context_adherence: 'low' | 'medium' | 'high';
}
export interface CompositionPlan { chunks: PlanChunk[] }
export interface MusicRequestBody { composition_plan: CompositionPlan; model_id: typeof MODEL_ID }

export function buildPlan(variant: VariantId): CompositionPlan {
  return {
    chunks: SECTIONS.map((s, i) => ({
      text: `[${s.name}]\n{${s.direction}}`,
      duration_ms: s.ms,
      positive_styles: i === 0
        ? [`${BPM} BPM`, '4/4 time', 'instrumental', ...VARIANTS[variant].styles, ...s.styles, ...QUALITY]
        : [...s.styles, ...QUALITY],
      negative_styles: [...REQUIRED_NEGATIVES, ...s.avoid],
      context_adherence: 'high',
    })),
  };
}

/** What is wrong with a plan; an empty list means it can be sent. */
export function checkPlan(plan: CompositionPlan): string[] {
  const problems: string[] = [];
  const { chunks } = plan;
  if (!chunks.length) return ['the plan has no chunks'];
  if (chunks.length > 30) problems.push(`${chunks.length} chunks; the API takes at most 30`);
  chunks.forEach((c, i) => {
    const n = i + 1;
    if (!Number.isInteger(c.duration_ms) || c.duration_ms < MIN_CHUNK_MS) problems.push(`chunk ${n} is ${c.duration_ms} ms; it must be at least ${MIN_CHUNK_MS} ms`);
    for (const word of REQUIRED_NEGATIVES) {
      if (!c.negative_styles.includes(word)) problems.push(`chunk ${n} lacks the negative style "${word}"`);
    }
    const [name, ...rest] = c.text.split('\n');
    if (!/^\[[^\[\]]{1,100}\]$/.test(name)) problems.push(`chunk ${n} does not start with a [section name]`);
    for (const line of rest) {
      if (!/^\{[^{}]+\}$/.test(line)) problems.push(`chunk ${n} has a line of plain text, which would be sung: "${line}"`);
    }
    if (c.positive_styles.length > 50 || c.negative_styles.length > 50) problems.push(`chunk ${n} has more than 50 styles`);
  });
  const total = chunks.reduce((sum, c) => sum + c.duration_ms, 0);
  if (total !== TOTAL_MS) problems.push(`the chunks add up to ${total} ms; they must add up to ${TOTAL_MS} ms`);
  if (!chunks[0].positive_styles.includes(`${BPM} BPM`)) problems.push(`the first chunk must state ${BPM} BPM`);
  return problems;
}

/** The JSON body of `POST /v1/music`. The output format is a query parameter, so it is not in here. */
export function requestBody(variant: VariantId): MusicRequestBody {
  return { composition_plan: buildPlan(variant), model_id: MODEL_ID };
}

/**
 * The best format the plan may download. The music terms' Exhibit A lists "High-Quality Downloads (lossless WAV or 192 kbps
 * mp3)" as No for Free, Starter and Creator, and the pricing page lists 128 kbps 44.1 kHz for them, so those get the 128 kbps
 * mp3 that every plan has. Pro and above get 192 kbps; WAV/PCM would need wrapping into a WAV, which no plan so far has needed.
 */
export function outputFormatFor(tier: string): string {
  return ['free', 'starter', 'creator'].includes(tier) ? 'mp3_44100_128' : 'mp3_44100_192';
}
