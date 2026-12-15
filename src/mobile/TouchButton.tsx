import type { ComponentProps } from 'react';

import {
  Button as OfficialButton,
} from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { COARSE_TARGET } from './touch';

/**
 * App-owned wrapper around the official Button. It adds coarse-pointer hit
 * geometry at call sites while leaving the vendor component and desktop size
 * untouched.
 */
export function Button({ className, ...props }: ComponentProps<typeof OfficialButton>) {
  return <OfficialButton {...props} className={cn(COARSE_TARGET, className)} />;
}
