// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setTestViewportWidth } from '@/test/viewport';
import MobileBottomBar from '@/layouts/shell/MobileBottomBar';
import ShellTopRow from '@/layouts/shell/ShellTopRow';
import {
  activeShellRoot,
  isTopLevelRoot,
  isPhoneOwnedRoute,
  sectionForPath,
  topRowState,
  topRowTitle,
} from '@/layouts/shell/shellRoutes';
import {
  observeRouteChange,
  observedRouteHistory,
  observedRouteIndex,
  observedRoutePredecessor,
  popObservedRoute,
  resetRouteHistory,
  resetRouteTransitionsForTests,
  RouteHistoryObserver,
  setRoutePopHandler,
  getRouteTransition,
} from './routeHistory';
import {
  clearAddFromOutfitReturnNoFetch,
  clearMyOutfitsArrivalIntent,
  coldReturnTarget,
  consumeLandingFocus,
  createMyOutfitsArrivalIntent,
  focusRouteLanding,
  MY_OUTFITS_ARRIVAL_STATE_KEY,
  peekAddFromOutfitReturnNoFetch,
  readMyOutfitsArrivalIntent,
  requestLandingFocus,
  requestAddFromOutfitReturnNoFetch,
  resetLandingFocusForTests,
} from './screenReturn';
import {
  acceptWizardGeneration,
  claimAddFromOutfit,
  ensureWizardDraft,
  getFittingRoomSession,
  getFittingRoomSessionEpoch,
  getFittingRoomSessionRevision,
  getFittingRoomTickRevision,
  isAddFromOutfitClaimActive,
  isPhoneGenerationInFlight,
  markAcceptedViewed,
  patchWizardDraft,
  patchWizardDraftIfEpoch,
  releaseAddFromOutfitClaim,
  replaceAcceptedGeneration,
  resetDraftForRoom,
  resetFittingRoomSessionForTests,
  setDraftStep,
  setWizardTicks,
  subscribeFittingRoomSession,
  useFittingRoomSession,
  type FittingRoomSessionState,
} from './fittingRoomSession';
import { submitPhoneGeneration } from './fittingRoomGeneration';
import { postVtoGenerations } from '@/api/endpoints/vto/vto';
import { resetWidthPolicyForTests, useAppMode } from './widthPolicy';
import { resetNavigationGuardsForTests } from './navigationGuard';
import {
  getPhoneOwnedPresentation,
  isPhonePresentation,
  isPhoneSurface,
  observePhoneOwnedRouteChange,
  resetPhoneOwnedPresentationForTests,
} from './phoneOwnedPresentation';
import { normalizePathname, routePathnameKey } from './pathname';
import {
  consumeOutfitReturnFocus,
  consumeOutfitReturnFocusLandingSkip,
  peekOutfitReturnFocus,
  requestOutfitReturnFocus,
  resetOutfitReturnFocusForTests,
} from './outfitReturnFocus';
import {
  catchUpAcceptedOutfitLookHandoffs,
  clearAcceptedOutfitLookHandoffs,
  handoffAcceptedOutfitLook,
  peekAcceptedOutfitLookHandoffs,
} from './outfitLookHandoff';
import {
  clearOutfitLookAttempt,
  peekOutfitLookAttempt,
  peekOutfitLookAttempts,
  rememberOutfitLookAttempt,
  rememberUnresolvedOutfitLookAttempt,
  resetOutfitLookAttemptsForTests,
  syncOutfitLookAttempts,
} from './outfitLookAttemptStore';

vi.mock('@/api/endpoints/vto/vto', () => ({ postVtoGenerations: vi.fn() }));

beforeEach(() => {
  setTestViewportWidth(390);
  resetWidthPolicyForTests();
  resetRouteHistory();
  resetRouteTransitionsForTests();
  resetLandingFocusForTests();
  resetFittingRoomSessionForTests();
  resetNavigationGuardsForTests();
  resetPhoneOwnedPresentationForTests();
  resetOutfitReturnFocusForTests();
  clearAcceptedOutfitLookHandoffs();
  resetOutfitLookAttemptsForTests();
});

afterEach(() => {
  cleanup();
  resetRouteHistory();
  setRoutePopHandler(null);
  resetLandingFocusForTests();
  resetFittingRoomSessionForTests();
  resetNavigationGuardsForTests();
  resetPhoneOwnedPresentationForTests();
  resetOutfitReturnFocusForTests();
  clearAcceptedOutfitLookHandoffs();
  resetOutfitLookAttemptsForTests();
  resetWidthPolicyForTests();
  setTestViewportWidth(1024);
  vi.clearAllMocks();
});

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="path">{location.pathname}</output>;
}

function ShellHarness({ initial }: { initial: string }) {
  const mode = useAppMode();
  return (
    <MemoryRouter initialEntries={[initial]}>
      <RouteHistoryObserver />
      <output data-testid="mode">{mode}</output>
      <ShellTopRow />
      <Routes>
        <Route path="*" element={<LocationProbe />} />
      </Routes>
      <MobileBottomBar />
    </MemoryRouter>
  );
}

describe('observed screen ledger transitions', () => {
  it('marks PUSH forward, REPLACE none, and a consumed predecessor POP back', () => {
    resetRouteHistory({ key: 'a', pathname: '/dashboard' });
    expect(getRouteTransition().kind).toBe('none');

    observeRouteChange({ key: 'b', pathname: '/wardrobe' }, 'PUSH');
    expect(getRouteTransition().kind).toBe('forward');
    expect(observedRouteIndex()).toBe(1);

    observeRouteChange({ key: 'c', pathname: '/wardrobe/items/1' }, 'REPLACE');
    expect(getRouteTransition().kind).toBe('none');
    expect(observedRouteHistory().map((entry) => entry.pathname)).toEqual([
      '/dashboard', '/wardrobe/items/1',
    ]);

    const pop = vi.fn();
    setRoutePopHandler(pop);
    expect(popObservedRoute()).toBe(true);
    expect(pop).toHaveBeenCalledTimes(1);
    expect(observedRoutePredecessor()).toBeNull();
    // The router reports the POP after the ledger already consumed the entry.
    observeRouteChange({ key: 'a', pathname: '/dashboard' }, 'POP');
    expect(getRouteTransition().kind).toBe('back');
    expect(observedRouteIndex()).toBe(0);

    // A browser back to an unknown entry is a cold reset, never a fabricated pop.
    observeRouteChange({ key: 'unknown', pathname: '/settings' }, 'POP');
    expect(getRouteTransition().kind).toBe('none');
    expect(observedRouteHistory()).toEqual([{ key: 'unknown', pathname: '/settings' }]);
    expect(observedRoutePredecessor()).toBeNull();
  });
});

