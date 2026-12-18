"use client";

import { useState, type FC, type PropsWithChildren } from 'react';
import {
  ActionBarMorePrimitive,
  ActionBarPrimitive,
  AuiIf,
  BranchPickerPrimitive,
  ErrorPrimitive,
  groupPartByType,
  MessagePrimitive,
  useAui,
  useAuiState,
} from '@assistant-ui/react';
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  MoreHorizontalIcon,
  PlayIcon,
  RefreshCwIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  TriangleAlertIcon,
  Loader2Icon,
} from 'lucide-react';

import { File, getFileHref } from '@/components/assistant-ui/elements/file';
import { Image as MessageImage } from '@/components/assistant-ui/elements/image';
import { MarkdownText } from '@/components/assistant-ui/elements/markdown-text';
import {
  Reasoning,
  ReasoningContent,
  ReasoningRoot,
  ReasoningText,
  ReasoningTrigger,
} from '@/components/assistant-ui/elements/reasoning.aui';
import { ToolFallback } from '@/components/assistant-ui/elements/tool-fallback.aui';
import {
  ToolGroupContent,
  ToolGroupRoot,
  ToolGroupTrigger,
} from '@/components/assistant-ui/elements/tool-group.aui';
import { TooltipIconButton } from '@/components/assistant-ui/elements/tooltip-icon-button';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { FileMessagePartComponent, ImageMessagePartComponent } from '@assistant-ui/react';
import { verifiedReloadRunConfig, visibleReplyAnchor } from '@/lib/chat/reply-refresh';
import { useReplyRefreshControls } from './reply-refresh-context';
import StylistTaskGroup from './StylistTaskCard';
import { useStylistRunTruth } from './stylist-run-activity-context';

// The official Thread's `components.AssistantMessage` composition point.
//
// The vendored Thread's own AssistantMessage wires `ActionBarPrimitive.Reload`
// with no run config, so it cannot carry the validated whole-reply anchor
// (#508). This app-owned component composes the same official primitives and
// vendored elements, and replaces only the two Refresh controls with the
// public `message.reload({ runConfig: { custom: { anywear: { reloadTarget } } } })`
// seam. It is not a reasoning UI, a failure banner or a second transcript: the
// official Reasoning, ToolFallback, MessageError and action bar components are
// used unchanged.

const messageGroupBy = groupPartByType({
  reasoning: ['group-chainOfThought', 'group-reasoning'],
  'tool-call': ['group-chainOfThought', 'group-tool'],
  'standalone-tool-call': [],
});

// #509: the same task-aware path the vendored Thread uses when its
// `components.TaskGroup` slot is set. A tool call that carries its nested
// conversation renders through the app-owned TaskGroup composition.
type TaskGroupKey = 'group-chainOfThought' | 'group-reasoning' | 'group-tool' | 'group-task';
const taskAwareGroupBy = (
  part: Parameters<typeof messageGroupBy>[0],
  context: Parameters<typeof messageGroupBy>[1],
): readonly TaskGroupKey[] => {
  const path = messageGroupBy(part, context);
  return part.type === 'tool-call'
    && part.messages !== undefined
    && path.length > 0
    && !context?.toolUIs?.[part.toolName]?.length
    ? ['group-chainOfThought', 'group-task']
    : path;
};

type ThreadGroupPart = MessagePrimitive.GroupedParts.GroupPart;

const DefaultToolGroup: FC<PropsWithChildren<{ group: ThreadGroupPart }>> = ({ group, children }) => {
  const [open, setOpen] = useState(false);
  return (
    <ToolGroupRoot
      variant="ghost"
      open={open || group.counts.requiresAction > 0}
      onOpenChange={setOpen}
    >
      <ToolGroupTrigger
        count={group.indices.length}
        active={group.status.type === 'running'}
      />
      <ToolGroupContent>{children}</ToolGroupContent>
    </ToolGroupRoot>
  );
};

