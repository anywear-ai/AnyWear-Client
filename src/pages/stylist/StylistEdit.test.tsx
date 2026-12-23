// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn(), signOut: vi.fn() }));

import StylistConversationHarness from './stylistConversationTestHarness';
import { lastStylistRuntime } from './stylistRuntimeTestHook';
import { useChatStore } from '../../store/chatStore';
import { useAuthStore } from '../../store/authStore';
import { clearChatImageUrlCache } from '../../lib/chat/image-url-cache';

const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';
const EDIT_RUN = '33333333-3333-4333-8333-333333333333';
const IMAGE_ID = '44444444-4444-4444-8444-444444444444';
const DISPLAY = 'https://cdn.anywear.test/display.webp';
const ORIGINAL = 'Original coat prompt';
const EDITED = 'Edited coat prompt';

const encoder = new TextEncoder();

function event(seq: number, body: Record<string, unknown>): Record<string, unknown> {
  return { ...body, metadata: { anywear: { seq } } };
}

function sse(events: readonly Record<string, unknown>[]): Response {
  return new Response(new ReadableStream({
    start(controller) {
      for (const payload of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function assistant(id: string, text: string) {
  return { id, role: 'assistant', content: text };
}

function imagePart() {
  return {
    type: 'image',
    source: { type: 'url', value: `anywear-image:${IMAGE_ID}`, mimeType: 'image/jpeg' },
    metadata: { anywear: { imageId: IMAGE_ID } },
  };
}

const PRIOR_ENTRIES = [
  {
    run_id: '00000000-0000-4000-8000-000000000000',
    message: { id: 'user:00000000-0000-4000-8000-000000000000:0', role: 'user', content: 'First text question' },
    occurrence_id: 'user:00000000-0000-4000-8000-000000000000:0',
  },
  {
    run_id: '00000000-0000-4000-8000-000000000000',
    message: assistant('history:00000000-0000-4000-8000-000000000000:1', 'First answer.'),
  },
  {
    run_id: RUN,
    message: { id: 'custom-user-1', role: 'user', content: [{ type: 'text', text: ORIGINAL }, imagePart()] },
    occurrence_id: `user:${RUN}:0`,
  },
  { run_id: RUN, message: assistant(`history:${RUN}:1`, 'Original reply.') },
];

const EDITED_ENTRIES = [
  PRIOR_ENTRIES[0],
  PRIOR_ENTRIES[1],
  {
    run_id: EDIT_RUN,
    message: { id: 'custom-edited-user', role: 'user', content: [{ type: 'text', text: EDITED }, imagePart()] },
    occurrence_id: `user:${EDIT_RUN}:0`,
  },
  { run_id: EDIT_RUN, message: assistant(`history:${EDIT_RUN}:1`, 'Edited reply.') },
];

function editStream(): Response {
  return sse([
    event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${EDIT_RUN}#1` }),
    event(2, { type: 'TEXT_MESSAGE_START', messageId: 'edited-message', role: 'assistant' }),
    event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'edited-message', delta: 'Edited reply.' }),
    event(4, { type: 'TEXT_MESSAGE_END', messageId: 'edited-message' }),
    event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${EDIT_RUN}#1`, outcome: { type: 'success' } }),
  ]);
}

interface EditCtx {
  readonly getChatPosts: () => Array<Record<string, any>>;
  readonly accepted: () => boolean;
}

/**
 * One seeded conversation with an image-bearing user occurrence. The canonical
 * GET switches to the post-Edit projection once the admission POST arrives.
 */
function installEditFetch(options: {
  readonly chatReply?: (body: Record<string, any>) => Response | Promise<Response>;
  readonly canonicalAfterAdmission?: () => readonly unknown[];
  /** Whether an accepted POST changes the canonical projection (default true). */
  readonly acceptedOnPost?: boolean;
  /** Terminal run status the journal/status reads report (default succeeded). */
  readonly runStatus?: string;
  /** A refused Edit: the POST is 409 `edit_target_retired` and canonical GET shows this newer revision. */
  readonly refusedEdit?: { readonly revision: string; readonly messages: () => readonly unknown[] };
} = {}): EditCtx {
  let accepted = false;
  let refused = false;
  const posts: Array<Record<string, any>> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') {
      if (url.endsWith('/images/urls')) {
        return json({
          items: [{ imageId: IMAGE_ID, status: 'ok', urls: { original: DISPLAY, display: DISPLAY } }],
        });
      }
      if (url.endsWith('/chat')) {
        const body = JSON.parse(String(init.body)) as Record<string, any>;
        posts.push(body);
        if (options.refusedEdit !== undefined) {
          refused = true;
          return json({ error: 'edit_target_retired', transcript_revision: options.refusedEdit.revision }, 409);
        }
        if (options.acceptedOnPost !== false) accepted = true;
        return options.chatReply?.(body) ?? editStream();
      }
      throw new Error(`unexpected POST ${url}`);
    }
    if (url.endsWith('/chat/capabilities')) {
      return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
    }
    if (url.includes('/chat/threads/')) {
      return json({
        thread_id: THREAD,
        transcript_revision: refused
          ? options.refusedEdit!.revision
          : accepted ? '4' : '3',
        operations: { send: true, edit: true, retry: true },
        messages: refused
          ? options.refusedEdit!.messages()
          : accepted
            ? (options.canonicalAfterAdmission?.() ?? EDITED_ENTRIES)
            : PRIOR_ENTRIES,
        next_cursor: null,
      });
    }
    if (url.includes('/chat/runs/')) {
      if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
      return json({
        replacement: { version: 1, kind: 'ordinary', target: null },
        run_id: EDIT_RUN,
        status: options.runStatus ?? 'succeeded',
        terminal: true,
        last_seq: 5,
        events: [],
      });
    }
    if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
    throw new Error(`unexpected GET ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { getChatPosts: () => posts, accepted: () => accepted };
}

function seedWithHistory(): void {
  clearChatImageUrlCache();
  useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
}

async function openEditComposer(): Promise<HTMLTextAreaElement> {
  await waitFor(() => expect(screen.getByText(ORIGINAL)).toBeInTheDocument());
  // Desktop keeps the official hover reveal (`autohide="not-last"`); phone
  // uses `autohide="never"`, so an earlier-user Edit stays visible there.
  const userRoot = screen.getByText(ORIGINAL).closest('[data-slot="aui_user-message-root"]');
  expect(userRoot).not.toBeNull();
  fireEvent.mouseEnter(userRoot!);
  const editButton = await screen.findByRole('button', { name: 'Edit' });
  fireEvent.click(editButton);
  return await screen.findByRole('textbox', { name: 'Edit message' }) as HTMLTextAreaElement;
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

afterEach(() => {
  cleanup();
});

describe('StylistPage — destructive Edit (#528)', () => {
  it('opens the official dialog with the exact destructive copy and Cancel sends no POST', async () => {
    seedWithHistory();
    const context = installEditFetch();
    render(<StylistConversationHarness />);

    const input = await openEditComposer();
    fireEvent.change(input, { target: { value: EDITED } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));

    expect(await screen.findByText('Replace this message?')).toBeInTheDocument();
    expect(screen.getByText('Editing replaces this message and everything after it. This cannot be undone.')).toBeInTheDocument();
    expect(screen.getByText('Actions that already completed are not undone.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Replace message' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByText('Replace this message?')).toBeNull());
    expect(context.getChatPosts()).toHaveLength(0);
    // The message is still in the official edit composer; leave it without
    // sending and the canonical transcript is unchanged.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByText(ORIGINAL)).toBeInTheDocument());
    expect(screen.getByText(ORIGINAL)).toBeInTheDocument();
    expect(screen.getByText('Original reply.')).toBeInTheDocument();
    expect(screen.queryByText(EDITED)).toBeNull();
  });

  it('Escape dismisses the dialog without sending anything', async () => {
    seedWithHistory();
    const context = installEditFetch();
    render(<StylistConversationHarness />);

    const input = await openEditComposer();
    fireEvent.change(input, { target: { value: EDITED } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.keyDown(dialog, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByText('Replace this message?')).toBeNull());
    expect(context.getChatPosts()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByText(ORIGINAL)).toBeInTheDocument());
    expect(screen.getByText(ORIGINAL)).toBeInTheDocument();
    expect(screen.getByText('Original reply.')).toBeInTheDocument();
  });

  it('Enter in the Edit composer opens the destructive confirmation and never reaches the official append-sibling send', async () => {
    seedWithHistory();
    const context = installEditFetch();
    render(<StylistConversationHarness />);

    const messageIds = (): string[] => {
      const runtime = lastStylistRuntime();
      expect(runtime).not.toBeNull();
      return (runtime!.thread.export() as {
        readonly messages: ReadonlyArray<{ readonly message: { readonly id: string } }>;
      }).messages.map((node) => node.message.id);
    };
    const input = await openEditComposer();
    const before = messageIds();
    expect(before).toHaveLength(4);
    expect(new Set(before).size).toBe(before.length);
    fireEvent.change(input, { target: { value: EDITED } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(await screen.findByText('Replace this message?')).toBeInTheDocument();
    expect(screen.getByText(
      'Editing replaces this message and everything after it. This cannot be undone.',
    )).toBeInTheDocument();
    // Enter neither sends a POST nor appends a second occurrence/sibling.
    expect(context.getChatPosts()).toHaveLength(0);
    expect(messageIds()).toEqual(before);
    expect(await screen.findByRole('textbox', { name: 'Edit message', hidden: true })).toHaveValue(EDITED);

    // Escape closes the confirmation without sending or appending anything.
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('Replace this message?')).toBeNull());
    expect(context.getChatPosts()).toHaveLength(0);
    expect(messageIds()).toEqual(before);

    // The same Enter opens the confirmation again; Confirm still sends the
    // editTarget admission, never the official append-sibling edit.
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Edit message' }), { key: 'Enter' });
    await screen.findByText('Replace this message?');
    fireEvent.click(screen.getByRole('button', { name: 'Replace message' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    const body = context.getChatPosts()[0]!;
    expect(body.forwardedProps.runConfig.anywear.editTarget)
      .toEqual({ version: 1, targetUserId: `user:${RUN}:0` });
    expect(body.forwardedProps.runConfig.anywear.expectedRevision).toBe('3');
    await waitFor(() => expect(screen.getByText('Edited reply.')).toBeInTheDocument());
    expect(screen.queryByText(ORIGINAL)).toBeNull();
    expect(screen.queryByText('Original reply.')).toBeNull();
  });

  it('replaces an image-bearing prompt with text + its original authorized image refs, then shows the edited occurrence once', async () => {
    seedWithHistory();
    const context = installEditFetch();
    render(<StylistConversationHarness />);

    const input = await openEditComposer();
    fireEvent.change(input, { target: { value: EDITED } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await screen.findByText('Replace this message?');
    fireEvent.click(screen.getByRole('button', { name: 'Replace message' }));

    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    const body = context.getChatPosts()[0]!;
    const anywear = body.forwardedProps.runConfig.anywear as Record<string, unknown>;
    expect(anywear.editTarget).toEqual({ version: 1, targetUserId: `user:${RUN}:0` });
    expect(anywear.expectedRevision).toBe('3');
    expect(anywear.reloadTarget).toBeUndefined();
    expect(typeof body.forwardedProps.turnId).toBe('string');
    expect(body.forwardedProps.turnId.length).toBeGreaterThan(0);

    // The POST carries the canonical prefix plus exactly one edited user turn;
    // it is not an append of a sibling branch.
    const messages = body.messages as Array<{ id?: string; role?: string; content?: unknown }>;
    expect(messages).toHaveLength(3);
    expect(messages[0]).toMatchObject({ role: 'user', content: 'First text question' });
    expect(messages[1]).toMatchObject({ role: 'assistant', content: 'First answer.' });
    const edited = messages[2]!;
    expect(edited.role).toBe('user');
    const parts = edited.content as Array<{ type?: string; text?: string; source?: { value?: string }; metadata?: { anywear?: { imageId?: string } } }>;
    expect(parts[0]).toEqual({ type: 'text', text: EDITED });
    const image = parts.find((part) => part.type === 'image');
    expect(image?.source).toEqual({
      type: 'url',
      value: `anywear-image:${IMAGE_ID}`,
      mimeType: 'image/jpeg',
    });
    expect(image?.metadata?.anywear?.imageId).toBe(IMAGE_ID);

    // After server acceptance the canonical projection is shown: edited text
    // with the same image association, old version/reply gone, exactly once.
    await waitFor(() => expect(screen.getByText(EDITED)).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('Edited reply.')).toBeInTheDocument());
    expect(screen.queryByText(ORIGINAL)).toBeNull();
    expect(screen.queryByText('Original reply.')).toBeNull();
    expect(screen.getAllByText(EDITED)).toHaveLength(1);
    // The unchanged prefix user message plus the edited occurrence, once each.
    expect(document.querySelectorAll('[data-slot="aui_user-message-root"]')).toHaveLength(2);
    expect(screen.getByRole('button', { name: /Preview/ })).toBeInTheDocument();

    // Reload agrees: the same edited transcript, never the old prompt/suffix.
    cleanup();
    clearChatImageUrlCache();
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText(EDITED)).toBeInTheDocument());
    expect(screen.getByText('Edited reply.')).toBeInTheDocument();
    expect(screen.queryByText(ORIGINAL)).toBeNull();
    expect(screen.queryByText('Original reply.')).toBeNull();
    expect(document.querySelectorAll('[data-slot="aui_user-message-root"]')).toHaveLength(2);
    expect(context.getChatPosts()).toHaveLength(1);
  });

  it('cannot be dismissed while the Edit admission is submitting', async () => {
    seedWithHistory();
    let release: ((response: Response) => void) | null = null;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    const context = installEditFetch({ chatReply: () => pending });
    render(<StylistConversationHarness />);

    const input = await openEditComposer();
    fireEvent.change(input, { target: { value: EDITED } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await screen.findByText('Replace this message?');
    fireEvent.click(screen.getByRole('button', { name: 'Replace message' }));

    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    const dialog = screen.getByRole('dialog');
    expect(screen.getByText('Replace this message?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Replace message' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText('Replace this message?')).toBeInTheDocument();

    release!(editStream());
    await waitFor(() => expect(screen.queryByText('Replace this message?')).toBeNull());
    await waitFor(() => expect(screen.getByText('Edited reply.')).toBeInTheDocument());
  });

  it('keeps the old transcript, draft and error when the Edit is refused before admission (422)', async () => {
    seedWithHistory();
    const context = installEditFetch({
      chatReply: () => json({ error: 'invalid_request' }, 422),
      acceptedOnPost: false,
    });
    render(<StylistConversationHarness />);

    const input = await openEditComposer();
    fireEvent.change(input, { target: { value: EDITED } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await screen.findByText('Replace this message?');
    fireEvent.click(screen.getByRole('button', { name: 'Replace message' }));

    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    await screen.findByText('The message could not be replaced.', { exact: true });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // While the modal dialog is open the background is aria-hidden; the draft
    // still sits in the official edit composer.
    const draft = screen.getByRole('textbox', { name: 'Edit message', hidden: true }) as HTMLTextAreaElement;
    expect(draft.value).toBe(EDITED);
    expect(document.body.textContent).toContain('Original reply.');
    expect(document.body.textContent).toContain('First answer.');
    expect(screen.queryByText('Edited reply.')).toBeNull();
    expect(context.accepted()).toBe(false);
  });

  it('409 edit_target_retired clears the stale edit state and reloads the newer canonical transcript without a cut', async () => {
    seedWithHistory();
    const OTHER_RUN = '55555555-5555-4555-8555-555555555555';
    const REV5 = [
      ...PRIOR_ENTRIES,
      { run_id: OTHER_RUN, message: assistant(`history:${OTHER_RUN}:1`, 'Other device reply.') },
    ];
    const context = installEditFetch({
      refusedEdit: { revision: '5', messages: () => REV5 },
    });
    render(<StylistConversationHarness />);

    const input = await openEditComposer();
    fireEvent.change(input, { target: { value: EDITED } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await screen.findByText('Replace this message?');
    fireEvent.click(screen.getByRole('button', { name: 'Replace message' }));

    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    const body = context.getChatPosts()[0]!;
    expect((body.forwardedProps.runConfig.anywear as Record<string, unknown>).editTarget)
      .toEqual({ version: 1, targetUserId: `user:${RUN}:0` });
    expect((body.forwardedProps.runConfig.anywear as Record<string, unknown>).expectedRevision).toBe('3');

    // The stale target is refused: the dialog stays with the refusal over the
    // draft, the stale pointers are dropped and the new canonical revision is
    // read in full. The unaccepted Edit never cut the old suffix locally.
    await waitFor(() => expect(screen.getByText(
      'This conversation changed. Review the latest message and try again.',
    )).toBeInTheDocument());
    await waitFor(() => expect(document.body.textContent).toContain('Other device reply.'));
    // The unaccepted Edit kept the old suffix; only the draft (still in the
    // official edit composer) holds the edited text.
    expect(document.body.textContent).toContain('Original reply.');
    expect(document.body.textContent).not.toContain('Edited reply.');
    expect(screen.getByRole('textbox', { name: 'Edit message', hidden: true })).toHaveValue(EDITED);
    expect(useChatStore.getState().durableRunId).toBeNull();
    expect(useChatStore.getState().turnId).toBeNull();
    expect(context.getChatPosts()).toHaveLength(1);
    expect(context.accepted()).toBe(false);
  });

  it('keeps the cut after a post-admission reply failure and never restores the old suffix', async () => {
    seedWithHistory();
    const context = installEditFetch({
      chatReply: () => sse([
        event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${EDIT_RUN}#1` }),
        event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
        event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Partial edit reply.' }),
        event(4, { type: 'RUN_ERROR', message: 'The stylist failed.', code: 'model_error' }),
      ]),
      runStatus: 'failed',
      canonicalAfterAdmission: () => [
        PRIOR_ENTRIES[0],
        PRIOR_ENTRIES[1],
        {
          run_id: EDIT_RUN,
          message: { id: 'custom-edited-user', role: 'user', content: [{ type: 'text', text: EDITED }, imagePart()] },
          occurrence_id: `user:${EDIT_RUN}:0`,
        },
      ],
    });
    render(<StylistConversationHarness />);

    const input = await openEditComposer();
    fireEvent.change(input, { target: { value: EDITED } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await screen.findByText('Replace this message?');
    fireEvent.click(screen.getByRole('button', { name: 'Replace message' }));

    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    await waitFor(() => expect(screen.getByText(EDITED)).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('The reply failed.')).toBeInTheDocument());
    expect(screen.queryByText('Replace this message?')).toBeNull();
    expect(screen.queryByText('Partial edit reply.')).toBeNull();
    expect(screen.queryByText(ORIGINAL)).toBeNull();
    expect(screen.queryByText('Original reply.')).toBeNull();
    expect(screen.getAllByText(EDITED)).toHaveLength(1);
    expect(document.querySelectorAll('[data-slot="aui_user-message-root"]')).toHaveLength(2);

    cleanup();
    clearChatImageUrlCache();
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText(EDITED)).toBeInTheDocument());
    expect(screen.queryByText(ORIGINAL)).toBeNull();
    expect(screen.queryByText('Original reply.')).toBeNull();
    expect(context.getChatPosts()).toHaveLength(1);
  });

  it('edits an earlier prompt after reload: the request has only the edited turn and the old suffix never returns', async () => {
    seedWithHistory();
    const EDITED_FIRST = 'Edited first question';
    const context = installEditFetch({
      canonicalAfterAdmission: () => [
        {
          run_id: EDIT_RUN,
          message: { id: `user:${EDIT_RUN}:0`, role: 'user', content: EDITED_FIRST },
          occurrence_id: `user:${EDIT_RUN}:0`,
        },
        { run_id: EDIT_RUN, message: assistant(`history:${EDIT_RUN}:1`, 'Edited reply.') },
      ],
    });
    const view = render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('First text question')).toBeInTheDocument());
    view.unmount();
    clearChatImageUrlCache();
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('First text question')).toBeInTheDocument());
    expect(screen.getByText('Original coat prompt')).toBeInTheDocument();

    const firstRoot = screen.getByText('First text question').closest('[data-slot="aui_user-message-root"]')!;
    fireEvent.mouseEnter(firstRoot);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const input = await screen.findByRole('textbox', { name: 'Edit message' });
    fireEvent.change(input, { target: { value: EDITED_FIRST } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await screen.findByText('Replace this message?');
    fireEvent.click(screen.getByRole('button', { name: 'Replace message' }));

    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    const body = context.getChatPosts()[0]!;
    const anywear = body.forwardedProps.runConfig.anywear;
    expect(anywear.editTarget).toEqual({
      version: 1,
      targetUserId: 'user:00000000-0000-4000-8000-000000000000:0',
    });
    expect(anywear.expectedRevision).toBe('3');
    expect(anywear.reloadTarget).toBeUndefined();
    const messages = body.messages as Array<{ role?: string; content?: unknown }>;
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ role: 'user', content: EDITED_FIRST });

    await waitFor(() => expect(screen.getByText(EDITED_FIRST)).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('Edited reply.')).toBeInTheDocument());
    expect(screen.queryByText('First text question')).toBeNull();
    expect(screen.queryByText('First answer.')).toBeNull();
    expect(screen.queryByText('Original coat prompt')).toBeNull();
    expect(screen.queryByText('Original reply.')).toBeNull();
    expect(screen.getAllByText(EDITED_FIRST)).toHaveLength(1);

    cleanup();
    clearChatImageUrlCache();
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText(EDITED_FIRST)).toBeInTheDocument());
    expect(screen.queryByText('Original reply.')).toBeNull();
    expect(context.getChatPosts()).toHaveLength(1);
  });
});
