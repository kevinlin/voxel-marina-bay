// Minimal DOM fakes (no jsdom/happy-dom installed). Supports only what src/ui uses.
type Listener = (e: FakeEvent) => void;

export class FakeEvent {
  defaultPrevented = false;
  code = '';
  repeat = false;
  ctrlKey = false;
  metaKey = false;
  altKey = false;
  shiftKey = false;
  constructor(public type: string) {}
  preventDefault(): void {
    this.defaultPrevented = true;
  }
}

export class FakeNode {
  listeners = new Map<string, Listener[]>();
  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type);
    if (list) this.listeners.set(type, list.filter((l) => l !== fn));
  }
  dispatch(type: string, init: Partial<FakeEvent> = {}): FakeEvent {
    const e = Object.assign(new FakeEvent(type), init);
    for (const fn of this.listeners.get(type) ?? []) fn(e);
    return e;
  }
}

export class FakeElement extends FakeNode {
  attrs = new Map<string, string>();
  children: (FakeElement | string)[] = [];
  className = '';
  hidden = false;
  private _text: string | null = null;
  constructor(public tagName: string) {
    super();
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }
  append(...nodes: (FakeElement | string)[]): void {
    this.children.push(...nodes);
  }
  remove(): void {}
  get textContent(): string {
    if (this._text !== null) return this._text;
    return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  set textContent(v: string) {
    this._text = v;
    this.children = [];
  }
  find(pred: (el: FakeElement) => boolean): FakeElement | undefined {
    if (pred(this)) return this;
    for (const c of this.children) {
      if (typeof c !== 'string') {
        const hit = c.find(pred);
        if (hit) return hit;
      }
    }
    return undefined;
  }
}

export class FakeDialog extends FakeElement {
  open = false;
  showModalCalls = 0;
  constructor() {
    super('dialog');
  }
  showModal(): void {
    if (this.open) throw new Error('InvalidStateError: dialog already open');
    this.open = true;
    this.showModalCalls++;
  }
  close(): void {
    this.open = false;
    this.dispatch('close');
  }
}

export class FakeDetails extends FakeElement {
  open = false;
  constructor() {
    super('details');
  }
}

export class FakeCanvas extends FakeElement {
  lockRequests = 0;
  constructor() {
    super('canvas');
  }
  requestPointerLock(): void {
    this.lockRequests++;
  }
}

export class FakeDocument extends FakeNode {
  body = new FakeElement('body');
  pointerLockElement: FakeElement | null = null;
  createElement(tag: string): FakeElement {
    if (tag === 'dialog') return new FakeDialog();
    if (tag === 'details') return new FakeDetails();
    return new FakeElement(tag);
  }
}
