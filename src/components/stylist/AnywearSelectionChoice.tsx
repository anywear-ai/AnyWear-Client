import type { DataMessagePartProps } from '@assistant-ui/react';

import { Badge } from '@/components/ui/badge';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The visible presentation of a user message's `selection_choice` part: the
 * selector the #529 chooser submitted for a new Service proposal. It states
 * only what the stored part carries — never a name, count, price or action.
 */
export default function AnywearSelectionChoice({ data }: DataMessagePartProps<unknown>) {
  const record = isRecord(data) ? data : null;
  const payload = record !== null && isRecord(record.payload) ? record.payload : null;
  let label = 'Try-on selection';
  if (payload !== null) {
    if (typeof payload.outfit_id === 'string' && payload.outfit_id !== '') {
      label = 'Try-on selection · saved Outfit';
    } else if (Array.isArray(payload.wearable_item_ids)) {
      const count = payload.wearable_item_ids.length;
      label = `Try-on selection · ${count} ${count === 1 ? 'garment' : 'garments'}`;
    }
  }
  return (
    <div data-slot="anywear-selection-choice" className="py-0.5">
      <Badge variant="secondary">{label}</Badge>
    </div>
  );
}
