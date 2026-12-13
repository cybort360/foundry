// Wallet authentication. FOUNDRY never sees a private key or seed phrase: the server issues a
// Sign-In With Solana challenge, the wallet signs it, and the server checks the ed25519 signature.
//
// Every challenge is server-generated, bound to one wallet, one purpose (sign in, or link to one
// signed-in account), the site's domain and a chain, expires after five minutes and is deleted
// when it is used (atomically), so a captured signature cannot be replayed.
import {randomBytes} from 'node:crypto';
import {isSolanaAddress} from '../../core/solana/base58.ts';
import {AppError, badRequest} from '../errors.ts';
import {sha256Hex} from '../hash.ts';
import {ConstraintError} from '../persistence/repo.ts';
import type {Challenge, Creator, Store} from '../persistence/types.ts';
import {signInFields, signInMessage, signInMismatch, type ChallengePurpose, type SignInFields} from './messages.ts';
import {verifyWalletSignature} from './solana-signature.ts';

export const SESSION_COOKIE = 'foundry_session';
export const CHALLENGE_TTL_MS = 5 * 60_000;
export const MAX_LINKED_WALLETS = 5;

export interface AuthOptions { sessionTtlMs: number; adminWallets: Set<string>; now?: () => Date }
export interface SignedChallenge { wallet?: unknown; nonce?: unknown; signature?: unknown; signedMessage?: unknown }

export const shortWallet = (w: string) => `${w.slice(0, 4)}…${w.slice(-4)}`;
const unauth = (message: string) => new AppError(401, 'unauthenticated', message);

