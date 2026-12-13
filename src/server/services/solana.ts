// Solana integration: on-chain publication attestations, devnet creator payments, and a read-only
// inspector for public on-chain data.
//
// Nothing here signs or sends a transaction. FOUNDRY builds an unsigned transaction, the user's
// wallet signs and sends it, and the server then reads the confirmed transaction back from the
// network (whose genesis hash it checks) and verifies every field before recording anything.
import {randomUUID} from 'node:crypto';
import {attestationMemo, explorerUrl, isSignature, isSolanaAddress, knownMint, LAMPORTS_PER_SOL, NETWORKS, parseAttestationMemo, paymentMemo, PROGRAM_LABEL, PROGRAMS, type AttestationFields, type NetworkId} from '../../core/solana/network.ts';
import {AppError, badRequest, forbidden, notFound} from '../errors.ts';
import {contentHash} from '../hash.ts';
import {ConstraintError, type Repo, type Row} from '../persistence/repo.ts';
import type {Creator, Publication, Store} from '../persistence/types.ts';
import {memosOf, signersOf, solTransfersOf, type ParsedTransaction, type SolanaRpc} from '../providers/solana-rpc.ts';
import {memoTransaction, paymentTransaction, type Lifetime} from '../solana/transactions.ts';
import {split, SPLITS} from './ecosystem/commerce.ts';
import type {AccountService} from './ecosystem/accounts.ts';

export const INTENT_TTL_MS = 10 * 60_000;
/** Devnet SOL bounds, in lamports (kept below 2^31 so payment records fit their integer columns). */
export const LAMPORTS = {price: {min: 1_000_000, max: 2_000_000_000}, tip: {min: 1_000_000, max: 1_000_000_000}};
export const ESTIMATED_FEE_LAMPORTS = 5_000;

export const PROVENANCE_DISCLAIMER = 'An attestation proves only that the creator\'s wallet recorded this exact specification hash on Solana devnet at that time. It does not prove that any market data is accurate, that the application\'s calculations are correct, or that the application is safe to rely on.';

export interface SolanaDeps {
  attestations: 'off' | 'devnet';
  marketplaceMode: 'off' | 'devnet-demo' | 'devnet';
  treasuryWallet: string | null;
  /** Mainnet client for the public inspector. */
  mainnet: SolanaRpc;
  /** Devnet client for attestations and payments. */
  devnet: SolanaRpc;
  walletsOf(creatorId: string): Promise<string[]>;
  accounts: AccountService;
  now?: () => Date;
}

/** One check of a verification, reported so anyone can see exactly what was compared. */
export interface Check { name: string; ok: boolean; detail: string }
const verdict = (checks: Check[]) => ({valid: checks.every(c => c.ok), checks});
const fail = (status: number, message: string, checks?: Check[]) => new AppError(status, 'verification_failed', message, {...(checks ? {details: checks} : {})});

