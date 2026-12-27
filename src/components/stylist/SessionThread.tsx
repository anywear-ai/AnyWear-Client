"use client";

// The #517 summoned-layer Thread composition, updated for #549.
//
// It composes the official assistant-ui primitives (`ThreadPrimitive`,
// `MessagePrimitive`, `ComposerPrimitive`, `ActionBarPrimitive`,
// `BranchPickerPrimitive`, `ToolFallback`) so the native runtime owns the
// message tree: the official Edit composer appends an edited sibling branch,
// ActionBarPrimitive.Reload regenerates an assistant branch, and
// BranchPickerPrimitive switches the local head. Phone reveals the action bars
// through the documented `autohide` prop; nothing is hidden with CSS.

import {
  ComposerAddAttachment,
  ComposerAttachments,
  UserMessageAttachments,
} from "@/components/assistant-ui/elements/attachment.aui";
import { File, getFileHref } from "@/components/assistant-ui/elements/file";
import { ThreadFollowupSuggestions } from "@/components/assistant-ui/elements/follow-up-suggestions.aui";
import { Image as MessageImage } from "@/components/assistant-ui/elements/image";
import { MarkdownText } from "@/components/assistant-ui/elements/markdown-text";
import {
  Reasoning,
  ReasoningContent,
  ReasoningRoot,
  ReasoningText,
  ReasoningTrigger,
} from "@/components/assistant-ui/elements/reasoning.aui";
import {
  ToolGroupContent,
  ToolGroupRoot,
  ToolGroupTrigger,
} from "@/components/assistant-ui/elements/tool-group.aui";
import { TooltipIconButton } from "@/components/assistant-ui/elements/tooltip-icon-button";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { DESKTOP_MEDIA_QUERY, useAppMode } from "@/mobile/widthPolicy";
import {
  ActionBarMorePrimitive,
  ActionBarPrimitive,
  AuiIf,
  BranchPickerPrimitive,
  ComposerPrimitive,
  ErrorPrimitive,
  groupPartByType,
  MessagePrimitive,
  SuggestionPrimitive,
  ThreadPrimitive,
  type AssistantState,
  type FileMessagePartComponent,
  type ImageMessagePartComponent,
  useAuiState,
} from "@assistant-ui/react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  Loader2Icon,
  MicIcon,
  MoreHorizontalIcon,
  PencilIcon,
  RefreshCwIcon,
  SquareIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  TriangleAlertIcon,
} from "lucide-react";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type FC,
  type PropsWithChildren,
} from "react";

import StylistToolCall from "./StylistToolCall";
import StylistTaskGroup from "./StylistTaskCard";
import { useStylistRunTruth } from "./stylist-run-activity-context";
import { ANYWEAR_ACTION_TOOL_NAME } from "../../lib/chat/messages";

export type SessionThreadGroupPart = MessagePrimitive.GroupedParts.GroupPart;

const messageGroupBy = groupPartByType({
  reasoning: ["group-chainOfThought", "group-reasoning"],
  // The stored Service action is a product card, not a tool disclosure. The
  // tool-name-specific entry leaves it an ungrouped leaf so its Allow/Deny
  // controls are visible without opening a generic tool group.
  [`tool-call:${ANYWEAR_ACTION_TOOL_NAME}`]: [],
  "tool-call": ["group-chainOfThought", "group-tool"],
  "standalone-tool-call": [],
});

type ThreadGroupKey =
  | "group-chainOfThought"
  | "group-reasoning"
  | "group-tool"
  | "group-task";

const taskAwareGroupBy = (
  part: Parameters<typeof messageGroupBy>[0],
  context?: Parameters<typeof messageGroupBy>[1],
): readonly ThreadGroupKey[] => {
  const path = messageGroupBy(part, context);
  return part.type === "tool-call" &&
    part.messages !== undefined &&
    path.length > 0 &&
    !context?.toolUIs?.[part.toolName]?.length
    ? ["group-chainOfThought", "group-task"]
    : path;
};

export type SessionThreadComponents = {
  AssistantMessage?: ComponentType | undefined;
  TaskGroup?: ComponentType<{ group: SessionThreadGroupPart }> | undefined;
  ComposerExtra?: ComponentType | undefined;
};

const EMPTY_COMPONENTS: SessionThreadComponents = {};

const SessionThreadComponentsContext =
  createContext<SessionThreadComponents>(EMPTY_COMPONENTS);

