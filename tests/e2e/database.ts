import { expect, type Page } from '@playwright/test';

// Source-mode E2E waits for the real autosave before observing the SQLite API.
export async function savedState(page: Page, key: string): Promise<any> {
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const modulePath = '/src/storage.ts';
        const storage = await import(modulePath);
        const state = storage.getStateStatus();
        return state.ready && !state.saving;
      }),
    )
    .toBe(true);
  return (await (await page.request.get('/api/state')).json()).entries[key]?.value;
}
