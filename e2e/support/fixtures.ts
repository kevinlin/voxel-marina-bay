import { test as base, expect } from '@playwright/test';
import { Game } from './game';

interface Fixtures {
  /** Every console.error, uncaught page error and worker console.error since the page was created. */
  consoleErrors: string[];
  game: Game;
}

export const test = base.extend<Fixtures>({
  // auto: listeners are attached before the first navigation in every scenario, not only those that ask for them.
  consoleErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(`console.error: ${m.text()} (${m.location().url})`);
      });
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      // The sim runs in a worker; its console is a separate source.
      page.on('worker', (w) =>
        w.on('console', (m) => {
          if (m.type() === 'error') errors.push(`worker console.error: ${m.text()}`);
        }),
      );
      await use(errors);
    },
    { auto: true },
  ],

  game: async ({ page }, use) => {
    await use(new Game(page));
  },
});

export { expect };
