import { Dialog as DialogPrimitive } from '@base-ui/react/dialog';
import { XIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { DialogClose, DialogOverlay, DialogPortal } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

type MutedDialogContentProps = DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean;
};

export default function MutedDialogContent({
  className,
  children,
  showCloseButton = true,
  ...props
}: MutedDialogContentProps) {
  return (
    <DialogPortal>
      <DialogOverlay className="bg-muted/75" />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        className={cn(
          'fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl bg-popover p-4 text-sm text-popover-foreground ring-1 ring-foreground/10 duration-100 outline-none sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95',
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton ? (
          <DialogClose
            render={(
              <Button
                variant="ghost"
                className="absolute top-2 right-2 focus-visible:ring-2 focus-visible:ring-ring"
                size="icon-sm"
              />
            )}
          >
            <XIcon aria-hidden="true" />
            <span className="sr-only">Close</span>
          </DialogClose>
        ) : null}
      </DialogPrimitive.Popup>
    </DialogPortal>
  );
}
