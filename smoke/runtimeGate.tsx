/* eslint-disable react-refresh/only-export-components -- this file is a packaged smoke harness, never an HMR-refreshed UI module. */
// §6.5 packaged-Tauri pre-code gate.
//
// Runs inside the packaged Tauri window (production CSP, production webview) and
// records the measured facts for the contract's Client prerequisites:
//
// 1. fetch with bearer + X-AnyWear-Client-Version, JSON POST and text/event-stream;
//    response.body.getReader() delivers frames before the response ends using
//    TextDecoder(..., {stream: true}); the fixture only sends the second frame
//    after the client acknowledges the first one it decoded.
// 2. AbortController.abort() settles the pending read promptly; the fixture
//    server keeps counting regardless (the reply continues); a separate Stop POST
//    changes the fixture server's state.
// 3. no service worker / cache layer; CSP violations are observed by the caller.
// 4. the real React 19 useExternalStoreRuntime(adapter) over
//    ExportedMessageRepository.fromBranchableArray: BranchPicker clicks switch
//    branches through setMessages, Edit creates a new sibling only after the
//    host publishes the refreshed server tree (old branch retained), Reload uses
//    config.sourceId, a rejected edit/reload leaves the repository intact, the
//    optimistic user echo is replaced without duplication, and isRunning/Stop
//    follow the host's server state.
//
// All DOM interactions run against the real @assistant-ui/react primitives; the
// host controller below is the test fixture's server stand-in, not a runtime mock.

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ActionBarPrimitive,
  AssistantRuntimeProvider,
  AuiIf,
  BranchPickerPrimitive,
  ComposerPrimitive,
  ExportedMessageRepository,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
  type AppendMessage,
  type ExternalStoreAdapter,
  type MessageStatus,
  type ThreadMessage,
  type ThreadMessageLike,
} from '@assistant-ui/react';

const GATE_ORIGIN = 'http://127.0.0.1:38471';
const GATE_AUTH_TOKEN = 'smoke-gate-token';
const GATE_CLIENT_VERSION = '27';

export interface RuntimeGateResult {
  readonly passed: boolean;
  readonly problems: readonly string[];
  readonly api: {
    readonly readableStream: boolean;
    readonly responseBody: boolean;
    readonly textDecoder: boolean;
    readonly abortController: boolean;
    readonly cryptoRandomUUID: boolean;
    readonly randomUUID: string;
  };
  readonly fetch: {
    readonly headerAuthorization: string | null;
    readonly headerClientVersion: string | null;
    readonly jsonBody: string | null;
    readonly contentType: string | null;
    readonly firstFrameBeforeEof: boolean;
    readonly frames: readonly string[];
    readonly streamFrames: readonly string[];
  };
  readonly abort: {
    readonly abortedPromptly: boolean;
    readonly abortElapsedMs: number;
    readonly abortOutcome: string;
    readonly serverContinued: boolean;
    readonly stopStateChanged: boolean;
    readonly serverSawDisconnect: boolean;
  };
  readonly storage: {
    readonly serviceWorkerRegistrations: number;
    readonly serviceWorkerController: boolean;
    readonly cacheKeys: readonly string[];
  };
  readonly runtime: Record<string, unknown>;
}

type GateItem = { readonly message: ThreadMessageLike; readonly parentId: string | null };
interface GateSnapshot {
  readonly items: readonly GateItem[];
  readonly headId: string | null;
  readonly isRunning: boolean;
}

interface BranchChange {
  readonly headId: string | null;
  readonly visibleMessageIds: readonly string[];
}

interface GateCounters {
  newCalls: number;
  newCompleted: number;
  editCalls: number;
  editCompleted: number;
  reloadCalls: number;
  reloadCompleted: number;
  cancelCalls: number;
  cancelCompleted: number;
}

const COMPLETE: MessageStatus = { type: 'complete', reason: 'stop' };
const RUNNING: MessageStatus = { type: 'running' };
const CANCELLED: MessageStatus = { type: 'incomplete', reason: 'cancelled' };

function userLike(id: string, text: string): ThreadMessageLike {
  return {
    id,
    role: 'user',
    content: text === '' ? [] : [{ type: 'text', text }],
    createdAt: new Date(),
    metadata: { custom: {} },
  };
}

function assistantLike(id: string, text: string, status: MessageStatus): ThreadMessageLike {
  return {
    id,
    role: 'assistant',
    content: text === '' ? [] : [{ type: 'text', text }],
    status,
    createdAt: new Date(),
    metadata: { custom: {} },
  };
}

function textOf(message: AppendMessage): string {
  return message.content
    .filter((part): part is { readonly type: 'text'; readonly text: string } => part.type === 'text')
    .map((part) => part.text)
    .join('');
}

