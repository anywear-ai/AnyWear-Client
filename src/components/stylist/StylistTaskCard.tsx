"use client";

import { useState, type FC } from 'react';
import {
  MessagePrimitive,
  ReadonlyThreadProvider,
  ThreadPrimitive,
  useAuiState,
  type ToolCallMessagePart,
} from '@assistant-ui/react';

import { TaskCard, type TaskCardState } from '@/components/assistant-ui/elements/task-card';
import { MarkdownText } from '@/components/assistant-ui/elements/markdown-text';

type ThreadGroupPart = MessagePrimitive.GroupedParts.GroupPart;
type TaskPart = ToolCallMessagePart;
type DurableTaskState = 'done' | 'failed' | 'cancelled';

const STORED_CHILD_LIMIT = 8;

const STATE_LABELS: Record<DurableTaskState, string> = {
  done: 'Done',
  failed: 'Couldn’t finish',
  cancelled: 'Cancelled',
};

function storedState(part: TaskPart): DurableTaskState {
  const value = (part.args as Record<string, unknown>).state;
  return value === 'done' || value === 'failed' || value === 'cancelled' ? value : 'failed';
}

function titleOf(part: TaskPart): string {
  const title = (part.args as Record<string, unknown>).title;
  return typeof title === 'string' && title.trim() !== '' ? title : 'Delegated task';
}

const NestedMessage: FC = () => (
  <MessagePrimitive.Root
    data-slot="aui_task-transcript-message"
    className="flex flex-col gap-1 text-xs leading-relaxed"
  >
    <MessagePrimitive.Parts components={{ Text: MarkdownText }} />
  </MessagePrimitive.Root>
);

/**
 * Durable `task_card` rendering from the neutral Agent part: frozen title,
 * terminal state (done/failed/cancelled) and the bounded visible children.
 * There is no live delegated transcript, approval gate, run-truth oracle,
 * reconnect override or old journal projection here.
 */
const TaskLane: FC<{
  index: number;
  isOpen: (toolCallId: string) => boolean;
  onOpenChange: (toolCallId: string, open: boolean) => void;
}> = ({ index, isOpen, onOpenChange }) => {
  const part = useAuiState((state) => state.message.parts[index]) as unknown as TaskPart | undefined;
  if (part?.type !== 'tool-call') return null;
  const state: DurableTaskState = storedState(part);
  const label = STATE_LABELS[state];
  const title = titleOf(part);
  const messages = (part.messages ?? []).slice(0, STORED_CHILD_LIMIT);
  const cardState: TaskCardState = state;
  return (
    <div data-slot="stylist-task" data-task-state={state}>
      <span role="status" aria-live="polite" className="sr-only">{label}: {title}</span>
      <TaskCard
        label={title}
        meta={label}
        state={cardState}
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

/** The `Thread.components.TaskGroup` slot; each card owns its disclosure state. */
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