describe('cold hierarchy fallback', () => {
  it('names the exact parent destinations and never falls back for roots, unknown or add-photo paths', () => {
    expect(coldReturnTarget('/wardrobe/items/abc')).toEqual({
      to: '/wardrobe', accessibleName: 'Back to Wardrobe',
    });
    expect(coldReturnTarget('/wardrobe/outfits/abc')).toEqual({
      to: '/wardrobe', accessibleName: 'Back to My outfits', landing: 'my-outfits',
    });
    for (const path of ['/settings/account', '/settings/location', '/settings/device']) {
      expect(coldReturnTarget(path)).toEqual({
        to: '/settings', accessibleName: 'Back to All settings',
      });
    }
    for (const path of [
      '/dashboard', '/wardrobe', '/fitting-room', '/settings', '/mirror', '/stylist',
      '/wardrobe/add-photo', '/wardrobe/outfits', '/fitting-room/wizard/1',
    ]) {
      expect(coldReturnTarget(path), path).toBeNull();
    }
  });

  it('consumes the one-shot My Outfits arrival intent without losing unrelated router state', () => {
    const intent = createMyOutfitsArrivalIntent();
    expect(intent.nonce).not.toBe(createMyOutfitsArrivalIntent().nonce);
    const state = { [MY_OUTFITS_ARRIVAL_STATE_KEY]: intent, kept: 1 };
    expect(readMyOutfitsArrivalIntent(state)).toEqual(intent);
    expect(clearMyOutfitsArrivalIntent(state)).toEqual({ kept: 1 });
    expect(clearMyOutfitsArrivalIntent({ [MY_OUTFITS_ARRIVAL_STATE_KEY]: intent })).toBeNull();
    expect(readMyOutfitsArrivalIntent({ [MY_OUTFITS_ARRIVAL_STATE_KEY]: { nonce: '' } })).toBeNull();
  });

  it('focuses the explicit landing region or heading without introducing a tab stop', () => {
    const region = document.createElement('div');
    region.innerHTML = '<h1>Wardrobe</h1><section data-route-landing aria-label="My Outfits"></section>';
    document.body.append(region);
    expect(focusRouteLanding(region)).toBe(true);
    const landing = region.querySelector('[data-route-landing]') as HTMLElement;
    expect(document.activeElement).toBe(landing);
    expect(landing.tabIndex).toBe(-1);

    requestLandingFocus();
    expect(consumeLandingFocus()).toBe(true);
    expect(consumeLandingFocus()).toBe(false);
    region.remove();
  });

  it('peeks the Add return fetch suppression purely for the captured room and clears it only after commit', () => {
    // Ordinary entry: nothing pending.
    expect(peekAddFromOutfitReturnNoFetch('room-1')).toBe(false);
    expect(peekAddFromOutfitReturnNoFetch(null)).toBe(false);
    requestAddFromOutfitReturnNoFetch('room-1');
    // Repeated reads, as in StrictMode/discarded renders, do not consume it.
    expect(peekAddFromOutfitReturnNoFetch('room-1')).toBe(true);
    expect(peekAddFromOutfitReturnNoFetch('room-1')).toBe(true);
    // Another room and a cold/null draft never get the captured-room suppression.
    expect(peekAddFromOutfitReturnNoFetch('room-2')).toBe(false);
    expect(peekAddFromOutfitReturnNoFetch(null)).toBe(false);
    clearAddFromOutfitReturnNoFetch();
    expect(peekAddFromOutfitReturnNoFetch('room-1')).toBe(false);
    // Only the successful handler calls request; ordinary entry/Cancel/error paths
    // leave nothing pending for their next mount.
    expect(peekAddFromOutfitReturnNoFetch('room-1')).toBe(false);
  });
});

describe('shell route helpers', () => {
  it('never cues unknown paths or the cross-route Add page and keeps the wizard under Fitting Room', () => {
    expect(activeShellRoot('/mirror')).toBeUndefined();
    expect(activeShellRoot('/wardrobe/add-photo')).toBeUndefined();
    expect(activeShellRoot('/wardrobe/add-photo/extra')).toBeUndefined();
    expect(activeShellRoot('/wardrobe/items/1')?.to).toBe('/wardrobe');
    expect(activeShellRoot('/wardrobe/outfits/1')?.to).toBe('/wardrobe');
    expect(activeShellRoot('/fitting-room/wizard/3')?.to).toBe('/fitting-room');
    expect(activeShellRoot('/settings/account')?.to).toBe('/settings');
    expect(topRowTitle('/settings')).toBe('Settings');
    expect(topRowTitle('/settings/device')).toBe('Settings');
    expect(topRowTitle('/wardrobe/add-photo')).toBe('Wardrobe');
    expect(topRowTitle('/fitting-room')).toBe('Fitting Rooms');
    expect(topRowTitle('/fitting-room/')).toBe('Fitting Rooms');
    expect(topRowTitle('/fitting-room/wizard')).toBe('Fitting Room');
    expect(topRowTitle('/fitting-room/wizard/1')).toBe('Fitting Room');
    expect(topRowTitle('/fitting-room/wizard/1/add-from-outfit')).toBe('Fitting Room');
    // The destination label and the root predicate keep the singular root name.
    expect(activeShellRoot('/fitting-room')?.label).toBe('Fitting Room');
    expect(activeShellRoot('/fitting-room/wizard')?.to).toBe('/fitting-room');
    expect(topRowTitle('/fitting-room')).not.toBe(activeShellRoot('/fitting-room')?.label);
    // `/stylist` has no shell-specific label or ownership: it is just unmatched.
    expect(topRowTitle('/stylist')).toBe(topRowTitle('/mirror'));
    expect(topRowTitle('/stylist')).not.toBe('Stylist');
    expect(isPhoneOwnedRoute('/wardrobe/add-photo')).toBe(true);
    expect(isPhoneOwnedRoute('/wardrobe/items/1')).toBe(true);
    expect(isPhoneOwnedRoute('/wardrobe/outfits/1')).toBe(true);
    expect(isPhoneOwnedRoute('/fitting-room/wizard/3')).toBe(true);
    expect(isPhoneOwnedRoute('/fitting-room/wizard/1/add-from-outfit')).toBe(true);
    expect(isPhoneOwnedRoute('/fitting-room/wizard/2/add-from-outfit')).toBe(false);
    expect(isPhoneOwnedRoute('/fitting-room/wizard')).toBe(false);
    expect(isPhoneOwnedRoute('/wardrobe')).toBe(false);
    expect(isPhoneOwnedRoute('/fitting-room')).toBe(false);
    expect(isPhoneOwnedRoute('/mirror')).toBe(false);
    expect(topRowState('/settings/account')).toEqual({
      kind: 'tabs',
      tabs: [
        { to: '/settings/account', label: 'Account' },
        { to: '/settings/location', label: 'Location' },
        { to: '/settings/device', label: 'Device' },
      ],
    });
    expect(sectionForPath('/settings')).toBeUndefined();

    // #521: the exact-normalized root matrix only.
    for (const root of ['/dashboard', '/wardrobe', '/fitting-room', '/settings', '/', '/wardrobe/', '/DASHBOARD', '/settings//']) {
      expect(isTopLevelRoot(root)).toBe(true);
    }
    for (const nonRoot of [
      '/mirror', '/wardrobe/add-photo', '/wardrobe/items/1', '/wardrobe/outfits/1',
      '/fitting-room/wizard/1', '/fitting-room/wizard/1/add-from-outfit', '/settings/account',
      '/dashboard/extra', '/wardrobe-extra', '/settingsfoo',
    ]) {
      expect(isTopLevelRoot(nonRoot)).toBe(false);
    }
  });
});

describe('phone-owned route presentation latch', () => {
  it('latches the opening width, keeps it across owned routes and clears after leaving', () => {
    expect(getPhoneOwnedPresentation()).toBeNull();
    observePhoneOwnedRouteChange('/wardrobe', '/wardrobe/items/1');
    expect(getPhoneOwnedPresentation()).toBe('phone');
    // Widened after opening on phone: the open cycle stays phone.
    expect(isPhonePresentation('/wardrobe/items/1', 'desktop')).toBe(true);
    expect(isPhonePresentation('/wardrobe/items/2', 'desktop')).toBe(true);
    observePhoneOwnedRouteChange('/wardrobe/items/1', '/wardrobe/items/2');
    expect(getPhoneOwnedPresentation()).toBe('phone');
    observePhoneOwnedRouteChange('/wardrobe/items/2', '/wardrobe');
    expect(getPhoneOwnedPresentation()).toBeNull();
    expect(isPhonePresentation('/wardrobe', 'desktop')).toBe(false);

    // A cold desktop direct load latches desktop, so it does not get phone chrome.
    resetPhoneOwnedPresentationForTests();
    setTestViewportWidth(1440);
    observePhoneOwnedRouteChange(null, '/wardrobe/outfits/1');
    expect(getPhoneOwnedPresentation()).toBe('desktop');
    expect(isPhonePresentation('/wardrobe/outfits/1', 'desktop')).toBe(false);
    expect(isPhonePresentation('/wardrobe/outfits/1', 'phone')).toBe(true);
    observePhoneOwnedRouteChange('/wardrobe/outfits/1', '/wardrobe');
    expect(getPhoneOwnedPresentation()).toBeNull();
  });
});