const reasoningDuration = (timing: ThreadGroupPart['timing']) =>
  timing?.completedAt === undefined
    ? undefined
    : Math.round((timing.completedAt - timing.startedAt) / 1000);

function reloadDisabled(state: {
  readonly thread: {
    readonly isRunning: boolean;
    readonly isDisabled: boolean;
    readonly voice: unknown;
    readonly capabilities: { readonly reload: boolean };
  };
  readonly message: { readonly role: string };
}): boolean {
  return state.thread.isRunning
    || state.thread.isDisabled
    || state.thread.voice !== undefined
    || state.message.role !== 'assistant'
    || !state.thread.capabilities.reload;
}

/** The verified whole-reply Refresh action in the official action bar. */
const VerifiedReloadButton: FC = () => {
  const aui = useAui();
  const messageId = useAuiState((state) => visibleReplyAnchor(state.message));
  const disabled = useAuiState(reloadDisabled);
  const controls = useReplyRefreshControls();
  return (
    <TooltipIconButton
      tooltip="Refresh"
      disabled={disabled}
      onClick={() => {
        const reload = (): void => {
          aui.message.reload({ runConfig: verifiedReloadRunConfig(messageId) });
        };
        if (controls === null) {
          reload();
          return;
        }
        controls.beginVerifiedRefresh(messageId, reload);
      }}
    >
      <RefreshCwIcon />
    </TooltipIconButton>
  );
};

/** The verified Refresh shown beside a message-level run error. */
const VerifiedRefreshRunButton: FC = () => {
  const aui = useAui();
  const messageId = useAuiState((state) => visibleReplyAnchor(state.message));
  const disabled = useAuiState(
    (state) => state.thread.isRunning
      || state.thread.runState !== 'in-progress'
      || !state.message.isLast,
  );
  const controls = useReplyRefreshControls();
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-7 gap-1.5 disabled:hidden"
      disabled={disabled}
      onClick={() => {
        const reload = (): void => {
          aui.message.reload({ runConfig: verifiedReloadRunConfig(messageId) });
        };
        if (controls === null) {
          reload();
          return;
        }
        controls.beginVerifiedRefresh(messageId, reload);
      }}
    >
      <RefreshCwIcon className="size-3.5" />
      Refresh
    </Button>
  );
};

const MessageError: FC = () => {
  const truth = useStylistRunTruth();
  // A dropped stream makes the pinned runtime synthesize RUN_ERROR and mark
  // the message incomplete/error with the transport text. That is not an
  // authoritative failure: while the truth is transport-unknown, the existing
  // "Connection lost." banner owns the state and the synthetic message error
  // must not render as a failed reply.
  if (truth === 'reconnecting') return null;
  return (
  <MessagePrimitive.Error>
    <ErrorPrimitive.Root className="aui-message-error-root group/error border-destructive bg-destructive/10 text-destructive dark:bg-destructive/5 data-[run-state=in-progress]:border-border data-[run-state=in-progress]:bg-muted/40 data-[run-state=in-progress]:text-muted-foreground mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border p-3 text-sm data-[run-state=stale]:border-amber-500/40 data-[run-state=stale]:bg-amber-500/10 data-[run-state=stale]:text-amber-800 dark:text-red-200 dark:data-[run-state=stale]:text-amber-200">
      <TriangleAlertIcon className="hidden size-4 shrink-0 group-data-[run-state=stale]/error:block" />
      <Loader2Icon className="hidden size-4 shrink-0 animate-spin group-data-[run-state=in-progress]/error:block motion-reduce:animate-none" />
      <ErrorPrimitive.Message className="aui-message-error-message line-clamp-2 min-w-0 flex-1" />
      <VerifiedRefreshRunButton />
      <AuiIf
        condition={(state) =>
          state.message.isLast && state.thread.runState === 'interrupted'
        }
      >
        <ActionBarPrimitive.Resume asChild>
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 border-amber-500/40 bg-transparent hover:bg-amber-500/15 disabled:hidden dark:border-amber-400/30"
          >
            <PlayIcon className="size-3.5" />
            Resume
          </Button>
        </ActionBarPrimitive.Resume>
      </AuiIf>
    </ErrorPrimitive.Root>
  </MessagePrimitive.Error>
  );
};

