// Diagnostic only — #559 Allow result propagation is pending an Analysis/Meta
// decision. No production behaviour is asserted or changed here.

import { describe, expect, it } from 'vitest';

import { parseMessagePart } from './chat-session-api';

describe('#559 Allow result propagation gap (diagnostic)', () => {
  it('the accepted v1.1 action part has no effect id / result and no allowlisted generation-result part exists', () => {
    const part = parseMessagePart({
      type: 'action',
      action_id: 'action-1',
      kind: 'vto.start',
      state: 'submitted',
      disclosed_cost: { credits: 1, label: 'one daily AI credit' },
      summary: 'Try on the outfit.',
    });
    expect(part).toMatchObject({ type: 'action', state: 'submitted' });
    expect(part).not.toHaveProperty('effect_id');
    expect(part).not.toHaveProperty('result');
    // The DTO allowlist has no generation-result message part to carry the
    // Service effect outcome into accepted history.
    expect(parseMessagePart({
      type: 'generation_result',
      effect_id: 'generation-1',
      image_id: 'image-1',
    })).toBeNull();
  });

  it.skip('pending design decision: after Allow the accepted conversation shows the Service generation result', () => {
    // No approved accepted message/part or read surface exists after the
    // terminal `submitted` action transition. See
    // docs/559-allow-result-propagation-gap.md for the options and contract impact.
    expect(parseMessagePart({ type: 'generation_result', effect_id: 'generation-1' })).not.toBeNull();
  });
});
