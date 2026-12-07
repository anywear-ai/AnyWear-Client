import { describe, expect, it } from 'vitest';
import {
  readAccountCapabilities,
  readLinkedAccounts,
  thirdPartyAccountNote,
} from './account-capabilities';

describe('readLinkedAccounts', () => {
  it('parses the identities claim when it is a JSON string', () => {
    const payload = {
      identities: '[{"userId":"1056789012345678","providerName":"Google","providerType":"Google"}]',
      'cognito:username': 'Google_1056789012345678',
    };

    expect(readLinkedAccounts(payload)).toEqual([
      { provider: 'Google', handle: '1056789012345678' },
    ]);
  });

  it('accepts an identities claim that is already an array', () => {
    const payload = {
      identities: [{ userId: 'wx-openid-1', providerName: 'WeChat' }],
    };

    expect(readLinkedAccounts(payload)).toEqual([{ provider: 'WeChat', handle: 'wx-openid-1' }]);
  });

  it('falls back to the cognito username prefix when the claim is absent', () => {
    expect(readLinkedAccounts({ 'cognito:username': 'Google_123' })).toEqual([
      { provider: 'Google', handle: '123' },
    ]);
  });

  it('falls back to the username prefix when the claim cannot be parsed', () => {
    expect(readLinkedAccounts({ identities: 'not json', 'cognito:username': 'Google_123' })).toEqual([
      { provider: 'Google', handle: '123' },
    ]);
  });

  it('reports no linked account for an ordinary username', () => {
    expect(readLinkedAccounts({ 'cognito:username': 'test@anywear.local' })).toEqual([]);
    expect(readLinkedAccounts({ 'cognito:username': 'test-user' })).toEqual([]);
  });

  it('reports no linked account for a missing or unusable payload', () => {
    expect(readLinkedAccounts(null)).toEqual([]);
    expect(readLinkedAccounts(undefined)).toEqual([]);
    expect(readLinkedAccounts('Google_123')).toEqual([]);
    expect(readLinkedAccounts({ identities: '[]' })).toEqual([]);
  });
});

describe('readAccountCapabilities', () => {
  it('allows the password change for a session with no linked account', () => {
    expect(readAccountCapabilities({ 'cognito:username': 'test@anywear.local' })).toEqual({
      linkedAccounts: [],
      canChangePassword: true,
    });
  });

  it('withholds the password change when a linked account exists', () => {
    const capabilities = readAccountCapabilities({
      identities: '[{"userId":"1234567890","providerName":"Google"}]',
    });

    expect(capabilities.linkedAccounts).toHaveLength(1);
    expect(capabilities.canChangePassword).toBe(false);
  });
});

describe('thirdPartyAccountNote', () => {
  it('names the provider that manages the account', () => {
    const note = thirdPartyAccountNote('Google');

    expect(note).toContain('managed by Google');
    expect(note).toContain('no password to change');
  });

  it('stays honest when the provider is unknown', () => {
    expect(thirdPartyAccountNote()).toContain('a third-party provider');
  });
});
