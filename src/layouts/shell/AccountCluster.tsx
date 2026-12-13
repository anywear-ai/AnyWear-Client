import { Button } from '@/components/ui/button';
import { NavLink } from 'react-router-dom';

import { useAuthStore } from '../../store/authStore';

/**
 * The signed-in account controls at the foot of the left column.
 *
 * This is the only caller of the store's `logout()`, so the sign-out failure
 * sentence, the in-flight label and the catch all live here beside the controls
 * that produce them. The two accessible names stay as shipped — `Account
 * settings` and `Logout` — because cross-repository scenarios locate them by
 * name.
 */
export default function AccountCluster() {
  const logout = useAuthStore((state) => state.logout);
  const isSigningOut = useAuthStore((state) => state.isSigningOut);
  const logoutError = useAuthStore((state) => state.logoutError);

  const handleLogout = async () => {
    try {
      await logout();
    } catch {
      // logout() already destroyed the local session and recorded the failure in the store,
      // which this cluster renders below; catching here only keeps the rejection from going unhandled.
    }
  };

  return (
    <div className="mt-auto shrink-0 space-y-2 border-t border-border p-3">
      {logoutError ? (
        <p role="alert" className="text-sm text-destructive">
          Sign-out failed: {logoutError}. Your session was cleared on this device.
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        {/* Its accessible name is `Account settings`, distinct from the root
            navigation link already named `Settings`, so the two controls never
            answer to the same name. */}
        <NavLink
          to="/settings"
          aria-label="Account settings"
          className={({ isActive }) => `inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${isActive ? 'bg-accent text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2`}
        >
          <svg
            aria-hidden="true"
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={1.5}
            stroke="currentColor"
            className="h-5 w-5"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.325.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 011.37.49l1.296 2.247a1.125 1.125 0 01-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a7.723 7.723 0 010 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 01-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.47 6.47 0 01-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 01-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 01-1.369-.49l-1.297-2.247a1.125 1.125 0 01.26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.932 6.932 0 010-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 01-.26-1.43l1.297-2.247a1.125 1.125 0 011.37-.491l1.216.456c.356.133.751.072 1.077-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.28z" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
        </NavLink>
        <Button
          type="button"
          onClick={() => { void handleLogout(); }}
          disabled={isSigningOut}
          className="inline-flex h-11 flex-1 items-center justify-center rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isSigningOut ? 'Signing out...' : 'Logout'}
        </Button>
      </div>
    </div>
  );
}
