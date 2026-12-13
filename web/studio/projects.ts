// Local projects: creator-owned work in progress, kept in this browser (private until published).
// Each save keeps the previous good copy, so a damaged save can be recovered; named versions
// (checkpoints) can be compared and restored; published version ids are recorded per project.
import {parseSpecV3, type SpecV3} from '../../src/core/app/spec.ts';
import type {Spec} from './model.ts';

/** `serverProjectId` links this local project to a project in the creator's account (and its application). */
export interface ProjectMeta { id: string; title: string; updatedAt: string; createdAt: string; parent: string | null; draftId?: string; serverProjectId?: string; serverRevision?: number }
export interface Checkpoint { id: string; label: string; at: string; spec: SpecV3; publication?: string }
export interface Project extends ProjectMeta { spec: Spec; checkpoints: Checkpoint[]; published: {id: string; at: string; contentHash: string}[] }

const INDEX = 'foundry.projects.v1', KEY = (id: string) => `foundry.project.${id}`, PREV = (id: string) => `foundry.project.${id}.prev`;
const MAX_PROJECTS = 50, MAX_CHECKPOINTS = 30;

const read = <T>(key: string): T | null => { try { const s = localStorage.getItem(key); return s ? JSON.parse(s) as T : null; } catch { return null; } };
const write = (key: string, v: unknown) => localStorage.setItem(key, JSON.stringify(v));
const newId = () => crypto.randomUUID().slice(0, 8);

export function listProjects(): ProjectMeta[] { return (read<ProjectMeta[]>(INDEX) ?? []).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)); }
function saveIndex(list: ProjectMeta[]) { write(INDEX, list.slice(0, MAX_PROJECTS)); }

export function createProject(spec: Spec, parent: string | null = null): Project {
  const now = new Date().toISOString();
  const p: Project = {id: newId(), title: spec.title, createdAt: now, updatedAt: now, parent, spec: structuredClone(spec), checkpoints: [], published: []};
  if (listProjects().length >= MAX_PROJECTS) throw new Error(`You can keep up to ${MAX_PROJECTS} local projects; delete one first`);
  saveProject(p);
  return p;
}

/** Validates a stored project; a damaged one falls back to the previous good save. */
export function loadProject(id: string): {project: Project; recovered: boolean} | null {
  const valid = (p: Project | null): p is Project => { if (!p?.spec) return false; try { parseSpecV3(p.spec); return true; } catch { return false; } };
  const cur = read<Project>(KEY(id));
  if (valid(cur)) return {project: cur, recovered: false};
  const prev = read<Project>(PREV(id));
  if (valid(prev)) return {project: prev, recovered: true};
  return null;
}

/** Saves the project. Invalid intermediate specs are still saved (work is never lost); the
 *  previous copy is kept only when it was structurally valid. */
export function saveProject(p: Project) {
  p.updatedAt = new Date().toISOString();
  p.title = p.spec.title || p.title;
  const old = localStorage.getItem(KEY(p.id));
  if (old) { try { const o = JSON.parse(old) as Project; parseSpecV3(o.spec); localStorage.setItem(PREV(p.id), old); } catch { /* keep the older good copy */ } }
  write(KEY(p.id), p);
  const meta: ProjectMeta = {id: p.id, title: p.title, updatedAt: p.updatedAt, createdAt: p.createdAt, parent: p.parent, ...(p.draftId ? {draftId: p.draftId} : {}), ...(p.serverProjectId ? {serverProjectId: p.serverProjectId} : {})};
  saveIndex([meta, ...listProjects().filter(x => x.id !== p.id)]);
}

export function duplicateProject(id: string): Project | null {
  const src = loadProject(id)?.project;
  if (!src) return null;
  // A copy is a new piece of work: it is not linked to the original's account project.
  const copy = createProject({...structuredClone(src.spec), title: `${src.spec.title.slice(0, 62)} (copy)`}, src.parent);
  return copy;
}
export function deleteProject(id: string) {
  localStorage.removeItem(KEY(id)); localStorage.removeItem(PREV(id));
  saveIndex(listProjects().filter(x => x.id !== id));
}
export function addCheckpoint(p: Project, label: string, publication?: string): Checkpoint {
  const c: Checkpoint = {id: newId(), label: label.slice(0, 60) || 'Version', at: new Date().toISOString(), spec: parseSpecV3(p.spec), ...(publication ? {publication} : {})};
  p.checkpoints = [c, ...p.checkpoints].slice(0, MAX_CHECKPOINTS);
  saveProject(p);
  return c;
}
