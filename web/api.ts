// Typed client for the FOUNDRY HTTP API.
import type {Snapshot} from '../src/core/types.ts';
import type {SpecChange} from '../src/core/spec/index.ts';
import type {StoredSpec, SpecVersion} from '../src/core/app/index.ts';
import type {Diagnostic} from '../src/core/app/compile.ts';
import type {DataMode, Freshness, MarketObject, NormalizedData, ObservationWindow, Provenance, RefreshPolicy} from '../src/core/market/object.ts';
import type {AssetRef, FieldSpec} from '../src/core/market/values.ts';

export interface CreatorSummary { id: string; displayName: string; wallet: string; walletShort: string; role: 'creator' | 'admin'; bio?: string }
export interface Publication {
  id: string; createdAt: string; parent: string | null; spec: StoredSpec;
  specVersion: SpecVersion; contentHash: string; status: 'listed' | 'unlisted' | 'removed';
  creator: CreatorSummary | null; attestation: {wallet: string; message: string; signature: string; signedAt: string} | null;
  remixCount?: number; sources: string[];
}
export interface Draft { id: string; title: string; spec: unknown; createdAt: string; updatedAt: string }

export interface CatalogParam { name: string; label: string; kind: string; required: boolean; default?: string | number; options?: string[]; min?: number; max?: number; description: string }
export interface CatalogItem {
  id: string; title: string; description: string; group: string; family: string; path: string; docsUrl: string; mode: 'live' | 'historical'; shape: 'dataset' | 'series' | 'ohlcv';
  requires: string; requiresLabel: string; params: CatalogParam[]; fields: FieldSpec[]; seriesKeys: {name: string; label: string; valueType: string; description: string}[]; notes: string[];
  attribution: {text: string; url: string | null}; availability: {fixture: boolean; live?: boolean; historical?: boolean; reason: string | null};
}
export interface Catalog { tier: string; configured: boolean; modes: {id: DataMode; label: string; available: boolean; description: string}[]; entries: CatalogItem[]; unsupported: {need: string; reason: string}[] }
export interface DatasetResult { endpoint: string; title: string; mode: DataMode; params: Record<string, string | number>; data: NormalizedData; provenance: Provenance; freshness: Freshness; window: ObservationWindow; refresh: RefreshPolicy; notes: string[]; warnings: string[]; subject: AssetRef | null }
export interface SavedObject { id: string; title: string; definition: unknown; createdAt: string; updatedAt: string }

export class ApiError extends Error {
  readonly status: number; readonly code: string; readonly details: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) { super(message); this.status = status; this.code = code; this.details = details; }
}

export async function api<T>(path: string, opts: RequestInit = {}): Promise<T> {
  const r = await fetch(path, {...opts, headers: {...(opts.body ? {'content-type': 'application/json'} : {}), ...opts.headers}});
  const data = await r.json().catch(() => ({error: `Request failed (${r.status})`}));
  if (!r.ok) throw new ApiError(r.status, data.code ?? 'error', data.error ?? 'Request failed', data.details);
  return data as T;
}
const post = <T>(path: string, body: unknown, method = 'POST') => api<T>(path, {method, body: JSON.stringify(body)});

export const client = {
  config: () => api<{liveConfigured: boolean; version: string; anonymousPublish: boolean; storage: string}>('/api/config'),
  market: (source: string, mode: string, scenario: string) => api<Snapshot>(`/api/market?${new URLSearchParams({source, mode, scenario})}`),
  solana: () => api<{slot: number; asOf: string}>('/api/solana'),
  publish: (spec: unknown, parent: string | null) => post<Publication>('/api/publications', {spec, parent}),
  publication: (id: string) => api<Publication>(`/api/publications/${encodeURIComponent(id)}`),
  lineage: (id: string) => api<{ancestors: Publication[]; children: Publication[]}>(`/api/publications/${encodeURIComponent(id)}/lineage`),
  diff: (id: string) => api<{base: string | null; changes: SpecChange[]}>(`/api/publications/${encodeURIComponent(id)}/diff`),
  attestationMessage: (id: string) => api<{message: string}>(`/api/publications/${encodeURIComponent(id)}/attestation-message`),
  attest: (id: string, signature: string) => post<Publication>(`/api/publications/${encodeURIComponent(id)}/attestation`, {signature}),
  setStatus: (id: string, status: string, reason = '') => post<Publication>(`/api/publications/${encodeURIComponent(id)}/status`, {status, reason}),
  marketplace: (q: Record<string, string>) => api<{items: Publication[]; hasMore: boolean}>(`/api/marketplace?${new URLSearchParams(q)}`),
  creator: (id: string) => api<{creator: CreatorSummary & {createdAt: string}; publications: Publication[]}>(`/api/creators/${encodeURIComponent(id)}`),
  me: () => api<{creator: CreatorSummary | null; anonymousPublish: boolean}>('/api/me'),
  updateMe: (patch: {displayName?: string; bio?: string}) => post<{creator: CreatorSummary}>('/api/me', patch, 'PATCH'),
  challenge: (wallet: string) => post<{nonce: string; message: string}>('/api/auth/challenge', {wallet}),
  verify: (wallet: string, nonce: string, signature: string) => post<{creator: CreatorSummary}>('/api/auth/verify', {wallet, nonce, signature}),
  logout: () => post<{ok: true}>('/api/auth/logout', {}),
  drafts: () => api<Draft[]>('/api/drafts'),
  draft: (id: string) => api<Draft>(`/api/drafts/${encodeURIComponent(id)}`),
  saveDraft: (spec: unknown, id?: string) => post<Draft>('/api/drafts', {spec, ...(id ? {id} : {})}),
  marketCatalog: () => api<Catalog>('/api/market/catalog'),
  marketDataset: (id: string, mode: DataMode, params: Record<string, string>) => api<DatasetResult>(`/api/market/datasets/${encodeURIComponent(id)}?${new URLSearchParams({mode, ...params})}`),
  resolveObject: (definition: unknown, mode: DataMode) => post<{object: MarketObject; sources: Pick<DatasetResult, 'endpoint' | 'title' | 'params' | 'provenance' | 'freshness' | 'warnings'>[]}>('/api/market/objects/resolve', {definition, mode}),
  marketObjects: () => api<SavedObject[]>('/api/market/objects'),
  saveMarketObject: (definition: unknown, id?: string) => post<SavedObject>('/api/market/objects', {definition, ...(id ? {id} : {})}),
  deleteMarketObject: (id: string) => api<{ok: true}>(`/api/market/objects/${encodeURIComponent(id)}`, {method: 'DELETE'}),
  deleteDraft: (id: string) => api<{ok: true}>(`/api/drafts/${encodeURIComponent(id)}`, {method: 'DELETE'}),
};
