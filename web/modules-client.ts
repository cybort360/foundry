// Resolves the module versions an application pins, through the public module API, so published
// apps and private previews compile exactly as the server validated them.
import {asV3, compileStored, moduleRefs, resolveModules, type CompiledApp, type StoredSpec} from '../src/core/app/index.ts';
import {api} from './api.ts';

export async function compileWithResolvedModules(spec: StoredSpec): Promise<CompiledApp> {
  const v3 = asV3(spec);
  if (!moduleRefs(v3.graph).length) return compileStored(spec);
  try {
    const modules = await resolveModules(v3.graph, async r => (await api<{definition: unknown}>(`/api/modules/${encodeURIComponent(r.id)}/${r.version}`).catch(() => null))?.definition);
    return compileStored(spec, modules);
  } catch {
    return compileStored(spec); // reports the unavailable module versions as diagnostics
  }
}
