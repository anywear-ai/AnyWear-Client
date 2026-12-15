/**
 * The signed-in shell's destinations, owned once.
 *
 * The official shadcn `Sidebar` and the top row both read this module, so a
 * destination's route and label cannot drift. These are data, not components:
 * a widget that needs the list imports it.
 */

export interface ShellRoot {
  to: string;
  label: string;
  /** Exact matching only: `/dashboard` has no descendant route of its own. */
  end?: boolean;
}

export interface ShellSectionTab {
  to: string;
  label: string;
}

export interface ShellSection {
  to: string;
  tabs: readonly ShellSectionTab[];
}

/** What `ShellTopRow` renders: the section strip or the plain root label. */
export type TopRowState =
  | { kind: 'tabs'; tabs: readonly ShellSectionTab[] }
  | { kind: 'label'; label: string };

export const SHELL_ROOTS: readonly ShellRoot[] = [
  { to: '/dashboard', label: 'Dashboard', end: true },
  { to: '/wardrobe', label: 'Wardrobe' },
  { to: '/fitting-room', label: 'Fitting Room' },
  { to: '/settings', label: 'Settings' },
];

/**
 * The roots that have a second level. `/settings` is the only one today, and
 * its strip is exactly the three routes the hub's registry links to.
 */
export const SHELL_SECTIONS: readonly ShellSection[] = [
  {
    to: '/settings',
    tabs: [
      { to: '/settings/account', label: 'Account' },
      { to: '/settings/location', label: 'Location' },
      { to: '/settings/device', label: 'Device' },
    ],
  },
];

/**
 * The top row's single decision point.
 *
 * `/` normalises to `/dashboard` so the index redirect never paints an empty
 * row. A section renders its strip only when the pathname is one of its tabs and
 * the strip has more than one entry; every other route renders a plain label.
 * `/stylist` sits under no root, so it names itself and marks no root current.
 */
export function topRowState(pathname: string): TopRowState {
  const normalized = pathname === '/' ? '/dashboard' : pathname;

  const section = SHELL_SECTIONS.find(
    (candidate) => normalized === candidate.to || normalized.startsWith(`${candidate.to}/`),
  );
  const showTabs = section !== undefined
    && section.tabs.length > 1
    && section.tabs.some((tab) => tab.to === normalized);
  if (section !== undefined && showTabs) {
    return { kind: 'tabs', tabs: section.tabs };
  }

  if (normalized === '/stylist') return { kind: 'label', label: 'Stylist' };

  const root = SHELL_ROOTS.find(
    (candidate) => normalized === candidate.to || normalized.startsWith(`${candidate.to}/`),
  );
  return { kind: 'label', label: root?.label ?? 'Stylist' };
}

/** The one root-activity rule: a root or its descendant; `/stylist` matches none. */
export function activeShellRoot(pathname: string): ShellRoot | undefined {
  const normalized = pathname === '/' ? '/dashboard' : pathname;
  return SHELL_ROOTS.find(
    (candidate) => normalized === candidate.to
      || (candidate.end !== true && normalized.startsWith(`${candidate.to}/`)),
  );
}
