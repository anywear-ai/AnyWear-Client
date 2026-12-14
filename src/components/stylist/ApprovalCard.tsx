import {
  isApprovalInterrupt,
  settledFromReplay,
  toolInputFor,
  type ApprovalOutcome,
  type InterruptDecision,
  type MessageLike,
  type OpenInterrupt,
} from '../../lib/chat/interrupts';

// The interrupt cards: one card per open interrupt, plus one settled card per
// decision this surface recorded.
//
// Both halves come from `src/lib/chat/interrupts.ts`, the one application-owned
// interrupt helper (ADR-0045 §10 mitigation 2). This component renders; it never
// assembles a `resume[]`.
//
// A recorded decision outlives the mount that pressed the action: the ids in
// `chatStore.decidedApprovals` render their settled sentence on the next mount
// without asking again, which is what keeps a reload from re-opening a question
// the person already answered. An interrupt that is still open supersedes the
// record, because a reopened question is a live one.

/** The four settled sentences, in the design's own words. */
const SETTLED_LABEL: Record<ApprovalOutcome, string> = {
  approved: 'Approved, waiting for the result',
  rejected: 'Rejected',
  expired: 'This approval expired',
  already_decided: 'No longer available',
  not_found: 'No longer available',
};

function announcementFor(outcome: ApprovalOutcome | undefined, inFlight: boolean, name: string): string {
  if (outcome !== undefined) {
    if (outcome === 'approved') return `Approval approved for ${name}. Waiting for the result.`;
    if (outcome === 'rejected') return `Approval rejected for ${name}.`;
    if (outcome === 'expired') return `Approval expired for ${name}.`;
    return `Approval no longer available for ${name}.`;
  }
  return inFlight ? `Sending your decision for ${name}.` : '';
}

function formatInput(input: unknown): string {
  if (input === undefined || input === null) return '';
  if (typeof input === 'string') return input;
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
}

/** The sentence the card opens with: the producer's own statement, or a fallback. */
function titleFor(interrupt: OpenInterrupt | undefined, settled: boolean): string {
  if (interrupt !== undefined && interrupt.message !== '') return interrupt.message;
  return settled ? 'This tool call' : 'A tool call wants to run';
}

export interface ApprovalCardProps {
  readonly interruptId: string;
  readonly title: string;
  readonly input: unknown;
  readonly inputUnavailable: boolean;
  readonly outcome: ApprovalOutcome | undefined;
  readonly inFlight: boolean;
  /** Whether the card offers `Approve` and `Deny`. A credential park offers neither. */
  readonly decisive: boolean;
  readonly onDecide: (interruptId: string, decision: InterruptDecision) => void;
}

/**
 * One interrupt card, keyed by the public interrupt id.
 *
 * Exactly two actions, both 44px targets, both disabled while a decision is in
 * flight so the card can never send twice. On answer it renders one of the four
 * settled sentences and never stays pressed.
 */
export function ApprovalCard({
  interruptId,
  title,
  input,
  inputUnavailable,
  outcome,
  inFlight,
  decisive,
  onDecide,
}: ApprovalCardProps) {
  const name = title === '' ? 'This tool' : title;
  const inputText = formatInput(input);
  const settled = outcome !== undefined;

  return (
    <div
      data-approval-id={interruptId}
      className="my-2 rounded-lg border border-indigo-200 bg-indigo-50 p-3"
    >
      <p className="text-sm font-semibold text-gray-900">Approval needed</p>
      <p className="mt-1 text-sm text-gray-700">{name}</p>
      {inputUnavailable ? (
        <p className="mt-2 text-xs text-gray-500">The input is unavailable.</p>
      ) : inputText === '' ? null : (
        <pre className="mt-2 overflow-x-auto whitespace-pre-wrap text-xs text-gray-700">{inputText}</pre>
      )}

      {settled ? (
        <p className="mt-2 text-sm font-medium text-gray-700">{SETTLED_LABEL[outcome]}</p>
      ) : decisive ? (
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            disabled={inFlight}
            onClick={() => onDecide(interruptId, 'approve')}
            className="inline-flex h-11 items-center rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Approve
          </button>
          <button
            type="button"
            disabled={inFlight}
            onClick={() => onDecide(interruptId, 'deny')}
            className="inline-flex h-11 items-center rounded-lg border border-gray-300 bg-white px-4 text-sm font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Deny
          </button>
        </div>
      ) : (
        <p className="mt-2 text-xs text-gray-600">
          This conversation needs a fresh sign-in before it can continue.
        </p>
      )}

      <p role="status" className="sr-only">
        {announcementFor(outcome, inFlight, name)}
      </p>
    </div>
  );
}

export interface InterruptCardsProps {
  /** The interrupts the run currently holds open. */
  readonly open: readonly OpenInterrupt[];
  /** The decisions this surface recorded, keyed by interrupt id. */
  readonly decided: Readonly<Record<string, ApprovalOutcome>>;
  /** The decisions a submission is in flight for. */
  readonly inFlight: readonly string[];
  /** The thread's messages, read for the tool input the stream already delivered. */
  readonly messages: readonly MessageLike[];
  readonly onDecide: (interruptId: string, decision: InterruptDecision) => void;
}

/**
 * Every card the transcript shows, in one list.
 *
 * Open interrupts come first, in the order the run named them, so a decision's
 * position does not move while the answer is in flight. Recorded decisions that
 * no longer have an open interrupt follow, settled — that is what makes the
 * sentence outlive the mount that produced it.
 *
 * Expiry is not judged here: a card is only ever settled by a recorded outcome,
 * and the `expired` outcome is written where the clock is read (the page, on a
 * press, and the refusal a resume reports), so the render is a pure function of
 * its props.
 */
export function InterruptCards({
  open,
  decided,
  inFlight,
  messages,
  onDecide,
}: InterruptCardsProps) {
  const openIds = new Set(open.map((interrupt) => interrupt.id));
  const settledOnly = Object.keys(decided).filter((id) => !openIds.has(id)).sort();
  if (open.length === 0 && settledOnly.length === 0) return null;

  return (
    <div data-interrupt-cards="true" className="flex flex-col">
      {open.map((interrupt) => {
        const input = toolInputFor(messages, interrupt.toolCallId);
        // A recorded decision wins; otherwise the replayed part settles the card
        // — a denial it already carries renders `Rejected`, and any other final
        // result means the question is gone.
        const settled = decided[interrupt.id] ?? settledFromReplay(messages, interrupt.toolCallId) ?? undefined;
        return (
          <ApprovalCard
            key={interrupt.id}
            interruptId={interrupt.id}
            title={titleFor(interrupt, false)}
            input={input.input}
            inputUnavailable={interrupt.toolCallId !== null && !input.found}
            // A recorded decision settles the card from its first paint, even
            // while the run still names the interrupt as open: the record is what
            // the person was told, and it outlives the mount that produced it.
            outcome={settled}
            inFlight={inFlight.includes(interrupt.id)}
            decisive={isApprovalInterrupt(interrupt)}
            onDecide={onDecide}
          />
        );
      })}
      {settledOnly.map((id) => (
        <ApprovalCard
          key={id}
          interruptId={id}
          title={titleFor(undefined, true)}
          input={undefined}
          inputUnavailable={false}
          outcome={decided[id]}
          inFlight={false}
          decisive={false}
          onDecide={onDecide}
        />
      ))}
    </div>
  );
}