const isNewChatView = (s: AssistantState) =>
  s.thread.messages.length === 0 &&
  (!s.thread.isLoading || s.threads.isLoading);

const isHistoryLoadingView = (s: AssistantState) =>
  s.thread.messages.length === 0 &&
  s.thread.isLoading &&
  !s.thread.isDisabled &&
  !s.threads.isLoading;

const ThreadHistorySkeleton: FC = () => (
  <div
    data-slot="aui_thread-history-skeleton"
    role="status"
    className="animate-in fade-in fill-mode-both flex flex-col gap-y-6 [animation-delay:150ms] [animation-duration:200ms]"
  >
    <span className="sr-only">Loading conversation</span>
    <Skeleton className="ml-auto h-9 w-2/5 rounded-xl motion-reduce:animate-none" />
    <div className="flex flex-col gap-y-2">
      <Skeleton className="h-4 w-11/12 motion-reduce:animate-none" />
      <Skeleton className="h-4 w-4/5 motion-reduce:animate-none" />
      <Skeleton className="h-4 w-3/5 motion-reduce:animate-none" />
    </div>
    <Skeleton className="ml-auto h-9 w-1/3 rounded-xl motion-reduce:animate-none" />
    <div className="flex flex-col gap-y-2">
      <Skeleton className="h-4 w-10/12 motion-reduce:animate-none" />
      <Skeleton className="h-4 w-2/3 motion-reduce:animate-none" />
    </div>
  </div>
);

export type SessionThreadProps = {
  components?: SessionThreadComponents | undefined;
  autoFocus?: boolean | undefined;
};

export const SessionThread: FC<SessionThreadProps> = ({
  components = EMPTY_COMPONENTS,
  autoFocus = true,
}) => {
  const isEmpty = useAuiState(isNewChatView);
  return (
    <SessionThreadComponentsContext.Provider value={components}>
      <SessionThreadRoot isEmpty={isEmpty} autoFocus={autoFocus} />
    </SessionThreadComponentsContext.Provider>
  );
};

const SessionThreadRoot: FC<{ isEmpty: boolean; autoFocus: boolean }> = ({
  isEmpty,
  autoFocus,
}) => (
  // Accepted-checkpoint history is re-read after every admission and stream
  // settlement. Bottom anchoring keeps the reader's place there: the official
  // top-anchor turn reserve would pin only the newest user message to the top
  // and hide the prior conversation on each accepted re-read.
  <ThreadPrimitive.Root
    className="aui-root aui-thread-root bg-background @container flex h-full flex-col"
    style={{
      ["--thread-max-width" as string]: "44rem",
      ["--composer-bg" as string]:
        "color-mix(in oklab, var(--color-muted) 30%, transparent)",
      ["--composer-radius" as string]: "1rem",
      ["--composer-padding" as string]: "8px",
    }}
  >
    <ThreadPrimitive.Viewport
      turnAnchor="bottom"
      data-slot="aui_thread-viewport"
      className="relative flex flex-1 flex-col overflow-x-auto overflow-y-scroll scroll-smooth"
    >
      <div
        className={cn(
          "mx-auto flex w-full max-w-(--thread-max-width) flex-1 flex-col px-4 pt-4",
          isEmpty && "justify-center",
        )}
      >
        <AuiIf condition={isNewChatView}>
          <SessionThreadWelcome />
        </AuiIf>
        <AuiIf condition={isHistoryLoadingView}>
          <ThreadHistorySkeleton />
        </AuiIf>
        <SessionThreadLoadEarlier />
        <div
          data-slot="aui_message-group"
          className="mb-14 flex flex-col gap-y-6 empty:hidden"
        >
          <ThreadPrimitive.Messages>
            {() => <SessionThreadMessage />}
          </ThreadPrimitive.Messages>
          <SessionThreadReplyStatus />
        </div>
        <ThreadPrimitive.ViewportFooter
          className={cn(
            "aui-thread-viewport-footer bg-background flex flex-col gap-4 overflow-visible pb-4 md:pb-6",
            !isEmpty &&
              "sticky bottom-0 mt-auto rounded-t-(--composer-radius)",
          )}
          >
            <SessionThreadScrollToBottom />
            <ThreadFollowupSuggestions />
            <SessionComposer autoFocus={autoFocus} />
          <AuiIf condition={(s) => isNewChatView(s) && s.composer.isEmpty}>
            <SessionThreadSuggestions />
          </AuiIf>
        </ThreadPrimitive.ViewportFooter>
      </div>
    </ThreadPrimitive.Viewport>
  </ThreadPrimitive.Root>
);

