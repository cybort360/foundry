// Specification v3: a complete declarative application. Structural validation lives here (zod/mini,
// shipped to the browser); semantic validation (ports, types, cycles, limits, UI bindings) lives in
// the compiler so every problem gets a precise, path-addressed diagnostic.
import * as z from 'zod/mini';
import {choice, cappedList, text, THEMES, parseWith} from '../spec/common.ts';

export const IDENT_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const ident = (name: string) => z.string({error: `Invalid ${name}`}).check(z.regex(IDENT_RE, {error: `Invalid ${name}: use letters, digits and _ (max 32)`}));
const shortText = (max: number) => z.string().check(z.maxLength(max));
const scalar = z.union([z.number().check(z.refine(Number.isFinite, {error: 'Invalid number'})), z.string().check(z.maxLength(200)), z.boolean(), z.null()]);

/** Platform ceilings. A spec may lower these in `limits`, never raise them. */
export const PLATFORM_LIMITS = {
  maxNodes: 80, maxComponents: 120, maxGraphDepth: 24, maxUiDepth: 8, maxRows: 5000,
  timeBudgetMs: 500, maxStateBytes: 4096, maxVars: 32, maxEvents: 16, maxActions: 8, maxObjects: 8,
} as const;
export type Limits = {-readonly [K in keyof typeof PLATFORM_LIMITS]: number};

export const VAR_KINDS = ['number', 'text', 'boolean', 'asset', 'timeframe', 'choice'] as const;
const option = z.object({value: z.string().check(z.minLength(1), z.maxLength(100)), label: text('option label', 80)});

/** User-controlled input variable (shown through controls). */
export const inputVar = z.object({
  id: ident('input id'), label: text('input label', 60), kind: choice(VAR_KINDS, 'input kind'),
  initial: scalar,
  min: z.optional(z.number()), max: z.optional(z.number()), step: z.optional(z.number().check(z.positive())),
  /** How a number input's value is shown (for example $100,000). Display only: the value stays a plain number. */
  unit: z.optional(choice(['', 'USD', '%'] as const, 'input unit')),
  options: z.optional(z.array(option).check(z.minLength(1), z.maxLength(24))),
  maxLength: z.optional(z.int().check(z.gte(1), z.lte(200))),
});
/** Internal application variable (changed only by event handlers). */
export const stateVar = z.object({
  id: ident('state id'), label: z.optional(shortText(60)), kind: choice(['number', 'text', 'boolean'] as const, 'state kind'), initial: scalar,
  min: z.optional(z.number()), max: z.optional(z.number()),
});

/** Port binding: "node", "node.port", "$variable", or a literal {value}. */
export const binding = z.union([z.string().check(z.regex(/^(\$?[A-Za-z][A-Za-z0-9_]{0,31})(\.[A-Za-z][A-Za-z0-9_]{0,31})?$/, {error: 'Invalid binding'})), z.object({value: scalar})]);
export type Binding = z.output<typeof binding>;

export const nodeSpec = z.object({
  id: ident('node id'), type: z.string().check(z.regex(/^[a-z][a-z_.]{1,40}$/, {error: 'Invalid node type'})),
  inputs: z._default(z.record(z.string(), z.union([binding, z.array(binding).check(z.maxLength(8))])), {}),
  config: z._default(z.record(z.string(), z.unknown()), {}),
  label: z.optional(shortText(60)),
});

export const objectSpec = z.object({
  id: ident('Market Object id'), title: text('Market Object title', 80),
  /** Declared output so the graph can be type-checked before resolution. */
  output: choice(['number', 'series', 'table', 'boolean', 'text'] as const, 'Market Object output'),
  unit: z._default(shortText(12), ''),
  definition: z.record(z.string(), z.unknown()),
});

export const conditionSpec = z.object({id: ident('condition id'), label: z.optional(shortText(80)), when: z.string().check(z.minLength(1), z.maxLength(500))});

export const actionSpec = z.union([
  z.object({set: ident('variable'), to: z.string().check(z.minLength(1), z.maxLength(500))}),
  z.object({toggle: ident('variable')}),
  z.object({reset: z.union([z.literal('all'), z.array(ident('variable')).check(z.minLength(1), z.maxLength(32))])}),
  z.object({refresh: z.union([z.literal('all'), z.array(ident('source')).check(z.minLength(1), z.maxLength(16))])}),
], {error: 'Invalid action'});
export const eventSpec = z.object({id: ident('event id'), actions: z.array(actionSpec).check(z.minLength(1), z.maxLength(PLATFORM_LIMITS.maxActions))});

/** Design-time presentation of a component: a closed set of tokens (no CSS), so styling can never
 *  inject markup, scripts or arbitrary properties. Colours are validated #rrggbb values. */
