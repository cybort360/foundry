// PostgreSQL schema (Drizzle ORM). Migrations in /drizzle are generated from this file with
// `npm run db:generate`; the immutability trigger lives in a hand-written custom migration.
import {sql} from 'drizzle-orm';
import {bigint, boolean, check, doublePrecision, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex, uuid, type AnyPgColumn} from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, {withTimezone: true, mode: 'string'});

export const creators = pgTable('creators', {
  id: uuid('id').primaryKey().defaultRandom(),
  walletAddress: text('wallet_address').notNull().unique(),
  displayName: text('display_name').notNull(),
  bio: text('bio').notNull().default(''),
  role: text('role').notNull().default('creator'),
  /** active, suspended (by moderation) or deleted (by the account holder; personal data erased). */
  status: text('status').notNull().default('active'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, t => [
  check('creators_role_check', sql`${t.role} in ('creator', 'admin')`),
  check('creators_status_check', sql`${t.status} in ('active', 'suspended', 'deleted')`),
  check('creators_display_name_length', sql`char_length(${t.displayName}) between 1 and 40`),
  check('creators_bio_length', sql`char_length(${t.bio}) <= 280`),
]);

export const sessions = pgTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  creatorId: uuid('creator_id').notNull().references(() => creators.id, {onDelete: 'cascade'}),
  createdAt: ts('created_at').notNull().defaultNow(),
  expiresAt: ts('expires_at').notNull(),
}, t => [index('sessions_creator_idx').on(t.creatorId), index('sessions_expires_idx').on(t.expiresAt)]);

export const authChallenges = pgTable('auth_challenges', {
  nonce: text('nonce').primaryKey(),
  walletAddress: text('wallet_address').notNull(),
  message: text('message').notNull(),
  /** signin or link. A challenge only verifies for its own purpose. */
  purpose: text('purpose').notNull().default('signin'),
  /** For link challenges: the signed-in account the wallet will be linked to. */
  creatorId: uuid('creator_id').references(() => creators.id, {onDelete: 'cascade'}),
  createdAt: ts('created_at').notNull().defaultNow(),
  expiresAt: ts('expires_at').notNull(),
}, t => [index('auth_challenges_expires_idx').on(t.expiresAt), check('auth_challenges_purpose', sql`${t.purpose} in ('signin', 'link')`)]);

export const publications = pgTable('publications', {
  id: uuid('id').primaryKey(),
  createdAt: ts('created_at').notNull(),
  parentId: uuid('parent_id').references((): AnyPgColumn => publications.id, {onDelete: 'restrict'}),
  creatorId: uuid('creator_id').references(() => creators.id, {onDelete: 'restrict'}),
  spec: jsonb('spec').notNull(),
  specVersion: smallint('spec_version').notNull(),
  contentHash: text('content_hash').notNull(),
  title: text('title').notNull(),
  author: text('author').notNull(),
  description: text('description').notNull(),
  sources: text('sources').array().notNull(),
  status: text('status').notNull().default('listed'),
  attestation: jsonb('attestation'),
  importedFrom: text('imported_from'),
}, t => [
  index('publications_created_idx').on(t.createdAt.desc()),
  index('publications_parent_idx').on(t.parentId),
  index('publications_creator_idx').on(t.creatorId),
  index('publications_status_idx').on(t.status),
  check('publications_status_check', sql`${t.status} in ('listed', 'unlisted', 'removed')`),
  check('publications_spec_version_check', sql`${t.specVersion} in (1, 2, 3)`),
  check('publications_hash_format', sql`${t.contentHash} ~ '^sha256:[0-9a-f]{64}$'`),
]);

export const drafts = pgTable('drafts', {
  id: uuid('id').primaryKey(),
  creatorId: uuid('creator_id').notNull().references(() => creators.id, {onDelete: 'cascade'}),
  /** The project this draft is the working copy of (null for standalone v0.4 drafts). */
  projectId: uuid('project_id').unique().references((): AnyPgColumn => projects.id, {onDelete: 'cascade'}),
  /** Incremented on every save; writers must send the revision they edited (optimistic locking). */
  revision: integer('revision').notNull().default(1),
  title: text('title').notNull(),
  spec: jsonb('spec').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, t => [index('drafts_creator_idx').on(t.creatorId, t.updatedAt.desc())]);

export const moderationEvents = pgTable('moderation_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  publicationId: uuid('publication_id').notNull().references(() => publications.id, {onDelete: 'restrict'}),
  actorId: uuid('actor_id').references(() => creators.id, {onDelete: 'set null'}),
  action: text('action').notNull(),
  reason: text('reason').notNull().default(''),
  createdAt: ts('created_at').notNull().defaultNow(),
}, t => [index('moderation_publication_idx').on(t.publicationId)]);

