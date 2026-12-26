// @vitest-environment jsdom
//
// Transport-level Allow regression: generated endpoints share the Axios
// instance whose response interceptor retries keyed requests once on a
// no-response error. The Allow path must opt out: one explicit owner action
// makes exactly one Service attempt, a lost response stays unresolved, and only
// an explicit manual retry issues the next (identical) POST.

import {
  AxiosError,
  type AxiosAdapter,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn(), signOut: vi.fn() }));

import { fetchAuthSession } from 'aws-amplify/auth';
import { AllowServiceExecutor } from './service-allow';
import type { FrozenServiceRequest } from './actions-api';

const OUTFIT = '66666666-6666-4666-8666-666666666666';
const SOURCE_IMAGE = '77777777-7777-4777-8777-777777777777';

interface SeenRequest {
  readonly key: string | null;
  readonly version: string | null;
  readonly authorization: string | null;
  readonly contentType: string | null;
  readonly data: unknown;
}

function networkError(config: InternalAxiosRequestConfig): AxiosError {
  return new AxiosError('connection reset', 'ERR_NETWORK', config);
}

function response<T>(config: InternalAxiosRequestConfig, data: T): AxiosResponse<T> {
  return { data, status: 202, statusText: 'Accepted', headers: {}, config };
}

function recorder(): { adapter: AxiosAdapter; seen: SeenRequest[] } {
  const seen: SeenRequest[] = [];
  const adapter: AxiosAdapter = async (config) => {
    seen.push({
      key: config.headers.get('Idempotency-Key') as string | null,
      version: config.headers.get('X-AnyWear-Client-Version') as string | null,
      authorization: config.headers.get('Authorization') as string | null,
      contentType: config.headers.get('Content-Type') as string | null,
      data: typeof config.data === 'string' ? JSON.parse(config.data) : config.data,
    });
    throw networkError(config);
  };
  return { adapter, seen };
}

async function settle<T>(promise: Promise<T>): Promise<T> {
  // Let any would-be interceptor retry reach the adapter before asserting.
  const value = await promise;
  await new Promise((resolve) => setTimeout(resolve, 20));
  return value;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchAuthSession).mockResolvedValue({
    tokens: { accessToken: { toString: () => 'current-owner-bearer' } },
  } as never);
});

describe('#559 Allow transport opt-out', () => {
  it('VTO: a lost response makes exactly one Service attempt and stays unresolved until the explicit retry', async () => {
    const { adapter, seen } = recorder();
    const calls = { count: 0 };
    const flakyAdapter: AxiosAdapter = async (config) => {
      calls.count += 1;
      if (calls.count === 1) return adapter(config);
      seen.push({
        key: config.headers.get('Idempotency-Key') as string | null,
        version: config.headers.get('X-AnyWear-Client-Version') as string | null,
        authorization: config.headers.get('Authorization') as string | null,
        contentType: config.headers.get('Content-Type') as string | null,
        data: typeof config.data === 'string' ? JSON.parse(config.data) : config.data,
      });
      return response(config, { generation_id: 'generation-9', outfit_id: OUTFIT });
    };
    const request: FrozenServiceRequest = {
      method: 'POST',
      path: '/vto/generations',
      idempotency_key: 'allow-key-1',
      body: { outfit_id: OUTFIT },
    };
    const executor = new AllowServiceExecutor({ adapter: flakyAdapter });

    const lost = await settle(executor.execute(request));
    expect(lost).toEqual({ kind: 'unresolved', reason: 'service_response_lost' });
    expect(calls.count).toBe(1);
    expect(seen).toHaveLength(1);

    // Only the explicit manual retry issues the next POST — identical body/key.
    const accepted = await executor.execute(request);
    expect(accepted).toEqual({ kind: 'accepted', effectId: 'generation-9' });
    expect(calls.count).toBe(2);
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[0]).toMatchObject({
      key: 'allow-key-1',
      version: '28',
      authorization: 'Bearer current-owner-bearer',
      data: { outfit_id: OUTFIT },
    });
    expect(seen[0]?.contentType).toContain('application/json');
    expect(calls.count).toBe(2);
  });

  it('wardrobe: a lost response makes exactly one Service attempt and stays unresolved until the explicit retry', async () => {
    const { adapter, seen } = recorder();
    const calls = { count: 0 };
    const flakyAdapter: AxiosAdapter = async (config) => {
      calls.count += 1;
      if (calls.count === 1) return adapter(config);
      seen.push({
        key: config.headers.get('Idempotency-Key') as string | null,
        version: config.headers.get('X-AnyWear-Client-Version') as string | null,
        authorization: config.headers.get('Authorization') as string | null,
        contentType: config.headers.get('Content-Type') as string | null,
        data: typeof config.data === 'string' ? JSON.parse(config.data) : config.data,
      });
      return response(config, { add_id: 'add-9' });
    };
    const request: FrozenServiceRequest = {
      method: 'POST',
      path: '/wardrobe/upload',
      idempotency_key: 'allow-key-2',
      body: { source_image_id: SOURCE_IMAGE },
    };
    const executor = new AllowServiceExecutor({ adapter: flakyAdapter });

    const lost = await settle(executor.execute(request));
    expect(lost).toEqual({ kind: 'unresolved', reason: 'service_response_lost' });
    expect(calls.count).toBe(1);
    expect(seen).toHaveLength(1);

    const accepted = await executor.execute(request);
    expect(accepted).toEqual({ kind: 'accepted', effectId: 'add-9' });
    expect(calls.count).toBe(2);
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[0]).toMatchObject({
      key: 'allow-key-2',
      version: '28',
      authorization: 'Bearer current-owner-bearer',
      data: { source_image_id: SOURCE_IMAGE },
    });
  });

  it('a no-response error is the only case the shared retry would handle; the Allow call never reaches a second attempt', async () => {
    const { adapter, seen } = recorder();
    const executor = new AllowServiceExecutor({ adapter });
    const outcome = await settle(executor.execute({
      method: 'POST',
      path: '/vto/generations',
      idempotency_key: 'allow-key-3',
      body: { wearable_item_ids: [OUTFIT] },
    }));
    expect(outcome).toEqual({ kind: 'unresolved', reason: 'service_response_lost' });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.key).toBe('allow-key-3');
  });
});
