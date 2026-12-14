import { NavLink, useLocation } from 'react-router-dom';

import { buttonVariants } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';

import ChatEntry from './ChatEntry';
import { topRowState } from './shellRoutes';

/**
 * The row above the routed content: the official `SidebarTrigger` (the mobile
 * `Sheet` opener), the current destination or section links, and `Ask Stylist`.
 */
export default function ShellTopRow() {
  const { pathname } = useLocation();
  const state = topRowState(pathname);

  return (
    <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b bg-background px-4">
      <SidebarTrigger />
      <div className="flex h-4 items-center">
        <Separator orientation="vertical" />
      </div>
      {state.kind === 'tabs' ? (
        <nav
          aria-label="Section navigation"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        >
          {state.tabs.map((tab) => (
            <NavLink
              key={tab.to}
              to={tab.to}
              className={cn(buttonVariants({
                variant: pathname === tab.to ? 'secondary' : 'ghost',
                size: 'sm',
              }))}
            >
              {tab.label}
            </NavLink>
          ))}
        </nav>
      ) : (
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{state.label}</span>
      )}
      <ChatEntry />
    </header>
  );
}
