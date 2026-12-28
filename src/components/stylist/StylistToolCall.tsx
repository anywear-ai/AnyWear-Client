"use client";

import type { ToolCallMessagePartComponent } from '@assistant-ui/react';

import { ToolFallback } from '@/components/assistant-ui/elements/tool-fallback.aui';
import { ANYWEAR_ACTION_TOOL_NAME } from '../../lib/chat/messages';
import { isActionState } from '../../lib/chat/actions-api';
import { parseActionPreview, type ChatActionCost } from '../../lib/chat/chat-session-api';
import { isReservedProposalToolName } from '../../lib/chat/structured-proposals';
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

/** Explicit safe fallback for malformed/reserved action-shaped tool UI. */
function UnavailableAction() {
  return (
    <div
      role="status"
      data-slot="stylist-action-unavailable"
      className="text-muted-foreground rounded-md border px-3 py-2 text-sm"
    >
      This action is unavailable.
    </div>
  );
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
  if (isReservedProposalToolName(props.toolName)) return <UnavailableAction />;
  if (props.toolName === ANYWEAR_ACTION_TOOL_NAME) {
    if (typeof props.args !== 'object' || props.args === null || Array.isArray(props.args)) {
      return <UnavailableAction />;
    }
    const args = props.args as Record<string, unknown>;
    const actionId = textArg(args, 'action_id');
    const sourceMessageId = textArg(args, 'source_message_id');
    const kind = textArg(args, 'kind') ?? '';
    const state = args.state;
    const summary = args.summary;
    const rawCost = args.disclosed_cost;
    const disclosedCost = rawCost === null ? null : costArg(rawCost);
    if (
      actionId !== null
      && sourceMessageId !== null
      && (kind === 'vto.start' || kind === 'wardrobe.add_item')
      && isActionState(state)
      && typeof summary === 'string'
      && (rawCost === null || disclosedCost !== null)
    ) {
      const legacy = args.legacy === true;
      const preview = !legacy && kind === 'vto.start' ? parseActionPreview(args.preview) : null;
      return (
        <StylistActionCard
          actionId={actionId}
          kind={kind}
          state={state}
          summary={summary}
          disclosedCost={disclosedCost}
          sourceMessageId={sourceMessageId}
          legacy={legacy}
          effectId={textArg(args, 'effect_id')}
          preview={preview}
        />
      );
    }
    return <UnavailableAction />;
  }
  return <ToolFallback {...props} />;
};

export default StylistToolCall;
