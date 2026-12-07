// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { signUp } from 'aws-amplify/auth';
import RegisterPage from './RegisterPage';

vi.mock('aws-amplify/auth', () => ({ signUp: vi.fn() }));

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/register']}>
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/verify" element={<div>verify page</div>} />
        <Route path="/login" element={<div>login page</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

function submitRegistration(email = 'new@anywear.local', password = 'Passw0rd!') {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign up' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(signUp).mockResolvedValue({
    isSignUpComplete: false,
    nextStep: { signUpStep: 'CONFIRM_SIGN_UP' },
  } as unknown as Awaited<ReturnType<typeof signUp>>);
});

afterEach(cleanup);

describe('the registration form', () => {
  it('asks for an email and a password and no phone number', () => {
    renderPage();

    expect(screen.getByLabelText('Email')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
    expect(screen.queryByLabelText(/phone/i)).toBeNull();
  });

  it('submits email and password only, with no phone_number attribute', async () => {
    renderPage();
    submitRegistration();

    await vi.waitFor(() => expect(signUp).toHaveBeenCalledTimes(1));
    const request = vi.mocked(signUp).mock.calls[0][0] as {
      username: string;
      password: string;
      options: { userAttributes: Record<string, string> };
    };

    expect(request.username).toBe('new@anywear.local');
    expect(request.password).toBe('Passw0rd!');
    expect(request.options.userAttributes).toEqual({ email: 'new@anywear.local' });
    expect(Object.keys(request.options.userAttributes)).not.toContain('phone_number');
  });

  it('lands on the verification step after a successful sign-up', async () => {
    renderPage();
    submitRegistration();

    expect(await screen.findByText('verify page')).toBeInTheDocument();
  });

  it('reports a failure without navigating away', async () => {
    vi.mocked(signUp).mockRejectedValue(
      Object.assign(new Error('An account with the given email already exists.'), {
        name: 'UsernameExistsException',
      }),
    );
    renderPage();
    submitRegistration();

    expect(await screen.findByText(/already exists/)).toBeInTheDocument();
    expect(screen.queryByText('verify page')).toBeNull();
  });
});
