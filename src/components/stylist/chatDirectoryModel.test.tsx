// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('aws-amplify/auth', () => ({
  fetchAuthSession: vi.fn(async () => ({ tokens: { accessToken: { toString: () => 'token' } } })),
}));

import ChatDirectory from './ChatDirectory';
import {
  cleanupStateLabel,
  conversationRowLabel,
  runStatusLabel,
  threadStatusLabel,
} from './chatDirectoryModel';
import type { ChatThreadSummary } from '../../lib/chat/chat-session-api';
import { useChatLayerStore } from '../../store/chatLayerStore';
import { useChatSessionStore } from '../../store/chatSessionStore';

let threadSequence = 0;
function thread(status: string | null): ChatThreadSummary {
  threadSequence += 1;
  return {
    thread_id: `11111111-1111-4111-8111-${String(threadSequence).padStart(12, '0')}`,
    title: `Chat ${threadSequence}`,
    title_source: 'auto',
    title_version: 1,
    created_at: '2026-12-22T10:00:00.000Z',
    last_activity_at: '2026-12-22T11:00:00.000Z',
    default_head_id: null,
    latest_reply: status === null ? null : {
      assistant_message_id: '33333333-3333-4333-8333-333333333333',
      status,
      terminal: ['complete', 'failed', 'cancelled', 'expired'].includes(status),
    },
  };
}

function renderDirectory(props: Partial<Parameters<typeof ChatDirectory>[0]> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const handlers = {
    onRetryList: vi.fn(),
    onRefresh: vi.fn(),
    onShowMore: vi.fn(),
    onNewChat: vi.fn(),
    onSelectThread: vi.fn(),
    onBackToChat: vi.fn(),
    onThreadMissing: vi.fn(),
    onThreadDeleted: vi.fn(),
  };
  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <ChatDirectory
        variant="column"
        subjectKey="anywear-chat:v5:issuer:subject"
        threads={[]}
        listLoading={false}
        listError={false}
        hasNextPage={false}
        loadingMore={false}
        loadMoreError={false}
        {...handlers}
        {...props}
      />
    </QueryClientProvider>,
  );
  return { rendered, handlers };
}

beforeEach(() => {
  vi.clearAllMocks();
  useChatLayerStore.getState().reset();
  useChatSessionStore.getState().resetInMemory();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('#554 conversation-list labels', () => {
  it('maps the Agent latest_reply label vocabulary and retires awaiting_grant', () => {
    expect(runStatusLabel('pending')).toBe('Working');
    expect(runStatusLabel('running')).toBe('Working');
    expect(runStatusLabel('failed')).toBe('The last reply failed');
    expect(runStatusLabel('expired')).toBe('The last reply failed');
    expect(runStatusLabel('cancelled')).toBe('Stopped');
    expect(runStatusLabel('complete')).toBeNull();
    expect(runStatusLabel('awaiting_grant')).toBeNull();
    expect(runStatusLabel('waiting_approval')).toBeNull();
    expect(threadStatusLabel(thread('running'))).toBe('Working');
    expect(threadStatusLabel(thread(null))).toBeNull();
  });

  it('derives every row label only from Agent ThreadSummary.latest_reply and never asserts a Service Waiting state', () => {
    expect(conversationRowLabel(thread('complete'))).toBeNull();
    expect(conversationRowLabel(thread('running'))).toBe('Working');
    expect(conversationRowLabel(thread('failed'))).toBe('The last reply failed');
    expect(conversationRowLabel(thread('cancelled'))).toBe('Stopped');
    expect(conversationRowLabel(thread(null))).toBeNull();
    for (const status of [null, 'pending', 'running', 'complete', 'failed', 'cancelled', 'expired']) {
      expect(conversationRowLabel(thread(status))).not.toBe('Waiting for your approval');
    }
  });

  it('renders only latest_reply labels in the directory with no Service approval-status alert or Waiting badge', async () => {
    const completed = thread('complete');
    const working = thread('running');
    renderDirectory({ threads: [completed, working] });
    expect(await screen.findByText(completed.title)).toBeInTheDocument();
    expect(screen.getByText('Working')).toBeInTheDocument();
    expect(screen.queryByText('Waiting for your approval')).toBeNull();
    expect(document.querySelector('[data-slot="chat-open-summary-error"]')).toBeNull();
  });
});

describe('#517 non-restorable cleanup footer', () => {
  it('labels pending / scheduled / failed and retries only a failed retryable receipt', async () => {
    expect(cleanupStateLabel('pending_cleanup', null)).toBe('Cleanup pending');
    expect(cleanupStateLabel('pending_cleanup', '2099-01-01T00:00:00.000Z')).toBe('Cleanup scheduled');
    expect(cleanupStateLabel('pending_cleanup', '2000-01-01T00:00:00.000Z')).toBe('Cleanup pending');
    expect(cleanupStateLabel('failed', null)).toBe('Cleanup failed');
    expect(cleanupStateLabel('waiting_retention', null)).toBe('Cleanup pending');
  });

  it('reads GET /chat/deletions, shows unresolved receipts with no restore/open and a single Retry cleanup', async () => {
    const pending = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const scheduled = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const failed = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({
          deletion: {
            thread_id: url.split('/')[6],
            deleted_at: '2026-12-22T10:00:00.000Z',
            cleanup: { state: 'pending_cleanup', retryable: false, next_retry_at: '2026-12-22T12:00:00.000Z' },
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        deletions: [
          { thread_id: pending, deleted_at: '2026-12-22T10:00:00.000Z', cleanup: { state: 'pending_cleanup', retryable: false, next_retry_at: null } },
          { thread_id: scheduled, deleted_at: '2026-12-22T10:00:00.000Z', cleanup: { state: 'pending_cleanup', retryable: false, next_retry_at: '2099-01-01T00:00:00.000Z' } },
          { thread_id: failed, deleted_at: '2026-12-22T10:00:00.000Z', cleanup: { state: 'failed', retryable: true, next_retry_at: '2026-12-22T12:00:00.000Z' } },
        ],
        next_cursor: null,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));

    useChatLayerStore.setState({ cleanupOpen: true });
    renderDirectory({ threads: [thread('complete')] });

    expect(await screen.findByText('Cleanup pending')).toBeInTheDocument();
    expect(screen.getByText('Cleanup scheduled')).toBeInTheDocument();
    expect(screen.getByText('Cleanup failed')).toBeInTheDocument();
    expect(screen.getAllByText('Deleted chat')).toHaveLength(3);
    expect(screen.getAllByRole('button', { name: 'Retry cleanup' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /restore|open/i })).toBeNull();
    expect(screen.queryByText(/Restore/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry cleanup' }));
    await waitFor(() => expect(urls.some((url) => url.endsWith(`/chat/deletions/${failed}/retry`))).toBe(true));
    expect(urls.every((url) => !url.includes('/chat/threads'))).toBe(true);
    expect(urls[0]).toContain('/chat/deletions?limit=50');
  });
});
