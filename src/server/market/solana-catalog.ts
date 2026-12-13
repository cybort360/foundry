// Solana on-chain datasets, read directly from Solana JSON-RPC (mainnet) through the server's
// read-only client. These need no CoinGecko key. Each entry follows the CoinGecko catalog contract
// (validated params, normalized fields, fixtures for demo mode) so Market Objects, the Market
// Explorer and the visual builder treat them like any other dataset.
import {SOLANA_ACCOUNT_FIELDS, SOLANA_HOLDER_FIELDS, SOLANA_SIGNATURE_FIELDS, SOLANA_TOKEN_FIELDS, SOLANA_WALLET_FIELDS} from '../../core/market/fields.ts';
import type {DatasetCell, FieldSpec} from '../../core/market/values.ts';
import type {NormalizedData} from '../../core/market/object.ts';
import {KNOWN_MINTS, LAMPORTS_PER_SOL, PROGRAM_LABEL, PROGRAMS, knownMint} from '../../core/solana/network.ts';
import {fixtureAddress, FIXTURE_ANCHOR, PayloadError, type CatalogEntry, type ParamSpec, type Params} from './catalog.ts';
import type {SolanaRpc} from '../providers/solana-rpc.ts';

const MIN = 60_000;
const DOCS = 'https://solana.com/docs/rpc/http';
const dataset = (fields: readonly FieldSpec[], rows: Record<string, DatasetCell>[], rejected = 0, observedAt: string | null = null): NormalizedData =>
  ({kind: 'dataset', dataset: {type: 'dataset', fields, rows: rows.map(r => Object.fromEntries(fields.map(fl => [fl.name, r[fl.name] ?? null])))}, rejected, observedAt});
