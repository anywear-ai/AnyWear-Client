import { describe, expect, it } from 'vitest';

import clientVersion from '../../../client-version.json';
import { CLIENT_VERSION } from '../client-version';
import {
  CHAT_MIN_CLIENT_VERSION,
  CHAT_PROTOCOL,
  DURABLE_MESSAGES_VERSION,
  durableMessagesGate,
  isDurableChatProtocol,
  parseDurableMessagesCapability,
  parseTryOnSelectionCapability,
  TRY_ON_SELECTION_VERSION,
  tryOnSelectionEnabled,
} from './capabilities';
import { parseChatCapabilities } from './image-service';
import { conversationsEnabledFromCapabilities } from './chat-session-api';

/** The exact §3.1 target JSON. */
const CAPABILITIES = {
  chat_protocol: 'durable-messages-v1',
  min_client_version: 26,
  durable_messages: { version: 1, min_client_version: 26 },
  conversations: { version: 1, enabled: true },
  try_on_selection: { version: 1, min_client_version: 26 },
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

describe('#554 capability gates', () => {
  it('ships client_version 26 and compiles the same value into the build constant', () => {
    expect(clientVersion.schema_version).toBe(1);
    expect(clientVersion.client_version).toBe(26);
    expect(CLIENT_VERSION).toBe(26);
    expect(TRY_ON_SELECTION_VERSION).toBe(1);
    expect(DURABLE_MESSAGES_VERSION).toBe(1);
    expect(CHAT_PROTOCOL).toBe('durable-messages-v1');
    expect(CHAT_MIN_CLIENT_VERSION).toBe(26);
  });

  it('parses the exact top-level try_on_selection member', () => {
    expect(parseTryOnSelectionCapability(CAPABILITIES)).toEqual({ version: 1, minClientVersion: 26 });
    expect(tryOnSelectionEnabled({ version: 1, minClientVersion: 26 }, 26)).toBe(true);
    expect(tryOnSelectionEnabled({ version: 1, minClientVersion: 26 }, 25)).toBe(false);
    expect(tryOnSelectionEnabled({ version: 1, minClientVersion: 1 }, 1)).toBe(true);
    expect(tryOnSelectionEnabled({ version: 1, minClientVersion: 1 }, 0)).toBe(false);
    expect(tryOnSelectionEnabled(null, 26)).toBe(false);
    expect(tryOnSelectionEnabled(undefined, 26)).toBe(false);
    expect(tryOnSelectionEnabled({ version: 2 as 1, minClientVersion: 1 }, 26)).toBe(false);
    expect(tryOnSelectionEnabled({ version: 1, minClientVersion: 1 }, Number.NaN)).toBe(false);
  });

  it.each([
    ['missing body', undefined],
    ['null body', null],
    ['array body', []],
    ['missing member', {}],
    ['null member', { try_on_selection: null }],
    ['array member', { try_on_selection: [] }],
    ['missing version', { try_on_selection: { min_client_version: 26 } }],
    ['wrong version 2', { try_on_selection: { version: 2, min_client_version: 26 } }],
    ['string version', { try_on_selection: { version: '1', min_client_version: 26 } }],
    ['missing min', { try_on_selection: { version: 1 } }],
    ['string min', { try_on_selection: { version: 1, min_client_version: '26' } }],
    ['fractional min', { try_on_selection: { version: 1, min_client_version: 26.5 } }],
    ['negative min', { try_on_selection: { version: 1, min_client_version: -1 } }],
    ['NaN min', { try_on_selection: { version: 1, min_client_version: Number.NaN } }],
  ])('fails the try_on_selection parse closed on %s', (_label, body) => {
    expect(parseTryOnSelectionCapability(body)).toBeNull();
  });

  it('gates the durable-message runtime exactly on version 1 and the compiled minimum', () => {
    expect(parseDurableMessagesCapability(CAPABILITIES)).toEqual({ version: 1, minClientVersion: 26 });
    expect(durableMessagesGate(CAPABILITIES, 26)).toBe('enabled');
    expect(durableMessagesGate(CAPABILITIES, 25)).toBe('update-required');
    expect(durableMessagesGate({ ...CAPABILITIES, durable_messages: { version: 2, min_client_version: 26 } }, 26)).toBe('unavailable');
    expect(durableMessagesGate({ ...CAPABILITIES, durable_messages: { version: 1, min_client_version: '26' } }, 26)).toBe('unavailable');
    expect(durableMessagesGate({ ...CAPABILITIES, durable_messages: undefined }, 26)).toBe('unavailable');
    expect(durableMessagesGate({ ...CAPABILITIES, durable_messages: null }, 26)).toBe('unavailable');
    expect(durableMessagesGate(null, 26)).toBe('unavailable');
  });

  it('keeps the protocol and minimum fields exact', () => {
    expect(isDurableChatProtocol(CAPABILITIES)).toBe(true);
    expect(isDurableChatProtocol({ ...CAPABILITIES, chat_protocol: 'durable-messages-v0' })).toBe(false);
    expect(isDurableChatProtocol({ ...CAPABILITIES, min_client_version: 25 })).toBe(false);
  });

  it('keeps conversations as its own layer gate', () => {
    expect(conversationsEnabledFromCapabilities(CAPABILITIES)).toBe(true);
    expect(conversationsEnabledFromCapabilities({ conversations: { version: 1, enabled: false } })).toBe(false);
    expect(conversationsEnabledFromCapabilities({ conversations: { version: 2, enabled: true } })).toBe(false);
    expect(conversationsEnabledFromCapabilities({ conversations: { enabled: true } })).toBe(false);
    expect(conversationsEnabledFromCapabilities({ durable_messages: { version: 1, min_client_version: 26 } })).toBe(false);
    expect(conversationsEnabledFromCapabilities(null)).toBe(false);
  });

  it('parses the exact JSON and preserves the full image_input / image_output objects', () => {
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
    expect(parsed?.tryOnSelection).toEqual({ version: 1, minClientVersion: 26 });
    expect(parsed?.durableMessages).toEqual({ version: 1, minClientVersion: 26 });
    expect(Object.keys(parsed ?? {}).sort()).toEqual([
      'durableMessages',
      'imageInput',
      'imageOutput',
      'tryOnSelection',
    ]);
    expect(JSON.stringify(parsed)).not.toMatch(/native_thread_tree|nativeThreadTree|revision_cursor|"edit"|"retry"/);
    expect(parsed).not.toHaveProperty('images');
  });

  it('still requires image_input/image_output and ignores the retired flags', () => {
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
