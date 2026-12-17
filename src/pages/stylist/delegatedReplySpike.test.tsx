// @vitest-environment jsdom
//
// #509 development spike: one delegated turn through the pinned
// @assistant-ui/react-ag-ui@0.1.15 runtime, live -> parked reload -> approval
// resume -> next turn, plus the known-child quarantine and Stop/cancel cases.
// Only in-scope public facts are asserted: visible top-level reply count,
// final root text, task part / nested child identity, the answerable original
// gate, outgoing per-step ids/order, and the root terminal cancelled state.
// No historical reasoning text, complete child trace or rebuilt timing is
// asserted.
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { HttpAgent } from '@ag-ui/client';
import type { ThreadHistoryAdapter } from '@assistant-ui/react';
import { ExportedMessageRepository, type ThreadMessage } from '@assistant-ui/react';
import { fromAgUiMessages, useAgUiRuntime } from '@assistant-ui/react-ag-ui';
import { settleUnattachedActionState, withAuthoritativeInterrupts } from '../../lib/chat/local-history';

type Subscriber = Record<string, ((payload: any) => void) | undefined>;

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const flushMany = async (count = 5) => { for (let index = 0; index < count; index += 1) await flush(); };

function emit(subscriber: Subscriber, event: Record<string, unknown>): void {
  const name = `on${String(event.type).toLowerCase().split('_').map((word) => word[0]!.toUpperCase() + word.slice(1)).join('')}Event`;
  subscriber[name]?.({ event });
}

const say = (subscriber: Subscriber, id: string, text: string, subagentRunId?: string): void => {
  emit(subscriber, { type: 'TEXT_MESSAGE_START', messageId: id, ...(subagentRunId ? { subagentRunId } : {}) });
  emit(subscriber, { type: 'TEXT_MESSAGE_CONTENT', messageId: id, delta: text, ...(subagentRunId ? { subagentRunId } : {}) });
  emit(subscriber, { type: 'TEXT_MESSAGE_END', messageId: id, ...(subagentRunId ? { subagentRunId } : {}) });
};

const reason = (subscriber: Subscriber, id: string, text: string, subagentRunId?: string): void => {
  const scope = subagentRunId ? { subagentRunId } : {};
  emit(subscriber, { type: 'REASONING_START', messageId: id, ...scope });
  emit(subscriber, { type: 'REASONING_MESSAGE_START', messageId: id, ...scope });
  emit(subscriber, { type: 'REASONING_MESSAGE_CONTENT', messageId: id, delta: text, ...scope });
  emit(subscriber, { type: 'REASONING_MESSAGE_END', messageId: id, ...scope });
  emit(subscriber, { type: 'REASONING_END', messageId: id, ...scope });
};

const call = (subscriber: Subscriber, id: string, name: string, args: string, subagentRunId?: string): void => {
  emit(subscriber, { type: 'TOOL_CALL_START', toolCallId: id, toolCallName: name, ...(subagentRunId ? { subagentRunId } : {}) });
  emit(subscriber, { type: 'TOOL_CALL_ARGS', toolCallId: id, delta: args, ...(subagentRunId ? { subagentRunId } : {}) });
  emit(subscriber, { type: 'TOOL_CALL_END', toolCallId: id, ...(subagentRunId ? { subagentRunId } : {}) });
};

const result = (subscriber: Subscriber, toolCallId: string, content: string, subagentRunId?: string): void => {
  emit(subscriber, { type: 'TOOL_CALL_RESULT', toolCallId, content, role: 'tool', ...(subagentRunId ? { subagentRunId } : {}) });
};

const GATE = {
  id: 'approval-1',
  reason: 'tool_call',
  message: 'approval required for start_vto',
  toolCallId: 'tc-gate',
  expiresAt: '2030-01-01T00:00:00.000Z',
  responseSchema: { type: 'object', properties: { approved: { type: 'boolean' } }, required: ['approved'] },
};

const USER = { id: 'u1', role: 'user', content: 'show me my clothes' };
const PARKED_SNAPSHOT = [
  USER,
  {
    id: 'm1', role: 'assistant', content: 'Let me check your wardrobe.',
    toolCalls: [{ id: 'tc-task', type: 'function', function: { name: 'task', arguments: '{"subagent_type":"wardrobe_scout","description":"look up clothes"}' } }],
  },
  {
    id: 'cm1', role: 'assistant', subagentRunId: 'child-1', content: 'You own a coat and boots.',
    toolCalls: [{ id: 'tc-gate', type: 'function', function: { name: 'start_vto', arguments: '{"item":"coat"}' } }],
  },
];

