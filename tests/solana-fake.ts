// A small simulated Solana cluster for tests. It answers the JSON-RPC methods FOUNDRY uses, with
// the real genesis hash of the network it stands in for. `submit` takes the exact base64 wire
// transaction the server built, checks the wallet's ed25519 signature over its message bytes,
// executes System transfers and memos, and records a jsonParsed transaction like a real node
// would return. Tests can also plant arbitrary transactions to probe the verifiers.
import {createPublicKey, verify} from 'node:crypto';
import {getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder} from '@solana/kit';
import {base58Decode, base58Encode} from '../src/core/solana/base58.ts';
import {NETWORKS, PROGRAMS, type NetworkId} from '../src/core/solana/network.ts';
import type {ParsedInstruction, ParsedTransaction, RpcFetch} from '../src/server/providers/solana-rpc.ts';

const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
let counter = 0;

/** A unique, well-formed (64-byte) signature for planted transactions. */
export function fakeSignature(): string {
  const b = new Uint8Array(64);
  new DataView(b.buffer).setUint32(0, ++counter);
  b[63] = 7;
  return base58Encode(b);
}

export interface PlantOptions { signers: string[]; transfers?: {from: string; to: string; lamports: number}[]; memos?: string[]; err?: unknown; slot?: number; blockTime?: number }

export function createFakeCluster(network: NetworkId | 'wrong') {
  const genesis = network === 'wrong' ? '4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY' : NETWORKS[network].genesisHash;
  const txs = new Map<string, ParsedTransaction>();
  const accounts = new Map<string, unknown>();
  const bySigner = new Map<string, {signature: string; slot: number; blockTime: number; err: unknown; memo: string | null}[]>();
  const calls: string[] = [];
  let slot = 1_000, available = true;

  function record(signature: string, o: PlantOptions): string {
    const instructions: ParsedInstruction[] = [
      ...(o.transfers ?? []).map(t => ({programId: PROGRAMS.system, program: 'system', parsed: {type: 'transfer', info: {source: t.from, destination: t.to, lamports: t.lamports}}, stackHeight: null})),
      ...(o.memos ?? []).map(m => ({programId: PROGRAMS.memo, program: 'spl-memo', parsed: m, stackHeight: null})),
    ];
    const keys = [...new Set([...o.signers, ...(o.transfers ?? []).map(t => t.to), PROGRAMS.system, PROGRAMS.memo])];
    const tx: ParsedTransaction = {slot: o.slot ?? ++slot, blockTime: o.blockTime ?? Math.floor(Date.now() / 1000), version: 0,
      meta: {err: o.err ?? null, fee: 5000, preBalances: [], postBalances: [], logMessages: []},
      transaction: {signatures: [signature], message: {accountKeys: keys.map(k => ({pubkey: k, signer: o.signers.includes(k), writable: true})), instructions, recentBlockhash: 'fake'}}};
    txs.set(signature, tx);
    const memo = o.memos?.length ? `[${o.memos[0]!.length}] ${o.memos.join('; ')}` : null;
    for (const s of o.signers) bySigner.set(s, [{signature, slot: tx.slot, blockTime: tx.blockTime!, err: o.err ?? null, memo}, ...(bySigner.get(s) ?? [])]);
    return signature;
  }

  const handlers: Record<string, (params: unknown[]) => unknown> = {
    getGenesisHash: () => genesis,
    getSlot: () => slot,
    getLatestBlockhash: () => ({context: {slot}, value: {blockhash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG', lastValidBlockHeight: slot + 150}}),
    getTransaction: ([sig]) => txs.get(sig as string) ?? null,
    getSignaturesForAddress: ([addr, opts]) => (bySigner.get(addr as string) ?? []).slice(0, (opts as {limit?: number})?.limit ?? 1000),
    getAccountInfo: ([addr]) => ({context: {slot}, value: accounts.get(addr as string) ?? null}),
    getMultipleAccounts: ([list]) => ({context: {slot}, value: (list as string[]).map(a => accounts.get(a) ?? null)}),
    getBalance: () => ({context: {slot}, value: 2_500_000_000}),
    getTokenAccountsByOwner: () => ({context: {slot}, value: []}),
    getTokenSupply: () => ({context: {slot}, value: {amount: '1000000', decimals: 6, uiAmountString: '1'}}),
    getTokenLargestAccounts: () => ({context: {slot}, value: []}),
  };

  const fetcher: RpcFetch = async (_url, init) => {
    const {method, params} = JSON.parse(init.body) as {method: string; params: unknown[]};
    calls.push(method);
    if (!available) throw new Error('connection refused');
    const h = handlers[method];
    const body = h ? {jsonrpc: '2.0', id: 1, result: h(params)} : {jsonrpc: '2.0', id: 1, error: {code: -32601, message: 'Method not found'}};
    return {ok: true, json: async () => body};
  };

  return {
    genesis, fetcher, calls, txs, accounts,
    setAvailable(v: boolean) { available = v; },
    plant: (o: PlantOptions, signature = fakeSignature()) => record(signature, o),
    /**
     * Executes a server-built transaction as a wallet would send it: the payer signs the message
     * bytes, the cluster verifies that signature, decodes the instructions and records the result.
     * `tamper` lets a test model a wallet that changed the transaction before sending it.
     */
    /** Accepts a transaction a wallet already signed elsewhere (browser tests): `signature` is the fee payer's. */
    submitSigned(base64: string, signature: Uint8Array): string {
      const tx = getTransactionDecoder().decode(getBase64Encoder().encode(base64));
      const keys = (getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as {staticAccounts: string[]}).staticAccounts.map(String);
      return this.submit(base64, {address: keys[0]!, signBytes: () => signature});
    },
    submit(base64: string, wallet: {address: string; signBytes(b: Uint8Array): Uint8Array}, opts: {err?: unknown; tamper?: (o: PlantOptions) => PlantOptions} = {}): string {
      const tx = getTransactionDecoder().decode(getBase64Encoder().encode(base64));
      const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as {staticAccounts: string[]; header: {numSignerAccounts: number}; instructions: {programAddressIndex: number; accountIndices?: number[]; data?: Uint8Array}[]};
      const bytes = new Uint8Array(tx.messageBytes);
      const keys = msg.staticAccounts.map(String);
      const feePayer = keys[0]!;
      if (feePayer !== wallet.address) throw new Error(`fee payer ${feePayer} is not the signing wallet`);
      const sig = wallet.signBytes(bytes);
      const key = createPublicKey({key: Buffer.concat([SPKI_PREFIX, base58Decode(feePayer)!]), format: 'der', type: 'spki'});
      if (!verify(null, bytes, key, sig)) throw new Error('bad signature');
      const o: PlantOptions = {signers: keys.slice(0, msg.header.numSignerAccounts), transfers: [], memos: []};
      for (const ix of msg.instructions) {
        const program = keys[ix.programAddressIndex]!;
        const data = new Uint8Array(ix.data ?? []);
        const accts = (ix.accountIndices ?? []).map(i => keys[i]!);
        if (program === PROGRAMS.system && new DataView(data.buffer).getUint32(0, true) === 2) o.transfers!.push({from: accts[0]!, to: accts[1]!, lamports: Number(new DataView(data.buffer).getBigUint64(4, true))});
        else if (program === PROGRAMS.memo) o.memos!.push(new TextDecoder().decode(data));
        else throw new Error(`unexpected program ${program}`);
      }
      return record(base58Encode(sig), {...(opts.tamper ? opts.tamper(o) : o), ...(opts.err ? {err: opts.err} : {})});
    },
  };
}
export type FakeCluster = ReturnType<typeof createFakeCluster>;
