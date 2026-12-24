import { describe, expect, it, vi } from 'vitest';

import type { GetOutfits200OutfitsItem } from '../../api/model/getOutfits200OutfitsItem';
import type { GetWardrobe200Item } from '../../api/model/getWardrobe200Item';
import {
  START_VTO_MAX_GARMENTS,
  VTO_CREDIT_COST,
  VtoSelectionRevisionClient,
  currentExplicitGateIds,
  garmentName,
  isExplicitSelectionArgs,
  isOrderedWearableIds,
  parseVtoSelectionRevisionResponse,
  vtoGarmentChoices,
  vtoOutfitChoices,
  vtoSelectionRevisionPath,
  type VtoApprovalSummary,
} from './vto-selection';

const RUN = '22222222-2222-4222-8222-222222222222';
const OUTFIT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OUTFIT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const D = '44444444-4444-4444-8444-444444444444';
const E = '55555555-5555-4555-8555-555555555555';
const F = '66666666-6666-4666-8666-666666666666';

const MESSAGE = 'Try on saved Outfit "Weekend Casual" — 2 garments: White Shirt, Blue Jeans. '
  + 'One daily AI credit is the estimated cost when you choose Allow. '
  + 'The virtual try-on starts only when you choose Allow. Nothing is generated or charged without your approval.';

function summary(overrides: Partial<VtoApprovalSummary> = {}): VtoApprovalSummary {
  return {
    kind: 'outfit',
    outfit_name: 'Weekend Casual',
    outfit_display_name: 'Weekend Casual',
    items: [
      { id: A, name: 'White Shirt', display_name: 'White Shirt', category: 'Top', archived: false, has_image: true },
      { id: B, name: 'Blue Jeans', display_name: 'Blue Jeans', category: 'Bottom', archived: false, has_image: true },
    ],
    item_count: 2,
    reuse: 'saved_outfit',
    credit_cost: 'one daily AI credit',
    message: MESSAGE,
    ...overrides,
  };
}

