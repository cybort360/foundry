// Static delivery: brotli/gzip by Accept-Encoding (q=0 refused), byte-identical after decoding,
// ETag revalidation for no-cache files, fonts never re-compressed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {request} from 'node:http';
import {brotliDecompressSync, gunzipSync} from 'node:zlib';
import {startHarness} from '../helpers.ts';

/** Raw GET (fetch would transparently decode). */
const get = (base: string, path: string, headers: Record<string, string> = {}) => new Promise<{status: number; headers: Record<string, string | string[] | undefined>; body: Buffer}>((resolve, reject) => {
  const req = request(base + path, {headers}, res => { const parts: Buffer[] = []; res.on('data', c => parts.push(c)); res.on('end', () => resolve({status: res.statusCode!, headers: res.headers, body: Buffer.concat(parts)})); });
  req.on('error', reject); req.end();
});

test('static assets are compressed, revalidated by ETag, and decode to the original bytes', async () => {
  const h = await startHarness();
  try {
    const original = readFileSync('dist/web/main.js');
    const br = await get(h.base, '/main.js', {'accept-encoding': 'gzip, deflate, br'});
    assert.equal(br.status, 200);
    assert.equal(br.headers['content-encoding'], 'br');
    assert.equal(br.headers.vary, 'Accept-Encoding');
    assert.ok(br.body.length < original.length / 2, `${br.body.length} vs ${original.length}`);
    assert.deepEqual(brotliDecompressSync(br.body), original);
    const gz = await get(h.base, '/main.js', {'accept-encoding': 'gzip'});
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.deepEqual(gunzipSync(gz.body), original);
    const refused = await get(h.base, '/main.js', {'accept-encoding': 'br;q=0, gzip;q=0'});
    assert.equal(refused.headers['content-encoding'], undefined);
    assert.deepEqual(refused.body, original);
    const plain = await get(h.base, '/main.js');
    assert.equal(plain.headers['content-encoding'], undefined);
    // Revalidation: unchanged → 304 with no body; another tag → the file.
    const etag = String(br.headers.etag);
    assert.match(etag, /^"[\w-]{22}"$/);
    const same = await get(h.base, '/main.js', {'if-none-match': `W/${etag}`, 'accept-encoding': 'br'});
    assert.equal(same.status, 304); assert.equal(same.body.length, 0);
    assert.equal((await get(h.base, '/main.js', {'if-none-match': '"other"'})).status, 200);
    const shell = await get(h.base, '/foundry/apps', {'accept-encoding': 'br'});
    assert.equal(shell.headers['cache-control'], 'no-cache');
    assert.equal((await get(h.base, '/foundry/apps', {'if-none-match': String(shell.headers.etag)})).status, 304);
  } finally { await h.close(); }
});
