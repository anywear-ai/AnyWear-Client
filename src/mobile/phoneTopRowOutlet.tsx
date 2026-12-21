import { useSyncExternalStore } from 'react';

/**
 * The phone top row's single outlet for the Wardrobe root's official TabsList.
 *
 * This is a plain app-owned DOM slot registry, not state: the shell publishes
 * the slot element with a native callback ref, and the Wardrobe page reads it
 * to portal its one TabsList (owned by the page's Tabs context) into the row.
 * `setPhoneTopRowOutlet` is safe to pass straight to React's `ref`; passing
 * `null` on unmount leaves no stale slot behind.
 */
let slotElement: HTMLElement | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

export function subscribePhoneTopRowOutlet(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getPhoneTopRowOutletElement(): HTMLElement | null {
  return slotElement;
}

export function setPhoneTopRowOutlet(element: HTMLElement | null): void {
  if (slotElement === element) return;
  slotElement = element;
  emit();
}

export function usePhoneTopRowOutletElement(): HTMLElement | null {
  return useSyncExternalStore(
    subscribePhoneTopRowOutlet,
    getPhoneTopRowOutletElement,
    getPhoneTopRowOutletElement,
  );
}

export function resetPhoneTopRowOutletForTests(): void {
  slotElement = null;
  listeners.clear();
}
