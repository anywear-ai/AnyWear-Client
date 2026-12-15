import { ImagePlus, LayoutDashboard, ScanLine, Settings, Shirt } from 'lucide-react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';

import { Button } from '@/mobile/TouchButton';
import { cn } from '@/lib/utils';
import {
  ADD_WARDROBE_PHOTO_STATE_KEY,
  createAddWardrobePhotoIntent,
  requestAddWardrobePhoto,
} from '@/mobile/addPhotoIntent';
import { activeShellRoot, SHELL_ROOTS } from './shellRoutes';

const ROOT_ICONS = {
  '/dashboard': LayoutDashboard,
  '/wardrobe': Shirt,
  '/fitting-room': ScanLine,
  '/settings': Settings,
} as const;

const CELL_CLASSES =
  'h-auto min-h-16 w-full min-w-0 flex-col gap-1 whitespace-normal rounded-none border-0 border-t-[3px] px-1 py-2 text-center text-[11px] leading-tight';

export default function MobileBottomBar() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const active = activeShellRoot(pathname);
  const roots = {
    dashboard: SHELL_ROOTS.find((root) => root.to === '/dashboard')!,
    wardrobe: SHELL_ROOTS.find((root) => root.to === '/wardrobe')!,
    fittingRoom: SHELL_ROOTS.find((root) => root.to === '/fitting-room')!,
    settings: SHELL_ROOTS.find((root) => root.to === '/settings')!,
  };

  const rootLink = (root: (typeof SHELL_ROOTS)[number]) => {
    const Icon = ROOT_ICONS[root.to as keyof typeof ROOT_ICONS];
    const current = active?.to === root.to;
    return (
      <NavLink
        key={root.to}
        to={root.to}
        end={root.end}
        replace
        onClick={(event) => {
          if (pathname === root.to) event.preventDefault();
        }}
        aria-current={current ? 'page' : undefined}
        className={cn(
          'inline-flex shrink-0 items-center justify-center border-transparent bg-clip-padding text-sm font-medium outline-none transition-all select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
          CELL_CLASSES,
          current
            ? 'border-t-primary bg-muted font-semibold text-foreground'
            : 'text-muted-foreground hover:bg-muted hover:text-foreground',
        )}
      >
        <Icon aria-hidden="true" className="size-5 shrink-0" />
        <span className="block w-full break-words">{root.label}</span>
      </NavLink>
    );
  };

  const onAdd = () => {
    if (pathname === '/wardrobe') {
      requestAddWardrobePhoto();
      return;
    }
    navigate('/wardrobe', {
      state: {
        [ADD_WARDROBE_PHOTO_STATE_KEY]: createAddWardrobePhotoIntent(),
      },
    });
  };

  return (
    <nav aria-label="Mobile navigation" className="shrink-0 border-t bg-background">
      <div className="grid w-full grid-cols-5">
        {rootLink(roots.dashboard)}
        {rootLink(roots.wardrobe)}
        <Button
          type="button"
          size="default"
          aria-label="Add wardrobe photo"
          onClick={onAdd}
          className={cn(
            CELL_CLASSES,
            'border-t-primary bg-primary text-primary-foreground hover:bg-primary/90',
          )}
        >
          <ImagePlus aria-hidden="true" className="size-5 shrink-0" />
          <span className="block w-full">Add</span>
        </Button>
        {rootLink(roots.fittingRoom)}
        {rootLink(roots.settings)}
      </div>
    </nav>
  );
}
