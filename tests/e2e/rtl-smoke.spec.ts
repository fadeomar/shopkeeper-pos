import { expect, test } from '@playwright/test';
import { initializeDemoData, loginAsOwner } from './helpers/auth';

// Arabic / right-to-left smoke: the document is RTL, core finance screens render
// Arabic text, and nothing overflows the viewport sideways. Screenshots are
// attached to the test output for a visual check.
const ROUTES = ['/customers', '/suppliers', '/expenses', '/reports', '/reports/z', '/inventory', '/bills'];

test.describe('Arabic RTL smoke', () => {
  test('core finance screens are RTL, translated and do not overflow', async ({ page }, testInfo) => {
    await loginAsOwner(page);
    await initializeDemoData(page);
    await page.addInitScript(() => window.localStorage.setItem('shopkeeper-pos-locale', 'ar'));

    for (const route of ROUTES) {
      await page.goto(route);
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
      await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      // Arabic text is actually shown (not English fallbacks)
      await expect(page.locator('main'), `${route} has Arabic text`).toContainText(/[\u0600-\u06FF]/);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${route} horizontal overflow`).toBeLessThanOrEqual(1);
      await page.screenshot({ path: testInfo.outputPath(`rtl-${route.replace(/\//g, '_')}.png`), fullPage: false });
    }
  });
});
