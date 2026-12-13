// Solana networks, identifiers and links. Isomorphic and dependency-free.
//
// A network is identified by its genesis hash, not by an RPC URL: the server checks the genesis hash
// of every RPC endpoint it uses for verification, so a misconfigured or malicious endpoint for the
// wrong cluster is rejected instead of trusted.
import {base58Decode, isSolanaAddress} from './base58.ts';

export const NETWORKS = {
  mainnet: {id: 'mainnet', chain: 'solana:mainnet', label: 'Solana mainnet-beta', genesisHash: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d', explorerCluster: null},
  devnet: {id: 'devnet', chain: 'solana:devnet', label: 'Solana devnet', genesisHash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG', explorerCluster: 'devnet'},
} as const;
export type NetworkId = keyof typeof NETWORKS;
export const isNetwork = (x: unknown): x is NetworkId => x === 'mainnet' || x === 'devnet';

/** A transaction signature is the base58 encoding of a 64-byte ed25519 signature. */
export const isSignature = (s: unknown): s is string => typeof s === 'string' && s.length >= 64 && s.length <= 90 && base58Decode(s)?.length === 64;
export {isSolanaAddress};

/** Well-known program ids (verified against the Solana docs and on-chain accounts). */
export const PROGRAMS = {
  system: '11111111111111111111111111111111',
  token: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  token2022: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  associatedToken: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  memo: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
  computeBudget: 'ComputeBudget111111111111111111111111111111',
} as const;
export const PROGRAM_LABEL: Record<string, string> = {
  [PROGRAMS.system]: 'System Program', [PROGRAMS.token]: 'SPL Token', [PROGRAMS.token2022]: 'Token-2022', [PROGRAMS.associatedToken]: 'Associated Token Account',
  [PROGRAMS.memo]: 'Memo Program', [PROGRAMS.computeBudget]: 'Compute Budget', BPFLoaderUpgradeab1e11111111111111111111111: 'BPF Upgradeable Loader',
};
export const LAMPORTS_PER_SOL = 1_000_000_000;

/** Solana Explorer link for an address or transaction on a network; null for anything malformed. */
export function explorerUrl(kind: 'address' | 'tx', id: string, network: NetworkId = 'mainnet'): string | null {
  if (kind === 'address' ? !isSolanaAddress(id) : !isSignature(id)) return null;
  const cluster = NETWORKS[network].explorerCluster;
  return `https://explorer.solana.com/${kind}/${id}${cluster ? `?cluster=${cluster}` : ''}`;
}

/**
 * Genuine SPL token mints on Solana mainnet. Each is checked on chain at request time (the account
 * must be owned by the Token or Token-2022 program and be an initialized mint) before FOUNDRY marks
 * it verified; this list only maps CoinGecko ids to the mints FOUNDRY knows about.
 */
export const KNOWN_MINTS: readonly {mint: string; symbol: string; name: string; coingeckoId: string}[] = [
  {mint: 'So11111111111111111111111111111111111111112', symbol: 'wSOL', name: 'Wrapped SOL', coingeckoId: 'solana'},
  {mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'USDC', name: 'USD Coin', coingeckoId: 'usd-coin'},
  {mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', symbol: 'USDT', name: 'Tether USD', coingeckoId: 'tether'},
  {mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', symbol: 'BONK', name: 'Bonk', coingeckoId: 'bonk'},
  {mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', symbol: 'JUP', name: 'Jupiter', coingeckoId: 'jupiter-exchange-solana'},
  {mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', symbol: 'WIF', name: 'dogwifhat', coingeckoId: 'dogwifcoin'},
  {mint: 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3', symbol: 'PYTH', name: 'Pyth Network', coingeckoId: 'pyth-network'},
];
export const knownMint = (mint: string) => KNOWN_MINTS.find(m => m.mint === mint) ?? null;
export const mintForCoin = (coingeckoId: string) => KNOWN_MINTS.find(m => m.coingeckoId === coingeckoId)?.mint ?? null;

// ── Memos ──────────────────────────────────────────────────────────────────
// FOUNDRY records attestations and payment references with the SPL Memo program: no custom
// program is deployed. Memos are public and permanent, so they hold identifiers and hashes only.

export interface AttestationFields { publication: string; contentHash: string; app: string | null; version: number | null; creator: string }

/** `foundry:attest:v1 pub=<uuid> hash=sha256:<hex> app=<slug>@<n> creator=<wallet>` (≤ 230 bytes). */
export function attestationMemo(a: AttestationFields): string {
  return `foundry:attest:v1 pub=${a.publication} hash=${a.contentHash} app=${a.app && a.version ? `${a.app}@${a.version}` : '-'} creator=${a.creator}`;
}
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ATTEST_RE = new RegExp(`^foundry:attest:v1 pub=(${UUID}) hash=(sha256:[0-9a-f]{64}) app=(-|[a-z0-9-]{3,64}@[1-9][0-9]{0,5}) creator=([1-9A-HJ-NP-Za-km-z]{32,44})$`);
export function parseAttestationMemo(memo: string): AttestationFields | null {
  const m = ATTEST_RE.exec(memo);
  if (!m || !isSolanaAddress(m[4])) return null;
  const [app, version] = m[3] === '-' ? [null, null] : [m[3]!.split('@')[0]!, Number(m[3]!.split('@')[1])];
  return {publication: m[1]!, contentHash: m[2]!, app, version, creator: m[4]!};
}

export const paymentMemo = (intentId: string) => `foundry:pay:v1 intent=${intentId}`;
