import { ChevronRight } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useAuthStore } from '../../store/authStore';
import { SETTINGS_HUB_ENTRIES } from './hubRegistry';

/**
 * The Settings Hub: the ordered registry, rendered. Only a `live` route entry
 * becomes a link and only the `live` action entry becomes a button; a reserved
 * row is plain text, so the hub never offers a destination that does not exist.
 */
export default function SettingsHubPage() {
  const navigate = useNavigate();
  const logout = useAuthStore((state) => state.logout);
  const isSigningOut = useAuthStore((state) => state.isSigningOut);
  const logoutError = useAuthStore((state) => state.logoutError);

  async function handleLogout() {
    try {
      await logout();
    } catch {
      // logout() already destroyed the local session and recorded the failure in the store,
      // which this page renders; catching here only keeps the rejection from being unhandled.
    }
    navigate('/login', { replace: true });
  }

  return (
    <div className="mx-auto max-w-lg space-y-8">
      <div>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">Settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">Choose what to review or change.</p>
      </div>

      {logoutError ? (
        <Alert variant="destructive">
          <AlertDescription>
            Sign-out failed: {logoutError}. Your session was cleared on this device.
          </AlertDescription>
        </Alert>
      ) : null}

      <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-background shadow">
        {SETTINGS_HUB_ENTRIES.map((entry) => (
          <li key={entry.id}>
            {entry.status === 'reserved' ? (
              <div className="flex items-start justify-between gap-3 p-5">
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-muted-foreground">{entry.title}</span>
                  <span className="mt-0.5 block text-sm text-muted-foreground">{entry.description}</span>
                </span>
              </div>
            ) : entry.kind === 'route' ? (
              <Link
                to={entry.to}
                className={cn(
                  buttonVariants({ variant: 'ghost' }),
                  'h-auto w-full justify-between p-5 text-left whitespace-normal',
                )}
              >
                <span className="min-w-0">
                  <span className="block text-sm font-semibold">{entry.title}</span>
                  <span className="mt-0.5 block text-sm text-muted-foreground">{entry.description}</span>
                </span>
                <ChevronRight aria-hidden="true" />
              </Link>
            ) : (
              <Button
                type="button"
                variant="ghost"
                onClick={() => { void handleLogout(); }}
                disabled={isSigningOut}
                className="h-auto w-full justify-start p-5 text-left whitespace-normal"
              >
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-foreground">
                    {isSigningOut ? 'Signing out...' : entry.title}
                  </span>
                  <span className="mt-0.5 block text-sm text-muted-foreground">{entry.description}</span>
                </span>
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
