import type {StoredSpec, SpecVersion} from '../../core/app/index.ts';
import type {Repo} from './repo.ts';

export type PublicationStatus = 'listed' | 'unlisted' | 'removed';
export const PUBLICATION_STATUSES: readonly PublicationStatus[] = ['listed', 'unlisted', 'removed'];

export interface Attestation { wallet: string; message: string; signature: string; signedAt: string }

/** An immutable published version. Only `status` and the one-time `attestation` may change. */
export interface Publication {
  id: string;
  createdAt: string;
  parent: string | null;
  spec: StoredSpec;
  specVersion: SpecVersion;
  /** `sha256:` + hex digest of the canonical JSON specification. */
  contentHash: string;
  creatorId: string | null;
  status: PublicationStatus;
  attestation: Attestation | null;
}

export interface Creator {
  id: string;
  wallet: string;
  displayName: string;
  bio: string;
  role: 'creator' | 'admin';
  status: 'active' | 'suspended' | 'deleted';
  createdAt: string;
}

export interface Session { tokenHash: string; creatorId: string; createdAt: string; expiresAt: string }
export interface Challenge { nonce: string; wallet: string; message: string; createdAt: string; expiresAt: string; purpose?: 'signin' | 'link'; creatorId?: string | null }
export interface Draft { id: string; creatorId: string; projectId?: string | null; revision?: number; title: string; spec: unknown; createdAt: string; updatedAt: string }
/** A creator's saved, reusable Market Object definition (validated by the market service). */
export interface SavedMarketObject { id: string; creatorId: string; title: string; definition: unknown; visibility?: 'private' | 'public'; createdAt: string; updatedAt: string }
/** One immutable version of a reusable module. Versions are numbered 1, 2, … per module id. */
export interface ModuleVersion { id: string; version: number; creatorId: string | null; kind: string; title: string; description: string; definition: unknown; contentHash: string; createdAt: string }
export interface ModuleQuery { limit: number; creatorId?: string; kind?: string; search?: string }
export interface ModerationEvent { id: string; publicationId: string; actorId: string | null; action: string; reason: string; createdAt: string }

export interface PublicationQuery {
  limit: number;
  offset?: number;
  /** Only these statuses (default: listed). */
  statuses?: PublicationStatus[];
  creatorId?: string;
  /** Publications whose spec reads this data source. */
  source?: string;
  /** Case-insensitive match on title, description or author. */
  search?: string;
  sort?: 'recent' | 'remixed';
}

export interface Store {
  readonly driver: 'json' | 'postgres';
  /** Creator ecosystem tables (projects, applications, versions, social, marketplace). */
  readonly repo: Repo;
  init(): Promise<void>;
  /** Atomically adds `delta` to each period's credit total for `provider`; returns the totals by period. */
  addProviderCredits(provider: string, periods: string[], delta: number, at: string): Promise<Record<string, number>>;
  close(): Promise<void>;
  health(): Promise<boolean>;

  insertPublication(p: Publication): Promise<Publication>;
  getPublication(id: string): Promise<Publication | null>;
  listPublications(q: PublicationQuery): Promise<Publication[]>;
  countPublications(): Promise<number>;
  remixCounts(ids: string[]): Promise<Map<string, number>>;
  children(id: string): Promise<Publication[]>;
  setPublicationStatus(id: string, status: PublicationStatus, event: Omit<ModerationEvent, 'id' | 'publicationId' | 'createdAt'>): Promise<void>;
  /** Stores an attestation once; returns false if one already exists. */
  setAttestation(id: string, attestation: Attestation): Promise<boolean>;
  moderationEvents(publicationId: string): Promise<ModerationEvent[]>;

  getCreator(id: string): Promise<Creator | null>;
  getCreatorByWallet(wallet: string): Promise<Creator | null>;
  getCreators(ids: string[]): Promise<Map<string, Creator>>;
  createCreator(c: Omit<Creator, 'id' | 'createdAt' | 'status'> & {status?: Creator['status']}): Promise<Creator>;
  updateCreator(id: string, patch: Partial<Pick<Creator, 'displayName' | 'bio' | 'role' | 'status' | 'wallet'>>): Promise<Creator | null>;
  /** Deletes every session of an account (sign-out everywhere, suspension, deletion). */
  deleteSessionsOf(creatorId: string): Promise<void>;
  /** Public Market Objects of all creators, newest first. */
  listPublicMarketObjects(limit: number): Promise<SavedMarketObject[]>;

  createSession(s: Session): Promise<void>;
  getSession(tokenHash: string): Promise<Session | null>;
  deleteSession(tokenHash: string): Promise<void>;

  createChallenge(c: Challenge): Promise<void>;
  /** Atomically consumes an unexpired challenge (single use). */
  consumeChallenge(nonce: string, now: Date): Promise<Challenge | null>;

  listDrafts(creatorId: string): Promise<Draft[]>;
  getDraft(id: string): Promise<Draft | null>;
  saveDraft(d: Draft): Promise<Draft>;
  deleteDraft(id: string): Promise<void>;

  listMarketObjects(creatorId: string): Promise<SavedMarketObject[]>;
  getMarketObject(id: string): Promise<SavedMarketObject | null>;
  saveMarketObject(o: SavedMarketObject): Promise<SavedMarketObject>;
  deleteMarketObject(id: string): Promise<void>;

  /** Latest version of each module, newest first. */
  listModules(q: ModuleQuery): Promise<ModuleVersion[]>;
  getModuleVersion(id: string, version: number): Promise<ModuleVersion | null>;
  /** Every version of a module, oldest first. */
  listModuleVersions(id: string): Promise<ModuleVersion[]>;
  /** Inserts a new immutable version; fails if that (id, version) already exists. */
  insertModuleVersion(m: ModuleVersion): Promise<ModuleVersion>;
}
