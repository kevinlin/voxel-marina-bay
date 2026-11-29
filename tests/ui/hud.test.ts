import { describe, expect, it, vi } from 'vitest';
import { BELT } from '../../src/game/belt';
import { M, MATERIALS } from '../../src/voxel/materials';
import { DamageTally, billFor, createHud, formatBill } from '../../src/ui/hud';
import { FakeDocument, FakeElement } from './fake-dom';

describe('formatBill', () => {
  it('formats with S$ prefix and thousands separators', () => {
    expect(formatBill(0)).toBe('S$0');
    expect(formatBill(999)).toBe('S$999');
    expect(formatBill(1234000)).toBe('S$1,234,000');
    expect(formatBill(8_000_000_000)).toBe('S$8,000,000,000');
  });

  it('rounds to whole dollars and survives bad input', () => {
    expect(formatBill(1234.6)).toBe('S$1,235');
    expect(formatBill(NaN)).toBe('S$0');
    expect(formatBill(-5)).toBe('S$0');
    expect(formatBill(Infinity)).toBe('S$0');
  });
});

describe('real prices', () => {
  it('every breakable material has a positive price; Anchor and Air are free', () => {
    expect(MATERIALS[M.Air].price).toBe(0);
    expect(MATERIALS[M.Anchor].price).toBe(0);
    for (let m = 2; m < MATERIALS.length; m++) expect(MATERIALS[m].price).toBeGreaterThan(0);
  });
});

describe('billFor', () => {
  it('is removed count times MATERIALS[m].price, summed over materials', () => {
    const by = { [M.Concrete]: 10, [M.Glass]: 3 };
    expect(billFor(by)).toBe(10 * MATERIALS[M.Concrete].price + 3 * MATERIALS[M.Glass].price);
  });

  it('ignores unknown material ids and non-finite counts', () => {
    expect(billFor({ 999: 5, [M.Steel]: NaN })).toBe(0);
  });
});

describe('DamageTally', () => {
  it('accumulates voxels destroyed and the bill across carves', () => {
    const t = new DamageTally();
    t.add({ [M.Concrete]: 100 });
    t.add({ [M.Concrete]: 50, [M.Steel]: 2 });
    expect(t.voxels).toBe(152);
    expect(t.bill).toBe(150 * MATERIALS[M.Concrete].price + 2 * MATERIALS[M.Steel].price);
  });

  it('does not count Air as destroyed', () => {
    const t = new DamageTally();
    t.add({ [M.Air]: 40 });
    expect(t.voxels).toBe(0);
    expect(t.bill).toBe(0);
  });

  it('reset zeroes everything', () => {
    const t = new DamageTally();
    t.add({ [M.Concrete]: 7 });
    t.reset();
    expect(t.voxels).toBe(0);
    expect(t.bill).toBe(0);
  });
});

describe('createHud', () => {
  const setup = () => {
    const doc = new FakeDocument();
    const hud = createHud({ doc: doc as unknown as Document });
    const text = (cls: string) => (doc.body.find((e) => e.className.split(' ').includes(cls)) as FakeElement).textContent;
    return { doc, hud, text };
  };

  it('mounts a crosshair, tool, charges, voxel count and bill', () => {
    const { text, doc } = setup();
    expect(doc.body.find((e) => e.className.split(' ').includes('hud-crosshair'))).toBeDefined();
    expect(text('hud-tool')).toContain('Rocket');
    expect(text('hud-charges')).toContain('0');
    expect(text('hud-voxels')).toContain('0');
    expect(text('hud-bill')).toBe('S$0');
  });

  it('shows the running bill after carves, formatted', () => {
    const { hud, text } = setup();
    hud.addDamage({ [M.Concrete]: 1000 });
    hud.addDamage({ [M.Glass]: 500 });
    const expected = 1000 * MATERIALS[M.Concrete].price + 500 * MATERIALS[M.Glass].price;
    expect(hud.bill).toBe(expected);
    expect(text('hud-bill')).toBe(formatBill(expected));
    expect(text('hud-voxels')).toContain('1,500');
  });

  it('updates tool and charges, and reset clears the bill', () => {
    const { hud, text } = setup();
    hud.setTool('charge');
    hud.setCharges(5);
    expect(text('hud-tool')).toContain('Cutting charge');
    expect(text('hud-charges')).toContain('5');
    hud.addDamage({ [M.Steel]: 10 });
    hud.reset();
    expect(hud.bill).toBe(0);
    expect(hud.destroyed).toBe(0);
    expect(text('hud-bill')).toBe('S$0');
    expect(text('hud-charges')).toContain('0');
  });
});

describe('tool belt', () => {
  const slots = (doc: FakeDocument) => {
    const out: FakeElement[] = [];
    doc.body.find((e) => { if (e.className.split(' ').includes('hud-slot')) out.push(e); return false; });
    return out;
  };
  const setup = () => {
    const doc = new FakeDocument();
    const hud = createHud({ doc: doc as unknown as Document });
    const hint = () => doc.body.find((e) => e.className.split(' ').includes('hud-hint')) as FakeElement;
    const active = () => slots(doc).filter((s) => s.className.split(' ').includes('is-active'));
    return { doc, hud, hint, active };
  };

  it('shows the six slots in key order, with the rocket marked at the start', () => {
    const { doc, active } = setup();
    expect(slots(doc).map((s) => s.textContent)).toEqual(BELT.map((b) => `${b.key} ${b.name}`));
    expect(active()).toHaveLength(1);
    expect(active()[0].textContent).toContain('Rocket');
  });

  it('setTool marks exactly the active slot and moves the mark', () => {
    const { doc, hud, active } = setup();
    for (const b of BELT) {
      hud.setTool(b.id);
      expect(active()).toHaveLength(1);
      expect(active()[0].textContent).toContain(b.name);
      expect(slots(doc).findIndex((s) => s === active()[0])).toBe(BELT.indexOf(b));
    }
  });

  it('shows the tool\'s hint for 6 s after a switch, then clears it', () => {
    vi.useFakeTimers();
    try {
      const { hud, hint } = setup();
      expect(hint().textContent).toBe('');
      hud.setTool('cannon');
      expect(hint().textContent).toBe(BELT.find((b) => b.id === 'cannon')!.hint);
      expect(hint().hidden).toBe(false);
      vi.advanceTimersByTime(5900);
      expect(hint().textContent).not.toBe('');
      vi.advanceTimersByTime(200);
      expect(hint().textContent).toBe('');
      expect(hint().hidden).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a second switch restarts the 6 s and shows the new hint', () => {
    vi.useFakeTimers();
    try {
      const { hud, hint } = setup();
      hud.setTool('satchel');
      vi.advanceTimersByTime(4000);
      hud.setTool('meteor');
      expect(hint().textContent).toBe(BELT.find((b) => b.id === 'meteor')!.hint);
      vi.advanceTimersByTime(4000); // 8 s after the first switch, 4 s after the second
      expect(hint().textContent).not.toBe('');
      vi.advanceTimersByTime(2100);
      expect(hint().textContent).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('the one-line label keeps naming the selected tool', () => {
    const { hud, doc } = setup();
    hud.setTool('airstrike');
    const label = (doc.body.find((e) => e.className.split(' ').includes('hud-tool')) as FakeElement).textContent;
    expect(label).toContain('Air strike');
  });
});
