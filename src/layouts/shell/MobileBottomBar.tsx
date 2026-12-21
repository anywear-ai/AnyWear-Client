import { House, Plus, Settings, Shirt, SquareUserRound, type LucideIcon } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';

import { cn } from '@/lib/utils';
import { isNavigationBlocked } from '@/mobile/navigationGuard';
import { normalizePathname } from '@/mobile/pathname';
import { activeShellRoot, SHELL_ROOTS } from './shellRoutes';

interface RootIcon {
  Icon: LucideIcon;
  /** The selected glyph cue: filled same symbol, or heavier stroke where a fill would erase the form. */
  selected: { fill?: 'currentColor' | 'none'; strokeWidth?: number };
}

/**
 * Final mappings: Fitting Room is `SquareUserRound` (heavier stroke 2.75, never
 * a solid fill — a fill erases the user cut-out); centre Add is the plain
 * `Plus`. Dashboard uses the open-door-bearing `House` with a heavier stroke
 * only (a solid fill merges its door); Wardrobe keeps its filled selected form;
 * Settings stays heavier-stroke only. These are phone-bar mappings: the desktop
 * Sidebar keeps its own icons, including `LayoutDashboard`.
 */
const ROOT_ICONS: Record<string, RootIcon> = {
  '/dashboard': { Icon: House, selected: { strokeWidth: 2.75, fill: 'none' } },
  '/wardrobe': { Icon: Shirt, selected: { fill: 'currentColor' } },
  '/fitting-room': { Icon: SquareUserRound, selected: { strokeWidth: 2.75, fill: 'none' } },
  '/settings': { Icon: Settings, selected: { strokeWidth: 2.75, fill: 'none' } },
};

/**
 * Option B: one continuous boundaryless, backgroundless bar. There are no
 * separators, borders, shadows, per-cell fills, pills, tiles, badges or a
 * square behind Add. Each of the five cells is a real, disjoint full-cell
 * layout target (>=44×44); the only persistent cue is the selected root's icon
 * and its stronger foreground. Press/tap feedback is transient `:active` only.
 */
const CELL_CLASSES =
  'anywear-bar-cell inline-flex h-16 w-full min-w-0 items-center justify-center rounded-none border-0 bg-transparent p-0 text-muted-foreground outline-none transition-[opacity,color] duration-100 select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:opacity-60 motion-reduce:transition-none motion-reduce:active:opacity-100';

export default function MobileBottomBar() {
  const { pathname: rawPathname } = useLocation();
  const pathname = normalizePathname(rawPathname);
  const pathnameKey = pathname.toLowerCase();
  const navigate = useNavigate();
  const active = activeShellRoot(pathname);

  const rootLink = (root: (typeof SHELL_ROOTS)[number]) => {
    const mapping = ROOT_ICONS[root.to]!;
    const Icon = mapping.Icon;
    const isCurrent = active?.to === root.to;
    const exactly = pathnameKey === root.to || (root.to === '/dashboard' && pathnameKey === '/');
    return (
      <Link
        key={root.to}
        to={root.to}
        aria-label={root.label}
        aria-current={isCurrent ? (exactly ? 'page' : 'location') : undefined}
        onClick={(event) => {
          if (isNavigationBlocked()) {
            event.preventDefault();
            return;
          }
          // A cued root (exact or descendant) is a strict no-op: no push,
          // replace, pop, history entry, slide or scroll/focus reset.
          if (isCurrent) event.preventDefault();
        }}
        className={cn(CELL_CLASSES, isCurrent && 'text-foreground')}
      >
        <Icon
          aria-hidden="true"
          className="size-5 shrink-0"
          fill={isCurrent ? mapping.selected.fill : 'none'}
          strokeWidth={isCurrent ? mapping.selected.strokeWidth : 2}
        />
      </Link>
    );
  };

  const roots = {
    dashboard: SHELL_ROOTS.find((root) => root.to === '/dashboard')!,
    wardrobe: SHELL_ROOTS.find((root) => root.to === '/wardrobe')!,
    fittingRoom: SHELL_ROOTS.find((root) => root.to === '/fitting-room')!,
    settings: SHELL_ROOTS.find((root) => root.to === '/settings')!,
  };

  const onAdd = () => {
    if (isNavigationBlocked()) return;
    navigate('/wardrobe/add-photo');
  };

  return (
    <nav aria-label="Mobile navigation" className="shrink-0">
      <div className="grid w-full grid-cols-5">
        {rootLink(roots.dashboard)}
        {rootLink(roots.wardrobe)}
        <button
          type="button"
          aria-label="Add wardrobe photo"
          onClick={onAdd}
          className={cn(CELL_CLASSES, 'font-normal')}
        >
          <Plus aria-hidden="true" className="size-5 shrink-0" fill="none" strokeWidth={2} />
        </button>
        {rootLink(roots.fittingRoom)}
        {rootLink(roots.settings)}
      </div>
    </nav>
  );
}
