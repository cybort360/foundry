// Solana JSON-RPC client. Read-only: only allowlisted query methods can be called, never
// sendTransaction, and the server never holds a private key. Each client is bound to one network,
// and `assertNetwork()` checks the endpoint's genesis hash before any result is used to verify
// attestations or payments, so an endpoint for the wrong cluster cannot be trusted by mistake.
import {AppError} from '../errors.ts';
import {NETWORKS, PROGRAMS, type NetworkId} from '../../core/solana/network.ts';
import {base58Decode} from '../../core/solana/base58.ts';

export type RpcFetch = (url: string, init: {method: string; headers: Record<string, string>; body: string; signal: AbortSignal}) => Promise<{ok: boolean; json(): Promise<unknown>}>;

/** Query methods FOUNDRY uses. Anything else (sendTransaction, requestAirdrop, …) is refused. */
export const READ_METHODS = new Set(['getSlot', 'getGenesisHash', 'getAccountInfo', 'getMultipleAccounts', 'getBalance', 'getTokenSupply', 'getTokenLargestAccounts',
  'getTokenAccountsByOwner', 'getSignaturesForAddress', 'getTransaction', 'getSignatureStatuses', 'getLatestBlockhash']);

export interface RpcOptions { network?: NetworkId; fetcher?: RpcFetch; timeoutMs?: number; cacheTtlMs?: number; now?: () => number }

export function makeSolanaRpc(url: string, fetcherOrOpts: RpcFetch | RpcOptions = {}, timeoutMs = 6_000) {
  const o: RpcOptions = typeof fetcherOrOpts === 'function' ? {fetcher: fetcherOrOpts, timeoutMs} : fetcherOrOpts;
  const fetcher = o.fetcher ?? (fetch as unknown as RpcFetch), network = o.network ?? 'mainnet', now = o.now ?? Date.now;
  const ttl = o.cacheTtlMs ?? 15_000;
  const cache = new Map<string, {at: number; value: unknown}>();
  let genesis: Promise<string> | null = null;

  async function call<T>(method: string, params: unknown[], opts: {cache?: boolean} = {}): Promise<T> {
    if (!READ_METHODS.has(method)) throw new AppError(500, 'internal', `RPC method ${method} is not allowed`);
    const key = `${method}:${JSON.stringify(params)}`;
    const hit = opts.cache ? cache.get(key) : undefined;
    if (hit && now() - hit.at < ttl) return hit.value as T;
    let data: {result?: T; error?: {code?: number; message?: string}};
    try {
      const res = await fetcher(url, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}), signal: AbortSignal.timeout(o.timeoutMs ?? timeoutMs)});
      data = await res.json() as typeof data;
      if (!res.ok && data?.error === undefined) throw new Error('HTTP error');
    } catch (e) {
      throw new AppError(502, 'rpc_unavailable', `${NETWORKS[network].label} RPC unavailable`, {cause: e});
    }
    if (data.error !== undefined) throw new AppError(502, 'rpc_error', `Solana RPC error: ${String(data.error.message ?? 'unknown').slice(0, 160)}`);
    if (!('result' in data)) throw new AppError(502, 'rpc_unavailable', `${NETWORKS[network].label} RPC returned no result`);
    if (opts.cache) { cache.set(key, {at: now(), value: data.result}); if (cache.size > 500) cache.delete(cache.keys().next().value!); }
    return data.result as T;
  }

  return {
    network,
    call,
    async slot(): Promise<{slot: number; asOf: string}> {
      const slot = await call<number>('getSlot', [{commitment: 'confirmed'}]);
      if (!Number.isInteger(slot)) throw new AppError(502, 'rpc_unavailable', 'Solana RPC unavailable');
      return {slot, asOf: new Date().toISOString()};
    },
    /** Throws unless the endpoint's genesis hash is the configured network's. Cached once it matches. */
    async assertNetwork(): Promise<void> {
      genesis ??= call<string>('getGenesisHash', []);
      let hash: string;
      try { hash = await genesis; } catch (e) { genesis = null; throw e; }
      if (hash !== NETWORKS[network].genesisHash) {
        genesis = null;
        throw new AppError(502, 'wrong_network', `The configured RPC endpoint is not ${NETWORKS[network].label} (genesis hash ${hash.slice(0, 8)}…)`);
      }
    },
    getTransaction: (signature: string) => call<ParsedTransaction | null>('getTransaction', [signature, {encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0}]),
  };
}
export type SolanaRpc = ReturnType<typeof makeSolanaRpc>;

// ── jsonParsed transaction shape (the parts FOUNDRY reads) ────────────────
export interface ParsedInstruction { programId: string; program?: string; parsed?: unknown; accounts?: string[]; data?: string; stackHeight?: number | null }
export interface ParsedTransaction {
  slot: number;
  blockTime: number | null;
  meta: {err: unknown; fee: number; preBalances: number[]; postBalances: number[]; logMessages?: string[] | null; innerInstructions?: {index: number; instructions: ParsedInstruction[]}[] | null;
    preTokenBalances?: {accountIndex: number; mint: string; owner?: string; uiTokenAmount: {uiAmountString: string}}[] | null; postTokenBalances?: {accountIndex: number; mint: string; owner?: string; uiTokenAmount: {uiAmountString: string}}[] | null} | null;
  transaction: {signatures: string[]; message: {accountKeys: {pubkey: string; signer: boolean; writable: boolean; source?: string}[]; instructions: ParsedInstruction[]; recentBlockhash: string}};
  version?: number | 'legacy';
}

/** Memo strings in a transaction's top-level instructions (jsonParsed renders memos as strings). */
export function memosOf(tx: ParsedTransaction): string[] {
  return tx.transaction.message.instructions.flatMap(i => {
    if (i.programId !== PROGRAMS.memo) return [];
    if (typeof i.parsed === 'string') return [i.parsed];
    const raw = typeof i.data === 'string' ? base58Decode(i.data) : null;
    if (!raw) return [];
    try { return [new TextDecoder('utf-8', {fatal: true}).decode(raw)]; } catch { return []; }
  });
}
/** Top-level System Program transfers: {source, destination, lamports}. */
export function solTransfersOf(tx: ParsedTransaction): {source: string; destination: string; lamports: number}[] {
  return tx.transaction.message.instructions.flatMap(i => {
    const p = i.parsed as {type?: string; info?: {source?: string; destination?: string; lamports?: number}} | undefined;
    return i.programId === '11111111111111111111111111111111' && p?.type === 'transfer' && p.info?.source && p.info.destination && Number.isSafeInteger(p.info.lamports)
      ? [{source: p.info.source, destination: p.info.destination, lamports: p.info.lamports!}] : [];
  });
}
export const signersOf = (tx: ParsedTransaction) => tx.transaction.message.accountKeys.filter(k => k.signer).map(k => k.pubkey);
