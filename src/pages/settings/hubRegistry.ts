/**
 * The Settings Hub's one ordered registry.
 *
 * The hub list and its routes are generated from this array, so a later issue
 * promotes a `reserved` row to a `live` one and adds its module without touching
 * the hub page, the account page or any Service contract. A `reserved` row
 * renders as plain text with no link and no button: an inert row is the smallest
 * honest form of a slot, and a link to a page that does not exist would lie.
 */

/** A live row that navigates to a route inside the protected layout. */
export interface SettingsHubRouteEntry {
  id: string;
  title: string;
  description: string;
  status: 'live';
  kind: 'route';
  to: `/settings/${string}`;
}

/** A live row that performs an action in place instead of navigating. */
export interface SettingsHubActionEntry {
  id: string;
  title: string;
  description: string;
  status: 'live';
  kind: 'action';
  action: 'logout';
}

/** A slot a later issue fills; it renders with no link and no button. */
export interface SettingsHubReservedEntry {
  id: string;
  title: string;
  description: string;
  status: 'reserved';
}

export type SettingsHubEntry =
  | SettingsHubRouteEntry
  | SettingsHubActionEntry
  | SettingsHubReservedEntry;

export const SETTINGS_HUB_ENTRIES: readonly SettingsHubEntry[] = [
  {
    id: 'account-information',
    title: 'Account information',
    description: 'Your email, phone and linked accounts, the nickname other people see, and your password.',
    status: 'live',
    kind: 'route',
    to: '/settings/account',
  },
  {
    id: 'location',
    title: 'Location',
    description: 'The city the weather and the daily recommendation are read for.',
    status: 'live',
    kind: 'route',
    to: '/settings/location',
  },
  {
    id: 'device',
    title: 'Device',
    description: 'The images this device keeps cached, and the size limit it keeps them under.',
    status: 'live',
    kind: 'route',
    to: '/settings/device',
  },
  {
    id: 'logout',
    title: 'Log out',
    description: 'End this session on this device and return to the sign-in page.',
    status: 'live',
    kind: 'action',
    action: 'logout',
  },
  {
    id: 'fashion-profile',
    title: 'Fashion profile',
    description: 'Style preferences and sizes. Not available yet.',
    status: 'reserved',
  },
  {
    id: 'language',
    title: 'Language',
    description: 'The language the app is shown in. Not available yet.',
    status: 'reserved',
  },
];