function userTextCount(messages: readonly ThreadMessage[], text: string): number {
  return messages.filter((message) => message.role === 'user' && message.content.some(
    (part) => part.type === 'text' && part.text === text,
  )).length;
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

async function settleReact(): Promise<void> {
  await sleep(20);
  await sleep(20);
}

function waitFor(description: string, timeoutMs: number, predicate: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const check = (): void => {
      try {
        if (predicate()) {
          resolve();
          return;
        }
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      if (Date.now() >= deadline) {
        reject(new Error(`§6.5 runtime gate timed out: ${description}`));
        return;
      }
      window.setTimeout(check, 20);
    };
    check();
  });
}

// --- fixture host (the gate's server stand-in) -----------------------------

class RuntimeGateController {
  state: GateSnapshot;
  readonly listeners = new Set<() => void>();
  readonly counters: GateCounters = {
    newCalls: 0,
    newCompleted: 0,
    editCalls: 0,
    editCompleted: 0,
    reloadCalls: 0,
    reloadCompleted: 0,
    cancelCalls: 0,
    cancelCompleted: 0,
  };
  readonly branches: BranchChange[] = [];
  readonly setMessagesCalls: string[][] = [];
  readonly facts: Record<string, unknown> = {};
  runtime: ReturnType<typeof useExternalStoreRuntime> | null = null;
  failNextEdit = false;
  failNextReload = false;
  refreshCount = 0;
  lastNew: { readonly serverUserId: string; readonly serverAssistantId: string } | null = null;
  lastEdit: { readonly user: string; readonly assistant: string } | null = null;
  lastReloadAssistant: string | null = null;
  private requestId = 0;

  constructor(initial: GateSnapshot) {
    this.state = initial;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): GateSnapshot => this.state;

