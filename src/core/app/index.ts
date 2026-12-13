// Public surface of the v3 application runtime, plus helpers that treat every stored format
// (v1 from v0.2, v2 from v0.3, v3) uniformly. Stored specs are never rewritten; older ones are
// upgraded to v3 when they are read, compiled or diffed.
import {diffSpecs, isV2, specSources, validateSpec, SpecError, type AnySpec} from '../spec/index.ts';
import {compileWithModules, type CompiledApp} from './compile.ts';
import type {ModuleSet} from './modules.ts';
import {upgradeToV3} from './migrate.ts';
import {parseSpecV3, type SpecV3} from './spec.ts';

export type StoredSpec = AnySpec | SpecV3;
export type SpecVersion = 1 | 2 | 3;
export const isV3 = (s: unknown): s is SpecV3 => !!s && typeof s === 'object' && (s as {version?: unknown}).version === 3;

/** Validates any supported version; v1 and v2 keep their exact v0.2/v0.3 validation output. */
export function validateStoredSpec(s: unknown): StoredSpec {
  if (isV3(s)) return parseSpecV3(s);
  const v = s && typeof s === 'object' ? (s as {version?: unknown}).version : undefined;
  if (v !== undefined && v !== 2) throw new SpecError([{path: 'version', message: 'Unsupported specification version'}]);
  return validateSpec(s);
}

export const storedSpecVersion = (s: StoredSpec): SpecVersion => isV3(s) ? 3 : isV2(s as AnySpec) ? 2 : 1;

/** The v3 form of any stored spec (structurally validated). */
export const asV3 = (s: StoredSpec): SpecV3 => isV3(s) ? s : parseSpecV3(upgradeToV3(s));

/** Compiles any stored spec on the v3 runtime (module references need their definitions). */
export const compileStored = (s: StoredSpec, modules?: ModuleSet): CompiledApp => compileWithModules(asV3(s), modules);

/** Data source tags used for marketplace filtering ("coins", "pools", or a catalog family). */
export function storedSources(s: StoredSpec): string[] {
  if (!isV3(s)) return specSources(s);
  const tags = s.sources.map(n => n.type === 'data.collection' ? 'coins' : n.type === 'data.pools' ? 'pools' : n.type.replace(/^data\./, ''));
  return [...new Set([...tags, ...(s.objects.length ? ['objects'] : [])])];
}

/** Structural diff on the v3 form, so a v1 parent and a v3 remix compare meaningfully. */
export const diffStored = (before: StoredSpec, after: StoredSpec) => diffSpecs(asV3(before), asV3(after));

export {compileApp, compileWithModules, checkModule, compileSpecV3, assertApp, AppCompileError, type CompiledApp, type Diagnostic} from './compile.ts';
export {createSession, type Session, type NodeRecord, type PassInfo} from './session.ts';
export {renderApp, renderComponent, componentDeps} from './render.ts';
export {inspect, inspectorHtml} from './inspector.ts';
export {upgradeToV3, upgradeV2toV3} from './migrate.ts';
export {parseSpecV3, specV3, PLATFORM_LIMITS, type SpecV3, type SpecV3Input} from './spec.ts';
export {NODE_TYPES, CATEGORY_LABEL} from './nodes.ts';
export {COMPONENT_TYPES} from './components.ts';
export {originals, templates, converted, guideMarkdown, withGuide, type Template, type TemplateGuide, type TemplateTier} from './templates.ts';
export {createLoader} from './loader.ts';
export {parseModule, resolveModules, moduleRefs, expandModules, refKey, ModuleError, MODULE_KINDS, MODULE_LIMITS, type ModuleDefinition, type ModuleDefinitionInput, type ModuleRef, type ModuleSet, type ModuleUse} from './modules.ts';
