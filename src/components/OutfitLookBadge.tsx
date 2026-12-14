interface OutfitLookBadgeProps {
  status: string | null | undefined;
}

const BADGE_STYLES: Record<string, { label: string; className: string }> = {
  Pending: { label: 'Pending', className: 'bg-accent text-primary' },
  Processing: { label: 'Processing', className: 'bg-muted text-muted-foreground' },
  Failed: { label: 'Failed', className: 'bg-destructive/15 text-destructive' },
};

/**
 * The live state of an outfit's generation, shared by the Wardrobe card and the
 * Fitting Room's try-on. Complete is expressed by the look image itself,
 * so it renders no badge; Pending, Processing and Failed stay distinguishable.
 */
export default function OutfitLookBadge({ status }: OutfitLookBadgeProps) {
  if (!status) return null;
  const badge = BADGE_STYLES[status];
  if (!badge) return null;

  return (
    <span
      data-testid={`outfit-look-badge-${badge.label.toLowerCase()}`}
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${badge.className}`}
    >
      {badge.label}
    </span>
  );
}
