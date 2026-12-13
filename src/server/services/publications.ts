// Publishing domain: immutable versions, remix attribution, lineage, diffs, attestations, moderation.
import {randomUUID} from 'node:crypto';
import {validateStoredSpec, storedSpecVersion, storedSources, diffStored, compileStored, isV3, type CompiledApp, type StoredSpec, type SpecVersion} from '../../core/app/index.ts';
import {compile} from '../../core/graph/compile.ts';
import {toGraphSpec} from '../../core/spec/index.ts';
import {AppError, badRequest, forbidden, notFound, unauthenticated} from '../errors.ts';
import {contentHash} from '../hash.ts';
import {can, type Actor} from '../auth/policy.ts';
import {attestationMessage} from '../auth/messages.ts';
import {verifyWalletSignature} from '../auth/solana-signature.ts';
import {shortWallet} from '../auth/service.ts';
import type {Creator, Publication, PublicationQuery, PublicationStatus, Store} from '../persistence/types.ts';
import {SpecError} from '../../core/spec/common.ts';

export interface PublishingOptions {
  allowAnonymousPublish: boolean; maxPublications: number;
  /** Compiles with the app's module versions resolved (defaults to compiling without modules). */
  compile?: (spec: StoredSpec) => Promise<CompiledApp>;
}

export interface CreatorSummary { id: string; displayName: string; wallet: string; walletShort: string; role: Creator['role'] }
/** API representation. The first four keys are the v0.2 record format. */
export interface PublicationView {
  id: string; createdAt: string; parent: string | null; spec: StoredSpec;
  specVersion: SpecVersion; contentHash: string; status: PublicationStatus;
  creator: CreatorSummary | null; attestation: Publication['attestation']; remixCount?: number; sources: string[];
}

export const creatorSummary = (c: Creator): CreatorSummary => ({id: c.id, displayName: c.displayName, wallet: c.wallet, walletShort: shortWallet(c.wallet), role: c.role});

/** Validates structure (Zod) and semantics (graph compiler); returns the stored form. */
export async function validatePublishable(input: unknown, compileWith: (spec: StoredSpec) => Promise<CompiledApp> = async s => compileStored(s)): Promise<StoredSpec> {
  let spec: StoredSpec;
  try { spec = validateStoredSpec(input); }
  catch (e) { if (e instanceof SpecError) throw new AppError(400, 'validation_failed', e.message, {details: e.issues}); throw e; }
  // v1/v2 specs are first checked by their own compiler so diagnostics use the paths the creator
  // wrote; every version must then also compile on the v3 runtime it will actually run on.
  const legacy = isV3(spec) ? [] : compile(toGraphSpec(spec)).diagnostics;
  const app = await compileWith(spec);
  const errors = [...legacy, ...app.diagnostics].filter(d => d.severity === 'error');
  if (errors.length) throw new AppError(400, 'validation_failed', `${errors[0]!.path}: ${errors[0]!.message}`, {details: errors});
  return spec;
}

