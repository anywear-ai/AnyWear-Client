import { Shirt } from 'lucide-react';

interface OutfitCoverPlaceholderProps {
  /** The caption the cover states under the graphic, e.g. `No look yet`. */
  caption: string;
}

/**
 * Issue 313 — the bundled graphic a saved outfit with no look paints.
 *
 * It is the Client's own resource, not data: it is inlined in the bundle, makes no
 * image request, and needs no API field. A set saved from the Fitting Room's
 * `Save outfit` path has `latestGeneration` and `look` both null, which is exactly
 * the never-generated state; the placeholder is what that state looks like, and it
 * is not an error report about a generation that does not exist.
 *
 * Decorative by contract: the caption carries the meaning, so the lucide icon is
 * `aria-hidden` and never enters the accessibility tree as an image.
 */
export default function OutfitCoverPlaceholder({ caption }: OutfitCoverPlaceholderProps) {
  return (
    <div
      data-testid="outfit-cover-placeholder"
      className="flex h-full flex-col items-center justify-center gap-1 px-2 text-center text-sm text-muted-foreground"
    >
      <Shirt aria-hidden="true" className="size-10" />
      <span>{caption}</span>
    </div>
  );
}
