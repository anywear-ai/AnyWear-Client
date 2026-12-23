import { NavLink, useLocation } from 'react-router-dom';

import { buttonVariants } from '@/mobile/touchButtonVariants';
import { Separator } from '@/components/ui/separator';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';
import { useAppMode } from '@/mobile/widthPolicy';
import { normalizePathname } from '@/mobile/pathname';

import TopRowBack from './TopRowBack';
import { isPhonePresentation, sectionForPath, topRowState, topRowTitle } from './shellRoutes';
import { setPhoneTopRowOutlet } from '@/mobile/phoneTopRowOutlet';

/**
 * The row above the routed content.
 *
 * Desktop keeps the official `SidebarTrigger` and the section/title row exactly
 * as it was. On phone a non-root screen is `[fixed 44×44 slot] [title]`;
 * a top-level root owns no slot. The exact phone `/wardrobe` root is
 * `[TabsList outlet]`, where the page's one official TabsList is portalled
 * into the slot so the page keeps the Tabs context. There is no top-row chat
 * entry in any width or capability state; the #517 app-shell launcher is the
 * only chat entry.
 * Settings children carry the stable `Settings` title and their three route
 * links move into a separate full-width wrapped strip immediately below the
 * row — links, not tabs.
 */
export default function ShellTopRow() {
  const { pathname: rawPathname } = useLocation();
  const pathname = normalizePathname(rawPathname);
  const pathnameKey = pathname.toLowerCase();
  const state = topRowState(pathname);
  const appMode = useAppMode();
  const isPhone = isPhonePresentation(pathname, appMode);
  const section = isPhone ? sectionForPath(pathname) : undefined;
  const isWardrobeRoot = pathnameKey === '/wardrobe';

  const header = (
    <header
      data-testid="shell-top-row"
      className={cn(
        isPhone
          ? 'flex min-h-[52px] shrink-0 items-center gap-2 px-4 py-1'
          : 'sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b bg-background px-4',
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
      {isPhone && !isWardrobeRoot ? <TopRowBack /> : null}
      {!isPhone && state.kind === 'tabs' ? (
        <nav
          aria-label="Section navigation"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        >
          {state.tabs.map((tab) => (
            <NavLink
              key={tab.to}
              to={tab.to}
              className={cn(buttonVariants({
                variant: pathnameKey === tab.to ? 'secondary' : 'ghost',
                size: 'sm',
              }))}
            >
              {tab.label}
            </NavLink>
          ))}
        </nav>
      ) : isPhone && isWardrobeRoot ? (
        <div
          ref={setPhoneTopRowOutlet}
          data-testid="phone-top-row-outlet"
          className="min-w-0 flex-1"
        />
      ) : (
        <span className="min-w-0 flex-1 truncate text-left text-sm font-medium">
          {isPhone ? topRowTitle(pathname) : state.kind === 'tabs' ? '' : state.label}
        </span>
      )}
    </header>
  );

  if (!isPhone || section === undefined) return header;

  return (
    <>
      {header}
      <nav
        aria-label="Section navigation"
        className="flex w-full shrink-0 flex-wrap items-center gap-2 px-4 pb-2"
      >
        {section.tabs.map((tab) => {
          const current = pathnameKey === tab.to;
          return (
            <NavLink
              key={tab.to}
              to={tab.to}
              aria-current={current ? 'page' : undefined}
              className={cn(
                buttonVariants({
                  variant: current ? 'secondary' : 'ghost',
                  size: 'sm',
                }),
                'min-h-11 min-w-11 shrink-0 whitespace-nowrap px-3',
                current
                  && 'font-semibold underline decoration-2 underline-offset-4 aria-[current=page]:font-semibold',
              )}
            >
              {tab.label}
            </NavLink>
          );
        })}
      </nav>
    </>
  );
}
