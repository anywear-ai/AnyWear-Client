import { NavLink, useLocation } from 'react-router-dom';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import ChatEntry from './ChatEntry';
import { topRowState } from './shellRoutes';

/**
 * The `h-11` row above the routed content.
 *
 * It has exactly two states, decided by `topRowState`: inside a root's second
 * level it is that level's strip, everywhere else it is the root's plain label.
 * The chat entry is a `shrink-0` sibling outside the strip, so a narrow viewport
 * scrolls the tabs inside their own container and leaves the entry in place.
 * The tabs are links to routes, not ARIA tabs: no `role="tablist"`, no roving
 * `tabindex` and no `tabpanel`.
 */
export default function ShellTopRow() {
  const { pathname } = useLocation();
  const state = topRowState(pathname);

  return (
    <div className="sticky top-0 z-10 flex h-11 items-center gap-2 border-b border-border bg-background px-4 sm:px-6 lg:px-8">
      {state.kind === 'tabs' ? (
        <nav
          aria-label="Section navigation"
          className="flex min-w-0 flex-1 items-center overflow-x-auto"
        >
          {state.tabs.map((tab) => (
            <NavLink
              key={tab.to}
              to={tab.to}
              className={({ isActive }) => cn(
                buttonVariants({ variant: 'ghost' }),
                'h-11 shrink-0 rounded-none border-0 border-b-2 px-3 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                isActive ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:border-border hover:text-foreground',
              )}
            >
              {tab.label}
            </NavLink>
          ))}
        </nav>
      ) : (
        <span className="min-w-0 flex-1 truncate px-1 text-sm font-medium text-muted-foreground">
          {state.label}
        </span>
      )}
      <ChatEntry />
    </div>
  );
}
