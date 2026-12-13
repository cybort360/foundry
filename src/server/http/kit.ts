// Minimal HTTP toolkit: routing, JSON bodies, cookies, security headers and rate limiting.
import type {IncomingMessage, ServerResponse} from 'node:http';
import {AppError} from '../errors.ts';

export const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};

export function sendJson(res: ServerResponse, status: number, data: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, {...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers});
  res.end(JSON.stringify(data));
}

export const MAX_BODY_BYTES = 64 * 1024;

export async function readJson(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) throw new AppError(413, 'payload_too_large', 'Payload exceeds 64 KB');
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new AppError(413, 'payload_too_large', 'Payload exceeds 64 KB');
    parts.push(chunk);
  }
  if (!size) return {};
  let value: unknown;
  try { value = JSON.parse(Buffer.concat(parts).toString('utf8')); }
  catch { throw new AppError(400, 'bad_request', 'Request body is not valid JSON'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AppError(400, 'bad_request', 'Request body must be a JSON object');
  return value as Record<string, unknown>;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) { const k = part.slice(0, i).trim(); try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore malformed */ } }
  }
  return out;
}

export function cookie(name: string, value: string, opts: {maxAgeSeconds: number; secure: boolean}): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${opts.maxAgeSeconds}${opts.secure ? '; Secure' : ''}`;
}

/** Fixed-window limiter keyed by bucket and client. Memory-bounded by periodic sweeping. */
export function createRateLimiter(now: () => number = Date.now) {
  const windows = new Map<string, {start: number; count: number}>();
  let lastSweep = now();
  return (bucket: string, client: string, limit: number, windowMs = 60_000) => {
    const t = now();
    if (t - lastSweep > windowMs) { for (const [k, w] of windows) if (t - w.start > windowMs) windows.delete(k); lastSweep = t; }
    const key = `${bucket}:${client}`;
    let w = windows.get(key);
    if (!w || t - w.start > windowMs) { w = {start: t, count: 0}; windows.set(key, w); }
    w.count++;
    if (w.count > limit) throw new AppError(429, 'rate_limited', bucket === 'publish' ? 'Publish rate exceeded' : 'Too many requests', {retryAfter: Math.max(1, Math.ceil((w.start + windowMs - t) / 1000))});
  };
}

export type Params = Record<string, string>;
export interface Route<C> { method: string; path: string; pattern: RegExp; keys: string[]; handler: (ctx: C, params: Params) => Promise<void> | void }

/** Tiny router: `/api/publications/:id` style patterns, first match wins. */
export function createRouter<C>() {
  const routes: Route<C>[] = [];
  const add = (method: string, path: string, handler: Route<C>['handler']) => {
    const keys: string[] = [];
    const pattern = new RegExp(`^${path.replace(/:([a-zA-Z]+)/g, (_, k: string) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({method, path, pattern, keys, handler});
  };
  return {
    get: (p: string, h: Route<C>['handler']) => add('GET', p, h),
    post: (p: string, h: Route<C>['handler']) => add('POST', p, h),
    patch: (p: string, h: Route<C>['handler']) => add('PATCH', p, h),
    delete: (p: string, h: Route<C>['handler']) => add('DELETE', p, h),
    /** Every registered route, for audits and tests. */
    list: () => routes.map(r => ({method: r.method, path: r.path})),
    /** Returns the handler, 'method' if the path exists with another method, or null. */
    match(method: string, path: string): {route: Route<C>; params: Params} | 'method' | null {
      let pathMatched = false;
      for (const route of routes) {
        const m = route.pattern.exec(path);
        if (!m) continue;
        pathMatched = true;
        if (route.method !== method) continue;
        const params: Params = {};
        route.keys.forEach((k, i) => { try { params[k] = decodeURIComponent(m[i + 1]!); } catch { params[k] = ''; } });
        return {route, params};
      }
      return pathMatched ? 'method' : null;
    },
  };
}

/**
 * The client address used for rate limiting and logs. Without a trusted proxy it is the socket peer.
 * Behind one, it is the header that proxy alone sets (CLIENT_IP_HEADER), or else the rightmost
 * X-Forwarded-For hop: the proxy appends the peer it saw, while everything to its left is whatever the
 * client chose to send, so taking the leftmost entry would let anyone pick their own rate-limit key.
 */
export function clientIp(headers: Record<string, string | string[] | undefined>, peer: string | undefined, cfg: {trustProxy: boolean; clientIpHeader: string | null}): string {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[v.length - 1] : v)?.trim() ?? '';
  const valid = (v: string) => /^[0-9a-fA-F:.]{2,45}$/.test(v) ? v : '';
  if (cfg.trustProxy) {
    const fromHeader = cfg.clientIpHeader ? valid(one(headers[cfg.clientIpHeader])) : '';
    if (fromHeader) return fromHeader;
    const hops = one(headers['x-forwarded-for']).split(',').map(x => x.trim()).filter(Boolean);
    const last = valid(hops[hops.length - 1] ?? '');
    if (last) return last;
  }
  return peer || 'unknown';
}
