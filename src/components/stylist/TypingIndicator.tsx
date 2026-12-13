/**
 * The three-dot "the stylist is working" indicator.
 *
 * Decorative: the typing state is already carried by the run state and by the
 * live region on the assistant card, so the dots are hidden from assistive
 * technology and only the sentence below is exposed.
 */
export default function TypingIndicator() {
  return (
    <div className="flex items-center gap-1 px-4 py-2" aria-hidden="true">
      <span className="h-2 w-2 animate-bounce rounded-full bg-muted-foreground [animation-delay:-0.3s]" />
      <span className="h-2 w-2 animate-bounce rounded-full bg-muted-foreground [animation-delay:-0.15s]" />
      <span className="h-2 w-2 animate-bounce rounded-full bg-muted-foreground" />
    </div>
  );
}
