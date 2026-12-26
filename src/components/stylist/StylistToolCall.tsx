"use client";

import type { ToolCallMessagePartComponent } from '@assistant-ui/react';

import { ToolFallback } from '@/components/assistant-ui/elements/tool-fallback.aui';
import { ANYWEAR_ACTION_TOOL_NAME } from '../../lib/chat/messages';
import { isActionState } from '../../lib/chat/actions-api';
import type { ChatActionCost } from '../../lib/chat/chat-session-api';
import StylistActionCard from './StylistActionCard';

function textArg(args: Record<string, unknown>, key: string): string | null {
  const value = args[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

function costArg(value: unknown): ChatActionCost | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.credits !== 'number' || typeof record.label !== 'string') return null;
  return { credits: record.credits, label: record.label };
}

/**
 * Tool-call-shaped parts from the accepted message:
 *
 * - `anywear.action` carries an immutable action-card reference keyed by
 *   `action_id`. It is rendered by `StylistActionCard` with NO runtime approval
 *   object: Deny/Allow are Agent transitions and the Allow path calls Service
 *   directly only after a durable allow_intent.
 * - `task` is the official task composition with one nested child message.
 * - every other root read-only tool call keeps the official `ToolFallback`,
 *   with its bounded result attached by the DTO mapper when present.
 */
const StylistToolCall: ToolCallMessagePartComponent = (props) => {
  if (props.toolName === ANYWEAR_ACTION_TOOL_NAME) {
    const args = props.args as Record<string, unknown>;
    const actionId = textArg(args, 'action_id');
    const sourceMessageId = textArg(args, 'source_message_id');
    const kind = textArg(args, 'kind') ?? '';
    const state = args.state;
    if (actionId !== null && sourceMessageId !== null && isActionState(state)) {
      return (
        <StylistActionCard
          actionId={actionId}
          kind={kind}
          state={state}
          summary={typeof args.summary === 'string' ? args.summary : ''}
          disclosedCost={costArg(args.disclosed_cost)}
          sourceMessageId={sourceMessageId}
          legacy={args.legacy === true}
          effectId={textArg(args, 'effect_id')}
        />
      );
    }
    return null;
  }
  return <ToolFallback {...props} />;
};

export default StylistToolCall;
