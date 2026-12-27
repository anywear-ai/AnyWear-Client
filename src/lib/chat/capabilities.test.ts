import { describe, expect, it } from 'vitest';

import clientVersion from '../../../client-version.json';
import { CLIENT_VERSION } from '../client-version';
import {
  CHECKPOINT_MEMORY_VERSION,
  checkpointMemoryGate,
  DURABLE_CHECKPOINT_PROTOCOL,
  DURABLE_CHECKPOINT_VERSION,
  parseCheckpointMemoryCapability,
  parseDurableCheckpointCapability,
  parseDurableCheckpointProtocol,
  parseStructuredProposalsCapability,
  parseTaskActivityCapability,
  parseTryOnSelectionCapability,
  structuredProposalsEnabled,
  STRUCTURED_PROPOSALS_VERSION,
  TASK_ACTIVITY_VERSION,
  taskActivityEnabled,
  TRY_ON_SELECTION_VERSION,
  tryOnSelectionEnabled,
} from './capabilities';
import { parseChatCapabilities } from './image-service';
import { conversationsEnabledFromCapabilities } from './chat-session-api';

/** The exact contract v1 capabilities JSON. */
const CAPABILITIES = {
  chat_protocol: 'durable-checkpoint-v1',
  min_client_version: 28,
  durable_checkpoint: { version: 1, min_client_version: 28 },
  checkpoint_memory: { version: 1, min_client_version: 28 },
  structured_proposals: { version: 1, min_client_version: 28 },
  task_activity: { version: 1, min_client_version: 28 },
  conversations: { version: 1, enabled: true },
  try_on_selection: { version: 1, min_client_version: 28 },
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

describe('#559 checkpoint-memory capability gates', () => {
  it('ships client_version 28 and compiles the same value into the build constant', () => {
    expect(clientVersion.schema_version).toBe(1);
    expect(clientVersion.client_version).toBe(28);
    expect(CLIENT_VERSION).toBe(28);
    expect(TRY_ON_SELECTION_VERSION).toBe(1);
    expect(DURABLE_CHECKPOINT_VERSION).toBe(1);
    expect(CHECKPOINT_MEMORY_VERSION).toBe(1);
    expect(STRUCTURED_PROPOSALS_VERSION).toBe(1);
    expect(TASK_ACTIVITY_VERSION).toBe(1);
    expect(DURABLE_CHECKPOINT_PROTOCOL).toBe('durable-checkpoint-v1');
  });

  it('parses the exact top-level try_on_selection member', () => {
    expect(parseTryOnSelectionCapability(CAPABILITIES)).toEqual({ version: 1, minClientVersion: 28 });
    expect(tryOnSelectionEnabled({ version: 1, minClientVersion: 28 }, 28)).toBe(true);
    expect(tryOnSelectionEnabled({ version: 1, minClientVersion: 28 }, 27)).toBe(false);
    expect(tryOnSelectionEnabled({ version: 1, minClientVersion: 1 }, 1)).toBe(true);
    expect(tryOnSelectionEnabled({ version: 1, minClientVersion: 1 }, 0)).toBe(false);
    expect(tryOnSelectionEnabled(null, 28)).toBe(false);
    expect(tryOnSelectionEnabled(undefined, 28)).toBe(false);
    expect(tryOnSelectionEnabled({ version: 2 as 1, minClientVersion: 1 }, 28)).toBe(false);
    expect(tryOnSelectionEnabled({ version: 1, minClientVersion: 1 }, Number.NaN)).toBe(false);
  });

  it('parses the protocol and both #559 capability members exactly', () => {
    expect(parseDurableCheckpointProtocol(CAPABILITIES))
      .toEqual({ protocol: 'durable-checkpoint-v1', minClientVersion: 28 });
    expect(parseDurableCheckpointCapability(CAPABILITIES)).toEqual({ version: 1, minClientVersion: 28 });
    expect(parseCheckpointMemoryCapability(CAPABILITIES)).toEqual({ version: 1, minClientVersion: 28 });
    expect(parseStructuredProposalsCapability(CAPABILITIES)).toEqual({ version: 1, minClientVersion: 28 });
    expect(parseTaskActivityCapability(CAPABILITIES)).toEqual({ version: 1, minClientVersion: 28 });
    expect(checkpointMemoryGate(CAPABILITIES, 28)).toBe('enabled');
    expect(checkpointMemoryGate(CAPABILITIES, 27)).toBe('update-required');
    expect(checkpointMemoryGate({ ...CAPABILITIES, min_client_version: 29 }, 28)).toBe('update-required');
    expect(checkpointMemoryGate({ ...CAPABILITIES, durable_checkpoint: { version: 1, min_client_version: 29 } }, 28))
      .toBe('update-required');
    expect(checkpointMemoryGate({ ...CAPABILITIES, checkpoint_memory: { version: 1, min_client_version: 29 } }, 28))
      .toBe('update-required');
    expect(checkpointMemoryGate({ ...CAPABILITIES, structured_proposals: { version: 1, min_client_version: 29 } }, 28))
      .toBe('update-required');
  });

  it('requires structured_proposals for the new Client and treats task_activity additively', () => {
    expect(structuredProposalsEnabled(CAPABILITIES, 28)).toBe(true);
    expect(structuredProposalsEnabled(CAPABILITIES, 27)).toBe(false);
    expect(structuredProposalsEnabled({ ...CAPABILITIES, structured_proposals: undefined }, 28)).toBe(false);
    expect(structuredProposalsEnabled({ ...CAPABILITIES, structured_proposals: { version: 2, min_client_version: 28 } }, 28)).toBe(false);
    expect(structuredProposalsEnabled({ ...CAPABILITIES, structured_proposals: { version: 1, min_client_version: '28' } }, 28)).toBe(false);
    expect(checkpointMemoryGate({ ...CAPABILITIES, structured_proposals: undefined }, 28)).toBe('unavailable');
    expect(checkpointMemoryGate({ ...CAPABILITIES, structured_proposals: { version: 2, min_client_version: 28 } }, 28))
      .toBe('unavailable');

    expect(taskActivityEnabled(CAPABILITIES, 28)).toBe(true);
    expect(taskActivityEnabled(CAPABILITIES, 27)).toBe(false);
    expect(taskActivityEnabled({ ...CAPABILITIES, task_activity: undefined }, 28)).toBe(false);
    expect(taskActivityEnabled({ ...CAPABILITIES, task_activity: { version: 2, min_client_version: 28 } }, 28)).toBe(false);
    expect(taskActivityEnabled({ ...CAPABILITIES, task_activity: { version: 1, min_client_version: '28' } }, 28)).toBe(false);
    // Missing/old task activity leaves the checkpoint gate untouched: summary-only fallback.
    expect(checkpointMemoryGate({ ...CAPABILITIES, task_activity: undefined }, 28)).toBe('enabled');
    // Legacy clients keep parsing the additive capabilities they already know.
    expect(conversationsEnabledFromCapabilities(CAPABILITIES)).toBe(true);
  });

  it('never accepts the removed durable_messages gate or its old protocol', () => {
    const legacy = {
      chat_protocol: 'durable-messages-v1',
      min_client_version: 26,
      durable_messages: { version: 1, min_client_version: 26 },
      conversations: { version: 1, enabled: true },
      try_on_selection: { version: 1, min_client_version: 26 },
    };
    expect(checkpointMemoryGate(legacy, 28)).toBe('unavailable');
    expect(checkpointMemoryGate({ ...CAPABILITIES, chat_protocol: 'durable-messages-v1' }, 28)).toBe('unavailable');
    expect(checkpointMemoryGate({ ...CAPABILITIES, chat_protocol: undefined }, 28)).toBe('unavailable');
    expect(checkpointMemoryGate({ ...CAPABILITIES, durable_checkpoint: undefined }, 28)).toBe('unavailable');
    expect(checkpointMemoryGate({ ...CAPABILITIES, checkpoint_memory: undefined }, 28)).toBe('unavailable');
    expect(checkpointMemoryGate({ ...CAPABILITIES, checkpoint_memory: { version: 2, min_client_version: 28 } }, 28))
      .toBe('unavailable');
    expect(checkpointMemoryGate({ ...CAPABILITIES, durable_checkpoint: { version: 2, min_client_version: 28 } }, 28))
      .toBe('unavailable');
    expect(checkpointMemoryGate({ ...CAPABILITIES, checkpoint_memory: { version: 1, min_client_version: '28' } }, 28))
      .toBe('unavailable');
    expect(checkpointMemoryGate({ ...CAPABILITIES, min_client_version: -1 }, 28)).toBe('unavailable');
    expect(checkpointMemoryGate(null, 28)).toBe('unavailable');
    expect(checkpointMemoryGate(undefined, 28)).toBe('unavailable');
  });

  it('keeps every malformed / wrong-version member closed', () => {
    for (const capability of [
      undefined,
      null,
      [],
      {},
      { try_on_selection: { version: 2, min_client_version: 1 } },
      { try_on_selection: { version: 1, min_client_version: 'x' } },
    ]) {
      expect(parseTryOnSelectionCapability(capability)).toBeNull();
    }
  });

  it('parses the image capability document and its checkpoint_memory member', () => {
    const parsed = parseChatCapabilities(CAPABILITIES);
    expect(parsed?.imageInput.available).toBe(true);
    expect(parsed?.imageOutput.maxImagesPerMessage).toBe(4);
    expect(parsed?.tryOnSelection).toEqual({ version: 1, minClientVersion: 28 });
    expect(parsed?.checkpointMemory).toEqual({ version: 1, minClientVersion: 28 });
    expect(parseChatCapabilities({ ...CAPABILITIES, image_input: {} })).toBeNull();
    const legacy = parseChatCapabilities({
      ...CAPABILITIES,
      checkpoint_memory: undefined,
      durable_messages: { version: 1, min_client_version: 26 },
    });
    expect(legacy?.checkpointMemory).toBeNull();
  });

  it('keeps the app-shell layer gate independent of the protocol gate', () => {
    expect(conversationsEnabledFromCapabilities(CAPABILITIES)).toBe(true);
    expect(conversationsEnabledFromCapabilities({ conversations: { version: 1, enabled: false } })).toBe(false);
    expect(conversationsEnabledFromCapabilities({ conversations: { version: 2, enabled: true } })).toBe(false);
    expect(conversationsEnabledFromCapabilities({})).toBe(false);
    expect(conversationsEnabledFromCapabilities(null)).toBe(false);
  });
});
