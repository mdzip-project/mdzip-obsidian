// Downloads one web image for downloadWebImagesIntoArchive, through
// Obsidian's requestUrl: it isn't bound by CORS and works on mobile too.
//
// requestUrl follows redirects itself and reads the whole response, and can't
// be aborted or told which addresses to avoid, so this does what it can
// around it: https only, no addresses written as this computer or the local
// network, a time limit, and the size checked from the header and the bytes.
// Kept free of Obsidian imports (the request function is passed in) so it can
// be tested directly.

import type { MdzipWebImageFetcher, MdzipWebImageFetchResult } from './web-images.ts';

/** What this needs of Obsidian's `requestUrl`. */
export type ImageRequest = (request: {
  url: string;
  method: 'GET';
  headers: Record<string, string>;
  throw: false;
}) => Promise<{ status: number; headers: Record<string, string>; arrayBuffer: ArrayBuffer }>;

export const FETCH_DEFAULTS = Object.freeze({
  timeoutMs: 20_000,
  maxBytes: 20 * 1024 * 1024,
});

function ipv4Blocked(address: string): boolean | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
  if (!m) return null;
  const [a, b, c] = m.slice(1, 4).map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

/**
 * Whether a URL's host names this computer or the local network: `localhost`,
 * `*.local`, or a private, loopback or link-local IP address. A name that only
 * resolves to such an address can't be caught here.
 */
export function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (/^localhost$|\.localhost$|\.local$/.test(host)) return true;
  const v4 = ipv4Blocked(host);
  if (v4 !== null) return v4;
  if (!host.includes(':')) return false;
  // IPv6, as the URL parser writes it (lowercase, zeros compressed, a mapped
  // IPv4 address in hex).
  if (host === '::' || host === '::1') return true;
  const mapped = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (mapped) {
    const high = parseInt(mapped[1], 16);
    const low = parseInt(mapped[2], 16);
    return ipv4Blocked(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`) ?? true;
  }
  return /^f[cd][0-9a-f]{2}:|^fe[89a-f][0-9a-f]:|^ff[0-9a-f]{2}:|^2001:db8:|^64:ff9b:|^100::/.test(host);
}

function statusReason(status: number): 'not-found' | 'server-error' | 'refused' {
  if (status === 404 || status === 410) return 'not-found';
  if (status >= 500) return 'server-error';
  return 'refused';
}

function header(headers: Record<string, string>, name: string): string | undefined {
  for (const [key, value] of Object.entries(headers ?? {})) if (key.toLowerCase() === name) return value;
  return undefined;
}

/** A fetcher for downloadWebImagesIntoArchive that downloads with `request` (Obsidian's requestUrl). */
export function webImageFetcher(
  request: ImageRequest,
  { timeoutMs = FETCH_DEFAULTS.timeoutMs, maxBytes = FETCH_DEFAULTS.maxBytes } = {}
): MdzipWebImageFetcher {
  return async (rawUrl, { signal } = {}) => {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      return { ok: false, reason: 'network' };
    }
    if (url.protocol !== 'https:') return { ok: false, reason: 'not-https' };
    if (url.username || url.password) return { ok: false, reason: 'refused' };
    if (isLocalHost(url.hostname)) return { ok: false, reason: 'local-address' };
    if (signal?.aborted) return { ok: false, reason: 'canceled' };

    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const stop = new Promise<MdzipWebImageFetchResult>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, reason: 'timeout' }), timeoutMs);
      onAbort = () => resolve({ ok: false, reason: 'canceled' });
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    const download = (async (): Promise<MdzipWebImageFetchResult> => {
      let response: Awaited<ReturnType<ImageRequest>>;
      try {
        response = await request({
          url: url.toString(),
          method: 'GET',
          headers: { Accept: 'image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8' },
          throw: false,
        });
      } catch {
        return { ok: false, reason: 'network' };
      }
      const status = response.status;
      if (status < 200 || status >= 300) return { ok: false, reason: statusReason(status), status };
      const length = Number(header(response.headers, 'content-length'));
      if (Number.isFinite(length) && length > maxBytes) return { ok: false, reason: 'too-large' };
      const bytes = new Uint8Array(response.arrayBuffer);
      if (bytes.length > maxBytes) return { ok: false, reason: 'too-large' };
      return { ok: true, bytes };
    })();
    try {
      return await Promise.race([download, stop]);
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
  };
}
