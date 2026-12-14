import { LogOut, UserRound } from 'lucide-react';
import { NavLink } from 'react-router-dom';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/components/ui/sidebar';
import { useAuthStore } from '../../store/authStore';

/**
 * The signed-in account controls in the sidebar footer.
 *
 * This is the only caller of the store's `logout()`, so the sign-out failure
 * sentence, the in-flight label and the catch all live here beside the controls
 * that produce them. The accessible names stay as shipped — `Account settings`
 * and `Logout` — because cross-repository scenarios locate them by name.
 */
export default function AccountCluster() {
  const logout = useAuthStore((state) => state.logout);
  const isSigningOut = useAuthStore((state) => state.isSigningOut);
  const logoutError = useAuthStore((state) => state.logoutError);
  const { setOpenMobile } = useSidebar();

  const handleLogout = async () => {
    try {
      await logout();
    } catch {
      // logout() already destroyed the local session and recorded the failure in the store,
      // which this cluster renders below; catching here only keeps the rejection from going unhandled.
    }
  };

  return (
    <div className="flex flex-col gap-2">
      {logoutError ? (
        <Alert variant="destructive">
          <AlertTitle>Sign-out failed</AlertTitle>
          <AlertDescription>
            {`Sign-out failed: ${logoutError}. Your session was cleared on this device.`}
          </AlertDescription>
        </Alert>
      ) : null}
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            tooltip="Account settings"
            render={<NavLink to="/settings" aria-label="Account settings" onClick={() => setOpenMobile(false)} />}
          >
            <UserRound />
            <span>Account settings</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
      <Button
        type="button"
        variant="outline"
        onClick={() => { void handleLogout(); }}
        disabled={isSigningOut}
      >
        <LogOut data-icon="inline-start" />
        {isSigningOut ? 'Signing out...' : 'Logout'}
      </Button>
    </div>
  );
}
