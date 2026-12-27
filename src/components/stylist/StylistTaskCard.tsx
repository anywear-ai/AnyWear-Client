"use client";

import { useEffect, useState, type FC } from 'react';
import {
  MessagePrimitive,
  ReadonlyThreadProvider,
  ThreadPrimitive,
  useAuiState,
  type ReasoningMessagePartComponent,
  type ThreadMessage,
  type ToolCallMessagePart,
  type ToolCallMessagePartComponent,
  type ToolCallMessagePartProps,
  type ToolCallMessagePartStatus,
} from '@assistant-ui/react';

import { TaskCard, type TaskCardState } from '@/components/assistant-ui/elements/task-card';
import { MarkdownText } from '@/components/assistant-ui/elements/markdown-text';
import {
  ReasoningContent,
  ReasoningRoot,
  ReasoningText,
  ReasoningTrigger,
} from '@/components/assistant-ui/elements/reasoning.aui';
import { ToolFallback } from '@/components/assistant-ui/elements/tool-fallback.aui';
import { useChildGateApproval } from './delegated-approval-context';
import { useStylistAuthoritativeChildErrors, useStylistRunTruth } from './stylist-run-activity-context';
import { useChatCapabilityStore } from '../../store/chatCapabilityStore';

// The app-owned `Thread.components.TaskGroup` composition (#509).
//
// It is built only from the unchanged official primitives materialized in the
// pinned registry closure: TaskCard (TaskCardBase), ReadonlyThreadProvider +
// ThreadPrimitive.Messages for the live read-only child trace, the official
// Reasoning component, MarkdownText and the official ToolFallback. The bound
// stock task card is deliberately not mounted: its read-only transcript cannot
// answer a child gate and its result body repeats the child text.

type ThreadGroupPart = MessagePrimitive.GroupedParts.GroupPart;
type TaskTiming = { readonly startedAt?: number; readonly completedAt?: number } | undefined;
type TaskPart = ToolCallMessagePart & {
  readonly status?: ToolCallMessagePartStatus;
  readonly timing?: TaskTiming;
};

interface TaskActivityRow {
  readonly activity_id: string;
  readonly tool_name: 'query_wardrobe' | 'get_weather';
  readonly state: 'running' | 'done' | 'failed';
}

interface TaskActivityItems {
  readonly entries: readonly TaskActivityRow[];
  readonly truncated: boolean;
  readonly incomplete?: boolean;
}

function readTaskActivity(value: unknown): TaskActivityItems | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.version !== 1 || !Array.isArray(record.entries) || record.entries.length > 16) return null;
  if (typeof record.truncated !== 'boolean') return null;
  if (record.incomplete !== undefined && typeof record.incomplete !== 'boolean') return null;
  const entries: TaskActivityRow[] = [];
  const seen = new Set<string>();
  for (const raw of record.entries) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const entry = raw as Record<string, unknown>;
    if (typeof entry.activity_id !== 'string' || entry.activity_id === '' || seen.has(entry.activity_id)) return null;
    if (entry.tool_name !== 'query_wardrobe' && entry.tool_name !== 'get_weather') return null;
    if (entry.state !== 'running' && entry.state !== 'done' && entry.state !== 'failed') return null;
    seen.add(entry.activity_id);
    entries.push({
      activity_id: entry.activity_id,
      tool_name: entry.tool_name,
      state: entry.state,
    });
  }
  return {
    entries,
    truncated: record.truncated,
    ...(record.incomplete === undefined ? {} : { incomplete: record.incomplete }),
  };
}

