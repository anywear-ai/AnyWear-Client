/** Router-matched path with trailing slashes removed; the root stays `/`. */
export function normalizePathname(pathname: string): string {
  if (pathname.length === 0) return '/';
  const stripped = pathname.replace(/\/+$/, '');
  return stripped === '' ? '/' : stripped;
}
