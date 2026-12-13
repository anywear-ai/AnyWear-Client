import AccountCluster from './AccountCluster';
import RootNavLink from './RootNavLink';
import { SHELL_ROOTS } from './shellRoutes';

/**
 * The root navigation at `sm` and above.
 *
 * It is the first `<nav>` in document order and names itself, so a lookup by
 * `nav[aria-label="Primary navigation"]` reaches the left column and the
 * column's name and its first position are never both load-bearing.
 */
export default function RootNavigation() {
  return (
    <nav
      aria-label="Primary navigation"
      className="hidden shrink-0 border-r border-border bg-background sm:sticky sm:top-0 sm:flex sm:h-dvh sm:w-52 sm:flex-col"
    >
      <div className="flex h-16 shrink-0 items-center px-4">
        {/* Text, not a link: the four destinations below are the navigation, and
            a linked wordmark would add a second path to `/dashboard` whose text
            is not `Dashboard`. */}
        <span className="text-xl font-bold">AnyWear</span>
      </div>
      <div className="flex flex-1 flex-col gap-1 px-3 py-2">
        {SHELL_ROOTS.map((root) => (
          <RootNavLink key={root.to} {...root} variant="column" />
        ))}
      </div>
      <AccountCluster />
    </nav>
  );
}
