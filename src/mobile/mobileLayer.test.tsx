// @vitest-environment jsdom
import { StrictMode, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setTestViewportWidth } from '@/test/viewport';
import { AddWardrobePhotoIntentBridge } from '@/pages/wardrobe/WardrobePage';
import {
  ADD_WARDROBE_PHOTO_STATE_KEY,
  clearAddWardrobePhotoIntent,
  createAddWardrobePhotoIntent,
  readAddWardrobePhotoIntent,
  requestAddWardrobePhoto,
  subscribeToAddWardrobePhotoRequest,
} from './addPhotoIntent';
import { performBackAction, createBackCoordinator } from './backCoordinator';
import {
  dismissTopControlledOverlay,
  dismissTopTransientSurface,
  registerControlledOverlay,
  registerTransientSurface,
  resetOverlayRegistryForTests,
} from './overlayRegistry';
import { AppDialog, ResponsiveOverlay } from './ResponsiveOverlay';
import {
  consumeObservedRoutePredecessor,
  observeRouteChange,
  observedRouteHistory,
  observedRoutePredecessor,
  popObservedRoute,
  resetRouteHistory,
  RouteHistoryObserver,
  setRoutePopHandler,
} from './routeHistory';
import { resetRouteScroll, scrollOwnerTo, setRouteScrollRegion } from './scrollOwner';
import { AndroidBackCoordinator, registerAndroidBack, type AndroidBackRuntime } from './useAndroidBack';
import { resetWidthPolicyForTests, useAppMode, DESKTOP_MEDIA_QUERY } from './widthPolicy';

beforeEach(() => {
  setTestViewportWidth(1024);
  resetWidthPolicyForTests();
  resetOverlayRegistryForTests();
  resetRouteHistory();
  setRouteScrollRegion(null);
  document.body.innerHTML = '';
});

afterEach(() => {
  cleanup();
  resetOverlayRegistryForTests();
  resetRouteHistory();
  setRoutePopHandler(null);
  setRouteScrollRegion(null);
  setTestViewportWidth(1024);
  resetWidthPolicyForTests();
});

describe('width policy', () => {
  it('is exactly exclusive at 767/768 and preserves React state across the resize', () => {
    function ResizeHarness() {
      const mode = useAppMode();
      const [draft, setDraft] = useState('kept');
      return (
        <div>
          <output data-testid="mode">{mode}</output>
          <input aria-label="Draft" value={draft} onChange={(event) => setDraft(event.target.value)} />
        </div>
      );
    }
    render(<ResizeHarness />);
    expect(screen.getByTestId('mode')).toHaveTextContent('desktop');
    const input = screen.getByLabelText('Draft');
    fireEvent.change(input, { target: { value: 'unsaved draft' } });
    act(() => setTestViewportWidth(767));
    expect(screen.getByTestId('mode')).toHaveTextContent('phone');
    expect(screen.getByLabelText('Draft')).toBe(input);
    expect(input).toHaveValue('unsaved draft');
    act(() => setTestViewportWidth(768));
    expect(screen.getByTestId('mode')).toHaveTextContent('desktop');
    expect(screen.getByLabelText('Draft')).toBe(input);
    expect(DESKTOP_MEDIA_QUERY).toBe('(min-width: 768px)');
  });
});

describe('observed route history', () => {
  it('records push/replace/pop and replaces only the current entry', () => {
    resetRouteHistory({ key: 'a', pathname: '/dashboard' });
    observeRouteChange({ key: 'b', pathname: '/wardrobe' }, 'PUSH');
    observeRouteChange({ key: 'c', pathname: '/wardrobe?x=1' }, 'REPLACE');
    expect(observedRouteHistory().map((entry) => entry.pathname)).toEqual(['/dashboard', '/wardrobe?x=1']);
    expect(observedRoutePredecessor()?.pathname).toBe('/dashboard');
    setRoutePopHandler(null);
    expect(popObservedRoute()).toBe(false);
    expect(observedRoutePredecessor()?.pathname).toBe('/dashboard');
    const pop = vi.fn();
    setRoutePopHandler(pop);
    act(() => { expect(popObservedRoute()).toBe(true); });
    expect(pop).toHaveBeenCalledTimes(1);
    expect(consumeObservedRoutePredecessor()).toBeNull();
    observeRouteChange({ key: 'a', pathname: '/dashboard' }, 'POP');
    expect(observedRouteHistory()).toHaveLength(2);
    observeRouteChange({ key: 'other-session', pathname: '/login' }, 'POP');
    expect(observedRouteHistory()).toEqual([{ key: 'other-session', pathname: '/login' }]);
    resetRouteHistory();
    expect(observedRouteHistory()).toEqual([]);
  });

  it('observes real MemoryRouter push and back actions and resets on unmount', () => {
    function Nav() {
      const navigate = useNavigate();
      return <button onClick={() => navigate('/wardrobe')}>go</button>;
    }
    const { unmount } = render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <RouteHistoryObserver />
        <Nav />
      </MemoryRouter>,
    );
    expect(observedRouteHistory().map((entry) => entry.pathname)).toEqual(['/dashboard']);
    fireEvent.click(screen.getByRole('button', { name: 'go' }));
    expect(observedRouteHistory().map((entry) => entry.pathname)).toEqual(['/dashboard', '/wardrobe']);
    expect(popObservedRoute()).toBe(true);
    expect(observedRouteHistory()).toHaveLength(2);
    unmount();
    expect(observedRouteHistory()).toEqual([]);
  });
});