describe('phone shell component behavior', () => {
  it('renders icon-only roots and the plain Plus Add action with no current state on Add', () => {
    render(<ShellHarness initial="/dashboard" />);
    const nav = screen.getByRole('navigation', { name: 'Mobile navigation' });
    const links = nav.querySelectorAll('a');
    expect(Array.from(links).map((link) => link.getAttribute('aria-label'))).toEqual([
      'Dashboard', 'Wardrobe', 'Fitting Room', 'Settings',
    ]);
    for (const link of links) expect(link.textContent).toBe('');
    expect(nav.querySelectorAll('span')).toHaveLength(0);
    const add = screen.getByRole('button', { name: 'Add wardrobe photo' });
    expect(add).toHaveTextContent('');
    expect(add).not.toHaveAttribute('aria-current');
    expect(add).not.toHaveAttribute('aria-pressed');
    expect(add).not.toHaveAttribute('aria-selected');
    expect(add.querySelector('svg')?.getAttribute('class')).toContain('lucide-plus');
    expect(add.querySelector('svg')?.getAttribute('fill')).toBe('none');

    const dashboard = screen.getByRole('link', { name: 'Dashboard' });
    const wardrobe = screen.getByRole('link', { name: 'Wardrobe' });
    expect(dashboard).toHaveAttribute('aria-current', 'page');
    expect(wardrobe).not.toHaveAttribute('aria-current');
    // #521: Dashboard is the installed Lucide House, heavier-stroke-only.
    expect(dashboard.querySelector('svg')?.getAttribute('class')).toContain('lucide-house');
    expect(dashboard.querySelector('svg')?.getAttribute('fill')).toBe('none');
    expect(dashboard.querySelector('svg')?.getAttribute('stroke-width')).toBe('2.75');
    expect(wardrobe.querySelector('svg')?.getAttribute('fill')).toBe('none');

    // Every cell still exists as a full-size layout target without a painted box.
    for (const cell of Array.from(nav.querySelectorAll('a, button'))) {
      expect(cell.className).toContain('h-16');
      expect(cell.className).toContain('w-full');
      expect(cell.className).toContain('bg-transparent');
      expect(cell.className).toContain('border-0');
      expect(cell.className).toContain('active:opacity-60');
    }
  });

  it('cues descendants with location, shows the Settings route strip as links and never tabs', () => {
    render(<ShellHarness initial="/settings/account" />);
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'location');
    expect(screen.getByTestId('top-row-back')).toHaveAccessibleName('Back to All settings');
    expect(screen.getByTestId('top-row-back')).toHaveTextContent('');
    expect(screen.getByTestId('top-row-back-slot')).toHaveClass('h-11', 'w-11');
    expect(screen.getByRole('navigation', { name: 'Mobile navigation' }).querySelector('[aria-current]'))
      .toHaveAttribute('aria-label', 'Settings');

    const header = screen.getByTestId('shell-top-row');
    expect(header.children[1]).toHaveTextContent('Settings');
    const strip = screen.getByRole('navigation', { name: 'Section navigation' });
    expect(Array.from(strip.querySelectorAll('a')).map((link) => link.textContent)).toEqual([
      'Account', 'Location', 'Device',
    ]);
    expect(strip.querySelector('[aria-current="page"]')).toHaveTextContent('Account');
    expect(strip.querySelector('[role="tablist"], [role="tab"], [aria-selected]')).toBeNull();

    const fitting = screen.getByRole('link', { name: 'Fitting Room' });
    expect(fitting).not.toHaveAttribute('aria-current');
    expect(fitting.querySelector('svg')?.getAttribute('fill')).toBe('none');
  });

  it('cues the Fitting Room descendant with a heavier-stroke-only SquareUserRound icon', async () => {
    render(<ShellHarness initial="/fitting-room/wizard/2" />);
    const fitting = await screen.findByRole('link', { name: 'Fitting Room' });
    expect(fitting).toHaveAttribute('aria-current', 'location');
    const svg = fitting.querySelector('svg')!;
    expect(svg.getAttribute('class')).toContain('lucide-square-user-round');
    expect(svg.getAttribute('fill')).toBe('none');
    expect(svg.getAttribute('stroke-width')).toBe('2.75');
  });

  it('keeps root switches as PUSH entries without Back or directional motion and makes a cued root a strict no-op', async () => {
    render(<ShellHarness initial="/dashboard" />);
    expect(screen.queryByTestId('top-row-back')).toBeNull();
    expect(screen.queryByTestId('top-row-back-slot')).toBeNull();

    fireEvent.click(screen.getByRole('link', { name: 'Wardrobe' }));
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('/wardrobe'));
    expect(screen.queryByTestId('top-row-back')).toBeNull();
    expect(screen.queryByTestId('top-row-back-slot')).toBeNull();
    expect(observedRouteHistory().map((entry) => entry.pathname)).toEqual(['/dashboard', '/wardrobe']);
    expect(getRouteTransition().kind).toBe('forward');
    expect(getRouteTransition().suppressDirectional).toBe(true);

    // Cued root: no navigation, no history entry, no new transition token.
    const token = getRouteTransition().token;
    fireEvent.click(screen.getByRole('link', { name: 'Wardrobe' }));
    expect(screen.getByTestId('path')).toHaveTextContent('/wardrobe');
    expect(observedRouteHistory()).toHaveLength(2);
    expect(observedRouteIndex()).toBe(1);
    expect(getRouteTransition().token).toBe(token);

    fireEvent.click(screen.getByRole('link', { name: 'Settings' }));
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('/settings'));
    expect(screen.queryByTestId('top-row-back')).toBeNull();
    expect(screen.queryByTestId('top-row-back-slot')).toBeNull();
    expect(observedRouteHistory().map((entry) => entry.pathname)).toEqual(['/dashboard', '/wardrobe', '/settings']);
    expect(getRouteTransition().kind).toBe('forward');
    expect(getRouteTransition().suppressDirectional).toBe(true);

    // The ledger's observed root→root POP is still chronological, but gains no
    // directional motion. The global system Back is what consumes it.
    act(() => { expect(popObservedRoute()).toBe(true); });
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('/wardrobe'));
    expect(getRouteTransition().kind).toBe('back');
    expect(getRouteTransition().suppressDirectional).toBe(true);

    // A non-root still shows the one arrow-only chronological Back with motion.
    fireEvent.click(screen.getByRole('button', { name: 'Add wardrobe photo' }));
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('/wardrobe/add-photo'));
    const back = screen.getByTestId('top-row-back');
    expect(back).toHaveAccessibleName('Back');
    expect(back).toHaveTextContent('');
    expect(back).toHaveAttribute('type', 'button');
    expect(back.querySelectorAll('svg')).toHaveLength(1);
    expect(back.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(back).not.toHaveAttribute('aria-current');
    expect(back).not.toHaveAttribute('aria-pressed');
    expect(back).not.toHaveAttribute('aria-selected');
    expect(back).not.toBeDisabled();
    expect(screen.getByTestId('top-row-back-slot')).toHaveClass('h-11', 'w-11');
    expect(getRouteTransition().kind).toBe('forward');
    expect(getRouteTransition().suppressDirectional).toBe(false);

    fireEvent.click(back);
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('/wardrobe'));
    expect(screen.queryByTestId('top-row-back')).toBeNull();
    expect(getRouteTransition().kind).toBe('back');
    expect(getRouteTransition().suppressDirectional).toBe(false);
  });

  it('cold children replace with exact names and leave no predecessor; unknown and add-photo paths have no Back', async () => {
    const view = render(<ShellHarness initial="/wardrobe/items/abc" />);
    await screen.findByTestId('path');
    const back = screen.getByTestId('top-row-back');
    expect(back).toHaveAccessibleName('Back to Wardrobe');
    expect(back).toHaveTextContent('');
    fireEvent.click(back);
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('/wardrobe'));
    expect(observedRouteHistory()).toEqual([expect.objectContaining({ pathname: '/wardrobe' })]);
    expect(observedRoutePredecessor()).toBeNull();
    expect(screen.queryByTestId('top-row-back')).toBeNull();
    expect(screen.queryByTestId('top-row-back-slot')).toBeNull();
    view.unmount();

    render(<ShellHarness initial="/wardrobe/outfits/abc" />);
    expect(screen.getByTestId('top-row-back')).toHaveAccessibleName('Back to My outfits');
    expect(screen.getByTestId('top-row-back')).toHaveTextContent('');
    cleanup();

    render(<ShellHarness initial="/mirror" />);
    expect(screen.queryByTestId('top-row-back')).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Mobile navigation' }).querySelector('[aria-current]')).toBeNull();
    cleanup();

    render(<ShellHarness initial="/wardrobe/add-photo" />);
    expect(screen.queryByTestId('top-row-back')).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Mobile navigation' }).querySelector('[aria-current]')).toBeNull();
  });

  it('Add opens the dedicated page with a history push, not the old Wardrobe intent', async () => {
    render(<ShellHarness initial="/dashboard" />);
    fireEvent.click(screen.getByRole('button', { name: 'Add wardrobe photo' }));
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('/wardrobe/add-photo'));
    expect(observedRouteHistory().map((entry) => entry.pathname)).toEqual([
      '/dashboard', '/wardrobe/add-photo',
    ]);
    expect(screen.getByTestId('top-row-back')).toHaveAccessibleName('Back');
    expect(screen.getByRole('navigation', { name: 'Mobile navigation' }).querySelector('[aria-current]')).toBeNull();
  });
});

