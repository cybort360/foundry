// Marketplace listings, purchases and tips. Monetization is OFF unless the server runs with
// MARKETPLACE_MODE=devnet-demo (simulated records: no wallet is charged, no funds move) or
// MARKETPLACE_MODE=devnet (real devnet SOL transfers, signed by the buyer's wallet and verified on
// chain by services/solana.ts before anything is granted). Mainnet payments cannot be enabled. Listings sell creator-authored configuration only
// (templates, components, Market Object definitions, modules), never provider data or API access.
import {randomUUID} from 'node:crypto';
import {AppError, badRequest, forbidden, notFound} from '../../errors.ts';
import {ConstraintError, type Row} from '../../persistence/repo.ts';
import type {Store} from '../../persistence/types.ts';
import type {AccountService} from './accounts.ts';
import {creatorCards, now, oneOf, requireActive, str, type Actor} from './common.ts';

export type MarketplaceMode = 'off' | 'devnet-demo' | 'devnet';
export const ITEM_TYPES = ['template', 'component', 'market_object', 'module'] as const;
/** Proposed splits (basis points to the creator). Subject to legal and payment-security review. */
export const SPLITS = {purchase: 8500, tip: 9500} as const;
export const CURRENCY = 'USDC', NETWORK = 'devnet';
/** Price limits in minor units (cents of devnet USDC). */
export const PRICE = {min: 100, max: 100_000}, TIP = {min: 10, max: 10_000};

/**
 * Splits an amount in minor units. The creator's share is rounded down to a whole minor unit and
 * the platform receives the remainder, so the two parts always add up to the amount exactly.
 */
export function split(amountMinor: number, creatorBps: number): {creator: number; platform: number} {
  if (!Number.isInteger(amountMinor) || amountMinor < 0) throw new RangeError('amount must be a non-negative integer');
  const creator = Math.floor(amountMinor * creatorBps / 10_000);
  return {creator, platform: amountMinor - creator};
}

