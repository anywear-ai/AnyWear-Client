import { fetchAuthSession } from 'aws-amplify/auth';

import { useAuthStore } from '../../store/authStore';

// The chat surface's access seam: the API origin, the signed-in Cognito bearer
// and the one confirmed-session-end handoff. No token is persisted, logged or
// reused after the request that resolved it.

/** The origin the chat surface talks to when the build names none. */
const DEFAULT_BASE_URL = 'http://localhost:3000';

/** The API origin this build uses, without a trailing slash. */
export function chatBaseUrl(): string {
  const configured = import.meta.env?.VITE_API_BASE_URL as string | undefined;
  return (configured === undefined || configured === '' ? DEFAULT_BASE_URL : configured).replace(/\/$/, '');
}

/** The default bearer-token provider: the signed-in Amplify session's access token. */
export async function amplifyAccessToken(): Promise<string> {
  const session = await fetchAuthSession();
  const token = session.tokens?.accessToken?.toString();
  if (token === undefined || token === '') throw new Error('No access token is available for chat');
  return token;
}

/**
 * The one confirmed-session-end handoff: sign out (the single chat reset
 * boundary clears the per-subject records, drafts, runtime state, image URL
 * cache and chat queries) and hand the document to the sign-in route.
 */
export async function endUnauthorizedChatSession(): Promise<void> {
  await useAuthStore.getState().logout().catch(() => undefined);
  if (typeof window !== 'undefined') window.location.href = '/login';
}
