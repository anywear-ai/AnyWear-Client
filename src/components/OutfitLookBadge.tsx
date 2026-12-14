import { Badge } from '@/components/ui/badge';

interface OutfitLookBadgeProps {
  status: string | null | undefined;
}

const BADGE_VARIANTS: Record<string, { label: string; variant: 'secondary' | 'outline' | 'destructive' }> = {
  Pending: { label: 'Pending', variant: 'secondary' },
  Processing: { label: 'Processing', variant: 'outline' },
  Failed: { label: 'Failed', variant: 'destructive' },
};

/**
 * The live state of an outfit's generation, shared by the Wardrobe card and the
 * Fitting Room's try-on. Complete is expressed by the look image itself,
 * so it renders no badge; Pending, Processing and Failed stay distinguishable
 * through the official Badge variants only.
 */
export default function OutfitLookBadge({ status }: OutfitLookBadgeProps) {
  if (!status) return null;
  const badge = BADGE_VARIANTS[status];
  if (!badge) return null;

  return (
    <Badge
      data-testid={`outfit-look-badge-${badge.label.toLowerCase()}`}
      variant={badge.variant}
    >
      {badge.label}
    </Badge>
  );
}
