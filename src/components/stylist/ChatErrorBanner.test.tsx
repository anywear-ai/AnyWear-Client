// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import ChatErrorBanner from './ChatErrorBanner';
import type { ChatFailure } from '../../lib/chat/failure';

function renderBanner(failure: ChatFailure) {
  const handlers = {
    onRetry: vi.fn(),
    onReconnect: vi.fn(),
    onContinueGrant: vi.fn(),
  };
  render(<ChatErrorBanner failure={failure} {...handlers} />);
  return handlers;
}

describe('ChatErrorBanner — official Alert + Button (D12)', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('renders nothing for none', () => {
    const { container } = render(
      <ChatErrorBanner
        failure={{ kind: 'none' }}
        onRetry={() => {}}
        onReconnect={() => {}}
        onContinueGrant={() => {}}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('states an idempotency conflict and an invalid branch without an action', () => {
    renderBanner({ kind: 'idempotency_conflict' });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'This message conflicts with an earlier attempt. Send it again to start a new action.',
    );
    cleanup();
    renderBanner({ kind: 'branch_invalid' });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'That message can’t be added to this branch. Your draft is kept and the latest conversation is shown.',
    );
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it.each<[ChatFailure, string]>([
    [{ kind: 'refusal', minimum: 22, received: 21 }, 'This version of the app can no longer use the stylist. It requires version 22; this build is 21.'],
    [{ kind: 'unauthorized' }, 'Your session ended. Sign in again.'],
    [{ kind: 'invalid' }, 'The message could not be sent.'],
  ])('uses the destructive Alert (role=alert) with no action for %o', (failure, message) => {
    renderBanner(failure);
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('offers Try again for a failed reply and an unavailable service', () => {
    const failed = renderBanner({ kind: 'failed' });
    expect(screen.getByRole('alert')).toHaveTextContent('The reply failed.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(failed.onRetry).toHaveBeenCalledTimes(1);
    cleanup();

    const unavailable = renderBanner({ kind: 'unavailable' });
    expect(screen.getByRole('alert')).toHaveTextContent('The stylist is not available right now.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(unavailable.onRetry).toHaveBeenCalledTimes(1);
  });

  it('offers Reconnect for a dropped stream', () => {
    const handlers = renderBanner({ kind: 'disconnected' });
    expect(screen.getByRole('alert')).toHaveTextContent('Connection lost.');
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(handlers.onReconnect).toHaveBeenCalledTimes(1);
  });

  it('states an approval wait with no approval action, naming the official Allow/Deny controls (D12)', () => {
    renderBanner({ kind: 'awaiting_approval' });
    const alert = screen.getByRole('status');
    expect(alert).toHaveTextContent('A tool call in this reply needs your approval; choose Allow or Deny on the tool call to continue.');
    expect(alert).not.toHaveTextContent(/card/);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('offers Continue this conversation for a credential park', () => {
    const handlers = renderBanner({ kind: 'awaiting_grant' });
    expect(screen.getByRole('status')).toHaveTextContent('This conversation is waiting for you to sign in again.');
    fireEvent.click(screen.getByRole('button', { name: 'Continue this conversation' }));
    expect(handlers.onContinueGrant).toHaveBeenCalledTimes(1);
  });
});

describe('ChatErrorBanner — image admission refusals (#500 AC8)', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it.each<[ChatFailure, RegExp]>([
    [{ kind: 'image_refused', code: 'image_reference_invalid' }, /The message could not be sent\. The image reference is invalid\./],
    [{ kind: 'image_refused', code: 'image_unavailable' }, /The message could not be sent\. Image unavailable\./],
    [{ kind: 'image_refused', code: 'image_input_unavailable' }, /The message could not be sent\. Image input is unavailable: the vision model is not configured\. Text chat still works\./],
    [{ kind: 'image_service_unavailable' }, /Image unavailable: the image service is unavailable right now\. Your draft is still here; try sending again\./],
  ])('names the image reason and offers Try again for %o', (failure, message) => {
    const handlers = renderBanner(failure);
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(handlers.onRetry).toHaveBeenCalledTimes(1);
  });
});