export function createCommerceService(store: Store, deps: {mode: MarketplaceMode; accounts: AccountService}) {
  const {repo} = store;
  const enabled = () => { if (deps.mode === 'off') throw new AppError(403, 'forbidden', 'Monetization is disabled on this server'); };
  /** Simulated purchases and tips exist only in the demo mode; devnet mode uses verified payment intents. */
  const simulated = () => {
    enabled();
    if (deps.mode === 'devnet') throw new AppError(409, 'conflict', 'This server takes real devnet payments: create a payment intent at /api/payments/intents');
  };
  const pricing = () => deps.mode === 'devnet' ? {currency: 'SOL', min: 1_000_000, max: 2_000_000_000, unit: 'lamports'} : {currency: CURRENCY, min: PRICE.min, max: PRICE.max, unit: 'cents'};

  /** The seller must own the item, and it must be shareable (published, or public). */
  async function checkItem(sellerId: string, type: (typeof ITEM_TYPES)[number], itemId: string): Promise<string> {
    if (type === 'template') {
      const a = await repo.get('applications', {id: itemId});
      if (!a || a.ownerId !== sellerId || a.status !== 'published' || a.visibility !== 'public') throw badRequest('Templates must be your own published public applications');
      if (a.remixPolicy !== 'open' || a.license === 'ALL-RIGHTS-RESERVED') throw badRequest('A template must allow remixing, so buyers can use it');
      return a.title;
    }
    if (type === 'component') {
      const c = await repo.get('reusableComponents', {id: itemId});
      if (!c || c.creatorId !== sellerId) throw badRequest('Components must be your own');
      return c.title;
    }
    if (type === 'market_object') {
      const o = await store.getMarketObject(itemId);
      if (!o || o.creatorId !== sellerId) throw badRequest('Market Objects must be your own saved definitions');
      return o.title;
    }
    const m = (await store.listModuleVersions(itemId)).at(-1);
    if (!m || m.creatorId !== sellerId) throw badRequest('Modules must be your own');
    return m.title;
  }

  const listingView = async (rows: Row<'marketplaceListings'>[]) => {
    const people = await creatorCards(store, rows.map(r => r.sellerId));
    const apps = await repo.find('applications', {id: rows.filter(r => r.itemType === 'template').map(r => r.itemId)});
    return rows.map(r => ({...r, seller: people.get(r.sellerId) ?? null, slug: apps.find(a => a.id === r.itemId)?.slug ?? null, simulated: r.currency !== 'SOL'}));
  };

  return {
    mode: () => deps.mode,

    async listings(q: {itemType?: string; sellerId?: string}) {
      const rows = await repo.find('marketplaceListings', {status: 'active', ...(q.itemType ? {itemType: oneOf(q.itemType, ITEM_TYPES, 'item type')} : {}), ...(q.sellerId ? {sellerId: q.sellerId} : {})}, {order: [['createdAt', 'desc']], limit: 100});
      return {mode: deps.mode, items: await listingView(rows)};
    },

    async createListing(actor: Actor, body: Record<string, unknown>) {
      enabled();
      const a = requireActive(actor, 'sell in the marketplace');
      const itemType = oneOf(body.itemType, ITEM_TYPES, 'item type');
      const itemId = typeof body.itemId === 'string' && /^[0-9a-f-]{36}$/i.test(body.itemId) ? body.itemId : null;
      if (!itemId) throw badRequest('Invalid item');
      const price = body.priceMinor, pr = pricing();
      if (!Number.isInteger(price) || (price as number) < pr.min || (price as number) > pr.max) throw badRequest(`Price must be ${pr.min}–${pr.max} ${pr.unit}`);
      const title = await checkItem(a.id, itemType, itemId);
      const t = now();
      try {
        return await repo.insert('marketplaceListings', {id: randomUUID(), sellerId: a.id, itemType, itemId, title: str(body.title, 'title', 80, 1, title), priceMinor: price as number, currency: pr.currency, network: NETWORK, status: 'active', createdAt: t, updatedAt: t});
      } catch (e) { if (e instanceof ConstraintError) throw new AppError(409, 'conflict', 'This item is already listed'); throw e; }
    },

    async setListingStatus(actor: Actor, id: string, status: unknown) {
      const a = requireActive(actor, 'manage listings');
      const l = await repo.get('marketplaceListings', {id});
      if (!l || l.sellerId !== a.id) throw notFound('Listing not found');
      return (await repo.update('marketplaceListings', {id}, {status: oneOf(status, ['active', 'paused'] as const, 'status'), updatedAt: now()}))[0]!;
    },

    /** Simulated devnet purchase: records the 85/15 split and grants the buyer the item. */
    async purchase(actor: Actor, listingId: string) {
      simulated();
      const a = requireActive(actor, 'buy');
      const l = /^[0-9a-f-]{36}$/i.test(listingId) ? await repo.get('marketplaceListings', {id: listingId}) : null;
      if (!l || l.status !== 'active') throw notFound('Listing not found');
      if (l.sellerId === a.id) throw badRequest('You cannot buy your own listing');
      const owned = await repo.get('paymentRecords', {kind: 'purchase', listingId: l.id, payerId: a.id});
      if (owned) return owned;
      const s = split(l.priceMinor, SPLITS.purchase);
      return repo.insert('paymentRecords', {id: randomUUID(), kind: 'purchase', listingId: l.id, applicationId: l.itemType === 'template' ? l.itemId : null, payerId: a.id, payeeId: l.sellerId,
        amountMinor: l.priceMinor, creatorShareMinor: s.creator, platformShareMinor: s.platform, currency: l.currency, network: NETWORK, status: 'simulated', txSignature: null, intentId: null, createdAt: now()});
    },

    /** Simulated devnet tip to an application's creator (95/5 split), if they accept tips. */
    async tip(actor: Actor, slug: string, amount: unknown) {
      simulated();
      const a = requireActive(actor, 'tip');
      const app = await repo.get('applications', {slug});
      if (!app || app.status !== 'published') throw notFound('Application not found');
      if (app.ownerId === a.id) throw badRequest('You cannot tip yourself');
      const profile = await deps.accounts.profile(app.ownerId);
      if (!profile.acceptsTips) throw forbidden('This creator does not accept tips');
      if (!Number.isInteger(amount) || (amount as number) < TIP.min || (amount as number) > TIP.max) throw badRequest(`Tips must be ${TIP.min}–${TIP.max} cents`);
      const s = split(amount as number, SPLITS.tip);
      return repo.insert('paymentRecords', {id: randomUUID(), kind: 'tip', listingId: null, applicationId: app.id, payerId: a.id, payeeId: app.ownerId,
        amountMinor: amount as number, creatorShareMinor: s.creator, platformShareMinor: s.platform, currency: CURRENCY, network: NETWORK, status: 'simulated', txSignature: null, intentId: null, createdAt: now()});
    },

    async payments(actor: Actor) {
      const a = requireActive(actor, 'see payments');
      const [paid, received] = await Promise.all([
        repo.find('paymentRecords', {payerId: a.id}, {order: [['createdAt', 'desc']], limit: 100}),
        repo.find('paymentRecords', {payeeId: a.id}, {order: [['createdAt', 'desc']], limit: 100}),
      ]);
      return {mode: deps.mode, simulated: deps.mode !== 'devnet', paid, received};
    },
  };
}
export type CommerceService = ReturnType<typeof createCommerceService>;