const ui = (raw: string | number | undefined, decimals: number): number | null => {
  if (raw === undefined || raw === null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n / 10 ** decimals : null;
};
const addressParam = (name: string, label: string, description: string, required = true): ParamSpec => ({name, label, kind: 'address', required, description});
const base = {group: 'Solana on-chain' as const, family: 'solana' as const, docsUrl: DOCS, requires: 'demo' as const, mode: 'live' as const, shape: 'dataset' as const, providerMaxLagMs: null,
  window: () => ({kind: 'instant' as const, description: 'Current on-chain state at the confirmed commitment level'}),
  request: (p: Params) => ({path: 'solana-rpc', query: Object.fromEntries(Object.entries(p).map(([k, v]) => [k, String(v)]))})};

// ── Token mints ─────────────────────────────────────────────────────────────
interface ParsedAccount { owner: string; lamports: number; executable: boolean; space?: number; data: unknown }
interface MintInfo { decimals: number; supply: string; mintAuthority: string | null; freezeAuthority: string | null; isInitialized: boolean }

function mintRow(mint: string, acct: ParsedAccount | null): Record<string, DatasetCell> {
  const known = knownMint(mint);
  const parsed = (acct?.data as {parsed?: {type?: string; info?: MintInfo}} | undefined)?.parsed;
  const tokenProgram = acct?.owner === PROGRAMS.token || acct?.owner === PROGRAMS.token2022;
  const info = tokenProgram && parsed?.type === 'mint' ? parsed.info : undefined;
  return {id: mint, symbol: known?.symbol ?? '', name: known?.name ?? '', decimals: info?.decimals ?? null, supply: info ? ui(info.supply, info.decimals) : null,
    mint_authority: info?.mintAuthority ?? '', freeze_authority: info?.freezeAuthority ?? '', program: acct ? PROGRAM_LABEL[acct.owner] ?? acct.owner : '',
    verified: !!info?.isInitialized, coingecko_id: known?.coingeckoId ?? ''};
}

const tokens: CatalogEntry = {...base,
  id: 'solana.tokens', title: 'Solana token mints', path: 'getMultipleAccounts (jsonParsed)', subjectKind: 'token', fields: SOLANA_TOKEN_FIELDS,
  description: 'SPL token mints read from Solana mainnet: supply, decimals, mint and freeze authorities, and whether each address is a genuine initialized mint.',
  params: [{name: 'mints', label: 'Mint addresses', kind: 'addresses', required: false, max: 20, default: KNOWN_MINTS.map(m => m.mint).join(','), description: 'Comma-separated mint addresses (max 20). Default: the mints FOUNDRY knows (wSOL, USDC, USDT, BONK, JUP, WIF, PYTH).'}],
  notes: ['Supply is the on-chain mint supply, not circulating supply.', 'Symbols and names come from FOUNDRY\'s known-mint list; Token Metadata is not read.', '"Verified" means only that the address is an initialized mint owned by the Token or Token-2022 program — not that the token is legitimate or the one you intend.'],
  ttlMs: () => MIN,
  async load(rpc, p) {
    const mints = String(p.mints ?? tokens.params[0]!.default).split(',');
    const r = await rpc.call<{value: (ParsedAccount | null)[]}>('getMultipleAccounts', [mints, {encoding: 'jsonParsed', commitment: 'confirmed'}], {cache: true});
    return {mints, accounts: r.value};
  },
  normalize: payload => {
    const p = payload as {mints?: string[]; accounts?: (ParsedAccount | null)[]};
    if (!Array.isArray(p.mints) || !Array.isArray(p.accounts) || p.mints.length !== p.accounts.length) throw new PayloadError('expected one account per mint');
    return dataset(SOLANA_TOKEN_FIELDS, p.mints.map((m, i) => mintRow(m, p.accounts![i] ?? null)));
  },
  fixture: (p, rand) => {
    const n = String(p.mints ?? '').split(',').filter(Boolean).length || KNOWN_MINTS.length;
    const mints = Array.from({length: n}, (_, i) => fixtureAddress(7000 + i));
    return {mints, accounts: mints.map(() => ({owner: PROGRAMS.token, lamports: 1_461_600, executable: false, data: {parsed: {type: 'mint', info: {decimals: 6, supply: String(Math.round(rand() * 1e15)), mintAuthority: null, freezeAuthority: null, isInitialized: true}}}}))};
  },
};

// ── Largest token accounts ──────────────────────────────────────────────────
const largest: CatalogEntry = {...base,
  id: 'solana.largest_accounts', title: 'Largest token accounts', path: 'getTokenLargestAccounts + getTokenSupply', subjectKind: 'token', fields: SOLANA_HOLDER_FIELDS,
  description: 'The 20 largest token accounts of a mint and their share of supply.',
  params: [addressParam('mint', 'Mint address', 'SPL token mint address')],
  notes: ['Token accounts are not wallets: one wallet can own several token accounts, and exchange or program-owned accounts appear here.', 'Some public RPC endpoints refuse this method for very large mints.'],
  ttlMs: () => 5 * MIN,
  async load(rpc, p) {
    const [accounts, supply] = await Promise.all([
      rpc.call<{value: {address: string; amount: string; decimals: number}[]}>('getTokenLargestAccounts', [p.mint, {commitment: 'confirmed'}], {cache: true}),
      rpc.call<{value: {amount: string; decimals: number}}>('getTokenSupply', [p.mint, {commitment: 'confirmed'}], {cache: true}),
    ]);
    return {accounts: accounts.value, supply: supply.value};
  },
  normalize: payload => {
    const p = payload as {accounts?: {address: string; amount: string; decimals: number}[]; supply?: {amount: string; decimals: number}};
    if (!Array.isArray(p.accounts) || !p.supply) throw new PayloadError('expected accounts and supply');
    const total = Number(p.supply.amount);
    return dataset(SOLANA_HOLDER_FIELDS, p.accounts.map((a, i) => ({id: a.address, rank: i + 1, amount: ui(a.amount, a.decimals), share: total > 0 ? Math.round(Number(a.amount) / total * 1e6) / 1e4 : null})));
  },
  fixture: (_p, rand) => {
    const supply = 1e15;
    let left = supply * 0.6;
    return {supply: {amount: String(supply), decimals: 6}, accounts: Array.from({length: 20}, (_, i) => { const a = Math.round(left * (0.15 + rand() * 0.2)); left -= a; return {address: fixtureAddress(7100 + i), amount: String(a), decimals: 6}; }).sort((x, y) => Number(y.amount) - Number(x.amount))};
  },
};

// ── Any account ─────────────────────────────────────────────────────────────
const account: CatalogEntry = {...base,
  id: 'solana.account', title: 'Solana account', path: 'getAccountInfo', subjectKind: 'account', fields: SOLANA_ACCOUNT_FIELDS,
  description: 'Public state of any Solana address: SOL balance, owner program, whether it is a program, and its data size.',
  params: [addressParam('address', 'Address', 'Any Solana address')],
  notes: ['Account data itself is not returned, only its size.'],
  ttlMs: () => 30_000,
  async load(rpc, p) {
    const r = await rpc.call<{value: (ParsedAccount & {space: number}) | null}>('getAccountInfo', [p.address, {encoding: 'base64', dataSlice: {offset: 0, length: 0}, commitment: 'confirmed'}], {cache: true});
    return {address: p.address, account: r.value};
  },
  normalize: payload => {
    const p = payload as {address?: string; account?: (ParsedAccount & {space?: number}) | null};
    if (typeof p.address !== 'string') throw new PayloadError('expected an address');
    const a = p.account;
    return dataset(SOLANA_ACCOUNT_FIELDS, [{id: p.address, exists: !!a, sol: a ? a.lamports / LAMPORTS_PER_SOL : 0, owner: a?.owner ?? '', owner_label: a ? PROGRAM_LABEL[a.owner] ?? '' : '', executable: a?.executable ?? false, space: a?.space ?? 0}]);
  },
  fixture: (p, rand) => ({address: String(p.address), account: {owner: PROGRAMS.system, lamports: Math.round(rand() * 50 * LAMPORTS_PER_SOL), executable: false, space: 0, data: ['', 'base64']}}),
};

// ── Transaction references ──────────────────────────────────────────────────
const signatures: CatalogEntry = {...base,
  id: 'solana.signatures', title: 'Recent transactions', path: 'getSignaturesForAddress', subjectKind: 'account', fields: SOLANA_SIGNATURE_FIELDS,
  description: 'Signatures of the most recent confirmed transactions that touched an address, with status and memo.',
  params: [addressParam('address', 'Address', 'Any Solana address (wallet, mint, pool or program)'), {name: 'limit', label: 'Transactions', kind: 'int', required: false, default: 10, min: 1, max: 25, description: 'How many recent transactions (max 25)'}],
  notes: ['Transaction references only: amounts and instructions are shown in the FOUNDRY Solana inspector or Solana Explorer.'],
  ttlMs: () => 30_000,
  load: (rpc, p) => rpc.call('getSignaturesForAddress', [p.address, {limit: Number(p.limit ?? 10), commitment: 'confirmed'}], {cache: true}),
  normalize: payload => {
    if (!Array.isArray(payload)) throw new PayloadError('expected a list of signatures');
    let rejected = 0;
    const rows = (payload as {signature?: unknown; slot?: unknown; blockTime?: unknown; err?: unknown; memo?: unknown}[]).flatMap(s => {
      if (typeof s?.signature !== 'string' || typeof s.slot !== 'number') { rejected++; return []; }
      return [{id: s.signature, slot: s.slot, block_time: typeof s.blockTime === 'number' ? new Date(s.blockTime * 1000).toISOString() : null, status: s.err ? 'failed' : 'ok', memo: typeof s.memo === 'string' ? s.memo.slice(0, 200) : ''}];
    });
    return dataset(SOLANA_SIGNATURE_FIELDS, rows, rejected, rows[0]?.block_time ?? null);
  },
  fixture: (p, rand) => Array.from({length: Number(p.limit ?? 10)}, (_, i) => ({signature: fixtureAddress(7200 + i) + fixtureAddress(7300 + i), slot: 300_000_000 - i * 40, blockTime: Math.round((FIXTURE_ANCHOR - i * 17 * MIN) / 1000), err: rand() < 0.1 ? {InstructionError: [0, 'Custom']} : null, memo: null})),
};

// ── Wallet holdings ─────────────────────────────────────────────────────────
interface TokenAccount { pubkey: string; account: {data: {parsed: {info: {mint: string; tokenAmount: {amount: string; decimals: number}}}}} }
const walletTokens: CatalogEntry = {...base,
  id: 'solana.wallet_tokens', title: 'Wallet holdings', path: 'getBalance + getTokenAccountsByOwner (Token and Token-2022)', subjectKind: 'account', fields: SOLANA_WALLET_FIELDS,
  description: 'SOL and SPL token balances of a wallet address (public on-chain data). In published apps the viewer\'s own address is only used after they agree to share it.',
  params: [addressParam('owner', 'Wallet address', 'The wallet (owner) address')],
  notes: ['Balances are public on-chain data; reading them never needs a signature and cannot move funds.', 'Zero balances are omitted. Symbols come from FOUNDRY\'s known-mint list.'],
  ttlMs: () => 30_000,
  async load(rpc, p) {
    const [balance, legacy, t22] = await Promise.all([
      rpc.call<{value: number}>('getBalance', [p.owner, {commitment: 'confirmed'}]),
      rpc.call<{value: TokenAccount[]}>('getTokenAccountsByOwner', [p.owner, {programId: PROGRAMS.token}, {encoding: 'jsonParsed', commitment: 'confirmed'}]),
      rpc.call<{value: TokenAccount[]}>('getTokenAccountsByOwner', [p.owner, {programId: PROGRAMS.token2022}, {encoding: 'jsonParsed', commitment: 'confirmed'}]),
    ]);
    return {lamports: balance.value, accounts: [...legacy.value, ...t22.value]};
  },
  normalize: payload => {
    const p = payload as {lamports?: number; accounts?: TokenAccount[]};
    if (typeof p.lamports !== 'number' || !Array.isArray(p.accounts)) throw new PayloadError('expected a balance and token accounts');
    let rejected = 0;
    const rows: Record<string, DatasetCell>[] = [{id: 'native', symbol: 'SOL', amount: p.lamports / LAMPORTS_PER_SOL, decimals: 9, token_account: ''}];
    for (const a of p.accounts) {
      const info = a?.account?.data?.parsed?.info;
      if (!info?.mint || !info.tokenAmount) { rejected++; continue; }
      if (info.tokenAmount.amount === '0') continue;
      rows.push({id: info.mint, symbol: knownMint(info.mint)?.symbol ?? '', amount: ui(info.tokenAmount.amount, info.tokenAmount.decimals), decimals: info.tokenAmount.decimals, token_account: a.pubkey});
    }
    return dataset(SOLANA_WALLET_FIELDS, rows, rejected);
  },
  fixture: (_p, rand) => ({lamports: Math.round(rand() * 20 * LAMPORTS_PER_SOL), accounts: [0, 1, 2].map(i => ({pubkey: fixtureAddress(7400 + i), account: {data: {parsed: {info: {mint: fixtureAddress(7000 + i), tokenAmount: {amount: String(Math.round(rand() * 1e9)), decimals: 6}}}}}}))}),
};

export const SOLANA_CATALOG: readonly CatalogEntry[] = [tokens, largest, account, signatures, walletTokens];
export type {SolanaRpc};