const SessionThreadMessage: FC = () => {
  const { AssistantMessage: AssistantMessageComponent = SessionAssistantMessage } =
    useContext(SessionThreadComponentsContext);
  const role = useAuiState((s) => s.message.role);
  const isEditing = useAuiState((s) => s.message.composer.isEditing);
  if (isEditing) return <SessionEditComposer />;
  if (role === "user") return <SessionUserMessage />;
  return <AssistantMessageComponent />;
};

const FOCUSABLE_SELECTOR =
  "a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1']):not([disabled])";

const nextFocusable = (start: Element) => {
  for (
    let element = start.nextElementSibling;
    element;
    element = element.nextElementSibling
  ) {
    const target = element.matches(FOCUSABLE_SELECTOR)
      ? element
      : element.querySelector(FOCUSABLE_SELECTOR);
    if (target instanceof HTMLElement) return target;
  }
  return null;
};

const SessionThreadLoadEarlier: FC = () => {
  const visible = useAuiState(
    (s) => s.thread.hasEarlier || s.thread.isLoadingEarlier,
  );
  const loading = useAuiState((s) => s.thread.isLoadingEarlier);
  const slotRef = useRef<HTMLDivElement>(null);
  const focusedRef = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const focused = focusedRef.current;
    const slot = slotRef.current;
    if (visible || !focused || focused.isConnected || !slot) return;
    focusedRef.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    nextFocusable(slot)?.focus();
  }, [visible]);
  return (
    <div
      ref={slotRef}
      className="contents"
      onFocus={(event) => {
        focusedRef.current = event.target;
      }}
    >
      <span role="status" className="sr-only">
        {loading ? "Loading earlier messages" : ""}
      </span>
      {visible && (
        <ThreadPrimitive.LoadEarlier asChild>
          <Button
            variant="ghost"
            size="sm"
            data-slot="aui_thread-load-earlier"
            className="aui-thread-load-earlier text-muted-foreground mb-6 self-center rounded-full"
          >
            <span className={cn(loading && "shimmer motion-reduce:animate-none")}>
              {loading ? "Loading earlier messages" : "Load earlier messages"}
            </span>
          </Button>
        </ThreadPrimitive.LoadEarlier>
      )}
    </div>
  );
};

const SessionThreadScrollToBottom: FC = () => (
  <ThreadPrimitive.ScrollToBottom asChild>
    <TooltipIconButton
      tooltip="Scroll to bottom"
      variant="outline"
      className="aui-thread-scroll-to-bottom dark:border-border dark:bg-background dark:hover:bg-accent absolute -top-12 z-10 self-center rounded-full p-4 disabled:invisible"
    >
      <ArrowDownIcon />
    </TooltipIconButton>
  </ThreadPrimitive.ScrollToBottom>
);

const SessionThreadWelcome: FC = () => (
  <div className="aui-thread-welcome-root mb-6 flex flex-col px-2">
    <p className="aui-thread-welcome-message-inner fade-in slide-in-from-bottom-1 animate-in fill-mode-both text-2xl font-medium tracking-tight duration-200 motion-reduce:animate-none">
      How can I help you today?
    </p>
  </div>
);

const SessionThreadSuggestions: FC = () => (
  <div className="aui-thread-welcome-suggestions flex w-full flex-col empty:hidden">
    <ThreadPrimitive.Suggestions>
      {() => <SessionThreadSuggestionItem />}
    </ThreadPrimitive.Suggestions>
  </div>
);

const SessionThreadSuggestionItem: FC = () => (
  <div className="aui-thread-welcome-suggestion-display fade-in slide-in-from-bottom-2 animate-in fill-mode-both duration-200 motion-reduce:animate-none">
    <SuggestionPrimitive.Trigger send asChild>
      <button
        type="button"
        className="aui-thread-welcome-suggestion group hover:bg-foreground/[0.03] focus-visible:ring-ring/50 flex w-full items-baseline gap-2.5 rounded-md px-2 py-2 text-start text-sm transition-colors outline-none focus-visible:ring-1 motion-reduce:transition-none"
      >
        <span
          aria-hidden
          className="text-muted-foreground/60 group-hover:text-foreground font-mono text-xs transition-colors motion-reduce:transition-none"
        >
          {">"}
        </span>
        <span className="min-w-0 flex-1 truncate">
          <SuggestionPrimitive.Title className="aui-thread-welcome-suggestion-text-1 text-foreground" />{" "}
          <SuggestionPrimitive.Description className="aui-thread-welcome-suggestion-text-2 text-muted-foreground empty:hidden" />
        </span>
      </button>
    </SuggestionPrimitive.Trigger>
  </div>
);