  publish(patch: Partial<GateSnapshot>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  attachRuntime(runtime: ReturnType<typeof useExternalStoreRuntime>): void {
    this.runtime = runtime;
  }

  recordSetMessages(messages: readonly ThreadMessage[]): void {
    this.setMessagesCalls.push(messages.map((message) => message.id));
  }

  recordBranchChange(event: BranchChange): void {
    this.branches.push({ headId: event.headId, visibleMessageIds: [...event.visibleMessageIds] });
    this.publish({ headId: event.headId });
  }

  nextId(prefix: string): string {
    this.requestId += 1;
    return `${prefix}-${this.requestId}`;
  }

  async onNew(message: AppendMessage): Promise<void> {
    this.counters.newCalls += 1;
    try {
      const text = textOf(message);
      const parentId = message.parentId;
      const before = this.state.items;
      const optimisticId = this.nextId('optimistic-user');
      // Runtime-only optimistic echo plus the runtime's own local placeholder.
      this.publish({
        items: [...before, { message: userLike(optimisticId, text), parentId }],
        headId: optimisticId,
        isRunning: true,
      });
      await settleReact();
      const optimisticState = this.runtime!.thread.getState();
      const optimistic = {
        tempId: optimisticId,
        visibleIds: optimisticState.messages.map((entry) => entry.id),
        temporaryEchoVisible: optimisticState.messages.some((entry) => entry.id === optimisticId),
        placeholderVisible: optimisticState.messages.at(-1)?.role === 'assistant'
          && optimisticState.messages.at(-1)?.id !== optimisticId,
        textCount: userTextCount(optimisticState.messages, text),
      };

      const serverUserId = this.nextId('server-user');
      const serverAssistantId = this.nextId('server-assistant');
      this.lastNew = { serverUserId, serverAssistantId };
      this.refreshCount += 1;
      // The 201 receipt: the host reloads the server tree and rebuilds the repo.
      this.publish({
        items: [
          ...before,
          { message: userLike(serverUserId, text), parentId },
          { message: assistantLike(serverAssistantId, '', RUNNING), parentId: serverUserId },
        ],
        headId: serverAssistantId,
        isRunning: true,
      });
      await settleReact();
      const after = this.runtime!.thread.getState();
      this.facts.optimistic = {
        ...optimistic,
        afterIds: after.messages.map((entry) => entry.id),
        afterTextCount: userTextCount(after.messages, text),
        tempGone: !after.messages.some((entry) => entry.id === optimisticId),
        serverUserVisible: after.messages.some((entry) => entry.id === serverUserId),
        serverAssistantVisible: after.messages.some((entry) => entry.id === serverAssistantId),
        startedRunning: optimisticState.isRunning,
      };
    } finally {
      this.counters.newCompleted += 1;
    }
  }

  async onEdit(message: AppendMessage): Promise<void> {
    this.counters.editCalls += 1;
    try {
      const text = textOf(message);
      if (this.failNextEdit) {
        this.failNextEdit = false;
        this.facts.editRejected = { sourceId: message.sourceId, text, rejected: true };
        await settleReact();
        throw new Error('§6.5 gate: simulated rejected edit');
      }
      const source = this.state.items.find((item) => item.message.id === message.sourceId);
      const parentId = source?.parentId ?? null;
      const before = this.state.items;
      const user = this.nextId('edited-user');
      const assistant = this.nextId('edited-assistant');
      this.lastEdit = { user, assistant };
      this.refreshCount += 1;
      this.facts.editAccepted = { sourceId: message.sourceId, text };
      this.publish({
        items: [
          ...before,
          { message: userLike(user, text), parentId },
          { message: assistantLike(assistant, '', RUNNING), parentId: user },
        ],
        headId: assistant,
        isRunning: true,
      });
      await settleReact();
      this.facts.editResult = {
        visibleIds: this.runtime!.thread.getState().messages.map((entry) => entry.id),
        siblingParentId: parentId,
        newUserId: user,
        newAssistantId: assistant,
      };
    } finally {
      this.counters.editCompleted += 1;
    }
  }

  async onReload(parentId: string | null, config: { readonly sourceId?: string | null }): Promise<void> {
    this.counters.reloadCalls += 1;
    try {
      const sourceId = config.sourceId ?? null;
      if (this.failNextReload) {
        this.failNextReload = false;
        this.facts.reloadRejected = { parentId, sourceId, rejected: true };
        await settleReact();
        throw new Error('§6.5 gate: simulated rejected reload');
      }
      const assistant = this.nextId('reloaded-assistant');
      this.lastReloadAssistant = assistant;
      this.refreshCount += 1;
      this.facts.reloadAccepted = { parentId, sourceId };
      this.publish({
        items: [...this.state.items, { message: assistantLike(assistant, '', RUNNING), parentId }],
        headId: assistant,
        isRunning: true,
      });
      await settleReact();
      this.facts.reloadResult = {
        visibleIds: this.runtime!.thread.getState().messages.map((entry) => entry.id),
        newAssistantId: assistant,
        parentId,
      };
    } finally {
      this.counters.reloadCompleted += 1;
    }
  }

  async onCancel(): Promise<void> {
    this.counters.cancelCalls += 1;
    try {
      const state = this.runtime!.thread.getState();
      const tail = state.messages.at(-1);
      const targetId = tail?.id ?? null;
      const before = {
        runningBeforeResponse: state.isRunning,
        targetId,
        targetRole: tail?.role ?? null,
      };
      await sleep(25);
      // The server has not answered Stop yet: the runtime must still report it.
      const stillRunning = this.runtime!.thread.getState().isRunning;
      this.publish({
        items: this.state.items.map((item) => (
          item.message.id === targetId && item.message.role === 'assistant'
            ? { ...item, message: assistantLike(item.message.id as string, 'Partial answer', CANCELLED) }
            : item
        )),
        headId: this.state.headId,
        isRunning: false,
      });
      await settleReact();
      const after = this.runtime!.thread.getState();
      this.facts.cancel = {
        ...before,
        runningWhileAwaitingServer: stillRunning,
        runningAfterStop: after.isRunning,
        lastStatusAfterStop: after.messages.at(-1)?.status ?? null,
        lastIdAfterStop: after.messages.at(-1)?.id ?? null,
      };
    } finally {
      this.counters.cancelCompleted += 1;
    }
  }
}

// --- real React 19 external-store runtime ----------------------------------

function GateMessage() {
  const role = useAuiState((state) => state.message.role);
  const isEditing = useAuiState((state) => state.message.composer.isEditing);
  if (isEditing) {
    return (
      <MessagePrimitive.Root data-gate-role="edit">
        <ComposerPrimitive.Root>
          <ComposerPrimitive.Input data-gate="edit-input" aria-label="Edit message" />
          <ComposerPrimitive.Send data-gate="edit-send">Update</ComposerPrimitive.Send>
        </ComposerPrimitive.Root>
      </MessagePrimitive.Root>
    );
  }
  return (
    <MessagePrimitive.Root data-gate-role={role}>
      <MessagePrimitive.Parts />
      {role === 'assistant' ? (
        <BranchPickerPrimitive.Root>
          <BranchPickerPrimitive.Previous data-gate="branch-previous">Previous</BranchPickerPrimitive.Previous>
          <BranchPickerPrimitive.Number /> / <BranchPickerPrimitive.Count />
          <BranchPickerPrimitive.Next data-gate="branch-next">Next</BranchPickerPrimitive.Next>
        </BranchPickerPrimitive.Root>
      ) : null}
      {role === 'user' ? (
        <ActionBarPrimitive.Root>
          <ActionBarPrimitive.Edit data-gate="edit">Edit</ActionBarPrimitive.Edit>
        </ActionBarPrimitive.Root>
      ) : (
        <ActionBarPrimitive.Root>
          <ActionBarPrimitive.Reload data-gate="reload">Reload</ActionBarPrimitive.Reload>
        </ActionBarPrimitive.Root>
      )}
    </MessagePrimitive.Root>
  );
}

function GateApp({ controller }: { readonly controller: RuntimeGateController }) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const repository = useMemo(
    () => ExportedMessageRepository.fromBranchableArray(snapshot.items, { headId: snapshot.headId }),
    [snapshot.items, snapshot.headId],
  );
  const adapter = useMemo<ExternalStoreAdapter>(() => ({
    messageRepository: repository,
    setMessages: (messages) => controller.recordSetMessages(messages),
    isRunning: snapshot.isRunning,
    onNew: (message) => controller.onNew(message),
    onEdit: (message) => controller.onEdit(message),
    onReload: (parentId, config) => controller.onReload(parentId, config),
    onCancel: () => controller.onCancel(),
    unstable_onBranchChange: (event) => controller.recordBranchChange(event),
  }), [controller, repository, snapshot.isRunning]);
  const runtime = useExternalStoreRuntime(adapter);
  useEffect(() => {
    controller.attachRuntime(runtime);
  }, [controller, runtime]);
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root data-gate="thread">
        <ThreadPrimitive.Viewport>
          <ThreadPrimitive.Messages>{() => <GateMessage />}</ThreadPrimitive.Messages>
        </ThreadPrimitive.Viewport>
        <ComposerPrimitive.Root>
          <ComposerPrimitive.Input aria-label="Gate message input" />
          <ComposerPrimitive.Send data-gate="send">Send</ComposerPrimitive.Send>
          <AuiIf condition={(state) => state.composer.canCancel}>
            <ComposerPrimitive.Cancel data-gate="cancel">Stop</ComposerPrimitive.Cancel>
          </AuiIf>
        </ComposerPrimitive.Root>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}