describe('in-memory Fitting Room wizard session', () => {
  it('starts a draft, tracks the step and clears only the room-bound draft on room change', () => {
    expect(getFittingRoomSession().draft).toBeNull();
    expect(ensureWizardDraft('room-1')).toBe(1);
    setWizardTicks(['item-1', 'item-2']);
    patchWizardDraft({
      chosenBasePhotoId: 'photo-1', prompt: 'studio', tryItOn: false, basePhotoUploading: true,
    });
    setDraftStep(4);
    acceptWizardGeneration('generation-1', { base_photo_id: 'photo-1', outfit_id: 'outfit-1' });
    let current = getFittingRoomSession();
    expect(current.draft).toMatchObject({ step: 5, starting: false, tickedIds: ['item-1', 'item-2'] });
    expect(current.accepted).toEqual({
      generationId: 'generation-1',
      body: { base_photo_id: 'photo-1', outfit_id: 'outfit-1' },
      viewed: false,
    });

    // A room switch resets every draft field and Step 1, but never the outcome.
    resetDraftForRoom('room-2');
    current = getFittingRoomSession();
    expect(current.draft).toMatchObject({
      roomId: 'room-2',
      step: 1,
      tickedIds: [],
      chosenBasePhotoId: null,
      prompt: '',
      tryItOn: true,
      notice: null,
      startError: null,
      saving: false,
      starting: false,
      basePhotoUploading: false,
    });
    expect(current.accepted?.generationId).toBe('generation-1');
    expect(ensureWizardDraft('room-2')).toBe(1);
    expect(ensureWizardDraft('room-1')).toBe(1);
    expect(getFittingRoomSession().accepted?.generationId).toBe('generation-1');

    markAcceptedViewed();
    expect(getFittingRoomSession().accepted?.viewed).toBe(true);
    replaceAcceptedGeneration('generation-2', { base_photo_id: 'photo-2', outfit_id: 'outfit-2' });
    expect(getFittingRoomSession().accepted).toMatchObject({ generationId: 'generation-2', viewed: false });
    expect(getFittingRoomSession().accepted?.generationId).not.toBe('generation-1');

    // The store is subscribable, and a session boundary clears everything.
    const seen: FittingRoomSessionState[] = [];
    const unsubscribe = subscribeFittingRoomSession(() => seen.push(getFittingRoomSession()));
    patchWizardDraft({ prompt: 'changed' });
    expect(seen).toHaveLength(1);
    unsubscribe();
    resetFittingRoomSessionForTests();
    expect(getFittingRoomSession().accepted).toBeNull();
    expect(getFittingRoomSession().draft).toBeNull();
  });

  it('keeps one synchronous Add from Outfit claim and revisions for ticks, A→B→A selection and session resets', () => {
    ensureWizardDraft('room-a');
    const firstClaim = claimAddFromOutfit();
    expect(firstClaim).not.toBeNull();
    expect(isAddFromOutfitClaimActive(firstClaim!)).toBe(true);
    // Same-tick duplicate Add / a second chooser gets nothing until release.
    expect(claimAddFromOutfit()).toBeNull();
    releaseAddFromOutfitClaim(firstClaim!);
    expect(isAddFromOutfitClaimActive(firstClaim!)).toBe(false);
    const secondClaim = claimAddFromOutfit();
    expect(secondClaim).not.toBeNull();
    expect(secondClaim).not.toBe(firstClaim);
    // A foreign token never releases the active claim.
    releaseAddFromOutfitClaim(firstClaim!);
    expect(isAddFromOutfitClaimActive(secondClaim!)).toBe(true);
    releaseAddFromOutfitClaim(secondClaim!);

    const beforeTicks = getFittingRoomTickRevision();
    setWizardTicks(['item-1', 'item-2']);
    const afterFirstTicks = getFittingRoomTickRevision();
    expect(afterFirstTicks).toBeGreaterThan(beforeTicks);
    // A patch that does not change the tick set does not count as a tick edit.
    patchWizardDraft({ prompt: 'warmer' });
    expect(getFittingRoomTickRevision()).toBe(afterFirstTicks);
    setWizardTicks(['item-1', 'item-2']);
    expect(getFittingRoomTickRevision()).toBe(afterFirstTicks);
    setWizardTicks(['item-1']);
    expect(getFittingRoomTickRevision()).toBeGreaterThan(afterFirstTicks);
    // A draft reset changes ticks (and selection) too.
    const beforeReset = getFittingRoomTickRevision();
    resetDraftForRoom('room-b');
    expect(getFittingRoomTickRevision()).toBeGreaterThan(beforeReset);
    expect(getFittingRoomSession().draft?.roomId).toBe('room-b');

    // A→B→A advances the selection revision twice, so a stale claim cannot match
    // a later draft that happens to be back on the same room id.
    const revA1 = getFittingRoomSessionRevision();
    resetDraftForRoom('room-a');
    const revA2 = getFittingRoomSessionRevision();
    expect(revA2).toBeGreaterThan(revA1);
    resetDraftForRoom('room-b');
    resetDraftForRoom('room-a');
    expect(getFittingRoomSessionRevision()).toBeGreaterThan(revA2);
    expect(getFittingRoomSessionRevision()).toBeGreaterThanOrEqual(revA2 + 2);

    // A signed-in session boundary clears the claim latch and tick revision for the next session.
    const live = claimAddFromOutfit();
    expect(live).not.toBeNull();
    resetFittingRoomSessionForTests();
    expect(getFittingRoomTickRevision()).toBe(0);
    expect(getFittingRoomSessionRevision()).toBe(0);
    expect(isAddFromOutfitClaimActive(live!)).toBe(false);
    expect(claimAddFromOutfit()).not.toBeNull();
  });

  it('keeps one start request in flight and only a response carrying a generation id enters the terminal step', async () => {
    const post = vi.mocked(postVtoGenerations);
    ensureWizardDraft('room-1');
    setWizardTicks(['item-1']);
    let resolve!: (value: { generation_id: string; outfit_id: string }) => void;
    post.mockImplementationOnce(() => new Promise((done) => { resolve = done; }) as never);

    const first = submitPhoneGeneration({ base_photo_id: 'photo-1', wearable_item_ids: ['item-1'] });
    expect(getFittingRoomSession().draft?.starting).toBe(true);
    // A double tap before any state rendered is refused by the controller latch.
    await expect(submitPhoneGeneration({ base_photo_id: 'photo-1', wearable_item_ids: ['item-1'] }))
      .resolves.toEqual({ status: 'skipped' });
    expect(post).toHaveBeenCalledTimes(1);

    resolve({ generation_id: 'generation-1', outfit_id: 'outfit-1' });
    await expect(first).resolves.toEqual({ status: 'accepted', generationId: 'generation-1' });
    expect(getFittingRoomSession().draft).toMatchObject({ step: 5, starting: false });
    expect(getFittingRoomSession().accepted?.generationId).toBe('generation-1');

    // A missing id is not an accepted 202: the draft stays on Compose and the latch opens.
    post.mockResolvedValueOnce({} as never);
    await expect(submitPhoneGeneration({ base_photo_id: 'photo-1', outfit_id: 'outfit-1' }))
      .resolves.toMatchObject({ status: 'error' });
    expect(getFittingRoomSession().draft).toMatchObject({ step: 5, starting: false });
    expect(getFittingRoomSession().accepted?.generationId).toBe('generation-1');

    // A refusal returns to Step 4 with the previous accepted outcome untouched.
    resetDraftForRoom('room-1');
    setWizardTicks(['item-1']);
    patchWizardDraft({ step: 4 });
    post.mockRejectedValueOnce(Object.assign(new Error('Invalid selection'), { response: { status: 400 } }));
    await expect(submitPhoneGeneration({ base_photo_id: 'photo-1', wearable_item_ids: ['item-1'] }))
      .resolves.toMatchObject({ status: 'error' });
    expect(getFittingRoomSession().draft).toMatchObject({ step: 4, starting: false });
    expect(getFittingRoomSession().accepted?.generationId).toBe('generation-1');

    // An explicit terminal Retry replaces the accepted outcome with its new 202.
    post.mockResolvedValueOnce({ generation_id: 'generation-3', outfit_id: 'outfit-1' } as never);
    await expect(submitPhoneGeneration(
      { base_photo_id: 'photo-1', wearable_item_ids: ['item-1'] },
      { retry: true },
    )).resolves.toEqual({ status: 'accepted', generationId: 'generation-3' });
    expect(getFittingRoomSession().accepted?.generationId).toBe('generation-3');
  });

  it('exposes the wizard step number for a Continue decision without a separate storage', () => {
    function StepProbe() {
      const session = useFittingRoomSession();
      return (
        <output data-testid="step">
          {session.draft === null ? 'none' : `${session.draft.step}:${session.draft.roomId}`}
        </output>
      );
    }
    render(<StepProbe />);
    expect(screen.getByTestId('step')).toHaveTextContent('none');
    act(() => {
      ensureWizardDraft('room-9');
      setWizardTicks(['x']);
      setDraftStep(3);
    });
    // The external store notifies the mounted component without a storage write.
    expect(screen.getByTestId('step')).toHaveTextContent('3:room-9');
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });
});