const SessionComposer: FC<{ autoFocus: boolean }> = ({ autoFocus }) => (
  <ComposerPrimitive.Root className="aui-composer-root relative flex w-full flex-col">
    <ComposerPrimitive.AttachmentDropzone asChild>
      <div
        data-slot="aui_composer-shell"
        className="border-foreground/10 focus-within:border-foreground/25 data-[dragging=true]:border-ring flex w-full cursor-text flex-col gap-2 rounded-(--composer-radius) border bg-(--composer-bg) p-(--composer-padding) transition-[border-color] data-[dragging=true]:border-dashed data-[dragging=true]:bg-[color-mix(in_oklab,var(--color-accent)_50%,var(--color-background))]"
      >
        <ComposerAttachments />
        <ComposerPrimitive.Input
          placeholder="Send a message..."
          className="aui-composer-input caret-primary placeholder:text-muted-foreground/60 max-h-48 min-h-10 w-full resize-none bg-transparent px-2.5 py-1 text-base leading-6 outline-none"
          rows={1}
          autoFocus={autoFocus}
          enterKeyHint="send"
          aria-label="Message input"
        />
        <SessionComposerAction />
      </div>
    </ComposerPrimitive.AttachmentDropzone>
  </ComposerPrimitive.Root>
);

const SessionComposerAction: FC = () => {
  const { ComposerExtra } = useContext(SessionThreadComponentsContext);
  const isSending = useAuiState(
    (s) =>
      s.composer.submission !== undefined &&
      !(s.thread.isRunning && s.thread.capabilities.cancel),
  );
  return (
    <div className="aui-composer-action-wrapper relative flex items-center justify-between">
      {ComposerExtra ? (
        <div className="aui-composer-action-start flex items-center gap-1.5">
          <ComposerAddAttachment />
          <ComposerExtra />
        </div>
      ) : (
        <ComposerAddAttachment />
      )}
      <div className="flex items-center gap-1.5">
        <AuiIf condition={(s) => s.thread.capabilities.dictation}>
          <AuiIf condition={(s) => s.composer.dictation == null}>
            <ComposerPrimitive.Dictate asChild>
              <TooltipIconButton
                tooltip="Voice input"
                side="bottom"
                type="button"
                variant="ghost"
                size="icon"
                className="aui-composer-dictate text-muted-foreground hover:text-foreground size-7 rounded-full"
                aria-label="Start voice input"
              >
                <MicIcon className="aui-composer-dictate-icon size-4" />
              </TooltipIconButton>
            </ComposerPrimitive.Dictate>
          </AuiIf>
          <AuiIf condition={(s) => s.composer.dictation != null}>
            <ComposerPrimitive.StopDictation asChild>
              <TooltipIconButton
                tooltip="Stop dictation"
                side="bottom"
                type="button"
                variant="ghost"
                size="icon"
                className="aui-composer-stop-dictation text-destructive size-7 rounded-full"
                aria-label="Stop voice input"
              >
                <SquareIcon className="aui-composer-stop-dictation-icon size-3.5 animate-pulse fill-current motion-reduce:animate-none" />
              </TooltipIconButton>
            </ComposerPrimitive.StopDictation>
          </AuiIf>
        </AuiIf>
        <AuiIf
          condition={(s) =>
            !s.composer.canCancel ||
            (s.thread.voice !== undefined &&
              s.composer.submission === undefined)
          }
        >
          <ComposerPrimitive.Send asChild>
            <TooltipIconButton
              tooltip="Send message"
              side="bottom"
              type="button"
              variant="default"
              size="icon"
              className="aui-composer-send size-7 rounded-full"
              aria-label="Send message"
            >
              <ArrowUpIcon className="aui-composer-send-icon size-4" />
            </TooltipIconButton>
          </ComposerPrimitive.Send>
        </AuiIf>
        <AuiIf
          condition={(s) =>
            s.composer.canCancel &&
            (s.thread.voice === undefined ||
              s.composer.submission !== undefined)
          }
        >
          <ComposerPrimitive.Cancel asChild>
            <Button
              type="button"
              variant="default"
              size="icon"
              className="aui-composer-cancel size-7 rounded-full"
              aria-label={isSending ? "Cancel sending" : "Stop generating"}
            >
              <SquareIcon className="aui-composer-cancel-icon size-3.5 fill-current" />
            </Button>
          </ComposerPrimitive.Cancel>
        </AuiIf>
      </div>
    </div>
  );
};

