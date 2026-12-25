import type { AgUiAssistantRuntime } from '@assistant-ui/react-ag-ui';

// Test-only observer for the live official runtime (repository inspection).
let latestRuntime: AgUiAssistantRuntime | null = null;

export function recordStylistRuntime(runtime: AgUiAssistantRuntime): void {
  latestRuntime = runtime;
}

export function lastStylistRuntime(): AgUiAssistantRuntime | null {
  return latestRuntime;
}

export function clearStylistRuntime(): void {
  latestRuntime = null;
}
