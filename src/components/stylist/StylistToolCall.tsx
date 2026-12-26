"use client";

import type { ToolCallMessagePartComponent } from '@assistant-ui/react';

import { ToolFallback } from '@/components/assistant-ui/elements/tool-fallback.aui';
import {
  ANYWEAR_ACTION_TOOL_NAME,
  ANYWEAR_LEGACY_ACTION_TOOL_NAME,
} from '../../lib/chat/messages';
import type {
  ChatActionPart,
  ChatActionStatePart,
} from '../../lib/chat/chat-session-api';
import AgentActionCard, { LegacyActionCard } from './AgentActionCard';

function textArg(args: Record<string, unknown>, key: string): string | null {
  const value = args[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

function v1Action(value: unknown): value is ChatActionPart {
  if (typeof value !== 'object' || value === null) return false;
  const part = value as Record<string, unknown>;
  return part.type === 'action' && part.version === 1
    && typeof part.action_id === 'string'
    && (part.kind === 'vto.start' || part.kind === 'wardrobe.add_item');
}

function actionState(value: unknown): value is ChatActionStatePart | null {
  if (value === null) return true;
  if (typeof value !== 'object') return false;
  const part = value as Record<string, unknown>;
  return part.type === 'action_state' && part.version === 1
    && typeof part.action_id === 'string'
    && (part.state === 'declined' || part.state === 'submitted')
    && (part.effect_id === null || typeof part.effect_id === 'string');
}

/**
 * Tool-call-shaped presentation of stored message parts:
 *
 * - `anywear.action` is an Agent-owned immutable v1 action part rendered from
 *   frozen message data by the app-owned AgentActionCard. There is no runtime
 *   approval object; Allow/Deny are Service execution + Agent local state calls.
 * - `anywear.action-legacy` is an old v7 action without `version`; it renders
 *   inert historical/unavailable content only.
 * - every other tool call keeps the official `ToolFallback` output.
 */
const StylistToolCall: ToolCallMessagePartComponent = (props) => {
  const args = props.args as Record<string, unknown>;
  if (props.toolName === ANYWEAR_ACTION_TOOL_NAME) {
    const action = args.action;
    const state = args.action_state;
    const conversationId = textArg(args, 'conversation_id');
    const assistantMessageId = textArg(args, 'assistant_message_id');
    if (
      v1Action(action)
      && actionState(state)
      && conversationId !== null
      && assistantMessageId !== null
      && typeof args.is_current === 'boolean'
    ) {
      return (
        <AgentActionCard
          conversationId={conversationId}
          assistantMessageId={assistantMessageId}
          action={action}
          actionState={state}
          isCurrent={args.is_current}
        />
      );
    }
  }
  if (props.toolName === ANYWEAR_LEGACY_ACTION_TOOL_NAME) {
    return (
      <LegacyActionCard
        actionId={textArg(args, 'action_id')}
        kind={textArg(args, 'kind')}
      />
    );
  }
  return <ToolFallback {...props} />;
};

export default StylistToolCall;