const SessionMessageError: FC = () => {
  const truth = useStylistRunTruth();
  if (truth === "reconnecting") return null;
  return (
    <MessagePrimitive.Error>
      <ErrorPrimitive.Root className="aui-message-error-root group/error border-destructive bg-destructive/10 text-destructive dark:bg-destructive/5 mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border p-3 text-sm">
        <TriangleAlertIcon className="hidden size-4 shrink-0 group-data-[run-state=stale]/error:block" />
        <Loader2Icon className="hidden size-4 shrink-0 animate-spin group-data-[run-state=in-progress]/error:block motion-reduce:animate-none" />
        <ErrorPrimitive.Message className="aui-message-error-message line-clamp-2 min-w-0 flex-1" />
      </ErrorPrimitive.Root>
    </MessagePrimitive.Error>
  );
};

const SessionThreadReplyStatus: FC = () => {
  const runState = useAuiState((s) =>
    s.thread.messages.at(-1)?.role === "user" && !s.thread.isRunning
      ? s.thread.runState
      : undefined,
  );
  if (runState === "in-progress") {
    return (
      <div
        role="status"
        data-reply-state="in-progress"
        className="aui-thread-reply-status border-border bg-muted/40 text-muted-foreground mx-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border p-3 text-sm"
      >
        <Loader2Icon className="size-4 shrink-0 animate-spin motion-reduce:animate-none" />
        <span className="min-w-0 flex-1">Generating in another tab…</span>
      </div>
    );
  }
  if (runState === "interrupted") {
    return (
      <div
        role="alert"
        data-reply-state="interrupted"
        className="aui-thread-reply-status mx-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-800 dark:bg-amber-500/5 dark:text-amber-200"
      >
        <TriangleAlertIcon className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">
          This response was interrupted before it finished.
        </span>
        <ThreadPrimitive.Resume asChild>
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 border-amber-500/40 bg-transparent hover:bg-amber-500/15 disabled:hidden dark:border-amber-400/30"
          >
            Resume
          </Button>
        </ThreadPrimitive.Resume>
      </div>
    );
  }
  return null;
};

const SessionMessageFile: FileMessagePartComponent = (part) => {
  const image =
    typeof part.mimeType === "string" &&
    typeof part.data === "string" &&
    part.mimeType.toLowerCase().startsWith("image/")
      ? getFileHref(part.data, part.mimeType, part.sourceType)
      : null;
  if (!image) return <File {...part} />;
  return (
    <MessageImage
      type="image"
      image={image}
      status={part.status}
      {...(typeof part.filename === "string" && { filename: part.filename })}
    />
  );
};

const SessionUserFilePart: FileMessagePartComponent = (part) => (
  <div data-slot="aui_user-message-file" className="py-1">
    <SessionMessageFile {...part} />
  </div>
);

const SessionUserImagePart: ImageMessagePartComponent = (part) => (
  <div data-slot="aui_user-message-image" className="py-1">
    <MessageImage {...part} />
  </div>
);

const SessionUserMessage: FC = () => (
  <MessagePrimitive.Root
    data-slot="aui_user-message-root"
    data-role="user"
    className="fade-in slide-in-from-bottom-1 animate-in grid auto-rows-auto grid-cols-[minmax(72px,1fr)_auto] content-start gap-y-2 px-2 duration-150 motion-reduce:animate-none"
  >
    <UserMessageAttachments />
    <div className="aui-user-message-content-wrapper relative col-start-2 min-w-0">
      <div className="aui-user-message-content bg-muted text-foreground rounded-(--composer-radius) px-4 py-2 wrap-break-word empty:hidden">
        <MessagePrimitive.Parts
          components={{
            File: SessionUserFilePart,
            Image: SessionUserImagePart,
          }}
        />
      </div>
      <div className="aui-user-action-bar-wrapper absolute start-0 top-1/2 -translate-x-full -translate-y-1/2 pe-2 rtl:translate-x-full">
        <SessionUserActionBar />
      </div>
    </div>
    <SessionBranchPicker className="col-span-full col-start-1 -me-1 justify-end" />
  </MessagePrimitive.Root>
);

