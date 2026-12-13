// Solana wallets through the Wallet Standard (@wallet-standard/app): any compliant wallet
// (Phantom, Solflare, Backpack, …) registers itself with the page, and FOUNDRY uses only the
// features it needs:
//   standard:connect                 read the account address
//   solana:signIn / solana:signMessage   sign the server's Sign-In With Solana challenge (no transaction)
//   solana:signAndSendTransaction    only when the user starts an attestation or a devnet payment,
//                                    after FOUNDRY has shown the exact recipients, amounts and network
// FOUNDRY never asks for a seed phrase or private key, and applications cannot reach the wallet.
// Wallets that only inject a legacy provider (window.solana) can still sign in, not send transactions.
import {chooseWallet} from './wallet-picker.ts';
export {isWalletSelectionCancelled} from './wallet-picker.ts';
import {getWallets} from '@wallet-standard/app';
import type {Wallet, WalletAccount} from '@wallet-standard/base';
import {base58Encode} from '../src/core/solana/base58.ts';
import {api, client, type CreatorSummary} from './api.ts';

const enc = new TextEncoder(), dec = new TextDecoder();
interface LegacyProvider { name?: string; isPhantom?: boolean; isSolflare?: boolean; isBackpack?: boolean; isGlow?: boolean; providers?: LegacyProvider[]; publicKey?: {toString(): string} | null; disconnect?(): Promise<void>; connect(): Promise<{publicKey?: {toString(): string}} | void>; signMessage(message: Uint8Array, encoding?: string): Promise<{signature: Uint8Array} | Uint8Array> }
type Feature<T> = T | undefined;
interface Features {
  'standard:disconnect'?: {disconnect(): Promise<void>};
  'standard:connect'?: {connect(input?: {silent?: boolean}): Promise<{accounts: readonly WalletAccount[]}>};
  'solana:signIn'?: {signIn(...inputs: object[]): Promise<readonly {account: WalletAccount; signedMessage: Uint8Array; signature: Uint8Array}[]>};
  'solana:signMessage'?: {signMessage(...inputs: {account: WalletAccount; message: Uint8Array}[]): Promise<readonly {signedMessage: Uint8Array; signature: Uint8Array}[]>};
  'solana:signAndSendTransaction'?: {signAndSendTransaction(...inputs: {account: WalletAccount; chain: string; transaction: Uint8Array; options?: {commitment?: string}}[]): Promise<readonly {signature: Uint8Array}[]>};
}
export interface WalletChoice { id: string; name: string; icon: string | null; standard: boolean; canSend: boolean }

const isSolana = (w: Wallet) => w.chains.some(c => c.startsWith('solana:')) && 'standard:connect' in w.features && ('solana:signMessage' in w.features || 'solana:signIn' in w.features);
const standardWallets = () => getWallets().get().filter(isSolana);
const feat = <K extends keyof Features>(w: Wallet, k: K): Feature<Features[K]> => (w.features as unknown as Features)[k];

function legacyWallets(): {id: string; name: string; provider: LegacyProvider}[] {
  const w = window as unknown as {phantom?: {solana?: LegacyProvider}; solflare?: LegacyProvider; backpack?: LegacyProvider; glowSolana?: LegacyProvider; trustwallet?: {solana?: LegacyProvider}; coin98?: {sol?: LegacyProvider}; solana?: LegacyProvider};
  const genericName = (p: LegacyProvider | undefined) => p?.isPhantom ? 'Phantom' : p?.isSolflare ? 'Solflare' : p?.isBackpack ? 'Backpack' : p?.isGlow ? 'Glow' : p?.name || 'Browser wallet';
  const candidates: [string, LegacyProvider | undefined][] = [
    ['Phantom', w.phantom?.solana], ['Solflare', w.solflare], ['Backpack', w.backpack], ['Glow', w.glowSolana],
    ['Trust Wallet', w.trustwallet?.solana], ['Coin98', w.coin98?.sol], [genericName(w.solana), w.solana],
    ...(w.solana?.providers ?? []).map((p, i): [string, LegacyProvider] => [genericName(p) === 'Browser wallet' ? `Browser wallet ${i + 1}` : genericName(p), p]),
  ];
  const seen = new Set<LegacyProvider>(), standardNames = new Set(standardWallets().map(p => p.name.toLowerCase()));
  return candidates.flatMap(([name, provider], i) => {
    if (!provider || typeof provider.connect !== 'function' || typeof provider.signMessage !== 'function' || seen.has(provider)) return [];
    seen.add(provider);
    return standardNames.has(name.toLowerCase()) ? [] : [{id: `legacy:${i}:${name}`, name, provider}];
  });
}

