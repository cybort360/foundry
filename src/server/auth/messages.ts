// Human-readable messages users sign with their wallet. Formats are versioned by their first line;
// changing them invalidates outstanding challenges only, never stored attestations.

import {createSignInMessageText, parseSignInMessageText} from '@solana/wallet-standard-util';

/** Chain bound into every sign-in message. Identity is not tied to a payment network. */
export const IDENTITY_CHAIN = 'mainnet';

export type ChallengePurpose = 'signin' | 'link';
const STATEMENT: Record<ChallengePurpose, (account?: string) => string> = {
  signin: () => 'Sign in to FOUNDRY. This request will not trigger a blockchain transaction or cost any fees.',
  link: account => `Link this wallet to FOUNDRY account ${account}. This request will not trigger a blockchain transaction or cost any fees.`,
};

/** Sign-In With Solana input (the `solana:signIn` Wallet Standard feature takes exactly these fields). */
export interface SignInFields { domain: string; address: string; statement: string; uri: string; version: '1'; chainId: string; nonce: string; issuedAt: string; expirationTime: string; resources?: string[] }

export function signInFields(p: {purpose: ChallengePurpose; domain: string; origin: string; wallet: string; nonce: string; issuedAt: string; expiresAt: string; account?: string}): SignInFields {
  return {domain: p.domain, address: p.wallet, statement: STATEMENT[p.purpose](p.account), uri: p.origin, version: '1', chainId: IDENTITY_CHAIN, nonce: p.nonce, issuedAt: p.issuedAt, expirationTime: p.expiresAt,
    ...(p.purpose === 'link' ? {resources: [`foundry:account:${p.account}`]} : {})};
}

/** The exact ABNF text of a Sign-In With Solana message (identical to what wallets build from the fields). */
export const signInMessage = (f: SignInFields): string => createSignInMessageText(f);

/**
 * Checks a message a wallet actually signed (the `signedMessage` of `solana:signIn`) against the
 * issued challenge. Wallets build the text themselves, so the fields are compared, not the bytes;
 * any difference (another domain, nonce, account, chain or expiry) is a rejection with its reason.
 */
export function signInMismatch(signed: string, expected: SignInFields): string | null {
  const got = parseSignInMessageText(signed);
  if (!got) return 'The signed message is not a Sign-In With Solana message';
  if (got.chainId !== undefined && got.chainId !== expected.chainId && got.chainId !== `solana:${expected.chainId}`) return `Wrong network: the message is for ${got.chainId}, expected ${expected.chainId}`;
  for (const k of ['domain', 'address', 'statement', 'uri', 'version', 'nonce', 'issuedAt', 'expirationTime'] as const) {
    if ((got[k] ?? undefined) !== expected[k]) return `The signed message has a different ${k}`;
  }
  if (JSON.stringify(got.resources ?? []) !== JSON.stringify(expected.resources ?? [])) return 'The signed message has different resources';
  return null;
}

/** Off-chain provenance statement binding a creator wallet to an exact published specification. */
export function attestationMessage(p: {id: string; contentHash: string; parent: string | null; wallet: string}): string {
  return [
    'FOUNDRY publication attestation v1',
    `Publication: ${p.id}`,
    `Content: ${p.contentHash}`,
    `Parent: ${p.parent ?? 'none'}`,
    `Creator: ${p.wallet}`,
    '',
    'I authored this published version. Signing does not create a blockchain transaction.',
  ].join('\n');
}
