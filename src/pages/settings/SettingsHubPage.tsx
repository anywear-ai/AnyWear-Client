import { ChevronRight } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/mobile/TouchButton';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from '@/components/ui/item';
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

      <ul className="flex flex-col gap-2">
        {SETTINGS_HUB_ENTRIES.map((entry) => (
          <li key={entry.id}>
            {entry.status === 'reserved' ? (
              <Item variant="muted">
                <ItemContent>
                  <ItemTitle>{entry.title}</ItemTitle>
                  <ItemDescription>{entry.description}</ItemDescription>
                </ItemContent>
              </Item>
            ) : entry.kind === 'route' ? (
              <Item
                variant="outline"
                className="[@media(any-pointer:coarse)]:min-h-11 max-md:min-h-11"
                render={<Link to={entry.to} />}
              >
                <ItemContent>
                  <ItemTitle>{entry.title}</ItemTitle>
                  <ItemDescription>{entry.description}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <ChevronRight aria-hidden="true" />
                </ItemActions>
              </Item>
            ) : (
              <Item variant="outline">
                <ItemContent>
                  <ItemTitle>{entry.title}</ItemTitle>
                  <ItemDescription>{entry.description}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => { void handleLogout(); }}
                    disabled={isSigningOut}
                  >
                    {isSigningOut ? 'Signing out...' : 'Log out'}
                  </Button>
                </ItemActions>
              </Item>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
