/**
 * What the surface shows before the first turn.
 *
 * The examples are buttons rather than decoration: a person who does not know
 * what the stylist can do can send one in a single tap.
 */

const EXAMPLE_PROMPTS = [
  'What should I wear for a date night?',
  'Find me a casual weekend outfit',
  'I need something warm for a rainy day',
];

interface EmptyStateProps {
  onPick: (text: string) => void;
  disabled?: boolean;
}

export default function EmptyState({ onPick, disabled = false }: EmptyStateProps) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-4 py-10 text-center">
      <p className="text-base text-gray-700">Ask your AI stylist for an outfit...</p>
      <ul className="flex flex-wrap justify-center gap-2">
        {EXAMPLE_PROMPTS.map((prompt) => (
          <li key={prompt}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onPick(prompt)}
              className="min-h-11 rounded-full border border-gray-200 bg-white px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {prompt}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
