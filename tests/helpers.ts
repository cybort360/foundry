// Shared test utilities: real ed25519 wallets, an in-process app harness and a Postgres fixture.
import {generateKeyPairSync, sign} from 'node:crypto';
import http from 'node:http';
import {once} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {base58Encode} from '../src/core/solana/base58.ts';
import {loadConfig} from '../src/server/config.ts';
import {createLogger} from '../src/server/logger.ts';
import {createJsonStore} from '../src/server/persistence/json-store.ts';
import type {Store} from '../src/server/persistence/types.ts';
import {makeGateway, type GatewayOptions} from '../src/server/providers/gateway.ts';
import {createApp} from '../src/server/app.ts';
import type {MarketService} from '../src/server/market/service.ts';
import {makeSolanaRpc, type SolanaRpc} from '../src/server/providers/solana-rpc.ts';
import {createFakeCluster, type FakeCluster} from './solana-fake.ts';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

/** A Solana-style wallet backed by a real ed25519 key pair. */
export function testWallet() {
  const {publicKey, privateKey} = generateKeyPairSync('ed25519');
  const raw = Buffer.from(publicKey.export({format: 'jwk'}).x!, 'base64url');
  return {
    address: base58Encode(raw),
    sign: (message: string) => base58Encode(sign(null, Buffer.from(message, 'utf8'), privateKey)),
    /** Signs raw bytes (a transaction message), returning the 64-byte signature. */
    signBytes: (bytes: Uint8Array) => new Uint8Array(sign(null, bytes, privateKey)),
  };
}
export type TestWallet = ReturnType<typeof testWallet>;

export interface Harness {
  base: string;
  store: Store;
  /** fetch with a per-harness cookie jar (like a browser profile). */
  client(): (path: string, init?: RequestInit) => Promise<Response>;
  signIn(wallet: TestWallet): Promise<(path: string, init?: RequestInit) => Promise<Response>>;
  /** Simulated Solana clusters behind the app's mainnet and devnet RPC clients. */
  mainnet: FakeCluster;
  devnet: FakeCluster;
  /** Every API route the app registered. */
  routes: {method: string; path: string}[];
  close(): Promise<void>;
}

export async function startHarness(env: Record<string, string> = {}, opts: {store?: Store; gateway?: GatewayOptions; market?: MarketService; devnetRpc?: SolanaRpc} = {}): Promise<Harness> {
  const dir = await mkdtemp(path.join(tmpdir(), 'foundry-harness-'));
  // Most server tests exercise the v0.2 anonymous publication endpoint, which is now opt-in.
  const config = loadConfig({NODE_ENV: 'test', LOG_LEVEL: 'silent', STORAGE_DIR: dir, PORT: '0', ALLOW_ANONYMOUS_PUBLISH: 'true', ...env}, ROOT);
  const store = opts.store ?? createJsonStore(dir);
  await store.init();
  const mainnet = createFakeCluster('mainnet'), devnet = createFakeCluster('devnet');
  const rpc = makeSolanaRpc('http://fake-mainnet', {network: 'mainnet', fetcher: mainnet.fetcher, cacheTtlMs: 0});
  const devnetRpc = opts.devnetRpc ?? makeSolanaRpc('http://fake-devnet', {network: 'devnet', fetcher: devnet.fetcher, cacheTtlMs: 0});
  const app = createApp({config, store, gateway: makeGateway(opts.gateway ?? {}), rpc, devnetRpc, logger: createLogger('silent'), root: ROOT, ...(opts.market ? {market: opts.market} : {})});
  const server = http.createServer((req, res) => void app.handle(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address() as {port: number};
  const base = `http://127.0.0.1:${address.port}`;
  const client = () => {
    let cookie = '';
    return async (p: string, init: RequestInit = {}) => {
      const res = await fetch(base + p, {...init, headers: {...(init.body ? {'content-type': 'application/json'} : {}), ...(cookie ? {cookie} : {}), ...init.headers}});
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0]!.endsWith('=') ? '' : set.split(';')[0]!;
      return res;
    };
  };
  return {
    base, store, client, mainnet, devnet, routes: app.routes,
    async signIn(wallet) {
      const c = client();
      const challenge = await (await c('/api/auth/challenge', {method: 'POST', body: JSON.stringify({wallet: wallet.address})})).json();
      const res = await c('/api/auth/verify', {method: 'POST', body: JSON.stringify({wallet: wallet.address, nonce: challenge.nonce, signature: wallet.sign(challenge.message)})});
      if (res.status !== 200) throw new Error(`sign-in failed: ${res.status} ${await res.text()}`);
      return c;
    },
    async close() { server.closeAllConnections(); server.close(); if (!opts.store) await store.close(); await rm(dir, {recursive: true, force: true}); },
  };
}

export const json = (body: unknown) => ({method: 'POST', body: JSON.stringify(body)});