/** Every compatible registered wallet, plus distinct legacy injected providers. */
export function availableWallets(): WalletChoice[] {
  return [
    ...standardWallets().map(w => ({id: `standard:${w.name}`, name: w.name, icon: w.icon ?? null, standard: true, canSend: !!feat(w, 'solana:signAndSendTransaction')})),
    ...legacyWallets().map(w => ({id: w.id, name: w.name, icon: null, standard: false, canSend: false})),
  ].sort((a, b) => a.name.localeCompare(b.name));
}
export const onWalletsChanged = (fn: () => void) => {
  const offRegister = getWallets().on('register', fn), offUnregister = getWallets().on('unregister', fn);
  return () => { offRegister(); offUnregister(); };
};
export const walletProvider = () => availableWallets().length > 0;
const CHOICE_KEY = 'foundry:wallet-choice';
let selectedId: string | null = null;
function remembered() { try { return selectedId ?? sessionStorage.getItem(CHOICE_KEY); } catch { return selectedId; } }
function remember(id: string) { selectedId = id; try { sessionStorage.setItem(CHOICE_KEY, id); } catch { /* keep the in-memory choice */ } }
function forget() { selectedId = null; try { sessionStorage.removeItem(CHOICE_KEY); } catch { /* storage unavailable */ } }
export function selectedWalletName(): string | null { const id = remembered(); return id ? availableWallets().find(w => w.id === id)?.name ?? null : null; }

/** Provider cleanup is optional. App sign-out does not depend on extension cooperation. */
async function disconnectProvider(id: string | null): Promise<void> {
  if (!id) return;
  try {
    const standard = standardWallets().find(w => `standard:${w.name}` === id);
    if (standard) await feat(standard, 'standard:disconnect')?.disconnect();
    else await legacyWallets().find(w => w.id === id)?.provider.disconnect?.();
  } catch { /* the authenticated app session and remembered selection are managed separately */ }
}

export async function disconnectWallet(): Promise<void> {
  const previous = remembered();
  await client.logout();
  forget();
  await disconnectProvider(previous);
}

/** Change identity only after the newly selected wallet proves control. */
export async function switchWallet() {
  const previous = remembered();
  const choice = await chooseWallet(availableWallets, onWalletsChanged);
  try {
    const result = await signIn(choice.id);
    if (previous !== choice.id) await disconnectProvider(previous);
    return result;
  } catch (error) {
    if (previous) remember(previous); else forget();
    throw error;
  }
}


async function pickWallet(name?: string, prompt = false): Promise<WalletChoice> {
  const list = availableWallets();
  const id = name ?? (!prompt ? remembered() : null);
  if (id) {
    const choice = list.find(w => w.id === id || w.name === id);
    if (!choice) throw new Error('The selected wallet is unavailable. Sign in again to choose another wallet.');
    return choice;
  }
  if (list.length === 1) return list[0]!;
  return chooseWallet(availableWallets, onWalletsChanged);
}

async function connectChoice(choice: WalletChoice) {
  if (!choice.standard) {
    const provider = legacyWallets().find(w => w.id === choice.id)?.provider;
    if (!provider) throw new Error('The selected wallet is no longer available.');
    const response = await provider.connect();
    const publicKey = response?.publicKey ?? provider.publicKey;
    if (!publicKey) throw new Error('The wallet did not share a Solana account');
    const address = publicKey.toString();
    remember(choice.id);
    return {kind: 'legacy' as const, provider, address};
  }
  const wallet = standardWallets().find(w => `standard:${w.name}` === choice.id);
  if (!wallet) throw new Error('The selected wallet is no longer available.');
  const {accounts} = await feat(wallet, 'standard:connect')!.connect();
  const account = accounts.find(a => a.chains.some(c => c.startsWith('solana:')));
  if (!account) throw new Error('The wallet did not share a Solana account');
  remember(choice.id);
  return {kind: 'standard' as const, wallet, account};
}
async function connect(name?: string): Promise<{wallet: Wallet; account: WalletAccount}> {
  const choice = await pickWallet(name);
  if (!choice.standard) throw new Error(`${choice.name} supports sign-in only. Select a Wallet Standard wallet for transactions.`);
  const connected = await connectChoice(choice);
  if (connected.kind !== 'standard') throw new Error('A Wallet Standard connection is required.');
  return connected;
}