export function createPublishingService(store: Store, opts: PublishingOptions) {
  async function views(list: Publication[], withRemixes = false): Promise<PublicationView[]> {
    const creators = await store.getCreators([...new Set(list.flatMap(p => p.creatorId ? [p.creatorId] : []))]);
    const remixes = withRemixes ? await store.remixCounts(list.map(p => p.id)) : null;
    return list.map(p => {
      const c = p.creatorId ? creators.get(p.creatorId) : undefined;
      return {id: p.id, createdAt: p.createdAt, parent: p.parent, spec: p.spec, specVersion: p.specVersion, contentHash: p.contentHash, status: p.status,
        creator: c ? creatorSummary(c) : null, attestation: p.attestation, sources: storedSources(p.spec), ...(remixes ? {remixCount: remixes.get(p.id) ?? 0} : {})};
    });
  }
  const view = async (p: Publication) => (await views([p], true))[0]!;

  /** Readable unless removed by moderation (owners and admins can still audit removed items). */
  async function readable(id: string, actor: Actor): Promise<Publication> {
    const p = await store.getPublication(id);
    if (!p) throw notFound('Publication not found');
    if (p.status === 'removed' && !(actor?.role === 'admin' || (actor && actor.id === p.creatorId))) throw new AppError(404, 'not_found', 'Publication removed by moderation');
    return p;
  }

  return {
    views, view, readable,

    async publish(actor: Actor, body: {spec?: unknown; parent?: unknown}): Promise<PublicationView> {
      if (!can(actor, {type: 'publish'}, opts)) throw unauthenticated('Sign in with a Solana wallet to publish');
      if ((await store.countPublications()) >= opts.maxPublications) throw new AppError(507, 'storage_full', 'Local publication limit reached');
      const spec = await validatePublishable(body.spec, opts.compile);
      let parent: Publication | null = null;
      if (body.parent !== undefined && body.parent !== null) {
        parent = typeof body.parent === 'string' ? await store.getPublication(body.parent) : null;
        if (!parent || parent.spec.type !== spec.type || parent.status === 'removed') throw badRequest('Invalid remix parent');
      }
      const record: Publication = {id: randomUUID(), createdAt: new Date().toISOString(), parent: parent?.id ?? null, spec, specVersion: storedSpecVersion(spec),
        contentHash: contentHash(spec), creatorId: actor?.id ?? null, status: 'listed', attestation: null};
      await store.insertPublication(record);
      return view(record);
    },

    async list(q: PublicationQuery) { return views(await store.listPublications(q), true); },

    /** Ancestors (nearest first, bounded) and direct remixes. */
    async lineage(id: string, actor: Actor) {
      const p = await readable(id, actor);
      const ancestors: Publication[] = [];
      let cursor = p.parent;
      while (cursor && ancestors.length < 50) {
        const a = await store.getPublication(cursor);
        if (!a) break;
        ancestors.push(a);
        cursor = a.parent;
      }
      const children = (await store.children(id)).filter(c => c.status === 'listed');
      return {ancestors: await views(ancestors), children: await views(children)};
    },

    /** Structural diff against the parent (or any other version) on the upgraded v3 form. */
    async diff(id: string, against: string | null, actor: Actor) {
      const p = await readable(id, actor);
      const otherId = against ?? p.parent;
      if (!otherId) return {base: null, changes: []};
      const base = await readable(otherId, actor);
      return {base: base.id, changes: diffStored(base.spec, p.spec)};
    },

    attestationMessage(p: Publication, wallet: string) { return attestationMessage({id: p.id, contentHash: p.contentHash, parent: p.parent, wallet}); },

    async attest(id: string, actor: Actor, signature: unknown) {
      if (!actor) throw unauthenticated();
      const p = await readable(id, actor);
      if (!can(actor, {type: 'publication.attest', publication: p}, opts)) throw forbidden(p.attestation ? 'This version is already attested' : 'Only the creator can attest this version');
      const message = attestationMessage({id: p.id, contentHash: p.contentHash, parent: p.parent, wallet: actor.wallet});
      if (typeof signature !== 'string' || !verifyWalletSignature(actor.wallet, message, signature)) throw badRequest('Signature does not match the attestation message');
      const ok = await store.setAttestation(id, {wallet: actor.wallet, message, signature, signedAt: new Date().toISOString()});
      if (!ok) throw new AppError(409, 'conflict', 'This version is already attested');
      return view((await store.getPublication(id))!);
    },

    async setStatus(id: string, actor: Actor, status: PublicationStatus, reason: string) {
      if (!actor) throw unauthenticated();
      const p = await store.getPublication(id);
      if (!p) throw notFound('Publication not found');
      const action = status === 'removed' ? 'publication.remove' : p.status === 'removed' ? 'publication.restore' : status === 'unlisted' ? 'publication.unlist' : 'publication.relist';
      if (!can(actor, {type: action, publication: p}, opts)) throw forbidden();
      await store.setPublicationStatus(id, status, {actorId: actor.id, action: `status:${status}`, reason: reason.slice(0, 500)});
      return view((await store.getPublication(id))!);
    },
  };
}
export type PublishingService = ReturnType<typeof createPublishingService>;