export function createAuthService(store: Store, opts: AuthOptions) {
  const now = opts.now ?? (() => new Date());
  const {repo} = store;

  /** The account a wallet identifies: its own sign-in wallet, or a wallet linked to it. */
  async function accountOf(wallet: string): Promise<Creator | null> {
    const own = await store.getCreatorByWallet(wallet);
    if (own) return own;
    const link = await repo.get('walletLinks', {wallet});
    return link ? store.getCreator(link.creatorId) : null;
  }

  async function issue(purpose: ChallengePurpose, wallet: unknown, origin: string, account?: Creator) {
    if (!isSolanaAddress(wallet)) throw badRequest('Invalid Solana wallet address');
    const issued = now(), expires = new Date(issued.getTime() + CHALLENGE_TTL_MS);
    const nonce = randomBytes(16).toString('hex'); // SIWS nonces are alphanumeric
    const fields = signInFields({purpose, domain: new URL(origin).host, origin, wallet, nonce, issuedAt: issued.toISOString(), expiresAt: expires.toISOString(), ...(account ? {account: account.id} : {})});
    const message = signInMessage(fields);
    await store.createChallenge({nonce, wallet, message, purpose, creatorId: account?.id ?? null, createdAt: issued.toISOString(), expiresAt: expires.toISOString()});
    // `input` is what the Wallet Standard `solana:signIn` feature takes; `message` is what `solana:signMessage` signs.
    return {nonce, message, input: fields, expiresAt: expires.toISOString()};
  }

  /** Consumes the challenge (single use) and verifies the signature; throws on any mismatch. */
  async function check(purpose: ChallengePurpose, input: SignedChallenge, account?: Creator): Promise<Challenge & {wallet: string}> {
    if (!isSolanaAddress(input.wallet) || typeof input.nonce !== 'string' || typeof input.signature !== 'string') throw badRequest('wallet, nonce and signature are required');
    if (input.signedMessage !== undefined && (typeof input.signedMessage !== 'string' || input.signedMessage.length > 2000)) throw badRequest('signedMessage must be text');
    // Consumed before any check: a failed attempt burns the challenge, so signatures cannot be probed.
    const challenge = await store.consumeChallenge(input.nonce, now());
    if (!challenge || challenge.wallet !== input.wallet) throw unauth('Challenge is invalid, expired or already used');
    if ((challenge.purpose ?? 'signin') !== purpose) throw unauth('This challenge was issued for a different purpose');
    if (purpose === 'link' && challenge.creatorId !== account?.id) throw unauth('This link challenge was issued to a different account');
    // A wallet's `solana:signIn` builds the text itself; it must carry exactly the issued fields.
    let signed = challenge.message;
    if (typeof input.signedMessage === 'string' && input.signedMessage !== challenge.message) {
      const fields = signInFieldsOf(challenge);
      const why = fields ? signInMismatch(input.signedMessage, fields) : 'Challenge is not a Sign-In With Solana message';
      if (why) throw unauth(why);
      signed = input.signedMessage;
    }
    if (!verifyWalletSignature(input.wallet, signed, input.signature)) throw unauth('Signature does not match this wallet');
    return challenge as Challenge & {wallet: string};
  }

  return {
    accountOf,

    /** Issues a single-use sign-in challenge bound to the wallet and the site origin. */
    challenge: (wallet: unknown, origin: string) => issue('signin', wallet, origin),

    /** Verifies a signed challenge, creating the creator account on first sign-in. */
    async verify(input: SignedChallenge): Promise<{token: string; creator: Creator; expiresAt: string}> {
      const c = await check('signin', input);
      let creator = await accountOf(c.wallet);
      if (!creator) {
        const role = opts.adminWallets.has(c.wallet) ? 'admin' : 'creator';
        creator = await store.createCreator({wallet: c.wallet, displayName: `Creator ${shortWallet(c.wallet)}`, bio: '', role});
      } else if (creator.wallet === c.wallet) {
        // Admin rights follow the account's own wallet only, never a linked one.
        const role = opts.adminWallets.has(c.wallet) ? 'admin' : 'creator';
        if (creator.role !== role) creator = (await store.updateCreator(creator.id, {role})) ?? creator;
      }
      // Suspended accounts can still sign in (to read their data and appeal); every write checks status.
      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(now().getTime() + opts.sessionTtlMs).toISOString();
      // Only a hash of the token is stored: a database leak does not leak usable sessions.
      await store.createSession({tokenHash: sha256Hex(token), creatorId: creator.id, createdAt: now().toISOString(), expiresAt});
      return {token, creator, expiresAt};
    },

    /** Challenge to link another wallet to the signed-in account. The wallet must prove control by signing. */
    async linkChallenge(actor: Creator | null, wallet: unknown, origin: string) {
      if (!actor) throw unauth('Sign in first');
      if (isSolanaAddress(wallet)) await assertLinkable(actor, wallet);
      return issue('link', wallet, origin, actor);
    },

    async link(actor: Creator | null, input: SignedChallenge) {
      if (!actor) throw unauth('Sign in first');
      const c = await check('link', input, actor);
      await assertLinkable(actor, c.wallet);
      try {
        return await repo.insert('walletLinks', {wallet: c.wallet, creatorId: actor.id, linkedAt: now().toISOString()});
      } catch (e) {
        if (e instanceof ConstraintError) throw new AppError(409, 'conflict', 'This wallet already belongs to an account');
        throw e;
      }
    },

    async unlink(actor: Creator | null, wallet: string) {
      if (!actor) throw unauth('Sign in first');
      const n = await repo.remove('walletLinks', {wallet, creatorId: actor.id});
      if (!n) throw new AppError(404, 'not_found', 'This wallet is not linked to your account');
      return {ok: true};
    },

    async wallets(actor: Creator) {
      const links = await repo.find('walletLinks', {creatorId: actor.id}, {order: [['linkedAt', 'asc']]});
      return [{wallet: actor.wallet, primary: true, linkedAt: actor.createdAt}, ...links.map(l => ({wallet: l.wallet, primary: false, linkedAt: l.linkedAt}))];
    },

    /** Every wallet that speaks for an account (its own and its linked wallets). */
    async walletsOf(creatorId: string): Promise<string[]> {
      const c = await store.getCreator(creatorId);
      if (!c) return [];
      return [c.wallet, ...(await repo.find('walletLinks', {creatorId})).map(l => l.wallet)];
    },

    async resolve(token: string | undefined): Promise<Creator | null> {
      if (!token || token.length > 100) return null;
      const session = await store.getSession(sha256Hex(token));
      if (!session) return null;
      if (Date.parse(session.expiresAt) <= now().getTime()) { await store.deleteSession(session.tokenHash); return null; }
      return store.getCreator(session.creatorId);
    },

    async logout(token: string | undefined) { if (token) await store.deleteSession(sha256Hex(token)); },
  };

  /** A wallet can be linked only if no account uses it: linking never moves a wallet between accounts. */
  async function assertLinkable(actor: Creator, wallet: string) {
    const owner = await accountOf(wallet);
    if (owner?.id === actor.id) throw new AppError(409, 'conflict', 'This wallet is already on your account');
    if (owner) throw new AppError(409, 'conflict', 'This wallet already belongs to another account');
    if ((await repo.count('walletLinks', {creatorId: actor.id})) >= MAX_LINKED_WALLETS) throw new AppError(409, 'conflict', `At most ${MAX_LINKED_WALLETS} linked wallets`);
  }
}
export type AuthService = ReturnType<typeof createAuthService>;

/** Rebuilds the issued SIWS fields from a stored challenge message. */
function signInFieldsOf(c: Challenge): SignInFields | null {
  const lines = c.message.split('\n');
  const get = (k: string) => lines.find(l => l.startsWith(`${k}: `))?.slice(k.length + 2);
  const resources = c.message.includes('\nResources:\n') ? c.message.split('\nResources:\n')[1]!.split('\n').map(l => l.replace(/^- /, '')) : undefined;
  const domain = lines[0]?.replace(/ wants you to sign in with your Solana account:$/, '');
  const [uri, nonce, issuedAt, expirationTime, chainId] = [get('URI'), get('Nonce'), get('Issued At'), get('Expiration Time'), get('Chain ID')];
  if (!domain || !uri || !nonce || !issuedAt || !expirationTime || !chainId) return null;
  return {domain, address: c.wallet, statement: lines[3] ?? '', uri, version: '1', chainId, nonce, issuedAt, expirationTime, ...(resources ? {resources} : {})};
}