function revision(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    approval_id: 'approval-2',
    tool_call_id: 'call-1',
    summary: summary(),
    credit_cost: 'one daily AI credit',
    expires_at: '2030-01-01T00:00:00.000Z',
    last_seq: 42,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function client(fetchMock: (url: string, init: RequestInit) => Promise<Response>) {
  return new VtoSelectionRevisionClient({
    baseUrl: 'http://agent.test/',
    clientVersion: 24,
    getAuthToken: async () => 'access-token',
    fetch: fetchMock,
  });
}

describe('#529 explicit-selection gate predicate', () => {
  it('accepts exactly one explicit selector and refuses a legacy zero-argument call', () => {
    expect(isExplicitSelectionArgs({ outfit_id: OUTFIT })).toBe(true);
    expect(isExplicitSelectionArgs({ wearable_item_ids: [A, B, C] })).toBe(true);
    expect(isExplicitSelectionArgs({ wearable_item_ids: [A] })).toBe(true);
    expect(isExplicitSelectionArgs({})).toBe(false);
    expect(isExplicitSelectionArgs({ item: 'coat' })).toBe(false);
    expect(isExplicitSelectionArgs({ outfit_id: OUTFIT, wearable_item_ids: [A] })).toBe(false);
    expect(isExplicitSelectionArgs({ outfit_id: OUTFIT, prompt: 'make it red' })).toBe(false);
    expect(isExplicitSelectionArgs({ outfit_id: 'not-a-uuid' })).toBe(false);
    expect(isExplicitSelectionArgs({ outfit_id: OUTFIT.toUpperCase() })).toBe(false);
    expect(isExplicitSelectionArgs({ wearable_item_ids: [] })).toBe(false);
    expect(isExplicitSelectionArgs({ wearable_item_ids: [A, A] })).toBe(false);
    expect(isExplicitSelectionArgs({ wearable_item_ids: [A, B, C, D, E, F] })).toBe(false);
    expect(isExplicitSelectionArgs({ wearable_item_ids: [A, 'nope'] })).toBe(false);
    expect(isExplicitSelectionArgs(null)).toBe(false);
    expect(isExplicitSelectionArgs([])).toBe(false);
  });

  it('accepts 1–5 ordered distinct garment ids and refuses the rest', () => {
    expect(isOrderedWearableIds([A, B, C, D, E])).toBe(true);
    expect(isOrderedWearableIds([A, B, C, D, E, F])).toBe(false);
    expect(isOrderedWearableIds([])).toBe(false);
    expect(isOrderedWearableIds([A, A])).toBe(false);
    expect(isOrderedWearableIds('outfit-id')).toBe(false);
    expect(START_VTO_MAX_GARMENTS).toBe(5);
  });

  it('lists only current explicit root-level gate approval ids', () => {
    const part = (id: string, args: unknown, approval: Record<string, unknown> = {}) => ({
      type: 'tool-call',
      toolName: 'start_vto',
      toolCallId: 'call-tt',
      args,
      approval: { id, ...approval },
    });
    const messages = [
      {
        role: 'assistant',
        content: [
          part('approval-1', { outfit_id: OUTFIT }),
          part('approval-settled', { outfit_id: OUTFIT }, { approved: true }),
          part('approval-expired', { outfit_id: OUTFIT }, { resolution: 'expired' }),
          part('approval-legacy', {}),
          part('approval-other-tool', { outfit_id: OUTFIT }),
          { type: 'text', text: 'hi' },
        ],
      },
      {
        role: 'assistant',
        content: [part('approval-2', { wearable_item_ids: [A, B] })],
      },
      {
        role: 'user',
        content: [part('approval-nested-user', { outfit_id: OUTFIT })],
      },
    ];
    messages[0]!.content[4] = {
      ...messages[0]!.content[4]!,
      toolName: 'list_tryon_candidates',
    } as (typeof messages[0]['content'])[number];

    expect(currentExplicitGateIds(messages)).toEqual(['approval-1', 'approval-2']);
    expect(currentExplicitGateIds([])).toEqual([]);
    expect(currentExplicitGateIds([{ role: 'assistant', content: 'not a list' }])).toEqual([]);
  });
});

describe('#529 selection revision response', () => {
  it('parses the exact 200 contract', () => {
    const parsed = parseVtoSelectionRevisionResponse(revision());
    expect(parsed).toMatchObject({
      approval_id: 'approval-2',
      tool_call_id: 'call-1',
      credit_cost: 'one daily AI credit',
      expires_at: '2030-01-01T00:00:00.000Z',
      last_seq: 42,
    });
    expect(parsed?.summary).toEqual(summary());
    expect(VTO_CREDIT_COST).toBe('one daily AI credit');
  });

  it.each([
    ['a non-object', null],
    ['a missing approval id', revision({ approval_id: '' })],
    ['a missing tool call id', revision({ tool_call_id: undefined })],
    ['a wrong top-level credit cost', revision({ credit_cost: 'two credits' })],
    ['an unreadable expiry', revision({ expires_at: 'not-a-date' })],
    ['a fractional last sequence', revision({ last_seq: 1.5 })],
    ['a negative last sequence', revision({ last_seq: -1 })],
    ['a missing summary', revision({ summary: null })],
    ['a wrong kind', revision({ summary: summary({ kind: 'wardrobe' as 'outfit' }) })],
    ['a wrong reuse label', revision({ summary: summary({ reuse: 'maybe' as 'saved_outfit' }) })],
    ['a wrong summary credit cost', revision({ summary: summary({ credit_cost: 'two credits' as 'one daily AI credit' }) })],
    ['an empty message', revision({ summary: summary({ message: '' }) })],
    ['a non-integer item count', revision({ summary: summary({ item_count: 1.5 }) })],
    ['a malformed member', revision({ summary: summary({ items: [{ id: A }] as never }) })],
  ])('refuses %s as a lost response', (_label, body) => {
    expect(parseVtoSelectionRevisionResponse(body)).toBeNull();
  });
});

describe('#529 selection revision client', () => {
  it('sends only {mode:"outfit", outfit_id} with bearer and client version', async () => {
    const fetchMock = vi.fn(async (...args: [string, RequestInit]) => {
      void args;
      return jsonResponse(revision());
    });
    const outcome = await client(fetchMock).revise(RUN, 'approval-1', { mode: 'outfit', outfit_id: OUTFIT });
    expect(outcome.kind).toBe('revised');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`http://agent.test/chat/runs/${RUN}/approvals/approval-1/selection`);
    expect(vtoSelectionRevisionPath(RUN, 'approval-1')).toBe(
      `/chat/runs/${RUN}/approvals/approval-1/selection`,
    );
    expect(init.method).toBe('POST');
    const headers = new Headers(init.headers);
    expect(headers.get('authorization')).toBe('Bearer access-token');
    expect(headers.get('x-anywear-client-version')).toBe('24');
    expect(headers.get('accept')).toBe('application/json');
    expect(headers.get('content-type')).toBe('application/json');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toEqual({ mode: 'outfit', outfit_id: OUTFIT });
    expect(Object.keys(body).sort()).toEqual(['mode', 'outfit_id']);
    expect(body.approved).toBeUndefined();
    expect(body.reason).toBeUndefined();
  });

  it('sends only the ordered {mode:"items", wearable_item_ids} selector', async () => {
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      void url;
      void init;
      return jsonResponse(revision({
        summary: summary({ kind: 'garments', outfit_name: null, outfit_display_name: null }),
      }));
    });
    const outcome = await client(fetchMock).revise(RUN, 'approval-1', {
      mode: 'items',
      wearable_item_ids: [C, A, B],
    });
    expect(outcome.kind).toBe('revised');
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1].body)) as Record<string, unknown>;
    expect(body).toEqual({ mode: 'items', wearable_item_ids: [C, A, B] });
    expect(Object.keys(body).sort()).toEqual(['mode', 'wearable_item_ids']);
  });

  it('returns invalid for both 400 shapes and keeps the server message', async () => {
    const invalidRequest = await client(async () => jsonResponse({
      error: 'invalid_request', reason: 'extra_fields', message: 'too many fields',
    }, 400)).revise(RUN, 'approval-1', { mode: 'outfit', outfit_id: OUTFIT });
    expect(invalidRequest).toEqual({
      kind: 'invalid',
      error: 'invalid_request',
      reason: 'extra_fields',
      message: 'too many fields',
    });

    const selectionInvalid = await client(async () => jsonResponse({
      error: 'selection_invalid', reason: 'garment_archived', message: 'garment is archived',
    }, 400)).revise(RUN, 'approval-1', { mode: 'items', wearable_item_ids: [A] });
    expect(selectionInvalid).toEqual({
      kind: 'invalid',
      error: 'selection_invalid',
      reason: 'garment_archived',
      message: 'garment is archived',
    });
  });

  it('classifies 404, 409, 503 and a lost response without throwing', async () => {
    const notFound = await client(async () => jsonResponse({ error: 'not_found' }, 404))
      .revise(RUN, 'approval-1', { mode: 'outfit', outfit_id: OUTFIT });
    expect(notFound).toEqual({ kind: 'not_found' });

    const conflict = await client(async () => jsonResponse({
      error: 'selection_conflict', reason: 'approval_superseded',
    }, 409)).revise(RUN, 'approval-1', { mode: 'outfit', outfit_id: OUTFIT });
    expect(conflict).toEqual({ kind: 'conflict', reason: 'approval_superseded' });

    const unavailable = await client(async () => jsonResponse({
      error: 'service_unavailable', reason: 'service_error', message: 'try on service unavailable',
    }, 503)).revise(RUN, 'approval-1', { mode: 'outfit', outfit_id: OUTFIT });
    expect(unavailable).toMatchObject({
      kind: 'unavailable', status: 503, error: 'service_unavailable', reason: 'service_error',
    });

    const lost = await client(async () => { throw new TypeError('network dropped'); })
      .revise(RUN, 'approval-1', { mode: 'outfit', outfit_id: OUTFIT });
    expect(lost).toEqual({
      kind: 'unavailable', status: null, error: null, reason: null, message: null,
    });

    const malformedSuccess = await client(async () => jsonResponse({ approval_id: 'x' }, 200))
      .revise(RUN, 'approval-1', { mode: 'outfit', outfit_id: OUTFIT });
    expect(malformedSuccess.kind).toBe('unavailable');
    expect(malformedSuccess.kind === 'unavailable' && malformedSuccess.status).toBe(200);
  });

  it('accepts only HTTP 200 as a selection revision success', async () => {
    for (const status of [201, 202]) {
      const outcome = await client(async () => jsonResponse(revision(), status))
        .revise(RUN, 'approval-1', { mode: 'outfit', outfit_id: OUTFIT });
      expect(outcome.kind).toBe('unavailable');
      expect(outcome.kind === 'unavailable' && outcome.status).toBe(status);
    }
  });
});