describe('audit fixes: path normalization, draft epochs and return handoffs', () => {
  it('normalizes trailing slashes consistently in shell titles, strips and root cues', () => {
    expect(normalizePathname('/settings/account/')).toBe('/settings/account');
    expect(normalizePathname('///')).toBe('/');
    expect(activeShellRoot('/wardrobe/')?.to).toBe('/wardrobe');
    expect(activeShellRoot('/settings/account/')?.to).toBe('/settings');
    expect(topRowTitle('/settings/account/')).toBe('Settings');
    expect(sectionForPath('/settings/account/')?.tabs).toHaveLength(3);
    expect(topRowState('/settings/account/')).toMatchObject({ kind: 'tabs' });
    expect(isPhoneOwnedRoute('/wardrobe/add-photo/')).toBe(true);
    expect(isPhoneOwnedRoute('/wardrobe/items/1/')).toBe(true);
    expect(isPhonePresentation('/wardrobe/items/1/', 'desktop')).toBe(false);
  });

  it('binds late async draft writes to the originating epoch across room resets', () => {
    const revision = getFittingRoomSessionRevision();
    ensureWizardDraft('room-1');
    const firstEpoch = getFittingRoomSession().draft!.epoch;
    setWizardTicks(['item-1']);
    patchWizardDraft({ prompt: 'first room', tryItOn: false, saving: true });
    expect(patchWizardDraftIfEpoch(firstEpoch, { saving: false, notice: 'old notice' })).toBe(true);
    expect(getFittingRoomSession().draft).toMatchObject({ prompt: 'first room', saving: false, notice: 'old notice' });

    resetDraftForRoom('room-2');
    const secondEpoch = getFittingRoomSession().draft!.epoch;
    expect(secondEpoch).not.toBe(firstEpoch);
    expect(getFittingRoomSessionRevision()).toBeGreaterThan(revision);
    // A late completion from the first draft is ignored completely.
    expect(patchWizardDraftIfEpoch(firstEpoch, {
      notice: 'leaked save notice', saving: false, prompt: 'leaked',
    })).toBe(false);
    expect(getFittingRoomSession().draft).toMatchObject({
      roomId: 'room-2',
      prompt: '',
      tryItOn: true,
      tickedIds: [],
      chosenBasePhotoId: null,
      basePhotoUploading: false,
      basePhotoUploadError: null,
      notice: null,
      saving: false,
    });
    expect(getFittingRoomSession().draft!.epoch).toBe(secondEpoch);
    expect(patchWizardDraftIfEpoch(secondEpoch, { notice: 'new notice' })).toBe(true);
    expect(getFittingRoomSession().draft?.notice).toBe('new notice');
  });

  it('keeps the one-shot outfit return focus, landing-skip and accepted-look handoff', () => {
    expect(peekOutfitReturnFocus()).toBeNull();
    requestOutfitReturnFocus('outfit-1');
    expect(peekOutfitReturnFocus()?.outfitId).toBe('outfit-1');
    expect(consumeOutfitReturnFocusLandingSkip()).toBe(true);
    expect(consumeOutfitReturnFocusLandingSkip()).toBe(false);
    consumeOutfitReturnFocus();
    expect(peekOutfitReturnFocus()).toBeNull();

    handoffAcceptedOutfitLook('outfit-1', { generationId: 'generation-1', baselineLatestGenerationId: null });
    expect(peekAcceptedOutfitLookHandoffs()).toEqual({
      'outfit-1': { generationId: 'generation-1', baselineLatestGenerationId: null },
    });
    clearAcceptedOutfitLookHandoffs();
    expect(peekAcceptedOutfitLookHandoffs()).toEqual({});
  });
});

