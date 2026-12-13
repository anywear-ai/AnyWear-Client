import { useEffect } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { buttonVariants } from '@/components/ui/button';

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
      className={({ isActive }) => buttonVariants({
        variant: 'outline',
        className: `h-11 shrink-0 gap-2 rounded-lg border-border ${isActive ? 'bg-accent' : 'bg-background'} px-3 text-primary hover:bg-accent focus-visible:ring-2 focus-visible:ring-offset-2`,
      })}
    >
      {/* An outline speech bubble with its tail at the lower left and a small
          plus inside the bubble, at the same stroke weight as the Fitting Room
          icon. The visible `Ask Stylist` label is the accessible name. */}
      <svg
        aria-hidden="true"
        xmlns="http://www.w3.org/2000/svg"
        fill="none"
        viewBox="0 0 24 24"
        strokeWidth={1.5}
        stroke="currentColor"
        className="h-5 w-5 shrink-0"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M8.25 16.5H5.25A2.25 2.25 0 013 14.25v-7.5A2.25 2.25 0 015.25 4.5h13.5a2.25 2.25 0 012.25 2.25v7.5a2.25 2.25 0 01-2.25 2.25H9l-2.25 3.75V16.5H8.25z"
        />
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 8.25v4.5M9.75 10.5h4.5" />
      </svg>
      <span>Ask Stylist</span>
    </NavLink>
  );
}
