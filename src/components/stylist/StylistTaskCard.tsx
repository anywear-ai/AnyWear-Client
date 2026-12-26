"use client";

import { useState, type FC } from 'react';
import {
  MessagePrimitive,
  ReadonlyThreadProvider,
  ThreadPrimitive,
  useAuiState,
  type ToolCallMessagePart,
  type ToolCallMessagePartStatus,
} from '@assistant-ui/react';

import { TaskCard, type TaskCardState } from '@/components/assistant-ui/elements/task-card';
import { MarkdownText } from '@/components/assistant-ui/elements/markdown-text';

// The app-owned `Thread.components.TaskGroup` composition (#509, #554).
//
// A durable `task_card` arrives here through the neutral stored `task_card` →
// tool-call/messages mapping in `lib/chat/messages.ts`: the frozen title, the
// done|failed|cancelled state (carried by the nested child statuses) and the
// bounded visible child text. It is built only from the unchanged official
// primitives materialized in the pinned registry closure: TaskCard
// (TaskCardBase), ReadonlyThreadProvider + ThreadPrimitive.Messages for the
// read-only child transcript and MarkdownText. No runtime approval object or
// run truth is part of this renderer.

type ThreadGroupPart = MessagePrimitive.GroupedParts.GroupPart;
type TaskPart = ToolCallMessagePart & {
  readonly status?: ToolCallMessagePartStatus;
};

const STATE_LABELS: Record<TaskCardState, string> = {
  working: 'Working',
  waiting: 'Waiting for your approval',
  done: 'Done',
  failed: 'Couldn’t finish',
  cancelled: 'Cancelled',
};

function stateOf(part: TaskPart): TaskCardState {
  const nested = part.messages ?? [];
  if (part.status?.type === 'incomplete') {
    return part.status.reason === 'cancelled' ? 'cancelled' : 'failed';
  }
  if (nested.some((message) => message.role === 'assistant' && message.status.type === 'incomplete'
    && message.status.reason === 'cancelled')) return 'cancelled';
  if (nested.some((message) => message.role === 'assistant' && message.status.type === 'incomplete')) return 'failed';
  if (nested.some((message) => message.role === 'assistant' && message.status.type === 'running')) return 'working';
  if (part.status?.type === 'running') return 'working';
  return 'done';
}

/** A user-term name for the delegated work, never the raw lifecycle state. */
function workName(part: TaskPart): string {
  const args = (part.args ?? {}) as Record<string, unknown>;
  if (typeof args.title === 'string' && args.title.trim() !== '') return args.title;
  return part.toolName;
}

const NestedMessage: FC = () => (
  <MessagePrimitive.Root
    data-slot="aui_task-transcript-message"
    className="flex flex-col gap-1 text-xs leading-relaxed"
  >
    <MessagePrimitive.Parts components={{ Text: MarkdownText }} />
  </MessagePrimitive.Root>
);

const TaskLane: FC<{
  index: number;
  isOpen: (toolCallId: string) => boolean;
  onOpenChange: (toolCallId: string, open: boolean) => void;
}> = ({ index, isOpen, onOpenChange }) => {
  const part = useAuiState((state) => state.message.parts[index]) as unknown as TaskPart | undefined;
  if (part?.type !== 'tool-call') return null;
  const messages = part.messages ?? [];
  const state = stateOf(part);
  const stateLabel = STATE_LABELS[state];
  return (
    <div data-slot="stylist-task">
      <span role="status" aria-live="polite" className="sr-only">{stateLabel}: {workName(part)}</span>
      <TaskCard
        label={workName(part)}
        meta={stateLabel}
        state={state}
        open={isOpen(part.toolCallId)}
        onOpenChange={(next) => onOpenChange(part.toolCallId, next)}
      >
        {messages.length > 0 ? (
          <ReadonlyThreadProvider messages={messages}>
            <ThreadPrimitive.Messages>{() => <NestedMessage />}</ThreadPrimitive.Messages>
          </ReadonlyThreadProvider>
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
