import { test, expect } from '@playwright/test';
import { signInWithNewUser } from './helpers';

function ymdYesterday(): string {
  const d = new Date(Date.now() - 86_400_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

test.describe('Service log lifecycle @e2e', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('switch Log -> Service, log service with overdue reminder, verify nav dot, navigate to Service, and complete Log done', async ({
    page,
    context,
  }) => {
    await context.clearPermissions();
    await signInWithNewUser(page);

    // Switch Log mode from Fuel -> Service
    const modeGroup = page.getByRole('group', { name: 'Entry type' });
    await modeGroup.getByRole('button', { name: 'Service' }).click();
    await expect(page.getByRole('heading', { name: 'Log Service Entry' })).toBeVisible({
      timeout: 20_000,
    });

    // Log a service with an overdue due date
    await page.locator('#maintenance-title').fill('Annual Oil Change');
    await page.locator('#maintenance-cost').fill('120');
    await page.locator('#maintenance-odometer').fill('45000');
    await page.locator('#maintenance-nextDueDate').fill(ymdYesterday());
    await page.getByRole('button', { name: 'Save Service' }).click();

    await expect(page.getByText('Service record saved!')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('link', { name: 'View in Service' })).toBeVisible();

    // Verify red overdue dot on the Service nav tab
    const navDot = page.getByTestId('desktop-nav-service-dot');
    await expect(navDot).toBeVisible({ timeout: 20_000 });
    await expect(navDot).toHaveClass(/bg-red-500/);

    // Navigate to Service tab (/maintenance)
    await page.locator('header nav').getByRole('link', { name: /Service/ }).click();
    await expect(page).toHaveURL(/\/maintenance/);
    await expect(page.getByRole('heading', { name: 'Service & Maintenance' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.locator('article', { hasText: 'Annual Oil Change' })).toBeVisible();
    await expect(page.getByText('Overdue', { exact: true })).toBeVisible();

    // Click "Log done" to open prefilled sheet and record the follow-up service
    await page.getByRole('button', { name: /Log done — Annual Oil Change/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('#maintenance-title')).toHaveValue('Annual Oil Change');

    await dialog.locator('#maintenance-cost').fill('135');
    await dialog.locator('#maintenance-odometer').fill('45500');
    await dialog.getByRole('button', { name: 'Save Service' }).click();

    await expect(dialog).toBeHidden({ timeout: 20_000 });
    await expect(page.getByText('Service record saved!')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('desktop-nav-service-dot')).toBeHidden({ timeout: 20_000 });
  });
});
