// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import { useChatLayerStore } from './chatLayerStore';
import { useChatSessionStore } from './chatSessionStore';
import { resetChatSessionState } from '../lib/chat/chat-session-reset';

const SUBJECT = 'anywear-chat:v5:issuer:subject';
const OTHER_SUBJECT = 'anywear-chat:v5:issuer:other';
const DRAFT = '22222222-2222-4222-8222-222222222222';
const OTHER_THREAD = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
  localStorage.clear();
  useChatLayerStore.getState().reset();
  useChatSessionStore.getState().resetInMemory();
  useChatSessionStore.getState().activateSubject(SUBJECT);
});

describe('active draft conversation identity across reload', () => {
  it('persists the minted draft UUID and rehydrates the same selection without any message text', () => {
    useChatLayerStore.getState().selectDraft();
    const draftId = useChatLayerStore.getState().draftThreadId;
    expect(draftId).toMatch(/^[0-9a-f-]{36}$/);
    expect(useChatSessionStore.getState().draftThreadId).toBe(draftId);
    expect(localStorage.getItem(SUBJECT)).toContain(draftId as string);
    expect(localStorage.getItem(SUBJECT)).not.toContain('composer text');

    // Simulate reload: both in-memory stores disappear; only per-subject storage remains.
    useChatLayerStore.getState().reset();
    useChatSessionStore.getState().resetInMemory();
    expect(useChatLayerStore.getState().selection).toBeNull();
    useChatSessionStore.getState().activateSubject(SUBJECT);
    expect(useChatSessionStore.getState().draftThreadId).toBe(draftId);

    // The layer selection resolution restores that exact draft; no new UUID is minted.
    useChatLayerStore.getState().selectDraft(useChatSessionStore.getState().draftThreadId ?? undefined);
    expect(useChatLayerStore.getState().selection).toEqual({ kind: 'draft', id: draftId });
    expect(useChatLayerStore.getState().draftThreadId).toBe(draftId);
  });

  it('turns an admitted draft into a persisted list-backed thread and clears the active draft identity', () => {
    useChatLayerStore.getState().selectDraft(DRAFT);
    useChatLayerStore.getState().admitDraft(DRAFT);
    expect(useChatLayerStore.getState().selection).toEqual({ kind: 'thread', id: DRAFT });
    expect(useChatLayerStore.getState().draftThreadId).toBeNull();
    expect(useChatSessionStore.getState().selectedThreadId).toBe(DRAFT);
    expect(useChatSessionStore.getState().draftThreadId).toBeNull();
    expect(JSON.parse(localStorage.getItem(SUBJECT) ?? '{}')).toMatchObject({
      selectedThreadId: DRAFT,
      draftThreadId: null,
    });

    // After reload the now-list-backed thread is selected, not a phantom draft.
    useChatLayerStore.getState().reset();
    useChatSessionStore.getState().resetInMemory();
    useChatSessionStore.getState().activateSubject(SUBJECT);
    expect(useChatSessionStore.getState()).toMatchObject({
      selectedThreadId: DRAFT,
      draftThreadId: null,
    });

    // An explicit New Chat after admission mints a genuinely new draft UUID.
    useChatLayerStore.getState().selectThread(DRAFT);
    useChatLayerStore.getState().selectDraft();
    expect(useChatLayerStore.getState().draftThreadId).not.toBe(DRAFT);
    expect(useChatSessionStore.getState().draftThreadId).toBe(useChatLayerStore.getState().draftThreadId);
  });

  it('Close persists a fresh draft and null selection, preserves saved drafts, and restores the fresh draft after reload', () => {
    useChatLayerStore.getState().selectThread(OTHER_THREAD);
    useChatLayerStore.getState().setComposerDraft(OTHER_THREAD, 'saved conversation draft');
    useChatLayerStore.getState().selectDraft();
    const abandonedDraft = useChatLayerStore.getState().draftThreadId;
    if (abandonedDraft === null) throw new Error('draft was not minted');
    useChatLayerStore.getState().setComposerDraft(abandonedDraft, 'abandoned scratch text');

    useChatLayerStore.getState().close();
    const freshDraft = useChatLayerStore.getState().draftThreadId;
    if (freshDraft === null) throw new Error('fresh draft was not minted');
    expect(freshDraft).not.toBe(abandonedDraft);
    expect(freshDraft).toMatch(/^[0-9a-f-]{36}$/);
    expect(useChatLayerStore.getState().selection).toEqual({ kind: 'draft', id: freshDraft });
    expect(useChatLayerStore.getState().composerDrafts).toEqual({
      [OTHER_THREAD]: 'saved conversation draft',
    });
    expect(JSON.parse(localStorage.getItem(SUBJECT) ?? '{}')).toEqual({
      thinkingVisible: true,
      selectedThreadId: null,
      draftThreadId: freshDraft,
    });
    expect(localStorage.getItem(SUBJECT)).not.toContain('saved conversation draft');
    expect(localStorage.getItem(SUBJECT)).not.toContain('abandoned scratch text');

    // Reload drops the in-memory layer state; the per-subject record restores
    // exactly the fresh Close-created draft, not the old selection or draft.
    useChatLayerStore.getState().reset();
    useChatSessionStore.getState().resetInMemory();
    useChatSessionStore.getState().activateSubject(SUBJECT);
    expect(useChatSessionStore.getState()).toMatchObject({
      selectedThreadId: null,
      draftThreadId: freshDraft,
    });
    useChatLayerStore.getState().selectDraft(useChatSessionStore.getState().draftThreadId ?? undefined);
    expect(useChatLayerStore.getState().selection).toEqual({ kind: 'draft', id: freshDraft });
  });

  it('Minimize and hide preserve the previous selection pointer across reload', () => {
    useChatLayerStore.getState().selectThread(OTHER_THREAD);
    useChatLayerStore.getState().summon();
    useChatLayerStore.getState().minimize();
    expect(useChatLayerStore.getState().selection).toEqual({ kind: 'thread', id: OTHER_THREAD });
    useChatLayerStore.getState().dismiss();
    expect(useChatLayerStore.getState().selection).toEqual({ kind: 'thread', id: OTHER_THREAD });
    expect(useChatSessionStore.getState()).toMatchObject({
      selectedThreadId: OTHER_THREAD,
      draftThreadId: null,
    });

    useChatLayerStore.getState().reset();
    useChatSessionStore.getState().resetInMemory();
    useChatSessionStore.getState().activateSubject(SUBJECT);
    expect(useChatSessionStore.getState()).toMatchObject({
      selectedThreadId: OTHER_THREAD,
      draftThreadId: null,
    });
  });

  it('is per subject, clears on a thread selection, and clears both identity and pending material on the chat reset boundary', () => {
    useChatLayerStore.getState().selectDraft(DRAFT);
    useChatSessionStore.getState().activateSubject(OTHER_SUBJECT);
    expect(useChatSessionStore.getState().draftThreadId).toBeNull();
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();
    useChatSessionStore.getState().activateSubject(SUBJECT);
    expect(useChatSessionStore.getState().draftThreadId).toBe(DRAFT);

    useChatLayerStore.getState().selectThread(OTHER_THREAD);
    expect(useChatSessionStore.getState().draftThreadId).toBeNull();
    expect(useChatSessionStore.getState().selectedThreadId).toBe(OTHER_THREAD);

    useChatLayerStore.getState().selectDraft(DRAFT);
    resetChatSessionState();
    expect(localStorage.getItem(SUBJECT)).toBeNull();
    expect(useChatLayerStore.getState().draftThreadId).toBeNull();
    expect(useChatLayerStore.getState().selection).toBeNull();
    expect(useChatSessionStore.getState().draftThreadId).toBeNull();
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();
  });
});
