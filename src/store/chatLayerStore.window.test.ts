import { beforeEach, describe, expect, it } from 'vitest';

import {
  CHAT_LAYER_DEFAULT_WIDTH,
  CHAT_LAYER_MAX_WIDTH,
  CHAT_LAYER_MIN_WIDTH,
  chatLayerMaxWidth,
  clampChatLayerWidth,
  useChatLayerStore,
} from './chatLayerStore';

describe('the desktop-only window width and maximized memory', () => {
  beforeEach(() => {
    useChatLayerStore.getState().reset();
  });

  it('computes the approved bounds at 1440x900 and the responsive upper bound elsewhere', () => {
    expect(chatLayerMaxWidth(1440)).toBe(1120);
    expect(chatLayerMaxWidth(1024)).toBe(752);
    expect(chatLayerMaxWidth(800)).toBe(640);
    expect(chatLayerMaxWidth(1920)).toBe(1120);
    expect(CHAT_LAYER_MIN_WIDTH).toBe(640);
    expect(CHAT_LAYER_MAX_WIDTH).toBe(1120);
    expect(CHAT_LAYER_DEFAULT_WIDTH).toBe(800);
    expect(clampChatLayerWidth(500, 1440)).toBe(640);
    expect(clampChatLayerWidth(1300, 1440)).toBe(1120);
    expect(clampChatLayerWidth(1120, 1024)).toBe(752);
    expect(clampChatLayerWidth(800, 1024)).toBe(752);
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
    expect(useChatLayerStore.getState()).toMatchObject({ desktopWidth: 900, desktopMaximized: true });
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
