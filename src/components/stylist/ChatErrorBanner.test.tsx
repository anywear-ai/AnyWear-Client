// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import ChatErrorBanner from './ChatErrorBanner';
import type { ChatFailure } from '../../lib/chat/failure';

function renderBanner(failure: ChatFailure) {
  const handlers = { onRetry: vi.fn(), onReconnect: vi.fn() };
  render(<ChatErrorBanner failure={failure} {...handlers} />);
  return handlers;
}

describe('ChatErrorBanner — official Alert + Button', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('renders nothing for none', () => {
    const { container } = render(
      <ChatErrorBanner failure={{ kind: 'none' }} onRetry={() => {}} onReconnect={() => {}} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('states an idempotency conflict and an active-reply refusal without an action', () => {
    renderBanner({ kind: 'idempotency_conflict' });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'This message conflicts with an earlier attempt. Send it again to start a new action.',
    );
    cleanup();
    renderBanner({ kind: 'reply_active' });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'A reply is still in progress. Stop it or wait for it to finish, then send again.',
    );
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it.each<[ChatFailure, string]>([
    [{ kind: 'refusal', minimum: 26, received: 25 }, 'It requires version 26; this build is 25.'],
    [{ kind: 'unauthorized' }, 'Your session ended. Sign in again.'],
    [{ kind: 'unavailable' }, 'The stylist is not available right now.'],
    [{ kind: 'invalid' }, 'The message could not be sent.'],
    [{ kind: 'failed' }, 'The reply failed.'],
    [{ kind: 'disconnected' }, 'Connection lost.'],
    [{ kind: 'image_service_unavailable' }, 'the image service is unavailable'],
    [{ kind: 'image_refused', code: 'image_unavailable' }, 'Image unavailable.'],
  ])('states %j', (failure, text) => {
    renderBanner(failure);
    expect(screen.getByRole('alert')).toHaveTextContent(text);
  });

  it('routes Try again to onRetry and Reconnect to onReconnect', () => {
    const first = renderBanner({ kind: 'unavailable' });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(first.onRetry).toHaveBeenCalledTimes(1);
    cleanup();
    const second = renderBanner({ kind: 'disconnected' });
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(second.onReconnect).toHaveBeenCalledTimes(1);
  });

  it('omits actions the retired runtime approval/grant flow used to offer', () => {
    renderBanner({ kind: 'unauthorized' });
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryByText('Continue this conversation')).toBeNull();
    expect(screen.queryByText(/Continue this conversation/)).toBeNull();
  });
});
