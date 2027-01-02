import type { Page } from '@playwright/test';

/**
 * Browser-side proof for #580: tracks the assistant message root across the
 * optimistic-to-accepted handoff with a MutationObserver (no sleeps) and a
 * capture-phase `animationstart` listener whose target must be the assistant
 * message root element itself, so the working dot and action-bar animations
 * never count as a bubble entry animation.
 */
export interface AssistantContinuitySnapshot {
  readonly firstId: string | null;
  readonly firstConnected: boolean;
  readonly firstNodeKey: number | null;
  readonly firstIdStillPresent: boolean;
  readonly currentAssistantIds: readonly string[];
  readonly currentNewRootNodeKeys: readonly number[];
  readonly newRootCount: number;
  readonly insertions: readonly string[];
  readonly removals: readonly string[];
  /** Entry animation starts on any non-initial assistant root element. */
  readonly animationStarts: number;
  /** Entry animation starts whose target is the tracked first root element. */
  readonly trackedAnimationStarts: number;
  readonly animationTargets: readonly string[];
  readonly activeElementIsFirst: boolean;
  readonly indicatorPresent: boolean;
  readonly indicatorAriaLabel: string | null;
  readonly currentRootAnimationName: string;
  readonly currentIndicatorAnimationName: string;
}

declare global {
  interface Window {
    __stylistContinuity: {
      snapshot: () => AssistantContinuitySnapshot;
    };
  }
}

export async function installAssistantContinuityProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const selector = '[data-slot="aui_assistant-message-root"]';
    const initial = new Set<Element>(Array.from(document.querySelectorAll(selector)));
    let firstRoot: Element | null = null;
    let firstId: string | null = null;
    const insertions: string[] = [];
    const removals: string[] = [];
    const animationTargets: string[] = [];
    let animationStarts = 0;
    let trackedAnimationStarts = 0;
    const rootKeys = new WeakMap<Element, number>();
    let nextKey = 1;
    const keyFor = (root: Element): number => {
      const existing = rootKeys.get(root);
      if (existing !== undefined) return existing;
      const key = nextKey;
      nextKey += 1;
      rootKeys.set(root, key);
      return key;
    };
    const rootsIn = (node: Node): Element[] => {
      if (!(node instanceof Element)) return [];
      const found: Element[] = [];
      if (node.matches(selector)) found.push(node);
      for (const root of node.querySelectorAll(selector)) found.push(root);
      return found;
    };
    const handle = (records: readonly MutationRecord[]): void => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          for (const root of rootsIn(node)) {
            if (initial.has(root)) continue;
            const id = root.getAttribute('data-message-id') ?? '';
            insertions.push(id);
            if (firstRoot === null) {
              firstRoot = root;
              firstId = id;
            }
          }
        }
        for (const node of record.removedNodes) {
          for (const root of rootsIn(node)) {
            if (initial.has(root)) continue;
            removals.push(root.getAttribute('data-message-id') ?? '');
          }
        }
      }
    };
    const observer = new MutationObserver(handle);
    document.addEventListener('animationstart', (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.getAttribute('data-slot') !== 'aui_assistant-message-root') return;
      if (initial.has(target)) return;
      animationStarts += 1;
      animationTargets.push(target.getAttribute('data-message-id') ?? '');
      if (target === firstRoot) trackedAnimationStarts += 1;
    }, true);
    observer.observe(document.body, { childList: true, subtree: true });
    window.__stylistContinuity = {
      snapshot: () => {
        handle(observer.takeRecords());
        const current = Array.from(document.querySelectorAll<HTMLElement>(selector));
        const currentNew = current.filter((root) => !initial.has(root));
        const lastNew = currentNew.at(-1) ?? null;
        const currentIds = current.map((root) => root.getAttribute('data-message-id') ?? '');
        const indicator = lastNew?.querySelector('[data-slot="aui_assistant-message-indicator"]') ?? null;
        const currentIndicator = lastNew?.querySelector<HTMLElement>(
          '[data-slot="aui_assistant-message-indicator"]',
        ) ?? null;
        return {
          firstId,
          firstConnected: firstRoot?.isConnected ?? false,
          firstNodeKey: firstRoot === null ? null : keyFor(firstRoot),
          firstIdStillPresent: firstId !== null && currentIds.includes(firstId),
          currentAssistantIds: currentIds,
          currentNewRootNodeKeys: currentNew.map((root) => keyFor(root)),
          newRootCount: currentNew.length,
          insertions,
          removals,
          animationStarts,
          trackedAnimationStarts,
          animationTargets,
          activeElementIsFirst: firstRoot !== null && document.activeElement === firstRoot,
          indicatorPresent: indicator !== null,
          indicatorAriaLabel: indicator?.getAttribute('aria-label') ?? null,
          currentRootAnimationName: lastNew === null
            ? ''
            : window.getComputedStyle(lastNew).animationName,
          currentIndicatorAnimationName: currentIndicator === null
            ? ''
            : window.getComputedStyle(currentIndicator).animationName,
        };
      },
    };
  });
}

export async function continuitySnapshot(page: Page): Promise<AssistantContinuitySnapshot> {
  return page.evaluate(() => window.__stylistContinuity.snapshot());
}

export async function waitForRootAnimations(page: Page, messageId: string): Promise<void> {
  await page.waitForFunction((id) => {
    const root = document.querySelector(
      `[data-slot="aui_assistant-message-root"][data-message-id="${id}"]`,
    );
    if (root === null) return false;
    const animations = root.getAnimations({ subtree: false });
    return animations.every((animation) => animation.playState === 'finished');
  }, messageId);
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
}

export interface AssistantBox {
  readonly width: number;
  readonly height: number;
  readonly viewportBottomDistance: number;
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly footerHeight: number;
  readonly indicatorHeight: number;
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly footerTopDistance: number;
}

export async function assistantBox(page: Page, messageId: string): Promise<AssistantBox> {
  return page.evaluate((id) => {
    const root = document.querySelector<HTMLElement>(
      `[data-slot="aui_assistant-message-root"][data-message-id="${id}"]`,
    );
    const viewport = document.querySelector<HTMLElement>('[data-slot="aui_thread-viewport"]');
    if (root === null || viewport === null) throw new Error('the assistant root or thread viewport is missing');
    const rootRect = root.getBoundingClientRect();
    const viewportRect = viewport.getBoundingClientRect();
    const content = root.querySelector<HTMLElement>('[data-slot="aui_assistant-message-content"]');
    const footer = root.querySelector<HTMLElement>('[data-slot="aui_assistant-message-footer"]');
    const indicator = root.querySelector<HTMLElement>('[data-slot="aui_assistant-message-indicator"]');
    const contentRect = content?.getBoundingClientRect() ?? { width: 0, height: 0 };
    const footerRect = footer?.getBoundingClientRect() ?? { width: 0, height: 0 };
    const indicatorRect = indicator?.getBoundingClientRect() ?? { height: 0 };
    const viewportFooter = viewport.querySelector<HTMLElement>('[data-slot="aui_thread-viewport-footer"]');
    return {
      width: rootRect.width,
      height: rootRect.height,
      viewportBottomDistance: viewportRect.bottom - rootRect.bottom,
      contentWidth: contentRect.width,
      contentHeight: contentRect.height,
      footerHeight: footerRect.height,
      indicatorHeight: indicatorRect.height,
      scrollTop: viewport.scrollTop,
      scrollHeight: viewport.scrollHeight,
      clientHeight: viewport.clientHeight,
      footerTopDistance: viewportFooter === null
        ? 0
        : viewportFooter.getBoundingClientRect().top - rootRect.bottom,
    };
  }, messageId);
}
