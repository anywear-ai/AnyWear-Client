import RootNavLink from './RootNavLink';
import { SHELL_ROOTS } from './shellRoutes';

/**
 * The root navigation below `sm`: five equal slots in one row, the centre one
 * reserved for the photo plus.
 *
 * The row has no horizontal padding, so each slot is a fifth of the viewport.
 * The reserved centre is `aria-hidden` with no role, tab stop, handler or
 * accessible name, and it carries no vertical padding: it stretches to the row's
 * height instead of deciding it.
 */
export default function MobileRootNavigation() {
  const [dashboard, wardrobe, fittingRoom, settings] = SHELL_ROOTS;

  return (
    <nav
      aria-label="Mobile navigation"
      className="flex fixed inset-x-0 bottom-0 w-full border-t border-gray-200 bg-white sm:hidden"
    >
      <RootNavLink {...dashboard} variant="slot" />
      <RootNavLink {...wardrobe} variant="slot" />
      {/* The same horizontal padding as a root slot keeps this a fifth of the
          viewport; the missing vertical padding is what lets it stretch to the
          row's height instead of deciding it. */}
      <div aria-hidden="true" className="flex min-w-0 flex-1 items-center justify-center px-px">
        <span className="h-11 w-11 shrink-0 rounded-full border border-dashed border-gray-300 bg-gray-50" />
      </div>
      <RootNavLink {...fittingRoom} variant="slot" />
      <RootNavLink {...settings} variant="slot" />
    </nav>
  );
}
