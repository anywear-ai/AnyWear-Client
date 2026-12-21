import { routePathnameKey } from '@/mobile/pathname';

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

/** What `ShellTopRow` renders on desktop: the section strip or the plain label. */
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
 * Exact identity of a shell root, normalized the same way as the title and
 * destination-cue rules: trailing slashes are ignored, matching is
 * case-insensitive, and `/` names the Dashboard root. Children, wizard steps,
 * Settings sections, `/stylist` and `/wardrobe/add-photo` are never roots.
 */
export function isTopLevelRoot(pathname: string): boolean {
  const normalized = topRowTitleNormalized(pathname);
  return SHELL_ROOTS.some((root) => root.to === normalized);
}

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
 * `/stylist` and the dedicated Add wardrobe photo page are cross-route actions,
 * not descendants of any root: a path prefix alone never creates ownership.
 */
function isUnownedActionRoute(normalized: string): boolean {
  return normalized === '/stylist'
    || normalized === '/wardrobe/add-photo'
    || normalized.startsWith('/wardrobe/add-photo/');
}

export { isPhoneOwnedRoute, isPhonePresentation, isPhoneSurface } from '@/mobile/phoneOwnedPresentation';

/** The active Settings section strip for an exact child route, if any. */
export function sectionForPath(pathname: string): ShellSection | undefined {
  const base = routePathnameKey(pathname);
  const normalized = base === '/' ? '/dashboard' : base;
  return SHELL_SECTIONS.find((section) => section.tabs.some((tab) => tab.to === normalized));
}

/**
 * The top row's desktop decision point.
 *
 * `/` normalises to `/dashboard` so the index redirect never paints an empty
 * row. A section renders its strip only when the pathname is one of its tabs and
 * the strip has more than one entry; every other route renders a plain label.
 * `/stylist` sits under no root, so it names itself and marks no root current.
 */
export function topRowState(pathname: string): TopRowState {
  const normalized = topRowTitleNormalized(pathname);
  const section = sectionForPath(normalized);
  if (section !== undefined && section.tabs.length > 1) {
    return { kind: 'tabs', tabs: section.tabs };
  }
  return { kind: 'label', label: topRowTitle(normalized) };
}

/**
 * The phone top-row title. The Settings hub and its children keep the stable
 * section title `Settings` while each page's `h1` carries the specific title.
 */
export function topRowTitle(pathname: string): string {
  const normalized = topRowTitleNormalized(pathname);
  if (normalized === '/settings' || normalized.startsWith('/settings/')) return 'Settings';
  if (normalized === '/stylist') return 'Stylist';
  const root = SHELL_ROOTS.find(
    (candidate) => normalized === candidate.to || normalized.startsWith(`${candidate.to}/`),
  );
  return root?.label ?? 'Stylist';
}

/** The one root-activity rule: a root or its descendant; `/stylist` matches none. */
export function activeShellRoot(pathname: string): ShellRoot | undefined {
  const normalized = topRowTitleNormalized(pathname);
  if (isUnownedActionRoute(normalized)) return undefined;
  return SHELL_ROOTS.find(
    (candidate) => normalized === candidate.to
      || (candidate.end !== true && normalized.startsWith(`${candidate.to}/`)),
  );
}

function topRowTitleNormalized(pathname: string): string {
  const base = routePathnameKey(pathname);
  return base === '/' ? '/dashboard' : base;
}