/** The official user-message Edit affordance, revealed without hover on phone. */
const SessionUserActionBar: FC = () => {
  const isPhone = useAppMode() === "phone";
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide={isPhone ? "never" : "not-last"}
      className="aui-user-action-bar-root flex flex-col items-end"
    >
      <ActionBarPrimitive.Edit asChild>
        <TooltipIconButton tooltip="Edit" className="aui-user-action-edit">
          <PencilIcon />
        </TooltipIconButton>
      </ActionBarPrimitive.Edit>
    </ActionBarPrimitive.Root>
  );
};

/** The official native Edit composer: Update appends an edited sibling branch. */
const SessionEditComposer: FC = () => (
  <MessagePrimitive.Root
    data-slot="aui_edit-composer-wrapper"
    className="flex flex-col px-2 [contain-intrinsic-size:auto_200px] [content-visibility:auto]"
  >
    <ComposerPrimitive.Root className="aui-edit-composer-root border-foreground/10 focus-within:border-foreground/25 ms-auto flex w-full max-w-[85%] cursor-text flex-col rounded-(--composer-radius) border bg-(--composer-bg) transition-[border-color]">
      <ComposerPrimitive.Input
        className="aui-edit-composer-input text-foreground min-h-14 w-full resize-none bg-transparent px-4 pt-3 pb-1 text-base outline-none"
        autoFocus
        aria-label="Edit message"
      />
      <div className="aui-edit-composer-footer mx-2.5 mb-2.5 flex items-center gap-1.5 self-end">
        <ComposerPrimitive.Cancel asChild>
          <Button variant="ghost" size="sm" className="h-8 px-3">
            Cancel
          </Button>
        </ComposerPrimitive.Cancel>
        <ComposerPrimitive.Send asChild>
          <Button size="sm" className="h-8 px-3">
            Update
          </Button>
        </ComposerPrimitive.Send>
      </div>
    </ComposerPrimitive.Root>
  </MessagePrimitive.Root>
);

const SessionDefaultToolGroup: FC<PropsWithChildren<{ group: SessionThreadGroupPart }>> = ({
  group,
  children,
}) => {
  const [open, setOpen] = useState(false);
  return (
    <ToolGroupRoot
      variant="ghost"
      open={open || group.counts.requiresAction > 0}
      onOpenChange={setOpen}
    >
      <ToolGroupTrigger
        count={group.indices.length}
        active={group.status.type === "running"}
      />
      <ToolGroupContent>{children}</ToolGroupContent>
    </ToolGroupRoot>
  );
};

const SessionAssistantMessageContent: FC = () => {
  const { TaskGroup = StylistTaskGroup } = useContext(SessionThreadComponentsContext);
  return (
    <div
      data-slot="aui_assistant-message-content"
      className="text-foreground px-2 leading-relaxed wrap-break-word"
    >
      <MessagePrimitive.GroupedParts groupBy={taskAwareGroupBy} indicator="always">
        {({ part, children }) => {
          switch (part.type) {
            case "group-chainOfThought":
              return <div data-slot="aui_chain-of-thought">{children}</div>;
            case "group-tool":
              return <SessionDefaultToolGroup group={part}>{children}</SessionDefaultToolGroup>;
            case "group-task":
              return TaskGroup ? <TaskGroup group={part} /> : null;
            case "group-reasoning": {
              const running = part.status.type === "running";
              const duration = part.timing?.completedAt === undefined
                ? undefined
                : Math.round((part.timing.completedAt - part.timing.startedAt) / 1000);
              return (
                <ReasoningRoot streaming={running}>
                  <ReasoningTrigger active={running} duration={duration} />
                  <ReasoningContent aria-busy={running}>
                    <ReasoningText>{children}</ReasoningText>
                  </ReasoningContent>
                </ReasoningRoot>
              );
            }
            case "text":
              return <MarkdownText />;
            case "reasoning":
              return <Reasoning {...part} />;
            case "tool-call":
              return part.toolUI ?? <StylistToolCall {...part} />;
            case "data":
              return part.dataRendererUI;
            case "file":
              return (
                <div data-slot="aui_assistant-message-file" className="py-1">
                  <SessionMessageFile {...part} />
                </div>
              );
            case "image":
              return (
                <div data-slot="aui_assistant-message-image" className="py-1">
                  <MessageImage {...part} />
                </div>
              );
            case "indicator":
              return (
                <span
                  data-slot="aui_assistant-message-indicator"
                  className="animate-pulse font-sans motion-reduce:animate-none"
                  aria-label="Assistant is working"
                >
                  {"●"}
                </span>
              );
            default:
              return null;
          }
        }}
      </MessagePrimitive.GroupedParts>
      <SessionMessageError />
    </div>
  );
};

