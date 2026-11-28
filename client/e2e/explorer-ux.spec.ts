// (Explorer) "Moves here" shows what players played next to the engine's moves: a "% played" bar on each engine
// move, popular moves outside the engine's list below a rule, and the rating picker + game count at the bottom.
// Checked on a laptop and a phone in a few opening positions of the sample game.
// Needs the explorer database (node explorer/src/build.ts <dump or slice> → data/explorer/explorer.db, which the dev
// server's /api/explorer reads; env EXPLORER_DB for another file): skipped without it.
// Screenshots: e2e/screenshots/explorer/<ply>-<size>.png (gitignored, not compared: for looking at).
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const DB = process.env.EXPLORER_DB ?? path.resolve(import.meta.dirname, '..', '..', 'data', 'explorer', 'explorer.db');
const OUT = 'e2e/screenshots/explorer';
/** After 2. Nf3 (Black to move), 4. c3 (Black), 4... Nf6 (White), 8... g5 (White: rare at 1000–1199, few or no games). */
const PLIES = [3, 7, 8, 16];
const SIZES = [
  { name: 'laptop', width: 1366, height: 768 },
  { name: 'phone', width: 390, height: 844 },
];

test.skip(!fs.existsSync(DB), 'no explorer database (run node explorer/src/build.ts)');

async function openSample(page: Page) {
  await page.addInitScript(() => localStorage.setItem('chess-coach:show-best', '1'));
  await page.goto('/?mock=1');
  await page.getByTestId('pgn-sample').click();
  await page.getByTestId('pgn-submit').click();
  await expect(page.getByTestId('board')).toBeVisible();
  await expect(page.getByTestId('progress')).toContainText('Analysis complete', { timeout: 30_000 });
}

async function goToPly(page: Page, ply: number) {
  await page.keyboard.press('Home');
  for (let i = 0; i < ply; i++) await page.keyboard.press('ArrowRight');
  // the players' moves are in: the footer shows a game count (or "no games here")
  await expect(page.getByTestId('explorer-games')).toBeVisible({ timeout: 15_000 });
}

for (const size of SIZES) {
  test(`explorer in "Moves here" on a ${size.name}`, async ({ page }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    await openSample(page);
    for (const ply of PLIES) {
      await goToPly(page, ply);
      const panel = page.getByTestId('top-ideas');
      await expect(panel.getByTestId('explorer-footer')).toBeVisible();
      const none = (await page.getByTestId('explorer-games').textContent())?.trim() === 'no games here';
      if (none) await expect(panel.getByTestId('explorer-share')).toHaveCount(0);
      else await expect(panel.getByText(/^(\d+|<1)%$/).first()).toBeVisible();
      await page.screenshot({ path: `${OUT}/${ply}-${size.name}.png` });
    }
  });
}
