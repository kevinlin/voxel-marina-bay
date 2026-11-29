import { describe, expect, it } from 'vitest';
import { CONTROLS, createControlsPanel } from '../../src/ui/controls';
import { createStartScreen } from '../../src/ui/start-screen';
import { FakeCanvas, FakeDetails, FakeDialog, FakeDocument, FakeElement } from './fake-dom';

type Store = { getItem(k: string): string | null; setItem(k: string, v: string): void };
const KEY = 'marina.controls.open';

const memory = (seed: Record<string, string> = {}): Store & { data: Record<string, string> } => {
  const data = { ...seed };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v) };
};
const throwing: Store = {
  getItem() {
    throw new Error('SecurityError');
  },
  setItem() {
    throw new Error('QuotaExceededError');
  },
};

const setup = (storage: Store | null = memory()) => {
  const doc = new FakeDocument();
  const panel = createControlsPanel({ doc: doc as unknown as Document, storage });
  const details = panel.element as unknown as FakeDetails;
  const press = (init: Parameters<FakeDocument['dispatch']>[1] = { code: 'KeyH' }) => doc.dispatch('keydown', init);
  return { doc, panel, details, press };
};

const rowsOf = (root: FakeElement) => {
  const rows: FakeElement[] = [];
  const walk = (e: FakeElement) => {
    if (e.tagName === 'li') rows.push(e);
    e.children.forEach((c) => typeof c !== 'string' && walk(c));
  };
  walk(root);
  return rows;
};

describe('controls panel', () => {
  it('is a <details> whose summary reads "H · Controls" and lists every CONTROLS row', () => {
    const { details } = setup();
    expect(details.tagName).toBe('details');
    const summary = details.find((e) => e.tagName === 'summary')!;
    expect(summary.textContent).toBe('H · Controls');
    const rows = rowsOf(details).map((r) => r.textContent);
    expect(rows).toHaveLength(CONTROLS.length);
    CONTROLS.forEach(([keys, action], i) => {
      expect(rows[i]).toContain(keys);
      expect(rows[i]).toContain(action);
    });
  });

  it('is open by default', () => {
    expect(setup().panel.open).toBe(true);
  });

  it('H toggles open and ignores modifiers and key repeat', () => {
    const { panel, press } = setup();
    press();
    expect(panel.open).toBe(false);
    press();
    expect(panel.open).toBe(true);
    for (const init of [
      { code: 'KeyH', ctrlKey: true },
      { code: 'KeyH', metaKey: true },
      { code: 'KeyH', altKey: true },
      { code: 'KeyH', shiftKey: true },
      { code: 'KeyH', repeat: true },
      { code: 'KeyG' },
    ]) {
      press(init);
      expect(panel.open).toBe(true);
    }
  });

  it('writes state to storage and a new panel reads it back', () => {
    const storage = memory();
    const first = setup(storage);
    first.press();
    expect(storage.data[KEY]).toBe('false');
    expect(setup(storage).panel.open).toBe(false);
    first.press();
    expect(storage.data[KEY]).toBe('true');
    expect(setup(storage).panel.open).toBe(true);
  });

  it('keeps working, open by default, when storage throws or is missing', () => {
    for (const storage of [throwing, null]) {
      const { panel, press } = setup(storage);
      expect(panel.open).toBe(true);
      press();
      expect(panel.open).toBe(false);
      panel.toggle();
      expect(panel.open).toBe(true);
    }
  });

  it('stops listening after dispose', () => {
    const { panel, press } = setup();
    panel.dispose();
    press();
    expect(panel.open).toBe(true);
  });
});

describe('CONTROLS covers Player.key', () => {
  // Every e.code Player.key handles, with the key label the help must show for it.
  const HANDLED: [code: string, label: string][] = [
    ['KeyW', 'W'], ['KeyA', 'A'], ['KeyS', 'S'], ['KeyD', 'D'],
    ['ArrowUp', '↑'], ['ArrowDown', '↓'], ['ArrowLeft', '←'], ['ArrowRight', '→'],
    ['Space', 'Space'], ['KeyC', 'C'], ['ControlLeft', 'Ctrl'], ['ShiftLeft', 'Shift'],
    ['KeyF', 'F'],
    ['Digit1', '1'], ['Digit2', '2'], ['Digit3', '3'], ['Digit4', '4'], ['Digit5', '5'], ['Digit6', '6'],
    ['KeyQ', 'Q'], ['KeyG', 'G'], ['KeyR', 'R'],
  ];
  const labels = (keys: string) => keys.split(/\s*\/\s*|\s+/);

  it.each(HANDLED)('%s maps to a CONTROLS row', (_code, label) => {
    expect(CONTROLS.some(([keys]) => labels(keys).includes(label))).toBe(true);
  });

  it('also lists the mouse, H and Esc', () => {
    const all = CONTROLS.map(([k]) => k);
    for (const k of ['Left click', 'Mouse wheel', 'H', 'Esc']) expect(all).toContain(k);
  });
});

describe('start screen', () => {
  it('lists the same rows as CONTROLS', () => {
    const doc = new FakeDocument();
    createStartScreen({ doc: doc as unknown as Document, canvas: new FakeCanvas() as unknown as HTMLCanvasElement });
    const dialog = doc.body.find((e) => e.tagName === 'dialog') as FakeDialog;
    const rows = rowsOf(dialog).map((r) => r.textContent);
    expect(rows).toHaveLength(CONTROLS.length);
    CONTROLS.forEach(([keys, action], i) => {
      expect(rows[i]).toContain(keys);
      expect(rows[i]).toContain(action);
    });
  });
});
