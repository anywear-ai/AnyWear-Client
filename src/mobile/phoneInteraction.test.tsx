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
  clearMyOutfitsArrivalIntent,
  coldReturnTarget,
  consumeLandingFocus,
  createMyOutfitsArrivalIntent,
  focusRouteLanding,
  MY_OUTFITS_ARRIVAL_STATE_KEY,
  readMyOutfitsArrivalIntent,
  requestLandingFocus,
  resetLandingFocusForTests,
} from './screenReturn';
import {
  acceptWizardGeneration,
  ensureWizardDraft,
  getFittingRoomSession,
  markAcceptedViewed,
  patchWizardDraft,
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

vi.mock('@/api/endpoints/vto/vto', () => ({ postVtoGenerations: vi.fn() }));

beforeEach(() => {
  setTestViewportWidth(390);
  resetWidthPolicyForTests();
  resetRouteHistory();
  resetRouteTransitionsForTests();
  resetLandingFocusForTests();
  resetFittingRoomSessionForTests();
  resetNavigationGuardsForTests();
});

afterEach(() => {
  cleanup();
  resetRouteHistory();
  setRoutePopHandler(null);
  resetLandingFocusForTests();
  resetFittingRoomSessionForTests();
  resetNavigationGuardsForTests();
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
  it('names the exact parent destinations and never falls back for roots, stylist or add-photo', () => {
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
      '/dashboard', '/wardrobe', '/fitting-room', '/settings', '/stylist',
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
});

describe('shell route helpers', () => {
  it('never cues /stylist or the cross-route Add page and keeps the wizard under Fitting Room', () => {
    expect(activeShellRoot('/stylist')).toBeUndefined();
    expect(activeShellRoot('/wardrobe/add-photo')).toBeUndefined();
    expect(activeShellRoot('/wardrobe/add-photo/extra')).toBeUndefined();
    expect(activeShellRoot('/wardrobe/items/1')?.to).toBe('/wardrobe');
    expect(activeShellRoot('/wardrobe/outfits/1')?.to).toBe('/wardrobe');
    expect(activeShellRoot('/fitting-room/wizard/3')?.to).toBe('/fitting-room');
    expect(activeShellRoot('/settings/account')?.to).toBe('/settings');
    expect(topRowTitle('/settings')).toBe('Settings');
    expect(topRowTitle('/settings/device')).toBe('Settings');
    expect(topRowTitle('/wardrobe/add-photo')).toBe('Wardrobe');
    expect(topRowTitle('/stylist')).toBe('Stylist');
    expect(isPhoneOwnedRoute('/wardrobe/add-photo')).toBe(true);
    expect(isPhoneOwnedRoute('/wardrobe/items/1')).toBe(true);
    expect(isPhoneOwnedRoute('/wardrobe/outfits/1')).toBe(true);
    expect(isPhoneOwnedRoute('/fitting-room/wizard/3')).toBe(true);
    expect(isPhoneOwnedRoute('/wardrobe')).toBe(false);
    expect(isPhoneOwnedRoute('/fitting-room')).toBe(false);
    expect(isPhoneOwnedRoute('/stylist')).toBe(false);
    expect(topRowState('/settings/account')).toEqual({
      kind: 'tabs',
      tabs: [
        { to: '/settings/account', label: 'Account' },
        { to: '/settings/location', label: 'Location' },
        { to: '/settings/device', label: 'Device' },
      ],
    });
    expect(sectionForPath('/settings')).toBeUndefined();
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
    expect(dashboard.querySelector('svg')?.getAttribute('fill')).toBe('currentColor');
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
    expect(screen.getByTestId('top-row-back')).toHaveTextContent('Back');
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

  it('navigates roots with PUSH, shows one chronological Back and makes a cued root a strict no-op', async () => {
    render(<ShellHarness initial="/dashboard" />);
    expect(screen.queryByTestId('top-row-back')).toBeNull();
    expect(screen.getByTestId('top-row-back-slot')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: 'Wardrobe' }));
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('/wardrobe'));
    expect(screen.getByTestId('top-row-back')).toHaveAccessibleName('Back');
    expect(observedRouteHistory().map((entry) => entry.pathname)).toEqual(['/dashboard', '/wardrobe']);
    expect(getRouteTransition().kind).toBe('forward');

    // Cued root: no navigation, no history entry, no new transition token.
    const token = getRouteTransition().token;
    fireEvent.click(screen.getByRole('link', { name: 'Wardrobe' }));
    expect(screen.getByTestId('path')).toHaveTextContent('/wardrobe');
    expect(observedRouteHistory()).toHaveLength(2);
    expect(observedRouteIndex()).toBe(1);
    expect(getRouteTransition().token).toBe(token);

    fireEvent.click(screen.getByRole('link', { name: 'Settings' }));
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('/settings'));
    fireEvent.click(screen.getByTestId('top-row-back'));
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('/wardrobe'));
    expect(screen.getByTestId('top-row-back')).toHaveAccessibleName('Back');
    expect(getRouteTransition().kind).toBe('back');
    fireEvent.click(screen.getByTestId('top-row-back'));
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('/dashboard'));
    expect(screen.queryByTestId('top-row-back')).toBeNull();
  });

  it('cold children replace with exact names and leave no predecessor; stylist and add-photo have no Back', async () => {
    const view = render(<ShellHarness initial="/wardrobe/items/abc" />);
    await screen.findByTestId('path');
    const back = screen.getByTestId('top-row-back');
    expect(back).toHaveAccessibleName('Back to Wardrobe');
    expect(back).toHaveTextContent('Back');
    fireEvent.click(back);
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('/wardrobe'));
    expect(observedRouteHistory()).toEqual([expect.objectContaining({ pathname: '/wardrobe' })]);
    expect(observedRoutePredecessor()).toBeNull();
    expect(screen.queryByTestId('top-row-back')).toBeNull();
    view.unmount();

    render(<ShellHarness initial="/wardrobe/outfits/abc" />);
    expect(screen.getByTestId('top-row-back')).toHaveAccessibleName('Back to My outfits');
    expect(screen.getByTestId('top-row-back')).toHaveTextContent('Back');
    cleanup();

    render(<ShellHarness initial="/stylist" />);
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
