import { describe, expect, it, vi } from 'vitest';
import { createStartScreen, REASON_LOST, REASON_REFUSED } from '../../src/ui/start-screen';
import { FakeCanvas, FakeDialog, FakeDocument, FakeElement } from './fake-dom';

const setup = (onPlay?: () => void, gtag?: Window['gtag']) => {
  const doc = Object.assign(new FakeDocument(), { defaultView: { gtag } });
  const canvas = new FakeCanvas();
  const screen = createStartScreen({
    doc: doc as unknown as Document,
    canvas: canvas as unknown as HTMLCanvasElement,
    onPlay,
  });
  const dialog = doc.body.find((e) => e.tagName === 'dialog') as FakeDialog;
  const q = (pred: (e: FakeElement) => boolean) => dialog.find(pred) as FakeElement;
  const button = q((e) => e.tagName === 'button');
  const reason = q((e) => e.className.split(' ').includes('start-reason'));
  return { doc, canvas, screen, dialog, button, reason, q };
};

describe('start screen content', () => {
  it('opens as a modal dialog named by its h1, with no redundant ARIA', () => {
    const { dialog, q } = setup();
    expect(dialog.open).toBe(true);
    const h1 = q((e) => e.tagName === 'h1');
    expect(h1.getAttribute('id')).toBeTruthy();
    expect(dialog.getAttribute('aria-labelledby')).toBe(h1.getAttribute('id'));
    expect(dialog.hasAttribute('role')).toBe(false);
    expect(dialog.hasAttribute('aria-modal')).toBe(false);
    expect(dialog.hasAttribute('inert')).toBe(false);
    expect(dialog.getAttribute('closedby')).toBe('none');
  });

  it('carries the OSM credit, the fan-made disclaimer, the controls and no MBS wordmark', () => {
    const { dialog } = setup();
    const text = dialog.textContent;
    expect(text).toContain('© OpenStreetMap contributors');
    expect(text).toContain('Fan-made. Not affiliated with Marina Bay Sands.');
    for (const c of ['Rocket', 'Cutting charge', 'Detonate', 'Fly', 'Fast', 'Rebuild', 'Menu']) expect(text).toContain(c);
    expect(text).toContain('Click to play');
    expect(text.match(/Marina Bay Sands/g)).toHaveLength(1); // only inside the disclaimer
  });

  it('title art is the high-priority LCP image with explicit size', () => {
    const { q } = setup();
    const img = q((e) => e.tagName === 'img');
    expect(img.getAttribute('fetchpriority')).toBe('high');
    expect(img.getAttribute('loading')).toBeNull();
    expect(Number(img.getAttribute('width'))).toBeGreaterThan(0);
    expect(Number(img.getAttribute('height'))).toBeGreaterThan(0);
    expect(img.getAttribute('src')).toContain('img/title.webp');
  });

  it('autofocuses the Click to play button and names the canvas', () => {
    const { button, canvas } = setup();
    expect(button.hasAttribute('autofocus')).toBe(true);
    expect(button.textContent).toBe('Click to play');
    expect(canvas.getAttribute('aria-label')).toMatch(/game/i);
  });

  it('Esc (cancel) does not dismiss it', () => {
    const { dialog } = setup();
    expect(dialog.dispatch('cancel').defaultPrevented).toBe(true);
  });
});

describe('start screen play and pointer lock', () => {
  it('reports one game_start per play click, including retries', () => {
    const gtag = vi.fn();
    const { doc, button, screen } = setup(undefined, gtag);

    expect(gtag).not.toHaveBeenCalled();
    button.dispatch('click');
    doc.dispatch('pointerlockerror');
    button.dispatch('click');
    screen.dispose();
    button.dispatch('click');

    expect(gtag.mock.calls).toEqual([
      ['event', 'game_start'],
      ['event', 'game_start'],
    ]);
  });

  it('click runs onPlay (audio unlock), requests lock from the click, then closes', () => {
    const order: string[] = [];
    const { button, canvas, dialog } = setup(() => order.push('play'));
    canvas.requestPointerLock = () => void order.push('lock');
    dialog.addEventListener('close', () => order.push('close'));
    button.dispatch('click');
    expect(order).toEqual(['play', 'lock', 'close']);
    expect(dialog.open).toBe(false);
  });

  it('shows the reason text after a pointerlockerror and reopens the dialog', () => {
    const { doc, button, dialog, reason } = setup();
    button.dispatch('click');
    expect(dialog.open).toBe(false);
    doc.dispatch('pointerlockerror');
    expect(dialog.open).toBe(true);
    expect(reason.textContent).toBe(REASON_REFUSED);
    expect(reason.hidden).toBe(false);
  });

  it('reopens with a reason when lock is lost after being held, once', () => {
    const { doc, canvas, button, dialog, reason } = setup();
    button.dispatch('click');
    doc.pointerLockElement = canvas;
    doc.dispatch('pointerlockchange'); // acquired: stays closed
    expect(dialog.open).toBe(false);
    doc.pointerLockElement = null;
    doc.dispatch('pointerlockchange'); // lost (Esc or alt-tab)
    expect(dialog.open).toBe(true);
    expect(reason.textContent).toBe(REASON_LOST);
    const showCalls = dialog.showModalCalls;
    doc.dispatch('pointerlockchange');
    expect(dialog.showModalCalls).toBe(showCalls);
  });

  it('clears the reason when playing again', () => {
    const { doc, button, reason } = setup();
    button.dispatch('click');
    doc.dispatch('pointerlockerror');
    button.dispatch('click');
    expect(reason.textContent).toBe('');
    expect(reason.hidden).toBe(true);
  });

  it('does not throw if a lock request is rejected asynchronously', async () => {
    const { canvas, button, reason } = setup();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    canvas.requestPointerLock = () => Promise.reject(new Error('denied')) as unknown as void;
    button.dispatch('click');
    await new Promise((r) => setTimeout(r, 0));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expect(reason.textContent).toBe(REASON_REFUSED);
  });
});
