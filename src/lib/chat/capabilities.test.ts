import { describe, expect, it } from 'vitest';

import clientVersion from '../../../client-version.json';
import { CLIENT_VERSION } from '../client-version';
import {
  NATIVE_THREAD_TREE_VERSION,
  parseNativeThreadTreeCapability,
  TRY_ON_SELECTION_VERSION,
  parseTryOnSelectionCapability,
  tryOnSelectionEnabled,
} from './capabilities';
import { parseChatCapabilities } from './image-service';

/** The delivered #549 Client value (client-version.json). */
const DELIVERED_CLIENT_VERSION = 25;

const SELECTION = { version: 1, min_client_version: 24 } as const;

describe('#529 try_on_selection capability', () => {
  it('ships client_version 25 and compiles the same value into the build constant', () => {
    expect(clientVersion.schema_version).toBe(1);
    expect(clientVersion.client_version).toBe(DELIVERED_CLIENT_VERSION);
    expect(CLIENT_VERSION).toBe(DELIVERED_CLIENT_VERSION);
    expect(TRY_ON_SELECTION_VERSION).toBe(1);
  });

  it('parses the exact top-level member out of the capabilities body', () => {
    const parsed = parseTryOnSelectionCapability({
      image_input: { available: true },
      image_output: { max_images_per_message: 4 },
      try_on_selection: SELECTION,
    });
    expect(parsed).toEqual({ version: 1, minClientVersion: 24 });
    // #529's floor stays 24 while this Client advances to the #549 tree floor.
    expect(parsed?.minClientVersion).toBe(24);
    expect(parsed?.version).toBe(TRY_ON_SELECTION_VERSION);
  });

  it.each([
    ['missing body', undefined],
    ['null body', null],
    ['array body', []],
    ['missing member', {}],
    ['null member', { try_on_selection: null }],
    ['array member', { try_on_selection: [] }],
    ['missing version', { try_on_selection: { min_client_version: 24 } }],
    ['wrong version 2', { try_on_selection: { version: 2, min_client_version: 24 } }],
    ['wrong version 0', { try_on_selection: { version: 0, min_client_version: 24 } }],
    ['string version', { try_on_selection: { version: '1', min_client_version: 24 } }],
    ['missing min', { try_on_selection: { version: 1 } }],
    ['string min', { try_on_selection: { version: 1, min_client_version: '24' } }],
    ['fractional min', { try_on_selection: { version: 1, min_client_version: 24.5 } }],
    ['negative min', { try_on_selection: { version: 1, min_client_version: -1 } }],
    ['infinite min', { try_on_selection: { version: 1, min_client_version: Infinity } }],
    ['NaN min', { try_on_selection: { version: 1, min_client_version: Number.NaN } }],
  ])('fails closed on a %s capability', (_label, body) => {
    expect(parseTryOnSelectionCapability(body)).toBeNull();
  });

  it('enables the picker only for version 1 and compiled CLIENT_VERSION >= min', () => {
    expect(tryOnSelectionEnabled({ version: 1, minClientVersion: 24 }, 24)).toBe(true);
    expect(tryOnSelectionEnabled({ version: 1, minClientVersion: 24 }, 25)).toBe(true);
    expect(tryOnSelectionEnabled({ version: 1, minClientVersion: 24 }, 23)).toBe(false);
    expect(tryOnSelectionEnabled({ version: 1, minClientVersion: 25 }, 24)).toBe(false);
    expect(tryOnSelectionEnabled({ version: 1, minClientVersion: 25 }, 25)).toBe(true);
    expect(tryOnSelectionEnabled(null, 24)).toBe(false);
    expect(tryOnSelectionEnabled(undefined, 24)).toBe(false);
    expect(tryOnSelectionEnabled({ version: 2 as 1, minClientVersion: 1 }, 24)).toBe(false);
    expect(tryOnSelectionEnabled({ version: 1, minClientVersion: 1 }, Number.NaN)).toBe(false);
    expect(tryOnSelectionEnabled({ version: 1, minClientVersion: 1 }, -1)).toBe(false);
    expect(tryOnSelectionEnabled({ version: 1, minClientVersion: 24 }, CLIENT_VERSION)).toBe(
      CLIENT_VERSION >= 24,
    );
    expect(tryOnSelectionEnabled(
      parseTryOnSelectionCapability({ try_on_selection: SELECTION }),
      CLIENT_VERSION,
    )).toBe(true);
  });

  it('extends the existing capabilities parse without disturbing the image capability', () => {
    const body = {
      image_input: {
        available: true,
        types: ['image/jpeg'],
        max_bytes: 10,
        min_side_px: 1,
        max_side_px: 2,
        max_pixels: 3,
        max_images_per_message: 4,
        vision_model_configured: true,
      },
      image_output: { max_images_per_message: 2 },
      try_on_selection: SELECTION,
    };
    const parsed = parseChatCapabilities(body);
    expect(parsed?.imageInput).toMatchObject({ available: true, maxImagesPerMessage: 4 });
    expect(parsed?.imageOutput.maxImagesPerMessage).toBe(2);
    expect(parsed?.tryOnSelection).toEqual({ version: 1, minClientVersion: 24 });

    const legacy = parseChatCapabilities({ image_input: { available: true }, image_output: {} });
    expect(legacy).not.toBeNull();
    expect(legacy?.tryOnSelection).toBeNull();
  });
});

