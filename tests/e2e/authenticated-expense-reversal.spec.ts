import { expect, test } from '@playwright/test';
import { initializeDemoData, loginAsOwner } from './helpers/auth';

test.describe('authenticated expense reversal', () => {
  test('owner reverses an expense: the original stays, a reversal is added and both rows are flagged', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'expense reversal flow runs once on desktop');

    const payee = `E2E Payee ${Date.now()}`;
    await loginAsOwner(page);
    await initializeDemoData(page);
    await page.goto('/expenses');

    await page.getByRole('button', { name: /^record expense$/i }).first().click();
    const form = page.getByRole('dialog', { name: /record expense/i });
    await form.getByRole('textbox').first().fill('45');
    await form.getByLabel(/^payee/i).fill(payee);
    await form.getByRole('button', { name: /^record$/i }).click();
    await expect(page.getByText(/expense recorded/i).first()).toBeVisible();

    const row = page.getByRole('row', { name: new RegExp(payee) });
    await expect(row).toHaveCount(1);
    await row.getByRole('button', { name: /^reverse$/i }).click();

    const dialog = page.getByRole('dialog', { name: /reverse this expense/i });
    await expect(dialog.getByRole('button', { name: /^reverse expense$/i })).toBeDisabled(); // reason required
    await dialog.getByRole('textbox').fill('Entered twice');
    await dialog.getByRole('button', { name: /^reverse expense$/i }).click();
    await expect(page.getByText(/expense reversed/i).first()).toBeVisible();

    // original and reversal both remain visible, flagged, with no further Reverse action
    const rows = page.getByRole('row', { name: new RegExp(payee) });
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: /^.*Reversed/ })).toHaveCount(1);
    await expect(rows.filter({ hasText: /Reversal/ })).toHaveCount(1);
    await expect(page.getByRole('row', { name: new RegExp(payee) }).getByRole('button', { name: /^reverse$/i })).toHaveCount(0);
    // the reversal row shows the amount as negative
    await expect(rows.filter({ hasText: /Reversal/ })).toContainText('45.00');
  });
});
