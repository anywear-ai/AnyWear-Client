// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { fetchAuthSession } from 'aws-amplify/auth';
import { checkDialogDismissal } from '@/components/dialogTestSupport';
import type { GetUsersMe200 } from '../../api/model';
import AccountInformationPage from './AccountInformationPage';

/**
 * The profile read is a real TanStack Query observer on the generated key, so
 * `queryClient.setQueryData` from the save path is what the assertions observe —
 * exactly the mechanism the page uses instead of a refetch.
 */
const profile = vi.hoisted(() => ({
  current: null as Record<string, unknown> | null,
  fetchCount: 0,
  puts: [] as Record<string, unknown>[],
}));

vi.mock('../../api/endpoints/users/users', async () => {
  const { useQuery } = await import('@tanstack/react-query');
  return {
    getGetUsersMeQueryKey: () => ['/users/me'],
    useGetUsersMe: () =>
      useQuery({
        queryKey: ['/users/me'],
        queryFn: async () => {
          profile.fetchCount += 1;
          return profile.current;
        },
        staleTime: Infinity,
        initialData: profile.current ?? undefined,
      }),
    usePutUsersProfile: () => ({
      isPending: false,
      mutate: (
        variables: { data: Record<string, unknown> },
        options?: { onSuccess?: (value: unknown) => void },
      ) => {
        profile.puts.push(variables.data);
        const updated = { ...(profile.current ?? {}), ...variables.data };
        profile.current = updated;
        options?.onSuccess?.(updated);
      },
    }),
    useDeleteUsersMe: () => ({ isPending: false, mutate: vi.fn() }),
  };
});

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn() }));

function profileFixture(overrides: Partial<GetUsersMe200> = {}): GetUsersMe200 {
  return {
    id: 'test-user-id',
    email: 'test@anywear.local',
    displayName: 'olduser',
    stylePreferences: null,
    latitude: null,
    longitude: null,
    locationId: null,
    locationName: null,
    locationProvider: null,
    locationTimezone: null,
    dailyRecommendationTime: null,
    dailyCredits: 10,
    lastCreditRecharge: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    phoneNumber: null,
    ...overrides,
  };
}

function federatedSession(provider: string, userId: string) {
  return {
    tokens: {
      idToken: {
        payload: {
          identities: JSON.stringify([{ providerName: provider, userId }]),
          'cognito:username': `${provider}_${userId}`,
        },
      },
    },
  } as unknown as Awaited<ReturnType<typeof fetchAuthSession>>;
}

function passwordSession() {
  return {
    tokens: { idToken: { payload: { 'cognito:username': 'test@anywear.local' } } },
  } as unknown as Awaited<ReturnType<typeof fetchAuthSession>>;
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/settings/account']}>
        <AccountInformationPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  profile.current = profileFixture();
  profile.fetchCount = 0;
  profile.puts = [];
  vi.mocked(fetchAuthSession).mockResolvedValue(passwordSession());
});

afterEach(cleanup);

describe('the account information summary', () => {
  it('renders the email masked and never the full address', async () => {
    renderPage();

    expect(await screen.findByText('test***@anywear.local')).toBeInTheDocument();
    expect(screen.queryByText('test@anywear.local')).toBeNull();
  });

  it('reports no third-party account for a session that carries no federated identity', async () => {
    renderPage();

    expect(await screen.findByText('No third-party account is linked to this account.')).toBeInTheDocument();
  });

  it('renders no phone row and no phone text when phoneNumber is null', async () => {
    renderPage();

    expect(await screen.findByText('olduser')).toBeInTheDocument();
    expect(screen.queryByText('Phone number')).toBeNull();
    expect(screen.queryByText(/phone/i)).toBeNull();
  });

  it('renders a recorded phone masked and never in full', async () => {
    profile.current = profileFixture({ displayName: 'Ada', phoneNumber: '+86 138 0013 8000' });
    renderPage();

    expect(await screen.findByText('+86**********8000')).toBeInTheDocument();
    expect(screen.queryByText('+86 138 0013 8000')).toBeNull();
  });

  it('keeps an email-prefix nickname and shows no phone row for a legacy user', async () => {
    profile.current = profileFixture({ displayName: 'olduser', phoneNumber: null });
    renderPage();

    expect(await screen.findByText('olduser')).toBeInTheDocument();
    expect(screen.queryByText('Phone number')).toBeNull();
    expect(screen.queryByText(/phone/i)).toBeNull();
  });
});

describe('the account information edit form', () => {
  it('pre-fills the full stored phone value and the current name', async () => {
    profile.current = profileFixture({ displayName: 'Ada', phoneNumber: '+86 138 0013 8000' });
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Edit account details' }));

    expect(screen.getByLabelText('Display name')).toHaveValue('Ada');
    expect(screen.getByLabelText('Phone number')).toHaveValue('+86 138 0013 8000');
  });

  it('replaces the rendered name from the mutation response with no refetch', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Edit account details' }));
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: '  Ada Lovelace  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
    expect(screen.queryByText('olduser')).toBeNull();
    expect(profile.puts).toEqual([{ displayName: 'Ada Lovelace', phoneNumber: null }]);
    expect(profile.fetchCount).toBe(0);
  });

  it('sends null when a recorded phone is cleared', async () => {
    profile.current = profileFixture({ phoneNumber: '+86 138 0013 8000' });
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Edit account details' }));
    fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(profile.puts).toEqual([{ displayName: 'olduser', phoneNumber: null }]);
  });

  it('states a blank display name inline and sends nothing', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Edit account details' }));
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(screen.getByRole('alert')).toHaveTextContent('Enter a display name.');
    expect(profile.puts).toEqual([]);
  });

  it('states a display name over 40 characters inline and sends nothing', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Edit account details' }));
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'a'.repeat(41) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(screen.getByRole('alert')).toHaveTextContent('at most 40 characters');
    expect(profile.puts).toEqual([]);
  });

  it('states a phone outside the 4 to 32 character bound inline and sends nothing', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Edit account details' }));
    fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(screen.getByRole('alert')).toHaveTextContent('4 to 32 characters');
    expect(profile.puts).toEqual([]);
  });

  it('cancels without sending anything', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Edit account details' }));
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Discarded' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByLabelText('Display name')).toBeNull();
    expect(profile.puts).toEqual([]);
  });
});

describe('the account information session capabilities', () => {
  it('renders the third-party note instead of the password entry for a federated session', async () => {
    vi.mocked(fetchAuthSession).mockResolvedValue(federatedSession('Google', '1234567890'));
    renderPage();

    expect(await screen.findByText(/managed by Google/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change password' })).toBeNull();

    const row = screen.getByText('Google').closest('li');
    expect(row?.textContent).toContain('12***');
  });

  it('offers the password dialog to a session with a password', async () => {
    renderPage();

    const opener = await screen.findByRole('button', { name: 'Change password' });
    await checkDialogDismissal(opener, () => screen.getByLabelText('Current password'));
    fireEvent.click(opener);

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByLabelText('Current password')).toBeInTheDocument();
    expect(screen.getByLabelText('New password')).toBeInTheDocument();
  });

  it('opens the destructive delete dialog from its destructive button', async () => {
    renderPage();

    const button = await screen.findByRole('button', { name: 'Delete account' });
    expect(button).toHaveAttribute('data-slot', 'button');
    expect(button.className).toContain('text-destructive');

    await checkDialogDismissal(button, () => screen.getByLabelText('Type DELETE to confirm'));
    fireEvent.click(button);

    expect(screen.getByRole('dialog', { name: 'Delete account' })).toBeInTheDocument();
  });
});