const MessageFile: FileMessagePartComponent = (part) => {
  const image =
    typeof part.mimeType === 'string'
    && typeof part.data === 'string'
    && part.mimeType.toLowerCase().startsWith('image/')
      ? getFileHref(part.data, part.mimeType, part.sourceType)
      : null;
  if (!image) return <File {...part} />;
  return (
    <MessageImage
      type="image"
      image={image}
      status={part.status}
      {...(typeof part.filename === 'string' && { filename: part.filename })}
    />
  );
};

const ImagePart: ImageMessagePartComponent = (part) => (
  <div data-slot="aui_assistant-message-image" className="py-1">
    <MessageImage {...part} />
  </div>
);

const FilePart: FileMessagePartComponent = (part) => (
  <div data-slot="aui_assistant-message-file" className="py-1">
    <MessageFile {...part} />
  </div>
);

const AssistantActionBar: FC = () => (
  <ActionBarPrimitive.Root
    hideWhenRunning
    autohide="not-last"
    className="aui-assistant-action-bar-root text-muted-foreground animate-in fade-in col-start-3 row-start-2 -ms-1 flex gap-1 duration-200 motion-reduce:animate-none"
  >
    <ActionBarPrimitive.Copy asChild>
      <TooltipIconButton tooltip="Copy">
        <AuiIf condition={(state) => state.message.isCopied}>
          <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out motion-reduce:animate-none" />
        </AuiIf>
        <AuiIf condition={(state) => !state.message.isCopied}>
          <CopyIcon className="animate-in zoom-in-75 fade-in duration-150 ease-out motion-reduce:animate-none" />
        </AuiIf>
      </TooltipIconButton>
    </ActionBarPrimitive.Copy>
    <AuiIf condition={(state) => state.thread.capabilities.feedback}>
      <ActionBarPrimitive.FeedbackPositive asChild>
        <TooltipIconButton
          tooltip="Helpful"
          className="data-[submitted=true]:bg-accent data-[submitted=true]:text-accent-foreground"
        >
          <ThumbsUpIcon />
        </TooltipIconButton>
      </ActionBarPrimitive.FeedbackPositive>
      <ActionBarPrimitive.FeedbackNegative asChild>
        <TooltipIconButton
          tooltip="Not helpful"
          className="data-[submitted=true]:bg-accent data-[submitted=true]:text-accent-foreground"
        >
          <ThumbsDownIcon />
        </TooltipIconButton>
      </ActionBarPrimitive.FeedbackNegative>
    </AuiIf>
    <VerifiedReloadButton />
    <ActionBarMorePrimitive.Root>
      <ActionBarMorePrimitive.Trigger asChild>
        <TooltipIconButton
          tooltip="More"
          className="data-[state=open]:bg-accent"
        >
          <MoreHorizontalIcon />
        </TooltipIconButton>
      </ActionBarMorePrimitive.Trigger>
      <ActionBarMorePrimitive.Content
        side="bottom"
        align="start"
        sideOffset={6}
        className="aui-action-bar-more-content bg-popover text-popover-foreground data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:animate-out data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 min-w-[8rem] overflow-hidden rounded-xl p-1.5 motion-reduce:data-[state=closed]:animate-none motion-reduce:data-[state=open]:animate-none"
      >
        <ActionBarPrimitive.ExportMarkdown asChild>
          <ActionBarMorePrimitive.Item className="aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none">
            <DownloadIcon className="size-4" />
            Export as Markdown
          </ActionBarMorePrimitive.Item>
        </ActionBarPrimitive.ExportMarkdown>
      </ActionBarMorePrimitive.Content>
    </ActionBarMorePrimitive.Root>
  </ActionBarPrimitive.Root>
);

