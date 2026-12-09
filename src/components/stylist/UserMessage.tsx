interface UserMessageProps {
  text: string;
}

/**
 * One user turn: a right-aligned indigo bubble, plain text only.
 *
 * The text is never interpreted: it is what the person typed, so markdown would
 * be a rendering choice they did not make.
 */
export default function UserMessage({ text }: UserMessageProps) {
  return (
    <p className="ml-auto max-w-[80%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-indigo-600 px-4 py-2 text-sm text-white">
      {text}
    </p>
  );
}
