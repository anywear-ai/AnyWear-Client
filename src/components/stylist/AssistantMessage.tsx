import type { ApprovalDecision } from '../../lib/chat-approvals';
import type { ChatAssistantMessage, ApprovalOutcome } from '../../hooks/useAgentChat';
import { approvalSettledFrom } from '../../lib/chat/fold';
import ApprovalCard from './ApprovalCard';
import ChatMarkdown from './ChatMarkdown';
import ThinkingBlock from './ThinkingBlock';
import ToolCallCard from './ToolCallCard';

const SUBAGENT_STATE_LABEL = {
  started: 'is working...',
  completed: 'finished.',
  failed: 'failed.',
  interrupted: 'was interrupted.',
} as const;

interface AssistantMessageProps {
  message: ChatAssistantMessage;
  thinkingVisible: boolean;
  streaming: boolean;
  approvalOutcomes: Record<string, ApprovalOutcome>;
  approvalInFlight: string[];
  onApprove: (approvalId: string, decision: ApprovalDecision) => void;
  onReload: () => void;
}

/**
 * The assistant's answer: reasoning, tool calls and their approvals, subagent
 * attribution, and the reply text.
 *
 * The root carries `data-run-id`, taken from the `start` chunk's metadata, so a
 * browser check can tie a painted answer to the run that produced it. The
 * message is also the surface's one live region for new reply text.
 */
export default function AssistantMessage({
  message,
  thinkingVisible,
  streaming,
  approvalOutcomes,
  approvalInFlight,
  onApprove,
  onReload,
}: AssistantMessageProps) {
  const reasoning = message.parts
    .filter((part) => part.kind === 'reasoning')
    .map((part) => part.text)
    .join('\n');
  const text = message.parts
    .filter((part) => part.kind === 'text')
    .map((part) => part.text)
    .join('\n');
  const reasoningOpen = message.parts.some((part) => part.kind === 'reasoning' && part.open);

  const liveText = message.errorText !== null
    ? `The reply failed: ${message.errorText}`
    : message.partial
      ? `The reply finished with tool errors: ${text}`
      : streaming
        ? 'The stylist is replying.'
        : text === ''
          ? ''
          : `New reply: ${text}`;

  return (
    <article
      data-run-id={message.metadata?.runId}
      data-degraded={message.degraded ? 'true' : undefined}
      className="mr-auto max-w-[85%] rounded-2xl rounded-bl-md border border-gray-200 bg-white p-3 shadow-sm"
    >
      {thinkingVisible && reasoning !== '' ? (
        <ThinkingBlock text={reasoning} streaming={reasoningOpen && streaming} />
      ) : null}

      {message.parts.map((part, index) => {
        if (part.kind === 'subagent') {
          return (
            <p
              key={`subagent-${part.namespace}-${index}`}
              data-subagent-namespace={part.namespace}
              className="my-1 text-xs text-gray-500"
            >
              {part.specialist} {SUBAGENT_STATE_LABEL[part.state]}
            </p>
          );
        }
        if (part.kind !== 'tool') return null;
        const approvalId = part.approvalId;
        // A decision this mount recorded wins; otherwise the replayed tool part
        // settles itself, so a rebuilt surface never re-asks. The predicate's
        // "nothing yet" is null and the card's is undefined, so the two are
        // bridged here rather than in the card.
        const outcome = approvalId === null
          ? undefined
          : approvalOutcomes[approvalId] ?? approvalSettledFrom(part) ?? undefined;
        return (
          <div key={`tool-${part.toolCallId}`}>
            <ToolCallCard part={part} />
            {approvalId === null ? null : (
              <ApprovalCard
                approvalId={approvalId}
                toolName={part.toolName}
                input={part.input}
                inputUnavailable={part.inputUnavailable}
                specialist={part.specialist}
                outcome={outcome}
                inFlight={approvalInFlight.includes(approvalId)}
                onDecide={onApprove}
              />
            )}
          </div>
        );
      })}

      {text === '' ? null : (
        <ChatMarkdown text={text} className="mt-1 text-sm text-gray-900" />
      )}

      {streaming && message.parts.some((part) => part.kind === 'text' && part.open) ? (
        // §4.2's blinking cursor at the end of the streaming reply.
        <span
          aria-hidden="true"
          data-chat-cursor="true"
          className="ml-0.5 inline-block h-4 w-0.5 animate-pulse bg-gray-500 align-middle"
        />
      ) : null}

      {message.partial ? (
        <p className="mt-2 text-xs text-amber-700">
          This reply finished with tool errors. Some results may be missing.
        </p>
      ) : null}

      {message.errorText !== null ? (
        <p className="mt-2 text-xs text-red-600">This reply failed: {message.errorText}</p>
      ) : null}

      {message.degraded ? (
        <p className="mt-2 text-xs text-amber-700">
          Some of this answer could not be read.{' '}
          <button
            type="button"
            onClick={onReload}
            className="underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
          >
            Reload this answer
          </button>
        </p>
      ) : null}

      <p role="status" className="sr-only">
        {liveText}
      </p>
    </article>
  );
}
