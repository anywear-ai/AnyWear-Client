// @vitest-environment jsdom
//
// #509: the official `Thread.components.TaskGroup` composition and the
// root-only `AssistantMessage` action bar, asserted through real DOM rendered
// from runtime-produced messages (the pinned `useAgUiRuntime` + scripted
// AG-UI wire, the same `SessionThread` components the summoned layer passes).
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { HttpAgent } from '@ag-ui/client';
import {
  AssistantRuntimeProvider,
  ExportedMessageRepository,
  type ThreadHistoryAdapter,
} from '@assistant-ui/react';
import {
  fromAgUiSnapshotMessages,
  useAgUiRuntime,
  type AgUiAssistantRuntime,
} from '@assistant-ui/react-ag-ui';

import { Thread } from '@/components/assistant-ui/elements/thread.aui';
import StylistImageDataRenderer from './StylistImageDataRenderer';
import StylistTaskGroup from './StylistTaskCard';
import { SessionAssistantMessage } from './SessionThread';
import { ChatImageServiceContext } from './chat-image-context';
import { ChildGateApprovalContext, type ChildGateResponder } from './delegated-approval-context';
import { StylistRunTruthContext, type StylistRunTruth } from './stylist-run-activity-context';
import { VtoSelectionContext, type VtoSelectionContextValue } from './vto-selection-context';

type Subscriber = Record<string, ((payload: any) => void) | undefined>;

const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const flushMany = async (count = 5) => { for (let index = 0; index < count; index += 1) await flush(); };

function emit(subscriber: Subscriber, event: Record<string, unknown>): void {
  const name = `on${String(event.type).toLowerCase().split('_').map((word) => word[0]!.toUpperCase() + word.slice(1)).join('')}Event`;
  subscriber[name]?.({ event });
}

const say = (sub: Subscriber, id: string, text: string, scope?: string): void => {
  emit(sub, { type: 'TEXT_MESSAGE_START', messageId: id, role: 'assistant', ...(scope ? { subagentRunId: scope } : {}) });
  emit(sub, { type: 'TEXT_MESSAGE_CONTENT', messageId: id, delta: text, ...(scope ? { subagentRunId: scope } : {}) });
  emit(sub, { type: 'TEXT_MESSAGE_END', messageId: id, ...(scope ? { subagentRunId: scope } : {}) });
};

const reason = (sub: Subscriber, id: string, text: string, scope?: string): void => {
  const s = scope ? { subagentRunId: scope } : {};
  emit(sub, { type: 'REASONING_START', messageId: id, ...s });
  emit(sub, { type: 'REASONING_MESSAGE_START', messageId: id, ...s });
  emit(sub, { type: 'REASONING_MESSAGE_CONTENT', messageId: id, delta: text, ...s });
  emit(sub, { type: 'REASONING_MESSAGE_END', messageId: id, ...s });
  emit(sub, { type: 'REASONING_END', messageId: id, ...s });
};

const call = (sub: Subscriber, id: string, name: string, args: string, scope?: string, parentMessageId?: string): void => {
  const s = scope ? { subagentRunId: scope } : {};
  emit(sub, { type: 'TOOL_CALL_START', toolCallId: id, toolCallName: name, ...(parentMessageId ? { parentMessageId } : {}), ...s });
  emit(sub, { type: 'TOOL_CALL_ARGS', toolCallId: id, delta: args, ...s });
  emit(sub, { type: 'TOOL_CALL_END', toolCallId: id, ...s });
};

const result = (sub: Subscriber, toolCallId: string, content: string, scope?: string): void => {
  emit(sub, {
    type: 'TOOL_CALL_RESULT', toolCallId, content, role: 'tool',
    messageId: `${toolCallId}:result`, ...(scope ? { subagentRunId: scope } : {}),
  });
};

const GATE = {
  id: 'approval-1',
  reason: 'tool_call',
  message: 'approval required for start_vto',
  toolCallId: 'tc-gate',
  expiresAt: '2030-01-01T00:00:00.000Z',
  responseSchema: { type: 'object', properties: { approved: { type: 'boolean' } }, required: ['approved'] },
};

interface ScriptedAgent {
  readonly agent: HttpAgent;
  readonly runAgent: ReturnType<typeof vi.fn>;
  readonly inputs: any[];
  readonly subscriber: () => Subscriber | undefined;
}

function scriptedAgent(
  script: (subscriber: Subscriber, input: any, callIndex: number, emitLive: (event: Record<string, unknown>) => void) => void | Promise<void>,
): ScriptedAgent {
  let current: Subscriber | undefined;
  const inputs: any[] = [];
  const runAgent = vi.fn(async (input: any, subscriber: Subscriber) => {
    inputs.push(input);
    current = subscriber;
    await script(subscriber, input, runAgent.mock.calls.length, (event) => emit(subscriber, event));
  });
  return {
    agent: { runAgent, abortRun: vi.fn(), threadId: '', messages: [], state: {} } as unknown as HttpAgent,
    runAgent,
    inputs,
    subscriber: () => current,
  };
}

let latestRuntime: AgUiAssistantRuntime | null = null;

function DelegatedThread({
  agent,
  showThinking = true,
  history,
  respond,
  runTruth = 'live',
}: {
  readonly agent: HttpAgent;
  readonly showThinking?: boolean;
  readonly history?: ThreadHistoryAdapter;
  readonly respond?: ChildGateResponder;
  readonly runTruth?: StylistRunTruth;
}) {
  const runtime = useAgUiRuntime({
    agent,
    showThinking,
    joinStrategy: 'concat-content',
    joinAdjacentAssistantMessages: true,
    ...(history ? { adapters: { history } } : {}),
  });
  useEffect(() => {
    latestRuntime = runtime;
  }, [runtime]);
  const responder: ChildGateResponder = respond
    ?? ((approvalId, response) => runtime.unstable_respondToToolApproval(approvalId, response));
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatImageServiceContext.Provider value={{
        resolveUrls: async (ids) => new Map(ids.map((id) => [id, { status: 'ok' as const, url: `https://img.test/${id}.png` }])),
      }}>
        <ChildGateApprovalContext.Provider value={responder}>
          <StylistRunTruthContext.Provider value={runTruth}>
            <StylistImageDataRenderer />
            <Thread
              autoFocus={false}
              components={{ AssistantMessage: SessionAssistantMessage, TaskGroup: StylistTaskGroup }}
            />
          </StylistRunTruthContext.Provider>
        </ChildGateApprovalContext.Provider>
      </ChatImageServiceContext.Provider>
    </AssistantRuntimeProvider>
  );
}

