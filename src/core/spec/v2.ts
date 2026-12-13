// Specification v2: a typed dependency graph of sources, transforms, user inputs and views.
// Structural validation lives here; semantic validation (references, cycles, expression types)
// lives in the graph compiler so both can report precise, path-addressed diagnostics.
import * as z from 'zod/mini';
import {SOURCE_IDS, type SourceId} from '../types.ts';
import {OPERATIONS, type Operation} from '../engine.ts';
import {EXPR_LIMITS} from '../expr/ast.ts';
import {choice, finiteNumber, list, text, THEMES} from './common.ts';

export const IDENT = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const ident = (name: string) => z.string({error: `Invalid ${name}`}).check(z.regex(IDENT, {error: `Invalid ${name}: use letters, digits and _ (max 32)`}));
const expr = (name: string) => z.string({error: `Invalid ${name}`}).check(z.trim(), z.minLength(1, {error: `${name} is empty`}), z.maxLength(EXPR_LIMITS.maxLength, {error: `${name} is too long`}));
const unit = z.enum(['%', 'USD', ''], {error: 'Invalid unit'});
const int = (min: number, max: number, name: string) => z.int({error: `Invalid ${name}`}).check(z.gte(min, {error: `${name} must be at least ${min}`}), z.lte(max, {error: `${name} must be at most ${max}`}));

export const inputSchema = z.discriminatedUnion('kind', [
  z.object({id: ident('input id'), label: text('input label', 60), kind: z.literal('number'), default: finiteNumber('input default'),
    min: z.optional(finiteNumber('input min')), max: z.optional(finiteNumber('input max')), step: z.optional(finiteNumber('input step', 0, 1e15))}),
  z.object({id: ident('input id'), label: text('input label', 60), kind: z.literal('select'), default: z.string().check(z.maxLength(60)),
    options: z.array(z.object({value: z.string().check(z.minLength(1), z.maxLength(60)), label: text('option label', 60)})).check(z.minLength(1), z.maxLength(12))}),
  z.object({id: ident('input id'), label: text('input label', 60), kind: z.literal('toggle'), default: z.boolean()}),
], {error: 'Invalid input kind'});

export const nodeSchema = z.discriminatedUnion('op', [
  z.object({id: ident('node id'), op: z.literal('source'), source: choice(SOURCE_IDS as readonly SourceId[] as [SourceId, ...SourceId[]], 'source')}),
  z.object({id: ident('node id'), op: z.literal('filter'), input: ident('node input'), where: expr('Filter condition')}),
  z.object({id: ident('node id'), op: z.literal('derive'), input: ident('node input'), field: ident('field name'), label: text('field label', 60), unit: z._default(unit, ''), expr: expr('Formula')}),
  z.object({id: ident('node id'), op: z.literal('sort'), input: ident('node input'), by: ident('sort field'), dir: z.enum(['asc', 'desc'], {error: 'Invalid sort direction'})}),
  z.object({id: ident('node id'), op: z.literal('limit'), input: ident('node input'), count: int(1, 500, 'Limit')}),
  z.object({id: ident('node id'), op: z.literal('union'), inputs: z.array(ident('node input')).check(z.minLength(2, {error: 'Combine needs at least 2 tables'}), z.maxLength(4))}),
  z.object({id: ident('node id'), op: z.literal('aggregate'), input: ident('node input'), fn: z.enum(OPERATIONS as readonly Operation[] as [Operation, ...Operation[]], {error: 'Invalid aggregation'}), field: ident('aggregate field')}),
  z.object({id: ident('node id'), op: z.literal('scalar'), expr: expr('Formula'), unit: z._default(unit, '')}),
], {error: 'Invalid node operation'});

const viewBase = {id: ident('view id'), title: text('view title', 80), when: z.optional(expr('Visibility condition')), width: z.optional(z.enum(['half', 'full']))};
export const viewSchema = z.discriminatedUnion('kind', [
  z.object({...viewBase, kind: z.literal('metric'), node: ident('view node'), unit: z.optional(unit), caption: z.optional(z.string().check(z.maxLength(120)))}),
  z.object({...viewBase, kind: z.literal('chart'), node: ident('view node'), field: ident('chart field'), limit: z._default(int(1, 50, 'Bars'), 20)}),
  z.object({...viewBase, kind: z.literal('scatter'), node: ident('view node'), x: ident('x field'), y: ident('y field')}),
  z.object({...viewBase, kind: z.literal('table'), node: ident('view node'), columns: z.optional(z.array(ident('column')).check(z.minLength(1), z.maxLength(10))), limit: z._default(int(1, 200, 'Rows'), 50)}),
  z.object({...viewBase, kind: z.literal('text'), body: z.optional(z.string().check(z.maxLength(1000)))}),
], {error: 'Invalid view kind'});

export const specV2 = z.object({
  type: choice(['foundry'], 'type'),
  version: z.literal(2),
  title: text('title', 70),
  description: text('description', 300),
  author: text('author', 40),
  theme: choice(THEMES, 'theme'),
  inputs: z._default(list(inputSchema, 'inputs', 8), []),
  nodes: list(nodeSchema, 'nodes', 32).check(z.refine(n => n.length > 0, {error: 'Add at least one data source'})),
  views: list(viewSchema, 'views', 12).check(z.refine(v => v.length > 0, {error: 'Add at least one view'})),
  /** Table node summarized in the footer ("N of M markets match"). */
  primary: z.optional(ident('primary node')),
}, {error: 'Specification required'});

export type SpecV2 = z.output<typeof specV2>;
export type SpecV2Input = z.input<typeof specV2>;
export type InputDef = SpecV2['inputs'][number];
export type NodeDef = SpecV2['nodes'][number];
export type ViewDef = SpecV2['views'][number];
export type NodeOp = NodeDef['op'];
export type ViewKind = ViewDef['kind'];
