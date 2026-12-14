import React from 'react';

import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';

interface FittingRoomErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

export default class FittingRoomErrorBoundary extends React.Component<
  { children: React.ReactNode },
  FittingRoomErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): FittingRoomErrorBoundaryState {
    return { hasError: true, error };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-[60vh] items-center justify-center">
          <div className="w-full max-w-md">
            <Card>
            <CardHeader>
              <CardTitle>Something went wrong</CardTitle>
              <CardDescription>
                {this.state.error?.message || 'An unexpected error occurred.'}
              </CardDescription>
            </CardHeader>
            <CardContent />
            <CardFooter>
              <Button onClick={() => window.location.reload()}>Try Again</Button>
            </CardFooter>
            </Card>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
