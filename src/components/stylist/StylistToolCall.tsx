"use client";

import type {
  ToolCallMessagePartComponent,
  ToolCallMessagePartProps,
} from '@assistant-ui/react';

import { ToolFallback } from '@/components/assistant-ui/elements/tool-fallback.aui';
import { isExplicitSelectionArgs } from '../../lib/chat/vto-selection';
import StartVtoApprovalSummary from './StartVtoApprovalSummary';
import { useVtoSelection } from './vto-selection-context';

interface CurrentExplicitGate {
  readonly approvalId: string;
  readonly message: string;
}

/**
 * The Client-side explicit-selection gate predicate.
 *
 * A gate is a current pending approval whose original wire `start_vto` call
 * carries exactly `{outfit_id}` or `{wearable_item_ids}` — the ordinary body
 * the Agent froze into the current receipt. Legacy `{}` gates, settled gates
 * and gates without the Agent's server-derived message are not this gate.
 */
function currentExplicitGateOf(props: ToolCallMessagePartProps): CurrentExplicitGate | null {
  if (props.toolName !== 'start_vto') return null;
  const approval = props.approval;
  if (approval === undefined) return null;
  if (approval.approved !== undefined || approval.resolution !== undefined) return null;
  if (!isExplicitSelectionArgs(props.args)) return null;
  if (typeof approval.prompt !== 'string' || approval.prompt === '') return null;
  return { approvalId: approval.id, message: approval.prompt };
}

/**
 * The unmodified official `ToolFallback` with the app-owned #529 summary
 * composed beside it for the current explicit-selection gate only. When the
 * capability, Compiled Client version or current-gate projection does not
 * establish this gate, the exact previous `ToolFallback` output is returned.
 */
const StylistToolCall: ToolCallMessagePartComponent = (props) => {
  const vto = useVtoSelection();
  const gate = currentExplicitGateOf(props);
  if (gate === null || !vto.enabled || !vto.currentGates.has(gate.approvalId)) {
    return <ToolFallback {...props} />;
  }
  return (
    <div data-slot="stylist-vto-gate" className="flex min-w-0 flex-col gap-2">
      <ToolFallback {...props} />
      <StartVtoApprovalSummary
        key={gate.approvalId}
        approvalId={gate.approvalId}
        message={gate.message}
      />
    </div>
  );
};

export default StylistToolCall;