describe('#529 picker options are real owner rows with explicit reasons', () => {
  function item(id: string, name: string | null, extra: Record<string, unknown> = {}): GetWardrobe200Item {
    return {
      id,
      ownerId: 'owner',
      name,
      images: [{ imageId: 'image-1', url: 'https://example.test/unsigned-placeholder-work' }],
      category: 'Top',
      taggingStatus: 'ready',
      taggingStateVersion: 1,
      taggingErrorCode: null,
      taggingErrorMessage: null,
      weatherTags: null,
      styleAttributes: null,
      isPublic: false,
      imageEmbedding: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      archivedAt: null,
      ...extra,
    } as unknown as GetWardrobe200Item;
  }

  function outfit(
    id: string,
    name: string | null,
    members: readonly { id: string; name?: string | null; archivedAt?: string | null; images?: unknown[] }[],
  ): GetOutfits200OutfitsItem {
    return {
      id,
      userId: 'owner',
      name,
      createdAt: '2026-01-01T00:00:00.000Z',
      wearableItems: members.map((member) => ({
        id: member.id,
        name: member.name ?? 'Wardrobe item',
        category: 'Top',
        images: member.images ?? [{ imageId: 'img', url: 'https://example.test/signed' }],
        archivedAt: member.archivedAt ?? null,
      })),
    } as unknown as GetOutfits200OutfitsItem;
  }

  it('keeps every garment visible, appends archived rows, and disables invalid ones with a reason', () => {
    const choices = vtoGarmentChoices(
      [
        item(A, 'White Shirt'),
        item(B, null),
        item(C, 'Image-less coat', { images: [] }),
      ],
      [
        item(D, 'Archived jacket', { archivedAt: '2026-02-01T00:00:00.000Z' }),
        item(A, 'Duplicate active row'),
      ],
    );
    expect(choices.map((choice) => choice.id)).toEqual([A, B, C, D]);
    expect(choices[0]).toEqual({ id: A, name: 'White Shirt', eligible: true, reason: null });
    expect(choices[1]).toEqual({ id: B, name: 'Wardrobe item', eligible: true, reason: null });
    expect(choices[2]).toMatchObject({ eligible: false, reason: 'This piece has no image yet.' });
    expect(choices[3]).toMatchObject({ eligible: false, reason: 'This piece is in the Storage Box.' });
    expect(garmentName('  Spaced   out \n name ')).toBe('Spaced out name');
    expect(garmentName(null)).toBe('Wardrobe item');
  });

  it('keeps invalid saved Outfits visible with their real member names and reasons', () => {
    const choices = vtoOutfitChoices([
      outfit(OUTFIT, 'Weekend Casual', [
        { id: A, name: 'White Shirt' },
        { id: B, name: 'Blue Jeans' },
      ]),
      outfit(OUTFIT_B, null, [{ id: C, name: 'Coat', archivedAt: '2026-02-01T00:00:00.000Z' }]),
    ]);
    expect(choices[0]).toMatchObject({
      id: OUTFIT,
      name: 'Weekend Casual',
      count: 2,
      memberNames: ['White Shirt', 'Blue Jeans'],
      eligible: true,
      reason: null,
    });
    expect(choices[1]).toMatchObject({
      id: OUTFIT_B,
      name: 'Untitled Outfit',
      count: 1,
      eligible: false,
      reason: 'This outfit includes an archived piece.',
    });
  });
});
