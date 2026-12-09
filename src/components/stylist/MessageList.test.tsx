// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import MessageList from './MessageList';
import type { ChatMessage } from '../../hooks/useAgentChat';

/** One finished assistant message, as the fold's snapshot would present it. */
function assistant(text: string): ChatMessage {
  return {
    role: 'assistant',
    id: 'run-1',
    parts: [{ kind: 'text', id: 'run-1:0', text, open: false }],
    degraded: false,
    partial: false,
    status: 'succeeded',
    metadata: { runId: 'run-1' },
    errorText: null,
  };
}

const USER: ChatMessage = { role: 'user', id: 'request-1', text: 'a rainy date' };

function renderList(messages: ChatMessage[], streaming = false) {
  return render(
    <MessageList
      messages={messages}
      streaming={streaming}
      thinkingVisible
      approvalOutcomes={{}}
      approvalInFlight={[]}
      onApprove={() => undefined}
      onReload={() => undefined}
      onPickExample={() => undefined}
    />,
  );
}

/** The scroll container, with a layout jsdom does not compute. */
function scrollerOf(container: HTMLElement): HTMLElement {
  const scroller = container.firstElementChild as HTMLElement;
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1_000 });
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 400 });
  Object.defineProperty(scroller, 'scrollTop', { configurable: true, writable: true, value: 600 });
  return scroller;
}

beforeEach(() => {
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(cleanup);

describe('MessageList', () => {
  it('follows new content while the view is at the bottom', () => {
    const { container, rerender } = renderList([USER, assistant('one')]);
    const scroller = scrollerOf(container);

    rerender(
      <MessageList
        messages={[USER, assistant('one two')]}
        streaming
        thinkingVisible
        approvalOutcomes={{}}
        approvalInFlight={[]}
        onApprove={() => undefined}
        onReload={() => undefined}
        onPickExample={() => undefined}
      />,
    );

    // At the bottom (scrollTop 600 of 1000, viewport 400) the list keeps following.
    fireEvent.scroll(scroller);
    expect(vi.mocked(Element.prototype.scrollIntoView)).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '↓ New messages' })).toBeNull();
  });

  it('pauses the follow when the person scrolls up and resumes on ↓ New messages', async () => {
    const { container, rerender } = renderList([USER, assistant('one')], true);
    const scroller = scrollerOf(container);
    const scrollIntoView = vi.mocked(Element.prototype.scrollIntoView);

    // Scrolled up: 300px of unseen content below the viewport.
    scroller.scrollTop = 300;
    fireEvent.scroll(scroller);

    // A scroll event is a continuous event, so React may flush its state update
    // after the event returns; the appearance is awaited rather than assumed.
    const control = await screen.findByRole('button', { name: '↓ New messages' });

    // New content arrives while paused: the view does not move.
    scrollIntoView.mockClear();
    rerender(
      <MessageList
        messages={[USER, assistant('one two')]}
        streaming
        thinkingVisible
        approvalOutcomes={{}}
        approvalInFlight={[]}
        onApprove={() => undefined}
        onReload={() => undefined}
        onPickExample={() => undefined}
      />,
    );
    expect(scrollIntoView).not.toHaveBeenCalled();

    // Pressing it returns to the bottom and resumes the follow.
    fireEvent.click(control);
    expect(scrollIntoView).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('button', { name: '↓ New messages' })).toBeNull());
    expect(control.className).toContain('focus-visible:ring-2');
  });
});
