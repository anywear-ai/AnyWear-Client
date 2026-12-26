import { describe, expect, it } from 'vitest';

import clientVersion from '../../../client-version.json';
import { CLIENT_VERSION } from '../client-version';
import {
  DURABLE_MESSAGES_VERSION,
  durableMessagesGate,
  parseDurableMessagesCapability,
  parseTryOnSelectionCapability,
  TRY_ON_SELECTION_VERSION,
  tryOnSelectionEnabled,
} from './capabilities';
import { parseChatCapabilities } from './image-service';
import { conversationsEnabledFromCapabilities } from './chat-session-api';

/** The exact contract v2 capability JSON. */
const CAPABILITIES = {
  chat_protocol: 'durable-messages-v2',
  min_client_version: 27,
  durable_messages: { version: 2, min_client_version: 27 },
  conversations: { version: 2, enabled: true },
  try_on_selection: { version: 2, min_client_version: 27 },
  image_input: {
    available: true,
    types: ['image/jpeg', 'image/png', 'image/webp'],
    max_bytes: 10485760,
    min_side_px: 64,
    max_side_px: 8192,
    max_pixels: 50000000,
    max_images_per_message: 4,
    vision_model_configured: true,
  },
  image_output: { max_images_per_message: 4 },
} as const;

describe('#554 v27 / durable-messages-v2 capability gates', () => {
  it('ships client_version 27 and compiles the same value into the build constant', () => {
    expect(clientVersion).toEqual({ schema_version: 1, client_version: 27 });
    expect(CLIENT_VERSION).toBe(27);
    expect(TRY_ON_SELECTION_VERSION).toBe(2);
    expect(DURABLE_MESSAGES_VERSION).toBe(2);
  });

  it('parses the exact v2 try_on_selection member and gates only v2', () => {
    expect(parseTryOnSelectionCapability(CAPABILITIES)).toEqual({ version: 2, minClientVersion: 27 });
    expect(tryOnSelectionEnabled({ version: 2, minClientVersion: 27 }, 27)).toBe(true);
    expect(tryOnSelectionEnabled({ version: 2, minClientVersion: 27 }, 26)).toBe(false);
    expect(tryOnSelectionEnabled({ version: 2, minClientVersion: 27 }, 28)).toBe(true);
    expect(tryOnSelectionEnabled({ version: 1 as 2, minClientVersion: 26 }, 27)).toBe(false);
    expect(tryOnSelectionEnabled(null, 27)).toBe(false);
    expect(tryOnSelectionEnabled(undefined, 27)).toBe(false);
    expect(tryOnSelectionEnabled({ version: 2, minClientVersion: 27 }, Number.NaN)).toBe(false);
  });

  it.each([
    ['missing body', undefined],
    ['null body', null],
    ['array body', []],
    ['missing member', {}],
    ['v1 member', { try_on_selection: { version: 1, min_client_version: 26 } }],
    ['wrong version 3', { try_on_selection: { version: 3, min_client_version: 27 } }],
    ['string version', { try_on_selection: { version: '2', min_client_version: 27 } }],
    ['missing min', { try_on_selection: { version: 2 } }],
    ['old min 26', { try_on_selection: { version: 2, min_client_version: 26 } }],
    ['future min 28', { try_on_selection: { version: 2, min_client_version: 28 } }],
    ['string min', { try_on_selection: { version: 2, min_client_version: '27' } }],
    ['fractional min', { try_on_selection: { version: 2, min_client_version: 27.5 } }],
    ['negative min', { try_on_selection: { version: 2, min_client_version: -1 } }],
    ['NaN min', { try_on_selection: { version: 2, min_client_version: Number.NaN } }],
  ])('fails the try_on_selection parse closed on %s', (_label, body) => {
    expect(parseTryOnSelectionCapability(body)).toBeNull();
  });

  it('requires the whole exact durable-messages-v2 contract', () => {
    expect(parseDurableMessagesCapability(CAPABILITIES)).toEqual({ version: 2, minClientVersion: 27 });
    expect(durableMessagesGate(CAPABILITIES, 27)).toBe('enabled');
    expect(durableMessagesGate(CAPABILITIES, 26)).toBe('update-required');
    const invalidBodies: unknown[] = [
      null,
      {},
      { durable_messages: { version: 2, min_client_version: 27 } },
      { ...CAPABILITIES, chat_protocol: 'durable-messages-v1' },
      { ...CAPABILITIES, chat_protocol: undefined },
      { ...CAPABILITIES, min_client_version: 26 },
      { ...CAPABILITIES, min_client_version: 28 },
      { ...CAPABILITIES, durable_messages: { version: 1, min_client_version: 26 } },
      { ...CAPABILITIES, durable_messages: { version: 2, min_client_version: 26 } },
      { ...CAPABILITIES, durable_messages: { version: 2, min_client_version: '27' } },
      { ...CAPABILITIES, durable_messages: undefined },
      { ...CAPABILITIES, durable_messages: null },
      { ...CAPABILITIES, conversations: { version: 1, enabled: true } },
      { ...CAPABILITIES, conversations: { version: 2, enabled: false } },
      { ...CAPABILITIES, conversations: undefined },
      { ...CAPABILITIES, try_on_selection: { version: 1, min_client_version: 26 } },
      { ...CAPABILITIES, try_on_selection: { version: 2, min_client_version: 26 } },
      { ...CAPABILITIES, try_on_selection: undefined },
    ];
    for (const body of invalidBodies) {
      expect(parseDurableMessagesCapability(body), JSON.stringify(body)).toBeNull();
      expect(durableMessagesGate(body, 27), JSON.stringify(body)).toBe('unavailable');
    }
    expect(durableMessagesGate({ ...CAPABILITIES, chat_protocol: 'durable-messages-v1' }, 26)).toBe('unavailable');
  });

  it('keeps conversations as its own version-2 layer gate', () => {
    expect(conversationsEnabledFromCapabilities(CAPABILITIES)).toBe(true);
    expect(conversationsEnabledFromCapabilities({ conversations: { version: 2, enabled: true } })).toBe(true);
    expect(conversationsEnabledFromCapabilities({ conversations: { version: 2, enabled: false } })).toBe(false);
    expect(conversationsEnabledFromCapabilities({ conversations: { version: 1, enabled: true } })).toBe(false);
    expect(conversationsEnabledFromCapabilities({ conversations: { enabled: true } })).toBe(false);
    expect(conversationsEnabledFromCapabilities({ durable_messages: { version: 2, min_client_version: 27 } })).toBe(false);
    expect(conversationsEnabledFromCapabilities(null)).toBe(false);
  });

  it('parses the exact JSON and leaves the existing image_input / image_output parser unchanged', () => {
    const parsed = parseChatCapabilities(CAPABILITIES);
    expect(parsed).not.toBeNull();
    expect(parsed?.imageInput).toEqual({
      available: true,
      types: ['image/jpeg', 'image/png', 'image/webp'],
      maxBytes: 10485760,
      minSidePx: 64,
      maxSidePx: 8192,
      maxPixels: 50000000,
      maxImagesPerMessage: 4,
      visionModelConfigured: true,
    });
    expect(parsed?.imageOutput).toEqual({ maxImagesPerMessage: 4 });
    expect(parsed?.tryOnSelection).toEqual({ version: 2, minClientVersion: 27 });
    expect(parsed?.durableMessages).toEqual({ version: 2, minClientVersion: 27 });
    expect(Object.keys(parsed ?? {}).sort()).toEqual([
      'durableMessages',
      'imageInput',
      'imageOutput',
      'tryOnSelection',
    ]);
    expect(JSON.stringify(parsed)).not.toMatch(/native_thread_tree|nativeThreadTree|revision_cursor|reply_id|approval_id/);
    expect(parsed).not.toHaveProperty('images');
  });

  it('parses image capabilities from a v1 body but leaves chat gates unavailable, never enabled', () => {
    const v1 = {
      ...CAPABILITIES,
      chat_protocol: 'durable-messages-v1',
      min_client_version: 26,
      durable_messages: { version: 1, min_client_version: 26 },
      conversations: { version: 1, enabled: true },
      try_on_selection: { version: 1, min_client_version: 26 },
    };
    const parsed = parseChatCapabilities(v1);
    expect(parsed?.imageInput.available).toBe(true);
    expect(parsed?.imageOutput.maxImagesPerMessage).toBe(4);
    expect(parsed?.durableMessages).toBeNull();
    expect(parsed?.tryOnSelection).toBeNull();
    expect(durableMessagesGate(v1, 27)).toBe('unavailable');
    expect(conversationsEnabledFromCapabilities(v1)).toBe(false);
  });

  it('still requires image_input/image_output and ignores retired flags without exposing them', () => {
    const withRetiredFlags = {
      ...CAPABILITIES,
      native_thread_tree: { version: 1, min_client_version: 25 },
      edit: { version: 1 },
      retry: { version: 1 },
      revision_cursor: 'stale-cursor',
    };
    const parsed = parseChatCapabilities(withRetiredFlags);
    expect(parsed).not.toBeNull();
    expect(JSON.stringify(parsed)).not.toMatch(/native_thread_tree|revision_cursor|"edit"|"retry"/);
    expect(parseChatCapabilities({ ...CAPABILITIES, image_input: undefined })).toBeNull();
    const withoutOutput = { ...CAPABILITIES };
    delete (withoutOutput as Record<string, unknown>).image_output;
    expect(parseChatCapabilities(withoutOutput)).toBeNull();
    expect(parseChatCapabilities({ ...CAPABILITIES, image_output: null })).toBeNull();
  });
});
