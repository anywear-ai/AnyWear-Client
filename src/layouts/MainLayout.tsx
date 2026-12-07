import { Suspense } from 'react';
import { Outlet, NavLink, useLocation } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';
import ProfileSyncStatus from '../components/ProfileSyncStatus';
import RouteErrorBoundary from '../components/RouteErrorBoundary';
import RouteLoading from '../components/RouteLoading';
import { routeDestinationName } from '../lib/routeDestination';
export default function MainLayout() {
  const location = useLocation();
  const logout = useAuthStore((state) => state.logout);
  const isSigningOut = useAuthStore((state) => state.isSigningOut);
  const logoutError = useAuthStore((state) => state.logoutError);
  const handleLogout = async () => {
    try {
      await logout();
    } catch {
      // logout() already destroyed the local session and recorded the failure in the store, which
      // this layout renders below; catching here only keeps the rejection from going unhandled.
    }
  };
  const navLinkClass = ({ isActive }: { isActive: boolean }) => `inline-flex items-center border-b-2 px-1 pt-1 text-sm font-medium ${isActive ? 'border-indigo-600 text-gray-900' : 'border-transparent text-gray-600 hover:border-gray-300 hover:text-gray-900'} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2`;
  const mobileLinkClass = ({ isActive }: { isActive: boolean }) => `flex flex-col items-center rounded px-2 py-1 text-xs ${isActive ? 'font-semibold text-indigo-700' : 'text-gray-600 hover:text-gray-900'} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600`;
  
  return (
    <div className="min-h-screen bg-gray-100 flex flex-col">
      <nav className="bg-white shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between h-16">
            <div className="flex">
              <div className="flex-shrink-0 flex items-center">
                <span className="text-xl font-bold">AnyWear</span>
              </div>
              <div className="hidden sm:ml-6 sm:flex sm:space-x-8">
                <NavLink
                  to="/dashboard"
                  end
                  className={navLinkClass}
                >
                  Dashboard
                </NavLink>
                <NavLink
                  to="/wardrobe"
                  className={navLinkClass}
                >
                  Wardrobe
                </NavLink>
                <NavLink
                  to="/fitting-room"
                  className={navLinkClass}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5 mr-1">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 10.5l4.72-4.72a.75.75 0 011.28.53v11.38a.75.75 0 01-1.28.53l-4.72-4.72M4.5 18.75h9a2.25 2.25 0 002.25-2.25v-9a2.25 2.25 0 00-2.25-2.25h-9A2.25 2.25 0 002.25 7.5v9a2.25 2.25 0 002.25 2.25z" />
                  </svg>
                  Fitting Room
                </NavLink>
                <NavLink
                  to="/settings"
                  className={navLinkClass}
                >
                  Settings
                </NavLink>
              </div>
            </div>
            <div className="flex items-center">
              {logoutError ? (
                <p role="alert" className="max-w-xs text-right text-sm text-red-600">
                  Sign-out failed: {logoutError}. Your session was cleared on this device.
                </p>
              ) : null}
              {/* The hub's entry. Its accessible name is `Account settings`, distinct
                  from the desktop navigation link already named `Settings`, so the two
                  controls never answer to the same name. */}
              <NavLink
                to="/settings"
                aria-label="Account settings"
                className={({ isActive }) => `ml-3 inline-flex h-9 w-9 items-center justify-center rounded-full ${isActive ? 'bg-indigo-50 text-indigo-700' : 'text-gray-500 hover:bg-gray-100 hover:text-gray-900'} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2`}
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
              <button
                type="button"
                onClick={() => { void handleLogout(); }}
                disabled={isSigningOut}
                className="ml-3 inline-flex items-center rounded-lg border border-transparent bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-indigo-600 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isSigningOut ? 'Signing out...' : 'Logout'}
              </button>
            </div>
          </div>
        </div>
      </nav>

      {/* `pb-24` below `sm` keeps the last card scrollable clear of the fixed
          bottom navigation; the desktop breakpoint keeps the original `py-6`.
          The safe-area inset itself is consumed by the Android shell
          (MainActivity), not by CSS, so this is the only bottom clearance the
          page owns. */}
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 pt-6 pb-24 sm:px-6 sm:pb-6 lg:px-8">
        <ProfileSyncStatus />
        {/* Keyed by path so a navigation mounts a boundary with no revealed
            content: the fallback can then name the destination instead of the
            transition retaining the previous page. The error boundary sits
            outside the Suspense so a rejected route module lands in it. */}
        <RouteErrorBoundary key={location.pathname}>
          <Suspense
            key={location.pathname}
            fallback={<RouteLoading destination={routeDestinationName(location.pathname)} />}
          >
            <Outlet />
          </Suspense>
        </RouteErrorBoundary>
      </main>
      
      {/* Mobile Bottom Navigation */}
      <nav aria-label="Mobile navigation" className="sm:hidden fixed bottom-0 w-full bg-white border-t border-gray-200">
        <div className="flex justify-around py-3">
          <NavLink to="/dashboard" end className={mobileLinkClass}>
            <span className="text-xs">Dashboard</span>
          </NavLink>
          <NavLink to="/wardrobe" className={mobileLinkClass}>
            <span className="text-xs">Wardrobe</span>
          </NavLink>
          <NavLink to="/fitting-room" className={mobileLinkClass}>
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 10.5l4.72-4.72a.75.75 0 011.28.53v11.38a.75.75 0 01-1.28.53l-4.72-4.72M4.5 18.75h9a2.25 2.25 0 002.25-2.25v-9a2.25 2.25 0 00-2.25-2.25h-9A2.25 2.25 0 002.25 7.5v9a2.25 2.25 0 002.25 2.25z" />
            </svg>
            <span className="text-xs">Fitting Room</span>
          </NavLink>
          <NavLink to="/settings" className={mobileLinkClass}>
            <span className="text-xs">Settings</span>
          </NavLink>
        </div>
      </nav>
    </div>
  );
}
