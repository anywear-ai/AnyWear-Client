import React from 'react';
import { Link } from 'react-router-dom';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/mobile/TouchButton';
import { buttonVariants } from '@/mobile/touchButtonVariants';

interface RouteErrorBoundaryProps {
  children: React.ReactNode;
  /** Tests inject this so the reload control can be observed without a document. */
  onReload?: () => void;
}

interface RouteErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

/**
 * The in-page failure card for a route subtree. React caches a rejected `lazy()`
 * promise, so remounting the subtree re-throws it: a document reload is the only
 * recovery that can succeed, and that is the only recovery control offered here.
 * `Back to dashboard` and `Back to wardrobe` are ordinary router links, not
 * recovery controls.
 */
export default class RouteErrorBoundary extends React.Component<
  RouteErrorBoundaryProps,
  RouteErrorBoundaryState
> {
  constructor(props: RouteErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): RouteErrorBoundaryState {
    return { hasError: true, error };
  }

  render() {
    if (this.state.hasError) {
      const reload = this.props.onReload ?? (() => window.location.reload());
      return (
        <Alert variant="destructive" role="alert">
          <AlertTitle>This page didn&apos;t load</AlertTitle>
          <AlertDescription>
            The page could not be loaded. Check your connection and reload the app.
          </AlertDescription>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" onClick={reload}>
              Reload
            </Button>
            <Link to="/dashboard" className={buttonVariants({ variant: 'link', size: 'sm' })}>
              Back to dashboard
            </Link>
            <Link to="/wardrobe" className={buttonVariants({ variant: 'link', size: 'sm' })}>
              Back to wardrobe
            </Link>
          </div>
        </Alert>
      );
    }

    return this.props.children;
  }
}
