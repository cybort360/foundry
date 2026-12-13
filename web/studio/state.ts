// Studio state: the working specification, undo/redo history, selection, compile results (with
// module versions fetched on demand) and change notification. Editors call `update`, which records
// one undoable step (consecutive edits to the same field coalesce) and recompiles.
import {SpecError} from '../../src/core/spec/common.ts';
import {parseSpecV3} from '../../src/core/app/spec.ts';
import {compileWithModules, type CompiledApp, type Diagnostic} from '../../src/core/app/compile.ts';
import {moduleRefs, parseModule, refKey, type ModuleDefinition} from '../../src/core/app/modules.ts';
import {api} from '../api.ts';
import type {Spec} from './model.ts';

export type Mode = 'logic' | 'design' | 'preview';
export type SelectionKind = 'app' | 'node' | 'var' | 'component' | 'group' | 'edge';
export interface Selection { kind: SelectionKind; ids: string[] }
export type Change = 'spec' | 'selection' | 'mode' | 'modules' | 'saved';

const HISTORY_LIMIT = 200, COALESCE_MS = 900;

export class StudioState {
  spec: Spec;
  app: CompiledApp | null = null;
  lastGood: CompiledApp | null = null;
  structural: {path: string; message: string}[] = [];
  selection: Selection = {kind: 'app', ids: []};
  mode: Mode = 'logic';
  /** Fetched module definitions by "id@version" (immutable, so cached for the session). */
  readonly modules = new Map<string, ModuleDefinition>();
  private readonly missing = new Set<string>();
  private past: string[] = [];
  private future: string[] = [];
  private lastKey = '';
  private lastAt = 0;
  private readonly listeners = new Set<(c: Change) => void>();
  revision = 0;

  constructor(spec: Spec) { this.spec = structuredClone(spec); this.analyse(); }

  on(f: (c: Change) => void) { this.listeners.add(f); return () => this.listeners.delete(f); }
  emit(c: Change) { for (const f of [...this.listeners]) f(c); }

  /** One undoable edit. `key` coalesces rapid edits of the same thing (typing, dragging). */
  update(fn: (spec: Spec) => void, key = ''): void {
    const before = JSON.stringify(this.spec);
    fn(this.spec);
    const after = JSON.stringify(this.spec);
    if (after === before) return;
    const now = Date.now();
    if (!(key && key === this.lastKey && now - this.lastAt < COALESCE_MS)) {
      this.past.push(before);
      if (this.past.length > HISTORY_LIMIT) this.past.shift();
    }
    this.lastKey = key; this.lastAt = now;
    this.future = [];
    this.changed();
  }
  /** Replaces the whole spec (import, restore a version) as one undoable step. */
  replace(spec: Spec) { this.update(s => { for (const k of Object.keys(s)) delete (s as Record<string, unknown>)[k]; Object.assign(s, structuredClone(spec)); }); }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
  undo() { const prev = this.past.pop(); if (prev === undefined) return; this.future.push(JSON.stringify(this.spec)); this.spec = JSON.parse(prev); this.lastKey = ''; this.changed(); }
  redo() { const next = this.future.pop(); if (next === undefined) return; this.past.push(JSON.stringify(this.spec)); this.spec = JSON.parse(next); this.lastKey = ''; this.changed(); }

  select(kind: SelectionKind, ids: string[] = []) { this.selection = {kind, ids}; this.emit('selection'); }
  setMode(m: Mode) { if (m !== this.mode) { this.mode = m; this.emit('mode'); } }

  private changed() {
    this.revision++;
    this.analyse();
    // Drop a selection whose item no longer exists.
    const sel = this.selection;
    if (sel.ids.length && (sel.kind === 'node' || sel.kind === 'component' || sel.kind === 'var') && this.app) {
      const exists = (id: string) => sel.kind === 'component' ? this.app!.components.has(id) || JSON.stringify(this.spec.ui).includes(`"id":"${id}"`) : sel.kind === 'var' ? [...this.spec.inputs, ...this.spec.state].some(v => v.id === id) : JSON.stringify([this.spec.sources, this.spec.graph, this.spec.objects, this.spec.conditions]).includes(`"id":"${id}"`);
      const keep = sel.ids.filter(exists);
      if (keep.length !== sel.ids.length) this.selection = keep.length ? {kind: sel.kind, ids: keep} : {kind: 'app', ids: []};
    }
    this.emit('spec');
  }

  analyse() {
    try {
      const parsed = parseSpecV3(this.spec);
      this.structural = [];
      this.app = compileWithModules(parsed, this.modules);
      if (this.app.ok) this.lastGood = this.app;
      void this.fetchModules(parsed.graph);
    } catch (e) {
      if (!(e instanceof SpecError)) throw e;
      this.structural = e.issues; this.app = null;
    }
  }
  /** Loads module versions the spec references (transitively); recompiles when any arrive. */
  private async fetchModules(nodes: readonly {type: string; config?: Record<string, unknown>}[], depth = 0): Promise<void> {
    const want = moduleRefs(nodes).filter(r => !this.modules.has(refKey(r)) && !this.missing.has(refKey(r)));
    if (!want.length || depth > 3) return;
    let got = false;
    await Promise.all(want.map(async r => {
      try {
        const m = await api<{definition: unknown}>(`/api/modules/${encodeURIComponent(r.id)}/${r.version}`);
        const def = parseModule(m.definition);
        this.modules.set(refKey(r), def); got = true;
        await this.fetchModules(def.graph, depth + 1);
      } catch { this.missing.add(refKey(r)); }
    }));
    if (got) { this.analyse(); this.emit('modules'); }
  }
  addModule(key: string, def: ModuleDefinition) { this.modules.set(key, def); this.missing.delete(key); }

  get known(): CompiledApp | null { return this.app ?? this.lastGood; }
  diagnostics(): Diagnostic[] { return [...this.structural.map(i => ({severity: 'error' as const, path: i.path, message: i.message})), ...(this.app?.diagnostics ?? [])]; }
  errors(): Diagnostic[] { return this.diagnostics().filter(d => d.severity === 'error'); }
  errorsAt(prefix: string) { return this.errors().filter(d => d.path === prefix || d.path.startsWith(`${prefix}.`)); }
  /** Node ids with an error (for highlighting on the canvas). */
  errorNodes(): Set<string> {
    const out = new Set<string>();
    for (const d of this.errors()) {
      if (d.node) out.add(d.node);
      const m = /^(sources|graph|objects|conditions|inputs|state)\.(\d+)/.exec(d.path);
      if (m) { const n = (this.spec[m[1] as 'graph'] as {id: string}[])[Number(m[2])]; if (n) out.add(n.id); }
    }
    return out;
  }
}
