/**
 * The cache file's extension follows the bytes the resolved URL names.
 *
 * The Service signs each derivative from its own WebP object key, so a
 * `thumb` or `display` URL's path ends in `.webp`; an original keeps the
 * extension its key already has. The cache key - not the extension - is what
 * separates the compiled renditions from one another and from the original,
 * and a path with no extension keeps the cache file name the component has
 * always written.
 */
export function cacheFileExtension(src: string): string {
  let path: string;
  try {
    path = new URL(src).pathname;
  } catch {
    // A relative value is still a path; strip any query or fragment it carries.
    path = src.split(/[?#]/, 1)[0];
  }
  const extension = /\.([a-z0-9]+)$/i.exec(path);
  return extension ? extension[1].toLowerCase() : 'jpg';
}
