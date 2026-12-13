// Static assets: the bundled browser build (dist/web: scripts, style.css, studio.css, hashed fonts) and the SPA shell.
// Only an explicit allowlist and hashed chunk names are served; nothing else on disk is reachable.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {brotliCompressSync, gzipSync, constants as zlib} from 'node:zlib';
import path from 'node:path';
import type {ServerResponse} from 'node:http';
import {SECURITY_HEADERS, sendJson} from './kit.ts';

/** v0.2 module URLs, kept so existing pages and embeds continue to load. */
export const ENTRY_MODULES = ['main.js', 'engine.js', 'templates.js', 'ui.js', 'builder.js', 'cover.js', 'runtime.js'] as const;
const CHUNK = /^chunks\/[A-Za-z0-9_-]+\.js$/;
const FONT = /^assets\/[A-Za-z0-9_-]+\.woff2?$/;
const SPA = /^\/foundry(\/.*)?$/;

export function createStatic(root: string) {
  const dist = path.join(root, 'dist', 'web');
  const publicDir = path.join(root, 'public');
  /** Each file once: its bytes, a content ETag, and lazily its brotli and gzip forms (fonts are already compressed). */
  interface Asset { raw: Buffer; etag: string; br?: Buffer; gzip?: Buffer }
  const cache = new Map<string, Asset>();
  const load = async (file: string, cacheable: boolean): Promise<Asset> => {
    const hit = cache.get(file);
    if (hit) return hit;
    const raw = await readFile(file);
    const asset = {raw, etag: `"${createHash('sha256').update(raw).digest('base64url').slice(0, 22)}"`};
    if (cacheable) cache.set(file, asset);
    return asset;
  };
  /** brotli at full quality is slow (~100 ms for the largest chunk) but runs once per file per process. */
  const encoded = (a: Asset, enc: 'br' | 'gzip', production: boolean): Buffer =>
    enc === 'br' ? (a.br ??= brotliCompressSync(a.raw, {params: {[zlib.BROTLI_PARAM_QUALITY]: production ? 11 : 4, [zlib.BROTLI_PARAM_SIZE_HINT]: a.raw.length}}))
      : (a.gzip ??= gzipSync(a.raw, {level: production ? 9 : 4}));

  return async function serve(pathname: string, res: ServerResponse, production: boolean, request: {acceptEncoding?: string; ifNoneMatch?: string} = {}): Promise<boolean> {
    const name = pathname === '/' || SPA.test(pathname) ? 'index.html' : pathname.slice(1);
    let file: string, type: string, immutable = false;
    if (name === 'index.html') { file = path.join(publicDir, 'index.html'); type = 'text/html; charset=utf-8'; }
    else if (name === 'brand/foundry-mark.svg') { file = path.join(publicDir, name); type = 'image/svg+xml'; }
    else if (name === 'style.css') { file = path.join(dist, 'style.css'); type = 'text/css; charset=utf-8'; }
    else if (name === 'studio.css') { file = path.join(dist, 'studio.css'); type = 'text/css; charset=utf-8'; }
    else if ((ENTRY_MODULES as readonly string[]).includes(name)) { file = path.join(dist, name); type = 'text/javascript; charset=utf-8'; }
    else if (CHUNK.test(name)) { file = path.join(dist, name); type = 'text/javascript; charset=utf-8'; immutable = true; }
    else if (FONT.test(name)) { file = path.join(dist, name); type = name.endsWith('.woff2') ? 'font/woff2' : 'font/woff'; immutable = true; }
    else return false;
    let asset: Asset;
    try { asset = await load(file, production); }
    catch {
      if (name.endsWith('.js') && !CHUNK.test(name)) { sendJson(res, 503, {error: 'Browser bundle missing: run `npm run build`', code: 'internal'}); return true; }
      return false;
    }
    const headers: Record<string, string> = {...SECURITY_HEADERS, 'Content-Type': type, 'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache', ETag: asset.etag};
    const compressible = !type.startsWith('font/') && asset.raw.length > 1024;
    if (compressible) headers.Vary = 'Accept-Encoding';
    // no-cache files (the shell, entry modules, CSS) revalidate on every navigation: answer 304 when unchanged.
    if (request.ifNoneMatch && request.ifNoneMatch.split(',').some(t => t.trim().replace(/^W\//, '') === asset.etag)) {
      res.writeHead(304, headers); res.end(); return true;
    }
    const accepts = (enc: string) => new RegExp(`(^|,)\\s*${enc}\\s*(;\\s*q=(?!0(\\.0*)?\\s*(,|$))[\\d.]+)?\\s*(,|$)`, 'i').test(request.acceptEncoding ?? '');
    const enc = !compressible ? null : accepts('br') ? 'br' as const : accepts('gzip') ? 'gzip' as const : null;
    const body = enc ? encoded(asset, enc, production) : asset.raw;
    if (enc) headers['Content-Encoding'] = enc;
    headers['Content-Length'] = String(body.length);
    res.writeHead(200, headers);
    res.end(body);
    return true;
  };
}
