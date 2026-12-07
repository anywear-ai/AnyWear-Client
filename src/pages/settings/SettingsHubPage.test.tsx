// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { signOut } from 'aws-amplify/auth';
import { useAuthStore } from '../../store/authStore';
import SettingsHubPage from './SettingsHubPage';
import { SETTINGS_HUB_ENTRIES } from './hubRegistry';

vi.mock('aws-amplify/auth', () => ({ signOut: vi.fn() }));

function renderHub() {
  return render(
    <MemoryRouter initialEntries={['/settings']}>
      <Routes>
        <Route path="/settings" element={<SettingsHubPage />} />
        <Route path="/login" element={<div>login page</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ isAuthenticated: true, isSigningOut: false, logoutError: null });
  vi.mocked(signOut).mockResolvedValue();
});

afterEach(cleanup);

describe('the Settings Hub', () => {
  it('renders every registry entry in order', () => {
    renderHub();

    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    const titles = screen.getAllByRole('listitem').map((row) => row.textContent ?? '');
    expect(titles).toHaveLength(SETTINGS_HUB_ENTRIES.length);
    SETTINGS_HUB_ENTRIES.forEach((entry, index) => {
      expect(titles[index]).toContain(entry.title);
    });
  });

  it('links Account information to /settings/account', () => {
    renderHub();

    const link = screen.getByRole('link', { name: /Account information/ });
    expect(link).toHaveAttribute('href', '/settings/account');
  });

  it('renders the reserved rows with no link and no button', () => {
    renderHub();

    for (const title of ['Fashion profile', 'Language']) {
      const row = screen.getByText(title).closest('li');
      expect(row).not.toBeNull();
      expect(row?.querySelector('a')).toBeNull();
      expect(row?.querySelector('button')).toBeNull();
    }
  });

  it('renders the three live routes as links', () => {
    renderHub();

    expect(screen.getByRole('link', { name: /Location/ })).toHaveAttribute('href', '/settings/location');
    expect(screen.getByRole('link', { name: /Device/ })).toHaveAttribute('href', '/settings/device');
  });

  it('signs out from its Log out row and lands on /login', async () => {
    renderHub();

    fireEvent.click(screen.getByRole('button', { name: /Log out/ }));

    expect(await screen.findByText('login page')).toBeInTheDocument();
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });
});