export const marketObjects = pgTable('market_objects', {
  id: uuid('id').primaryKey(),
  creatorId: uuid('creator_id').notNull().references(() => creators.id, {onDelete: 'cascade'}),
  title: text('title').notNull(),
  definition: jsonb('definition').notNull(),
  /** private (owner only) or public (listed, reusable by others; a definition, never provider data). */
  visibility: text('visibility').notNull().default('private'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, t => [
  index('market_objects_creator_idx').on(t.creatorId, t.updatedAt.desc()),
  check('market_objects_title_length', sql`char_length(${t.title}) between 1 and 80`),
]);

/** Reusable module versions. Immutable: a new version is a new row (enforced by a trigger). */
export const moduleVersions = pgTable('module_versions', {
  id: uuid('id').notNull(),
  version: integer('version').notNull(),
  creatorId: uuid('creator_id').references(() => creators.id, {onDelete: 'set null'}),
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  definition: jsonb('definition').notNull(),
  contentHash: text('content_hash').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, t => [
  primaryKey({columns: [t.id, t.version]}),
  index('module_versions_created_idx').on(t.createdAt.desc()),
  index('module_versions_creator_idx').on(t.creatorId),
  check('module_versions_version_positive', sql`${t.version} >= 1`),
  check('module_versions_kind', sql`${t.kind} in ('transform', 'object', 'fragment', 'layout')`),
  check('module_versions_title_length', sql`char_length(${t.title}) between 1 and 60`),
]);

// ── Creator ecosystem (v0.7) ─────────────────────────────────────────────────

/** Public profile of an account (`creators` holds the account itself). */
export const creatorProfiles = pgTable('creator_profiles', {
  userId: uuid('user_id').primaryKey().references(() => creators.id, {onDelete: 'cascade'}),
  handle: text('handle').notNull().unique(),
  headline: text('headline').notNull(),
  website: text('website').notNull(),
  acceptsTips: boolean('accepts_tips').notNull(),
  defaultLicense: text('default_license').notNull(),
  updatedAt: ts('updated_at').notNull(),
}, t => [
  check('creator_profiles_handle_format', sql`${t.handle} ~ '^[a-z0-9][a-z0-9-]{2,29}$'`),
  check('creator_profiles_headline_length', sql`char_length(${t.headline}) <= 120`),
]);

export const workspaces = pgTable('workspaces', {
  id: uuid('id').primaryKey(),
  ownerId: uuid('owner_id').notNull().references(() => creators.id, {onDelete: 'cascade'}),
  name: text('name').notNull(),
  personal: boolean('personal').notNull(),
  createdAt: ts('created_at').notNull(),
}, t => [index('workspaces_owner_idx').on(t.ownerId), check('workspaces_name_length', sql`char_length(${t.name}) between 1 and 60`)]);

export const workspaceMembers = pgTable('workspace_members', {
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, {onDelete: 'cascade'}),
  userId: uuid('user_id').notNull().references(() => creators.id, {onDelete: 'cascade'}),
  role: text('role').notNull(),
  createdAt: ts('created_at').notNull(),
}, t => [
  primaryKey({columns: [t.workspaceId, t.userId]}),
  index('workspace_members_user_idx').on(t.userId),
  check('workspace_members_role', sql`${t.role} in ('owner', 'editor', 'viewer')`),
]);

/** A persistent, server-side Studio project. Its working copy is the `drafts` row with its id. */
export const projects = pgTable('projects', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, {onDelete: 'cascade'}),
  ownerId: uuid('owner_id').notNull().references(() => creators.id, {onDelete: 'cascade'}),
  title: text('title').notNull(),
  /** The application this project publishes to, once published. */
  applicationId: uuid('application_id'),
  archived: boolean('archived').notNull(),
  createdAt: ts('created_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
}, t => [index('projects_workspace_idx').on(t.workspaceId, t.updatedAt.desc()), index('projects_owner_idx').on(t.ownerId)]);

/** A published application: a stable identity (slug URL) over immutable versions. */
export const applications = pgTable('applications', {
  id: uuid('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  projectId: uuid('project_id').references(() => projects.id, {onDelete: 'set null'}),
  ownerId: uuid('owner_id').notNull().references(() => creators.id, {onDelete: 'restrict'}),
  title: text('title').notNull(),
  description: text('description').notNull(),
  category: text('category').notNull(),
  tags: text('tags').array().notNull(),
  sources: text('sources').array().notNull(),
  /** public (discoverable) or unlisted (reachable by link only). */
  visibility: text('visibility').notNull(),
  /** published, unpublished (by the creator) or removed (by moderation). */
  status: text('status').notNull(),
  /** open: anyone may remix; closed: no remixing. */
  remixPolicy: text('remix_policy').notNull(),
  license: text('license').notNull(),
  latestVersion: integer('latest_version').notNull(),
  featuredAt: ts('featured_at'),
  createdAt: ts('created_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
  publishedAt: ts('published_at').notNull(),
}, t => [
  index('applications_owner_idx').on(t.ownerId),
  index('applications_listing_idx').on(t.status, t.visibility, t.publishedAt.desc()),
  index('applications_category_idx').on(t.category),
  check('applications_slug_format', sql`${t.slug} ~ '^[a-z0-9][a-z0-9-]{2,63}$'`),
  check('applications_visibility', sql`${t.visibility} in ('public', 'unlisted')`),
  check('applications_status', sql`${t.status} in ('published', 'unpublished', 'removed')`),
  check('applications_remix_policy', sql`${t.remixPolicy} in ('open', 'closed')`),
]);

/** Immutable: one row per published version, pointing at its immutable publication record. */
export const applicationVersions = pgTable('application_versions', {
  id: uuid('id').primaryKey(),
  applicationId: uuid('application_id').notNull().references(() => applications.id, {onDelete: 'restrict'}),
  number: integer('number').notNull(),
  publicationId: uuid('publication_id').notNull().unique().references(() => publications.id, {onDelete: 'restrict'}),
  notes: text('notes').notNull(),
  /** Capabilities computed at publish time: sources, node and component counts, inputs, permissions. */
  summary: jsonb('summary').notNull(),
  /** Set when this version restores an earlier one. */
  rolledBackFrom: integer('rolled_back_from'),
  createdBy: uuid('created_by').references(() => creators.id, {onDelete: 'set null'}),
  createdAt: ts('created_at').notNull(),
}, t => [
  uniqueIndex('application_versions_number_idx').on(t.applicationId, t.number),
  check('application_versions_number_positive', sql`${t.number} >= 1`),
]);

/** Who remixed which version, into which project, and (once published) which application. */
export const remixes = pgTable('remixes', {
  id: uuid('id').primaryKey(),
  sourceApplicationId: uuid('source_application_id').notNull().references(() => applications.id, {onDelete: 'restrict'}),
  sourceVersion: integer('source_version').notNull(),
  sourcePublicationId: uuid('source_publication_id').notNull().references(() => publications.id, {onDelete: 'restrict'}),
  sourceCreatorId: uuid('source_creator_id').references(() => creators.id, {onDelete: 'set null'}),
  license: text('license').notNull(),
  projectId: uuid('project_id').references(() => projects.id, {onDelete: 'set null'}),
  applicationId: uuid('application_id').references(() => applications.id, {onDelete: 'set null'}),
  createdBy: uuid('created_by').references(() => creators.id, {onDelete: 'set null'}),
  createdAt: ts('created_at').notNull(),
}, t => [index('remixes_source_idx').on(t.sourceApplicationId), index('remixes_application_idx').on(t.applicationId), index('remixes_project_idx').on(t.projectId)]);

export const collections = pgTable('collections', {
  id: uuid('id').primaryKey(),
  ownerId: uuid('owner_id').notNull().references(() => creators.id, {onDelete: 'cascade'}),
  title: text('title').notNull(),
  description: text('description').notNull(),
  /** creator collections, or staff selections (admins only). */
  kind: text('kind').notNull(),
  visibility: text('visibility').notNull(),
  createdAt: ts('created_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
}, t => [
  index('collections_owner_idx').on(t.ownerId),
  check('collections_kind', sql`${t.kind} in ('creator', 'staff')`),
  check('collections_visibility', sql`${t.visibility} in ('public', 'private')`),
]);

export const collectionItems = pgTable('collection_items', {
  collectionId: uuid('collection_id').notNull().references(() => collections.id, {onDelete: 'cascade'}),
  applicationId: uuid('application_id').notNull().references(() => applications.id, {onDelete: 'cascade'}),
  position: integer('position').notNull(),
  addedAt: ts('added_at').notNull(),
}, t => [primaryKey({columns: [t.collectionId, t.applicationId]})]);

export const favourites = pgTable('favourites', {
  userId: uuid('user_id').notNull().references(() => creators.id, {onDelete: 'cascade'}),
  applicationId: uuid('application_id').notNull().references(() => applications.id, {onDelete: 'cascade'}),
  createdAt: ts('created_at').notNull(),
}, t => [primaryKey({columns: [t.userId, t.applicationId]}), index('favourites_application_idx').on(t.applicationId)]);

export const reviews = pgTable('reviews', {
  id: uuid('id').primaryKey(),
  applicationId: uuid('application_id').notNull().references(() => applications.id, {onDelete: 'cascade'}),
  userId: uuid('user_id').notNull().references(() => creators.id, {onDelete: 'cascade'}),
  version: integer('version').notNull(),
  rating: smallint('rating').notNull(),
  body: text('body').notNull(),
  status: text('status').notNull(),
  createdAt: ts('created_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
}, t => [
  uniqueIndex('reviews_one_per_user_idx').on(t.applicationId, t.userId),
  check('reviews_rating_range', sql`${t.rating} between 1 and 5`),
  check('reviews_body_length', sql`char_length(${t.body}) <= 2000`),
  check('reviews_status', sql`${t.status} in ('visible', 'removed')`),
]);

export const comments = pgTable('comments', {
  id: uuid('id').primaryKey(),
  applicationId: uuid('application_id').notNull().references(() => applications.id, {onDelete: 'cascade'}),
  userId: uuid('user_id').notNull().references(() => creators.id, {onDelete: 'cascade'}),
  parentId: uuid('parent_id').references((): AnyPgColumn => comments.id, {onDelete: 'cascade'}),
  body: text('body').notNull(),
  status: text('status').notNull(),
  createdAt: ts('created_at').notNull(),
}, t => [
  index('comments_application_idx').on(t.applicationId, t.createdAt),
  check('comments_body_length', sql`char_length(${t.body}) between 1 and 2000`),
  check('comments_status', sql`${t.status} in ('visible', 'removed')`),
]);

/** Recorded usage. Visitors are identified only by a salted daily hash; no IP address is stored. */
export const usageEvents = pgTable('usage_events', {
  id: uuid('id').primaryKey(),
  applicationId: uuid('application_id').notNull().references(() => applications.id, {onDelete: 'cascade'}),
  version: integer('version').notNull(),
  kind: text('kind').notNull(),
  userId: uuid('user_id').references(() => creators.id, {onDelete: 'set null'}),
  visitor: text('visitor').notNull(),
  createdAt: ts('created_at').notNull(),
}, t => [
  index('usage_events_application_idx').on(t.applicationId, t.createdAt.desc()),
  index('usage_events_user_idx').on(t.userId, t.createdAt.desc()),
  check('usage_events_kind', sql`${t.kind} in ('view', 'run', 'remix', 'favourite')`),
]);

export const moderationReports = pgTable('moderation_reports', {
  id: uuid('id').primaryKey(),
  targetType: text('target_type').notNull(),
  targetId: uuid('target_id').notNull(),
  reporterId: uuid('reporter_id').references(() => creators.id, {onDelete: 'set null'}),
  reason: text('reason').notNull(),
  details: text('details').notNull(),
  status: text('status').notNull(),
  resolvedBy: uuid('resolved_by').references(() => creators.id, {onDelete: 'set null'}),
  resolution: text('resolution').notNull(),
  createdAt: ts('created_at').notNull(),
  resolvedAt: ts('resolved_at'),
}, t => [
  index('moderation_reports_status_idx').on(t.status, t.createdAt),
  check('moderation_reports_target', sql`${t.targetType} in ('application', 'comment', 'review', 'user')`),
  check('moderation_reports_reason', sql`${t.reason} in ('spam', 'abuse', 'misleading', 'copyright', 'malicious', 'other')`),
  check('moderation_reports_status', sql`${t.status} in ('open', 'actioned', 'dismissed')`),
]);

/** Creator-authored interface components (a validated component subtree) that others can reuse. */
export const reusableComponents = pgTable('reusable_components', {
  id: uuid('id').primaryKey(),
  creatorId: uuid('creator_id').notNull().references(() => creators.id, {onDelete: 'cascade'}),
  title: text('title').notNull(),
  description: text('description').notNull(),
  definition: jsonb('definition').notNull(),
  visibility: text('visibility').notNull(),
  createdAt: ts('created_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
}, t => [
  index('reusable_components_creator_idx').on(t.creatorId),
  check('reusable_components_title_length', sql`char_length(${t.title}) between 1 and 60`),
  check('reusable_components_visibility', sql`${t.visibility} in ('private', 'public')`),
]);

/** Premium items offered for sale. Devnet demonstration only until payments are verified. */
export const marketplaceListings = pgTable('marketplace_listings', {
  id: uuid('id').primaryKey(),
  sellerId: uuid('seller_id').notNull().references(() => creators.id, {onDelete: 'cascade'}),
  itemType: text('item_type').notNull(),
  itemId: uuid('item_id').notNull(),
  title: text('title').notNull(),
  priceMinor: integer('price_minor').notNull(),
  currency: text('currency').notNull(),
  network: text('network').notNull(),
  status: text('status').notNull(),
  createdAt: ts('created_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
}, t => [
  uniqueIndex('marketplace_listings_item_idx').on(t.itemType, t.itemId),
  check('marketplace_listings_item_type', sql`${t.itemType} in ('template', 'component', 'market_object', 'module')`),
  check('marketplace_listings_price', sql`${t.priceMinor} > 0`),
  check('marketplace_listings_network', sql`${t.network} = 'devnet'`),
  check('marketplace_listings_status', sql`${t.status} in ('active', 'paused')`),
]);

/** Optional payment records: immutable, devnet demonstrations only (no funds are moved). */
export const paymentRecords = pgTable('payment_records', {
  id: uuid('id').primaryKey(),
  kind: text('kind').notNull(),
  listingId: uuid('listing_id').references(() => marketplaceListings.id, {onDelete: 'set null'}),
  applicationId: uuid('application_id').references(() => applications.id, {onDelete: 'set null'}),
  payerId: uuid('payer_id').references(() => creators.id, {onDelete: 'set null'}),
  payeeId: uuid('payee_id').references(() => creators.id, {onDelete: 'set null'}),
  amountMinor: integer('amount_minor').notNull(),
  creatorShareMinor: integer('creator_share_minor').notNull(),
  platformShareMinor: integer('platform_share_minor').notNull(),
  currency: text('currency').notNull(),
  network: text('network').notNull(),
  status: text('status').notNull(),
  /** Devnet transaction that carried a confirmed payment (null for simulated records). */
  txSignature: text('tx_signature').unique(),
  intentId: uuid('intent_id').unique(),
  createdAt: ts('created_at').notNull(),
}, t => [
  index('payment_records_payee_idx').on(t.payeeId, t.createdAt.desc()),
  index('payment_records_payer_idx').on(t.payerId),
  check('payment_records_kind', sql`${t.kind} in ('purchase', 'tip')`),
  check('payment_records_split', sql`${t.creatorShareMinor} + ${t.platformShareMinor} = ${t.amountMinor}`),
  check('payment_records_network', sql`${t.network} = 'devnet'`),
  check('payment_records_status', sql`${t.status} in ('simulated', 'confirmed')`),
  check('payment_records_confirmed_tx', sql`(${t.status} = 'confirmed') = (${t.txSignature} is not null)`),
]);

// ── Solana (v0.8) ────────────────────────────────────────────────────────────

/** Additional wallets linked to an account (the account's own wallet is creators.wallet_address). */
export const walletLinks = pgTable('wallet_links', {
  wallet: text('wallet').primaryKey(),
  creatorId: uuid('creator_id').notNull().references(() => creators.id, {onDelete: 'cascade'}),
  linkedAt: ts('linked_at').notNull(),
}, t => [index('wallet_links_creator_idx').on(t.creatorId)]);

/** Verified on-chain publication attestations (SPL Memo transactions on devnet). */
export const solanaAttestations = pgTable('solana_attestations', {
  id: uuid('id').primaryKey(),
  publicationId: uuid('publication_id').notNull().references(() => publications.id, {onDelete: 'cascade'}),
  applicationId: uuid('application_id'),
  version: integer('version'),
  contentHash: text('content_hash').notNull(),
  creatorId: uuid('creator_id').references(() => creators.id, {onDelete: 'set null'}),
  wallet: text('wallet').notNull(),
  network: text('network').notNull(),
  signature: text('signature').notNull().unique(),
  slot: bigint('slot', {mode: 'number'}).notNull(),
  blockTime: ts('block_time'),
  memo: text('memo').notNull(),
  verifiedAt: ts('verified_at').notNull(),
}, t => [
  uniqueIndex('solana_attestations_publication_idx').on(t.publicationId, t.network),
  check('solana_attestations_network', sql`${t.network} = 'devnet'`),
]);

/**
 * Devnet payment intents: the exact transfers FOUNDRY asked a wallet to sign. An intent becomes
 * `confirmed` only after the server has read the transaction from devnet and checked every transfer.
 */
export const paymentIntents = pgTable('payment_intents', {
  id: uuid('id').primaryKey(),
  kind: text('kind').notNull(),
  listingId: uuid('listing_id').references(() => marketplaceListings.id, {onDelete: 'set null'}),
  applicationId: uuid('application_id').references(() => applications.id, {onDelete: 'set null'}),
  payerId: uuid('payer_id').notNull().references(() => creators.id, {onDelete: 'cascade'}),
  payeeId: uuid('payee_id').references(() => creators.id, {onDelete: 'set null'}),
  payerWallet: text('payer_wallet').notNull(),
  creatorWallet: text('creator_wallet').notNull(),
  treasuryWallet: text('treasury_wallet').notNull(),
  amountLamports: bigint('amount_lamports', {mode: 'number'}).notNull(),
  creatorLamports: bigint('creator_lamports', {mode: 'number'}).notNull(),
  platformLamports: bigint('platform_lamports', {mode: 'number'}).notNull(),
  network: text('network').notNull(),
  status: text('status').notNull(),
  signature: text('signature').unique(),
  idempotencyKey: text('idempotency_key'),
  failureReason: text('failure_reason'),
  createdAt: ts('created_at').notNull(),
  expiresAt: ts('expires_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
  confirmedAt: ts('confirmed_at'),
}, t => [
  uniqueIndex('payment_intents_idempotency_idx').on(t.payerId, t.idempotencyKey),
  index('payment_intents_status_idx').on(t.status, t.expiresAt),
  check('payment_intents_kind', sql`${t.kind} in ('purchase', 'tip')`),
  check('payment_intents_network', sql`${t.network} = 'devnet'`),
  check('payment_intents_status', sql`${t.status} in ('pending', 'confirmed', 'cancelled', 'expired')`),
  check('payment_intents_split', sql`${t.creatorLamports} + ${t.platformLamports} = ${t.amountLamports} and ${t.amountLamports} > 0`),
]);

/**
 * Upstream credit consumption per provider and UTC period ("day:2026-12-11", "month:2026-12").
 * Incremented atomically, so every app instance draws from one budget and restarts keep the count.
 */
export const providerUsage = pgTable('provider_usage', {
  provider: text('provider').notNull(),
  period: text('period').notNull(),
  credits: doublePrecision('credits').notNull().default(0),
  updatedAt: ts('updated_at').notNull(),
}, t => [primaryKey({columns: [t.provider, t.period]}), check('provider_usage_credits', sql`${t.credits} >= 0`)]);
