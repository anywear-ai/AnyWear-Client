import type { AgUiAssistantRuntime } from '@assistant-ui/react-ag-ui';

// Test-only observer for the live official runtime (repository inspection).
let latestRuntime: AgUiAssistantRuntime | null = null;
// Test-only trigger for a real revision-gate transition on the live page.
let latestArmRevisionGate: (() => number) | null = null;

export function recordStylistRuntime(runtime: AgUiAssistantRuntime): void {
  latestRuntime = runtime;
}

export function lastStylistRuntime(): AgUiAssistantRuntime | null {
  return latestRuntime;
}

export function recordStylistRevisionGate(arm: (() => number) | undefined): void {
  latestArmRevisionGate = arm ?? null;
}

/**
 * Arms the live page's revision gate, as a real newer transition would. The
 * stale-reload fence tests hold a superseded reload's history read, arm this,
 * then release it and prove the old read cannot adopt over the newer owner.
 */
export function armStylistRevisionGate(): number {
  if (latestArmRevisionGate === null) throw new Error('No live Stylist revision gate');
  return latestArmRevisionGate();
}
