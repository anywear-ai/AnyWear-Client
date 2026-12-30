// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('../components/ProfileSyncStatus', () => ({ default: () => null }));
vi.mock('../pages/fitting-room/PhoneFittingRoomGenerationHost', () => ({ default: () => null }));
vi.mock('@/components/stylist/ChatSessionBridge', () => ({ default: () => null }));
vi.mock('@/components/stylist/ChatCapabilityNotice', () => ({ default: () => null }));
vi.mock('@/components/stylist/StylistLayer', () => ({
  default: () => (
    <section aria-label="Stylist" data-slot="stylist-layer">
      <button type="button">Layer action</button>
    </section>
  ),
}));
vi.mock('./shell/RootNavigation', () => ({
  default: () => (
    <nav aria-label="Primary navigation">
      <button type="button">Workbench nav</button>
    </nav>
  ),
}));
vi.mock('./shell/ShellTopRow', () => ({
  default: () => (
    <div>
      <button type="button">Workbench top action</button>
    </div>
  ),
}));
vi.mock('./shell/MobileBottomBar', () => ({
  default: () => (
    <nav aria-label="Mobile navigation">
      <button type="button">Mobile home</button>
    </nav>
  ),
}));

import MainLayout from './MainLayout';
import { useChatCapabilityStore } from '../store/chatCapabilityStore';
import { useChatLayerStore } from '../store/chatLayerStore';
import { setTestViewportWidth } from '../test/viewport';

function renderLayout() {
  return render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <Routes>
        <Route element={<MainLayout />}>
          <Route path="/dashboard" element={<div>Workbench page</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

function workbench(): HTMLElement {
  const element = document.querySelector<HTMLElement>('[data-slot="workbench-shell"]');
  if (element === null) throw new Error('workbench shell was not rendered');
  return element;
}

beforeEach(() => {
  localStorage.clear();
  useChatLayerStore.getState().reset();
  useChatCapabilityStore.getState().reset();
  setTestViewportWidth(1024);
});

afterEach(() => {
  cleanup();
  setTestViewportWidth(1024);
});

describe('MainLayout Workbench inert boundary', () => {
  it('inerts the Workbench only for a summoned maximized desktop layer, keeping the layer outside it', () => {
    useChatCapabilityStore.setState({ loaded: true, loading: false, conversationsEnabled: true });
    useChatLayerStore.setState({
      phase: 'summoned',
      everOpened: true,
      selection: { kind: 'draft', id: '11111111-1111-4111-8111-111111111111' },
      desktopMaximized: false,
    });
    renderLayout();

    const shell = workbench();
    const layer = screen.getByRole('region', { name: 'Stylist' });
    expect(shell).not.toHaveAttribute('inert');
    expect(shell.contains(layer)).toBe(false);
    expect(layer.closest('[inert]')).toBeNull();

    act(() => { useChatLayerStore.getState().setDesktopMaximized(true); });
    expect(shell).toHaveAttribute('inert');
    expect(shell.contains(layer)).toBe(false);
    expect(layer.closest('[inert]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Layer action' })).toBeInTheDocument();

    act(() => { useChatLayerStore.getState().minimize(); });
    expect(shell).not.toHaveAttribute('inert');
    expect(layer.closest('[inert]')).toBeNull();
  });

  it('keeps the existing phone inert while summoned, releases it when dismissed, and ignores desktop maximized on phone', () => {
    setTestViewportWidth(390);
    useChatCapabilityStore.setState({ loaded: true, loading: false, conversationsEnabled: true });
    useChatLayerStore.setState({
      phase: 'summoned',
      everOpened: true,
      desktopMaximized: false,
    });
    renderLayout();

    const shell = workbench();
    const layer = screen.getByRole('region', { name: 'Stylist' });
    expect(shell).toHaveAttribute('inert');
    expect(layer.closest('[inert]')).toBeNull();

    act(() => { useChatLayerStore.getState().setDesktopMaximized(true); });
    expect(shell).toHaveAttribute('inert');

    act(() => { useChatLayerStore.getState().dismiss(); });
    expect(shell).not.toHaveAttribute('inert');
    expect(layer.closest('[inert]')).toBeNull();
  });

  it('does not inert when conversations are disabled even if stale layer state is maximized', () => {
    useChatCapabilityStore.setState({ loaded: true, loading: false, conversationsEnabled: false });
    useChatLayerStore.setState({
      phase: 'summoned',
      everOpened: true,
      desktopMaximized: true,
    });
    renderLayout();
    expect(workbench()).not.toHaveAttribute('inert');
    expect(screen.queryByRole('region', { name: 'Stylist' })).toBeNull();
  });
});
