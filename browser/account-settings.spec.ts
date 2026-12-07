import { test, expect } from './fixtures';

/**
 * Issue 27 — the Settings Hub, the account information page and the destructive
 * delete confirmation, driven in a real browser.
 *
 * Every Service and cloud boundary is the shared fixture's mock: the session is a
 * pair of unsigned synthetic tokens, `GET /users/me` answers the fixture account
 * (`test@anywear.local`, no phone), and no real identity exists. The delete dialog
 * is only opened and typed into; the confirmed request is never sent, so the
 * fixture's session is never ended here.
 */
test.describe('Account settings', () => {
  test('the gear opens the hub and Account information opens the account page', async ({ authenticatedPage: page }) => {
    await page.goto('/dashboard');

    // The header control is named `Account settings`: the desktop navigation
    // already carries a link named `Settings`, and two controls must not answer
    // to one name.
    await page.getByRole('link', { name: 'Account settings' }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();

    await page.getByRole('link', { name: 'Account information' }).click();
    await expect(page).toHaveURL(/\/settings\/account$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Account information' })).toBeVisible();

    // The fixture's account is test@anywear.local; only the masked form renders.
    await expect(page.getByText('test***@anywear.local')).toBeVisible();
    await expect(page.getByText('test@anywear.local', { exact: true })).toHaveCount(0);
  });

  test('the delete confirmation stays disabled until DELETE is typed exactly', async ({ authenticatedPage: page }) => {
    await page.goto('/settings/account');

    await page.getByRole('button', { name: 'Delete account' }).click();
    await expect(page.getByRole('dialog', { name: 'Delete account' })).toBeVisible();

    const confirm = page.getByRole('button', { name: 'Delete account permanently' });
    await expect(confirm).toBeDisabled();

    const input = page.getByLabel('Type DELETE to confirm');
    await input.fill('delete');
    await expect(confirm).toBeDisabled();

    await input.fill('DELETE ');
    await expect(confirm).toBeDisabled();

    await input.fill('DELETE');
    await expect(confirm).toBeEnabled();
  });
});
