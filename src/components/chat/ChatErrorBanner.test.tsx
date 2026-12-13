// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import ChatErrorBanner from './ChatErrorBanner';
import type { ChatFailure } from '../../lib/chat/failure';

afterEach(cleanup);

function renderBanner(failure: ChatFailure) {
  const onRetry = vi.fn();
  const onReconnect = vi.fn();
  const onReattach = vi.fn();
  const onContinueGrant = vi.fn();
  const view = render(
    <ChatErrorBanner
      failure={failure}
      onReattach={onReattach}
      onRetry={onRetry}
      onReconnect={onReconnect}
      onContinueGrant={onContinueGrant}
    />,
  );
  return { view, onRetry, onReconnect, onReattach, onContinueGrant };
}

describe('ChatErrorBanner', () => {
  it('renders nothing when nothing failed', () => {
    const { view } = renderBanner({ kind: 'none' });
    expect(view.container).toBeEmptyDOMElement();
  });

  it('offers Reattach for the run a 409 named', () => {
    const { onReattach } = renderBanner({ kind: 'conflict', runId: 'run-2' });

    expect(screen.getByRole('status')).toHaveTextContent(
      'Another reply is already running in this conversation.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reattach' }));
    expect(onReattach).toHaveBeenCalledTimes(1);
  });

  it('states the client-version refusal with both versions and offers no action', () => {
    renderBanner({ kind: 'refusal', minimum: 21, received: 20 });

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('This version of the app can no longer use the stylist.');
    expect(alert).toHaveTextContent('It requires version 21; this build is 20.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('states the approval park and offers no second control', () => {
    renderBanner({ kind: 'awaiting_approval' });

    // The interrupt card owns `Approve` and `Deny`, so the banner only states
    // what the run is waiting for. This is the #446 rule: no banner action.
    expect(screen.getByRole('status')).toHaveTextContent(
      'A tool call in this reply needs your approval; press Approve or Deny on the card to continue.',
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers the grant continuation for a credential park', () => {
    const { onContinueGrant } = renderBanner({ kind: 'awaiting_grant' });

    expect(screen.getByRole('status')).toHaveTextContent(
      'This conversation is waiting for you to sign in again.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Continue this conversation' }));
    expect(onContinueGrant).toHaveBeenCalledTimes(1);
  });

  it('offers Reconnect for a dropped stream and Retry for a failed reply', () => {
    const reconnect = renderBanner({ kind: 'disconnected' });
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(reconnect.onReconnect).toHaveBeenCalledTimes(1);
    cleanup();

    const retry = renderBanner({ kind: 'failed' });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retry.onRetry).toHaveBeenCalledTimes(1);
  });
});
