// Phones (< 768px): the phone layout (layouts/MobileLayout.vue). One screen, no page scrolling: the board (with a slim
// eval bar beside it) and the verdict both in view, nothing wider than the screen (also while the header shows the
// analysis progress), the move controls in two rows right below the board, the move list reachable below the
// explanation. Touch screens: text fields at 16px (iOS Safari zooms in on a smaller one).
import { expect, test } from '@playwright/test';

for (const size of [{ width: 390, height: 664 }, { width: 320, height: 568 }]) {
  test(`phone ${size.width}x${size.height}: one screen, board and verdict in view, controls below the board`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto('/?mock=1');
    await page.getByTestId('pgn-sample').click();
    await page.getByTestId('pgn-submit').click();
    await expect(page.locator('main[data-layout="m"]')).toBeVisible();
    await expect(page.getByTestId('progress')).toContainText('/');
    const fits = () => page.evaluate(() => [document.documentElement.scrollWidth <= innerWidth, document.documentElement.scrollHeight <= innerHeight]);
    expect(await fits()).toEqual([true, true]);
    await expect(page.getByTestId('progress')).toContainText('Analysis complete', { timeout: 30_000 });

    for (let i = 0; i < 6; i++) await page.getByLabel('Next move').click();
    await expect(page.getByTestId('verdict')).toBeVisible();
    expect(await fits()).toEqual([true, true]);
    const board = (await page.getByTestId('board').boundingBox())!;
    const bar = (await page.getByTestId('eval-bar').boundingBox())!;
    const verdict = (await page.getByTestId('verdict').boundingBox())!;
    const nav = (await page.getByTestId('nav').boundingBox())!;
    // the eval bar beside the board, the board nearly as wide as the screen
    expect(bar.x + bar.width).toBeLessThanOrEqual(board.x);
    expect(board.width).toBeGreaterThan(size.width * 0.7);
    // board, then the controls (two rows: the steps, then Next mistake), then the verdict
    expect(nav.y).toBeGreaterThanOrEqual(board.y + board.height - 1);
    expect(verdict.y).toBeGreaterThanOrEqual(nav.y + nav.height);
    // the card starts in view (the accuracy summary at its top; the verdict right below it, maybe a scroll away)
    expect((await page.getByTestId('verdict-bubble').boundingBox())!.y + 20).toBeLessThan(size.height);
    // first row: previous / next, big, side by side across the width; second row: the rest, Next mistake included
    const step = (await page.getByLabel('Next move').boundingBox())!;
    const back = (await page.getByLabel('Previous move').boundingBox())!;
    expect(back.y).toBe(step.y);
    expect(step.height).toBeGreaterThanOrEqual(48);
    expect(back.width + step.width).toBeGreaterThan(size.width * 0.8);
    for (const other of [page.getByLabel('First move'), page.getByLabel('Last move'), page.getByTestId('flip'), page.getByTestId('show-best')]) {
      expect((await other.boundingBox())!.y).toBeGreaterThanOrEqual(step.y + step.height);
    }
    const mistake = (await page.getByTestId('next-mistake').boundingBox())!;
    expect(mistake.y).toBeGreaterThanOrEqual(step.y + step.height);
    expect(mistake.y + mistake.height).toBeLessThanOrEqual(nav.y + nav.height + 1);
    // the card has no separate header line: the move name sits next to the label
    await expect(page.getByTestId('verdict').getByTestId('move-name')).toContainText('...');
    await expect(page.getByTestId('eval-change')).toHaveCount(0);
    // the move list is below the explanation: scrolled into reach, a tap goes to that move
    const list = page.getByTestId('move-list');
    await list.scrollIntoViewIfNeeded();
    await list.locator('[data-node]').first().click();
    await expect(page.getByTestId('verdict').getByTestId('move-name')).toContainText('1.');
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await page.screenshot({ path: `e2e/screenshots/mobile-${size.width}x${size.height}.png` });

    // the accuracy summary (top of the verdict card) is above the move list, within the screen's width; no header line
    // (no "Accuracy" title or label guide) on the phone
    const summary = page.getByTestId('summary');
    await expect(summary.getByTestId('legend-button')).toHaveCount(0);
    await summary.scrollIntoViewIfNeeded();
    const sum = (await summary.boundingBox())!;
    expect(sum.y + sum.height).toBeLessThanOrEqual((await list.boundingBox())!.y);
    expect(sum.x + sum.width).toBeLessThanOrEqual(size.width);
    // the eval graph right above the move list, as wide as the cards
    const graph = page.getByTestId('eval-graph');
    await graph.scrollIntoViewIfNeeded();
    const gb = (await graph.boundingBox())!;
    expect(gb.y + gb.height).toBeLessThanOrEqual((await list.boundingBox())!.y);
    expect(gb.width).toBeGreaterThan(size.width * 0.85);
    // a tap on the graph goes to that move and the pane stays put: the graph is still where it was (no jump to the top)
    const before = await page.getByTestId('move-name').innerText();
    await graph.click({ position: { x: gb.width * 0.6, y: gb.height / 2 } });
    await expect(page.getByTestId('move-name')).not.toHaveText(before);
    await page.waitForTimeout(200);
    expect(await page.getByTestId('explanation').evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    const after = (await graph.boundingBox())!;
    expect(after.y).toBeGreaterThanOrEqual(0);
    expect(after.y + after.height).toBeLessThanOrEqual(size.height);
    await expect(page.getByTestId('acc-you')).toHaveText(/^\d+\.\d$/);
    await expect(page.getByTestId('acc-opp')).toHaveText(/^\d+\.\d$/);
    await page.screenshot({ path: `e2e/screenshots/mobile-${size.width}x${size.height}-summary.png` });

    // the move's pros and cons are folded: "More" opens them, "Less" folds them again
    await page.getByTestId('next-mistake').click();
    await expect(page.getByTestId('verdict-points')).toHaveCount(0);
    await page.getByTestId('verdict-more').click();
    await expect(page.getByTestId('verdict-points')).toBeVisible();
    await expect(page.getByTestId('verdict-more')).toHaveText('Less');
    await page.getByTestId('verdict-more').click();
    await expect(page.getByTestId('verdict-points')).toHaveCount(0);
    expect(await fits()).toEqual([true, true]);
  });
}

