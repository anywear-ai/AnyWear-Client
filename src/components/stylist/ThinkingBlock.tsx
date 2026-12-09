interface ThinkingBlockProps {
  text: string;
  /** Whether the reasoning is still arriving. */
  streaming: boolean;
}

/**
 * The agent's reasoning, collapsed by default.
 *
 * A `<details>` element rather than a custom accordion: the open/closed state,
 * the keyboard behaviour and the expanded state a screen reader announces are
 * the platform's, and none of them needs a second implementation here.
 */
export default function ThinkingBlock({ text, streaming }: ThinkingBlockProps) {
  return (
    <details className="my-2 rounded-lg bg-gray-50 p-3">
      <summary className="cursor-pointer text-sm font-medium text-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2">
        {streaming ? '🤔 Thinking...' : '💭 Reasoning'}
      </summary>
      <p className="mt-2 whitespace-pre-wrap font-mono text-sm text-gray-500">{text}</p>
    </details>
  );
}
