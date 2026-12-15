// Shared jsdom primitives the official shadcn/assistant-ui components observe.

import { installTestMatchMedia } from './viewport';

// jsdom has no matchMedia; the desktop default keeps the existing component
// tests on the desktop contract. Mobile tests resize through setTestViewportWidth.
installTestMatchMedia();

if (typeof globalThis.ResizeObserver !== 'function') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
}

if (typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = () => undefined;
}