export function createSolanaService(store: Store, deps: SolanaDeps) {
  const {repo} = store;
  const now = deps.now ?? (() => new Date());
  const iso = () => now().toISOString();

  async function lifetime(rpc: SolanaRpc): Promise<Lifetime> {
    await rpc.assertNetwork();
    const r = await rpc.call<{value: {blockhash: string; lastValidBlockHeight: number}}>('getLatestBlockhash', [{commitment: 'confirmed'}]);
    if (typeof r?.value?.blockhash !== 'string') throw new AppError(502, 'rpc_unavailable', 'Could not read a recent blockhash');
    return r.value;
  }

  /** Reads a confirmed transaction from a network whose genesis hash has been checked. Null if not found yet. */
  async function readTx(rpc: SolanaRpc, signature: string): Promise<ParsedTransaction | null> {
    if (!isSignature(signature)) throw badRequest('Invalid transaction signature');
    await rpc.assertNetwork();
    return rpc.getTransaction(signature);
  }

  // ── Publication attestations ──────────────────────────────────────────────

  async function attestationFields(p: Publication, wallet: string): Promise<AttestationFields> {
    const v = await repo.get('applicationVersions', {publicationId: p.id});
    const app = v ? await repo.get('applications', {id: v.applicationId}) : null;
    return {publication: p.id, contentHash: p.contentHash, app: app?.slug ?? null, version: v?.number ?? null, creator: wallet};
  }

  async function ownPublication(actor: Creator | null, id: string) {
    if (!actor) throw new AppError(401, 'unauthenticated', 'Sign in first');
    if (deps.attestations === 'off') throw forbidden('On-chain attestations are disabled on this server');
    const p = /^[0-9a-f-]{36}$/i.test(id) ? await store.getPublication(id) : null;
    if (!p || p.status === 'removed') throw notFound('Publication not found');
    if (p.creatorId !== actor.id) throw forbidden('Only the creator can attest this version');
    return p;
  }

  /**
   * Verifies an attestation transaction against a publication. Every check is independent of
   * FOUNDRY's database except "creator wallet", which needs the account's wallet list.
   */
  async function verifyAttestationTx(p: Publication, tx: ParsedTransaction | null, signature: string): Promise<{checks: Check[]; memo: AttestationFields | null; tx: ParsedTransaction | null}> {
    const checks: Check[] = [];
    const recomputed = contentHash(p.spec);
    checks.push({name: 'Canonical hash', ok: recomputed === p.contentHash, detail: `sha256 of the canonical JSON specification is ${recomputed}`});
    checks.push({name: 'Network', ok: true, detail: `Read from ${NETWORKS.devnet.label} (genesis ${NETWORKS.devnet.genesisHash})`});
    if (!tx) { checks.push({name: 'Transaction', ok: false, detail: `Transaction ${signature} was not found at the confirmed commitment level`}); return {checks, memo: null, tx}; }
    checks.push({name: 'Transaction succeeded', ok: !tx.meta?.err, detail: tx.meta?.err ? `Failed on chain: ${JSON.stringify(tx.meta.err)}` : `Confirmed in slot ${tx.slot}`});
    const memos = memosOf(tx).map(parseAttestationMemo).filter((m): m is AttestationFields => !!m);
    const memo = memos.length === 1 ? memos[0]! : null;
    checks.push({name: 'Attestation memo', ok: !!memo, detail: memo ? attestationMemo(memo) : memos.length > 1 ? 'More than one FOUNDRY attestation memo' : 'No FOUNDRY attestation memo (SPL Memo program)'});
    if (!memo) return {checks, memo, tx};
    const expected = await attestationFields(p, memo.creator);
    checks.push({name: 'Publication', ok: memo.publication === p.id, detail: `Memo names ${memo.publication}`});
    checks.push({name: 'Specification hash', ok: memo.contentHash === recomputed, detail: memo.contentHash === recomputed ? 'Memo hash equals the recomputed hash of the immutable specification' : `Memo hash ${memo.contentHash} differs from ${recomputed}`});
    checks.push({name: 'Version', ok: memo.app === expected.app && memo.version === expected.version, detail: `Memo names ${memo.app ? `${memo.app}@${memo.version}` : 'no application version'}; FOUNDRY records ${expected.app ? `${expected.app}@${expected.version}` : 'none'}`});
    const signed = signersOf(tx).includes(memo.creator);
    checks.push({name: 'Signed by creator wallet', ok: signed, detail: signed ? `${memo.creator} signed the transaction` : `${memo.creator} did not sign the transaction`});
    const wallets = p.creatorId ? await deps.walletsOf(p.creatorId) : [];
    checks.push({name: 'Creator wallet', ok: wallets.includes(memo.creator), detail: wallets.includes(memo.creator) ? 'The wallet belongs to the publication\'s creator account' : 'The wallet is not one of the creator\'s FOUNDRY wallets'});
    return {checks, memo, tx};
  }

  const attestationView = (a: Row<'solanaAttestations'>) => ({network: a.network, signature: a.signature, wallet: a.wallet, slot: a.slot, blockTime: a.blockTime, memo: a.memo, verifiedAt: a.verifiedAt,
    explorerUrl: explorerUrl('tx', a.signature, a.network as NetworkId)});

  // ── Payments ──────────────────────────────────────────────────────────────

  const paymentsOn = () => {
    if (deps.marketplaceMode !== 'devnet') throw forbidden('Devnet payments are disabled on this server');
    if (!deps.treasuryWallet) throw new AppError(500, 'internal', 'No platform treasury wallet configured');
    return deps.treasuryWallet;
  };

  function preview(i: Row<'paymentIntents'>) {
    return {id: i.id, kind: i.kind, status: i.status, network: i.network, chain: NETWORKS.devnet.chain, payer: i.payerWallet,
      recipients: [{role: 'creator', wallet: i.creatorWallet, lamports: i.creatorLamports, sol: i.creatorLamports / LAMPORTS_PER_SOL}, {role: 'platform', wallet: i.treasuryWallet, lamports: i.platformLamports, sol: i.platformLamports / LAMPORTS_PER_SOL}],
      totalLamports: i.amountLamports, totalSol: i.amountLamports / LAMPORTS_PER_SOL, platformFeeBps: Math.round(i.platformLamports / i.amountLamports * 10_000), estimatedNetworkFeeLamports: ESTIMATED_FEE_LAMPORTS,
      memo: paymentMemo(i.id), createdAt: i.createdAt, expiresAt: i.expiresAt, signature: i.signature, confirmedAt: i.confirmedAt, failureReason: i.failureReason,
      explorerUrl: i.signature ? explorerUrl('tx', i.signature, 'devnet') : null, listingId: i.listingId, applicationId: i.applicationId};
  }

  /** Every check a payment transaction must pass before an entitlement or tip is recorded. */
  function verifyPaymentTx(i: Row<'paymentIntents'>, tx: ParsedTransaction): Check[] {
    const transfers = solTransfersOf(tx);
    const to = (w: string) => transfers.filter(t => t.destination === w && t.source === i.payerWallet).reduce((s, t) => s + t.lamports, 0);
    const others = transfers.filter(t => !(t.source === i.payerWallet && (t.destination === i.creatorWallet || t.destination === i.treasuryWallet)));
    const feePayer = tx.transaction.message.accountKeys[0];
    const memos = memosOf(tx);
    return [
      {name: 'Transaction succeeded', ok: !tx.meta?.err, detail: tx.meta?.err ? `Failed on chain: ${JSON.stringify(tx.meta.err)}` : `Confirmed in slot ${tx.slot}`},
      {name: 'Payer', ok: feePayer?.pubkey === i.payerWallet && !!feePayer.signer, detail: `Fee payer ${feePayer?.pubkey ?? 'none'}; expected ${i.payerWallet}`},
      {name: 'Payment reference', ok: memos.filter(m => m === paymentMemo(i.id)).length === 1, detail: memos.length ? `Memo: ${memos.join(' | ').slice(0, 200)}` : 'No memo'},
      {name: 'Creator transfer', ok: to(i.creatorWallet) === i.creatorLamports, detail: `${to(i.creatorWallet)} lamports to ${i.creatorWallet}; expected ${i.creatorLamports}`},
      {name: 'Platform transfer', ok: to(i.treasuryWallet) === i.platformLamports, detail: `${to(i.treasuryWallet)} lamports to ${i.treasuryWallet}; expected ${i.platformLamports}`},
      {name: 'No other transfers', ok: others.length === 0, detail: others.length ? `Unexpected transfer${others.length > 1 ? 's' : ''} to ${others.map(t => t.destination).join(', ')}` : 'Only the two expected transfers'},
    ];
  }

  /** Records a verified payment once: the intent, its immutable record and (for purchases) the entitlement. */
  async function settle(i: Row<'paymentIntents'>, signature: string, reconciled: boolean) {
    return repo.tx(async (r: Repo) => {
      const cur = (await r.get('paymentIntents', {id: i.id}))!;
      if (cur.status === 'confirmed') {
        if (cur.signature !== signature) throw new AppError(409, 'conflict', 'This payment was already confirmed by another transaction');
        return cur;
      }
      const t = iso();
      const [updated] = await r.update('paymentIntents', {id: i.id, status: cur.status}, {status: 'confirmed', signature, confirmedAt: t, updatedAt: t, failureReason: reconciled && cur.status !== 'pending' ? `Payment arrived after the intent was ${cur.status}; honoured` : null});
      if (!updated) throw new AppError(409, 'conflict', 'The payment changed while it was being confirmed; try again');
      await r.insert('paymentRecords', {id: randomUUID(), kind: i.kind, listingId: i.listingId, applicationId: i.applicationId, payerId: i.payerId, payeeId: i.payeeId,
        amountMinor: i.amountLamports, creatorShareMinor: i.creatorLamports, platformShareMinor: i.platformLamports, currency: 'SOL', network: 'devnet', status: 'confirmed', txSignature: signature, intentId: i.id, createdAt: t});
      return updated;
    });
  }

  async function confirmIntent(i: Row<'paymentIntents'>, signature: string, reconciled = false) {
    if (i.status === 'confirmed') {
      if (i.signature === signature) return {intent: preview(i), checks: [] as Check[], duplicate: true};
      throw new AppError(409, 'conflict', 'This payment was already confirmed by another transaction');
    }
    const used = await repo.get('paymentIntents', {signature});
    if (used && used.id !== i.id) throw new AppError(409, 'conflict', 'This transaction already confirmed a different payment');
    if (await repo.get('paymentRecords', {txSignature: signature})) throw new AppError(409, 'conflict', 'This transaction was already recorded');
    const tx = await readTx(deps.devnet, signature);
    if (!tx) throw new AppError(409, 'conflict', 'The transaction is not confirmed yet. Try again in a few seconds.', {details: [{name: 'Transaction', ok: false, detail: 'Not found at the confirmed commitment level'}]});
    const checks = verifyPaymentTx(i, tx);
    if (!checks.every(c => c.ok)) throw fail(422, `Payment verification failed: ${checks.filter(c => !c.ok).map(c => c.name).join(', ')}`, checks);
    try {
      return {intent: preview(await settle(i, signature, reconciled)), checks, duplicate: false};
    } catch (e) {
      // Two confirmations raced: the loser sees the winner's record and returns it unchanged.
      if (e instanceof ConstraintError) {
        const cur = await repo.get('paymentIntents', {id: i.id});
        if (cur?.status === 'confirmed' && cur.signature === signature) return {intent: preview(cur), checks, duplicate: true};
        throw new AppError(409, 'conflict', 'This transaction was already recorded');
      }
      throw e;
    }
  }

  async function ownIntent(actor: Creator | null, id: string) {
    if (!actor) throw new AppError(401, 'unauthenticated', 'Sign in first');
    const i = /^[0-9a-f-]{36}$/i.test(id) ? await repo.get('paymentIntents', {id}) : null;
    if (!i || i.payerId !== actor.id) throw notFound('Payment not found');
    return i;
  }

  /** Looks for a transaction that paid an intent, using the memo index of the payer's recent signatures. */
  async function findPayment(i: Row<'paymentIntents'>): Promise<string | null> {
    if (i.signature) return i.signature;
    await deps.devnet.assertNetwork();
    const sigs = await deps.devnet.call<{signature: string; memo: string | null; err: unknown}[]>('getSignaturesForAddress', [i.payerWallet, {limit: 50, commitment: 'confirmed'}]);
    return sigs.find(s => !s.err && typeof s.memo === 'string' && s.memo.includes(paymentMemo(i.id)))?.signature ?? null;
  }

  async function reconcileOne(i: Row<'paymentIntents'>): Promise<{id: string; status: string; note: string}> {
    if (i.status === 'confirmed') return {id: i.id, status: i.status, note: 'Already confirmed'};
    const sig = await findPayment(i);
    if (sig) {
      try {
        const r = await confirmIntent(i, sig, true);
        return {id: i.id, status: r.intent.status, note: `Confirmed from transaction ${sig}`};
      } catch (e) {
        if (!(e instanceof AppError) || e.status >= 500) throw e;
        await repo.update('paymentIntents', {id: i.id, status: i.status}, {failureReason: e.message.slice(0, 300), updatedAt: iso()});
        return {id: i.id, status: i.status, note: e.message};
      }
    }
    if (i.status === 'pending' && Date.parse(i.expiresAt) < now().getTime()) {
      await repo.update('paymentIntents', {id: i.id, status: 'pending'}, {status: 'expired', updatedAt: iso()});
      return {id: i.id, status: 'expired', note: 'No payment found before expiry'};
    }
    return {id: i.id, status: i.status, note: 'No payment found yet'};
  }

  return {
    info: () => ({
      networks: Object.values(NETWORKS).map(n => ({id: n.id, chain: n.chain, label: n.label, genesisHash: n.genesisHash})),
      data: {network: 'mainnet', methods: 'read-only JSON-RPC queries'},
      attestations: {mode: deps.attestations, network: deps.attestations === 'off' ? null : 'devnet', program: PROGRAMS.memo, disclaimer: PROVENANCE_DISCLAIMER},
      payments: {mode: deps.marketplaceMode, network: deps.marketplaceMode === 'devnet' ? 'devnet' : null, treasury: deps.marketplaceMode === 'devnet' ? deps.treasuryWallet : null,
        splits: {purchase: SPLITS.purchase / 100, tip: SPLITS.tip / 100}, lamports: LAMPORTS, mainnet: 'disabled pending security and legal review'},
    }),

    // ── Attestations ──
    async prepareAttestation(actor: Creator | null, id: string, wallet: unknown) {
      const p = await ownPublication(actor, id);
      if (!isSolanaAddress(wallet) || !(await deps.walletsOf(actor!.id)).includes(wallet)) throw badRequest('Choose one of your account\'s wallets');
      if (contentHash(p.spec) !== p.contentHash) throw new AppError(500, 'internal', 'Stored hash does not match the specification');
      if (await repo.get('solanaAttestations', {publicationId: p.id, network: 'devnet'})) throw new AppError(409, 'conflict', 'This version is already attested on devnet');
      const fields = await attestationFields(p, wallet);
      const memo = attestationMemo(fields);
      return {network: 'devnet', chain: NETWORKS.devnet.chain, memo, fields, program: PROGRAMS.memo, estimatedNetworkFeeLamports: ESTIMATED_FEE_LAMPORTS,
        transaction: memoTransaction(wallet, memo, await lifetime(deps.devnet)), disclaimer: PROVENANCE_DISCLAIMER};
    },

    async recordAttestation(actor: Creator | null, id: string, signature: unknown) {
      const p = await ownPublication(actor, id);
      if (typeof signature !== 'string' || !isSignature(signature)) throw badRequest('Invalid transaction signature');
      const existing = await repo.get('solanaAttestations', {publicationId: p.id, network: 'devnet'});
      if (existing) {
        if (existing.signature === signature) return attestationView(existing);
        throw new AppError(409, 'conflict', 'This version is already attested on devnet');
      }
      const tx = await readTx(deps.devnet, signature);
      const {checks, memo} = await verifyAttestationTx(p, tx, signature);
      if (!tx || !memo || !checks.every(c => c.ok)) throw fail(422, `Attestation verification failed: ${checks.filter(c => !c.ok).map(c => c.name).join(', ')}`, checks);
      try {
        return attestationView(await repo.insert('solanaAttestations', {id: randomUUID(), publicationId: p.id, applicationId: (await repo.get('applicationVersions', {publicationId: p.id}))?.applicationId ?? null,
          version: memo.version, contentHash: memo.contentHash, creatorId: p.creatorId, wallet: memo.creator, network: 'devnet', signature, slot: tx.slot,
          blockTime: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null, memo: attestationMemo(memo), verifiedAt: iso()}));
      } catch (e) {
        if (e instanceof ConstraintError) throw new AppError(409, 'conflict', 'This version or transaction is already recorded');
        throw e;
      }
    },

    /** Public provenance record: the hash, how it is computed, and recorded attestations. */
    async provenance(p: Publication) {
      const atts = await repo.find('solanaAttestations', {publicationId: p.id}, {order: [['verifiedAt', 'asc']]});
      const recomputed = contentHash(p.spec);
      return {publicationId: p.id, contentHash: p.contentHash, recomputedHash: recomputed, hashMatches: recomputed === p.contentHash,
        canonicalization: 'FOUNDRY canonical JSON (object keys sorted in UTF-16 code unit order, undefined members dropped, no whitespace, arrays in order, JSON.stringify for strings and numbers), UTF-8 encoded and hashed with SHA-256',
        specUrl: `/api/publications/${p.id}`, offchain: p.attestation ? {wallet: p.attestation.wallet, signedAt: p.attestation.signedAt} : null,
        onchain: atts.map(attestationView), disclaimer: PROVENANCE_DISCLAIMER};
    },

    /** Re-reads every recorded attestation from devnet and re-runs all checks. */
    async verifyProvenance(p: Publication) {
      const atts = await repo.find('solanaAttestations', {publicationId: p.id});
      const results = [];
      for (const a of atts) {
        const tx = await readTx(deps.devnet, a.signature);
        const {checks} = await verifyAttestationTx(p, tx, a.signature);
        results.push({...attestationView(a), ...verdict(checks)});
      }
      return {publicationId: p.id, contentHash: contentHash(p.spec), attestations: results, disclaimer: PROVENANCE_DISCLAIMER};
    },

    // ── Payments ──
    async createIntent(actor: Creator | null, body: Record<string, unknown>) {
      const treasury = paymentsOn();
      if (!actor) throw new AppError(401, 'unauthenticated', 'Sign in first');
      if (actor.status !== 'active') throw forbidden('This account cannot pay');
      const payer = body.wallet;
      if (!isSolanaAddress(payer) || !(await deps.walletsOf(actor.id)).includes(payer)) throw badRequest('Pay from one of your account\'s wallets');
      const key = body.idempotencyKey === undefined ? null : typeof body.idempotencyKey === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(body.idempotencyKey) ? body.idempotencyKey : (() => { throw badRequest('Invalid idempotencyKey'); })();
      if (key) {
        const same = await repo.get('paymentIntents', {payerId: actor.id, idempotencyKey: key});
        if (same) return {created: false, intent: preview(same)};
      }
      let kind: 'purchase' | 'tip', amount: number, payeeId: string, listingId: string | null = null, applicationId: string | null = null;
      if (body.kind === 'purchase') {
        const l = typeof body.listingId === 'string' && /^[0-9a-f-]{36}$/i.test(body.listingId) ? await repo.get('marketplaceListings', {id: body.listingId}) : null;
        if (!l || l.status !== 'active') throw notFound('Listing not found');
        if (l.currency !== 'SOL') throw badRequest('This listing is priced for the simulated marketplace, not devnet SOL');
        if (l.sellerId === actor.id) throw badRequest('You cannot buy your own listing');
        if (await repo.get('paymentRecords', {kind: 'purchase', listingId: l.id, payerId: actor.id})) throw new AppError(409, 'conflict', 'You already own this item');
        const open = await repo.find('paymentIntents', {kind: 'purchase', listingId: l.id, payerId: actor.id, status: 'pending', expiresAt: {gt: iso()}});
        if (open[0]) return {created: false, intent: preview(open[0])};
        kind = 'purchase'; amount = l.priceMinor; payeeId = l.sellerId; listingId = l.id; applicationId = l.itemType === 'template' ? l.itemId : null;
      } else if (body.kind === 'tip') {
        const app = typeof body.slug === 'string' ? await repo.get('applications', {slug: body.slug}) : null;
        if (!app || app.status !== 'published') throw notFound('Application not found');
        if (app.ownerId === actor.id) throw badRequest('You cannot tip yourself');
        if (!(await deps.accounts.profile(app.ownerId)).acceptsTips) throw forbidden('This creator does not accept tips');
        amount = body.lamports as number;
        if (!Number.isInteger(amount) || amount < LAMPORTS.tip.min || amount > LAMPORTS.tip.max) throw badRequest(`Tips must be ${LAMPORTS.tip.min / LAMPORTS_PER_SOL}–${LAMPORTS.tip.max / LAMPORTS_PER_SOL} SOL`);
        kind = 'tip'; payeeId = app.ownerId; applicationId = app.id;
      } else throw badRequest('kind must be purchase or tip');
      const payee = await store.getCreator(payeeId);
      if (!payee || payee.status !== 'active') throw badRequest('The creator cannot receive payments');
      // Payouts go to the creator's own sign-in wallet, never to a wallet named in the request.
      if (!isSolanaAddress(payee.wallet) || payee.wallet === payer || payee.wallet === treasury) throw badRequest('The creator\'s wallet cannot receive this payment');
      const s = split(amount, SPLITS[kind]);
      const t = now();
      const row = await repo.insert('paymentIntents', {id: randomUUID(), kind, listingId, applicationId, payerId: actor.id, payeeId, payerWallet: payer, creatorWallet: payee.wallet, treasuryWallet: treasury,
        amountLamports: amount, creatorLamports: s.creator, platformLamports: s.platform, network: 'devnet', status: 'pending', signature: null, idempotencyKey: key, failureReason: null,
        createdAt: t.toISOString(), expiresAt: new Date(t.getTime() + INTENT_TTL_MS).toISOString(), updatedAt: t.toISOString(), confirmedAt: null});
      return {created: true, intent: preview(row)};
    },

    async intent(actor: Creator | null, id: string) { return preview(await ownIntent(actor, id)); },

    /** The unsigned transaction for an intent, rebuilt with a fresh blockhash on each request. */
    async intentTransaction(actor: Creator | null, id: string) {
      paymentsOn();
      const i = await ownIntent(actor, id);
      if (i.status !== 'pending') throw new AppError(409, 'conflict', `This payment is ${i.status}`);
      if (Date.parse(i.expiresAt) < now().getTime()) throw new AppError(409, 'conflict', 'This payment request expired; start again');
      return {intent: preview(i), transaction: paymentTransaction({payer: i.payerWallet, transfers: [{to: i.creatorWallet, lamports: i.creatorLamports}, {to: i.treasuryWallet, lamports: i.platformLamports}], memo: paymentMemo(i.id)}, await lifetime(deps.devnet))};
    },

    async confirm(actor: Creator | null, id: string, signature: unknown) {
      paymentsOn();
      const i = await ownIntent(actor, id);
      if (typeof signature !== 'string' || !isSignature(signature)) throw badRequest('Invalid transaction signature');
      return confirmIntent(i, signature);
    },

    async cancel(actor: Creator | null, id: string) {
      const i = await ownIntent(actor, id);
      if (i.status === 'cancelled') return preview(i);
      if (i.status !== 'pending') throw new AppError(409, 'conflict', `This payment is ${i.status}`);
      const [u] = await repo.update('paymentIntents', {id: i.id, status: 'pending'}, {status: 'cancelled', updatedAt: iso()});
      return preview(u ?? (await repo.get('paymentIntents', {id: i.id}))!);
    },

    async reconcileIntent(actor: Creator | null, id: string) { paymentsOn(); return reconcileOne(await ownIntent(actor, id)); },

    /** Background reconciliation: pending intents, and cancelled or expired ones from the last day. */
    async reconcile() {
      if (deps.marketplaceMode !== 'devnet') return [];
      const since = new Date(now().getTime() - 24 * 3_600_000).toISOString();
      const open = await repo.find('paymentIntents', {status: ['pending', 'cancelled', 'expired'], createdAt: {gte: since}}, {order: [['createdAt', 'asc']], limit: 50});
      const out = [];
      for (const i of open) out.push(await reconcileOne(i));
      return out;
    },

    async myIntents(actor: Creator) { return (await repo.find('paymentIntents', {payerId: actor.id}, {order: [['createdAt', 'desc']], limit: 50})).map(preview); },

    // ── Inspector (read-only public data) ──
    async inspect(id: string, network: NetworkId) {
      const rpc = network === 'devnet' ? deps.devnet : deps.mainnet;
      await rpc.assertNetwork();
      if (isSolanaAddress(id)) {
        const r = await rpc.call<{value: {owner: string; lamports: number; executable: boolean; space?: number; data: unknown} | null}>('getAccountInfo', [id, {encoding: 'jsonParsed', commitment: 'confirmed'}], {cache: true});
        const a = r.value;
        const parsed = (a?.data as {parsed?: {type?: string; info?: Record<string, unknown>}; program?: string} | undefined);
        const kind = !a ? 'empty' : a.executable ? 'program' : parsed?.parsed?.type === 'mint' ? 'token-mint' : parsed?.parsed?.type === 'account' ? 'token-account' : a.owner === PROGRAMS.system ? 'wallet' : 'program-owned';
        const info = parsed?.parsed?.info ?? {};
        return {type: 'address', network, id, kind, exists: !!a, sol: a ? a.lamports / LAMPORTS_PER_SOL : 0, owner: a?.owner ?? null, ownerLabel: a ? PROGRAM_LABEL[a.owner] ?? null : null,
          executable: a?.executable ?? false, space: a?.space ?? null, known: knownMint(id),
          token: kind === 'token-mint' ? {decimals: info.decimals, supply: info.supply, mintAuthority: info.mintAuthority ?? null, freezeAuthority: info.freezeAuthority ?? null, verified: info.isInitialized === true && (a!.owner === PROGRAMS.token || a!.owner === PROGRAMS.token2022)}
            : kind === 'token-account' ? {mint: info.mint, owner: info.owner, amount: (info.tokenAmount as {uiAmountString?: string} | undefined)?.uiAmountString ?? null} : null,
          explorerUrl: explorerUrl('address', id, network)};
      }
      if (isSignature(id)) {
        const tx = await rpc.getTransaction(id);
        if (!tx) throw notFound('Transaction not found at the confirmed commitment level');
        const programs = [...new Set(tx.transaction.message.instructions.map(i => i.programId))];
        const tokens = (tx.meta?.postTokenBalances ?? []).map(post => {
          const pre = tx.meta?.preTokenBalances?.find(x => x.accountIndex === post.accountIndex);
          return {mint: post.mint, owner: post.owner ?? null, symbol: knownMint(post.mint)?.symbol ?? null, change: Number(post.uiTokenAmount.uiAmountString) - Number(pre?.uiTokenAmount.uiAmountString ?? 0)};
        }).filter(t => t.change !== 0);
        return {type: 'transaction', network, id, status: tx.meta?.err ? 'failed' : 'ok', error: tx.meta?.err ?? null, slot: tx.slot, blockTime: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null,
          feeLamports: tx.meta?.fee ?? null, signers: signersOf(tx), programs: programs.map(p => ({id: p, label: PROGRAM_LABEL[p] ?? null})), transfers: solTransfersOf(tx).map(t => ({...t, sol: t.lamports / LAMPORTS_PER_SOL})),
          tokenChanges: tokens, memos: memosOf(tx).map(m => m.slice(0, 300)), attestation: memosOf(tx).map(parseAttestationMemo).find(Boolean) ?? null, explorerUrl: explorerUrl('tx', id, network)};
      }
      throw badRequest('Enter a Solana address or transaction signature');
    },
  };
}
export type SolanaService = ReturnType<typeof createSolanaService>;
