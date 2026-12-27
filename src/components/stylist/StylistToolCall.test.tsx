// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ToolCallMessagePartProps } from '@assistant-ui/react';

import StylistToolCall from './StylistToolCall';
import { RESERVED_PROPOSAL_TOOL_NAMES } from '../../lib/chat/structured-proposals';

function props(toolName: string, args: unknown): ToolCallMessagePartProps {
  return {
    type: 'tool-call',
    toolCallId: 'call-1',
    toolName,
    args,
    argsText: JSON.stringify(args),
    status: { type: 'complete' },
  } as unknown as ToolCallMessagePartProps;
}

afterEach(cleanup);

describe('#559 structured-proposal and action UI defense', () => {
  const cases: [string, unknown][] = [
    ['anywear.action', {}],
    ['anywear.action', { action_id: 'a', source_message_id: 'm', kind: 'unknown', state: 'open', summary: 'x' }],
    ['anywear.action', { action_id: 'a', source_message_id: 'm', kind: 'vto.start', state: 'not-a-state', summary: 'x' }],
    ...RESERVED_PROPOSAL_TOOL_NAMES.map((name): [string, unknown] => [name, { outfit_id: 'secret', text: 'never-visible' }]),
  ];
  it.each(cases)('renders an explicit non-null safe unavailable element for malformed/reserved %s', (toolName, args) => {
    render(<StylistToolCall {...props(toolName, args)} />);
    expect(document.querySelector('[data-slot="stylist-action-unavailable"]')).not.toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('This action is unavailable.');
    expect(document.body.textContent).not.toContain('never-visible');
    expect(document.body.textContent).not.toContain('secret');
    expect(document.body.textContent).not.toContain('anywear_propose');
  });
});
