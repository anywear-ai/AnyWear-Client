import { useEffect } from 'react';
import { MessageSquarePlus } from 'lucide-react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';

import { buttonVariants } from '@/mobile/touchButtonVariants';
import { cn } from '@/lib/utils';
import { useAppMode } from '@/mobile/widthPolicy';
import { isPhoneOwnedRoute } from './shellRoutes';

/**
 * The `Ask Stylist` action at the right end of the top row.
 *
 * The published shortcut and the handler that implements it live in the same
 * file, so `aria-keyshortcuts="Control+/"` cannot drift from the behaviour. The
 * handler is mounted exactly while the protected shell is mounted: it is an
 * accelerator, never the only way in — the link itself is the entry.
 */
export default function ChatEntry() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const isPhone = useAppMode() === 'phone' || isPhoneOwnedRoute(pathname);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key !== '/' && event.code !== 'Slash') return;
      const target = event.target;
      if (target instanceof HTMLElement
        && (target.isContentEditable || target.closest('input, textarea, select') !== null)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]') !== null) return;
      event.preventDefault();
      navigate('/stylist');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navigate]);

  return (
    <NavLink
      to="/stylist"
      aria-keyshortcuts="Control+/"
      className={cn(
        buttonVariants({ variant: 'outline', size: 'sm' }),
        isPhone ? 'min-h-11 min-w-11 shrink-0 px-3' : undefined,
      )}
    >
      <MessageSquarePlus data-icon="inline-start" />
      <span>Ask Stylist</span>
    </NavLink>
  );
}
