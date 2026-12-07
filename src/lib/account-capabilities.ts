/**
 * The account capabilities a Cognito ID token states, read without React.
 *
 * The identity facts stay in Cognito: which external provider vouches for this
 * session and whether the pool holds a password for it are both claims on the
 * caller's own token. Nothing here reaches the Service — the third-party handle
 * never crosses it at all — so these helpers are pure readers of one payload.
 */

/** One external account the signed-in identity is linked to. */
export interface LinkedAccount {
  provider: string;
  handle: string;
}

export interface AccountCapabilities {
  linkedAccounts: LinkedAccount[];
  canChangePassword: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * The provider a Cognito username's prefix names. Federated identities are
 * stored as `<provider>_<subject>` (`Google_123`), so the prefix is the one
 * statement of the provider available when the token carries no `identities`
 * claim. A plain username or an email address has no such prefix.
 */
function providerFromUsername(username: string): LinkedAccount | null {
  const separator = username.indexOf('_');
  if (separator < 2) return null;

  const provider = username.slice(0, separator);
  const handle = username.slice(separator + 1);
  if (!/^[A-Z][A-Za-z]*$/.test(provider)) return null;
  if (handle.length === 0) return null;
  if (handle.includes('@') || /\s/.test(handle)) return null;

  return { provider, handle };
}

/** `identities` is a JSON string or an already-parsed array of identity objects. */
function parseIdentities(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  const serialized = nonEmptyString(value);
  if (serialized === null) return null;

  try {
    const parsed: unknown = JSON.parse(serialized);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function toLinkedAccount(identity: unknown): LinkedAccount | null {
  if (!isRecord(identity)) return null;

  const provider =
    nonEmptyString(identity.providerName) ??
    nonEmptyString(identity.providerType) ??
    nonEmptyString(identity.provider);
  const handle =
    nonEmptyString(identity.userId) ??
    nonEmptyString(identity.providerUserId) ??
    nonEmptyString(identity.sub) ??
    nonEmptyString(identity.handle);

  if (provider === null || handle === null) return null;
  return { provider, handle };
}

/**
 * The external accounts the token links, from the `identities` claim. When the
 * claim is absent or unreadable, a federated `cognito:username` prefix is the
 * fallback; a session with neither has no linked account.
 */
export function readLinkedAccounts(payload: unknown): LinkedAccount[] {
  if (!isRecord(payload)) return [];

  const identities = parseIdentities(payload.identities);
  if (identities !== null) {
    const parsed = identities
      .map(toLinkedAccount)
      .filter((account): account is LinkedAccount => account !== null);
    if (parsed.length > 0) return parsed;
  }

  const username = nonEmptyString(payload['cognito:username']) ?? nonEmptyString(payload.username);
  if (username === null) return [];

  const prefixed = providerFromUsername(username);
  return prefixed === null ? [] : [prefixed];
}

/**
 * What the account page may offer. A session with a linked external account has
 * no password this app can change, so the password entry is withheld and the
 * provider-managed note takes its place.
 */
export function readAccountCapabilities(payload: unknown): AccountCapabilities {
  const linkedAccounts = readLinkedAccounts(payload);
  return { linkedAccounts, canChangePassword: linkedAccounts.length === 0 };
}

/**
 * The one sentence both the account page and the password dialog render when the
 * session is federated, so the replacement copy is stated once.
 */
export function thirdPartyAccountNote(provider?: string): string {
  const owner = provider !== undefined && provider.length > 0 ? provider : 'a third-party provider';
  return `This account is managed by ${owner}, so there is no password to change here. Manage your password with ${owner}.`;
}
