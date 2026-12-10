import { ChatTransportError, chatFetch } from './chat/sse';

// The approvals REST pair. Only the decision is sent; the card's content — the
// tool name and the input — comes from the stream, because `GET /chat/approvals`
// carries no tool input and omits expired rows.

/** The two decisions `POST /chat/approvals/{id}` accepts. */
export type ApprovalDecision = 'approve' | 'reject';

/**
 * What a decision did.
 *
 * `accepted` is continuation, not completion: the response records the decision
 * and the caller then tails the run's events. The three refusals settle the card.
 */
export type SubmitApprovalResult =
  | { readonly kind: 'accepted'; readonly approvalId: string; readonly resumed: boolean }
  | { readonly kind: 'expired' }
  | { readonly kind: 'already_decided' }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'unauthorized' }
  | { readonly kind: 'unavailable'; readonly codes: string[] }
  | { readonly kind: 'unknown'; readonly status: number | null };

/**
 * The card's settled states, keyed by `approvalId`.
 *
 * The store owns the type because it persists the record; the hook re-exports it
 * so the card components keep importing it from one place.
 */
export type ApprovalOutcome = 'approved' | 'rejected' | 'expired' | 'already_decided' | 'not_found';

/** One pending approval, as the reconciliation read reports it. */
export interface PendingApproval {
  readonly id: string;
  readonly runId: string;
  readonly childRunId: string | null;
  readonly specialist: string | null;
  readonly toolName: string;
  readonly argsHash: string;
  readonly expiresAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** The body of a decision, without a `reason` key when the caller has none. */
function decisionBody(decision: ApprovalDecision, reason?: string): string {
  const body: { decision: ApprovalDecision; reason?: string } = { decision };
  if (reason !== undefined) body.reason = reason;
  return JSON.stringify(body);
}

/**
 * Sends exactly one decision.
 *
 * One request per press: the caller owns the in-flight guard, and this function
 * never retries. A replayed decision is refused by the approval's own state and
 * never executes an effect twice, so a retry could only add noise.
 */
export async function submitApproval(
  approvalId: string,
  decision: ApprovalDecision,
  reason?: string,
): Promise<SubmitApprovalResult> {
  let response: Response;
  try {
    response = await chatFetch(`/chat/approvals/${approvalId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: decisionBody(decision, reason),
    });
  } catch (error) {
    if (!(error instanceof ChatTransportError)) throw error;
    return failureFrom(error);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  return {
    kind: 'accepted',
    approvalId,
    resumed: isRecord(body) && body.resumed === true,
  };
}

/** The typed result for a refused decision. */
function failureFrom(error: ChatTransportError): SubmitApprovalResult {
  const status = error.status;
  if (status === 409) {
    if (error.code === 'approval_expired') return { kind: 'expired' };
    if (error.code === 'approval_already_decided') return { kind: 'already_decided' };
    return { kind: 'unknown', status };
  }
  if (status === 404) return { kind: 'not_found' };
  if (status === 422) return { kind: 'invalid' };
  if (status === 401 || status === 403) return { kind: 'unauthorized' };
  if (status !== null && status >= 500) {
    return { kind: 'unavailable', codes: error.codes ?? (error.code === null ? [] : [error.code]) };
  }
  return { kind: 'unknown', status };
}

/**
 * The approvals still alive for this person.
 *
 * This read is reconciliation only. It says whether an `approvalId` the pointer
 * remembers is still pending; it never produces a card, because it carries no
 * tool input.
 */
export async function listPendingApprovals(): Promise<PendingApproval[]> {
  const response = await chatFetch('/chat/approvals', {
    headers: { Accept: 'application/json' },
  });

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return [];
  }
  if (!isRecord(body) || !Array.isArray(body.approvals)) return [];

  const approvals: PendingApproval[] = [];
  for (const entry of body.approvals) {
    if (!isRecord(entry)) continue;
    const id = textOf(entry.id);
    if (id === null) continue;
    approvals.push({
      id,
      runId: textOf(entry.run_id) ?? '',
      childRunId: textOf(entry.child_run_id),
      specialist: textOf(entry.specialist),
      toolName: textOf(entry.tool_name) ?? '',
      argsHash: textOf(entry.args_hash) ?? '',
      expiresAt: textOf(entry.expires_at) ?? '',
    });
  }
  return approvals;
}
