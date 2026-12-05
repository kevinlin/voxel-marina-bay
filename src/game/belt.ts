import type { ToolId } from '../types';

export interface BeltSlot {
  id: ToolId;
  /** The digit that selects it. */
  key: string;
  name: string;
  /** One plain line, shown for a few seconds after the tool is selected. */
  hint: string;
}

/** The tool belt in key order. The HUD (and later the controls help) read it; nothing else lists the tools. */
export const BELT: readonly BeltSlot[] = [
  { id: 'rocket', key: '1', name: 'Rocket', hint: 'Click to fire a rocket. It blows a hole where it hits.' },
  { id: 'charge', key: '2', name: 'Cutting charge', hint: 'Click to stick charges on a wall, then press G to cut them all at once.' },
  { id: 'satchel', key: '3', name: 'Satchel', hint: 'Click to throw. It sticks where it lands and blows 3.5 s later, or press G.' },
  { id: 'airstrike', key: '4', name: 'Air strike', hint: 'Click to mark a spot. Three bombs fall in a line away from you.' },
  { id: 'cannon', key: '5', name: 'Cannon', hint: 'Click to fire a shell that bores straight through walls. Hold to keep firing.' },
  { id: 'meteor', key: '6', name: 'Meteor', hint: 'Click to mark a spot. A meteor lands there 3 s later and digs deep.' },
];

/** The next (+1) or previous (-1) tool on the belt, wrapping around. */
export function stepTool(current: ToolId, delta: 1 | -1): ToolId {
  const i = BELT.findIndex((b) => b.id === current);
  return BELT[(i + delta + BELT.length) % BELT.length].id;
}
