import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { useAuthStore } from './store/authStore';
import { releaseImageSession } from './lib/imageCache';
import { useClientVersionRefusalStore } from './store/clientVersionRefusalStore';
import { useChatCapabilityStore } from './store/chatCapabilityStore';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './lib/queryClient';
import { Hub } from 'aws-amplify/utils';
import FullPageLoading from './components/FullPageLoading';
import UpdateRequiredScreen from './components/UpdateRequiredScreen';
import AuthGate from './components/AuthGate';
import AuthLayout from './layouts/AuthLayout';
import MainLayout from './layouts/MainLayout';

const RegisterPage = lazy(() => import('./pages/auth/RegisterPage'));
const VerifyEmailPage = lazy(() => import('./pages/auth/VerifyEmailPage'));
const LoginPage = lazy(() => import('./pages/auth/LoginPage'));
const WardrobePage = lazy(() => import('./pages/wardrobe/WardrobePage'));
const AddPhotoPage = lazy(() => import('./pages/wardrobe/AddPhotoPage'));
const ItemDetailsPage = lazy(() => import('./pages/wardrobe/ItemDetailsPage'));
const OutfitPage = lazy(() => import('./pages/wardrobe/OutfitPage'));
const FittingRoomPage = lazy(() => import('./pages/fitting-room/FittingRoomPage'));
const DashboardPage = lazy(() => import('./pages/dashboard/DashboardPage'));
const SettingsHubPage = lazy(() => import('./pages/settings/SettingsHubPage'));
const AccountInformationPage = lazy(() => import('./pages/settings/AccountInformationPage'));
const LocationSettingsPage = lazy(() => import('./pages/settings/LocationSettingsPage'));
const DeviceSettingsPage = lazy(() => import('./pages/settings/DeviceSettingsPage'));
const StylistPage = lazy(() => import('./pages/stylist/StylistPage'));

/**
 * The authentication decision only. The profile read no longer gates the shell:
 * `ProfileSyncStatus` inside `MainLayout` owns its pending and failed states, and
 * the routed page renders beside them. A 401 is still terminal: the Axios
 * interceptor clears the session and sends the browser to `/login`.
 */
function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return <>{children}</>;
}

// Global listener for Amplify Hub authentication events
export function AuthListener() {
  const clearLocalAuth = useAuthStore((state) => state.clearLocalAuth);

  useEffect(() => {
    const unsubscribe = Hub.listen('auth', ({ payload }) => {
      if (payload.event === 'signedOut' || payload.event === 'tokenRefresh_failure') {
        clearLocalAuth();
        // Issue 366 - the cache holds object URLs for the images of the account
        // that just ended. They are revoked so no surface keeps painting them.
        releaseImageSession();
      }
    });

    return () => unsubscribe();
  }, [clearLocalAuth]);

  return null;
}

function App() {
  // One selector: the latch flips once, from absent to present, and stays set
  // for the life of the document. Everything below the provider — the auth
  // listener, the gate, the router, every screen and every retry they own — is
  // replaced by the one screen rather than patched.
  const clientVersionRefused = useClientVersionRefusalStore((state) => state.refusal !== null);
  // Only the Agent's serving `conversations: {version: 1, enabled: true}`
  // capability replaces the delivered `/stylist` route with the summoned
  // layer. Absent/false keeps the delivered single-thread route and link.
  const conversationsEnabled = useChatCapabilityStore((state) => state.conversationsEnabled);
  const capabilityLoaded = useChatCapabilityStore((state) => state.loaded);

  return (
    <QueryClientProvider client={queryClient}>
      {clientVersionRefused ? (
        <UpdateRequiredScreen />
      ) : (
        <>
          <AuthListener />
          <AuthGate>
            <Router>
              <Suspense fallback={<FullPageLoading />}>
                <Routes>
                {/* Auth Routes */}
                <Route element={<AuthLayout />}>
                  <Route path="/register" element={<RegisterPage />} />
                  <Route path="/verify" element={<VerifyEmailPage />} />
                  <Route path="/login" element={<LoginPage />} />
                </Route>

                {/* Protected Routes */}
                <Route
                  element={
                    <ProtectedRoute>
                      <MainLayout />
                    </ProtectedRoute>
                  }
                >
                  <Route path="/" element={<Navigate to="/dashboard" replace />} />
                  <Route path="/dashboard" element={<DashboardPage />} />
                  <Route path="/wardrobe" element={<WardrobePage />} />
                  {/* Phone-only full pages: centre Add / Wardrobe Add Item push the
                      capture page; phone cards push these two detail routes. The
                      desktop Dialog entry points keep their local-state behavior. */}
                  <Route path="/wardrobe/add-photo" element={<AddPhotoPage />} />
                  <Route path="/wardrobe/items/:itemId" element={<ItemDetailsPage />} />
                  <Route path="/wardrobe/outfits/:outfitId" element={<OutfitPage />} />
                  <Route path="/fitting-room" element={<FittingRoomPage />} />
                  <Route path="/fitting-room/wizard/2/add-from-outfit" element={<FittingRoomPage />} />
                  <Route path="/fitting-room/wizard/:step" element={<FittingRoomPage />} />
                  {/* Issue 27 — `/settings` is the hub; the content it used to hold
                      is reachable at its own route. `Location` and `Device` are the
                      two panels that moved, and `Account information` is the new page. */}
                  <Route path="/settings" element={<SettingsHubPage />} />
                  <Route path="/settings/account" element={<AccountInformationPage />} />
                  <Route path="/settings/location" element={<LocationSettingsPage />} />
                  <Route path="/settings/device" element={<DeviceSettingsPage />} />
                  {/* The chat surface is a protected destination of its own: it
                      sits under no root's path, and the top row's entry is its
                      chrome. */}
                  <Route
                    path="/stylist"
                    element={!capabilityLoaded
                      ? <FullPageLoading />
                      : conversationsEnabled
                        ? <Navigate to="/dashboard" replace />
                        : <StylistPage />}
                  />
                </Route>
                </Routes>
              </Suspense>
            </Router>
          </AuthGate>
        </>
      )}
    </QueryClientProvider>
  );
}

export default App;