describe('final re-audit: surface latch, attempts and outcome retry', () => {
  it('keeps a desktop direct page surface while narrowed and a phone-opened surface while widened', () => {
    setTestViewportWidth(1440);
    resetWidthPolicyForTests();
    observePhoneOwnedRouteChange(null, '/wardrobe/items/1');
    expect(getPhoneOwnedPresentation()).toBe('desktop');
    expect(isPhoneSurface('/wardrobe/items/1', 'desktop')).toBe(false);
    // Narrowed: shell chrome is responsive phone, page surface remains Desktop Dialog.
    expect(isPhonePresentation('/wardrobe/items/1', 'phone')).toBe(true);
    expect(isPhoneSurface('/wardrobe/items/1', 'phone')).toBe(false);
    expect(isPhoneSurface('/wardrobe/outfits/1', 'phone')).toBe(false);

    setTestViewportWidth(390);
    resetWidthPolicyForTests();
    resetPhoneOwnedPresentationForTests();
    observePhoneOwnedRouteChange(null, '/wardrobe/outfits/1');
    expect(getPhoneOwnedPresentation()).toBe('phone');
    expect(isPhoneSurface('/wardrobe/outfits/1', 'desktop')).toBe(true);
    expect(isPhoneSurface('/wardrobe/outfits/1', 'phone')).toBe(true);
  });

  it('normalizes case for static route matching and cold fallbacks without changing :id values', () => {
    expect(routePathnameKey('/Settings/Account/')).toBe('/settings/account');
    expect(topRowTitle('/Settings/Account/')).toBe('Settings');
    expect(sectionForPath('/Settings/Account/')?.to).toBe('/settings');
    expect(topRowState('/Settings/Account/')).toMatchObject({ kind: 'tabs' });
    expect(activeShellRoot('/Wardrobe/Items/Item-AbC')?.to).toBe('/wardrobe');
    expect(isPhoneOwnedRoute('/Wardrobe/Items/Item-AbC/')).toBe(true);
    expect(coldReturnTarget('/Settings/Account/')).toEqual({
      to: '/settings', accessibleName: 'Back to All settings',
    });
    expect(coldReturnTarget('/Wardrobe/Items/Item-AbC/')).toEqual({
      to: '/wardrobe', accessibleName: 'Back to Wardrobe',
    });
  });

  it('exposes submitting and unresolved look attempts in one shared table across swaps', () => {
    const attempt = {
      outfitId: 'outfit-1',
      idempotencyKey: 'key-1',
      body: { outfit_id: 'outfit-1' },
      phase: 'unresolved' as const,
      baselineLatestGenerationId: null,
      errorMessage: 'ambiguous',
    };
    rememberUnresolvedOutfitLookAttempt(attempt);
    expect(peekOutfitLookAttempt('outfit-1')).toMatchObject({ idempotencyKey: 'key-1', errorMessage: 'ambiguous' });
    // A retry that starts submitting keeps the same key and stays visible to
    // Wardrobe/Dialog (it must not fall back to idle and mint another UUID).
    rememberOutfitLookAttempt({ ...attempt, phase: 'submitting', errorMessage: null });
    expect(peekOutfitLookAttempt('outfit-1')).toMatchObject({
      idempotencyKey: 'key-1', phase: 'submitting', errorMessage: null,
    });
    expect(peekOutfitLookAttempts()['outfit-1']?.phase).toBe('submitting');
    // A definitive outcome or authoritative reconcile clears it.
    syncOutfitLookAttempts({});
    expect(peekOutfitLookAttempt('outfit-1')).toBeNull();
    rememberUnresolvedOutfitLookAttempt(attempt);
    clearOutfitLookAttempt('outfit-1');
    expect(peekOutfitLookAttempt('outfit-1')).toBeNull();
  });

  it('keeps View current result retry latch and error outcome-owned without mutating the replacement draft', async () => {
    const post = vi.mocked(postVtoGenerations);
    post.mockReset();
    ensureWizardDraft('room-1');
    acceptWizardGeneration('generation-1', { outfit_id: 'outfit-1' });
    resetDraftForRoom('room-2');
    const before = getFittingRoomSession().draft!;
    expect(before).toMatchObject({
      roomId: 'room-2', step: 1, tickedIds: [], prompt: '', starting: false, startError: null,
    });
    let resolve!: (value: { generation_id: string; outfit_id: string }) => void;
    post.mockImplementationOnce(() => new Promise((done) => { resolve = done; }) as never);
    const pending = submitPhoneGeneration({ outfit_id: 'outfit-1' }, { retry: true, outcomeOnly: true });
    expect(getFittingRoomSession().draft).toBe(before);
    expect(getFittingRoomSession().acceptedRetry.pending).toBe(true);
    await expect(submitPhoneGeneration({ outfit_id: 'outfit-1' }, { retry: true, outcomeOnly: true }))
      .resolves.toEqual({ status: 'skipped' });
    resolve({ generation_id: 'generation-2', outfit_id: 'outfit-1' });
    await expect(pending).resolves.toEqual({ status: 'accepted', generationId: 'generation-2' });
    expect(getFittingRoomSession().accepted?.generationId).toBe('generation-2');
    expect(getFittingRoomSession().draft).toBe(before);
    expect(getFittingRoomSession().acceptedRetry).toEqual({ pending: false, error: null });

    post.mockRejectedValueOnce(Object.assign(new Error('Service unavailable'), {
      response: { status: 503, data: { message: 'Look request could not be confirmed' } },
    }));
    await expect(submitPhoneGeneration({ outfit_id: 'outfit-1' }, { retry: true, outcomeOnly: true }))
      .resolves.toMatchObject({ status: 'error' });
    expect(getFittingRoomSession().acceptedRetry).toEqual({
      pending: false, error: 'Look request could not be confirmed',
    });
    expect(getFittingRoomSession().draft).toBe(before);
  });
});