describe('#549 native_thread_tree capability', () => {
  it('parses {version:1,min_client_version:25} as a feature declaration only', () => {
    const body = {
      native_thread_tree: { version: 1, min_client_version: 25 },
      image_input: { available: true, types: [], max_bytes: 1, min_side_px: 1, max_side_px: 1, max_pixels: 1, max_images_per_message: 1, vision_model_configured: false },
      image_output: {},
      conversations: { version: 1, enabled: true },
    };
    expect(parseNativeThreadTreeCapability(body)).toEqual({ version: 1, minClientVersion: 25 });
    expect(parseChatCapabilities(body)?.nativeThreadTree).toEqual({ version: 1, minClientVersion: 25 });
    expect(NATIVE_THREAD_TREE_VERSION).toBe(1);
  });

  it.each([
    undefined,
    {},
    { native_thread_tree: null },
    { native_thread_tree: { version: 2, min_client_version: 25 } },
    { native_thread_tree: { version: 1 } },
    { native_thread_tree: { version: 1, min_client_version: '25' } },
    { native_thread_tree: { version: 1, min_client_version: 25.5 } },
    { native_thread_tree: { version: 1, min_client_version: -1 } },
  ])('fails closed on malformed declaration %o', (body) => {
    expect(parseNativeThreadTreeCapability(body)).toBeNull();
  });

  it('keeps the native tree floor at or above the retained selection floor, carries no retired flags and is reached by the compiled Client', () => {
    const body = {
      native_thread_tree: { version: 1, min_client_version: 25 },
      try_on_selection: { version: 1, min_client_version: 24 },
      image_input: { available: false },
      image_output: { max_images_per_message: 4 },
      conversations: { version: 1, enabled: true },
      // Retired #528 members: an older Agent may still send them; the parsed
      // capability must not carry them into this Client's contract.
      edit: { version: 1 },
      retry: { version: 1 },
      revision_cursor: 'stale-cursor',
    };
    const native = parseNativeThreadTreeCapability(body);
    const selection = parseTryOnSelectionCapability(body);
    expect(native).toEqual({ version: 1, minClientVersion: 25 });
    expect(selection).toEqual({ version: 1, minClientVersion: 24 });
    expect(native!.minClientVersion).toBeGreaterThanOrEqual(selection!.minClientVersion);
    expect(native!.minClientVersion).toBeGreaterThanOrEqual(24);
    expect(CLIENT_VERSION).toBeGreaterThanOrEqual(native!.minClientVersion);
    expect(tryOnSelectionEnabled(selection, CLIENT_VERSION)).toBe(true);
    const parsed = parseChatCapabilities(body)!;
    expect(parsed.nativeThreadTree).toEqual(native);
    expect(parsed.tryOnSelection).toEqual(selection);
    expect(Object.keys(parsed).sort()).toEqual(['imageInput', 'imageOutput', 'nativeThreadTree', 'tryOnSelection']);
    expect(JSON.stringify(parsed)).not.toMatch(/revision_cursor|revisionCursor|"edit"|"retry"/);
  });
});
