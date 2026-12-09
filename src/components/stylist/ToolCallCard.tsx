import type { ChatToolPart } from '../../lib/chat/fold';

export type ToolCardState = 'running' | 'success' | 'failure' | 'unknown' | 'denied';

/**
 * Which of the five presentations this call gets.
 *
 * An approved tool that then reported an error is `unknown`, never `failure`:
 * the wire carries a result error but no receipt, so the effect may have
 * happened. That is the one place this card is allowed to be less definite than
 * it looks.
 */
function toolCardState(part: ChatToolPart): ToolCardState {
  if (part.denied) return 'denied';
  if (part.inputErrorText !== null) return 'failure';
  if (part.errorText !== null) return part.outcomeUnknown ? 'unknown' : 'failure';
  if (part.outputSeen && !part.preliminary) return 'success';
  return 'running';
}

const STATE_LABEL: Record<ToolCardState, string> = {
  running: 'Running...',
  success: 'Done',
  failure: 'Failed',
  unknown: 'Result unknown — check before acting',
  denied: 'Rejected',
};

function formatInput(input: unknown): string {
  if (input === undefined) return '';
  if (typeof input === 'string') return input;
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
}

interface ToolCallCardProps {
  part: ChatToolPart;
}

/**
 * One tool call: one card per `toolCallId`, with the delivered input.
 *
 * Every state is text-labelled, because colour alone never carries the meaning
 * of a tool's outcome.
 */
export default function ToolCallCard({ part }: ToolCallCardProps) {
  const state = toolCardState(part);
  const input = formatInput(part.input);
  const detail = state === 'failure'
    ? part.inputErrorText ?? part.errorText
    : null;

  return (
    <div
      data-tool-call-id={part.toolCallId}
      className="my-2 rounded-lg border border-gray-200 bg-gray-50 p-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-medium text-gray-900">{part.toolName === '' ? 'tool' : part.toolName}</span>
        <span
          className={`text-xs font-medium ${
            state === 'failure' || state === 'unknown'
              ? 'text-red-600'
              : state === 'success'
                ? 'text-green-700'
                : 'text-gray-500'
          }`}
        >
          {state === 'failure' && detail !== null ? `${STATE_LABEL.failure}: ${detail}` : STATE_LABEL[state]}
        </span>
      </div>
      {part.inputUnavailable ? (
        <p className="mt-2 text-xs text-gray-500">The input is unavailable.</p>
      ) : input === '' ? null : (
        <pre className="mt-2 overflow-x-auto whitespace-pre-wrap text-xs text-gray-700">{input}</pre>
      )}
      {part.specialist !== null ? (
        <p className="mt-2 text-xs text-gray-500">From {part.specialist}.</p>
      ) : null}
    </div>
  );
}
