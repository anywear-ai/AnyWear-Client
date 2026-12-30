import { beforeEach, describe, expect, it } from 'vitest';

import {
  CHAT_LAYER_DEFAULT_WIDTH,
  CHAT_LAYER_MAX_WIDTH,
  CHAT_LAYER_MIN_WIDTH,
  chatLayerMaxWidth,
  clampChatLayerWidth,
  useChatLayerStore,
} from './chatLayerStore';
import { useChatSessionStore } from './chatSessionStore';

const SUBJECT = 'anywear-chat:v5:issuer:subject';
const SAVED_THREAD = '11111111-1111-4111-8111-111111111111';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('the desktop-only window width and maximized memory', () => {
  beforeEach(() => {
    localStorage.clear();
    useChatLayerStore.getState().reset();
    useChatSessionStore.getState().resetInMemory();
    useChatSessionStore.getState().activateSubject(SUBJECT);
  });

  it('computes the approved bounds at 1440x900 and the responsive upper bound elsewhere', () => {
    expect(chatLayerMaxWidth(768)).toBe(640);
    expect(chatLayerMaxWidth(1024)).toBe(864);
    expect(chatLayerMaxWidth(1440)).toBe(1280);
    expect(chatLayerMaxWidth(1920)).toBe(1280);
    expect(CHAT_LAYER_MIN_WIDTH).toBe(640);
    expect(CHAT_LAYER_MAX_WIDTH).toBe(1280);
    expect(CHAT_LAYER_DEFAULT_WIDTH).toBe(800);
    expect(clampChatLayerWidth(500, 1440)).toBe(640);
    expect(clampChatLayerWidth(1300, 1440)).toBe(1280);
    expect(clampChatLayerWidth(1280, 1024)).toBe(864);
    expect(clampChatLayerWidth(800, 1024)).toBe(800);
    expect(clampChatLayerWidth(800, 768)).toBe(640);
    expect(clampChatLayerWidth(700, 1024)).toBe(700);
  });

  it('keeps the chosen width and maximized flag across phase, selection and route memory operations', () => {
    const store = useChatLayerStore.getState();
    store.setDesktopWidth(900);
    store.setDesktopMaximized(true);
    store.summon();
    store.minimize();
    expect(useChatLayerStore.getState()).toMatchObject({ desktopWidth: 900, desktopMaximized: true });
    store.dismiss();
    expect(useChatLayerStore.getState()).toMatchObject({ desktopWidth: 900, desktopMaximized: true, phase: 'closed' });
    store.summon();
    store.selectDraft();
    store.selectThread('11111111-1111-4111-8111-111111111111');
    store.close();
    expect(useChatLayerStore.getState()).toMatchObject({ desktopWidth: 900, desktopMaximized: true });
  });

  it('minimize and hide preserve the selection, draft pointer and composer text', () => {
    const store = useChatLayerStore.getState();
    store.selectDraft();
    const draftId = useChatLayerStore.getState().draftThreadId;
    if (draftId === null) throw new Error('draft was not minted');
    store.setComposerDraft(draftId, 'unsent draft text');
    store.summon();
    store.minimize();
    expect(useChatLayerStore.getState()).toMatchObject({
      phase: 'minimized',
      selection: { kind: 'draft', id: draftId },
      draftThreadId: draftId,
      composerDrafts: { [draftId]: 'unsent draft text' },
    });
    useChatLayerStore.getState().dismiss();
    expect(useChatLayerStore.getState()).toMatchObject({
      phase: 'closed',
      selection: { kind: 'draft', id: draftId },
      draftThreadId: draftId,
      composerDrafts: { [draftId]: 'unsent draft text' },
    });
    expect(useChatSessionStore.getState()).toMatchObject({
      selectedThreadId: null,
      draftThreadId: draftId,
    });
  });

  it('Close mints a fresh draft, clears only the abandoned draft text, and preserves saved drafts and geometry', () => {
    const store = useChatLayerStore.getState();
    store.setDesktopWidth(1000);
    store.setDesktopMaximized(true);
    store.summon();
    store.selectThread(SAVED_THREAD);
    store.setComposerDraft(SAVED_THREAD, 'saved conversation text');
    store.selectDraft();
    const abandonedDraft = useChatLayerStore.getState().draftThreadId;
    if (abandonedDraft === null) throw new Error('draft was not minted');
    store.setComposerDraft(abandonedDraft, 'abandoned scratch text');
    store.selectThread(SAVED_THREAD);
    store.setComposerDraft(SAVED_THREAD, 'saved text at close');

    store.close();

    const after = useChatLayerStore.getState();
    expect(after.phase).toBe('closed');
    expect(after.selection?.kind).toBe('draft');
    expect(after.selection?.id).toMatch(UUID_PATTERN);
    expect(after.selection?.id).not.toBe(abandonedDraft);
    expect(after.selection?.id).not.toBe(SAVED_THREAD);
    expect(after.draftThreadId).toBe(after.selection?.id);
    expect(after.composerDrafts[SAVED_THREAD]).toBe('saved text at close');
    expect(after.composerDrafts[abandonedDraft]).toBeUndefined();
    expect(after.composerDrafts[after.selection?.id ?? '']).toBeUndefined();
    expect(after).toMatchObject({ desktopWidth: 1000, desktopMaximized: true });

    const freshDraft = after.draftThreadId;
    expect(useChatSessionStore.getState()).toMatchObject({
      selectedThreadId: null,
      draftThreadId: freshDraft,
    });
    expect(JSON.parse(localStorage.getItem(SUBJECT) ?? '{}')).toEqual({
      thinkingVisible: true,
      selectedThreadId: null,
      draftThreadId: freshDraft,
    });
  });

  it('ignores a late admission from the abandoned draft after Close', () => {
    const store = useChatLayerStore.getState();
    store.selectDraft();
    const abandonedDraft = useChatLayerStore.getState().draftThreadId;
    if (abandonedDraft === null) throw new Error('draft was not minted');
    store.setComposerDraft(abandonedDraft, 'scratch text');
    store.close();
    const freshDraft = useChatLayerStore.getState().draftThreadId;
    expect(freshDraft).not.toBe(abandonedDraft);

    store.admitDraft(abandonedDraft);

    expect(useChatLayerStore.getState()).toMatchObject({
      selection: { kind: 'draft', id: freshDraft },
      draftThreadId: freshDraft,
    });
    expect(useChatLayerStore.getState().composerDrafts).toEqual({});
    expect(useChatSessionStore.getState()).toMatchObject({
      selectedThreadId: null,
      draftThreadId: freshDraft,
    });
    expect(JSON.parse(localStorage.getItem(SUBJECT) ?? '{}')).toEqual({
      thinkingVisible: true,
      selectedThreadId: null,
      draftThreadId: freshDraft,
    });
  });

  it('resets to 800px non-maximized on the single sign-out/account/session reset boundary', () => {
    useChatLayerStore.setState({ desktopWidth: 980, desktopMaximized: true });
    useChatLayerStore.getState().reset();
    expect(useChatLayerStore.getState()).toMatchObject({
      desktopWidth: CHAT_LAYER_DEFAULT_WIDTH,
      desktopMaximized: false,
      phase: 'closed',
    });
  });
});