export const STYLE_OPTIONS = {
  height: ['auto', 'sm', 'md', 'lg', 'xl'], text: ['sm', 'md', 'lg', 'xl'], weight: ['normal', 'medium', 'bold'],
  align: ['start', 'center', 'end'], tone: ['default', 'accent', 'good', 'bad', 'muted'], background: ['default', 'none', 'subtle', 'accent'],
  padding: ['none', 'sm', 'md', 'lg'], gap: ['sm', 'md', 'lg'], border: ['default', 'none', 'accent'],
  mobile: ['show', 'hide', 'full'], desktop: ['show', 'hide'],
} as const;
export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
export const componentStyle = z.strictObject({
  colSpan: z.optional(z.int({error: 'Column span must be 1–4'}).check(z.gte(1, {error: 'Column span must be 1–4'}), z.lte(4, {error: 'Column span must be 1–4'}))),
  color: z.optional(z.string().check(z.regex(HEX_COLOR, {error: 'Colour must be #rrggbb'}))),
  height: z.optional(choice(STYLE_OPTIONS.height, 'height')),
  text: z.optional(choice(STYLE_OPTIONS.text, 'text')),
  weight: z.optional(choice(STYLE_OPTIONS.weight, 'weight')),
  align: z.optional(choice(STYLE_OPTIONS.align, 'align')),
  tone: z.optional(choice(STYLE_OPTIONS.tone, 'tone')),
  background: z.optional(choice(STYLE_OPTIONS.background, 'background')),
  padding: z.optional(choice(STYLE_OPTIONS.padding, 'padding')),
  gap: z.optional(choice(STYLE_OPTIONS.gap, 'gap')),
  border: z.optional(choice(STYLE_OPTIONS.border, 'border')),
  mobile: z.optional(choice(STYLE_OPTIONS.mobile, 'mobile')),
  desktop: z.optional(choice(STYLE_OPTIONS.desktop, 'desktop')),
}, {error: 'Invalid style'});
export type ComponentStyle = z.output<typeof componentStyle>;

const coord = z.number().check(z.refine(n => Number.isFinite(n) && Math.abs(n) <= 100000, {error: 'Invalid position'}));
/** Logic-mode canvas layout: node positions and visual groups. Presentation only; never executed. */
export const canvasSpec = z.object({
  nodes: z._default(z.record(z.string().check(z.regex(IDENT_RE)), z.object({x: coord, y: coord})).check(z.refine(r => Object.keys(r).length <= 200, {error: 'Too many node positions'})), {}),
  groups: z._default(z.array(z.object({
    id: ident('group id'), label: text('group label', 40),
    nodes: z.array(ident('node id')).check(z.maxLength(80)),
    tone: z._default(choice(['accent', 'good', 'bad', 'muted'] as const, 'group tone'), 'muted'),
  })).check(z.maxLength(16, {error: 'At most 16 groups'})), []),
});

export const specV3 = z.object({
  type: choice(['foundry'], 'type'),
  version: z.literal(3),
  // Metadata (top level: indexed by search, cards and covers exactly as in v1/v2).
  title: text('title', 70),
  description: text('description', 300),
  author: text('author', 40),
  theme: choice(THEMES, 'theme'),
  meta: z._default(z.object({tags: z._default(z.array(z.string().check(z.minLength(1), z.maxLength(24))).check(z.maxLength(6)), [])}), {tags: []}),
  // Data sources, Market Objects, variables.
  sources: z._default(cappedList(nodeSpec, 'sources', 16), []),
  objects: z._default(cappedList(objectSpec, 'objects', PLATFORM_LIMITS.maxObjects), []),
  inputs: z._default(cappedList(inputVar, 'inputs', 24), []),
  state: z._default(cappedList(stateVar, 'state', 16), []),
  // Computation graph and named conditions.
  graph: z._default(cappedList(nodeSpec, 'graph nodes', PLATFORM_LIMITS.maxNodes), []),
  conditions: z._default(cappedList(conditionSpec, 'conditions', 24), []),
  // UI component tree (validated by the compiler against the component registry).
  ui: z.record(z.string(), z.unknown()),
  events: z._default(cappedList(eventSpec, 'events', PLATFORM_LIMITS.maxEvents), []),
  layout: z._default(z.object({
    columns: z._default(z.int().check(z.gte(1), z.lte(4)), 2),
    density: z._default(choice(['comfortable', 'compact'] as const, 'density'), 'comfortable'),
    width: z._default(choice(['narrow', 'wide', 'full'] as const, 'width'), 'wide'),
    /** Presentation only: ivory paper (default) or graphite. Optional so existing specifications hash unchanged. */
    surface: z.optional(choice(['paper', 'graphite'] as const, 'surface')),
  }), {columns: 2, density: 'comfortable', width: 'wide'}),
  refresh: z._default(z.object({
    mode: z._default(choice(['manual', 'interval'] as const, 'refresh mode'), 'manual'),
    /** Minimum 60 s: published apps cannot poll the provider faster than the shared cache refreshes. */
    intervalSeconds: z._default(z.int().check(z.gte(60, {error: 'Refresh interval must be at least 60 seconds'}), z.lte(3600)), 300),
  }), {mode: 'manual', intervalSeconds: 300}),
  permissions: z._default(z.object({
    marketData: z._default(z.boolean(), true),
    wallet: z._default(choice(['none', 'address'] as const, 'wallet permission'), 'none'),
  }), {marketData: true, wallet: 'none'}),
  /** Logic-mode layout (positions, groups). Optional and presentation-only. */
  canvas: z.optional(canvasSpec),
  limits: z._default(z.object(Object.fromEntries(Object.keys(PLATFORM_LIMITS).map(k => [k, z.optional(z.int().check(z.gte(1)))])) as Record<keyof Limits, z.ZodMiniOptional<z.ZodMiniInt>>), {}),
}, {error: 'Specification required'});

export type SpecV3 = z.output<typeof specV3>;
export type SpecV3Input = z.input<typeof specV3>;
export type NodeSpec = z.output<typeof nodeSpec>;
export type InputVarSpec = z.output<typeof inputVar>;
export type StateVarSpec = z.output<typeof stateVar>;
export type ObjectSpec = z.output<typeof objectSpec>;
export type EventSpec = z.output<typeof eventSpec>;
export type ActionSpec = z.output<typeof actionSpec>;
export type CanvasSpec = z.output<typeof canvasSpec>;

export const parseSpecV3 = (s: unknown): SpecV3 => parseWith(specV3, s);
