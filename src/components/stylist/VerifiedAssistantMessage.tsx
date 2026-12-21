"use client";

import { useContext, useLayoutEffect, useRef, useState, type FC, type PropsWithChildren } from 'react';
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
  type ToolCallMessagePartComponent,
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
import { COARSE_TARGET } from '@/mobile/touch';
import { DESKTOP_MEDIA_QUERY, useAppMode } from '@/mobile/widthPolicy';
import type { FileMessagePartComponent, ImageMessagePartComponent } from '@assistant-ui/react';
import { verifiedReloadRunConfig, visibleReplyAnchor } from '@/lib/chat/reply-refresh';
import { useReplyRefreshControls } from './reply-refresh-context';
import {
  PendingReplacementDenyContext,
  usePendingReplyDisplay,
} from './pending-reply-context';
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
      className={cn('h-7 gap-1.5 disabled:hidden', COARSE_TARGET)}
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

const AssistantActionBar: FC<{ focusWithin: boolean }> = ({ focusWithin }) => {
  const isPhone = useAppMode() === 'phone';
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide={isPhone || focusWithin ? 'never' : 'not-last'}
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
};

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

const StylistToolFallback: ToolCallMessagePartComponent = (props) => {
  const pending = usePendingReplyDisplay();
  const denyReplacement = useContext(PendingReplacementDenyContext);
  if (pending?.identity !== 'replacement' || denyReplacement === null) {
    return <ToolFallback {...props} />;
  }
  return (
    <ToolFallback
      {...props}
      respondToApproval={async (response) => {
        if ('approved' in response && response.approved === false) {
          denyReplacement();
          return;
        }
        await props.respondToApproval(response);
      }}
    />
  );
};

const AssistantMessageContent: FC<{ readonly withError?: boolean }> = ({ withError = true }) => (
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
            return part.toolUI ?? <StylistToolFallback {...part} />;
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
    {withError && <MessageError />}
  </div>
);

/**
 * The app-owned committed assistant root.
 *
 * The official Thread's own `AssistantMessage` remains vendored verbatim; this
 * component mirrors its composition to bind the Refresh controls to the
 * validated whole-reply anchor.
 */
export const PENDING_REPLACEMENT_NOTICE = 'The original reply and any later replies this update would replace are temporarily hidden, not deleted. They will be restored if the update is denied, fails, is cancelled, expires or otherwise does not take effect.';

/**
 * One persistent assistant frame whose root slot switches between the
 * transient pending state and the committed state. Keeping the same component
 * tree preserves task-card disclosure and other local UI state on promotion.
 */
const AssistantMessageFrame: FC<{ readonly pending: boolean }> = ({ pending }) => {
  const isPhone = useAppMode() === 'phone';
  const [actionBarFocusWithin, setActionBarFocusWithin] = useState(false);
  const messageRootRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!actionBarFocusWithin) return undefined;
    const desktop = window.matchMedia(DESKTOP_MEDIA_QUERY);
    const clearIfFocusLeft = () => {
      const root = messageRootRef.current;
      if (root && !root.contains(document.activeElement)) setActionBarFocusWithin(false);
    };
    let timer: number | undefined;
    const clearOnPhone = () => {
      if (desktop.matches) return;
      clearIfFocusLeft();
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(clearIfFocusLeft, 0);
    };
    desktop.addEventListener('change', clearOnPhone);
    return () => {
      desktop.removeEventListener('change', clearOnPhone);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [actionBarFocusWithin]);
  const pendingDisplay = usePendingReplyDisplay();
  const ACTION_BAR_PT = 'pt-1.5';
  const ACTION_BAR_HEIGHT = `min-h-7.5 ${ACTION_BAR_PT}`;
  const identity = pendingDisplay?.identity === 'replacement' ? 'replacement' : 'ordinary';
  const label = identity === 'replacement'
    ? 'Updating this reply — not applied yet.'
    : pendingDisplay?.status === 'awaiting_grant'
      ? 'Sign in again to continue — this reply is not finished yet.'
      : pendingDisplay?.status === 'waiting_approval'
        ? 'Waiting for approval — this reply is not finished yet.'
        : 'Continuing — not yet applied.';

  return (
    <MessagePrimitive.Root
      ref={messageRootRef}
      data-slot={pending ? 'aui_assistant-message-pending' : 'aui_assistant-message-root'}
      data-role="assistant"
      data-pending-kind={pending ? identity : undefined}
      tabIndex={!pending && !isPhone ? 0 : undefined}
      onFocusCapture={() => { if (!pending) setActionBarFocusWithin(true); }}
      onBlurCapture={(event) => {
        if (!pending && !event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setActionBarFocusWithin(false);
        }
      }}
      className="fade-in slide-in-from-bottom-1 animate-in relative -mb-7.5 pb-7.5 duration-150 [contain-intrinsic-size:auto_200px] [content-visibility:auto] motion-reduce:animate-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      {pending && (
        <div
          role="status"
          data-slot="aui_pending-reply-notice"
          className="text-muted-foreground mx-2 mb-2 rounded-md border px-3 py-2 text-sm"
        >
          <p className="font-medium">{label}</p>
          {identity === 'replacement' && (
            <p data-slot="aui_pending-reply-restore-notice" className="mt-1">
              {PENDING_REPLACEMENT_NOTICE}
            </p>
          )}
        </div>
      )}
      <AssistantMessageContent withError={!pending} />

      {!pending && (
        <div
          data-slot="aui_assistant-message-footer"
          className={cn('ms-2 flex items-center', ACTION_BAR_HEIGHT)}
        >
          <BranchPicker />
          <AssistantActionBar focusWithin={actionBarFocusWithin} />
        </div>
      )}
    </MessagePrimitive.Root>
  );
};

/**
 * The app-owned committed assistant root.
 *
 * The official Thread's own `AssistantMessage` remains vendored verbatim; this
 * component mirrors its composition to bind the Refresh controls to the
 * validated whole-reply anchor.
 */
const VerifiedAssistantMessage: FC = () => <AssistantMessageFrame pending={false} />;

/**
 * The single transient pending reply slot. It uses the same official parts,
 * TaskCard/nested child trace and gates as a committed reply, but exposes a
 * distinct root, a not-yet-applied notice, and no committed-reply actions or
 * branch controls.
 */
export const PendingParkedAssistant: FC = () => <AssistantMessageFrame pending />;

/**
 * Thread assistant-message selector. Only canonical committed assistants are
 * normal roots; the trailing hydrated snapshot/continuation of the one pending
 * run is the transient pending slot.
 */
export const StylistAssistantMessage: FC = () => {
  const pending = usePendingReplyDisplay();
  const id = useAuiState((state) => state.message.id);
  const isPending = pending !== null
    && pending.identity !== 'unknown'
    && !pending.committedAssistantIds.has(id);
  return <AssistantMessageFrame pending={isPending} />;
};

export default VerifiedAssistantMessage;
