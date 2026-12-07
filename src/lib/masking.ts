/**
 * Display masking for the account facts the Client owns at render time.
 *
 * The wire keeps the caller's own email and phone at full fidelity, because the
 * same client prefills its edit form from them and `PUT /users/profile` echoes
 * them back. Masking is therefore a render transform, not a contract: nothing
 * here is ever sent, stored or used to look a value up.
 */

/** The stars every mask uses, so the visual language of a mask is one string. */
const MASK = '***';

/**
 * Keeps the local part and the domain and inserts the mask before the `@`, so a
 * reader recognises the address while the exact mailbox stays unreadable:
 * `user@email.com` renders as `user***@email.com`.
 */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 0) return `${email}${MASK}`;
  return `${email.slice(0, at)}${MASK}${email.slice(at)}`;
}

/**
 * A phone keeps its first three and last four characters, and the middle becomes
 * stars with a floor of two. A value of seven or fewer characters has no middle
 * worth replacing, so it shows only its last two characters instead.
 */
export function maskPhone(phone: string): string {
  if (phone.length === 0) return '';
  if (phone.length <= 7) {
    const visible = Math.min(2, phone.length);
    return `${'*'.repeat(Math.max(2, phone.length - visible))}${phone.slice(-visible)}`;
  }
  return `${phone.slice(0, 3)}${'*'.repeat(Math.max(2, phone.length - 7))}${phone.slice(-4)}`;
}

/**
 * A third-party handle keeps its first two characters; the rest is the mask. The
 * handle never crosses the Service at all — it is read from this session's own
 * token payload and masked here.
 */
export function maskHandle(handle: string): string {
  return `${handle.slice(0, 2)}${MASK}`;
}