describe('independent review: one generation controller', () => {
  it('shares one single-flight latch across view-only Retry and Compose even after a draft reset', async () => {
    const post = vi.mocked(postVtoGenerations);
    post.mockReset();
    ensureWizardDraft('room-1');
    acceptWizardGeneration('generation-1', { outfit_id: 'outfit-1' });
    resetDraftForRoom('room-2');
    setDraftStep(4);
    let resolve!: (value: { generation_id: string; outfit_id: string }) => void;
    post.mockImplementationOnce(() => new Promise((done) => { resolve = done; }) as never);

    const pendingRetry = submitPhoneGeneration(
      { outfit_id: 'outfit-1' },
      { retry: true, outcomeOnly: true },
    );
    expect(isPhoneGenerationInFlight(getFittingRoomSession())).toBe(true);
    // Even if a room reset replaces the draft while the attempt is open, the
    // same shared latch still refuses an ordinary Compose start and another Retry.
    resetDraftForRoom('room-3');
    await expect(submitPhoneGeneration(
      { base_photo_id: 'photo-2', wearable_item_ids: ['item-2'] },
    )).resolves.toEqual({ status: 'skipped' });
    await expect(submitPhoneGeneration(
      { outfit_id: 'outfit-1' },
      { retry: true, outcomeOnly: true },
    )).resolves.toEqual({ status: 'skipped' });
    expect(post).toHaveBeenCalledTimes(1);

    resolve({ generation_id: 'generation-2', outfit_id: 'outfit-1' });
    await expect(pendingRetry).resolves.toEqual({ status: 'accepted', generationId: 'generation-2' });
    expect(getFittingRoomSession().accepted?.generationId).toBe('generation-2');
    expect(getFittingRoomSession().generationAttempt).toBeNull();
    expect(getFittingRoomSession().draft).toMatchObject({
      roomId: 'room-3', step: 1, starting: false, startError: null,
    });
    expect(getFittingRoomSession().acceptedRetry).toEqual({ pending: false, error: null });
  });

  it('keeps the original explicit Idempotency-Key and body for the tap after an ambiguous failure', async () => {
    const post = vi.mocked(postVtoGenerations);
    post.mockReset();
    ensureWizardDraft('room-1');
    setDraftStep(4);
    post.mockRejectedValueOnce(Object.assign(new Error('Request failed'), {
      response: { status: 503, data: { message: 'Look request could not be confirmed' } },
    }));
    const originalBody = { base_photo_id: 'photo-1', wearable_item_ids: ['item-1'] };
    await expect(submitPhoneGeneration(originalBody)).resolves.toMatchObject({ status: 'error' });
    const scope = `compose:${getFittingRoomSession().draft!.epoch}`;
    expect(getFittingRoomSession().unresolvedGenerationAttempts[scope]).toMatchObject({
      phase: 'unresolved', body: originalBody, errorMessage: 'Look request could not be confirmed',
    });
    expect(getFittingRoomSession().generationAttempt).toBeNull();
    expect(getFittingRoomSession().draft?.starting).toBe(false);
    expect(getFittingRoomSession().draft?.startError).toBe('Look request could not be confirmed');
    const firstOptions = post.mock.calls[0]?.[1] as { headers?: Record<string, string> } | undefined;
    const firstKey = firstOptions?.headers?.['Idempotency-Key'];
    expect(firstKey).toBeTruthy();

    post.mockResolvedValueOnce({ generation_id: 'generation-1', outfit_id: 'outfit-1' } as never);
    // A new tap after the ambiguous failure replays the original key and body,
    // not whatever the editable fields currently contain.
    await expect(submitPhoneGeneration({
      base_photo_id: 'photo-other', wearable_item_ids: ['item-other'],
    })).resolves.toMatchObject({ status: 'accepted', generationId: 'generation-1' });
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1]?.[0]).toEqual(originalBody);
    expect((post.mock.calls[1]?.[1] as { headers?: Record<string, string> })?.headers?.['Idempotency-Key'])
      .toBe(firstKey);
    expect(getFittingRoomSession().generationAttempt).toBeNull();
    expect(getFittingRoomSession().unresolvedGenerationAttempts[scope]).toBeUndefined();
    expect(getFittingRoomSession().accepted?.body).toEqual(originalBody);
  });

  it('drops a late 202 after the session reset epoch changes', async () => {
    const post = vi.mocked(postVtoGenerations);
    post.mockReset();
    ensureWizardDraft('room-1');
    setDraftStep(4);
    let resolve!: (value: { generation_id: string; outfit_id: string }) => void;
    post.mockImplementationOnce(() => new Promise((done) => { resolve = done; }) as never);
    const pending = submitPhoneGeneration({
      base_photo_id: 'photo-1', wearable_item_ids: ['item-1'],
    });
    const beforeEpoch = getFittingRoomSessionEpoch();
    resetFittingRoomSessionForTests();
    expect(getFittingRoomSessionEpoch()).not.toBe(beforeEpoch);
    resolve({ generation_id: 'generation-late', outfit_id: 'outfit-1' });
    await expect(pending).resolves.toEqual({ status: 'skipped' });
    expect(getFittingRoomSession().accepted).toBeNull();
    expect(getFittingRoomSession().draft).toBeNull();
    expect(getFittingRoomSession().generationAttempt).toBeNull();
  });
});

describe('focused final remediation: handoff race and retry scope identity', () => {
  it('catches up an accepted-look handoff that lands after the render snapshot and before subscription', () => {
    // Wardrobe rendered its initial state from this empty snapshot.
    expect(peekAcceptedOutfitLookHandoffs()).toEqual({});
    // The 202 lands in the gap before its passive effect subscribes.
    handoffAcceptedOutfitLook('outfit-race', {
      generationId: 'generation-race', baselineLatestGenerationId: null,
    });
    const seen: Array<[string, unknown]> = [];
    const unsubscribe = catchUpAcceptedOutfitLookHandoffs((outfitId, latch) => {
      seen.push([outfitId, latch]);
    });
    expect(seen).toEqual([['outfit-race', {
      generationId: 'generation-race', baselineLatestGenerationId: null,
    }]]);
    expect(peekAcceptedOutfitLookHandoffs()).toEqual({});
    // A handoff after subscription reaches the listener and stays pending for a future mount.
    handoffAcceptedOutfitLook('outfit-late', {
      generationId: 'generation-late', baselineLatestGenerationId: null,
    });
    expect(seen).toHaveLength(2);
    expect(peekAcceptedOutfitLookHandoffs()).toHaveProperty('outfit-late');
    unsubscribe();
  });

  it('shares retry:<generation> scope between Step 5 Retry and hub History Retry for the same target', async () => {
    const post = vi.mocked(postVtoGenerations);
    post.mockReset();
    ensureWizardDraft('room-1');
    acceptWizardGeneration('generation-A', { outfit_id: 'outfit-A', base_photo_id: 'photo-accepted' });
    resetDraftForRoom('room-1'); // hub after leaving Step 5
    post.mockRejectedValueOnce(Object.assign(new Error('Request failed'), {
      response: { status: 503, data: { message: 'Retry outcome unknown' } },
    }));
    const acceptedBody = { outfit_id: 'outfit-A', base_photo_id: 'photo-accepted' };
    await expect(submitPhoneGeneration(acceptedBody, { retry: true })).resolves.toMatchObject({ status: 'error' });
    const firstKey = (post.mock.calls[0]?.[1] as { headers?: Record<string, string> })?.headers?.['Idempotency-Key'];
    expect(firstKey).toBeTruthy();

    post.mockResolvedValueOnce({ generation_id: 'generation-A-retry', outfit_id: 'outfit-A' } as never);
    // Hub History Retry for generation A rebuilds a body from the history row;
    // the unresolved retry:A must replay the original retry body/key instead.
    await expect(submitPhoneGeneration(
      { outfit_id: 'outfit-A', base_photo_id: 'photo-history-different' },
      { retrySourceGenerationId: 'generation-A' },
    )).resolves.toMatchObject({ status: 'accepted', generationId: 'generation-A-retry' });
    expect(post.mock.calls[1]?.[0]).toEqual(acceptedBody);
    expect((post.mock.calls[1]?.[1] as { headers?: Record<string, string> })?.headers?.['Idempotency-Key'])
      .toBe(firstKey);
  });

  it('never reuses an ambiguous Compose request for a different History Retry target', async () => {
    const post = vi.mocked(postVtoGenerations);
    post.mockReset();
    ensureWizardDraft('room-1');
    setDraftStep(4);
    const composeBody = { base_photo_id: 'photo-X', wearable_item_ids: ['item-X'] };
    post.mockRejectedValueOnce(Object.assign(new Error('Request failed'), {
      response: { status: 503, data: { message: 'Compose outcome unknown' } },
    }));
    await expect(submitPhoneGeneration(composeBody)).resolves.toMatchObject({ status: 'error' });
    const composeKey = (post.mock.calls[0]?.[1] as { headers?: Record<string, string> })?.headers?.['Idempotency-Key'];
    expect(composeKey).toBeTruthy();
    const composeScope = `compose:${getFittingRoomSession().draft!.epoch}`;
    expect(getFittingRoomSession().unresolvedGenerationAttempts[composeScope]).toMatchObject({
      idempotencyKey: composeKey, body: composeBody,
    });

    const historyBody = { base_photo_id: 'photo-Y', wearable_item_ids: ['item-Y'] };
    post.mockRejectedValueOnce(Object.assign(new Error('Request failed'), {
      response: { status: 503, data: { message: 'History retry outcome unknown' } },
    }));
    await expect(submitPhoneGeneration(
      historyBody,
      { retrySourceGenerationId: 'generation-Y' },
    )).resolves.toMatchObject({ status: 'error' });
    const historyKey = (post.mock.calls[1]?.[1] as { headers?: Record<string, string> })?.headers?.['Idempotency-Key'];
    expect(historyKey).toBeTruthy();
    expect(historyKey).not.toBe(composeKey);
    expect(post.mock.calls[1]?.[0]).toEqual(historyBody);
    // The different scope must not replace or clear Compose X's unresolved record.
    expect(getFittingRoomSession().unresolvedGenerationAttempts[composeScope]).toMatchObject({
      idempotencyKey: composeKey, body: composeBody,
    });
    expect(getFittingRoomSession().unresolvedGenerationAttempts['retry:generation-Y']).toMatchObject({
      idempotencyKey: historyKey, body: historyBody,
    });

    // Repeating that same explicit History Retry after its ambiguous failure
    // replays the same key/body rather than minting another UUID.
    post.mockResolvedValueOnce({ generation_id: 'generation-Y-retry', outfit_id: 'outfit-Y' } as never);
    await expect(submitPhoneGeneration(
      { base_photo_id: 'photo-Z', wearable_item_ids: ['item-Z'] },
      { retrySourceGenerationId: 'generation-Y' },
    )).resolves.toMatchObject({ status: 'accepted' });
    expect((post.mock.calls[2]?.[1] as { headers?: Record<string, string> })?.headers?.['Idempotency-Key'])
      .toBe(historyKey);
    expect(post.mock.calls[2]?.[0]).toEqual(historyBody);
    expect(getFittingRoomSession().unresolvedGenerationAttempts['retry:generation-Y']).toBeUndefined();
    expect(getFittingRoomSession().unresolvedGenerationAttempts[composeScope]).toMatchObject({
      idempotencyKey: composeKey, body: composeBody,
    });
  });
});