async function mount(script: Parameters<typeof scriptedAgent>[0], options: {
  readonly showThinking?: boolean;
  readonly history?: ThreadHistoryAdapter;
  readonly respond?: ChildGateResponder;
} = {}) {
  const scripted = scriptedAgent(script);
  render(<DelegatedThread agent={scripted.agent} {...options} />);
  await flush();
  await act(async () => {
    await latestRuntime!.thread.append({ role: 'user', content: [{ type: 'text', text: 'show me my clothes' }] });
  });
  await flushMany();
  return scripted;
}

const assistantRoots = () => Array.from(document.querySelectorAll<HTMLElement>('[data-slot="aui_assistant-message-root"]'));
const card = () => {
  const found = document.querySelector<HTMLElement>('[data-slot="task-card"]');
  if (found === null) throw new Error('no task card in the DOM');
  return found;
};
const headerButton = () => {
  const button = card().querySelector<HTMLButtonElement>('button[aria-expanded]');
  if (button === null) throw new Error('no task-card disclosure button');
  return button;
};
const transcript = () => card().querySelector<HTMLElement>('[data-slot="task-card-transcript"]');
const actions = () => card().querySelector<HTMLElement>('[data-slot="task-card-actions"]');
const liveStatus = () => {
  const status = document.querySelector<HTMLElement>('[data-slot="stylist-task"] > [role="status"]');
  if (status === null) throw new Error('no task live status');
  return status;
};