test('phone: the accuracy summary is at the top of the game card / the verdict card, not a panel of its own', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  await page.goto('/?mock=1');
  await page.getByTestId('pgn-sample').click();
  await page.getByTestId('pgn-submit').click();
  await expect(page.getByTestId('game-overview')).toBeVisible();
  await expect(page.getByTestId('summary')).toHaveCount(1);
  await expect(page.getByTestId('game-overview').getByTestId('summary')).toBeVisible();
  await page.getByLabel('Next move').click();
  await expect(page.getByTestId('game-overview')).toHaveCount(0);
  await expect(page.getByTestId('summary')).toHaveCount(1);
  const card = page.getByTestId('verdict-bubble');
  await expect(card.getByTestId('summary')).toBeVisible();
  const sum = (await card.getByTestId('summary').boundingBox())!;
  expect(sum.y).toBeLessThan((await card.getByTestId('verdict').boundingBox())!.y);
});

test.describe('touch screen', () => {
  test('no double-tap zoom: a quick second tap on a button is another tap', async ({ page }) => {
    await page.goto('/?mock=1');
    expect(await page.evaluate(() => getComputedStyle(document.body).touchAction)).toBe('manipulation');
  });

  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });
  test('text fields are 16px, so iOS Safari does not zoom in on focus', async ({ page }) => {
    await page.goto('/?mock=1');
    for (const id of ['cc-username', 'pgn-input']) {
      const size = await page.getByTestId(id).evaluate((el) => getComputedStyle(el).fontSize);
      expect(size, id).toBe('16px');
    }
  });
});