const BranchPicker: FC<BranchPickerPrimitive.Root.Props> = ({
  className,
  ...rest
}) => (
  <BranchPickerPrimitive.Root
    hideWhenSingleBranch
    className={cn(
      'aui-branch-picker-root text-muted-foreground -ms-2 me-2 inline-flex items-center text-xs',
      className,
    )}
    {...rest}
  >
    <BranchPickerPrimitive.Previous asChild>
      <TooltipIconButton tooltip="Previous">
        <ChevronLeftIcon />
      </TooltipIconButton>
    </BranchPickerPrimitive.Previous>
    <span className="aui-branch-picker-state font-medium">
      <BranchPickerPrimitive.Number /> / <BranchPickerPrimitive.Count />
    </span>
    <BranchPickerPrimitive.Next asChild>
      <TooltipIconButton tooltip="Next">
        <ChevronRightIcon />
      </TooltipIconButton>
    </BranchPickerPrimitive.Next>
  </BranchPickerPrimitive.Root>
);

/**
 * The app-owned `Thread` `AssistantMessage` composition prop.
 *
 * The official Thread's own `AssistantMessage` remains vendored verbatim; this
 * component mirrors its composition to bind the Refresh controls to the
 * validated whole-reply anchor.
 */
const VerifiedAssistantMessage: FC = () => {
  const ACTION_BAR_PT = 'pt-1.5';
  const ACTION_BAR_HEIGHT = `min-h-7.5 ${ACTION_BAR_PT}`;

  return (
    <MessagePrimitive.Root
      data-slot="aui_assistant-message-root"
      data-role="assistant"
      className="fade-in slide-in-from-bottom-1 animate-in relative -mb-7.5 pb-7.5 duration-150 [contain-intrinsic-size:auto_200px] [content-visibility:auto] motion-reduce:animate-none"
    >
      <div
        data-slot="aui_assistant-message-content"
        className="text-foreground px-2 leading-relaxed wrap-break-word"
      >
        <MessagePrimitive.GroupedParts groupBy={taskAwareGroupBy}>
          {({ part, children }) => {
            switch (part.type) {
              case 'group-chainOfThought':
                return <div data-slot="aui_chain-of-thought">{children}</div>;
              case 'group-tool':
                return <DefaultToolGroup group={part}>{children}</DefaultToolGroup>;
              case 'group-task':
                return <StylistTaskGroup group={part} />;
              case 'group-reasoning': {
                const running = part.status.type === 'running';
                return (
                  <ReasoningRoot streaming={running}>
                    <ReasoningTrigger
                      active={running}
                      duration={reasoningDuration(part.timing)}
                    />
                    <ReasoningContent aria-busy={running}>
                      <ReasoningText>{children}</ReasoningText>
                    </ReasoningContent>
                  </ReasoningRoot>
                );
              }
              case 'text':
                return <MarkdownText />;
              case 'reasoning':
                return <Reasoning {...part} />;
              case 'tool-call':
                return part.toolUI ?? <ToolFallback {...part} />;
              case 'data':
                return part.dataRendererUI;
              case 'file':
                return <FilePart {...part} />;
              case 'image':
                return <ImagePart {...part} />;
              case 'indicator':
                return (
                  <span
                    data-slot="aui_assistant-message-indicator"
                    className="animate-pulse font-sans motion-reduce:animate-none"
                    aria-label="Assistant is working"
                  >
                    {'●'}
                  </span>
                );
              default:
                return null;
            }
          }}
        </MessagePrimitive.GroupedParts>
        <MessageError />
      </div>

      <div
        data-slot="aui_assistant-message-footer"
        className={cn('ms-2 flex items-center', ACTION_BAR_HEIGHT)}
      >
        <BranchPicker />
        <AssistantActionBar />
      </div>
    </MessagePrimitive.Root>
  );
};

export default VerifiedAssistantMessage;
