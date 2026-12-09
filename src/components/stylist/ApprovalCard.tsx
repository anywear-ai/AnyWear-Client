import type { ApprovalDecision } from '../../lib/chat-approvals';
import type { ApprovalOutcome } from '../../hooks/useAgentChat';

/** The four settled states, in the design's own words. */
const SETTLED_LABEL: Record<ApprovalOutcome, string> = {
  approved: 'Approved, waiting for the result',
  rejected: 'Rejected',
  expired: 'This approval expired',
  already_decided: 'No longer available',
  not_found: 'No longer available',
};

function announcementFor(outcome: ApprovalOutcome | undefined, inFlight: boolean, toolName: string): string {
  if (outcome !== undefined) {
    if (outcome === 'approved') return `Approval approved for ${toolName}. Waiting for the result.`;
    if (outcome === 'rejected') return `Approval rejected for ${toolName}.`;
    if (outcome === 'expired') return `Approval expired for ${toolName}.`;
    return `Approval no longer available for ${toolName}.`;
  }
  return inFlight ? `Sending your decision for ${toolName}.` : '';
}

function formatInput(input: unknown): string {
  if (input === undefined) return '';
  if (typeof input === 'string') return input;
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
}

interface ApprovalCardProps {
  approvalId: string;
  toolName: string;
  input: unknown;
  inputUnavailable: boolean;
  specialist: string | null;
  outcome: ApprovalOutcome | undefined;
  inFlight: boolean;
  onDecide: (approvalId: string, decision: ApprovalDecision) => void;
}

/**
 * One pending decision, keyed by `approvalId`.
 *
 * The card is rendered from the stream, so it names the tool and the input the
 * stream already delivered; the specialist is only shown when the child run that
 * owns the approval is known. A decision sends one request and the card settles
 * into one of four states — it never stays pressed.
 */
export default function ApprovalCard({
  approvalId,
  toolName,
  input,
  inputUnavailable,
  specialist,
  outcome,
  inFlight,
  onDecide,
}: ApprovalCardProps) {
  const name = toolName === '' ? 'This tool' : toolName;
  const inputText = formatInput(input);
  const settled = outcome !== undefined;

  return (
    <div
      data-approval-id={approvalId}
      className="my-2 rounded-lg border border-indigo-200 bg-indigo-50 p-3"
    >
      <p className="text-sm font-semibold text-gray-900">Approval needed</p>
      <p className="mt-1 text-sm text-gray-700">{name} wants to run.</p>
      {specialist !== null ? (
        <p className="mt-1 text-xs text-gray-500">Waiting on {specialist}.</p>
      ) : null}
      {inputUnavailable ? (
        <p className="mt-2 text-xs text-gray-500">The input is unavailable.</p>
      ) : inputText === '' ? null : (
        <pre className="mt-2 overflow-x-auto whitespace-pre-wrap text-xs text-gray-700">{inputText}</pre>
      )}

      {settled ? (
        <p className="mt-2 text-sm font-medium text-gray-700">{SETTLED_LABEL[outcome]}</p>
      ) : (
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            disabled={inFlight}
            onClick={() => onDecide(approvalId, 'approve')}
            className="inline-flex h-11 items-center rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Approve
          </button>
          <button
            type="button"
            disabled={inFlight}
            onClick={() => onDecide(approvalId, 'reject')}
            className="inline-flex h-11 items-center rounded-lg border border-gray-300 bg-white px-4 text-sm font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Deny
          </button>
        </div>
      )}

      <p role="status" className="sr-only">
        {announcementFor(outcome, inFlight, name)}
      </p>
    </div>
  );
}
