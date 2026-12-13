import type { ToolCallMessagePartProps } from '@assistant-ui/react';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';

// One card per tool call, rendered from the assistant-ui tool part.
//
// This component receives a part; it never parses an event. The part's own
// `status` says whether the call is running, waiting, complete or failed — the
// protocol's `TOOL_CALL_START`/`ARGS`/`END`/`RESULT` sequence is already projected
// into it by `@assistant-ui/react-ag-ui`.
//
// The wire's `TOOL_CALL_RESULT` carries no receipt status, so an errored call
// reports an error without claiming that it did not run.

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
  if (status === undefined) return { label: 'Running...', tone: 'text-muted-foreground' };
  if (status.type === 'running') return { label: 'Running...', tone: 'text-muted-foreground' };
  if (status.type === 'requires-action') return { label: 'Waiting for your decision', tone: 'text-foreground' };
  if (status.type === 'incomplete') {
    const reason = status.reason;
    if (reason === 'cancelled') return { label: 'Rejected', tone: 'text-muted-foreground' };
    return { label: 'Failed: the tool reported an error', tone: 'text-destructive' };
  }
  if (props.isError === true) return { label: 'Failed: the tool reported an error', tone: 'text-destructive' };
  if (props.isPreliminary === true) return { label: 'Running...', tone: 'text-muted-foreground' };
  return { label: 'Done', tone: 'text-foreground' };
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
    <Card
      data-tool-call-id={props.toolCallId}
      className="my-2 gap-0 py-0"
    >
      <CardHeader className="flex flex-row flex-wrap items-baseline justify-between gap-2 pb-0">
        <CardTitle className="text-sm">{props.toolName}</CardTitle>
        <p className={`text-xs font-medium ${state.tone}`}>{state.label}</p>
      </CardHeader>
      <CardContent className="pt-3">
        {inputText === '' ? (
          <p className="mt-2 text-xs text-muted-foreground">The input is unavailable.</p>
        ) : (
          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap text-xs text-muted-foreground">
            {inputText}
          </pre>
        )}

        {resultText === '' ? null : (
          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap border-t pt-2 text-xs text-muted-foreground">
            {resultText}
          </pre>
        )}
      </CardContent>
    </Card>
  );
}