describe('one-shot Add wardrobe photo intent', () => {
  it('has unique nonces and clears only its own state key', () => {
    const first = createAddWardrobePhotoIntent();
    const second = createAddWardrobePhotoIntent();
    expect(first.nonce).not.toBe(second.nonce);
    expect(readAddWardrobePhotoIntent({ [ADD_WARDROBE_PHOTO_STATE_KEY]: first })).toEqual(first);
    expect(clearAddWardrobePhotoIntent({ [ADD_WARDROBE_PHOTO_STATE_KEY]: first, keep: 'yes' })).toEqual({ keep: 'yes' });
    expect(clearAddWardrobePhotoIntent({ [ADD_WARDROBE_PHOTO_STATE_KEY]: first })).toBeNull();
    expect(readAddWardrobePhotoIntent({ [ADD_WARDROBE_PHOTO_STATE_KEY]: { nonce: '' } })).toBeNull();
  });

  it('consumes the router-state intent once under StrictMode and replace-clears it', () => {
    const intent = createAddWardrobePhotoIntent();
    const setOpen = vi.fn();
    function LocationProbe() {
      const location = useLocation();
      return <output data-testid="state">{JSON.stringify(location.state)}</output>;
    }
    render(
      <StrictMode>
        <MemoryRouter initialEntries={[{ pathname: '/wardrobe', state: { [ADD_WARDROBE_PHOTO_STATE_KEY]: intent, kept: 1 } }]}>
          <Routes>
            <Route path="/wardrobe" element={<><AddWardrobePhotoIntentBridge setOpen={setOpen} /><LocationProbe /></>} />
          </Routes>
        </MemoryRouter>
      </StrictMode>,
    );
    expect(setOpen).toHaveBeenCalledExactlyOnceWith(true);
    expect(screen.getByTestId('state')).toHaveTextContent('{"kept":1}');
    expect(screen.getByTestId('state')).not.toHaveTextContent(intent.nonce);
  });

  it('delivers the direct-owner request only to current subscribers', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToAddWardrobePhotoRequest(listener);
    requestAddWardrobePhoto();
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    requestAddWardrobePhoto();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('scroll owner helper', () => {
  it('drives the phone route region and resets the desktop document owner', () => {
    act(() => setTestViewportWidth(390));
    const region = document.createElement('div');
    region.scrollTo = vi.fn();
    setRouteScrollRegion(region);
    scrollOwnerTo({ behavior: 'smooth' });
    expect(region.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    region.scrollTop = 200;
    resetRouteScroll('phone');
    expect(region.scrollTop).toBe(0);
    region.scrollTop = 120;
    setRouteScrollRegion(null);
    const windowScroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    resetRouteScroll('desktop');
    expect(windowScroll).toHaveBeenCalledWith({ top: 0 });
    windowScroll.mockRestore();
  });
});

describe('controlled overlays', () => {
  it('latches Drawer on phone across a resize and keeps the draft and geometry', () => {
    act(() => setTestViewportWidth(390));
    resetWidthPolicyForTests();
    const onOpenChange = vi.fn();
    const { rerender, unmount } = render(
      <ResponsiveOverlay
        open
        onOpenChange={onOpenChange}
        title="Focused task"
        description="Editable"
        footer={<button type="button">Save</button>}
      >
        <input aria-label="Draft" />
      </ResponsiveOverlay>,
    );
    const input = screen.getByLabelText('Draft');
    fireEvent.change(input, { target: { value: 'still here' } });
    expect(document.querySelector('[data-slot="drawer-popup"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    const header = document.querySelector('[data-slot="drawer-header"]')!;
    const footer = document.querySelector('[data-slot="drawer-footer"]')!;
    const body = document.querySelector('[data-app-overlay-body]')!;
    expect(header.parentElement).toBe(body.parentElement);
    expect(footer.parentElement).toBe(body.parentElement);
    expect(body.contains(header)).toBe(false);
    expect(body.contains(footer)).toBe(false);
    expect(body).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto', 'overscroll-contain');
    expect(document.querySelector('[data-slot="drawer-popup"]')).toHaveClass('max-h-[calc(100dvh-0.5rem)]');
    act(() => setTestViewportWidth(1024));
    rerender(
      <ResponsiveOverlay
        open
        onOpenChange={onOpenChange}
        title="Focused task"
        description="Editable"
        footer={<button type="button">Save</button>}
      >
        <input aria-label="Draft" />
      </ResponsiveOverlay>,
    );
    expect(document.querySelector('[data-slot="drawer-popup"]')).not.toBeNull();
    expect(screen.getByLabelText('Draft')).toBe(input);
    expect(input).toHaveValue('still here');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onOpenChange.mock.calls[0]?.[0]).toBe(false);
    unmount();
  });

  it('uses a bounded official Dialog for AppDialog and keeps its one scroll body', () => {
    act(() => setTestViewportWidth(390));
    resetWidthPolicyForTests();
    render(
      <AppDialog open onOpenChange={() => undefined} title="Dense editor" footer={<button type="button">Done</button>}>
        <input aria-label="Draft" />
      </AppDialog>,
    );
    expect(document.querySelector('[data-slot="dialog-content"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="drawer-popup"]')).toBeNull();
    const content = document.querySelector('[data-slot="dialog-content"]')!;
    expect(content).toHaveClass('max-h-[calc(100dvh-2rem)]', 'overflow-hidden');
    const body = content.querySelector('[data-app-overlay-body]')!;
    expect(body).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto', 'overscroll-contain');
    expect(body.contains(content.querySelector('[data-slot="dialog-header"]'))).toBe(false);
    expect(body.contains(content.querySelector('[data-slot="dialog-footer"]'))).toBe(false);
  });
});

describe('Android Back coordinator', () => {
  const noopExit = vi.fn(async () => undefined);

  it('closes only the topmost priority layer, then consumes a refused controlled dismissal', async () => {
    const pop = vi.fn(() => true);
    const unregisterTransient = registerTransientSurface({ id: 't', dismiss: vi.fn() });
    const dismissControlled = vi.fn();
    const unregisterControlled = registerControlledOverlay({ id: 'c', dismiss: dismissControlled, element: null });
    expect(await performBackAction({ popRoute: pop, exitApp: noopExit })).toBe('transient');
    expect(dismissControlled).not.toHaveBeenCalled();
    expect(pop).not.toHaveBeenCalled();
    unregisterTransient();
    expect(await performBackAction({ popRoute: pop, exitApp: noopExit })).toBe('controlled');
    expect(dismissControlled).toHaveBeenCalledTimes(1);
    expect(pop).not.toHaveBeenCalled();
    unregisterControlled();

    // The overlay stays open because its guard refused; the event still does not fall through.
    registerControlledOverlay({ id: 'guarded', dismiss: () => undefined, element: null });
    expect(await performBackAction({ popRoute: pop, exitApp: noopExit })).toBe('controlled');
    expect(pop).not.toHaveBeenCalled();
    resetOverlayRegistryForTests();
  });

  it('clicks the real close control of one official dialog or ImageZoom, failing closed when ambiguous', async () => {
    const close = vi.fn();
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('data-slot', 'dialog-content');
    dialog.className = 'aui-attachment-preview-dialog-content';
    const closeButton = document.createElement('button');
    closeButton.setAttribute('data-slot', 'dialog-close');
    closeButton.addEventListener('click', close);
    dialog.append(closeButton);
    document.body.append(dialog);
    expect(await performBackAction({ popRoute: vi.fn(() => true), exitApp: noopExit })).toBe('official-dialog');
    expect(close).toHaveBeenCalledTimes(1);
    dialog.remove();

    const zoom = document.createElement('div');
    zoom.setAttribute('role', 'dialog');
    zoom.setAttribute('data-slot', 'image-zoom-overlay');
    const zoomClose = document.createElement('button');
    zoomClose.setAttribute('aria-label', 'Close zoomed image');
    const zoomCloseSpy = vi.fn();
    zoomClose.addEventListener('click', zoomCloseSpy);
    zoom.append(zoomClose);
    document.body.append(zoom);
    expect(await performBackAction({ popRoute: vi.fn(() => true), exitApp: noopExit })).toBe('official-image-zoom');
    expect(zoomCloseSpy).toHaveBeenCalledTimes(1);
    zoom.append(zoomClose.cloneNode(true));
    expect(await performBackAction({ popRoute: vi.fn(() => true), exitApp: noopExit })).toBe('fail-closed');
    zoom.remove();

    const both = dialog.cloneNode(true) as HTMLElement;
    const bothZoom = zoom.cloneNode(true) as HTMLElement;
    bothZoom.querySelector('button')!.addEventListener('click', zoomCloseSpy);
    document.body.append(both, bothZoom);
    expect(await performBackAction({ popRoute: vi.fn(() => true), exitApp: noopExit })).toBe('fail-closed');
    both.remove();
    bothZoom.remove();

    const missing = document.createElement('div');
    missing.setAttribute('role', 'dialog');
    missing.setAttribute('data-slot', 'image-zoom-overlay');
    document.body.append(missing);
    expect(await performBackAction({ popRoute: vi.fn(() => true), exitApp: noopExit })).toBe('fail-closed');
  });

  it('fails closed on unknown modals, otherwise pops one route or exits only at the boundary', async () => {
    const unknown = document.createElement('div');
    unknown.setAttribute('role', 'dialog');
    document.body.append(unknown);
    expect(await performBackAction({ popRoute: vi.fn(() => true), exitApp: noopExit })).toBe('unknown-modal');
    unknown.remove();
    const pop = vi.fn(() => true);
    expect(await performBackAction({ popRoute: pop, exitApp: noopExit })).toBe('route');
    expect(pop).toHaveBeenCalledTimes(1);
    const exit = vi.fn(async () => undefined);
    expect(await performBackAction({ popRoute: () => false, exitApp: exit })).toBe('exit');
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('serializes delivered events so each event runs only after the previous one settles', async () => {
    const resolvers: Array<() => void> = [];
    const perform = vi.fn(() => new Promise<'route'>((resolve) => {
      resolvers.push(() => resolve('route'));
    }));
    const coordinator = createBackCoordinator(perform);
    const first = coordinator.handleBack();
    const second = coordinator.handleBack();
    await Promise.resolve();
    expect(perform).toHaveBeenCalledTimes(1);
    resolvers[0]!();
    await first;
    await Promise.resolve();
    expect(perform).toHaveBeenCalledTimes(2);
    resolvers[1]!();
    await second;
  });

  it('registers on Android, cleans up late resolutions, and does not register on web or desktop', async () => {
    const unregister = vi.fn(async () => undefined);
    let resolveRegistration!: (value: { unregister: () => Promise<void> }) => void;
    const runtime: AndroidBackRuntime = {
      isAndroidTauri: () => true,
      register: vi.fn(() => new Promise((resolve) => { resolveRegistration = resolve; })) as AndroidBackRuntime['register'],
    };
    const view = render(<AndroidBackCoordinator runtime={runtime} />);
    expect(runtime.register).toHaveBeenCalledTimes(1);
    view.unmount();
    resolveRegistration({ unregister });
    await waitFor(() => expect(unregister).toHaveBeenCalledTimes(1));

    const strictUnregisters: Array<ReturnType<typeof vi.fn>> = [];
    const strictRuntime: AndroidBackRuntime = {
      isAndroidTauri: () => true,
      register: vi.fn(async () => {
        const fn = vi.fn(async () => undefined);
        strictUnregisters.push(fn);
        return { unregister: fn };
      }) as AndroidBackRuntime['register'],
    };
    const strict = render(<StrictMode><AndroidBackCoordinator runtime={strictRuntime} /></StrictMode>);
    await waitFor(() => expect(strictRuntime.register).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(strictUnregisters[0]).toHaveBeenCalledTimes(1));
    expect(strictUnregisters[1]).toHaveBeenCalledTimes(0);
    strict.unmount();
    await waitFor(() => expect(strictUnregisters[1]).toHaveBeenCalledTimes(1));

    const webRuntime: AndroidBackRuntime = { isAndroidTauri: () => false, register: vi.fn() };
    const release = await registerAndroidBack(webRuntime);
    await release();
    expect(webRuntime.register).not.toHaveBeenCalled();

    // Actual registry functions are used by the pure coordinator.
    expect(dismissTopTransientSurface()).toBe(false);
    expect(dismissTopControlledOverlay()).toBe(false);
  });
});