const TaskActivityRows: FC<{ readonly activity: TaskActivityItems }> = ({ activity }) => (
  <div data-slot="stylist-task-activity" className="flex flex-col gap-1">
    <ul className="m-0 flex list-none flex-col gap-1 p-0" aria-label="Subagent tool activity">
      {activity.entries.map((entry) => (
        <li
          key={entry.activity_id}
          data-slot="stylist-task-activity-row"
          data-activity-id={entry.activity_id}
          data-tool-name={entry.tool_name}
          data-state={entry.state}
          className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-xs"
        >
          <span data-slot="stylist-task-activity-tool" className="min-w-0 break-all">{entry.tool_name}</span>
          <span data-slot="stylist-task-activity-state" className="text-muted-foreground shrink-0">
            {entry.state}
          </span>
        </li>
      ))}
    </ul>
    {activity.truncated ? (
      <p data-slot="stylist-task-activity-truncated" className="text-muted-foreground m-0 text-xs">
        More activity not shown.
      </p>
    ) : null}
    {activity.incomplete === true ? (
      <p data-slot="stylist-task-activity-incomplete" className="text-muted-foreground m-0 text-xs">
        Activity is incomplete.
      </p>
    ) : null}
  </div>
);

const STATE_LABELS: Record<TaskCardState, string> = {
  working: 'Working',
  waiting: 'Waiting for your approval',
  done: 'Done',
  failed: 'Couldn’t finish',
  cancelled: 'Cancelled',
};

/**
 * The card's honest label while the run is authoritatively still active but a
 * rebuilt view lost the task's own terminal facts: not Done, not failed.
 */
const RECONNECTING_LABEL = 'Reconnecting…';

function pendingGateOf(messages: readonly ThreadMessage[] | undefined): ToolCallMessagePart | undefined {
  for (const message of messages ?? []) {
    if (message.role !== 'assistant') continue;
    for (const part of message.content) {
      if (part.type !== 'tool-call') continue;
      if (part.approval && part.approval.approved === undefined && part.approval.resolution === undefined) {
        return part as ToolCallMessagePart;
      }
      const inner = pendingGateOf(part.messages);
      if (inner !== undefined) return inner;
    }
  }
  return undefined;
}

type ChildFailure = { readonly id: string; readonly error: string };

function childFailureOf(messages: readonly ThreadMessage[] | undefined): ChildFailure | undefined {
  for (const message of messages ?? []) {
    if (message.role !== 'assistant') continue;
    if (message.status.type === 'incomplete') {
      const error = (message.status as { error?: unknown }).error;
      if (typeof error === 'string' && error.trim() !== '') return { id: message.id, error };
    }
    for (const part of message.content) {
      if (part.type !== 'tool-call') continue;
      const inner = childFailureOf(part.messages);
      if (inner !== undefined) return inner;
    }
  }
  return undefined;
}

function stateOf(part: TaskPart): TaskCardState {
  const nested = part.messages ?? [];
  if (part.status?.type === 'incomplete') {
    return part.status.reason === 'cancelled' ? 'cancelled' : 'failed';
  }
  if (nested.some((message) => message.role === 'assistant' && message.status.type === 'incomplete'
    && message.status.reason === 'cancelled')) return 'cancelled';
  if (nested.some((message) => message.role === 'assistant' && message.status.type === 'incomplete')) return 'failed';
  // "Waiting for your approval" requires an actual pending original-child
  // approval gate. A requires-action status on the container (or on a nested
  // message) is not enough: the pinned runtime derives a tool part's status
  // from the root message and can carry requires-action while the child works.
  if (pendingGateOf(nested) !== undefined) return 'waiting';
  // Streaming nested work is the truthful live signal; it wins over any
  // requires-action the container still reports.
  if (nested.some((message) => message.role === 'assistant' && message.status.type === 'running')) return 'working';
  if (part.status?.type === 'running') return 'working';
  // A nested turn still asking for something that is not an approval gate
  // (for example unresolved tool calls) is not a finished task, and it is not
  // a gate this card can answer either. Never fabricate either state.
  if (nested.some((message) => message.role === 'assistant' && message.status.type === 'requires-action')) return 'working';
  if (part.status?.type === 'requires-action') return 'working';
  return 'done';
}

/** A user-term name for the delegated work, never the raw lifecycle state. */
function workName(part: TaskPart): string {
  const args = (part.args ?? {}) as Record<string, unknown>;
  // The root task call's optional bounded subagent role/name is the old visible
  // title ("Wardrobe scout"); the task description (`title`) is the fallback.
  const scout = typeof args.subagent_type === 'string'
    ? args.subagent_type
    : typeof args.subagentType === 'string'
      ? args.subagentType
      : undefined;
  if (scout !== undefined && scout !== '') {
    if (scout === 'wardrobe_scout') return 'Wardrobe scout';
    return scout.replace(/[_-]+/g, ' ').replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
  }
  // The durable task_card part's frozen visible description.
  if (typeof args.title === 'string' && args.title.trim() !== '') return args.title;
  if (part.toolName === 'task') return 'Delegated task';
  return part.toolName;
}

