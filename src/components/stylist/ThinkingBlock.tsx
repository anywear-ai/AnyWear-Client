import type { ReasoningMessagePartProps } from '@assistant-ui/react';

// The reasoning block, rendered from the assistant-ui reasoning part.
//
// The part exists whether or not it is rendered: `useAgUiRuntime` is created with
// `showThinking: false` when the `chatStore` preference is off, so the surface
// hides reasoning rather than filtering it out of a transcript it built itself.

/**
 * One stretch of the agent's reasoning.
 *
 * It streams open, then collapses to a summary once the part completes; the
 * header states which of the two it is, so the block's meaning never depends on
 * a colour or an icon.
 */
export default function ThinkingBlock({ text, status }: ReasoningMessagePartProps) {
  const streaming = status?.type === 'running';
  const label = streaming ? '🤔 Thinking...' : '💭 Reasoning';

  return (
    <details open={streaming} className="my-2 rounded-lg bg-gray-50 p-3">
      <summary className="cursor-pointer text-xs font-medium text-gray-600">
        {label}
        {streaming ? (
          <span
            aria-hidden="true"
            data-reasoning-spinner="true"
            className="ml-2 inline-block h-3 w-3 animate-spin rounded-full border-2 border-gray-400/40 border-t-gray-600 align-middle"
          />
        ) : null}
      </summary>
      <pre className="mt-2 overflow-x-auto whitespace-pre-wrap font-mono text-sm text-gray-500">{text}</pre>
    </details>
  );
}