/** The journal's existing SUBAGENT_STARTED parent linkage, keyed by child run. */
function parentLinks(events: readonly Record<string, unknown>[]): Map<string, string | undefined> {
  const links = new Map<string, string | undefined>();
  for (const event of events) {
    if (event.type === 'SUBAGENT_STARTED' && typeof event.subagentRunId === 'string') {
      links.set(event.subagentRunId, typeof event.parentToolCallId === 'string' ? event.parentToolCallId : undefined);
    }
  }
  return links;
}

function scriptedAgent(script: (subscriber: Subscriber, input: any, callIndex: number) => void) {
  const events: Record<string, unknown>[] = [];
  const inputs: any[] = [];
  const runAgent = vi.fn(async (input: any, subscriber: Subscriber) => {
    inputs.push(input);
    script(subscriber, input, runAgent.mock.calls.length);
  });
  return {
    agent: { runAgent, abortRun: vi.fn(), threadId: '', messages: [], state: {} } as unknown as HttpAgent,
    runAgent,
    inputs,
    events,
  };
}

function emitLive(subscriber: Subscriber, events: Record<string, unknown>[], event: Record<string, unknown>) {
  events.push(event);
  emit(subscriber, event);
}

function liveParkScript(events: Record<string, unknown>[]) {
  return (subscriber: Subscriber) => {
    emitLive(subscriber, events, { type: 'RUN_STARTED', runId: 'run-1#1' });
    reason(subscriber, 'r1', 'Plan the wardrobe lookup.');
    say(subscriber, 'm1', 'Let me check your wardrobe.');
    call(subscriber, 'tc-task', 'task', '{"subagent_type":"wardrobe_scout","description":"look up clothes"}');
    emitLive(subscriber, events, { type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout', parentToolCallId: 'tc-task' });
    reason(subscriber, 'cr1', 'Scout thinking.', 'child-1');
    say(subscriber, 'cm1', 'You own a coat and boots.', 'child-1');
    call(subscriber, 'tc-gate', 'start_vto', '{"item":"coat"}', 'child-1');
    emitLive(subscriber, events, { type: 'MESSAGES_SNAPSHOT', messages: PARKED_SNAPSHOT });
    emitLive(subscriber, events, { type: 'RUN_FINISHED', runId: 'run-1#1', outcome: { type: 'interrupt', interrupts: [GATE] } });
  };
}

const topAssistants = (messages: readonly ThreadMessage[]) => messages.filter((message) => message.role === 'assistant');
const textOf = (message: ThreadMessage): string => (message.role === 'assistant'
  ? message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')
  : '');
const taskPartOf = (message: ThreadMessage) => (message.role === 'assistant'
  ? message.content.find((part) => part.type === 'tool-call' && part.toolCallId === 'tc-task')
  : undefined);

afterEach(() => cleanup());

describe('#509 spike: delegated reply with pinned react-ag-ui 0.1.15', () => {
  it('live: nests the attributed child under the task call and keeps one top-level reply', async () => {
    const recorded: Record<string, unknown>[] = [];
    const { agent } = scriptedAgent(liveParkScript(recorded));
    const { result } = renderHook(() => useAgUiRuntime({
      agent,
      showThinking: true,
      joinStrategy: 'concat-content',
      joinAdjacentAssistantMessages: true,
    }));
    await flush();
    await act(async () => {
      await result.current.thread.append({ role: 'user', content: [{ type: 'text', text: 'show me my clothes' }] });
    });
    await flushMany();

    const messages = result.current.thread.getState().messages;
    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant']);
    expect(topAssistants(messages)).toHaveLength(1);
    const root = topAssistants(messages)[0]!;
    expect(textOf(root)).toBe('Let me check your wardrobe.');
    const task = taskPartOf(root) as any;
    expect(task).toBeDefined();
    expect(task.messages).toHaveLength(1);
    expect(task.messages[0].id).toBe('child-1');
    expect(task.messages[0].content.some((part: any) => part.type === 'text' && part.text === 'You own a coat and boots.')).toBe(true);
    expect(result.current.unstable_getPendingInterrupts().map((interrupt) => interrupt.id)).toEqual(['approval-1']);
    expect(root.status).toMatchObject({ type: 'requires-action', reason: 'interrupt' });
    // Baseline record for the reload fixture: which events carried the linkage.
    expect(parentLinks(recorded).get('child-1')).toBe('tc-task');
  });

  it('reload -> resume: keeps the parked root reply and attaches the child continuation to its existing task part', async () => {
    const recorded: Record<string, unknown>[] = [];
    const live = scriptedAgent(liveParkScript(recorded));
    const liveHook = renderHook(() => useAgUiRuntime({ agent: live.agent, showThinking: true, joinStrategy: 'concat-content' }));
    await flush();
    await act(async () => {
      await liveHook.result.current.thread.append({ role: 'user', content: [{ type: 'text', text: 'show me my clothes' }] });
    });
    await flushMany();
    const links = parentLinks(recorded);

    // Reload: the app converts the parked snapshot with the journal's parent
    // linkage through the public converter and hands it to history.load().
    // The page attaches the authoritative pending gate to the message record
    // that renders its tool call before converting (D22).
    const prepared = settleUnattachedActionState(withAuthoritativeInterrupts(PARKED_SNAPSHOT, {
      status: 'waiting_approval',
      interrupts: [GATE as any],
      approvals: [{ id: 'approval-1' }],
    }) as any);
    const reloaded = (fromAgUiMessages as any)(prepared, { showThinking: true, joinAdjacentAssistantMessages: true });
    const converted = (await import('@assistant-ui/react-ag-ui') as any).fromAgUiSnapshotMessages
      ? (await import('@assistant-ui/react-ag-ui') as any).fromAgUiSnapshotMessages(prepared, { showThinking: true, joinAdjacentAssistantMessages: true }, links)
      : reloaded;
    const history: ThreadHistoryAdapter = {
      load: async () => ExportedMessageRepository.fromArray(converted),
      append: async () => undefined,
    };

    const resumedScript = (subscriber: Subscriber, _input: any, callIndex: number) => {
      if (callIndex > 1) {
        emit(subscriber, { type: 'RUN_STARTED', runId: 'run-2#1' });
        say(subscriber, 'm3', 'Anything else?');
        emit(subscriber, { type: 'RUN_FINISHED', runId: 'run-2#1', outcome: { type: 'success' } });
        return;
      }
      emit(subscriber, { type: 'RUN_STARTED', runId: 'run-1#2' });
      emit(subscriber, { type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout', parentToolCallId: 'tc-task' });
      result(subscriber, 'tc-gate', '{"started":true}', 'child-1');
      say(subscriber, 'cm2', 'The virtual try-on is ready.', 'child-1');
      emit(subscriber, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1', outcome: { type: 'success' } });
      result(subscriber, 'tc-task', 'The virtual try-on is ready.');
      say(subscriber, 'm2', 'Wear the coat with the boots.');
      emit(subscriber, { type: 'RUN_FINISHED', runId: 'run-1#2', outcome: { type: 'success' } });
    };
    const reloadedAgent = scriptedAgent(resumedScript);
    const hook = renderHook(() => useAgUiRuntime({
      agent: reloadedAgent.agent,
      showThinking: true,
      adapters: { history },
      joinStrategy: 'concat-content',
      joinAdjacentAssistantMessages: true,
    }));
    await flushMany();

    const loaded = topAssistants(hook.result.current.thread.getState().messages);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]!.id).toBe('m1');
    expect((taskPartOf(loaded[0]!) as any)?.messages?.[0]?.id).toBe('child-1');

    await act(async () => {
      await hook.result.current.unstable_submitInterruptResponses([
        { interruptId: 'approval-1', status: 'resolved', payload: { approved: true } },
      ]);
    });
    await flushMany();

    const after = hook.result.current.thread.getState().messages;
    expect(topAssistants(after)).toHaveLength(1);
    expect(topAssistants(after)[0]!.id).toBe('m1');
    expect(textOf(topAssistants(after)[0]!)).toBe('Let me check your wardrobe.Wear the coat with the boots.');
    const resumedTask = taskPartOf(topAssistants(after)[0]!) as any;
    expect(resumedTask.messages).toHaveLength(1);
    expect(resumedTask.messages[0].id).toBe('child-1');
    expect(resumedTask.messages[0].content.some((part: any) => part.type === 'text' && part.text === 'The virtual try-on is ready.')).toBe(true);
    expect(reloadedAgent.inputs).toHaveLength(1);
    expect(reloadedAgent.inputs[0].resume).toEqual([{ interruptId: 'approval-1', status: 'resolved', payload: { approved: true } }]);
    const inputMessages = reloadedAgent.inputs[0].messages as any[];
    // The resume input is the parked transcript: the authoritative records
    // keep their order, the root preamble and the task call ahead of the gate.
    expect(inputMessages.map((message) => `${message.role}:${message.id}`)).toEqual(['user:u1', 'assistant:m1']);
    const rootInput = inputMessages.find((message) => message.id === 'm1');
    expect(rootInput.content).toBe('Let me check your wardrobe.');
    expect(rootInput.toolCalls.map((call: any) => call.id)).toEqual(['tc-task', 'tc-gate']);

    // Next turn: the previous reply stays one top-level message with its root
    // text, and the follow-up is a separate reply.
    await act(async () => {
      await hook.result.current.thread.append({ role: 'user', content: [{ type: 'text', text: 'thanks' }] });
    });
    await flushMany();
    const afterNextTurn = hook.result.current.thread.getState().messages;
    expect(afterNextTurn.map((message) => message.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(topAssistants(afterNextTurn)).toHaveLength(2);
    expect(topAssistants(afterNextTurn)[0]!.id).toBe('m1');
    expect(textOf(topAssistants(afterNextTurn)[0]!)).toBe('Let me check your wardrobe.Wear the coat with the boots.');
    expect(textOf(topAssistants(afterNextTurn)[1]!)).toBe('Anything else?');
    const nextTurnInput = reloadedAgent.inputs.at(-1).messages as any[];
    expect(nextTurnInput.at(-1).role).toBe('user');
    expect(nextTurnInput.at(-1).content).toBe('thanks');
    expect(nextTurnInput.find((message) => message.role === 'assistant' && message.content === 'Let me check your wardrobe.')?.toolCalls.map((call: any) => call.id)).toEqual(['tc-task', 'tc-gate']);
    const priorAssistantTexts = nextTurnInput.filter((message) => message.role === 'assistant').map((message) => message.content).join('|');
    expect(priorAssistantTexts).toContain('Wear the coat with the boots.');
  });

  it('quarantines a known child with no reachable parent instead of promoting its text to the root reply', async () => {
    const { agent } = scriptedAgent((subscriber) => {
      emit(subscriber, { type: 'RUN_STARTED', runId: 'run-orphan#1' });
      say(subscriber, 'm1', 'Root preamble.');
      say(subscriber, 'orphan-msg', 'ORPHAN CHILD TEXT', 'child-orphan');
      emit(subscriber, { type: 'RUN_FINISHED', runId: 'run-orphan#1', outcome: { type: 'success' } });
    });
    const { result } = renderHook(() => useAgUiRuntime({ agent, showThinking: true, joinStrategy: 'concat-content' }));
    await flush();
    await act(async () => {
      await result.current.thread.append({ role: 'user', content: [{ type: 'text', text: 'show me my clothes' }] });
    });
    await flushMany();
    const messages = result.current.thread.getState().messages;
    expect(topAssistants(messages)).toHaveLength(1);
    expect(textOf(topAssistants(messages)[0]!)).toBe('Root preamble.');
    expect(JSON.stringify(topAssistants(messages)[0]!.content)).not.toContain('ORPHAN CHILD TEXT');

    const api = await import('@assistant-ui/react-ag-ui') as any;
    expect(typeof api.fromAgUiSnapshotMessages).toBe('function');
    const converted = api.fromAgUiSnapshotMessages([
      { id: 'u1', role: 'user', content: 'hi' },
      { id: 'a1', role: 'assistant', content: 'Root.' },
      { id: 'c1', role: 'assistant', content: 'ORPHAN CHILD TEXT', subagentRunId: 'child-orphan' },
    ], { showThinking: true });
    expect(JSON.stringify(converted)).not.toContain('ORPHAN CHILD TEXT');
    expect(JSON.stringify(converted)).toContain('Root.');
  });

  it('quarantines cyclic and over-depth known-child attribution in the snapshot converter', async () => {
    const api = await import('@assistant-ui/react-ag-ui') as any;
    const convert = api.fromAgUiSnapshotMessages as (
      messages: readonly Record<string, unknown>[],
      options: Record<string, unknown>,
      links: ReadonlyMap<string, string | undefined>,
    ) => unknown;

    // A ↔ B: each child's spawning call is owned by the other child, so
    // neither has a root-reachable parent chain.
    const cycle = [
      { id: 'root', role: 'assistant', content: 'Root text.' },
      {
        id: 'a', role: 'assistant', subagentRunId: 'child-a', content: 'CHILD A TEXT',
        toolCalls: [{ id: 'call-a', type: 'function', function: { name: 'task', arguments: '{}' } }],
      },
      {
        id: 'b', role: 'assistant', subagentRunId: 'child-b', content: 'CHILD B TEXT',
        toolCalls: [{ id: 'call-b', type: 'function', function: { name: 'task', arguments: '{}' } }],
      },
    ];
    const cycleLinks = new Map<string, string | undefined>([['child-a', 'call-b'], ['child-b', 'call-a']]);
    const cycleText = JSON.stringify(convert(cycle, {
      showThinking: true, joinAdjacentAssistantMessages: true,
    }, cycleLinks));
    expect(cycleText).toContain('Root text.');
    expect(cycleText).not.toContain('CHILD A TEXT');
    expect(cycleText).not.toContain('CHILD B TEXT');

    // A chain deeper than the converter's 16-level parent bound: the deep
    // child is quarantined rather than promoted. The near children remain
    // nested under the root task call.
    const deep: Record<string, unknown>[] = [{
      id: 'root', role: 'assistant', content: 'Root text.',
      toolCalls: [{ id: 'call-root', type: 'function', function: { name: 'task', arguments: '{}' } }],
    }];
    const deepLinks = new Map<string, string | undefined>([['child-0', 'call-root']]);
    for (let index = 0; index < 18; index += 1) {
      deep.push({
        id: `c${index}`, role: 'assistant', subagentRunId: `child-${index}`, content: `CHILD ${index} TEXT`,
        toolCalls: [{ id: `call-${index}`, type: 'function', function: { name: 'task', arguments: '{}' } }],
      });
      deepLinks.set(`child-${index + 1}`, `call-${index}`);
    }
    const deepText = JSON.stringify(convert(deep, {
      showThinking: true, joinAdjacentAssistantMessages: true,
    }, deepLinks));
    expect(deepText).toContain('Root text.');
    expect(deepText).toContain('CHILD 0 TEXT');
    expect(deepText).not.toContain('CHILD 17 TEXT');
  });

  it('derives Cancelled for the active delegated card from the authoritative root terminal state', async () => {
    const { agent } = scriptedAgent((subscriber) => {
      emit(subscriber, { type: 'RUN_STARTED', runId: 'run-cancel#1' });
      say(subscriber, 'm1', 'Let me check your wardrobe.');
      call(subscriber, 'tc-task', 'task', '{"subagent_type":"wardrobe_scout"}');
      emit(subscriber, { type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout', parentToolCallId: 'tc-task' });
      say(subscriber, 'cm1', 'Still looking...', 'child-1');
      emit(subscriber, { type: 'RUN_FINISHED', runId: 'run-cancel#1', outcome: { type: 'cancelled' } });
    });
    const { result } = renderHook(() => useAgUiRuntime({ agent, showThinking: true, joinStrategy: 'concat-content' }));
    await flush();
    await act(async () => {
      await result.current.thread.append({ role: 'user', content: [{ type: 'text', text: 'show me my clothes' }] });
    });
    await flushMany();
    const messages = result.current.thread.getState().messages;
    expect(topAssistants(messages)).toHaveLength(1);
    const root = topAssistants(messages)[0]!;
    expect(root.status).toEqual({ type: 'incomplete', reason: 'cancelled' });
    const task = taskPartOf(root) as any;
    expect(task.messages[0].status).toMatchObject({ type: 'incomplete', reason: 'cancelled' });
    expect(task.result).toBeUndefined();
    expect(JSON.stringify(messages)).not.toContain('"type":"error"');
  });
});
