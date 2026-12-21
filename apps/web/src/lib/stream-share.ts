/** Canonical route for a single stream, as used by shared links. */
export function getStreamSharePath(id: string): string {
  return `/streams?id=${encodeURIComponent(id)}`;
}

/**
 * Absolute, shareable URL for a stream. Falls back to the path when the
 * browser origin is unavailable (for example during server rendering).
 */
export function buildStreamShareUrl(id: string, origin?: string | null): string {
  const path = getStreamSharePath(id);
  if (!origin) return path;
  return `${origin.replace(/\/+$/, '')}${path}`;
}
