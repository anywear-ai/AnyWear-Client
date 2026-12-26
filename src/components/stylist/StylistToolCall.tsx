"use client";

import type { ToolCallMessagePartComponent } from '@assistant-ui/react';

import { ToolFallback } from '@/components/assistant-ui/elements/tool-fallback.aui';
import { ANYWEAR_ACTION_TOOL_NAME } from '../../lib/chat/messages';
import ServiceActionCard from './ServiceActionCard';

function textArg(args: Record<string, unknown>, key: string): string | null {
  const value = args[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * Tool-call-shaped parts from the stored message:
 *
 * - `anywear.action` carries an immutable Service action reference keyed by
 *   `approval_id`. It is rendered by the app-owned ServiceActionCard with NO
 *   runtime approval object; Allow/Deny are Service REST calls.
 * - every other tool call (an unknown or legacy part) keeps the official
 *   `ToolFallback` output.
 */
const StylistToolCall: ToolCallMessagePartComponent = (props) => {
  if (props.toolName === ANYWEAR_ACTION_TOOL_NAME) {
    const args = props.args as Record<string, unknown>;
    const actionId = textArg(args, 'action_id');
    const approvalId = textArg(args, 'approval_id');
    const sourceMessageId = textArg(args, 'source_message_id');
    const kind = textArg(args, 'kind') ?? '';
    if (actionId !== null && approvalId !== null && sourceMessageId !== null) {
      return (
        <ServiceActionCard
          actionId={actionId}
          approvalId={approvalId}
          kind={kind}
          sourceMessageId={sourceMessageId}
        />
      );
    }
  }
  return <ToolFallback {...props} />;
};

export default StylistToolCall;
