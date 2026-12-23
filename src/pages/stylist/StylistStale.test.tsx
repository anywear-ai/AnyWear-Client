// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn(), signOut: vi.fn() }));

import StylistConversationHarness from './stylistConversationTestHarness';
import { useChatStore } from '../../store/chatStore';
import { useAuthStore } from '../../store/authStore';

const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const RUN2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OTHER_RUN = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function assistant(id: string, text: string) {
  return { id, role: 'assistant', content: text };
}

const PRIOR = [
  {
    run_id: RUN1,
    message: { id: `user:${RUN1}:0`, role: 'user', content: 'First question' },
    occurrence_id: `user:${RUN1}:0`,
  },
  { run_id: RUN1, message: assistant(`history:${RUN1}:1`, 'First reply.') },
  {
    run_id: RUN2,
    message: { id: `user:${RUN2}:0`, role: 'user', content: 'Second question' },
    occurrence_id: `user:${RUN2}:0`,
  },
  { run_id: RUN2, message: assistant(`history:${RUN2}:1`, 'Second reply.') },
];

const REV6 = [
  ...PRIOR,
  { run_id: OTHER_RUN, message: assistant(`history:${OTHER_RUN}:1`, 'Other device reply.') },
];

function seed(durableRunId: string | null, turnId: string | null): void {
  useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId, turnId });
}

async function sendTurn(text: string): Promise<void> {
  const composer = await screen.findByRole('textbox', { name: 'Message input' });
  fireEvent.change(composer, { target: { value: text } });
  fireEvent.keyDown(composer, { key: 'Enter' });
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  useChatStore.setState({ thinkingVisible: true, threadId: null, durableRunId: null, turnId: null });
  useAuthStore.setState({ isAuthenticated: true, isSigningOut: false, logoutError: null });
  vi.mocked(fetchAuthSession).mockResolvedValue({
    tokens: { accessToken: { toString: () => 'access-token' } },
  } as never);
  vi.mocked(signOut).mockResolvedValue(undefined);
});

afterEach(() => cleanup());

describe('StylistPage — stale transcript handling (#528)', () => {
  it('409 revision_conflict clears the stale turn/revision, reloads canonical state and adopts the returned revision', async () => {
    seed(null, null);
    let revision = '5';
    const posts: Array<Record<string, any>> = [];
    let releaseSecond: ((response: Response) => void) | null = null;
    const secondPending = new Promise<Response>((resolve) => { releaseSecond = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (url.endsWith('/chat')) {
          const body = JSON.parse(String(init.body)) as Record<string, any>;
          posts.push(body);
          if (posts.length === 1) {
            revision = '6';
            return json({ error: 'revision_conflict', transcript_revision: '6' }, 409);
          }
          return secondPending;
        }
        throw new Error(`unexpected POST ${url}`);
      }
      if (url.endsWith('/chat/capabilities')) {
        return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      }
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          transcript_revision: revision,
          operations: { send: true, edit: true, retry: true },
          messages: revision === '6' ? REV6 : PRIOR,
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return new Response('', { status: 200 });
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN2, status: 'succeeded', terminal: true, last_seq: 5, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());

    await sendTurn('Stale send');
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.forwardedProps.runConfig.anywear.expectedRevision).toBe('5');
    const staleTurnId = posts[0]!.forwardedProps.turnId as string;

    // The 409 carries transcript_revision 6: the canonical projection is
    // re-read in full and adopted; the stale pointers are cleared.
    await waitFor(() => expect(screen.getByText('Other device reply.')).toBeInTheDocument());
    expect(screen.getByText('Second reply.')).toBeInTheDocument();
    expect(useChatStore.getState().durableRunId).toBeNull();
    expect(useChatStore.getState().turnId).toBeNull();

    await sendTurn('Next send');
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.forwardedProps.runConfig.anywear.expectedRevision).toBe('6');
    expect(posts[1]!.forwardedProps.turnId).not.toBe(staleTurnId);
    releaseSecond!(json({ error: 'revision_conflict', transcript_revision: '6' }, 409));
  });

  it('410 run_retired on reopen clears the dying pointer, reloads canonical history and never retries the stale read', async () => {
    seed(RUN2, 'turn-old');
    let runReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') throw new Error(`unexpected POST ${url}`);
      if (url.endsWith('/chat/capabilities')) {
        return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      }
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          transcript_revision: '7',
          operations: { send: true, edit: true, retry: true },
          messages: PRIOR,
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        runReads += 1;
        return json({ error: 'run_retired', transcript_revision: '7' }, 410);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);

    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());
    await waitFor(() => expect(useChatStore.getState().durableRunId).toBeNull());
    expect(useChatStore.getState().turnId).toBeNull();
    expect(screen.getByText('First question')).toBeInTheDocument();
    expect(screen.getByText('First reply.')).toBeInTheDocument();
    expect(screen.getByText('Second question')).toBeInTheDocument();

    const readsAfterRetire = runReads;
    await new Promise((resolve) => setTimeout(resolve, 40));
    // The stale 410 request is never retried.
    expect(runReads).toBe(readsAfterRetire);
    expect(screen.getByText('Second reply.')).toBeInTheDocument();
  });
});
