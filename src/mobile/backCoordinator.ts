import {
  dismissChatLayerBack,
  dismissTopControlledOverlay,
  dismissTopTransientSurface,
  registeredControlledElements,
} from './overlayRegistry';
import { popObservedRoute } from './routeHistory';

export type BackOutcome =
  | 'transient'
  | 'controlled'
  | 'official-dialog'
  | 'official-image-zoom'
  | 'unknown-modal'
  | 'layer'
  | 'route'
  | 'exit'
  | 'fail-closed';

export interface BackDependencies {
  dismissTransient?: () => boolean;
  dismissControlled?: () => boolean;
  /** The summoned Stylist layer's rename/history/dismiss step (target §9.4). */
  dismissLayer?: () => boolean;
  registeredElements?: () => Set<HTMLElement>;
  popRoute?: () => boolean;
  exitApp?: () => void | Promise<void>;
  document?: Document;
}

function isActiveElement(element: Element): element is HTMLElement {
  if (!(element instanceof HTMLElement)) return false;
  if (element.hidden || element.getAttribute('aria-hidden') === 'true') return false;
  if (element.hasAttribute('data-ending-style') || element.hasAttribute('data-closed')) return false;
  return true;
}

function activeMatches(root: Document, selector: string): HTMLElement[] {
  return [...root.querySelectorAll(selector)].filter(isActiveElement);
}

function closeOfficialOverlay(root: Document): BackOutcome | null {
  const attachmentDialogs = activeMatches(
    root,
    '[data-slot="dialog-content"].aui-attachment-preview-dialog-content',
  );
  const zoomOverlays = activeMatches(root, '[data-slot="image-zoom-overlay"]');
  if (attachmentDialogs.length === 0 && zoomOverlays.length === 0) return null;
  if (attachmentDialogs.length > 1 || zoomOverlays.length > 1) return 'fail-closed';
  if (attachmentDialogs.length === 1 && zoomOverlays.length === 1) return 'fail-closed';

  if (attachmentDialogs.length === 1) {
    const dialog = attachmentDialogs[0]!;
    const closeControls = [...dialog.querySelectorAll('[data-slot="dialog-close"]')].filter(
      (element): element is HTMLButtonElement => element instanceof HTMLButtonElement && !element.disabled,
    );
    if (closeControls.length !== 1) return 'fail-closed';
    closeControls[0]!.click();
    return 'official-dialog';
  }

  const overlay = zoomOverlays[0]!;
  const closeControls = [
    ...overlay.querySelectorAll('button[aria-label="Close zoomed image"]'),
  ].filter((element): element is HTMLButtonElement => element instanceof HTMLButtonElement && !element.disabled);
  if (closeControls.length !== 1) return 'fail-closed';
  closeControls[0]!.click();
  return 'official-image-zoom';
}

function hasUnknownModal(root: Document, registered: Set<HTMLElement>): boolean {
  const activeModals = activeMatches(root, '[role="dialog"], [role="alertdialog"], [aria-modal="true"]');
  const seen = new Set<HTMLElement>();
  for (const modal of activeModals) {
    if (seen.has(modal)) continue;
    seen.add(modal);
    if (registered.has(modal)) continue;
    // A registered overlay popup can carry an ancestor dialog wrapper; only
    // the popup itself is the modal surface. The pinned official surfaces are
    // handled before this check and are not unknown.
    if (modal.matches('[data-slot="image-zoom-overlay"]')) continue;
    if (modal.matches('[data-slot="dialog-content"].aui-attachment-preview-dialog-content')) continue;
    return true;
  }
  return false;
}

/**
 * One Back event performs at most one action. There is no synthetic Escape and
 * no fallback to browser history heuristics.
 */
export async function performBackAction(deps: BackDependencies = {}): Promise<BackOutcome> {
  const dismissTransient = deps.dismissTransient ?? dismissTopTransientSurface;
  const dismissControlled = deps.dismissControlled ?? dismissTopControlledOverlay;
  const registered = (deps.registeredElements ?? registeredControlledElements)();
  const root = deps.document ?? document;
  const exitApp = deps.exitApp ?? (() => import('@tauri-apps/api/app').then(({ exit }) => exit(0)));

  if (dismissTransient()) return 'transient';
  if (dismissControlled()) return 'controlled';

  const official = closeOfficialOverlay(root);
  if (official !== null) return official;

  if (hasUnknownModal(root, registered)) return 'unknown-modal';

  const dismissLayer = deps.dismissLayer ?? dismissChatLayerBack;
  if (dismissLayer()) return 'layer';

  const popRoute = deps.popRoute ?? popObservedRoute;
  if (popRoute()) return 'route';

  await exitApp();
  return 'exit';
}

export interface SerializedBackCoordinator {
  handleBack: () => Promise<void>;
  idle: () => Promise<void>;
}

/** Serializes delivered Back events through one promise chain. */
export function createBackCoordinator(
  perform: () => Promise<BackOutcome> = () => performBackAction(),
): SerializedBackCoordinator {
  let chain = Promise.resolve();
  const handleBack = (): Promise<void> => {
    const next = chain.then(perform, perform).then(() => undefined, () => undefined);
    chain = next;
    return next;
  };
  return { handleBack, idle: () => chain };
}
