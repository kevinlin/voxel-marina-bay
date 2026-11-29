import './styles.css';
import { BELT } from '../game/belt';
import { h } from './dom';

/** Every binding in `Player.key`, plus mouse, H and Esc. The start screen and the HUD panel both render this list. */
export const CONTROLS: [keys: string, action: string][] = [
  ['W A S D / ↑ ← ↓ →', 'Move'],
  ['Space', 'Jump (fly up)'],
  ['C / Ctrl', 'Fly down'],
  ['Shift', 'Fast'],
  ['F', 'Fly'],
  ...BELT.map((b): [string, string] => [b.key, b.name]),
  ['Mouse wheel', 'Next / previous tool'],
  ['Q', 'Previous tool'],
  ['Left click', 'Use tool'],
  ['G', 'Detonate charges and satchels'],
  ['R', 'Rebuild'],
  ['H', 'Show/hide controls'],
  ['Esc', 'Menu'],
];

/** One `<li>` per row, shared by the start screen and the panel. */
export function controlRows(doc: Document): HTMLLIElement[] {
  return CONTROLS.map(([keys, action]) => h(doc, 'li', {}, h(doc, 'kbd', {}, keys), action));
}

export const CONTROLS_OPEN_KEY = 'marina.controls.open';

export interface ControlsPanelOptions {
  doc?: Document;
  parent?: HTMLElement;
  /** Defaults to `localStorage` (which may throw or be absent); pass `null` for none. */
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

export interface ControlsPanel {
  readonly element: HTMLDetailsElement;
  readonly open: boolean;
  toggle(): void;
  dispose(): void;
}

function defaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // access itself can throw (blocked storage)
  }
}

/**
 * Collapsible controls help in the top-right HUD corner. Pointer lock makes it unclickable in play and the start
 * dialog is modal, so H is the interaction. The open state persists under `marina.controls.open` (default open).
 */
export function createControlsPanel(opts: ControlsPanelOptions = {}): ControlsPanel {
  const doc = opts.doc ?? document;
  const parent = opts.parent ?? doc.body;
  const storage = opts.storage === undefined ? defaultStorage() : opts.storage;

  const read = (): boolean => {
    try {
      return storage?.getItem(CONTROLS_OPEN_KEY) !== 'false';
    } catch {
      return true;
    }
  };
  const write = (open: boolean) => {
    try {
      storage?.setItem(CONTROLS_OPEN_KEY, String(open));
    } catch {
      // private mode / quota: the panel still works, it just forgets
    }
  };

  const element = h(
    doc,
    'details',
    { class: 'controls-panel' },
    h(doc, 'summary', {}, 'H · Controls'),
    h(doc, 'ul', { class: 'controls-list', 'aria-label': 'Controls' }, ...controlRows(doc)),
  );
  element.open = read();
  parent.append(element);

  const toggle = () => {
    element.open = !element.open;
    write(element.open);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.code !== 'KeyH' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    toggle();
  };
  const onToggle = () => write(element.open); // a click on the summary (pointer not locked) also persists
  doc.addEventListener('keydown', onKey);
  element.addEventListener('toggle', onToggle);

  return {
    element,
    get open() {
      return element.open;
    },
    toggle,
    dispose() {
      doc.removeEventListener('keydown', onKey);
      element.removeEventListener('toggle', onToggle);
      element.remove();
    },
  };
}
