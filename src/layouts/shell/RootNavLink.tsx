import { NavLink, useLocation } from 'react-router-dom';

import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { ShellRoot } from './shellRoutes';

export type RootNavVariant = 'column' | 'slot';

interface RootNavLinkProps extends ShellRoot {
  /** `column` is the left column at `sm` and above; `slot` is the bottom bar below it. */
  variant: RootNavVariant;
}

const COLUMN_BASE =
  'flex h-11 items-center gap-2 whitespace-nowrap rounded-md px-3 text-sm font-medium';
const COLUMN_ACTIVE = 'bg-accent font-semibold text-primary';
const COLUMN_IDLE = 'text-muted-foreground hover:bg-muted hover:text-foreground';
const COLUMN_FOCUS =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';

// The horizontal padding is 1px rather than 2px because the 12px `Fitting Room`
// label needs 74.3px: at 390px the slot's content box must clear that (it is
// 76px here) while at 320px it must stay narrower (62px) so the label wraps.
const SLOT_BASE =
  'flex h-auto min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-px border-0 px-px py-2 text-center text-xs leading-4 whitespace-normal';
const SLOT_ACTIVE = 'font-semibold text-primary';
const SLOT_IDLE = 'font-normal text-muted-foreground';
// Inset: a 64px slot would clip an offset ring.
const SLOT_FOCUS =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset';

/**
 * One root destination in either presentation.
 *
 * `NavLink` without `end` treats a descendant path as active, which is exactly
 * the subtree match the tint needs, and `/dashboard` passes `end` because it has
 * no children. React Router only applies the supplied `aria-current` while the
 * link is active, so passing `"page"` on an exact match and `"true"` otherwise
 * yields the two-level marker the design records: one `page` per level, `true`
 * on the root that contains the open second level, and no attribute elsewhere.
 */
export default function RootNavLink({ to, label, icon, end, variant }: RootNavLinkProps) {
  const { pathname } = useLocation();
  const base = variant === 'column' ? COLUMN_BASE : SLOT_BASE;
  const active = variant === 'column' ? COLUMN_ACTIVE : SLOT_ACTIVE;
  const idle = variant === 'column' ? COLUMN_IDLE : SLOT_IDLE;
  const focus = variant === 'column' ? COLUMN_FOCUS : SLOT_FOCUS;

  return (
    <NavLink
      to={to}
      end={end}
      aria-current={pathname === to ? 'page' : 'true'}
      className={({ isActive }) => cn(buttonVariants({ variant: 'ghost' }), base, isActive ? active : idle, focus)}
    >
      {icon === undefined ? null : (
        <svg
          aria-hidden="true"
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth={1.5}
          stroke="currentColor"
          className="size-5 shrink-0"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d={icon} />
        </svg>
      )}
      <span className={variant === 'slot' ? 'max-w-full text-center' : undefined}>{label}</span>
    </NavLink>
  );
}
