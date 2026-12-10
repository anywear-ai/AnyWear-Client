const ROUTE_DESTINATIONS: Record<string, string> = {
  '/dashboard': 'dashboard',
  '/wardrobe': 'wardrobe',
  '/fitting-room': 'the fitting room',
  '/settings': 'settings',
  '/settings/account': 'account information',
  '/settings/location': 'location settings',
  '/settings/device': 'device settings',
  '/stylist': 'the stylist',
  '/login': 'sign in',
  '/register': 'registration',
  '/verify': 'email verification',
};

/**
 * The destination a route-loading card names. The fallback text a user reads is
 * `Loading {destination}...`, so the mapping lives beside the card both layouts
 * render instead of being restated per layout.
 */
export function routeDestinationName(pathname: string): string {
  return ROUTE_DESTINATIONS[pathname] ?? 'page';
}
