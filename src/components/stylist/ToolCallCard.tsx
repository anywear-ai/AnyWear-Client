import type { ToolCallMessagePartProps } from '@assistant-ui/react';

// One card per tool call, rendered from the assistant-ui tool part.
//
// This component receives a part; it never parses an event. The part's own
// `status` says whether the call is running, waiting, complete or failed — the
// protocol's `TOOL_CALL_START`/`ARGS`/`END`/`RESULT` sequence is already projected
// into it by `@assistant-ui/react-ag-ui`.
//
// One deliberate limit is recorded in DESIGN.md: the wire's `TOOL_CALL_RESULT`
// carries no receipt status, so an errored call renders as a failure and can
// never claim "did not run" — which is why the failure sentence says the call
// reported an error rather than that nothing happened.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The input the stream delivered, pretty-printed, or an empty string. */
function formatInput(args: unknown): string {
  if (args === undefined || args === null) return '';
  if (typeof args === 'string') return args;
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return String(args);
  }
}

/** The state sentence and its colour for one tool part. */
function stateFor(props: ToolCallMessagePartProps): { readonly label: string; readonly tone: string } {
  const status = props.status;
  if (status === undefined) return { label: 'Running...', tone: 'text-gray-500' };
  if (status.type === 'running') return { label: 'Running...', tone: 'text-gray-500' };
  if (status.type === 'requires-action') return { label: 'Waiting for your decision', tone: 'text-indigo-700' };
  if (status.type === 'incomplete') {
    const reason = status.reason;
    if (reason === 'cancelled') return { label: 'Rejected', tone: 'text-gray-600' };
    return { label: 'Failed: the tool reported an error', tone: 'text-red-700' };
  }
  if (props.isError === true) return { label: 'Failed: the tool reported an error', tone: 'text-red-700' };
  if (props.isPreliminary === true) return { label: 'Running...', tone: 'text-gray-500' };
  return { label: 'Done', tone: 'text-green-700' };
}

/** The text a tool result prints. A structured result is shown as JSON. */
function formatResult(result: unknown): string {
  if (result === undefined) return '';
  if (typeof result === 'string') return result;
  if (isRecord(result) && typeof result.content === 'string') return result.content;
  try {
    return JSON.stringify(result, null, 2);
  } catch {
    return String(result);
  }
}

/**
 * One tool-call part.
 *
 * It names the tool, shows the input the stream delivered, and labels its state
 * in words — never by colour alone, and never as a silent spinner.
 */
export default function ToolCallCard(props: ToolCallMessagePartProps) {
  const state = stateFor(props);
  const inputText = formatInput(props.args);
  const resultText = formatResult(props.result);

  return (
    <div
      data-tool-call-id={props.toolCallId}
      className="my-2 rounded-lg border border-gray-200 bg-gray-50 p-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-semibold text-gray-900">{props.toolName}</p>
        <p className={`text-xs font-medium ${state.tone}`}>{state.label}</p>
      </div>

      {inputText === '' ? (
        <p className="mt-2 text-xs text-gray-500">The input is unavailable.</p>
      ) : (
        <pre className="mt-2 overflow-x-auto whitespace-pre-wrap text-xs text-gray-700">{inputText}</pre>
      )}

      {resultText === '' ? null : (
        <pre className="mt-2 overflow-x-auto whitespace-pre-wrap border-t border-gray-200 pt-2 text-xs text-gray-700">
          {resultText}
        </pre>
      )}
    </div>
  );
}