// --- exported orchestration ------------------------------------------------

interface FixtureStreamState {
  readonly authorization: string | null;
  readonly clientVersion: string | null;
  readonly jsonBody: string | null;
  readonly ackBeforeEnd: boolean;
}

interface FixtureAbortState {
  readonly ticks: number;
  readonly opened: boolean;
  readonly closed: boolean;
  readonly stopState: string;
  readonly stopPosts: number;
}

interface FixtureState {
  readonly stream: FixtureStreamState;
  readonly abort: FixtureAbortState;
}

async function readFixtureState(): Promise<FixtureState> {
  const response = await fetch(`${GATE_ORIGIN}/gate/state`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`§6.5 gate: fixture state read failed (${response.status})`);
  return await response.json() as FixtureState;
}

function jsonHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${GATE_AUTH_TOKEN}`,
    'X-AnyWear-Client-Version': GATE_CLIENT_VERSION,
    'Content-Type': 'application/json',
    ...extra,
  };
}

async function readStreamFrames(): Promise<{
  readonly frames: readonly string[];
  readonly contentType: string | null;
  readonly firstFrameBeforeEof: boolean;
}> {
  const frames: string[] = [];
  const response = await fetch(`${GATE_ORIGIN}/gate/stream`, {
    method: 'POST',
    headers: jsonHeaders({ Accept: 'text/event-stream' }),
    body: JSON.stringify({ gate: 'stream', sequence: 1, nested: { ok: true } }),
  });
  if (!response.ok) throw new Error(`§6.5 gate: stream fetch failed (${response.status})`);
  if (response.body === null) throw new Error('§6.5 gate: Response.body is null');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let ackSent = false;
  let firstFrameBeforeEof = false;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    buffer += decoder.decode(next.value, { stream: true });
    let boundary = buffer.indexOf('\n\n');
    while (boundary >= 0) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const nameLine = frame.split('\n').find((line) => line.startsWith('event:'));
      const name = nameLine === undefined ? '' : nameLine.slice('event:'.length).trim();
      if (name !== '') frames.push(name);
      if (name === 'snapshot' && !ackSent) {
        ackSent = true;
        const ack = await fetch(`${GATE_ORIGIN}/gate/stream-ack`, {
          method: 'POST',
          headers: jsonHeaders(),
          body: JSON.stringify({ streamId: 'gate-stream' }),
        });
        const body = await ack.json() as { readonly beforeEnd?: boolean };
        firstFrameBeforeEof = body.beforeEnd === true;
      }
      boundary = buffer.indexOf('\n\n');
    }
  }
  return {
    frames,
    contentType: response.headers.get('content-type'),
    firstFrameBeforeEof,
  };
}

async function runAbortGate(): Promise<RuntimeGateResult['abort']> {
  const controller = new AbortController();
  const response = await fetch(`${GATE_ORIGIN}/gate/abort-stream`, {
    method: 'GET',
    headers: jsonHeaders({ Accept: 'text/event-stream' }),
    signal: controller.signal,
  });
  if (!response.ok) throw new Error(`§6.5 gate: abort-stream fetch failed (${response.status})`);
  if (response.body === null) throw new Error('§6.5 gate: abort-stream has no body');
  const reader = response.body.getReader();
  const first = await reader.read();
  if (first.done) throw new Error('§6.5 gate: abort-stream ended before its first frame');
  const ticksBeforeAbort = (await readFixtureState()).abort.ticks;
  const abortStartedAt = performance.now();
  controller.abort();
  const outcome = await Promise.race([
    reader.read().then(() => 'resolved', () => 'rejected'),
    sleep(1_500).then(() => 'timeout'),
  ]);
  const abortElapsedMs = performance.now() - abortStartedAt;
  await sleep(400);
  const afterAbort = await readFixtureState();
  const stopResponse = await fetch(`${GATE_ORIGIN}/gate/stop`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ reason: 'gate-stop' }),
  });
  const stopBody = await stopResponse.json() as { readonly state?: string };
  const afterStop = await readFixtureState();
  return {
    abortedPromptly: outcome !== 'timeout' && abortElapsedMs < 1_000 && controller.signal.aborted,
    abortElapsedMs: Math.round(abortElapsedMs),
    abortOutcome: outcome,
    serverContinued: afterAbort.abort.ticks > ticksBeforeAbort,
    stopStateChanged: stopBody.state === 'stopped' && afterStop.abort.stopState === 'stopped',
    serverSawDisconnect: afterAbort.abort.closed,
  };
}

function exportedIds(runtime: NonNullable<RuntimeGateController['runtime']>): string[] {
  return runtime.thread.export().messages.map((entry) => entry.message.id);
}

function visibleIds(runtime: NonNullable<RuntimeGateController['runtime']>): string[] {
  return runtime.thread.getState().messages.map((entry) => entry.id);
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

async function runPinnedRuntimeGate(): Promise<Record<string, unknown>> {
  const container = document.createElement('div');
  container.id = 'runtime-gate-root';
  document.body.appendChild(container);
  const root = createRoot(container);
  const controller = new RuntimeGateController({
    items: [
      { message: userLike('m1', 'Initial question'), parentId: null },
      { message: assistantLike('m2', 'First answer', COMPLETE), parentId: 'm1' },
      { message: assistantLike('m3', 'Second answer', COMPLETE), parentId: 'm1' },
    ],
    headId: 'm2',
    isRunning: false,
  });
  try {
    root.render(<GateApp controller={controller} />);
    await waitFor('the real useExternalStoreRuntime hook did not mount', 5_000, () => controller.runtime !== null);
    await settleReact();
    const runtime = controller.runtime!;
    const state = runtime.thread.getState();
    const result: Record<string, unknown> = {
      pinnedHook: true,
      initialIds: state.messages.map((entry) => entry.id),
      capabilities: {
        switchToBranch: state.capabilities.switchToBranch,
        edit: state.capabilities.edit,
        reload: state.capabilities.reload,
        cancel: state.capabilities.cancel,
      },
    };

    // BranchPicker → switchToBranch → unstable_onBranchChange + setMessages.
    const beforeSwitchIds = visibleIds(runtime);
    const beforeSwitchExport = exportedIds(runtime);
    const nextButton = container.querySelector<HTMLButtonElement>('[data-gate-role="assistant"] [data-gate="branch-next"]');
    if (nextButton === null) throw new Error('§6.5 gate: BranchPicker Next button is missing');
    nextButton.click();
    await waitFor('BranchPicker click did not report a branch change', 3_000, () => controller.branches.length > 0);
    await settleReact();
    const firstBranchEvent = controller.branches[0]!;
    result.branchSwitch = {
      headId: firstBranchEvent.headId,
      visibleMessageIds: firstBranchEvent.visibleMessageIds,
      stateIds: visibleIds(runtime),
      setMessagesCalls: controller.setMessagesCalls.length,
      setMessagesReported: controller.setMessagesCalls.at(-1) ?? null,
      withoutServerRefresh: controller.refreshCount === 0,
      oldBranchStillExported: beforeSwitchExport.includes('m2') && beforeSwitchExport.includes('m3'),
      beforeSwitchIds,
    };
    const previousButton = container.querySelector<HTMLButtonElement>('[data-gate-role="assistant"] [data-gate="branch-previous"]');
    if (previousButton === null) throw new Error('§6.5 gate: BranchPicker Previous button is missing after the switch');
    previousButton.click();
    await waitFor('BranchPicker Previous did not report a branch change', 3_000, () => controller.branches.length > 1);
    await settleReact();
    result.branchSwitchBack = {
      headId: controller.branches[1]!.headId,
      stateIds: visibleIds(runtime),
    };

    // Edit rejection: the prior repository is untouched.
    const editButton = (): HTMLButtonElement | null => container.querySelector<HTMLButtonElement>('[data-gate-role="user"] [data-gate="edit"]');
    const editInput = (): HTMLTextAreaElement | HTMLInputElement | null => container.querySelector<HTMLTextAreaElement | HTMLInputElement>('[data-gate="edit-input"]');
    const clickEdit = async (text: string): Promise<void> => {
      if (editInput() === null) {
        const button = editButton();
        if (button === null) throw new Error('§6.5 gate: user message Edit button is missing');
        button.click();
        await waitFor('the official Edit composer did not open', 3_000, () => editInput() !== null);
        await settleReact();
      }
      const input = editInput();
      if (input === null) throw new Error('§6.5 gate: Edit composer input is missing');
      setNativeValue(input, text);
      await settleReact();
      const send = container.querySelector<HTMLButtonElement>('[data-gate="edit-send"]');
      if (send === null) throw new Error('§6.5 gate: Edit composer Update button is missing');
      send.click();
    };

    const beforeEditIds = visibleIds(runtime);
    const beforeEditExport = exportedIds(runtime);
    controller.failNextEdit = true;
    await clickEdit('Edited question A');
    await waitFor('rejected edit did not settle', 4_000, () => controller.counters.editCompleted >= 1);
    await settleReact();
    result.editRejection = {
      rejected: true,
      priorRepositoryIntact: sameIds(beforeEditIds, visibleIds(runtime))
        && sameIds(beforeEditExport, exportedIds(runtime)),
      visibleIds: visibleIds(runtime),
    };

    await clickEdit('Edited question A');
    await waitFor('accepted edit did not settle', 4_000, () => controller.counters.editCompleted >= 2);
    await settleReact();
    const editedAssistantId = controller.lastEdit?.assistant ?? '';
    const editStateIds = visibleIds(runtime);
    const editExport = runtime.thread.export();
    const editParents = new Map(editExport.messages.map((entry) => [entry.message.id, entry.parentId]));
    result.edit = {
      ...(controller.facts.editAccepted as Record<string, unknown>),
      newUserId: controller.lastEdit?.user ?? null,
      newAssistantId: editedAssistantId,
      visibleIds: editStateIds,
      newSiblingParentId: editParents.get(controller.lastEdit?.user ?? '') ?? null,
      newAssistantParentId: editParents.get(editedAssistantId) ?? null,
      oldBranchRetained: ['m1', 'm2', 'm3'].every((id) => editExport.messages.some((entry) => entry.message.id === id)),
      oldRootParent: editParents.get('m1') ?? null,
      stateIsRunning: runtime.thread.getState().isRunning,
    };

    // Complete the edited reply, then test reload rejection and success.
    controller.publish({
      items: controller.state.items.map((item) => (
        item.message.id === editedAssistantId
          ? { ...item, message: assistantLike(editedAssistantId, 'Edited answer', COMPLETE) }
          : item
      )),
      isRunning: false,
    });
    await settleReact();

    const beforeReloadIds = visibleIds(runtime);
    const beforeReloadExport = exportedIds(runtime);
    controller.failNextReload = true;
    const reloadButton = (): HTMLButtonElement | null => container.querySelector<HTMLButtonElement>('[data-gate-role="assistant"] [data-gate="reload"]');
    const firstReload = reloadButton();
    if (firstReload === null) throw new Error('§6.5 gate: assistant Reload button is missing');
    firstReload.click();
    await waitFor('rejected reload did not settle', 4_000, () => controller.counters.reloadCompleted >= 1);
    await settleReact();
    result.reloadRejection = {
      rejected: true,
      priorRepositoryIntact: sameIds(beforeReloadIds, visibleIds(runtime))
        && sameIds(beforeReloadExport, exportedIds(runtime)),
      visibleIds: visibleIds(runtime),
    };

    const secondReload = reloadButton();
    if (secondReload === null) throw new Error('§6.5 gate: assistant Reload button disappeared after rejection');
    secondReload.click();
    await waitFor('accepted reload did not settle', 4_000, () => controller.counters.reloadCompleted >= 2);
    await settleReact();
    const reloadExport = runtime.thread.export();
    const reloadedId = controller.lastReloadAssistant ?? '';
    const reloadParents = new Map(reloadExport.messages.map((entry) => [entry.message.id, entry.parentId]));
    result.reload = {
      ...(controller.facts.reloadAccepted as Record<string, unknown>),
      newAssistantId: reloadedId,
      visibleIds: visibleIds(runtime),
      newAssistantParentId: reloadParents.get(reloadedId) ?? null,
      oldReplyRetained: reloadExport.messages.some((entry) => entry.message.id === editedAssistantId),
      siblingIdsUnderUser: reloadExport.messages
        .filter((entry) => entry.parentId === controller.lastEdit?.user)
        .map((entry) => entry.message.id),
    };
    controller.publish({
      items: controller.state.items.map((item) => (
        item.message.id === reloadedId
          ? { ...item, message: assistantLike(reloadedId, 'Reloaded answer', COMPLETE) }
          : item
      )),
      isRunning: false,
    });
    await settleReact();

    // Optimistic echo → persisted user + pending assistant, without duplication.
    runtime.thread.composer.setText('Fresh question');
    await settleReact();
    runtime.thread.composer.send();
    await waitFor('composer send did not reach onNew', 6_000, () => controller.counters.newCompleted >= 1);
    await settleReact();
    result.optimistic = controller.facts.optimistic;
    const freshAssistantId = controller.lastNew?.serverAssistantId ?? '';
    controller.publish({
      items: controller.state.items.map((item) => (
        item.message.id === freshAssistantId
          ? { ...item, message: assistantLike(freshAssistantId, 'Fresh answer', COMPLETE) }
          : item
      )),
      isRunning: false,
    });
    await settleReact();
    const afterFresh = runtime.thread.getState();
    result.afterFresh = {
      visibleIds: afterFresh.messages.map((entry) => entry.id),
      isRunning: afterFresh.isRunning,
      lastRole: afterFresh.messages.at(-1)?.role ?? null,
      lastStatus: afterFresh.messages.at(-1)?.status ?? null,
      freshUserTextCount: userTextCount(afterFresh.messages, 'Fresh question'),
    };

    // isRunning / Stop follow the host's server state.
    controller.publish({
      items: [
        ...controller.state.items,
        { message: assistantLike('stop-assistant', 'Partial answer', RUNNING), parentId: controller.lastNew?.serverUserId ?? null },
      ],
      headId: 'stop-assistant',
      isRunning: true,
    });
    await settleReact();
    const runningBeforeStop = runtime.thread.getState();
    await waitFor('Stop button did not render while running', 2_000, () => container.querySelector('[data-gate="cancel"]') !== null);
    const cancelButton = container.querySelector<HTMLButtonElement>('[data-gate="cancel"]');
    result.stop = {
      runningBeforeStop: runningBeforeStop.isRunning,
      cancelCapable: runningBeforeStop.capabilities.cancel,
      stopButtonRendered: cancelButton !== null,
    };
    cancelButton?.click();
    await waitFor('cancelRun did not settle', 4_000, () => controller.counters.cancelCompleted >= 1);
    await settleReact();
    result.stop = {
      ...(result.stop as Record<string, unknown>),
      ...(controller.facts.cancel as Record<string, unknown>),
      stateIsRunningAfterStop: runtime.thread.getState().isRunning,
    };
    return result;
  } finally {
    root.unmount();
    container.remove();
  }
}

/**
 * Runs the §6.5 packaged-webview gate. Throws with a description when a measured
 * capability or runtime behaviour is missing; resolves the measured facts only
 * when every check below passed.
 */
export async function runRuntimeGate(): Promise<RuntimeGateResult> {
  const api = {
    readableStream: typeof ReadableStream === 'function',
    responseBody: typeof Response !== 'undefined' && 'body' in Response.prototype,
    textDecoder: typeof TextDecoder === 'function',
    abortController: typeof AbortController === 'function',
    cryptoRandomUUID: typeof crypto.randomUUID === 'function',
    randomUUID: typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : '',
  };
  const stream = await readStreamFrames();
  const state = await readFixtureState();
  const abort = await runAbortGate();
  const registrations = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistrations() : [];
  const cacheKeys = typeof caches === 'undefined' ? [] : await caches.keys();
  const storage = {
    serviceWorkerRegistrations: registrations.length,
    serviceWorkerController: 'serviceWorker' in navigator && navigator.serviceWorker.controller !== null,
    cacheKeys,
  };
  const runtime = await runPinnedRuntimeGate();

  const problems: string[] = [];
  const expect = (condition: boolean, message: string): void => {
    if (!condition) problems.push(message);
  };
  expect(api.readableStream, 'ReadableStream is missing in the packaged webview');
  expect(api.responseBody, 'Response.body is missing in the packaged webview');
  expect(api.textDecoder, 'TextDecoder is missing in the packaged webview');
  expect(api.abortController, 'AbortController is missing in the packaged webview');
  expect(api.cryptoRandomUUID, 'crypto.randomUUID is missing in the packaged webview');
  expect(/^[0-9a-f-]{36}$/.test(api.randomUUID), 'crypto.randomUUID did not return a UUID');
  expect(state.stream.authorization === `Bearer ${GATE_AUTH_TOKEN}`, 'the stream fetch did not send the bearer token');
  expect(state.stream.clientVersion === GATE_CLIENT_VERSION, 'the stream fetch did not send X-AnyWear-Client-Version: 27');
  expect(state.stream.jsonBody === JSON.stringify({ gate: 'stream', sequence: 1, nested: { ok: true } }), 'the JSON POST body did not arrive intact');
  expect(stream.contentType !== null && stream.contentType.includes('text/event-stream'), `text/event-stream was not the response content type (${String(stream.contentType)})`);
  expect(stream.firstFrameBeforeEof, 'the first SSE frame did not arrive before the response ended');
  expect(state.stream.ackBeforeEnd, 'the server never observed the early frame acknowledgement');
  expect(sameIds(stream.frames, ['snapshot', 'update', 'done']), `the stream did not deliver snapshot/update/done in order (${stream.frames.join(',')})`);
  expect(abort.abortedPromptly, `AbortController.abort() did not settle the pending read promptly (${abort.abortElapsedMs} ms, ${abort.abortOutcome})`);
  expect(abort.serverContinued, 'the fixture server reply did not continue after the client abort');
  expect(abort.stopStateChanged, 'the separate Stop POST did not change the fixture server state');
  expect(storage.serviceWorkerRegistrations === 0, 'a service worker is registered in the packaged webview');
  expect(storage.serviceWorkerController === false, 'a service worker is controlling the packaged webview');
  expect(storage.cacheKeys.length === 0, `the cache storage is not empty (${storage.cacheKeys.join(',')})`);
  expectRuntimeGate(runtime, expect);

  const result: RuntimeGateResult = {
    passed: problems.length === 0,
    problems,
    api,
    fetch: {
      headerAuthorization: state.stream.authorization,
      headerClientVersion: state.stream.clientVersion,
      jsonBody: state.stream.jsonBody,
      contentType: stream.contentType,
      firstFrameBeforeEof: stream.firstFrameBeforeEof,
      frames: stream.frames,
      streamFrames: stream.frames,
    },
    abort,
    storage,
    runtime,
  };
  if (problems.length > 0) {
    throw new Error(`§6.5 packaged-webview gate failed:\n- ${problems.join('\n- ')}`);
  }
  return result;
}

function expectRuntimeGate(runtime: Record<string, unknown>, expect: (condition: boolean, message: string) => void): void {
  const record = (key: string): Record<string, unknown> => {
    const value = runtime[key];
    return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
  };
  const capabilities = record('capabilities');
  expect(capabilities.switchToBranch === true, 'the runtime does not enable switchToBranch with setMessages');
  expect(capabilities.edit === true, 'the runtime does not enable Edit');
  expect(capabilities.reload === true, 'the runtime does not enable Reload');
  expect(capabilities.cancel === true, 'the runtime does not enable Stop/cancel');

  const branch = record('branchSwitch');
  expect(branch.headId === 'm3', 'BranchPicker did not report headId m3 through unstable_onBranchChange');
  expect(sameStrings(branch.stateIds, ['m1', 'm3']), 'BranchPicker did not switch the visible path to [m1, m3]');
  expect(sameStrings(branch.visibleMessageIds, ['m1', 'm3']), 'unstable_onBranchChange reported the wrong visible ids');
  expect(branch.withoutServerRefresh === true, 'BranchPicker caused a server refresh; it must be local only');
  expect((branch.setMessagesCalls as number) >= 1, 'setMessages was not called by the branch switch');

  const editReject = record('editRejection');
  expect(editReject.priorRepositoryIntact === true, 'a rejected edit changed the prior repository');
  const edit = record('edit');
  expect(edit.sourceId === 'm1', `onEdit sourceId was not the edited user message (${String(edit.sourceId)})`);
  expect(edit.text === 'Edited question A', 'onEdit did not carry the edited text');
  expect(edit.newSiblingParentId === edit.oldRootParent, 'the edited user sibling was not placed under the old user message parent');
  expect(edit.newAssistantParentId === edit.newUserId, 'the edited assistant was not parented to the new user message');
  expect(edit.newUserId !== null && edit.newUserId !== undefined, 'Edit did not create a new user sibling id');
  expect(edit.oldBranchRetained === true, 'Edit did not retain the old branch');
  expect(edit.stateIsRunning === true, 'the runtime did not report running after the accepted edit');

  const reloadReject = record('reloadRejection');
  expect(reloadReject.priorRepositoryIntact === true, 'a rejected reload changed the prior repository');
  const reload = record('reload');
  expect(reload.sourceId === edit.newAssistantId, 'onReload did not receive config.sourceId of the reloaded assistant message');
  expect(reload.parentId === edit.newUserId, 'onReload did not receive the user parentId');
  expect(reload.oldReplyRetained === true, 'Reload did not retain the old reply as a branch');
  const siblings = Array.isArray(reload.siblingIdsUnderUser) ? reload.siblingIdsUnderUser : [];
  expect(siblings.length >= 2, 'Reload did not create a new assistant sibling under the same user message');

  const optimistic = record('optimistic');
  expect(optimistic.temporaryEchoVisible === true, 'the optimistic user echo never appeared');
  expect(optimistic.placeholderVisible === true, 'the runtime did not add its local assistant placeholder');
  expect(optimistic.afterTextCount === 1, `the optimistic echo was duplicated after the receipt (${String(optimistic.afterTextCount)})`);
  expect(optimistic.tempGone === true, 'the temporary optimistic id survived the server refresh');
  expect(optimistic.serverUserVisible === true && optimistic.serverAssistantVisible === true, 'the persisted user + pending assistant were not shown after the receipt');
  const afterFresh = record('afterFresh');
  expect(afterFresh.isRunning === false, 'isRunning did not return to false after the fresh reply completed');

  const stop = record('stop');
  expect(stop.runningBeforeStop === true, 'isRunning was not true for an active reply status');
  expect(stop.cancelCapable === true, 'cancel capability was not enabled');
  expect(stop.stopButtonRendered === true, 'the official Stop button was not rendered while running');
  expect(stop.runningBeforeResponse === true, 'the runtime stopped reporting running before the server answered Stop');
  expect(stop.runningWhileAwaitingServer === true, 'isRunning dropped before the server state changed');
  expect(stop.runningAfterStop === false && stop.stateIsRunningAfterStop === false, 'isRunning did not follow the server cancelled status');
  expect(stop.lastStatusAfterStop !== null && stop.lastStatusAfterStop !== undefined, 'the cancelled status was not mapped through the runtime');
}

function sameStrings(left: unknown, right: readonly string[]): boolean {
  return Array.isArray(left) && left.length === right.length && left.every((entry, index) => entry === right[index]);
}
