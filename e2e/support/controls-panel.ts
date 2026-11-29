import type { Locator, Page } from '@playwright/test';

// The on-screen controls panel (src/ui/controls.ts): a <details> whose <summary> reads "H · Controls". It is found by
// that structure, not by a class name or test id, because the plan fixes the structure and nothing else. The start
// dialog also has a controls list, but it is a <ul>, not a <details>, so it never matches.

export class ControlsPanel {
  readonly details: Locator;

  constructor(page: Page) {
    this.details = page.locator('details').filter({ has: page.locator('summary', { hasText: /controls/i }) });
  }

  /** How many controls panels the page has. The scenario expects exactly one. */
  count(): Promise<number> {
    return this.details.count();
  }

  /** The <details> element's `open` property. */
  isOpen(): Promise<boolean> {
    return this.details.evaluate((el) => (el as HTMLDetailsElement).open);
  }

  /** What a person can read in the panel right now: `innerText` leaves out the collapsed rows of a closed <details>. */
  visibleText(): Promise<string> {
    return this.details.evaluate((el) => (el as HTMLElement).innerText);
  }
}