describe('final re-review: per-scope unresolved generation attempts', () => {
  it('retains each scope across other starts/failures and replays only its own original key/body', async () => {
    const post = vi.mocked(postVtoGenerations);
    post.mockReset();
    ensureWizardDraft('room-1');
    setDraftStep(4);
    const composeScope = `compose:${getFittingRoomSession().draft!.epoch}`;
    const header = (call: number) => (
      post.mock.calls[call]?.[1] as { headers?: Record<string, string> } | undefined
    )?.headers?.['Idempotency-Key'];

    const bodyX = { base_photo_id: 'photo-X', wearable_item_ids: ['item-X'] };
    post.mockRejectedValueOnce(Object.assign(new Error('Request failed'), {
      response: { status: 503, data: { message: 'Compose outcome unknown' } },
    }));
    await expect(submitPhoneGeneration(bodyX)).resolves.toMatchObject({ status: 'error' });
    const keyX = header(0);
    expect(keyX).toBeTruthy();

    const bodyY = { base_photo_id: 'photo-Y', wearable_item_ids: ['item-Y'] };
    post.mockRejectedValueOnce(Object.assign(new Error('Request failed'), {
      response: { status: 503, data: { message: 'History retry outcome unknown' } },
    }));
    await expect(submitPhoneGeneration(bodyY, { retrySourceGenerationId: 'generation-Y' }))
      .resolves.toMatchObject({ status: 'error' });
    const keyY = header(1);
    expect(keyY).toBeTruthy();
    expect(keyY).not.toBe(keyX);
    expect(getFittingRoomSession().unresolvedGenerationAttempts['retry:generation-Y']).toMatchObject({
      idempotencyKey: keyY, body: bodyY,
    });
    expect(getFittingRoomSession().unresolvedGenerationAttempts[composeScope]).toMatchObject({
      idempotencyKey: keyX, body: bodyX,
    });

    // A different scope's success removes only itself.
    const bodyZ = { base_photo_id: 'photo-Z', wearable_item_ids: ['item-Z'] };
    post.mockResolvedValueOnce({ generation_id: 'generation-Z', outfit_id: 'outfit-Z' } as never);
    await expect(submitPhoneGeneration(bodyZ, { retrySourceGenerationId: 'generation-Z' }))
      .resolves.toMatchObject({ status: 'accepted', generationId: 'generation-Z' });
    expect(post.mock.calls[2]?.[0]).toEqual(bodyZ);
    expect(getFittingRoomSession().unresolvedGenerationAttempts['retry:generation-Z']).toBeUndefined();
    expect(getFittingRoomSession().unresolvedGenerationAttempts[composeScope]).toMatchObject({
      idempotencyKey: keyX, body: bodyX,
    });
    expect(getFittingRoomSession().unresolvedGenerationAttempts['retry:generation-Y']).toMatchObject({
      idempotencyKey: keyY, body: bodyY,
    });

    // A different scope's definitive 4xx clears only its own scope.
    const bodyW = { base_photo_id: 'photo-W', wearable_item_ids: ['item-W'] };
    post.mockRejectedValueOnce(Object.assign(new Error('Invalid request'), {
      response: { status: 400, data: { message: 'Invalid request' } },
    }));
    await expect(submitPhoneGeneration(bodyW, { retrySourceGenerationId: 'generation-W' }))
      .resolves.toMatchObject({ status: 'error' });
    expect(getFittingRoomSession().unresolvedGenerationAttempts['retry:generation-W']).toBeUndefined();
    expect(getFittingRoomSession().unresolvedGenerationAttempts[composeScope]).toMatchObject({
      idempotencyKey: keyX, body: bodyX,
    });
    expect(getFittingRoomSession().unresolvedGenerationAttempts['retry:generation-Y']).toMatchObject({
      idempotencyKey: keyY, body: bodyY,
    });

    // Returning to Compose X after all those scopes still replays its own key/body.
    post.mockResolvedValueOnce({ generation_id: 'generation-X', outfit_id: 'outfit-X' } as never);
    await expect(submitPhoneGeneration({
      base_photo_id: 'photo-different', wearable_item_ids: ['item-different'],
    })).resolves.toMatchObject({ status: 'accepted', generationId: 'generation-X' });
    expect(post.mock.calls[4]?.[0]).toEqual(bodyX);
    expect(header(4)).toBe(keyX);
    expect(getFittingRoomSession().unresolvedGenerationAttempts[composeScope]).toBeUndefined();
    expect(getFittingRoomSession().unresolvedGenerationAttempts['retry:generation-Y']).toMatchObject({
      idempotencyKey: keyY, body: bodyY,
    });

    // Y's replay is also still the original key/body, not the newer scope's data.
    post.mockResolvedValueOnce({ generation_id: 'generation-Y-final', outfit_id: 'outfit-Y' } as never);
    await expect(submitPhoneGeneration({
      base_photo_id: 'photo-other', wearable_item_ids: ['item-other'],
    }, { retrySourceGenerationId: 'generation-Y' })).resolves.toMatchObject({ status: 'accepted' });
    expect(post.mock.calls[5]?.[0]).toEqual(bodyY);
    expect(header(5)).toBe(keyY);
    expect(getFittingRoomSession().unresolvedGenerationAttempts['retry:generation-Y']).toBeUndefined();
  });
});
