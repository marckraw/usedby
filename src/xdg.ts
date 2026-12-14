import { isAbsolute } from 'node:path';

/**
 * The folder an XDG variable names. A relative one is ignored, as the XDG specification asks: it
 * would put the index, with the names of private repositories, in whatever folder usedby runs in.
 */
export const xdgFolder = (value: string | undefined, fallback: string): string =>
  value !== undefined && isAbsolute(value) ? value : fallback;