/** Live elapsed time from the timing the existing events expose; absent after a rebuild. */
function useElapsed(timing: TaskTiming): string | undefined {
  const active = timing?.startedAt !== undefined && timing.completedAt === undefined;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  if (timing?.startedAt === undefined) return undefined;
  const ms = Math.max(0, (timing.completedAt ?? now) - timing.startedAt);
  const seconds = Math.floor(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

const isPendingGate = (part: ToolCallMessagePart): boolean => part.approval !== undefined
  && part.approval.approved === undefined && part.approval.resolution === undefined;

/** Inside the read-only trace a pending gate is omitted: its one answerable copy is the action area. */
const NestedToolCall: ToolCallMessagePartComponent = (part) =>
  isPendingGate(part) ? null : <ToolFallback {...part} />;

// The official Reasoning primitives composed the same way the official
// Thread's group-reasoning case composes them. The bare `Reasoning` message
// part renderer is only its markdown body; the disclosure — and therefore the
// child's reasoning being hidden until the person opens it — needs the
// official Root/Trigger/Content/Text composition around that body.
const NestedReasoning: ReasoningMessagePartComponent = () => (
  <ReasoningRoot>
    <ReasoningTrigger />
    <ReasoningContent>
      <ReasoningText>
        <MarkdownText />
      </ReasoningText>
    </ReasoningContent>
  </ReasoningRoot>
);

const NestedMessage: FC = () => (
  <MessagePrimitive.Root
    data-slot="aui_task-transcript-message"
    className="flex flex-col gap-1 text-xs leading-relaxed"
  >
    <MessagePrimitive.Parts
      components={{ Text: MarkdownText, Reasoning: NestedReasoning, tools: { Fallback: NestedToolCall } }}
    />
  </MessagePrimitive.Root>
);

/** The unchanged official ToolFallback, bound to the original child gate's approval id. */
const ChildGateAction: FC<{ gate: ToolCallMessagePart }> = ({ gate }) => {
  const respond = useChildGateApproval();
  const approval = gate.approval;
  if (approval === undefined || respond === null) return null;
  const respondToApproval = (response: Parameters<NonNullable<ToolCallMessagePartProps['respondToApproval']>>[0]) => {
    const approved = 'approved' in response ? response.approved === true : false;
    const note = 'text' in response && typeof response.text === 'string' && response.text !== ''
      ? response.text
      : 'reason' in response && typeof response.reason === 'string' && response.reason !== ''
        ? response.reason
        : undefined;
    return respond(approval.id, { approved, ...(note !== undefined ? { reason: note } : {}) });
  };
  const props = {
    ...gate,
    status: { type: 'requires-action', reason: 'interrupt' },
    respondToApproval,
  } as unknown as ToolCallMessagePartProps;
  return <ToolFallback {...props} />;
};

const TaskLane: FC<{
  index: number;
  isOpen: (toolCallId: string) => boolean;
  onOpenChange: (toolCallId: string, open: boolean) => void;
}> = ({ index, isOpen, onOpenChange }) => {
  const part = useAuiState((state) => state.message.parts[index]) as unknown as TaskPart | undefined;
  const truth = useStylistRunTruth();
  const authoritativeChildErrors = useStylistAuthoritativeChildErrors();
  const elapsed = useElapsed(part?.timing);
  const taskActivityEnabled = useChatCapabilityStore((store) => store.taskActivityEnabled);
  if (part?.type !== 'tool-call') return null;
  const messages = part.messages ?? [];
  const gate = pendingGateOf(messages);
  const childFailure = childFailureOf(messages);
  // Only a real, authoritative child `SUBAGENT_ERROR` may render inline. After
  // a dropped stream the pinned runtime marks the child incomplete/error with
  // its synthetic transport text; that is not a child failure. A provider-less
  // component harness (null) keeps trusting the message statuses.
  const childError = childFailure !== undefined
    && (authoritativeChildErrors === null
      || authoritativeChildErrors.get(childFailure.id) === childFailure.error)
    ? childFailure.error
    : undefined;
  const derived = stateOf(part);
  const completed = part.result !== undefined;
  // Transport/run truth overrides only a task that has NOT settled: a task
  // result keeps Done, a pending gate keeps Waiting for your approval.
  let state: TaskCardState = derived;
  if (truth !== 'live' && !completed && gate === undefined) {
    if (truth === 'failed') {
      // An authoritative terminal failed run: the reply failed even though a
      // rebuilt journal view cannot produce a task result.
      state = 'failed';
    } else if (truth === 'reconnecting') {
      // Transport unknown: the runtime's synthetic RUN_ERROR ("incomplete /
      // error") is not an authoritative failure. Stay honestly reconnecting.
      state = 'working';
    } else if (derived !== 'failed' && derived !== 'cancelled') {
      // Authoritative active run (running / waiting_children): a no-result
      // task cannot claim Done, but a child failure the rebuild itself proves
      // (SUBAGENT_ERROR) or a cancellation stays truthful.
      state = 'working';
    }
  }
  const reconnecting = truth !== 'live' && truth !== 'failed'
    && !completed && gate === undefined && state === 'working';
  const stateLabel = reconnecting ? RECONNECTING_LABEL : STATE_LABELS[state];
  // The synthetic transport error is not a child failure: its text must not
  // leak into the card's result while the truth is still unknown.
  const shownChildError = truth === 'reconnecting' ? undefined : childError;
  const argsRecord = (part.args ?? {}) as Record<string, unknown>;
  const taskActivity = taskActivityEnabled ? readTaskActivity(argsRecord.tool_activity) : null;
  // A zero-row envelope can still carry deliberate truncation/incompleteness
  // disclosures from the Agent; keep those notices visible without inventing rows.
  const hasTaskActivity = taskActivity !== null
    && (taskActivity.entries.length > 0 || taskActivity.truncated || taskActivity.incomplete === true);
  return (
    <div data-slot="stylist-task">
      <span role="status" aria-live="polite" className="sr-only">{stateLabel}: {workName(part)}</span>
      <TaskCard
        label={workName(part)}
        meta={stateLabel}
        state={state}
        elapsed={elapsed}
        open={isOpen(part.toolCallId)}
        onOpenChange={(next) => onOpenChange(part.toolCallId, next)}
        actions={gate !== undefined ? <ChildGateAction gate={gate} /> : undefined}
        result={shownChildError !== undefined ? <p className="m-0 whitespace-pre-wrap">{shownChildError}</p> : undefined}
      >
        {messages.length > 0 || hasTaskActivity ? (
          <>
            {hasTaskActivity ? <TaskActivityRows activity={taskActivity} /> : null}
            {messages.length > 0 ? (
              <ReadonlyThreadProvider messages={messages}>
                <ThreadPrimitive.Messages>{() => <NestedMessage />}</ThreadPrimitive.Messages>
              </ReadonlyThreadProvider>
            ) : null}
          </>
        ) : undefined}
      </TaskCard>
    </div>
  );
};

/**
 * The `Thread.components.TaskGroup` slot. A task card starts collapsed, keeps
 * the person's open/closed choice across live updates, and its official
 * disclosure button carries aria-expanded.
 */
const StylistTaskGroup: FC<{ group: ThreadGroupPart }> = ({ group }) => {
  const [openById, setOpenById] = useState<Record<string, boolean>>({});
  const isOpen = (toolCallId: string) => openById[toolCallId] === true;
  const onOpenChange = (toolCallId: string, open: boolean) => {
    setOpenById((current) => ({ ...current, [toolCallId]: open }));
  };
  return (
    <div data-slot="stylist-task-group" className="my-2 flex flex-col gap-2">
      {group.indices.map((index) => (
        <TaskLane key={index} index={index} isOpen={isOpen} onOpenChange={onOpenChange} />
      ))}
    </div>
  );
};

export default StylistTaskGroup;
