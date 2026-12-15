import { NavLink, useLocation } from 'react-router-dom';

import { buttonVariants } from '@/mobile/touchButtonVariants';
import { Separator } from '@/components/ui/separator';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';
import { useAppMode } from '@/mobile/widthPolicy';

import ChatEntry from './ChatEntry';
import { topRowState } from './shellRoutes';

/**
 * The row above the routed content: the official `SidebarTrigger` (the mobile
 * `Sheet` opener), the current destination or section links, and `Ask Stylist`.
 */
export default function ShellTopRow() {
  const { pathname } = useLocation();
  const state = topRowState(pathname);
  const appMode = useAppMode();
  const isPhone = appMode === 'phone';

  return (
    <header
      className={cn(
        'flex h-12 shrink-0 items-center gap-2 border-b bg-background px-4',
        isPhone ? 'static h-auto min-h-12 py-1' : 'sticky top-0 z-10',
      )}
    >
      {isPhone ? null : (
        <>
          <SidebarTrigger />
          <div className="flex h-4 items-center">
            <Separator orientation="vertical" />
          </div>
        </>
      )}
      {state.kind === 'tabs' ? (
        <nav
          aria-label="Section navigation"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        >
          {state.tabs.map((tab) => (
            <NavLink
              key={tab.to}
              to={tab.to}
              replace={isPhone}
              className={cn(buttonVariants({
                variant: pathname === tab.to ? 'secondary' : 'ghost',
                size: 'sm',
              }), isPhone ? 'min-h-11 min-w-11 px-3' : undefined)}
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
