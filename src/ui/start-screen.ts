import './styles.css';
import { h } from './dom';

export const REASON_REFUSED = 'Pointer lock was refused by the browser. Click to play to try again.';
export const REASON_LOST = 'Pointer lock was lost (Esc or switching windows), so the game is paused.';

const TITLE_ID = 'start-title';
const CREDIT = '© OpenStreetMap contributors';
const DISCLAIMER = 'Fan-made. Not affiliated with Marina Bay Sands.';

const CONTROLS: [keys: string, action: string][] = [
  ['W A S D', 'Move'],
  ['Space', 'Jump'],
  ['1', 'Rocket'],
  ['2', 'Cutting charge'],
  ['Left click', 'Use tool'],
  ['G', 'Detonate'],
  ['F', 'Fly'],
  ['Shift', 'Fast'],
  ['R', 'Rebuild'],
  ['Esc', 'Menu'],
];

export interface StartScreenOptions {
  canvas: HTMLCanvasElement;
  /** Runs first inside the "Click to play" gesture: create/resume the AudioContext here (`audio.unlock()`). */
  onPlay?: () => void;
  /** Runs whenever the dialog opens (start, lock refused, lock lost): pause the game here. */
  onShow?: (reason: string) => void;
  doc?: Document;
}

export interface StartScreen {
  readonly dialog: HTMLDialogElement;
  readonly isOpen: boolean;
  /** Open the dialog (no-op if open), optionally with a one-line reason. */
  show(reason?: string): void;
  dispose(): void;
}

export function createStartScreen(opts: StartScreenOptions): StartScreen {
  const doc = opts.doc ?? document;
  const { canvas } = opts;
  canvas.setAttribute('aria-label', 'Voxel Marina Bay game view: first-person 3D scene of the bay and its towers');

  const img = h(doc, 'img', {
    class: 'start-art',
    src: `${import.meta.env.BASE_URL}img/title.webp`,
    alt: 'Voxel-style Marina Bay skyline at golden hour with dust and debris around three towers',
    width: '1920',
    height: '1081',
    fetchpriority: 'high',
    decoding: 'async',
  });
  const reason = h(doc, 'p', { class: 'start-reason', role: 'status' });
  reason.hidden = true;
  const button = h(doc, 'button', { class: 'start-play', type: 'button', autofocus: true }, 'Click to play');

  const controls = h(
    doc,
    'ul',
    { class: 'start-controls', 'aria-label': 'Controls' },
    ...CONTROLS.map(([keys, action]) => h(doc, 'li', {}, h(doc, 'kbd', {}, keys), action)),
  );
  const credit = h(
    doc,
    'a',
    { href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener noreferrer' },
    CREDIT,
  );
  const footer = h(doc, 'footer', { class: 'start-legal' }, h(doc, 'p', {}, credit), h(doc, 'p', {}, DISCLAIMER));

  const dialog = h(
    doc,
    'dialog',
    { class: 'start-screen', 'aria-labelledby': TITLE_ID, closedby: 'none' },
    img,
    h(
      doc,
      'div',
      { class: 'start-body' },
      h(doc, 'h1', { id: TITLE_ID }, 'Voxel Marina Bay'),
      h(doc, 'p', { class: 'start-tagline' }, 'Bring down the towers. Everything breaks, falls and piles up.'),
      reason,
      button,
      controls,
      footer,
    ),
  );
  doc.body.append(dialog);

  let locked = false;

  const show = (why = '') => {
    reason.textContent = why;
    reason.hidden = why === '';
    if (dialog.open) return;
    dialog.showModal();
    opts.onShow?.(why);
  };

  const onCancel = (e: Event) => e.preventDefault(); // Esc must not dismiss; Esc in game releases the lock, which reopens us
  const onClick = () => {
    reason.textContent = '';
    reason.hidden = true;
    try {
      opts.onPlay?.(); // user activation: AudioContext create/resume
    } catch (err) {
      console.info('start screen: onPlay failed', err);
    }
    try {
      const pending: unknown = canvas.requestPointerLock();
      if (pending && typeof (pending as Promise<void>).catch === 'function') {
        (pending as Promise<void>).catch(() => show(REASON_REFUSED));
      }
    } catch {
      show(REASON_REFUSED);
      return;
    }
    if (dialog.open) dialog.close();
  };
  const onLockError = () => {
    locked = false;
    show(REASON_REFUSED);
  };
  const onLockChange = () => {
    if (doc.pointerLockElement === canvas) {
      locked = true;
    } else if (locked) {
      locked = false;
      show(REASON_LOST);
    }
  };

  dialog.addEventListener('cancel', onCancel);
  button.addEventListener('click', onClick);
  doc.addEventListener('pointerlockerror', onLockError);
  doc.addEventListener('pointerlockchange', onLockChange);

  show();

  return {
    dialog,
    get isOpen() {
      return dialog.open;
    },
    show,
    dispose() {
      dialog.removeEventListener('cancel', onCancel);
      button.removeEventListener('click', onClick);
      doc.removeEventListener('pointerlockerror', onLockError);
      doc.removeEventListener('pointerlockchange', onLockChange);
      if (dialog.open) dialog.close();
      dialog.remove();
    },
  };
}
