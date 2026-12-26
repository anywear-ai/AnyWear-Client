// Browser regression for the #559 subagent/tool-call UI.
//
// The harness renders a real accepted history message containing a root
// tool_call + tool_result and a task_card in the same assistant message. Both
// the "1 tool call" group and the separately titled task card must be visible;
// the task card must not overlap or consume the tool group, and its child
// summary stays collapsed until the reader opens it.

import { test, expect } from '@playwright/test';

test('root tool-call group and the titled subagent task card both render without overlap', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 720 });
  await page.goto('/browser/stylist-scroll-harness.html?task');
  await expect(page.locator('[data-slot="aui_thread-viewport"]')).toBeVisible();
  await expect(page.locator('[data-message-id]')).toHaveCount(12);

  const toolGroupTrigger = page.getByRole('button', { name: '1 tool call', exact: true });
  await expect(toolGroupTrigger).toBeVisible();

  const taskCard = page.locator('[data-slot="task-card"]');
  await expect(taskCard).toHaveCount(1);
  const taskButton = taskCard.locator('button');
  await expect(taskButton).toContainText('Wardrobe scout');
  await expect(taskButton).not.toContainText('Find wardrobe facts');
  await expect(taskButton).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('Wardrobe has three jackets.')).toHaveCount(0);

  const layout = await page.evaluate(() => {
    const toolGroup = document.querySelector('[data-slot="tool-group-root"]') as HTMLElement;
    const card = document.querySelector('[data-slot="task-card"]') as HTMLElement;
    const toolRect = toolGroup.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    return {
      insideToolGroup: card.closest('[data-slot="tool-group-root"]') !== null,
      toolBottom: toolRect.bottom,
      cardTop: cardRect.top,
      toolHeight: toolRect.height,
      cardHeight: cardRect.height,
    };
  });
  expect(layout.insideToolGroup).toBe(false);
  expect(layout.toolHeight).toBeGreaterThan(0);
  expect(layout.cardHeight).toBeGreaterThan(0);
  expect(layout.cardTop).toBeGreaterThanOrEqual(layout.toolBottom);

  await taskButton.click();
  await expect(taskButton).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('Wardrobe has three jackets.')).toBeVisible();
  await expect(toolGroupTrigger).toBeVisible();
});
