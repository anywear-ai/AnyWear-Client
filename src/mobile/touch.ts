/**
 * Phone hit geometry for app-owned call sites; desktop stays compact.
 *
 * The floor is width-scoped, not pointer-scoped: a narrow viewport driven by a
 * fine pointer is still phone mode and keeps the same real 44×44 CSS px target.
 * Coarse-pointer desktop-width call sites keep their existing geometry too.
 */
export const COARSE_TARGET =
  '[@media(any-pointer:coarse)]:min-h-11 [@media(any-pointer:coarse)]:min-w-11 max-md:min-h-11 max-md:min-w-11';