/**
 * The session's assistant message: official primitives with native Edit
 * (on the user message), Reload and BranchPicker; no app intercept.
 */
export const SessionAssistantMessage: FC = () => {
  const isPhone = useAppMode() === "phone";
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
    desktop.addEventListener("change", clearOnPhone);
    return () => {
      desktop.removeEventListener("change", clearOnPhone);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [actionBarFocusWithin]);
  return (
    <MessagePrimitive.Root
      ref={messageRootRef}
      data-slot="aui_assistant-message-root"
      data-role="assistant"
      tabIndex={isPhone ? undefined : 0}
      onFocusCapture={() => setActionBarFocusWithin(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setActionBarFocusWithin(false);
        }
      }}
      className="fade-in slide-in-from-bottom-1 animate-in relative -mb-7.5 pb-7.5 duration-150 motion-reduce:animate-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      <SessionAssistantMessageContent />
      <div
        data-slot="aui_assistant-message-footer"
        className="ms-2 flex min-h-7.5 items-center gap-1 pt-1.5"
      >
        <SessionBranchPicker />
        <AssistantActionBar focusWithin={actionBarFocusWithin} />
      </div>
    </MessagePrimitive.Root>
  );
};

const AssistantActionBar: FC<{ focusWithin: boolean }> = ({ focusWithin }) => {
  const isPhone = useAppMode() === "phone";
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide={isPhone || focusWithin ? "never" : "not-last"}
      className="aui-assistant-action-bar-root text-muted-foreground animate-in fade-in col-start-3 row-start-2 -ms-1 flex gap-1 duration-200 motion-reduce:animate-none"
    >
      <ActionBarPrimitive.Copy asChild>
        <TooltipIconButton tooltip="Copy">
          <AuiIf condition={(s) => s.message.isCopied}>
            <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out motion-reduce:animate-none" />
          </AuiIf>
          <AuiIf condition={(s) => !s.message.isCopied}>
            <CopyIcon className="animate-in zoom-in-75 fade-in duration-150 motion-reduce:animate-none" />
          </AuiIf>
        </TooltipIconButton>
      </ActionBarPrimitive.Copy>
      <AuiIf condition={(s) => s.thread.capabilities.feedback}>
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
      <ActionBarPrimitive.Reload asChild>
        <TooltipIconButton tooltip="Reload">
          <RefreshCwIcon />
        </TooltipIconButton>
      </ActionBarPrimitive.Reload>
      <ActionBarMorePrimitive.Root>
        <ActionBarMorePrimitive.Trigger asChild>
          <TooltipIconButton tooltip="More" className="data-[state=open]:bg-accent">
            <MoreHorizontalIcon />
          </TooltipIconButton>
        </ActionBarMorePrimitive.Trigger>
        <ActionBarMorePrimitive.Content
          side="bottom"
          align="start"
          sideOffset={6}
          className="aui-action-bar-more-content bg-popover text-popover-foreground data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:animate-out data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 min-w-[8rem] overflow-hidden rounded-xl border p-1.5 motion-reduce:data-[state=closed]:animate-none motion-reduce:data-[state=open]:animate-none"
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

/** The official BranchPickerPrimitive composition; hidden for a single branch. */
const SessionBranchPicker: FC<{ className?: string }> = ({ className }) => (
  <BranchPickerPrimitive.Root
    hideWhenSingleBranch
    data-slot="aui_branch-picker-root"
    className={cn(
      "aui-branch-picker-root text-muted-foreground -ms-2 me-2 inline-flex items-center text-xs",
      className,
    )}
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
