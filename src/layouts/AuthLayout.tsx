import { Suspense, useEffect, useRef } from 'react';
import { Outlet, useLocation, useNavigationType } from 'react-router-dom';
import RouteErrorBoundary from '../components/RouteErrorBoundary';
import RouteLoading from '../components/RouteLoading';
import { routeDestinationName } from '../lib/routeDestination';
import { useAppMode } from '../mobile/widthPolicy';

export default function AuthLayout() {
  const location = useLocation();
  const navigationType = useNavigationType();
  const isPhone = useAppMode() === 'phone';
  const transitionRef = useRef<HTMLDivElement>(null);
  const seenKey = useRef(location.key);

  // Auth pages keep the directional enter/return transitions and stay outside
  // the signed-in phone shell: no bar, no Back, no Android coordinator.
  useEffect(() => {
    if (seenKey.current === location.key) return undefined;
    seenKey.current = location.key;
    const element = transitionRef.current;
    if (element === null) return undefined;
    element.classList.remove('anywear-screen-forward', 'anywear-screen-back');
    // The auth directional transition is a phone interaction style rule;
    // desktop auth rendering and navigation stay unchanged.
    if (!isPhone) return undefined;
    const kind = navigationType === 'PUSH' ? 'forward' : navigationType === 'POP' ? 'back' : null;
    if (kind === null) return undefined;
    void element.offsetWidth;
    element.classList.add(kind === 'forward' ? 'anywear-screen-forward' : 'anywear-screen-back');
    const clear = () => {
      element.classList.remove('anywear-screen-forward', 'anywear-screen-back');
    };
    element.addEventListener('animationend', clear, { once: true });
    return () => {
      element.removeEventListener('animationend', clear);
      clear();
    };
  }, [location.key, navigationType, isPhone]);

  return (
    <main className="flex min-h-svh flex-col items-center justify-start gap-6 bg-muted p-6 md:justify-center md:p-10">
      <div ref={transitionRef} className="flex w-full max-w-sm flex-col gap-2">
        <p className="text-center text-lg font-semibold">AnyWear</p>
        <RouteErrorBoundary key={location.pathname}>
          <Suspense
            key={location.pathname}
            fallback={<RouteLoading destination={routeDestinationName(location.pathname)} />}
          >
            <Outlet />
          </Suspense>
        </RouteErrorBoundary>
      </div>
    </main>
  );
}
