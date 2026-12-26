import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  postVtoGenerations: vi.fn(),
  postWardrobeUpload: vi.fn(),
}));

vi.mock('../../api/endpoints/vto/vto', () => ({
  postVtoGenerations: api.postVtoGenerations,
}));
vi.mock('../../api/endpoints/wardrobe/wardrobe', () => ({
  postWardrobeUpload: api.postWardrobeUpload,
}));

import { AllowServiceExecutor } from './service-allow';
import type { FrozenServiceRequest } from './actions-api';

const OUTFIT = '66666666-6666-4666-8666-666666666666';
const SOURCE_IMAGE = '77777777-7777-4777-8777-777777777777';

const vto: FrozenServiceRequest = {
  method: 'POST',
  path: '/vto/generations',
  idempotency_key: 'ordinary-service-key',
  body: { outfit_id: OUTFIT },
};

function failure(status?: number): Error {
  return Object.assign(new Error(status === undefined ? 'network down' : 'request failed'), {
    ...(status === undefined ? {} : { response: { status } }),
  });
}

beforeEach(() => {
  api.postVtoGenerations.mockReset();
  api.postWardrobeUpload.mockReset();
});

describe('#559 direct Service Allow execution', () => {
  it('calls the generated VTO endpoint directly with the frozen body and frozen ordinary Idempotency-Key', async () => {
    api.postVtoGenerations.mockResolvedValue({ generation_id: 'generation-9', outfit_id: OUTFIT });
    const outcome = await new AllowServiceExecutor().execute(vto);
    expect(outcome).toEqual({ kind: 'accepted', effectId: 'generation-9' });
    expect(api.postVtoGenerations).toHaveBeenCalledTimes(1);
    expect(api.postVtoGenerations).toHaveBeenCalledWith(
      vto.body,
      {
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'ordinary-service-key' },
        anywearNoNetworkRetry: true,
      },
      undefined,
    );
    expect(api.postWardrobeUpload).not.toHaveBeenCalled();
  });

  it('sends the exact frozen wardrobe source_image_id body and reads its add_id effect id', async () => {
    api.postWardrobeUpload.mockResolvedValue({ add_id: 'add-4' });
    const request: FrozenServiceRequest = {
      method: 'POST',
      path: '/wardrobe/upload',
      idempotency_key: 'wardrobe-key',
      body: { source_image_id: SOURCE_IMAGE },
    };
    const outcome = await new AllowServiceExecutor().execute(request);
    expect(outcome).toEqual({ kind: 'accepted', effectId: 'add-4' });
    expect(api.postWardrobeUpload).toHaveBeenCalledWith(
      { source_image_id: SOURCE_IMAGE },
      {
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'wardrobe-key' },
        anywearNoNetworkRetry: true,
      },
      undefined,
    );
    expect(api.postVtoGenerations).not.toHaveBeenCalled();
  });

  it.each([
    [409, 'service_conflict'],
    [503, 'service_http_503'],
    [422, 'service_http_422'],
    [500, 'service_http_500'],
  ])('keeps HTTP %i unresolved (%s) without retrying or claiming acceptance', async (status, reason) => {
    api.postVtoGenerations.mockRejectedValueOnce(failure(status));
    const outcome = await new AllowServiceExecutor().execute(vto);
    expect(outcome).toEqual({ kind: 'unresolved', reason, status });
    expect(api.postVtoGenerations).toHaveBeenCalledTimes(1);
  });

  it('keeps a lost network response unresolved without a second call', async () => {
    api.postVtoGenerations.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const outcome = await new AllowServiceExecutor().execute(vto);
    expect(outcome).toEqual({ kind: 'unresolved', reason: 'service_response_lost' });
    expect(api.postVtoGenerations).toHaveBeenCalledTimes(1);
  });

  it('does not treat a malformed 2xx as accepted', async () => {
    api.postVtoGenerations.mockResolvedValueOnce({ outfit_id: OUTFIT });
    expect(await new AllowServiceExecutor().execute(vto)).toEqual({
      kind: 'unresolved', reason: 'unexpected_service_response',
    });
    api.postWardrobeUpload.mockResolvedValueOnce({ itemId: 'old-reservation-branch' });
    expect(await new AllowServiceExecutor().execute({
      method: 'POST', path: '/wardrobe/upload', idempotency_key: 'k', body: { source_image_id: SOURCE_IMAGE },
    })).toEqual({ kind: 'unresolved', reason: 'unexpected_service_response' });
  });

  it('rejects a frozen body that is not the exact allowlisted Service shape before any call', async () => {
    expect(await new AllowServiceExecutor().execute({ ...vto, body: { prompt: 'free text' } })).toEqual({
      kind: 'unresolved', reason: 'invalid_frozen_body',
    });
    expect(await new AllowServiceExecutor().execute({
      method: 'POST',
      path: '/wardrobe/upload',
      idempotency_key: 'k',
      body: { source_image_id: SOURCE_IMAGE, credits: 5 },
    })).toEqual({ kind: 'unresolved', reason: 'invalid_frozen_body' });
    expect(await new AllowServiceExecutor().execute({ ...vto, path: '/chat/actions/x' as '/vto/generations' })).toEqual({
      kind: 'unresolved', reason: 'unsupported_service_path',
    });
    expect(api.postVtoGenerations).not.toHaveBeenCalled();
    expect(api.postWardrobeUpload).not.toHaveBeenCalled();
  });
});
