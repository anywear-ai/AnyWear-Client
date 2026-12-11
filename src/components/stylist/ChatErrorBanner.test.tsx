// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';

import ChatErrorBanner from './ChatErrorBanner';
import type { RunState } from '../../lib/chat/run-machine';

afterEach(cleanup);

function renderBanner(state: RunState, conflictRunId: string | null) {
  return render(
    <ChatErrorBanner
      state={state}
      degraded={false}
      conflictRunId={conflictRunId}
      onReconnect={vi.fn()}
      onReattach={vi.fn()}
      onRetry={vi.fn()}
      onContinueGrant={vi.fn()}
      onReload={vi.fn()}
    />,
  );
}

/** The attaching state the surface enters while it reads a run. */
const ATTACHING: RunState = { status: 'attaching_active_run' };

describe('ChatErrorBanner', () => {
  it('names the read while attaching to a run with no conflict', () => {
    renderBanner(ATTACHING, null);

    // The composer is disabled in this state, so the banner says what is being
    // read and offers no action, because there is none to take.
    expect(screen.getByRole('status')).toHaveTextContent('Reading the reply for this run.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('still offers Reattach for the conflict a 409 named', () => {
    renderBanner(ATTACHING, 'run-2');

    expect(screen.getByRole('status')).toHaveTextContent(
      'Another reply is already running in this conversation.',
    );
    expect(screen.getByRole('button', { name: 'Reattach' })).toBeInTheDocument();
  });

  it('states the approval park and offers no second control', () => {
    renderBanner({ status: 'awaiting_approval', reason: 'approval' }, null);

    // The approval card owns `Approve` and `Deny`, so the banner only states
    // what the run is waiting for.
    expect(screen.getByRole('status')).toHaveTextContent(
      'A tool call in this reply needs your approval; press Approve or Deny on the card to continue.',
    );
    expect(screen.queryByRole('button')).toBeNull();
  });
});
