import { Shirt } from 'lucide-react';
import { cn } from '@/lib/utils';

interface OutfitCoverPlaceholderProps {
  /** The caption the cover states under the graphic, e.g. `No look yet`. */
  caption?: string | null;
  /**
   * Caption-free compact tile for the Edit Outfit Look section. The adjacent
   * status copy carries the meaning; the icon stays decorative.
   */
  compact?: boolean;
  className?: string;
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
export default function OutfitCoverPlaceholder({
  caption,
  compact = false,
  className,
}: OutfitCoverPlaceholderProps) {
  return (
    <div
      data-testid="outfit-cover-placeholder"
      data-variant={compact ? 'compact' : 'default'}
      className={cn(
        'flex h-full w-full min-w-0 items-center justify-center gap-1 text-center text-muted-foreground',
        compact ? 'p-1' : 'flex-col px-2 text-sm',
        className,
      )}
    >
      <Shirt aria-hidden="true" className={compact ? 'size-6' : 'size-10'} />
      {caption ? <span className="min-w-0 break-words">{caption}</span> : null}
    </div>
  );
}
