// Persistent Studio projects. A project lives in a workspace; its working copy is a draft row
// with the project's id. Members with the editor role may change drafts; only the project owner
// publishes, renames, archives or deletes.
import {randomUUID} from 'node:crypto';
import {AppError, badRequest, forbidden, notFound} from '../../errors.ts';
import type {Store} from '../../persistence/types.ts';
import type {AccountService, WorkspaceRole} from './accounts.ts';
import {now, requireActive, str, type Actor, type Project} from './common.ts';

export const MAX_PROJECTS = 200;
const BLANK = {type: 'foundry', version: 3, title: 'Untitled application', description: 'Describe what this application shows.', author: 'Creator', theme: 'mint', ui: {type: 'grid', id: 'root', children: []}};

export interface ProjectAccess { project: Project; role: WorkspaceRole; owner: boolean }

export function createProjectService(store: Store, accounts: AccountService) {
  const {repo} = store;

  /** Loads a project the actor can see; hides projects of other workspaces as "not found". */
  async function access(actor: Actor, id: string, need: 'read' | 'write' | 'own' = 'read'): Promise<ProjectAccess> {
    const a = requireActive(actor, 'open projects');
    const project = /^[0-9a-f-]{36}$/i.test(id) ? await repo.get('projects', {id}) : null;
    const role = project ? await accounts.roleIn(project.workspaceId, a.id) : null;
    if (!project || !role) throw notFound('Project not found');
    const owner = project.ownerId === a.id;
    if (need === 'write' && !(owner || role === 'owner' || role === 'editor')) throw forbidden('Viewers cannot edit this project');
    if (need === 'own' && !owner) throw forbidden('Only the project owner can do this');
    return {project, role, owner};
  }

  async function create(actor: Actor, body: {title?: unknown; spec?: unknown; workspaceId?: unknown}, extra: {skipLimit?: boolean} = {}) {
    const a = requireActive(actor, 'save projects to your account');
    if (!extra.skipLimit && (await repo.count('projects', {ownerId: a.id})) >= MAX_PROJECTS) throw new AppError(409, 'conflict', `Project limit reached (${MAX_PROJECTS})`);
    const ws = body.workspaceId === undefined ? await accounts.personalWorkspace(a) : await repo.get('workspaces', {id: String(body.workspaceId)});
    const role = ws ? await accounts.roleIn(ws.id, a.id) : null;
    if (!ws || !role) throw notFound('Workspace not found');
    if (role === 'viewer') throw forbidden('Viewers cannot create projects in this workspace');
    const spec = body.spec === undefined ? {...BLANK, author: a.displayName.slice(0, 40)} : body.spec;
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw badRequest('spec must be an object');
    const title = body.title === undefined ? titleOf(spec) : str(body.title, 'title', 70, 1);
    const t = now(), id = randomUUID();
    const project = await repo.insert('projects', {id, workspaceId: ws.id, ownerId: a.id, title, applicationId: null, archived: false, createdAt: t, updatedAt: t});
    const draft = await store.saveDraft({id, creatorId: a.id, projectId: id, revision: 1, title, spec, createdAt: t, updatedAt: t});
    return {project, draft, role: role as WorkspaceRole};
  }

  return {
    access, create,

    async list(actor: Actor, opts: {archived?: boolean} = {}) {
      const a = requireActive(actor, 'see your projects');
      await accounts.personalWorkspace(a);
      const memberships = await repo.find('workspaceMembers', {userId: a.id});
      const projects = await repo.find('projects', {workspaceId: memberships.map(m => m.workspaceId), archived: opts.archived ?? false}, {order: [['updatedAt', 'desc']]});
      const apps = await repo.find('applications', {id: projects.flatMap(p => p.applicationId ? [p.applicationId] : [])});
      const bySlug = new Map(apps.map(x => [x.id, x]));
      const role = new Map(memberships.map(m => [m.workspaceId, m.role]));
      return projects.map(p => {
        const app = p.applicationId ? bySlug.get(p.applicationId) : undefined;
        return {...p, role: role.get(p.workspaceId), owner: p.ownerId === a.id, application: app ? {slug: app.slug, status: app.status, visibility: app.visibility, latestVersion: app.latestVersion} : null};
      });
    },

    async get(actor: Actor, id: string) {
      const {project, role, owner} = await access(actor, id);
      const draft = await store.getDraft(id);
      const app = project.applicationId ? await repo.get('applications', {id: project.applicationId}) : null;
      const remix = await repo.get('remixes', {projectId: id});
      const source = remix ? await repo.get('applications', {id: remix.sourceApplicationId}) : null;
      return {project, role, owner, draft: draft ? {spec: draft.spec, revision: draft.revision ?? 1, updatedAt: draft.updatedAt} : null,
        application: app ? {slug: app.slug, status: app.status, visibility: app.visibility, latestVersion: app.latestVersion, category: app.category, tags: app.tags, remixPolicy: app.remixPolicy, license: app.license} : null,
        remixOf: remix && source ? {slug: source.slug, title: source.title, version: remix.sourceVersion, license: remix.license} : null};
    },

    /** Saves the working copy. `revision` must be the one the writer loaded (409 otherwise). */
    async saveDraft(actor: Actor, id: string, body: {spec?: unknown; revision?: unknown}) {
      const {project} = await access(actor, id, 'write');
      const spec = body.spec;
      if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw badRequest('spec must be an object');
      const current = await store.getDraft(id);
      const revision = current?.revision ?? 1;
      if (body.revision !== revision) throw new AppError(409, 'conflict', 'This project was changed elsewhere; reload it before saving', {details: {revision}});
      const t = now(), title = titleOf(spec);
      await store.saveDraft({id, creatorId: project.ownerId, projectId: id, revision: revision + 1, title, spec, createdAt: current?.createdAt ?? t, updatedAt: t});
      await repo.update('projects', {id}, {title, updatedAt: t});
      return {revision: revision + 1, updatedAt: t};
    },

    async update(actor: Actor, id: string, body: {title?: unknown; archived?: unknown}) {
      await access(actor, id, 'own');
      const patch: Partial<Project> = {updatedAt: now()};
      if (body.title !== undefined) patch.title = str(body.title, 'title', 70, 1);
      if (body.archived !== undefined) { if (typeof body.archived !== 'boolean') throw badRequest('Invalid archived'); patch.archived = body.archived; }
      return (await repo.update('projects', {id}, patch))[0]!;
    },

    /** Deletes a project and its draft. Its published application and versions are kept. */
    async remove(actor: Actor, id: string) {
      await access(actor, id, 'own');
      await repo.tx(async tx => {
        await tx.update('applications', {projectId: id}, {projectId: null});
        await tx.update('remixes', {projectId: id}, {projectId: null});
        await tx.remove('projects', {id});
      });
      await store.deleteDraft(id);
      return {ok: true};
    },
  };
}
export type ProjectService = ReturnType<typeof createProjectService>;

export function titleOf(spec: unknown): string {
  const t = (spec as {title?: unknown}).title;
  return typeof t === 'string' && t.trim() ? t.trim().slice(0, 70) : 'Untitled application';
}
