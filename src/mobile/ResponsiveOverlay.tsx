import { useId, useState, type ReactNode, type RefObject } from 'react';
import { XIcon } from 'lucide-react';

import { Button } from '@/mobile/TouchButton';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer';
import { cn } from '@/lib/utils';

import { useControlledOverlayRegistration } from './useControlledOverlayRegistration';
import { useAppMode } from './widthPolicy';

export interface OverlayProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** Extra width/max-width classes for the popup; geometry below stays pinned. */
  className?: string;
  bodyClassName?: string;
  showCloseButton?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
  titleClassName?: string;
}

interface InternalOverlayProps extends OverlayProps {
  presentation: 'dialog' | 'drawer';
  dialogMaxWidth?: string;
}

function DialogOverlay({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  className,
  bodyClassName,
  showCloseButton = true,
  initialFocus,
  titleClassName,
  dialogMaxWidth = 'sm:max-w-lg',
}: InternalOverlayProps) {
  const id = useId();
  const elementRef = useControlledOverlayRegistration(open, id, onOpenChange);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={elementRef as React.Ref<HTMLDivElement>}
        showCloseButton={showCloseButton}
        initialFocus={initialFocus}
        className={cn(
          'flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0',
          dialogMaxWidth,
          className,
        )}
      >
        <DialogHeader className="shrink-0 gap-1.5 border-b px-4 py-3 pr-12 text-left">
          <DialogTitle className={titleClassName}>{title}</DialogTitle>
          {description === undefined || description === null ? null : (
            <DialogDescription>{description}</DialogDescription>
          )}
        </DialogHeader>
        <div
          data-app-overlay-body=""
          className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4', bodyClassName)}
        >
          {children}
        </div>
        {footer === undefined || footer === null ? null : (
          <DialogFooter className="mx-0 mb-0 flex shrink-0 flex-wrap gap-2 rounded-b-xl border-t p-4 sm:flex-row sm:justify-end [&_button]:[@media(any-pointer:coarse)]:min-h-11 [&_button]:[@media(any-pointer:coarse)]:min-w-11">
            {footer}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

function DrawerOverlay({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  className,
  bodyClassName,
  showCloseButton = true,
  titleClassName,
}: InternalOverlayProps) {
  const id = useId();
  const elementRef = useControlledOverlayRegistration(open, id, onOpenChange);

  return (
    <Drawer open={open} onOpenChange={onOpenChange} swipeDirection="down">
      <DrawerContent
        ref={elementRef as React.Ref<HTMLDivElement>}
        className={cn(
          'h-[calc(100dvh-0.5rem)] max-h-[calc(100dvh-0.5rem)]',
          className,
        )}
      >
        <DrawerHeader className="shrink-0 gap-1.5 border-b px-4 pt-4 pb-3 text-left">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <DrawerTitle className={titleClassName}>{title}</DrawerTitle>
              {description === undefined || description === null ? null : (
                <DrawerDescription>{description}</DrawerDescription>
              )}
            </div>
            {showCloseButton ? (
              <DrawerClose
                render={(
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Close"
                    className="[@media(any-pointer:coarse)]:min-h-11 [@media(any-pointer:coarse)]:min-w-11 shrink-0"
                  />
                )}
              >
                <XIcon aria-hidden="true" />
              </DrawerClose>
            ) : null}
          </div>
        </DrawerHeader>
        <div
          data-app-overlay-body=""
          className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4', bodyClassName)}
        >
          {children}
        </div>
        {footer === undefined || footer === null ? null : (
          <DrawerFooter className="mt-0 flex shrink-0 flex-col-reverse gap-2 border-t p-4 [&_button]:min-h-11 [&_button]:min-w-11">
            {footer}
          </DrawerFooter>
        )}
      </DrawerContent>
    </Drawer>
  );
}

/**
 * Adaptive app-owned overlay. It latches Drawer vs Dialog for the duration of
 * one open cycle so a resize cannot remount and lose a draft, files, or focus.
 */
export function ResponsiveOverlay(props: OverlayProps) {
  const appMode = useAppMode();
  if (!props.open) {
    return <DialogOverlay {...props} presentation="dialog" />;
  }
  return (
    <OpenCycleOverlay
      {...props}
      initialPresentation={appMode === 'phone' ? 'drawer' : 'dialog'}
    />
  );
}

function OpenCycleOverlay({
  initialPresentation,
  ...props
}: OverlayProps & { initialPresentation: 'drawer' | 'dialog' }) {
  // The choice is made when this mounted open cycle begins and never changes
  // on a resize; closing unmounts the cycle, so the next open chooses afresh.
  const [presentation] = useState(initialPresentation);
  return presentation === 'drawer'
    ? <DrawerOverlay {...props} presentation="drawer" />
    : <DialogOverlay {...props} presentation="dialog" />;
}

/** Official Dialog at both widths with bounded phone geometry and one scroller. */
export function AppDialog(props: OverlayProps & { maxWidthClassName?: string }) {
  return (
    <DialogOverlay
      {...props}
      presentation="dialog"
      dialogMaxWidth={props.maxWidthClassName ?? 'sm:max-w-lg'}
    />
  );
}
