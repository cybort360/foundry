// Accounts: public profiles, workspaces and membership, account deletion and suspension.
import {randomUUID} from 'node:crypto';
import {AppError, badRequest, forbidden, notFound} from '../../errors.ts';
import {isSolanaAddress} from '../../../core/solana/base58.ts';
import {ConstraintError, type Row} from '../../persistence/repo.ts';
import type {Creator, Store} from '../../persistence/types.ts';
import {LICENSES, isAdmin, now, oneOf, requireActive, str, type Actor, type License} from './common.ts';

export type WorkspaceRole = 'owner' | 'editor' | 'viewer';
const ROLES: readonly WorkspaceRole[] = ['owner', 'editor', 'viewer'];
const LICENSE_IDS = Object.keys(LICENSES) as License[];

export function createAccountService(store: Store) {
  const {repo} = store;

  async function profile(userId: string): Promise<Row<'creatorProfiles'>> {
    const existing = await repo.get('creatorProfiles', {userId});
    if (existing) return existing;
    // First use: a handle derived from the account id (stable, unique, not the wallet).
    const base = `creator-${userId.replace(/-/g, '').slice(0, 8)}`;
    for (let i = 0; ; i++) {
      try {
        return await repo.insert('creatorProfiles', {userId, handle: i ? `${base}-${i}` : base, headline: '', website: '', acceptsTips: false, defaultLicense: 'CC-BY-4.0', updatedAt: now()});
      } catch (e) {
        if (!(e instanceof ConstraintError) || i > 5) throw e;
        const again = await repo.get('creatorProfiles', {userId});
        if (again) return again;
      }
    }
  }

  async function personalWorkspace(actor: Creator): Promise<Row<'workspaces'>> {
    const ws = await repo.get('workspaces', {ownerId: actor.id, personal: true});
    if (ws) return ws;
    return repo.tx(async tx => {
      const w = await tx.insert('workspaces', {id: randomUUID(), ownerId: actor.id, name: 'Personal', personal: true, createdAt: now()});
      await tx.insert('workspaceMembers', {workspaceId: w.id, userId: actor.id, role: 'owner', createdAt: now()});
      return w;
    });
  }

  /** The actor's role in a workspace, or null if not a member. */
  async function roleIn(workspaceId: string, userId: string): Promise<WorkspaceRole | null> {
    return ((await repo.get('workspaceMembers', {workspaceId, userId}))?.role as WorkspaceRole | undefined) ?? null;
  }

  return {
    profile, personalWorkspace, roleIn,

    async getProfile(actor: Actor) { const a = requireActive(actor, 'edit your profile'); return profile(a.id); },

    async updateProfile(actor: Actor, body: Record<string, unknown>) {
      const a = requireActive(actor, 'edit your profile');
      const p = await profile(a.id);
      const patch: Partial<Row<'creatorProfiles'>> = {updatedAt: now()};
      if (body.handle !== undefined) {
        const h = str(body.handle, 'handle', 30, 3).toLowerCase();
        if (!/^[a-z0-9][a-z0-9-]{2,29}$/.test(h)) throw badRequest('Handles use 3–30 lowercase letters, digits and dashes');
        patch.handle = h;
      }
      if (body.headline !== undefined) patch.headline = str(body.headline, 'headline', 120);
      if (body.website !== undefined) {
        const w = str(body.website, 'website', 200);
        if (w && !/^https:\/\/[^\s<>"']+$/.test(w)) throw badRequest('Website must be an https:// address');
        patch.website = w;
      }
      if (body.acceptsTips !== undefined) { if (typeof body.acceptsTips !== 'boolean') throw badRequest('Invalid acceptsTips'); patch.acceptsTips = body.acceptsTips; }
      if (body.defaultLicense !== undefined) patch.defaultLicense = oneOf(body.defaultLicense, LICENSE_IDS, 'license');
      try { return (await repo.update('creatorProfiles', {userId: p.userId}, patch))[0]!; }
      catch (e) { if (e instanceof ConstraintError) throw new AppError(409, 'conflict', 'That handle is taken'); throw e; }
    },

    async byHandle(handle: string) {
      const p = await repo.get('creatorProfiles', {handle: handle.toLowerCase()});
      const c = p ? await store.getCreator(p.userId) : null;
      if (!p || !c || c.status === 'deleted') throw notFound('Creator not found');
      return {creator: c, profile: p};
    },

    async workspaces(actor: Actor) {
      const a = requireActive(actor, 'use workspaces');
      await personalWorkspace(a);
      const memberships = await repo.find('workspaceMembers', {userId: a.id});
      const list = await repo.find('workspaces', {id: memberships.map(m => m.workspaceId)}, {order: [['personal', 'desc'], ['createdAt', 'asc']]});
      const role = new Map(memberships.map(m => [m.workspaceId, m.role]));
      return Promise.all(list.map(async w => ({...w, role: role.get(w.id)!, members: await repo.count('workspaceMembers', {workspaceId: w.id})})));
    },

    async createWorkspace(actor: Actor, body: Record<string, unknown>) {
      const a = requireActive(actor, 'create a workspace');
      if ((await repo.count('workspaces', {ownerId: a.id})) >= 20) throw new AppError(409, 'conflict', 'Workspace limit reached (20)');
      const name = str(body.name, 'workspace name', 60, 1);
      return repo.tx(async tx => {
        const w = await tx.insert('workspaces', {id: randomUUID(), ownerId: a.id, name, personal: false, createdAt: now()});
        await tx.insert('workspaceMembers', {workspaceId: w.id, userId: a.id, role: 'owner', createdAt: now()});
        return w;
      });
    },

    async members(actor: Actor, workspaceId: string) {
      const a = requireActive(actor, 'see workspace members');
      if (!(await roleIn(workspaceId, a.id))) throw notFound('Workspace not found');
      const ms = await repo.find('workspaceMembers', {workspaceId}, {order: [['createdAt', 'asc']]});
      const people = await store.getCreators(ms.map(m => m.userId));
      return ms.map(m => ({userId: m.userId, role: m.role, displayName: people.get(m.userId)?.displayName ?? 'Unknown'}));
    },

    /** Owners add members by wallet address; the person must already have signed in once. */
    async addMember(actor: Actor, workspaceId: string, body: Record<string, unknown>) {
      const a = requireActive(actor, 'manage members');
      const ws = await repo.get('workspaces', {id: workspaceId});
      if (!ws || !(await roleIn(workspaceId, a.id))) throw notFound('Workspace not found');
      if ((await roleIn(workspaceId, a.id)) !== 'owner') throw forbidden('Only the workspace owner can manage members');
      if (ws.personal) throw badRequest('Personal workspaces cannot be shared; create a team workspace');
      if (!isSolanaAddress(body.wallet)) throw badRequest('Invalid wallet address');
      const role = oneOf(body.role, ['editor', 'viewer'] as const, 'role');
      const person = await store.getCreatorByWallet(body.wallet);
      if (!person || person.status !== 'active') throw notFound('No active FOUNDRY account uses that wallet');
      if (person.id === a.id) throw badRequest('You already own this workspace');
      const existing = await repo.get('workspaceMembers', {workspaceId, userId: person.id});
      if (existing) return (await repo.update('workspaceMembers', {workspaceId, userId: person.id}, {role}))[0]!;
      return repo.insert('workspaceMembers', {workspaceId, userId: person.id, role, createdAt: now()});
    },

    async removeMember(actor: Actor, workspaceId: string, userId: string) {
      const a = requireActive(actor, 'manage members');
      const role = await roleIn(workspaceId, a.id);
      if (!role) throw notFound('Workspace not found');
      // Owners remove anyone but themselves; members may leave.
      if (userId === a.id ? role === 'owner' : role !== 'owner') throw forbidden(userId === a.id ? 'The owner cannot leave their workspace' : 'Only the workspace owner can remove members');
      await repo.remove('workspaceMembers', {workspaceId, userId});
      return {ok: true};
    },

    /**
     * Deletes an account. Personal data is erased (profile, projects, drafts, favourites, reviews,
     * comments, collections, listings, saved objects); published applications are unpublished.
     * Immutable records (published versions, payment ledger) remain, attributed to "Deleted creator".
     */
    async deleteAccount(actor: Actor, body: Record<string, unknown>) {
      const a = requireActive(actor, 'delete your account');
      if (body.confirm !== a.wallet) throw badRequest('Type your wallet address to confirm deletion');
      await repo.tx(async tx => {
        const owned = await tx.find('workspaces', {ownerId: a.id});
        const ownedIds = owned.map(w => w.id);
        await tx.update('applications', {ownerId: a.id, status: 'published'}, {status: 'unpublished', updatedAt: now()});
        await tx.update('applications', {ownerId: a.id}, {projectId: null});
        const projects = await tx.find('projects', {ownerId: a.id});
        await tx.update('remixes', {projectId: projects.map(p => p.id)}, {projectId: null});
        await tx.update('remixes', {createdBy: a.id}, {createdBy: null});
        await tx.update('remixes', {sourceCreatorId: a.id}, {sourceCreatorId: null});
        await tx.remove('projects', {ownerId: a.id});
        await tx.remove('projects', {workspaceId: ownedIds});
        await tx.remove('workspaceMembers', {workspaceId: ownedIds});
        await tx.remove('workspaceMembers', {userId: a.id});
        await tx.remove('workspaces', {ownerId: a.id});
        await tx.remove('favourites', {userId: a.id});
        await tx.remove('reviews', {userId: a.id});
        await tx.remove('comments', {userId: a.id});
        const cols = await tx.find('collections', {ownerId: a.id});
        await tx.remove('collectionItems', {collectionId: cols.map(c => c.id)});
        await tx.remove('collections', {ownerId: a.id});
        await tx.remove('marketplaceListings', {sellerId: a.id});
        await tx.remove('reusableComponents', {creatorId: a.id});
        await tx.update('usageEvents', {userId: a.id}, {userId: null});
        await tx.update('moderationReports', {reporterId: a.id}, {reporterId: null});
        await tx.remove('creatorProfiles', {userId: a.id});
        // Linked wallets are released, and unpaid devnet payment requests are withdrawn.
        await tx.remove('walletLinks', {creatorId: a.id});
        await tx.update('paymentIntents', {payerId: a.id, status: 'pending'}, {status: 'cancelled', updatedAt: now()});
      });
      for (const d of await store.listDrafts(a.id)) await store.deleteDraft(d.id);
      for (const p of await store.listMarketObjects(a.id)) await store.deleteMarketObject(p.id);
      await store.updateCreator(a.id, {status: 'deleted', displayName: 'Deleted creator', bio: '', wallet: `deleted-${a.id}`});
      await store.deleteSessionsOf(a.id);
      return {ok: true};
    },

    /** Moderation: suspend or reinstate an account. Suspension signs the account out everywhere. */
    async setSuspended(actor: Actor, userId: string, suspended: boolean) {
      if (!isAdmin(actor)) throw forbidden();
      const target = await store.getCreator(userId);
      if (!target || target.status === 'deleted') throw notFound('Account not found');
      if (target.role === 'admin') throw forbidden('Admins cannot be suspended here');
      await store.updateCreator(userId, {status: suspended ? 'suspended' : 'active'});
      if (suspended) await store.deleteSessionsOf(userId);
      return {ok: true, status: suspended ? 'suspended' : 'active'};
    },

    roles: ROLES,
  };
}
export type AccountService = ReturnType<typeof createAccountService>;
