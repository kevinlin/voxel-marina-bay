import type { Footprint } from '../types';
import { buildBackdrop, type BackdropMsg } from './backdrop';

declare const WorkerGlobalScope: { new (): unknown } | undefined;

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  const scope = self as unknown as {
    postMessage(m: BackdropMsg, t?: ArrayBuffer[]): void;
    onmessage: ((e: MessageEvent<{ t: 'start'; footprints: Footprint[] }>) => void) | null;
  };
  scope.onmessage = (e) => {
    if (e.data.t === 'start') buildBackdrop(e.data.footprints, (msg, transfer) => scope.postMessage(msg, transfer));
  };
}