interface Challenge { nonce: string; message: string; input: Record<string, unknown> }

/** Signs a FOUNDRY challenge: `solana:signIn` when the wallet supports it, else `solana:signMessage`. */
async function signChallenge(wallet: Wallet, account: WalletAccount, ch: Challenge): Promise<{signature: string; signedMessage?: string}> {
  const signInFeature = feat(wallet, 'solana:signIn');
  if (signInFeature) {
    const [out] = await signInFeature.signIn(ch.input);
    if (!out || out.account.address !== account.address) throw new Error('The wallet signed with a different account');
    return {signature: base58Encode(out.signature), signedMessage: dec.decode(out.signedMessage)};
  }
  const [out] = await feat(wallet, 'solana:signMessage')!.signMessage({account, message: enc.encode(ch.message)});
  if (!out) throw new Error('The wallet did not sign');
  return {signature: base58Encode(out.signature)};
}

export async function signIn(name?: string) {
  const connection = await connectChoice(await pickWallet(name, true));
  if (connection.kind === 'legacy') {
    const {nonce, message} = await client.challenge(connection.address);
    const out = await connection.provider.signMessage(enc.encode(message), 'utf8');
    return client.verify(connection.address, nonce, base58Encode(out instanceof Uint8Array ? out : out.signature));
  }
  const {wallet, account} = connection;
  const ch = await api<Challenge>('/api/auth/challenge', {method: 'POST', body: JSON.stringify({wallet: account.address})});
  const signed = await signChallenge(wallet, account, ch);
  return api<{creator: CreatorSummary}>('/api/auth/verify', {method: 'POST', body: JSON.stringify({wallet: account.address, nonce: ch.nonce, ...signed})});
}

/** Links the wallet's current account to the signed-in FOUNDRY account (the wallet proves control by signing). */
export async function linkWallet(name?: string) {
  const connection = await connectChoice(await pickWallet(name, true));
  const address = connection.kind === 'legacy' ? connection.address : connection.account.address;
  const ch = await api<Challenge>('/api/auth/link/challenge', {method: 'POST', body: JSON.stringify({wallet: address})});
  const signed = connection.kind === 'legacy' ? await signLegacy(connection.provider, ch.message) : await signChallenge(connection.wallet, connection.account, ch);
  return api<{wallet: string}>('/api/auth/link', {method: 'POST', body: JSON.stringify({wallet: address, nonce: ch.nonce, ...signed})});
}
async function signLegacy(provider: LegacyProvider, message: string) {
  const out = await provider.signMessage(enc.encode(message), 'utf8');
  return {signature: base58Encode(out instanceof Uint8Array ? out : out.signature)};
}

/** Signs the server-built off-chain attestation statement (no transaction, no fee). */
export async function attest(publicationId: string) {
  const {message} = await client.attestationMessage(publicationId);
  const connection = await connectChoice(await pickWallet());
  if (connection.kind === 'legacy') return client.attest(publicationId, (await signLegacy(connection.provider, message)).signature);
  const signer = feat(connection.wallet, 'solana:signMessage');
  if (!signer) throw new Error(`${connection.wallet.name} does not support message signing.`);
  const [out] = await signer.signMessage({account: connection.account, message: enc.encode(message)});
  if (!out) throw new Error('The wallet did not sign');
  return client.attest(publicationId, base58Encode(out.signature));
}

/** The connected account's address, connecting first if needed. */
export async function connectedAddress(): Promise<string> { return (await connect()).account.address; }

/**
 * Hands a server-built, unsigned devnet transaction to the wallet, which shows it, signs it and
 * sends it. Returns the transaction signature. Only called after the user confirmed the preview.
 */
export async function signAndSend(base64: string, chain: 'solana:devnet'): Promise<string> {
  const {wallet, account} = await connect();
  const send = feat(wallet, 'solana:signAndSendTransaction');
  if (!send) throw new Error(`${wallet.name} cannot send transactions through the Wallet Standard`);
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  const [out] = await send.signAndSendTransaction({account, chain, transaction: bytes, options: {commitment: 'confirmed'}});
  if (!out) throw new Error('The wallet did not send the transaction');
  return base58Encode(out.signature);
}