beforeEach(() => {
  latestRuntime = null;
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('#509 task card: live delegated work', () => {
  it('reads Working (with a spinning icon) while runtime-produced nested work runs and never mislabels it waiting', async () => {
    // The stream stays open (the scripted agent's runAgent has not settled),
    // exactly as an open SSE body does during live delegated work.
    const held = new Promise<void>(() => undefined);
    const scripted = scriptedAgent(async (sub) => {
      emit(sub, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` });
      say(sub, 'm1', 'Let me check your wardrobe.');
      call(sub, 'tc-task', 'task', '{"subagent_type":"wardrobe_scout","description":"look up"}');
      emit(sub, { type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout', parentToolCallId: 'tc-task' });
      emit(sub, { type: 'TEXT_MESSAGE_START', messageId: 'cm1', role: 'assistant', subagentRunId: 'child-1' });
      emit(sub, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'cm1', delta: 'Child is looking.', subagentRunId: 'child-1' });
      await held;
    });
    render(<DelegatedThread agent={scripted.agent} />);
    await flush();
    await act(async () => {
      void latestRuntime!.thread.append({ role: 'user', content: [{ type: 'text', text: 'show me my clothes' }] });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await flushMany();

    // The TaskGroup slot routed a runtime-produced task part through the
    // official groupBy path into the app-owned StylistTaskGroup.
    expect(assistantRoots()).toHaveLength(1);
    const group = assistantRoots()[0]!.querySelector('[data-slot="stylist-task-group"]');
    expect(group).not.toBeNull();
    expect(group!.querySelector('[data-slot="stylist-task"]')).not.toBeNull();

    expect(card()).toHaveAttribute('data-state', 'working');
    expect(headerButton()).toHaveAttribute('aria-expanded', 'false');
    expect(transcript()).toBeNull();
    expect(within(headerButton()).getByText('Working', { exact: true })).toBeInTheDocument();
    expect(within(headerButton()).getByText('Wardrobe scout', { exact: true })).toBeInTheDocument();
    // Text plus icon: the official TaskStateIcon is the spinning loader here.
    expect(headerButton().querySelector('svg.animate-spin')).not.toBeNull();
    expect(liveStatus()).toHaveTextContent('Working: Wardrobe scout');
    expect(assistantRoots()[0]).toHaveTextContent('Let me check your wardrobe.');

    // The pinned runtime does not populate tool-call part timing (only
    // reasoning parts get timestamps); no elapsed is invented from nowhere.
    const root = latestRuntime!.thread.getState().messages.find((message) => message.role === 'assistant') as
      { content: Array<{ type: string; toolCallId?: string; timing?: unknown }> } | undefined;
    const taskPart = root?.content.find((part) => part.type === 'tool-call' && part.toolCallId === 'tc-task');
    expect(taskPart).toBeDefined();
    expect(taskPart?.timing).toBeUndefined();
    expect(headerButton().textContent).not.toMatch(/\d+\s*[sm]\b/);

    // Collapsed by default; the disclosure is a real native button, so the
    // browser's Enter/Space activation toggles it (covered in the Playwright
    // spec; jsdom has no keyboard activation default action).
    expect(headerButton().tagName).toBe('BUTTON');
    expect(headerButton()).toHaveAttribute('type', 'button');
    expect(headerButton()).toBeEnabled();
    expect(headerButton().tabIndex).toBe(0);

    fireEvent.click(headerButton());
    expect(headerButton()).toHaveAttribute('aria-expanded', 'true');
    expect(transcript()).toHaveTextContent('Child is looking.');

    // The person's open choice survives live updates: more child output does
    // not collapse the card.
    await act(async () => {
      emit(scripted.subscriber()!, {
        type: 'TEXT_MESSAGE_CONTENT', messageId: 'cm1', delta: ' Still looking.', subagentRunId: 'child-1',
      });
    });
    await flush();
    expect(headerButton()).toHaveAttribute('aria-expanded', 'true');
    expect(transcript()).toHaveTextContent('Child is looking. Still looking.');
    expect(card()).toHaveAttribute('data-state', 'working');

    fireEvent.click(headerButton());
    expect(headerButton()).toHaveAttribute('aria-expanded', 'false');
    expect(transcript()).toBeNull();
    await act(async () => {
      emit(scripted.subscriber()!, {
        type: 'TEXT_MESSAGE_CONTENT', messageId: 'cm1', delta: ' Closed again.', subagentRunId: 'child-1',
      });
    });
    await flush();
    expect(headerButton()).toHaveAttribute('aria-expanded', 'false');
    expect(transcript()).toBeNull();
    // One top-level reply throughout.
    expect(assistantRoots()).toHaveLength(1);
  });

  it('reads Done after the child finishes and keeps the root text with one action bar', async () => {
    await mount((sub) => {
      emit(sub, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` });
      say(sub, 'm1', 'Let me check your wardrobe.');
      call(sub, 'tc-task', 'task', '{"subagent_type":"wardrobe_scout"}');
      emit(sub, { type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout', parentToolCallId: 'tc-task' });
      say(sub, 'cm1', 'CHILD CATALOG ANSWER', 'child-1');
      reason(sub, 'cr1', 'CHILD PRIVATE THOUGHT', 'child-1');
      call(sub, 'tc-child', 'query_wardrobe', '{"query":"coats"}', 'child-1', 'cm1');
      result(sub, 'tc-child', '{"items":[{"name":"Navy coat"}]}', 'child-1');
      emit(sub, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' });
      result(sub, 'tc-task', 'A SEPARATE TASK RESULT');
      say(sub, 'm2', 'Wear the coat with the boots.');
      emit(sub, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } });
    });

    expect(card()).toHaveAttribute('data-state', 'done');
    expect(headerButton()).toHaveAttribute('aria-expanded', 'false');
    expect(within(headerButton()).getByText('Done', { exact: true })).toBeInTheDocument();
    expect(headerButton().querySelector('[class*="lucide-check"]')).not.toBeNull();
    expect(headerButton().querySelector('svg.animate-spin')).toBeNull();
    expect(transcript()).toBeNull();

    // One top-level assistant reply, root text only; the child answer is not
    // an additional sibling answer and the task result is not rendered as one.
    expect(assistantRoots()).toHaveLength(1);
    const root = assistantRoots()[0]!;
    expect(root).toHaveTextContent('Let me check your wardrobe.');
    expect(root).toHaveTextContent('Wear the coat with the boots.');
    expect(root.textContent).not.toContain('CHILD CATALOG ANSWER');
    expect(root.textContent).not.toContain('A SEPARATE TASK RESULT');
    expect(screen.queryByText(/A SEPARATE TASK RESULT/)).toBeNull();

    // The single official action bar hangs off the root reply only.
    const bars = document.querySelectorAll('.aui-assistant-action-bar-root');
    expect(bars).toHaveLength(1);
    expect(root.contains(bars[0]!)).toBe(true);
    const bar = bars[0] as HTMLElement;
    expect(within(bar).getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    // #549: the native Reload action is the official ActionBarPrimitive.Reload;
    // the retired Retry/Refresh names never exist.
    expect(within(bar).queryByRole('button', { name: 'Refresh' })).toBeNull();
    expect(within(bar).getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(within(bar).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(within(bar).getByRole('button', { name: 'More' })).toBeInTheDocument();

    // Expanding the card shows the read-only child trace: no action bar,
    // branch picker, composer or duplicate gate inside it.
    fireEvent.click(headerButton());
    expect(headerButton()).toHaveAttribute('aria-expanded', 'true');
    const trace = transcript()!;
    expect(trace).toHaveTextContent('CHILD CATALOG ANSWER');
    expect(trace).toHaveTextContent('query_wardrobe');
    expect(trace.querySelector('.aui-assistant-action-bar-root')).toBeNull();
    expect(trace.querySelector('.aui-branch-picker-root')).toBeNull();
    expect(trace.querySelector('button.aui-composer-cancel')).toBeNull();
    expect(within(trace).queryByRole('textbox')).toBeNull();
    expect(within(trace).queryByRole('button', { name: 'Copy' })).toBeNull();
    expect(within(trace).queryByRole('button', { name: 'Refresh' })).toBeNull();
    expect(within(trace).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(within(trace).queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(trace.textContent).not.toContain('A SEPARATE TASK RESULT');
    // The child text appears once, only inside the trace.
    expect(document.body.textContent!.split('CHILD CATALOG ANSWER')).toHaveLength(2);
    // Still one action bar and one reply after expanding.
    expect(document.querySelectorAll('.aui-assistant-action-bar-root')).toHaveLength(1);
    expect(assistantRoots()).toHaveLength(1);
  });

  it('keeps Copy and Export to the root-authored text only, never the child trace', async () => {
    const written: string[] = [];
    const writeText = vi.fn(async (text: string) => {
      written.push(text);
    });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    await mount((sub) => {
      emit(sub, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` });
      say(sub, 'm1', 'Let me check your wardrobe.');
      call(sub, 'tc-task', 'task', '{"subagent_type":"wardrobe_scout"}');
      emit(sub, { type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout', parentToolCallId: 'tc-task' });
      say(sub, 'cm1', 'CHILD SECRET ANSWER', 'child-1');
      emit(sub, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' });
      result(sub, 'tc-task', 'null');
      say(sub, 'm2', 'Wear the coat with the boots.');
      emit(sub, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } });
    });

    // Open the trace so the child text is in the DOM when Copy is pressed.
    fireEvent.click(headerButton());
    expect(transcript()).toHaveTextContent('CHILD SECRET ANSWER');

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(written).toHaveLength(1));
    const copied = written[0]!;
    expect(copied).toContain('Let me check your wardrobe.');
    expect(copied).toContain('Wear the coat with the boots.');
    expect(copied).not.toContain('CHILD SECRET ANSWER');

    // Export as Markdown is the root reply's official action. Its export text
    // comes from the same root-only message text.
    const more = screen.getByRole('button', { name: 'More' });
    fireEvent.keyDown(more, { key: 'Enter' });
    const exported = await screen.findByText('Export as Markdown');
    const blobs: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return 'blob:export';
    });
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    fireEvent.click(exported);
    await waitFor(() => expect(blobs).toHaveLength(1));
    const exportedText = await blobs[0]!.text();
    expect(exportedText).toContain('Let me check your wardrobe.');
    expect(exportedText).toContain('Wear the coat with the boots.');
    expect(exportedText).not.toContain('CHILD SECRET ANSWER');
    anchorClick.mockRestore();
  });
});

describe('#509 task card: approval gate and failure states', () => {
  function parkScript(sub: Subscriber): void {
    emit(sub, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` });
    say(sub, 'm1', 'Let me check your wardrobe.');
    call(sub, 'tc-task', 'task', '{"subagent_type":"wardrobe_scout"}');
    emit(sub, { type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout', parentToolCallId: 'tc-task' });
    say(sub, 'cm1', 'CHILD WORKING TEXT', 'child-1');
    call(sub, 'tc-gate', 'start_vto', '{"item":"coat"}', 'child-1', 'cm1');
    emit(sub, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' });
    emit(sub, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
      outcome: { type: 'interrupt', interrupts: [GATE] },
    });
  }

  it('shows exactly one official ToolFallback for the original child gate without opening the trace; the read-only duplicate is omitted', async () => {
    const respond = vi.fn<ChildGateResponder>(async () => undefined);
    await mount(parkScript, { respond });

    expect(card()).toHaveAttribute('data-state', 'waiting');
    expect(headerButton()).toHaveAttribute('aria-expanded', 'false');
    expect(transcript()).toBeNull();
    expect(within(headerButton()).getByText('Waiting for your approval', { exact: true })).toBeInTheDocument();
    // Waiting uses the dot icon (not colour alone).
    expect(headerButton().querySelector('svg.animate-spin')).toBeNull();
    expect(headerButton().querySelector(':scope > span[aria-hidden]')).not.toBeNull();

    // Allow and Deny are visible without expanding the trace.
    const actionArea = actions();
    expect(actionArea).not.toBeNull();
    expect(within(actionArea!).getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(within(actionArea!).getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(actionArea).toHaveTextContent('approval required for start_vto');
    expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Deny' })).toHaveLength(1);

    // Expanding the trace shows the child text but never a second gate; the
    // one answerable gate stays in the action area outside the trace.
    fireEvent.click(headerButton());
    const trace = transcript()!;
    expect(trace).toHaveTextContent('CHILD WORKING TEXT');
    expect(within(trace).queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(within(trace).queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(trace.textContent).not.toContain('Waiting on tool');
    expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Deny' })).toHaveLength(1);
    expect(assistantRoots()).toHaveLength(1);

    // The gate keeps its original approval id.
    fireEvent.click(within(actionArea!).getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(respond).toHaveBeenCalledWith('approval-1', { approved: true }));
    expect(respond).toHaveBeenCalledTimes(1);

    // A fresh gate answers Deny with the same original approval id and
    // approved:false (a denial is a resolved decision, not a cancellation).
    cleanup();
    latestRuntime = null;
    const deny = vi.fn<ChildGateResponder>(async () => undefined);
    await mount(parkScript, { respond: deny });
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(deny).toHaveBeenCalledWith('approval-1', { approved: false }));
    expect(deny).toHaveBeenCalledTimes(1);
  });

  it('keeps a nested explicit-selection child gate on the official ToolFallback only, with no app-owned summary or picker', async () => {
    const respond = vi.fn<ChildGateResponder>(async () => undefined);
    const childMessage = 'Try on 2 selected garments: White Shirt, Blue Jeans. '
      + 'One daily AI credit is the estimated cost when you choose Allow. '
      + 'The virtual try-on starts only when you choose Allow. '
      + 'Nothing is generated or charged without your approval.';
    const childGate = { ...GATE, message: childMessage };
    const explicitSelector = JSON.stringify({
      wearable_item_ids: [
        '11111111-1111-4111-8111-111111111111',
        '22222222-2222-4222-8222-222222222222',
      ],
    });
    const script = (sub: Subscriber): void => {
      emit(sub, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` });
      say(sub, 'm1', 'Let me check your wardrobe.');
      call(sub, 'tc-task', 'task', '{"subagent_type":"wardrobe_scout"}');
      emit(sub, {
        type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout',
        parentToolCallId: 'tc-task',
      });
      say(sub, 'cm1', 'CHILD WORKING TEXT', 'child-1');
      call(sub, 'tc-gate', 'start_vto', explicitSelector, 'child-1', 'cm1');
      emit(sub, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' });
      emit(sub, {
        type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
        outcome: { type: 'interrupt', interrupts: [childGate] },
      });
    };
    const vto: VtoSelectionContextValue = {
      enabled: true,
      currentGates: new Map([['approval-1', { expiresAt: '2030-01-01T00:00:00.000Z' }]]),
      revise: vi.fn(async () => ({ kind: 'revised' as const })),
      focusRequest: null,
      consumeFocus: vi.fn(),
      announce: vi.fn(),
    };
    const scripted = scriptedAgent(script);
    render(
      <VtoSelectionContext.Provider value={vto}>
        <DelegatedThread agent={scripted.agent} respond={respond} />
      </VtoSelectionContext.Provider>,
    );
    await flush();
    await act(async () => {
      await latestRuntime!.thread.append({
        role: 'user',
        content: [{ type: 'text', text: 'show me my clothes' }],
      });
    });
    await flushMany();

    // The root wrapper has capability, a current explicit gate id and a valid
    // expiry, yet the child gate is not the root-level composition point: only
    // the official ToolFallback for the child gate is rendered.
    expect(card()).toHaveAttribute('data-state', 'waiting');
    expect(within(actions()!).getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(within(actions()!).getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(actions()!).toHaveTextContent(childMessage);
    expect(screen.queryByRole('group', { name: 'Try-on selection summary' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change selection' })).toBeNull();
    expect(document.querySelector('[data-slot="stylist-vto-gate"]')).toBeNull();

    // The official child decision seam still answers the original child id.
    fireEvent.click(within(actions()!).getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(respond).toHaveBeenCalledWith('approval-1', { approved: false }));
    expect(respond).toHaveBeenCalledTimes(1);
    expect(vto.revise).not.toHaveBeenCalled();
  });

  it('Allow through the runtime seam resumes the same reply with one resume entry carrying the original approval id', async () => {
    const script = (sub: Subscriber, _input: unknown, callIndex: number) => {
      if (callIndex === 1) {
        parkScript(sub);
        return;
      }
      emit(sub, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#2` });
      emit(sub, { type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout', parentToolCallId: 'tc-task' });
      result(sub, 'tc-gate', '{"started":true}', 'child-1');
      say(sub, 'cm2', 'The virtual try-on is ready.', 'child-1');
      emit(sub, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' });
      result(sub, 'tc-task', 'null');
      say(sub, 'm3', 'Wear the coat with the boots.');
      emit(sub, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#2`, outcome: { type: 'success' } });
    };
    const scripted = await mount(script);

    expect(card()).toHaveAttribute('data-state', 'waiting');
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await flushMany(8);

    expect(scripted.runAgent).toHaveBeenCalledTimes(2);
    const resumed = scripted.inputs[1];
    expect(resumed.resume).toEqual([
      { interruptId: 'approval-1', status: 'resolved', payload: { approved: true } },
    ]);
    // The same reply continued: one top-level assistant message, same id.
    expect(assistantRoots()).toHaveLength(1);
    expect(card()).toHaveAttribute('data-state', 'done');
    expect(within(headerButton()).getByText('Done', { exact: true })).toBeInTheDocument();
    expect(assistantRoots()[0]).toHaveTextContent('Wear the coat with the boots.');
    expect(assistantRoots()[0]).toHaveTextContent('Let me check your wardrobe.');
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  it('Deny resumes with approved:false for the original gate and dispatches nothing else', async () => {
    const script = (sub: Subscriber, _input: unknown, callIndex: number) => {
      if (callIndex === 1) {
        parkScript(sub);
        return;
      }
      emit(sub, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#2` });
      emit(sub, { type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout', parentToolCallId: 'tc-task' });
      result(sub, 'tc-gate', '{"denied":true}', 'child-1');
      say(sub, 'cm2', 'Understood.', 'child-1');
      emit(sub, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' });
      result(sub, 'tc-task', 'null');
      say(sub, 'm3', 'No try-on was started.');
      emit(sub, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#3`, outcome: { type: 'success' } });
    };
    const scripted = await mount(script);

    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await flushMany(8);

    expect(scripted.runAgent).toHaveBeenCalledTimes(2);
    expect(scripted.inputs[1].resume).toEqual([
      { interruptId: 'approval-1', status: 'resolved', payload: { approved: false } },
    ]);
    expect(JSON.stringify(scripted.inputs[1].resume)).not.toContain('"cancelled"');
    expect(assistantRoots()).toHaveLength(1);
    expect(assistantRoots()[0]).toHaveTextContent('No try-on was started.');
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
  });

  it('settles a child error as Couldn’t finish with the error inline while the root may still answer', async () => {
    await mount((sub) => {
      emit(sub, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` });
      say(sub, 'm1', 'Let me check your wardrobe.');
      call(sub, 'tc-task', 'task', '{"subagent_type":"wardrobe_scout"}');
      emit(sub, { type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout', parentToolCallId: 'tc-task' });
      emit(sub, { type: 'TEXT_MESSAGE_START', messageId: 'cm1', role: 'assistant', subagentRunId: 'child-1' });
      emit(sub, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'cm1', delta: 'Partial child.', subagentRunId: 'child-1' });
      emit(sub, { type: 'TEXT_MESSAGE_END', messageId: 'cm1', subagentRunId: 'child-1' });
      emit(sub, {
        type: 'SUBAGENT_ERROR', subagentRunId: 'child-1', message: 'Scout failed.', code: 'child_failed',
      });
      say(sub, 'm2', 'I could not finish the wardrobe lookup.');
      emit(sub, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } });
    });

    expect(card()).toHaveAttribute('data-state', 'failed');
    expect(within(headerButton()).getByText('Couldn’t finish', { exact: true })).toBeInTheDocument();
    expect(headerButton().querySelector('[class*="lucide-x"]')).not.toBeNull();
    expect(headerButton().querySelector('svg.animate-spin')).toBeNull();
    const resultArea = card().querySelector('[data-slot="task-card-result"]');
    expect(resultArea).toHaveTextContent('Scout failed.');
    // The root may still answer, and the root reply stays single.
    expect(assistantRoots()).toHaveLength(1);
    expect(assistantRoots()[0]).toHaveTextContent('I could not finish the wardrobe lookup.');
  });

  it('settles a still-open card on an outer run error instead of leaving it Working', async () => {
    await mount((sub) => {
      emit(sub, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` });
      say(sub, 'm1', 'Let me check your wardrobe.');
      call(sub, 'tc-task', 'task', '{"subagent_type":"wardrobe_scout"}');
      emit(sub, { type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout', parentToolCallId: 'tc-task' });
      say(sub, 'cm1', 'Still looking...', 'child-1');
      emit(sub, { type: 'RUN_ERROR', message: 'The model call failed.', code: 'model_error' });
    });

    expect(card()).toHaveAttribute('data-state', 'failed');
    expect(within(headerButton()).getByText('Couldn’t finish', { exact: true })).toBeInTheDocument();
    expect(headerButton().querySelector('svg.animate-spin')).toBeNull();
    const resultArea = card().querySelector('[data-slot="task-card-result"]');
    expect(resultArea).toHaveTextContent('The model call failed.');
    expect(assistantRoots()).toHaveLength(1);
  });

  it('reads Cancelled from the authoritative runtime cancelled state with no invented error or result', async () => {
    await mount((sub) => {
      emit(sub, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` });
      say(sub, 'm1', 'Let me check your wardrobe.');
      call(sub, 'tc-task', 'task', '{"subagent_type":"wardrobe_scout"}');
      emit(sub, { type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout', parentToolCallId: 'tc-task' });
      emit(sub, { type: 'TEXT_MESSAGE_START', messageId: 'cm1', role: 'assistant', subagentRunId: 'child-1' });
      emit(sub, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'cm1', delta: 'Still looking...', subagentRunId: 'child-1' });
      emit(sub, { type: 'TEXT_MESSAGE_END', messageId: 'cm1', subagentRunId: 'child-1' });
      emit(sub, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'cancelled' } });
    });

    expect(card()).toHaveAttribute('data-state', 'cancelled');
    expect(within(headerButton()).getByText('Cancelled', { exact: true })).toBeInTheDocument();
    expect(headerButton().querySelector('[class*="lucide-ban"]')).not.toBeNull();
    expect(headerButton().querySelector('svg.animate-spin')).toBeNull();
    expect(card().querySelector('[data-slot="task-card-result"]')).toBeNull();
    expect(card().querySelector('[data-slot="task-card-actions"]')).toBeNull();
    expect(assistantRoots()).toHaveLength(1);
    // No error banner type appears (the harness has no run banner; the
    // runtime messages must not invent one either).
    expect(document.querySelector('[data-slot="aui-message-error-root"]')).toBeNull();
    expect(document.body.textContent).not.toContain('The reply failed.');
    expect(latestRuntime!.thread.getState().messages.flatMap((message) => (
      message.role === 'assistant' ? message.content : []
    )).some((part) => part.type === 'tool-call' && part.toolCallId === 'tc-task' && part.result !== undefined)).toBe(false);
  });
});

describe('#509 task card: reasoning, images and elapsed', () => {
  it('renders child reasoning only inside the live trace and keeps root reasoning separate (Thinking on)', async () => {
    await mount((sub) => {
      emit(sub, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` });
      reason(sub, 'r1', 'ROOT THOUGHT');
      say(sub, 'm1', 'Let me check your wardrobe.');
      call(sub, 'tc-task', 'task', '{"subagent_type":"wardrobe_scout"}');
      emit(sub, { type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout', parentToolCallId: 'tc-task' });
      reason(sub, 'cr1', 'CHILD THOUGHT', 'child-1');
      say(sub, 'cm1', 'Child answer.', 'child-1');
      emit(sub, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' });
      result(sub, 'tc-task', 'null');
      say(sub, 'm2', 'Wear the coat.');
      emit(sub, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } });
    });

    const root = assistantRoots()[0]!;
    // Root reasoning is its own official Reasoning disclosure outside the
    // task card; the child thought is not in it.
    const rootReasoning = root.querySelector<HTMLElement>('[data-slot="reasoning-root"]');
    expect(rootReasoning).not.toBeNull();
    expect(rootReasoning!.closest('[data-slot="task-card"]')).toBeNull();
    const rootTrigger = within(rootReasoning!).getByRole('button');
    fireEvent.click(rootTrigger);
    await flush();
    expect(rootReasoning!.textContent).toContain('ROOT THOUGHT');
    expect(rootReasoning!.textContent).not.toContain('CHILD THOUGHT');
    expect(card().textContent).not.toContain('CHILD THOUGHT');
    expect(document.querySelectorAll('[data-slot="reasoning-root"]')).toHaveLength(1);

    // Child reasoning is an ordinary reasoning disclosure inside the live
    // trace only: collapsed until its own trigger is activated.
    fireEvent.click(headerButton());
    const trace = transcript()!;
    const childReasoning = trace.querySelector<HTMLElement>('[data-slot="reasoning-root"]');
    expect(childReasoning).not.toBeNull();
    expect(trace.textContent).not.toContain('CHILD THOUGHT');
    const childTrigger = within(childReasoning!).getByRole('button');
    expect(childTrigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(childTrigger);
    await flush();
    expect(childTrigger).toHaveAttribute('aria-expanded', 'true');
    expect(trace.textContent).toContain('CHILD THOUGHT');
    expect(rootReasoning!.textContent).not.toContain('CHILD THOUGHT');
    // Never a sibling root reasoning block: root reasoning plus the one
    // disclosure inside the child trace.
    expect(document.querySelectorAll('[data-slot="reasoning-root"]')).toHaveLength(2);
    expect(rootReasoning!.closest('[data-slot="task-card"]')).toBeNull();
  });

  it('hides both root and child reasoning when Thinking is off', async () => {
    await mount((sub) => {
      emit(sub, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` });
      reason(sub, 'r1', 'ROOT THOUGHT');
      say(sub, 'm1', 'Let me check your wardrobe.');
      call(sub, 'tc-task', 'task', '{"subagent_type":"wardrobe_scout"}');
      emit(sub, { type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout', parentToolCallId: 'tc-task' });
      reason(sub, 'cr1', 'CHILD THOUGHT', 'child-1');
      say(sub, 'cm1', 'Child answer.', 'child-1');
      emit(sub, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' });
      result(sub, 'tc-task', 'null');
      say(sub, 'm2', 'Wear the coat.');
      emit(sub, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } });
    }, { showThinking: false });

    expect(document.querySelector('[data-slot="reasoning-root"]')).toBeNull();
    expect(screen.queryByText('ROOT THOUGHT')).toBeNull();
    expect(screen.queryByText('CHILD THOUGHT')).toBeNull();
    fireEvent.click(headerButton());
    expect(transcript()).toHaveTextContent('Child answer.');
    expect(document.querySelector('[data-slot="reasoning-root"]')).toBeNull();
    expect(screen.queryByText('CHILD THOUGHT')).toBeNull();
  });

  it('keeps the root image activity after the task card and before the root final text in the one reply', async () => {
    await mount((sub) => {
      emit(sub, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` });
      say(sub, 'm1', 'Let me check your wardrobe.');
      call(sub, 'tc-task', 'task', '{"subagent_type":"wardrobe_scout"}');
      emit(sub, { type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout', parentToolCallId: 'tc-task' });
      say(sub, 'cm1', 'You own a navy coat.', 'child-1');
      emit(sub, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' });
      result(sub, 'tc-task', 'null');
      call(sub, 'tc-show', 'show_wardrobe_images', '[{"itemId":"item-1","imageId":"img-1"}]');
      result(sub, 'tc-show', '{"images":[{"imageId":"img-1","itemId":"item-1","name":"Navy coat"}]}');
      emit(sub, {
        type: 'ACTIVITY_SNAPSHOT', messageId: 'img-activity', activityType: 'anywear.image', replace: true,
        content: { version: 1, images: [{ imageId: 'img-1', itemId: 'item-1', name: 'Navy coat' }] },
      });
      say(sub, 'm2', 'Here is your navy coat.');
      emit(sub, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } });
    });
    await flushMany(8);

    expect(assistantRoots()).toHaveLength(1);
    const root = assistantRoots()[0]!;
    const task = root.querySelector('[data-slot="stylist-task"]')!;
    const image = root.querySelector('[data-slot="anywear-image-activity"]')!;
    expect(image).not.toBeNull();
    expect(task).not.toBeNull();
    // The image belongs to the root reply, never to the nested child trace,
    // and the task card comes first.
    expect(image.closest('[data-slot="task-card"]')).toBeNull();
    expect(task.compareDocumentPosition(image) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(root.textContent).toContain('Here is your navy coat.');
    const finalText = within(root).getByText('Here is your navy coat.');
    expect(image.compareDocumentPosition(finalText) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(root).getByText('Navy coat')).toBeInTheDocument();
    // One root reply and one action bar.
    expect(document.querySelectorAll('.aui-assistant-action-bar-root')).toHaveLength(1);
    expect(root.textContent).not.toContain('You own a navy coat.');
  });

  it('shows elapsed only from real timing facts, freezes on completion and omits it after a rebuild with no timing', async () => {
    // A rebuilt reply converted by the official map-aware converter. The
    // pinned runtime never puts timing on tool-call parts, so a rebuild has
    // none — the card must omit the elapsed then, never fabricate it.
    const raw = [
      { id: 'u1', role: 'user', content: 'show me my clothes' },
      {
        id: 'm1', role: 'assistant', content: 'Let me check your wardrobe.',
        toolCalls: [{ id: 'tc-task', type: 'function', function: { name: 'task', arguments: '{"subagent_type":"wardrobe_scout"}' } }],
      },
      { id: 'cm1', role: 'assistant', subagentRunId: 'child-1', content: 'Child is looking.' },
      // The task result settles the root reply; without it the message would
      // still be requires-action/tool-calls.
      { id: 'tc-task:result', role: 'tool', toolCallId: 'tc-task', content: 'null' },
    ];
    const links = new Map<string, string | undefined>([['child-1', 'tc-task']]);
    const converted = (fromAgUiSnapshotMessages as any)(raw, {
      showThinking: true, joinAdjacentAssistantMessages: true,
    }, links) as Array<{ role: string; content: Array<Record<string, any>> }>;
    const task = converted.find((message) => message.role === 'assistant')!
      .content.find((part) => part.type === 'tool-call' && part.toolCallId === 'tc-task')!;
    const now = Date.now();
    task.timing = { startedAt: now - 5_000, completedAt: now - 1_000 };

    const history: ThreadHistoryAdapter = {
      load: async () => ExportedMessageRepository.fromArray(converted as any),
      append: async () => undefined,
    };
    const scripted = scriptedAgent(() => undefined);
    render(<DelegatedThread agent={scripted.agent} history={history} />);
    await flushMany(8);

    expect(card()).toHaveAttribute('data-state', 'done');
    expect(headerButton()).toHaveTextContent('4s');
    // Frozen: the completed timing does not keep ticking with the clock.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await flush();
    expect(headerButton()).toHaveTextContent('4s');

    // A rebuild without any timing facts shows no elapsed value at all.
    cleanup();
    latestRuntime = null;
    const untimed = (fromAgUiSnapshotMessages as any)(raw, {
      showThinking: true, joinAdjacentAssistantMessages: true,
    }, links);
    const untimedHistory: ThreadHistoryAdapter = {
      load: async () => ExportedMessageRepository.fromArray(untimed as any),
      append: async () => undefined,
    };
    render(<DelegatedThread agent={scriptedAgent(() => undefined).agent} history={untimedHistory} />);
    await flushMany(8);
    expect(card()).toHaveAttribute('data-state', 'done');
    expect(headerButton().textContent).not.toMatch(/\d+\s*[sm]\b/);
    expect(headerButton()).toHaveTextContent('Done');
  });
});

describe('#509 task card: rebuilt view of an authoritatively active run', () => {
  // The exact shape the page's cold rebuild produces after a stream drop while
  // the child is still active: the journal fold has the root task call with NO
  // result, conversion marks it requires-action, and the page's
  // `settleUnattachedActionState` drops that status to complete/unknown so no
  // local Allow/Deny is offered for a gate the Agent would refuse.
  const inFlight = [
    { id: 'u1', role: 'user', content: 'show me my clothes' },
    {
      id: 'm1', role: 'assistant', content: 'Let me check your wardrobe.',
      toolCalls: [{ id: 'tc-task', type: 'function', function: { name: 'task', arguments: '{"subagent_type":"wardrobe_scout"}' } }],
    },
    { id: 'cm1', role: 'assistant', subagentRunId: 'child-1', content: 'Still looking for the coat.' },
  ];
  const links = new Map<string, string | undefined>([['child-1', 'tc-task']]);
  const converted = ((fromAgUiSnapshotMessages as any)(
    inFlight, { showThinking: true, joinAdjacentAssistantMessages: true }, links,
  ) as any[]).map((message) => (
    // A stored terminal node carries its explicit status; the converter itself
    // cannot restore it (the history adapter applies it).
    message.role === 'assistant' ? { ...message, status: { type: 'complete', reason: 'unknown' } } : message
  ));
  const history: ThreadHistoryAdapter = {
    load: async () => ExportedMessageRepository.fromArray(converted as any),
    append: async () => undefined,
  };

  it('reads Reconnecting… (never Done or Couldn’t finish) while the active run is unresolved, then Done when it settles', async () => {
    const agent = scriptedAgent(() => undefined).agent;
    const { rerender } = render(<DelegatedThread agent={agent} history={history} runTruth="active" />);
    await flushMany(8);

    expect(card()).toHaveAttribute('data-state', 'working');
    expect(within(headerButton()).getByText('Reconnecting…', { exact: true })).toBeInTheDocument();
    expect(within(headerButton()).queryByText('Done', { exact: true })).toBeNull();
    expect(within(headerButton()).queryByText('Couldn’t finish', { exact: true })).toBeNull();
    expect(liveStatus()).toHaveTextContent('Reconnecting…: Wardrobe scout');
    // No dangling local Allow/Deny for the settled unattached action state.
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(assistantRoots()).toHaveLength(1);
    // The rebuilt child text is still the read-only nested trace.
    fireEvent.click(headerButton());
    expect(transcript()).toHaveTextContent('Still looking for the coat.');
    expect(document.querySelectorAll('.aui-assistant-action-bar-root')).toHaveLength(1);

    // The authoritative state settles (the active-run flag clears): Done.
    rerender(<DelegatedThread agent={agent} history={history} runTruth="live" />);
    await flush();
    expect(card()).toHaveAttribute('data-state', 'done');
    expect(within(headerButton()).getByText('Done', { exact: true })).toBeInTheDocument();
    expect(liveStatus()).toHaveTextContent('Done: Wardrobe scout');
  });

  it('keeps Done for a rebuilt active run whose task call already has its result', async () => {
    const settledRaw = [
      ...inFlight,
      { id: 'tc-task:result', role: 'tool', toolCallId: 'tc-task', content: 'null' },
    ];
    const settled = (fromAgUiSnapshotMessages as any)(
      settledRaw, { showThinking: true, joinAdjacentAssistantMessages: true }, links,
    );
    const settledHistory: ThreadHistoryAdapter = {
      load: async () => ExportedMessageRepository.fromArray(settled as any),
      append: async () => undefined,
    };
    render(<DelegatedThread agent={scriptedAgent(() => undefined).agent} history={settledHistory} runTruth="active" />);
    await flushMany(8);
    expect(card()).toHaveAttribute('data-state', 'done');
    expect(within(headerButton()).getByText('Done', { exact: true })).toBeInTheDocument();
    expect(within(headerButton()).queryByText('Reconnecting…', { exact: true })).toBeNull();
  });
});

describe('#509 task card: transport/run truth beats the synthetic runtime state', () => {
  const inFlight = [
    { id: 'u1', role: 'user', content: 'show me my clothes' },
    {
      id: 'm1', role: 'assistant', content: 'Let me check your wardrobe.',
      toolCalls: [{ id: 'tc-task', type: 'function', function: { name: 'task', arguments: '{"subagent_type":"wardrobe_scout"}' } }],
    },
    { id: 'cm1', role: 'assistant', subagentRunId: 'child-1', content: 'Still looking for the coat.' },
  ];
  const links = new Map<string, string | undefined>([['child-1', 'tc-task']]);
  const rebuilt = (fromAgUiSnapshotMessages as any)(
    inFlight, { showThinking: true, joinAdjacentAssistantMessages: true }, links,
  );
  // What the pinned runtime leaves after a dropped stream: it synthesizes
  // RUN_ERROR and marks the nested child incomplete/error with that message.
  const withChildErrorStatus = (error: string) => (rebuilt as any[]).map((message) => {
    if (!Array.isArray(message.content)) return message;
    return {
      ...message,
      content: message.content.map((part: any) => (
        part.type === 'tool-call' && Array.isArray(part.messages)
          ? {
            ...part,
            messages: part.messages.map((child: any) => ({
              ...child,
              status: { type: 'incomplete', reason: 'error', error },
            })),
          }
          : part
      )),
    };
  });
  const asHistory = (messages: readonly unknown[]): ThreadHistoryAdapter => ({
    load: async () => ExportedMessageRepository.fromArray(messages as any),
    append: async () => undefined,
  });

  it('reads Reconnecting… (Working) when truth is reconnecting even though the runtime marked the child incomplete/error', async () => {
    const synthetic = withChildErrorStatus('network connection dropped');
    const syntheticHistory = asHistory(synthetic);
    const agent = scriptedAgent(() => undefined).agent;
    const { rerender } = render(<DelegatedThread agent={agent} history={syntheticHistory} runTruth="reconnecting" />);
    await flushMany(8);

    expect(card()).toHaveAttribute('data-state', 'working');
    expect(within(headerButton()).getByText('Reconnecting…', { exact: true })).toBeInTheDocument();
    expect(within(headerButton()).queryByText('Couldn’t finish', { exact: true })).toBeNull();
    expect(screen.queryByText('Couldn’t finish', { exact: true })).toBeNull();
    // The synthetic transport error message must not leak into the card.
    expect(document.body.textContent).not.toContain('network connection dropped');

    // Only an authoritative terminal failed truth reads Couldn’t finish.
    rerender(<DelegatedThread agent={agent} history={syntheticHistory} runTruth="failed" />);
    await flush();
    expect(card()).toHaveAttribute('data-state', 'failed');
    expect(within(headerButton()).getByText('Couldn’t finish', { exact: true })).toBeInTheDocument();
  });

  it('reads Couldn’t finish when truth is authoritatively failed even though the rebuilt view settled complete', async () => {
    render(<DelegatedThread agent={scriptedAgent(() => undefined).agent} history={asHistory(rebuilt)} runTruth="failed" />);
    await flushMany(8);
    expect(card()).toHaveAttribute('data-state', 'failed');
    expect(within(headerButton()).getByText('Couldn’t finish', { exact: true })).toBeInTheDocument();
    expect(within(headerButton()).queryByText('Done', { exact: true })).toBeNull();
  });

  it('keeps an authoritative child error failed while the run truth is active', async () => {
    render(<DelegatedThread
      agent={scriptedAgent(() => undefined).agent}
      history={asHistory(withChildErrorStatus('Scout failed.'))}
      runTruth="active"
    />);
    await flushMany(8);
    expect(card()).toHaveAttribute('data-state', 'failed');
    expect(within(headerButton()).getByText('Couldn’t finish', { exact: true })).toBeInTheDocument();
    expect(card().querySelector('[data-slot="task-card-result"]')).toHaveTextContent('Scout failed.');
  });

  it('keeps a completed task with its result Done while the truth is reconnecting', async () => {
    const settledRaw = [
      ...inFlight,
      { id: 'tc-task:result', role: 'tool', toolCallId: 'tc-task', content: 'null' },
    ];
    const settled = (fromAgUiSnapshotMessages as any)(
      settledRaw, { showThinking: true, joinAdjacentAssistantMessages: true }, links,
    );
    render(<DelegatedThread agent={scriptedAgent(() => undefined).agent} history={asHistory(settled)} runTruth="reconnecting" />);
    await flushMany(8);
    expect(card()).toHaveAttribute('data-state', 'done');
    expect(within(headerButton()).getByText('Done', { exact: true })).toBeInTheDocument();
  });
});
