/** Router-matched path with trailing slashes removed; the root stays `/`. */
export function normalizePathname(pathname: string): string {
  if (pathname.length === 0) return '/';
  const stripped = pathname.replace(/\/+$/, '');
  return stripped === '' ? '/' : stripped;
}

/**
 * Route-matching key for router paths whose static segments React Router matches
 * case-insensitively. It is only for comparisons/classification, never for a
 * `:id` parameter or navigation: those preserve the original case.
 */
export function routePathnameKey(pathname: string): string {
  return normalizePathname(pathname).toLowerCase();
}
