import { expect, test } from '@playwright/test';
import { initializeDemoData, loginAsOwner } from './helpers/auth';

test.describe('authenticated opening balances', () => {
  test('owner records a customer opening balance once and it shows in the balance', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'opening balance flow runs once on desktop');

    const customerName = `E2E Opening Customer ${Date.now()}`;
    await loginAsOwner(page);
    await initializeDemoData(page);
    await page.goto('/customers');

    await page.getByRole('button', { name: /^add customer$/i }).click();
    const add = page.getByRole('dialog', { name: /add customer/i });
    await add.getByPlaceholder(/customer name/i).fill(customerName);
    await add.getByRole('button', { name: /^save customer$/i }).click();

    await page.getByPlaceholder(/search customer name or phone/i).fill(customerName);
    await page.getByRole('row', { name: new RegExp(customerName) }).getByRole('button', { name: /view/i }).click();
    const details = page.getByRole('dialog', { name: new RegExp(customerName) });
    await details.getByRole('button', { name: /add opening balance/i }).click();

    const form = page.getByRole('dialog', { name: /add opening balance/i });
    await expect(form).toBeVisible();
    await form.getByRole('textbox').first().fill('300');
    await form.getByRole('button', { name: /add opening balance/i }).click();

    await expect(page.getByText(/opening balance saved/i).first()).toBeVisible();
    await expect(details.getByText(/opening balance:/i)).toContainText('300.00');
    // Recorded once: the add action is gone and the row balance includes it.
    await expect(details.getByRole('button', { name: /add opening balance/i })).toHaveCount(0);

    // A later change is a reasoned correction that keeps the earlier entry.
    await details.getByRole('button', { name: /^correct$/i }).click();
    const fix = page.getByRole('dialog', { name: /correct opening balance/i });
    await expect(fix).toBeVisible();
    await expect(fix.getByRole('button', { name: /^correct$/i })).toBeDisabled(); // reason required
    await fix.getByRole('textbox').first().fill('250');
    await fix.getByRole('textbox', { name: /reason for the correction/i }).fill('Wrong figure copied');
    await fix.getByRole('button', { name: /^correct$/i }).click();
    await expect(page.getByText(/opening balance corrected/i).first()).toBeVisible();
    await expect(details.getByText(/opening balance:/i)).toContainText('250.00');
    await details.getByText(/^history$/i).click();
    await expect(details.getByText(/version 1/i)).toContainText('300.00');
    await details.getByRole('button', { name: /^close$/i }).first().click();
    await expect(page.getByRole('row', { name: new RegExp(customerName) })).toContainText('250.00');
  });

  test('owner records, pays against and corrects a supplier opening balance', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'supplier opening balance flow runs once on desktop');

    const supplierName = `E2E Opening Supplier ${Date.now()}`;
    await loginAsOwner(page);
    await initializeDemoData(page);
    await page.goto('/suppliers');

    await page.getByRole('button', { name: /^add supplier$/i }).click();
    const add = page.getByRole('dialog', { name: /add supplier/i });
    await add.getByPlaceholder(/supplier name/i).fill(supplierName);
    await add.getByRole('button', { name: /^save supplier$/i }).click();

    await page.getByPlaceholder(/search by supplier name or phone/i).fill(supplierName);
    await page.getByRole('row', { name: new RegExp(supplierName) }).getByRole('button', { name: /view/i }).click();
    const details = page.getByRole('dialog', { name: new RegExp(supplierName) });
    await details.getByRole('button', { name: /add opening balance/i }).click();
    const form = page.getByRole('dialog', { name: /add opening balance/i });
    await form.getByRole('textbox').first().fill('500');
    await form.getByRole('button', { name: /add opening balance/i }).click();
    await expect(details.getByText(/opening balance:/i)).toContainText('500.00');

    // a supplier payment settles part of it (balance owed 500 - 200)
    await details.getByRole('button', { name: /record payment/i }).click();
    const pay = page.getByRole('dialog', { name: /record payment/i });
    await pay.getByRole('textbox').first().fill('200');
    await pay.getByRole('button', { name: /^save payment$/i }).click();
    await expect(page.getByText(/payment saved/i).first()).toBeVisible();

    // correct the opening balance; the earlier entry stays in the history
    await details.getByRole('button', { name: /^correct$/i }).click();
    const fix = page.getByRole('dialog', { name: /correct opening balance/i });
    await fix.getByRole('textbox').first().fill('450');
    await fix.getByRole('textbox', { name: /reason for the correction/i }).fill('Invoice re-checked');
    await fix.getByRole('button', { name: /^correct$/i }).click();
    await expect(details.getByText(/opening balance:/i)).toContainText('450.00');
    await details.getByText(/^history$/i).click();
    await expect(details.getByText(/version 1/i)).toContainText('500.00');
    await details.getByRole('button', { name: /^close$/i }).first().click();
    // balance owed 450 - 200 = 250
    await expect(page.getByRole('row', { name: new RegExp(supplierName) })).toContainText('250.00');
  });
});
