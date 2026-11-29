import './styles.css';
import { BELT } from '../game/belt';
import type { ToolId } from '../types';
import { M, MATERIALS } from '../voxel/materials';
import { h } from './dom';

const group = (n: number): string => Math.round(n).toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** `S$1,234,000`. Whole dollars; negative, NaN and Infinity show as S$0. */
export function formatBill(n: number): string {
  return 'S$' + group(Number.isFinite(n) && n > 0 ? n : 0);
}

/** Cost of a carve: removed count x MATERIALS[m].price, summed. Unknown ids and bad counts are ignored. */
export function billFor(byMaterial: Record<number, number>): number {
  let total = 0;
  for (const key of Object.keys(byMaterial)) {
    const def = MATERIALS[Number(key)];
    const n = byMaterial[Number(key)];
    if (def && Number.isFinite(n) && n > 0) total += n * def.price;
  }
  return total;
}

/** Running damage totals. */
export class DamageTally {
  voxels = 0;
  bill = 0;

  add(byMaterial: Record<number, number>): void {
    for (const key of Object.keys(byMaterial)) {
      const id = Number(key);
      const n = byMaterial[id];
      if (id !== M.Air && MATERIALS[id] && Number.isFinite(n) && n > 0) this.voxels += n;
    }
    this.bill += billFor(byMaterial);
  }

  reset(): void {
    this.voxels = 0;
    this.bill = 0;
  }
}

/** How long a tool's hint stays up after it is selected. */
export const HINT_SECONDS = 6;
const toolLabel = (id: ToolId): string => {
  const b = BELT.find((x) => x.id === id)!;
  return `${b.key} · ${b.name}`;
};

export interface Hud {
  readonly element: HTMLElement;
  /** Marks the tool's belt slot and shows its hint for HINT_SECONDS. */
  setTool(tool: ToolId): void;
  setCharges(placed: number): void;
  /** Feed `CarveResult.byMaterial` for every carve (tool and impact). */
  addDamage(byMaterial: Record<number, number>): void;
  /** Voxels destroyed so far. */
  readonly destroyed: number;
  /** Damage bill in S$ so far. */
  readonly bill: number;
  /** R: zero the bill, voxel count and charge count. */
  reset(): void;
  dispose(): void;
}

export interface HudOptions {
  doc?: Document;
  parent?: HTMLElement;
}

export function createHud(opts: HudOptions = {}): Hud {
  const doc = opts.doc ?? document;
  const parent = opts.parent ?? doc.body;
  const tally = new DamageTally();

  const crosshair = h(doc, 'div', { class: 'hud-crosshair', 'aria-hidden': 'true' });
  const tool = h(doc, 'div', { class: 'hud-tool' }, toolLabel('rocket'));
  const slots = BELT.map((b) => h(doc, 'div', { class: b.id === 'rocket' ? 'hud-slot is-active' : 'hud-slot' }, h(doc, 'span', { class: 'hud-slot-key' }, b.key), ' ', b.name));
  const hint = h(doc, 'div', { class: 'hud-hint', role: 'status' }, '');
  hint.hidden = true;
  const belt = h(doc, 'div', { class: 'hud-belt' }, hint, h(doc, 'div', { class: 'hud-slots' }, ...slots));
  let hintTimer: ReturnType<typeof setTimeout> | undefined;
  const charges = h(doc, 'div', { class: 'hud-charges' }, 'Charges placed: 0');
  const voxels = h(doc, 'div', { class: 'hud-voxels' }, 'Voxels destroyed: 0');
  const bill = h(doc, 'div', { class: 'hud-bill' }, formatBill(0));
  const billBox = h(doc, 'div', { class: 'hud-billbox' }, h(doc, 'span', { class: 'hud-bill-label' }, 'Damage bill'), bill);
  const panel = h(doc, 'div', { class: 'hud-panel' }, tool, charges, voxels, billBox);
  const root = h(doc, 'div', { class: 'hud' }, crosshair, panel, belt);
  parent.append(root);

  const render = () => {
    voxels.textContent = `Voxels destroyed: ${group(tally.voxels)}`;
    bill.textContent = formatBill(tally.bill);
  };

  return {
    element: root,
    setTool(t) {
      tool.textContent = toolLabel(t);
      BELT.forEach((b, i) => { slots[i].className = b.id === t ? 'hud-slot is-active' : 'hud-slot'; });
      hint.textContent = BELT.find((b) => b.id === t)!.hint;
      hint.hidden = false;
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => {
        hint.textContent = '';
        hint.hidden = true;
      }, HINT_SECONDS * 1000);
    },
    setCharges(n) {
      charges.textContent = `Charges placed: ${group(n)}`;
    },
    addDamage(by) {
      tally.add(by);
      render();
    },
    get destroyed() {
      return tally.voxels;
    },
    get bill() {
      return tally.bill;
    },
    reset() {
      tally.reset();
      charges.textContent = 'Charges placed: 0';
      render();
    },
    dispose() {
      clearTimeout(hintTimer);
      root.remove();
    },
  };
}
