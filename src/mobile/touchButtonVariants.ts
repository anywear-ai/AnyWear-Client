import { buttonVariants as officialButtonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { COARSE_TARGET } from './touch';

export function buttonVariants(...args: Parameters<typeof officialButtonVariants>) {
  return cn(officialButtonVariants(...args), COARSE_TARGET);
}
