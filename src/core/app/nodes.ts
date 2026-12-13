// Node registry for the v3 runtime. Every node type declares its input ports (with the port kinds it
// accepts), its configuration (declarative parameters), `infer` (output types and diagnostics at
// compile time, before any data exists) and either `run` (pure computation) or `request` + `decode`
// (data nodes: the host loads the request through the server gateway; the core never fetches).
import type {ValueType} from '../expr/index.ts';
import {calc, type Operation} from '../engine.ts';
import {metrics} from '../metrics.ts';
import {CATEGORY_FIELDS, CHART_KEYS, COIN_FIELDS, POOL_FIELDS, RWA_FIELDS, SOLANA_ACCOUNT_FIELDS, SOLANA_HOLDER_FIELDS, SOLANA_SIGNATURE_FIELDS, SOLANA_TOKEN_FIELDS, SOLANA_WALLET_FIELDS} from '../market/fields.ts';
import {isSolanaAddress} from '../solana/base58.ts';
import * as T from '../market/transforms.ts';
import {series, type Dataset, type DatasetCell, type FieldSpec, type FieldType, type NumericScalarType, type OhlcvSeries, type SeriesPoint, type TimeSeries} from '../market/values.ts';
import type {NormalizedData} from '../market/object.ts';
import type {Snapshot} from '../types.ts';
import {isBinding, type ParamDesc} from './params.ts';
import {isNumericField, type DataRequest, type PortKind, type Scalar, type TypeInfo, type Value, type VarKind} from './types.ts';

export type Category = 'data' | 'transform' | 'financial' | 'logic' | 'state';
export const CATEGORY_LABEL: Record<Category, string> = {data: 'Data', transform: 'Transform', financial: 'Financial computation', logic: 'Logic', state: 'State and interaction'};

export interface PortDef {
  readonly name: string;
  readonly label: string;
  readonly accepts: readonly PortKind[];
  readonly optional?: boolean;
  /** Accepts a list of 2..multi connections (min 1 when `minItems` is 1). */
  readonly multi?: number;
  readonly minItems?: number;
}

export type Row = Readonly<Record<string, DatasetCell>>;
type Config = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- validated by params

export interface InferCtx {
  readonly config: Config;
  /** Input types; undefined when the upstream node failed to compile (errors already reported). */
  readonly inputs: Readonly<Record<string, TypeInfo | readonly (TypeInfo | undefined)[] | undefined>>;
  readonly vars: ReadonlyMap<string, VarKind>;
  error(where: string, message: string): void;
  /** Type-checks expression parameter `param` with the given row fields in scope. */
  expr(param: string, fields?: readonly FieldSpec[]): ValueType;
}

export interface RunCtx {
  readonly config: Config;
  readonly inputs: Readonly<Record<string, Value | readonly Value[] | undefined>>;
  readonly state: Readonly<Record<string, Scalar>>;
  readonly env: {readonly wallet: string | null};
  readonly maxRows: number;
  /** Evaluates expression parameter `param` (row scope when `row` is given). */
  expr(param: string, row?: Row): Scalar;
}

export interface NodeType {
  readonly type: string;
  readonly category: Category;
  readonly label: string;
  readonly doc: string;
  readonly inputs: readonly PortDef[];
  readonly params: readonly ParamDesc[];
  infer(ctx: InferCtx): Record<string, TypeInfo>;
  run?(ctx: RunCtx): Record<string, Value>;
  /** Data nodes: the provider request for a configuration (bindings already resolved). */
  request?(config: Config, env: {readonly wallet: string | null}): DataRequest | string | null;
  /** Data nodes: converts the loaded payload into output values. */
  decode?(payload: unknown, config: Config): Record<string, Value>;
  /** Needs `permissions.wallet = "address"`. */
  readonly wallet?: boolean;
  /** Internal node types (module ports) are hidden from the studio palette. */
  readonly hidden?: boolean;
  /** State variables the node reads through its configuration (not through bindings or
   *  expressions), so the compiler can recompute it when they change. */
  reads?(config: Config): readonly string[];
}

/** A calculation that cannot produce a valid result (shown as a node error, never as a number). */
export class CalcError extends Error { constructor(m: string) { super(m); this.name = 'CalcError'; } }

// ── Helpers ────────────────────────────────────────────────────────────────

const unitFor = (t: FieldType, unit = '') => t === 'money' ? 'USD' : t === 'percentage' ? '%' : t === 'ratio' ? '×' : unit;
const fld = (name: string, label: string, type: FieldType, description = '', unit = ''): FieldSpec => ({name, label, type, unit: unitFor(type, unit), description});
export const exprType = (t: FieldType): ValueType => t === 'boolean' ? 'boolean' : t === 'text' || t === 'timestamp' ? 'string' : 'number';
const numberOf = (v: Value | undefined): number | null => v && v.kind === 'number' ? v.value : null;
const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const table = (fields: readonly FieldSpec[], rows: readonly Row[]): Value => ({kind: 'table', data: {type: 'dataset', fields, rows}});
const number = (value: number | null, unit = ''): Value => ({kind: 'number', value: num(value) ? value : null, unit});
const bool = (value: boolean | null): Value => ({kind: 'boolean', value});
const ser = (points: Iterable<SeriesPoint>, valueType: NumericScalarType, interval: string, unit?: string): Value => ({kind: 'series', data: series(points, {valueType, interval, ...(unit ? {unit} : {})})});
const tableIn = (ctx: RunCtx, port: string): Dataset => { const v = ctx.inputs[port]; if (!v || Array.isArray(v) || (v as Value).kind !== 'table') throw new CalcError(`Input "${port}" is not a table`); return (v as Extract<Value, {kind: 'table'}>).data; };
const seriesIn = (ctx: RunCtx, port: string): TimeSeries => { const v = ctx.inputs[port]; if (!v || Array.isArray(v) || (v as Value).kind !== 'series') throw new CalcError(`Input "${port}" is not a series`); return (v as Extract<Value, {kind: 'series'}>).data; };
const limitRows = (ctx: RunCtx, rows: readonly Row[]) => { if (rows.length > ctx.maxRows) throw new CalcError(`Result has ${rows.length} rows, above this app's limit of ${ctx.maxRows}`); return rows; };

/** Table schema of an input port at compile time (undefined when unknown or not a table). */
function schemaOf(ctx: InferCtx, port: string): readonly FieldSpec[] | undefined {
  const t = ctx.inputs[port];
  return t && !Array.isArray(t) && (t as TypeInfo).kind === 'table' ? (t as Extract<TypeInfo, {kind: 'table'}>).fields : undefined;
}
function fieldIn(ctx: InferCtx, port: string, param: string, opts: {numeric?: boolean} = {}): FieldSpec | undefined {
  const schema = schemaOf(ctx, port), name = ctx.config[param] as string | undefined;
  if (!schema || name === undefined) return undefined;
  const f = schema.find(x => x.name === name);
  if (!f) { ctx.error(param, `Unknown field "${name}"`); return undefined; }
  if (opts.numeric && !isNumericField(f)) { ctx.error(param, `"${name}" is not numeric`); return undefined; }
  return f;
}
const seriesType = (ctx: InferCtx, port: string): Extract<TypeInfo, {kind: 'series'}> | undefined => { const t = ctx.inputs[port]; return t && !Array.isArray(t) && (t as TypeInfo).kind === 'series' ? t as Extract<TypeInfo, {kind: 'series'}> : undefined; };
const pctSeries = (): TypeInfo => ({kind: 'series', unit: '%', valueType: 'percentage'});
const IDENT = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

// v0.2 universe snapshots (Curated assets / Solana trending pools); field schema frozen since v0.2.
export const SNAPSHOT_FIELDS: readonly FieldSpec[] = [
  fld('id', 'Identifier', 'text'), fld('name', 'Market', 'text'),
  ...(Object.entries(metrics) as [string, {label: string; unit: string}][]).map(([k, m]) => fld(k, m.label, m.unit === '%' ? 'percentage' : 'money')),
];
const snapshotRows = (s: Snapshot): Row[] => s.rows.map(r => Object.fromEntries(SNAPSHOT_FIELDS.map(f => [f.name, (r[f.name] ?? null) as DatasetCell])));

/** Decodes the server's normalized dataset payload; rejects anything else as an unavailable source. */
function normalized(payload: unknown): NormalizedData {
  const p = payload as NormalizedData | null;
  if (!p || typeof p !== 'object' || !['dataset', 'series', 'ohlcv'].includes(p.kind)) throw new CalcError('Unexpected data payload');
  return p;
}
const datasetPayload = (payload: unknown): Dataset => { const n = normalized(payload); if (n.kind !== 'dataset') throw new CalcError('Expected a dataset'); return n.dataset; };

/** Bindable parameter: "$var" binds to state (resolved by the session before `request`). */
const bindable = (name: string, label: string, def: string | number, help: string, required = true): ParamDesc => ({name, label, kind: 'bindable', default: def, required, help});

// ── DATA ───────────────────────────────────────────────────────────────────

const ASSET_OUTPUTS: Record<string, [string, FieldType]> = {price: ['price', 'money'], change_24h: ['change_24h', 'percentage'], market_cap: ['market_cap', 'money'], volume_24h: ['volume_24h', 'money']};

const data: NodeType[] = [
  {
    type: 'data.asset', category: 'data', label: 'Market asset', doc: 'One coin from CoinGecko /coins/markets: its row plus price, 24 h change, market cap and volume as values.',
    inputs: [], params: [bindable('asset', 'Coin id', 'bitcoin', 'CoinGecko coin id, or $variable bound to an asset selector')],
    infer: () => ({row: {kind: 'table', fields: COIN_FIELDS}, ...Object.fromEntries(Object.entries(ASSET_OUTPUTS).map(([k, [, t]]) => [k, {kind: 'number', unit: unitFor(t)}]))}),
    request: c => ({kind: 'dataset', dataset: 'coins.markets', params: {ids: String(c.asset)}}),
    decode: (payload, c) => {
      const ds = datasetPayload(payload), row = ds.rows.find(r => r.id === c.asset);
      if (!row) throw new CalcError(`CoinGecko returned no market data for "${c.asset}"`);
      return {row: table(ds.fields, [row]), ...Object.fromEntries(Object.entries(ASSET_OUTPUTS).map(([k, [f, t]]) => [k, number(num(row[f]) ? row[f] as number : null, unitFor(t))]))};
    },
  },
  {
    type: 'data.collection', category: 'data', label: 'Asset collection', doc: 'A table of coins: the curated v0.2 universe (supports demo scenarios) or CoinGecko /coins/markets by ids or category.',
    inputs: [],
    params: [
      {name: 'source', label: 'Universe', kind: 'enum', options: ['curated', 'coingecko'], default: 'curated'},
      bindable('ids', 'Coin ids (CoinGecko)', '', 'Comma-separated ids; empty lists by market cap', false),
      {name: 'category', label: 'Category id (CoinGecko)', kind: 'text', max: 100},
      {name: 'count', label: 'Rows (CoinGecko)', kind: 'int', min: 1, max: 100, default: 50},
    ],
    infer: ({config}) => ({rows: {kind: 'table', fields: config.source === 'curated' ? SNAPSHOT_FIELDS : COIN_FIELDS}}),
    request: c => c.source === 'curated' ? {kind: 'snapshot', source: 'coins'} : {kind: 'dataset', dataset: 'coins.markets', params: {...(c.ids ? {ids: String(c.ids)} : {}), ...(c.category ? {category: c.category} : {}), per_page: c.count}},
    decode: (payload, c) => c.source === 'curated' ? {rows: table(SNAPSHOT_FIELDS, snapshotRows(payload as Snapshot))} : {rows: {kind: 'table', data: datasetPayload(payload)}},
  },
  {
    type: 'data.pools', category: 'data', label: 'Token pools', doc: 'Solana liquidity pools: the curated v0.2 trending set (supports demo scenarios) or GeckoTerminal trending, top or new pools.',
    inputs: [],
    params: [{name: 'source', label: 'Pools', kind: 'enum', options: ['curated', 'trending', 'top', 'new'], default: 'curated'}],
    infer: ({config}) => ({rows: {kind: 'table', fields: config.source === 'curated' ? SNAPSHOT_FIELDS : POOL_FIELDS}}),
    request: c => c.source === 'curated' ? {kind: 'snapshot', source: 'pools'} : {kind: 'dataset', dataset: `onchain.${c.source}_pools`, params: {network: 'solana'}},
    decode: (payload, c) => c.source === 'curated' ? {rows: table(SNAPSHOT_FIELDS, snapshotRows(payload as Snapshot))} : {rows: {kind: 'table', data: datasetPayload(payload)}},
  },
  {
    type: 'data.history', category: 'data', label: 'Historical observations', doc: 'Price, market cap and volume history (/coins/{id}/market_chart), or genuine OHLC candles (/coins/{id}/ohlc, no volume). History depth depends on the CoinGecko plan.',
    inputs: [],
    params: [bindable('asset', 'Coin id', 'bitcoin', 'CoinGecko coin id or $variable'), bindable('days', 'Days', 30, 'Lookback in days or $variable bound to a timeframe control'), {name: 'candles', label: 'OHLC candles instead of series', kind: 'bool', default: false}],
    infer: ({config}) => config.candles ? {candles: {kind: 'ohlcv', unit: 'USD'}} : Object.fromEntries(CHART_KEYS.map(k => [k.name, {kind: 'series', unit: unitFor(k.valueType), valueType: k.valueType}])),
    request: c => ({kind: 'dataset', dataset: c.candles ? 'coins.ohlc' : 'coins.market_chart', params: {id: String(c.asset), days: c.candles ? String(c.days) : Number(c.days)}}),
    decode: (payload, c) => {
      const n = normalized(payload);
      if (c.candles) { if (n.kind !== 'ohlcv') throw new CalcError('Expected OHLC candles'); return {candles: {kind: 'ohlcv', data: n.ohlcv}}; }
      if (n.kind !== 'series') throw new CalcError('Expected price history');
      return Object.fromEntries(CHART_KEYS.map(k => { const s = n.series[k.name]; if (!s) throw new CalcError(`History is missing ${k.label}`); return [k.name, {kind: 'series', data: s} as Value]; }));
    },
  },
  {
    type: 'data.categories', category: 'data', label: 'Category dataset', doc: 'CoinGecko coin categories with market cap, 24 h market cap change and volume (/coins/categories).',
    inputs: [], params: [],
    infer: () => ({rows: {kind: 'table', fields: CATEGORY_FIELDS}}),
    request: () => ({kind: 'dataset', dataset: 'coins.categories', params: {}}),
    decode: payload => ({rows: {kind: 'table', data: datasetPayload(payload)}}),
  },
  {
    type: 'data.rwa', category: 'data', label: 'Tokenized assets', doc: 'Tokenized stocks, commodities and ETFs tracked by CoinGecko (/rwas/markets).',
    inputs: [], params: [{name: 'assetType', label: 'Asset type', kind: 'enum', options: ['all', 'stock', 'commodity', 'etf'], default: 'all'}],
    infer: () => ({rows: {kind: 'table', fields: RWA_FIELDS}}),
    request: c => ({kind: 'dataset', dataset: 'rwas.markets', params: {asset_type: c.assetType}}),
    decode: payload => ({rows: {kind: 'table', data: datasetPayload(payload)}}),
  },
  {
    type: 'data.wallet', category: 'data', label: 'Authorized wallet', doc: 'The signed-in viewer\'s Solana address, only when the app declares the wallet permission and the viewer is signed in. Balances are not available.',
    inputs: [], params: [], wallet: true,
    infer: () => ({address: {kind: 'text'}, connected: {kind: 'boolean'}}),
    run: ctx => ({address: {kind: 'text', value: ctx.env.wallet}, connected: bool(ctx.env.wallet !== null)}),
  },
  // ── Solana on-chain (Solana JSON-RPC, read-only; no CoinGecko key needed) ──
  {
    type: 'data.solana_tokens', category: 'data', label: 'Solana token mints', doc: 'SPL token mints read from Solana mainnet: supply, decimals, authorities and whether each address is a genuine initialized mint. Empty = the mints FOUNDRY knows (wSOL, USDC, USDT, BONK, JUP, WIF, PYTH).',
    inputs: [], params: [bindable('mints', 'Mint addresses', '', 'Comma-separated mint addresses (max 20), or $variable', false)],
    infer: () => ({rows: {kind: 'table', fields: SOLANA_TOKEN_FIELDS}}),
    request: c => ({kind: 'dataset', dataset: 'solana.tokens', params: c.mints ? {mints: String(c.mints)} : {} as Record<string, string>}),
    decode: payload => ({rows: {kind: 'table', data: datasetPayload(payload)}}),
  },
  {
    type: 'data.solana_holders', category: 'data', label: 'Largest token accounts', doc: 'The 20 largest token accounts of a Solana mint and their share of supply (token accounts, not wallets).',
    inputs: [], params: [bindable('mint', 'Mint address', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'SPL mint address or $variable')],
    infer: () => ({rows: {kind: 'table', fields: SOLANA_HOLDER_FIELDS}}),
    request: c => isSolanaAddress(c.mint) ? {kind: 'dataset', dataset: 'solana.largest_accounts', params: {mint: c.mint}} : 'Enter a valid Solana mint address',
    decode: payload => ({rows: {kind: 'table', data: datasetPayload(payload)}}),
  },
  {
    type: 'data.solana_account', category: 'data', label: 'Solana account', doc: 'Public state of any Solana address: SOL balance, owner program and data size.',
    inputs: [], params: [bindable('address', 'Address', 'So11111111111111111111111111111111111111112', 'Any Solana address or $variable')],
    infer: () => ({row: {kind: 'table', fields: SOLANA_ACCOUNT_FIELDS}, sol: {kind: 'number', unit: 'SOL'}, exists: {kind: 'boolean'}}),
    request: c => isSolanaAddress(c.address) ? {kind: 'dataset', dataset: 'solana.account', params: {address: c.address}} : 'Enter a valid Solana address',
    decode: payload => {
      const ds = datasetPayload(payload), row = ds.rows[0];
      if (!row) throw new CalcError('The RPC returned no account');
      return {row: table(ds.fields, [row]), sol: number(num(row.sol) ? row.sol as number : null, 'SOL'), exists: bool(row.exists === true)};
    },
  },
  {
    type: 'data.solana_activity', category: 'data', label: 'Recent transactions', doc: 'Signatures, status and memos of the latest confirmed transactions that touched a Solana address.',
    inputs: [], params: [bindable('address', 'Address', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Any Solana address or $variable'), {name: 'limit', label: 'Transactions', kind: 'int', min: 1, max: 25, default: 10}],
    infer: () => ({rows: {kind: 'table', fields: SOLANA_SIGNATURE_FIELDS}}),
    request: c => isSolanaAddress(c.address) ? {kind: 'dataset', dataset: 'solana.signatures', params: {address: c.address, limit: c.limit}} : 'Enter a valid Solana address',
    decode: payload => ({rows: {kind: 'table', data: datasetPayload(payload)}}),
  },
  {
    type: 'data.wallet_holdings', category: 'data', label: 'Viewer wallet holdings', doc: 'SOL and token balances of the viewer\'s wallet, read from public on-chain data. Needs the wallet permission, and loads only after the viewer chooses to share their address. Read-only: it cannot move funds.',
    inputs: [], params: [], wallet: true,
    infer: () => ({rows: {kind: 'table', fields: SOLANA_WALLET_FIELDS}}),
    request: (_c, env) => env.wallet ? {kind: 'dataset', dataset: 'solana.wallet_tokens', params: {owner: env.wallet}} : 'Waiting for the viewer to share a wallet address',
    decode: payload => ({rows: {kind: 'table', data: datasetPayload(payload)}}),
  },
  {
    type: 'data.static', category: 'data', label: 'Static dataset', doc: 'Rows typed in by the creator (up to 500), with declared field types.',
    inputs: [],
    params: [{name: 'fields', label: 'Fields', kind: 'schema', required: true}, {name: 'rows', label: 'Rows', kind: 'rows', required: true, maxItems: 500}],
    infer: ctx => {
      const fields = (ctx.config.fields ?? []) as FieldSpec[];
      const names = new Set<string>();
      for (const f of fields) { if (names.has(f.name)) ctx.error('fields', `Duplicate field "${f.name}"`); names.add(f.name); }
      ((ctx.config.rows ?? []) as Row[]).forEach((r, i) => {
        for (const [k, v] of Object.entries(r)) {
          const f = fields.find(x => x.name === k);
          if (!f) { ctx.error('rows', `Row ${i + 1}: unknown field "${k}"`); continue; }
          const t = exprType(f.type);
          if (v !== null && !(t === 'number' ? num(v) : t === 'boolean' ? typeof v === 'boolean' : typeof v === 'string')) ctx.error('rows', `Row ${i + 1}: "${k}" must be ${t}`);
        }
      });
      return {rows: {kind: 'table', fields: fields.map(f => ({...f, unit: unitFor(f.type, f.unit), description: 'Creator-provided'}))}};
    },
    run: ctx => {
      const fields = (ctx.config.fields as FieldSpec[]).map(f => ({...f, unit: unitFor(f.type, f.unit), description: 'Creator-provided'}));
      return {rows: table(fields, (ctx.config.rows as Row[]).map(r => Object.fromEntries(fields.map(f => [f.name, r[f.name] ?? null]))))};
    },
  },
];

// ── TRANSFORM ──────────────────────────────────────────────────────────────

const rowsPort: PortDef = {name: 'rows', label: 'Table', accepts: ['table']};
const sameSchema = (ctx: InferCtx): Record<string, TypeInfo> => ({rows: {kind: 'table', fields: schemaOf(ctx, 'rows') ?? []}});

function compareCells(a: DatasetCell | undefined, b: DatasetCell | undefined): number {
  const an = a === null || a === undefined, bn = b === null || b === undefined;
  if (an || bn) return an && bn ? 0 : an ? 1 : -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const x = String(a), y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

const AGG_FNS = ['count', 'average', 'sum', 'max', 'min', 'median'] as const;

const transform: NodeType[] = [
  {
    type: 'filter', category: 'transform', label: 'Filter', doc: 'Keeps rows where the condition is true. Rows where it is unavailable (null) are dropped.',
    inputs: [rowsPort], params: [{name: 'where', label: 'Keep rows where', kind: 'expr', scope: 'row', of: 'rows', required: true}],
    infer: ctx => { const s = schemaOf(ctx, 'rows'); if (s) { const t = ctx.expr('where', s); if (t !== 'boolean' && t !== 'null') ctx.error('where', `Condition must be true/false, got ${t}`); } return sameSchema(ctx); },
    run: ctx => { const d = tableIn(ctx, 'rows'); return {rows: table(d.fields, d.rows.filter(r => ctx.expr('where', r) === true))}; },
  },
  {
    type: 'filter_compare', category: 'transform', label: 'Threshold filter',
    doc: 'Keeps rows whose field compares true against a threshold. The threshold is an input port, so a slider (or any number) can drive it. An unavailable threshold or value drops the row.',
    inputs: [rowsPort, {name: 'threshold', label: 'Threshold', accepts: ['number']}],
    params: [{name: 'field', label: 'Field', kind: 'field', of: 'rows', numeric: true, required: true}, {name: 'op', label: 'Keep rows where field is', kind: 'enum', options: ['>=', '>', '<=', '<', '==', '!='], default: '>='}],
    infer: ctx => {
      const f = fieldIn(ctx, 'rows', 'field', {numeric: true}), t = typeOfPort(ctx, 'threshold');
      if (f && t?.kind === 'number' && t.unit && f.unit && t.unit !== f.unit) ctx.error('threshold', `Units differ (${f.unit} field vs ${t.unit} threshold)`);
      return sameSchema(ctx);
    },
    run: ctx => {
      const d = tableIn(ctx, 'rows'), field = ctx.config.field as string, thr = numberOf(ctx.inputs.threshold as Value | undefined), op = ctx.config.op as string;
      const keep = (x: DatasetCell | undefined) => {
        if (!num(x) || thr === null) return false;
        switch (op) { case '>': return x > thr; case '<=': return x <= thr; case '<': return x < thr; case '==': return x === thr; case '!=': return x !== thr; default: return x >= thr; }
      };
      return {rows: table(d.fields, d.rows.filter(r => keep(r[field])))};
    },
  },
  {
    type: 'sort', category: 'transform', label: 'Sort', doc: 'Stable sort by one field; unavailable values always last.',
    inputs: [rowsPort], params: [{name: 'by', label: 'Sort by', kind: 'field', of: 'rows', required: true}, {name: 'dir', label: 'Direction', kind: 'enum', options: ['desc', 'asc'], default: 'desc'}],
    infer: ctx => { fieldIn(ctx, 'rows', 'by'); return sameSchema(ctx); },
    run: ctx => {
      const d = tableIn(ctx, 'rows'), by = ctx.config.by as string, dir = ctx.config.dir === 'asc' ? 1 : -1;
      const sorted = d.rows.map((r, i) => [r, i] as const).sort(([a, i], [b, j]) => {
        const an = a[by] === null || a[by] === undefined, bn = b[by] === null || b[by] === undefined;
        return (an || bn ? compareCells(a[by], b[by]) : compareCells(a[by], b[by]) * dir) || i - j;
      }).map(([r]) => r);
      return {rows: table(d.fields, sorted)};
    },
  },
  {
    type: 'limit', category: 'transform', label: 'Limit', doc: 'Keeps the first N rows.',
    inputs: [rowsPort], params: [{name: 'count', label: 'Rows', kind: 'int', min: 1, max: 5000, default: 10}],
    infer: sameSchema,
    run: ctx => { const d = tableIn(ctx, 'rows'); return {rows: table(d.fields, d.rows.slice(0, ctx.config.count as number))}; },
  },
  {
    type: 'select', category: 'transform', label: 'Select columns', doc: 'Keeps only the listed fields, in that order.',
    inputs: [rowsPort], params: [{name: 'fields', label: 'Fields', kind: 'fields', of: 'rows', required: true, maxItems: 20}],
    infer: ctx => {
      const s = schemaOf(ctx, 'rows');
      if (!s) return {rows: {kind: 'table', fields: []}};
      const out: FieldSpec[] = [];
      for (const name of ctx.config.fields as string[] ?? []) { const f = s.find(x => x.name === name); if (f) out.push(f); else ctx.error('fields', `Unknown field "${name}"`); }
      if (!out.length) ctx.error('fields', 'Select at least one field');
      return {rows: {kind: 'table', fields: out}};
    },
    run: ctx => { const d = tableIn(ctx, 'rows'), keep = ctx.config.fields as string[]; return {rows: table(d.fields.filter(f => keep.includes(f.name)).sort((a, b) => keep.indexOf(a.name) - keep.indexOf(b.name)), d.rows.map(r => Object.fromEntries(keep.map(k => [k, r[k] ?? null]))))}; },
  },
  {
    type: 'group', category: 'transform', label: 'Group', doc: 'One row per distinct value of a field, with an aggregate of another field. Groups keep first-seen order.',
    inputs: [rowsPort],
    params: [{name: 'by', label: 'Group by', kind: 'field', of: 'rows', required: true}, {name: 'fn', label: 'Aggregate', kind: 'enum', options: AGG_FNS, default: 'count'}, {name: 'field', label: 'Value field', kind: 'field', of: 'rows', numeric: true, help: 'Not needed for count'}],
    infer: ctx => {
      const by = fieldIn(ctx, 'rows', 'by');
      const f = ctx.config.fn === 'count' ? undefined : ctx.config.field === undefined ? (ctx.error('field', 'Choose the field to aggregate'), undefined) : fieldIn(ctx, 'rows', 'field', {numeric: true});
      return {rows: {kind: 'table', fields: [by ?? fld(String(ctx.config.by ?? 'group'), 'Group', 'text'), ctx.config.fn === 'count' ? fld('count', 'Rows', 'quantity', 'Rows in group', 'rows') : fld('value', `${ctx.config.fn} of ${f?.label ?? ctx.config.field}`, f?.type ?? 'quantity', '', f?.unit)]}};
    },
    run: ctx => {
      const d = tableIn(ctx, 'rows'), by = ctx.config.by as string, fn = ctx.config.fn as Operation;
      const groups = new Map<string, {key: DatasetCell; rows: Row[]}>();
      for (const r of d.rows) { const k = JSON.stringify(r[by] ?? null); if (!groups.has(k)) groups.set(k, {key: r[by] ?? null, rows: []}); groups.get(k)!.rows.push(r); }
      const byField = d.fields.find(f => f.name === by) ?? fld(by, 'Group', 'text');
      const valueField = fn === 'count' ? fld('count', 'Rows', 'quantity', 'Rows in group', 'rows') : (() => { const f = d.fields.find(x => x.name === ctx.config.field); return fld('value', `${fn} of ${f?.label ?? ctx.config.field}`, f?.type ?? 'quantity', '', f?.unit); })();
      return {rows: table([byField, valueField], [...groups.values()].map(g => ({[by]: g.key, [valueField.name]: calc(g.rows, fn === 'count' ? by : ctx.config.field as string, fn)})))};
    },
  },
  {
    type: 'merge', category: 'transform', label: 'Merge', doc: 'Appends tables. Keeps the fields every input has with the same type.',
    inputs: [{name: 'tables', label: 'Tables', accepts: ['table'], multi: 4}], params: [],
    infer: ctx => {
      const list = (ctx.inputs.tables ?? []) as readonly (TypeInfo | undefined)[];
      const schemas = list.filter((t): t is Extract<TypeInfo, {kind: 'table'}> => t?.kind === 'table').map(t => t.fields);
      const fields = (schemas[0] ?? []).filter(f => schemas.every(s => s.some(x => x.name === f.name && x.type === f.type)));
      if (schemas.length === list.length && !fields.length) ctx.error('tables', 'The tables share no fields');
      return {rows: {kind: 'table', fields}};
    },
    run: ctx => {
      const list = (ctx.inputs.tables as readonly Value[]).map(v => (v as Extract<Value, {kind: 'table'}>).data);
      const fields = list[0]!.fields.filter(f => list.every(d => d.fields.some(x => x.name === f.name && x.type === f.type)));
      return {rows: table(fields, limitRows(ctx, list.flatMap(d => d.rows.map(r => Object.fromEntries(fields.map(f => [f.name, r[f.name] ?? null]))))))};
    },
  },
  {
    type: 'join', category: 'transform', label: 'Join', doc: 'Matches rows of two tables on a key field. Right-side fields are added with a prefix. Inner keeps matches only; left keeps every left row (missing values null).',
    inputs: [{name: 'left', label: 'Left table', accepts: ['table']}, {name: 'right', label: 'Right table', accepts: ['table']}],
    params: [{name: 'leftKey', label: 'Left key', kind: 'field', of: 'left', required: true}, {name: 'rightKey', label: 'Right key', kind: 'field', of: 'right', required: true},
      {name: 'fields', label: 'Right fields to add', kind: 'fields', of: 'right', required: true, maxItems: 12}, {name: 'prefix', label: 'Prefix', kind: 'text', max: 16, default: 'right_'}, {name: 'how', label: 'Join type', kind: 'enum', options: ['inner', 'left'], default: 'inner'}],
    infer: ctx => {
      fieldIn(ctx, 'left', 'leftKey'); fieldIn(ctx, 'right', 'rightKey');
      const l = schemaOf(ctx, 'left') ?? [], r = schemaOf(ctx, 'right');
      const added: FieldSpec[] = [];
      if (r) for (const name of ctx.config.fields as string[] ?? []) {
        const f = r.find(x => x.name === name);
        const out = `${ctx.config.prefix}${name}`;
        if (!f) ctx.error('fields', `Unknown field "${name}"`);
        else if (!IDENT.test(out)) ctx.error('prefix', `"${out}" is not a valid field name`);
        else if (l.some(x => x.name === out)) ctx.error('prefix', `Field "${out}" already exists on the left table; change the prefix`);
        else added.push({...f, name: out});
      }
      return {rows: {kind: 'table', fields: [...l, ...added]}};
    },
    run: ctx => {
      const l = tableIn(ctx, 'left'), r = tableIn(ctx, 'right'), c = ctx.config;
      const index = new Map<string, Row>();
      for (const row of r.rows) { const k = row[c.rightKey]; if (k !== null && k !== undefined && !index.has(String(k))) index.set(String(k), row); }
      const names = c.fields as string[];
      const fields = [...l.fields, ...names.map(n => ({...r.fields.find(f => f.name === n)!, name: `${c.prefix}${n}`}))];
      const rows: Row[] = [];
      for (const row of l.rows) {
        const k = row[c.leftKey], match = k === null || k === undefined ? undefined : index.get(String(k));
        if (!match && c.how === 'inner') continue;
        rows.push({...row, ...Object.fromEntries(names.map(n => [`${c.prefix}${n}`, match ? match[n] ?? null : null]))});
      }
      return {rows: table(fields, limitRows(ctx, rows))};
    },
  },
  {
    type: 'normalize', category: 'transform', label: 'Normalize', doc: 'Adds a field: z-score (population), 0–1 min-max scale, rank (1 = largest unless ascending) or percent of total.',
    inputs: [rowsPort],
    params: [{name: 'field', label: 'Field', kind: 'field', of: 'rows', numeric: true, required: true}, {name: 'method', label: 'Method', kind: 'enum', options: ['zscore', 'minmax', 'rank', 'share'], default: 'zscore'},
      {name: 'as', label: 'New field name', kind: 'field', required: true}, {name: 'ascending', label: 'Rank smallest first', kind: 'bool', default: false}],
    infer: ctx => {
      const s = schemaOf(ctx, 'rows'); fieldIn(ctx, 'rows', 'field', {numeric: true});
      if (s?.some(f => f.name === ctx.config.as)) ctx.error('as', `Field "${ctx.config.as}" already exists`);
      const m = ctx.config.method;
      return {rows: {kind: 'table', fields: [...(s ?? []), m === 'share' ? fld(ctx.config.as, `Share of ${ctx.config.field}`, 'percentage', 'Percent of the column total') : m === 'rank' ? fld(ctx.config.as, `Rank by ${ctx.config.field}`, 'quantity', 'Competition rank', 'rank') : fld(ctx.config.as, `${m === 'zscore' ? 'z-score' : 'Scaled'} ${ctx.config.field}`, 'ratio', m === 'zscore' ? '(x − mean) ÷ population standard deviation' : '(x − min) ÷ (max − min)')]}};
    },
    run: ctx => {
      const d = tableIn(ctx, 'rows'), c = ctx.config, xs = d.rows.map(r => num(r[c.field]) ? r[c.field] as number : null);
      let out: (number | null)[];
      if (c.method === 'zscore') out = T.zScores(xs);
      else if (c.method === 'minmax') out = T.minMaxScale(xs);
      else if (c.method === 'rank') out = T.rank(xs, c.ascending ? 'asc' : 'desc');
      else { const total = T.aggregate(xs, 'sum'); out = xs.map(x => x === null || !total ? null : x / total * 100); }
      const m = c.method;
      const f = m === 'share' ? fld(c.as, `Share of ${c.field}`, 'percentage') : m === 'rank' ? fld(c.as, `Rank by ${c.field}`, 'quantity', '', 'rank') : fld(c.as, `${m === 'zscore' ? 'z-score' : 'Scaled'} ${c.field}`, 'ratio');
      return {rows: table([...d.fields, f], d.rows.map((r, i) => ({...r, [c.as]: out[i] ?? null})))};
    },
  },
  {
    type: 'map', category: 'transform', label: 'Map field', doc: 'Adds a computed field from an allowlisted formula over each row (for example ratio(volume, liquidity)).',
    inputs: [rowsPort],
    params: [{name: 'as', label: 'New field name', kind: 'field', required: true}, {name: 'label', label: 'Label', kind: 'text', max: 60, required: true},
      {name: 'expr', label: 'Formula', kind: 'expr', scope: 'row', of: 'rows', required: true},
      {name: 'type', label: 'Value type', kind: 'enum', options: ['quantity', 'money', 'percentage', 'ratio', 'text', 'boolean'], default: 'quantity'}, {name: 'unit', label: 'Unit (quantities)', kind: 'text', max: 12, default: ''}],
    infer: ctx => {
      const s = schemaOf(ctx, 'rows'), c = ctx.config;
      if (s?.some(f => f.name === c.as)) ctx.error('as', `Field "${c.as}" already exists`);
      if (s) {
        const t = ctx.expr('expr', s), want = exprType(c.type as FieldType);
        if (t !== 'null' && t !== want) ctx.error('expr', `Formula produces ${t}, but the field type is ${c.type}`);
      }
      return {rows: {kind: 'table', fields: [...(s ?? []), fld(c.as, c.label, c.type as FieldType, 'Computed by formula', c.unit)]}};
    },
    run: ctx => {
      const d = tableIn(ctx, 'rows'), c = ctx.config;
      return {rows: table([...d.fields, fld(c.as, c.label, c.type as FieldType, 'Computed by formula', c.unit)], d.rows.map(r => ({...r, [c.as]: ctx.expr('expr', r)})))};
    },
  },
  {
    type: 'aggregate', category: 'transform', label: 'Aggregate', doc: 'One number from a column. count counts rows; every other function ignores unavailable values (v0.2 semantics).',
    inputs: [rowsPort], params: [{name: 'fn', label: 'Function', kind: 'enum', options: AGG_FNS, default: 'count'}, {name: 'field', label: 'Field', kind: 'field', of: 'rows', required: true}],
    infer: ctx => {
      const f = fieldIn(ctx, 'rows', 'field');
      if (f && ctx.config.fn !== 'count' && !isNumericField(f)) ctx.error('field', `Cannot ${ctx.config.fn} text field "${f.name}"`);
      return {value: {kind: 'number', unit: ctx.config.fn === 'count' ? '' : f?.unit ?? ''}};
    },
    run: ctx => { const d = tableIn(ctx, 'rows'), f = d.fields.find(x => x.name === ctx.config.field); return {value: number(calc(d.rows, ctx.config.field, ctx.config.fn), ctx.config.fn === 'count' ? '' : f?.unit ?? '')}; },
  },
  {
    type: 'lookup', category: 'transform', label: 'Lookup value', doc: 'The value of a field in the first row whose key matches (for example the price of the selected asset).',
    inputs: [rowsPort, {name: 'key', label: 'Key to find', accepts: ['text', 'number']}],
    params: [{name: 'keyField', label: 'Key field', kind: 'field', of: 'rows', required: true}, {name: 'field', label: 'Value field', kind: 'field', of: 'rows', required: true}],
    infer: ctx => { fieldIn(ctx, 'rows', 'keyField'); const f = fieldIn(ctx, 'rows', 'field'); return {value: f && !isNumericField(f) ? (f.type === 'boolean' ? {kind: 'boolean'} : {kind: 'text'}) : {kind: 'number', unit: f?.unit ?? ''}, found: {kind: 'boolean'}}; },
    run: ctx => {
      const d = tableIn(ctx, 'rows'), key = ctx.inputs.key as Value, f = d.fields.find(x => x.name === ctx.config.field);
      const k = key.kind === 'number' || key.kind === 'text' ? key.value : null;
      const row = k === null ? undefined : d.rows.find(r => r[ctx.config.keyField] === k);
      const v = row ? row[ctx.config.field] ?? null : null;
      const value: Value = !f || isNumericField(f) ? number(num(v) ? v : null, f?.unit ?? '') : f.type === 'boolean' ? bool(typeof v === 'boolean' ? v : null) : {kind: 'text', value: v === null ? null : String(v)};
      return {value, found: bool(!!row)};
    },
  },
  {
    type: 'resample', category: 'transform', label: 'Resample series', doc: 'Buckets a series into UTC hours, days or weeks (Monday start) and keeps the last, first, mean or sum of each bucket. Empty buckets are omitted, not filled.',
    inputs: [{name: 'series', label: 'Series', accepts: ['series']}],
    params: [{name: 'interval', label: 'Interval', kind: 'enum', options: ['hour', 'day', 'week'], default: 'day'}, {name: 'method', label: 'Keep', kind: 'enum', options: ['last', 'first', 'mean', 'sum'], default: 'last'}],
    infer: ctx => { const t = seriesType(ctx, 'series'); return {series: t ?? {kind: 'series', unit: '', valueType: 'quantity'}}; },
    run: ctx => {
      const s = seriesIn(ctx, 'series'), size = ctx.config.interval === 'hour' ? 3_600_000 : ctx.config.interval === 'day' ? 86_400_000 : 7 * 86_400_000;
      const offset = ctx.config.interval === 'week' ? 4 * 86_400_000 : 0; // epoch day 0 was a Thursday; Monday = +4 days
      const buckets = new Map<number, number[]>();
      for (const [t, v] of s.points) { if (v === null) continue; const b = Math.floor((t - offset) / size) * size + offset; if (!buckets.has(b)) buckets.set(b, []); buckets.get(b)!.push(v); }
      const pick = (xs: number[]) => ctx.config.method === 'last' ? xs.at(-1)! : ctx.config.method === 'first' ? xs[0]! : ctx.config.method === 'sum' ? xs.reduce((a, b) => a + b, 0) : xs.reduce((a, b) => a + b, 0) / xs.length;
      return {series: ser([...buckets].map(([t, xs]) => [t, pick(xs)] as const), s.valueType, ctx.config.interval === 'hour' ? 'hourly' : ctx.config.interval === 'day' ? 'daily' : 'weekly', s.unit)};
    },
  },
];

// ── FINANCIAL COMPUTATION ─────────────────────────────────────────────────

const seriesPort = (name = 'series', label = 'Series'): PortDef => ({name, label, accepts: ['series']});

const financial: NodeType[] = [
  {
    type: 'pct_change', category: 'financial', label: 'Percentage change', doc: '(last − first) ÷ |first| × 100 over the series. Unavailable if the first value is 0 or missing.',
    inputs: [seriesPort()], params: [],
    infer: () => ({value: {kind: 'number', unit: '%'}}),
    run: ctx => ({value: number(T.seriesPercentChange(seriesIn(ctx, 'series').points), '%')}),
  },
  {
    type: 'relative_return', category: 'financial', label: 'Relative return', doc: '(A ÷ A₀) ÷ (B ÷ B₀) × 100 − 100 on timestamps both series share (no interpolation).',
    inputs: [seriesPort('asset', 'Asset'), seriesPort('benchmark', 'Benchmark')], params: [],
    infer: () => ({series: pctSeries(), latest: {kind: 'number', unit: '%'}}),
    run: ctx => { const pts = T.relativePerformance(seriesIn(ctx, 'asset').points, seriesIn(ctx, 'benchmark').points); return {series: ser(pts, 'percentage', seriesIn(ctx, 'asset').interval), latest: number(pts.at(-1)?.[1] ?? null, '%')}; },
  },
  {
    type: 'rebase', category: 'financial', label: 'Rebase', doc: 'Pₜ ÷ P₀ × start value, from the first available observation, so assets with different prices share one scale (for example $10,000 invested or base 100). The start value is an input port.',
    inputs: [seriesPort(), {name: 'start', label: 'Start value', accepts: ['number']}], params: [],
    infer: () => ({series: {kind: 'series', unit: '', valueType: 'quantity'}}),
    run: ctx => { const s = seriesIn(ctx, 'series'), base = numberOf(ctx.inputs.start as Value | undefined); if (base === null) throw new CalcError('No start value'); return {series: ser(T.rebase(s.points, base), 'quantity', s.interval)}; },
  },
  {
    type: 'align', category: 'financial', label: 'Align series', doc: 'Keeps only the timestamps both series observed, without interpolation, and reports coverage: the share of all observed timestamps both share. Differing market hours or gaps lower coverage instead of inventing prices.',
    inputs: [seriesPort('a', 'Series A'), seriesPort('b', 'Series B')], params: [],
    infer: ctx => ({a: typeOfPort(ctx, 'a') ?? {kind: 'series', unit: '', valueType: 'quantity'}, b: typeOfPort(ctx, 'b') ?? {kind: 'series', unit: '', valueType: 'quantity'}, shared: {kind: 'number', unit: ''}, coverage: {kind: 'number', unit: '%'}}),
    run: ctx => {
      const a = seriesIn(ctx, 'a'), b = seriesIn(ctx, 'b'), r = T.alignPair(a.points, b.points);
      const meta = (x: TimeSeries) => ({valueType: x.valueType, unit: x.unit, interval: x.interval});
      return {a: {kind: 'series', data: series(r.a, meta(a))}, b: {kind: 'series', data: series(r.b, meta(b))}, shared: number(r.shared), coverage: number(r.coverage, '%')};
    },
  },
  {
    type: 'spread', category: 'financial', label: 'Price difference', doc: '(A ÷ B − 1) × 100 at each shared timestamp: the premium or discount of one price over another, with its latest, mean and largest absolute value. A tracking difference, not a tradable arbitrage: fees, transfer limits, redemption terms and market hours are excluded.',
    inputs: [seriesPort('a', 'Price A'), seriesPort('b', 'Reference price B')], params: [],
    infer: ctx => {
      // A premium of A over B is only meaningful between prices in the same currency.
      const a = typeOfPort(ctx, 'a'), b = typeOfPort(ctx, 'b');
      if (a?.kind === 'series' && b?.kind === 'series' && a.unit && b.unit && a.unit !== b.unit) ctx.error('b', `Units differ (${a.unit} vs ${b.unit}): compare prices in the same currency`);
      return {series: pctSeries(), latest: {kind: 'number', unit: '%'}, mean: {kind: 'number', unit: '%'}, maxAbs: {kind: 'number', unit: '%'}};
    },
    run: ctx => { const a = seriesIn(ctx, 'a'), r = T.spread(a.points, seriesIn(ctx, 'b').points); return {series: ser(r.series, 'percentage', a.interval), latest: number(r.latest, '%'), mean: number(r.mean, '%'), maxAbs: number(r.maxAbs, '%')}; },
  },
  {
    type: 'portfolio_value', category: 'financial', label: 'Portfolio value', doc: 'Joins holdings (id, quantity) with prices (id, price): value = quantity × price; total sums available values; positions without a price are counted as missing, never as zero. Weights are shares of the priced total, so they overstate the priced positions when some are missing (see the missing count).',
    inputs: [{name: 'holdings', label: 'Holdings', accepts: ['table']}, {name: 'prices', label: 'Prices', accepts: ['table']}],
    params: [{name: 'holdingKey', label: 'Holding id field', kind: 'field', of: 'holdings', default: 'id'}, {name: 'quantity', label: 'Quantity field', kind: 'field', of: 'holdings', numeric: true, required: true},
      {name: 'priceKey', label: 'Price id field', kind: 'field', of: 'prices', default: 'id'}, {name: 'price', label: 'Price field', kind: 'field', of: 'prices', numeric: true, default: 'price'}],
    infer: ctx => {
      fieldIn(ctx, 'holdings', 'holdingKey'); fieldIn(ctx, 'holdings', 'quantity', {numeric: true}); fieldIn(ctx, 'prices', 'priceKey');
      const p = fieldIn(ctx, 'prices', 'price', {numeric: true});
      if (p && p.type !== 'money') ctx.error('price', `"${p.name}" is not a money field`);
      return {positions: {kind: 'table', fields: [fld('id', 'Asset', 'text'), fld('quantity', 'Quantity', 'quantity'), fld('price', 'Price', 'money'), fld('value', 'Value', 'money'), fld('weight', 'Weight', 'percentage')]}, total: {kind: 'number', unit: 'USD'}, missing: {kind: 'number', unit: ''}};
    },
    run: ctx => {
      const h = tableIn(ctx, 'holdings'), p = tableIn(ctx, 'prices'), c = ctx.config;
      const prices = new Map(p.rows.map(r => [String(r[c.priceKey]), num(r[c.price]) ? r[c.price] as number : null]));
      const pos = h.rows.map(r => { const q = num(r[c.quantity]) ? r[c.quantity] as number : null, px = prices.get(String(r[c.holdingKey])) ?? null; return {id: String(r[c.holdingKey] ?? ''), quantity: q, price: px, value: q !== null && px !== null ? q * px : null}; });
      const total = T.aggregate(pos.map(x => x.value), 'sum');
      return {
        positions: table([fld('id', 'Asset', 'text'), fld('quantity', 'Quantity', 'quantity'), fld('price', 'Price', 'money'), fld('value', 'Value', 'money'), fld('weight', 'Weight', 'percentage')], pos.map(x => ({...x, weight: x.value !== null && total ? x.value / total * 100 : null}))),
        total: number(total, 'USD'), missing: number(pos.filter(x => x.value === null).length),
      };
    },
  },
  {
    type: 'weighted_return', category: 'financial', label: 'Weighted return', doc: 'Σ wᵢ·rᵢ ÷ Σ wᵢ over rows where both the return and the weight are available.',
    inputs: [rowsPort], params: [{name: 'returnField', label: 'Return field (%)', kind: 'field', of: 'rows', numeric: true, required: true}, {name: 'weightField', label: 'Weight field', kind: 'field', of: 'rows', numeric: true, required: true}],
    infer: ctx => { const r = fieldIn(ctx, 'rows', 'returnField', {numeric: true}); if (r && r.type !== 'percentage') ctx.error('returnField', `"${r.name}" is not a percentage`); fieldIn(ctx, 'rows', 'weightField', {numeric: true}); return {value: {kind: 'number', unit: '%'}}; },
    run: ctx => { const d = tableIn(ctx, 'rows'), c = ctx.config; return {value: number(T.weightedMean(d.rows.map(r => num(r[c.returnField]) ? r[c.returnField] as number : null), d.rows.map(r => num(r[c.weightField]) ? r[c.weightField] as number : null)), '%')}; },
  },
  {
    type: 'volatility', category: 'financial', label: 'Volatility (realized)', doc: 'Annualized realized volatility: sample standard deviation of log returns × √(periods per year) × 100, 365-day year. Needs ≥ 10 regularly spaced returns. Not the 24 h high-low range.',
    inputs: [seriesPort()], params: [],
    infer: () => ({value: {kind: 'number', unit: '%'}, observations: {kind: 'number', unit: ''}}),
    run: ctx => { const r = T.realizedVolatility(seriesIn(ctx, 'series').points); return {value: number(r.value, '%'), observations: number(r.observations)}; },
  },
  {
    type: 'drawdown', category: 'financial', label: 'Drawdown', doc: 'Pₜ ÷ running peak − 1, × 100, and the maximum drawdown.',
    inputs: [seriesPort()], params: [],
    infer: () => ({series: pctSeries(), max: {kind: 'number', unit: '%'}}),
    run: ctx => { const s = seriesIn(ctx, 'series'); return {series: ser(T.drawdownSeries(s.points), 'percentage', s.interval), max: number(T.maxDrawdown(s.points).value, '%')}; },
  },
  {
    type: 'correlation', category: 'financial', label: 'Correlation', doc: 'Pearson correlation of log returns (or levels) on shared timestamps; needs ≥ 10 pairs.',
    inputs: [seriesPort('a', 'Series A'), seriesPort('b', 'Series B')], params: [{name: 'on', label: 'Correlate', kind: 'enum', options: ['returns', 'levels'], default: 'returns'}],
    infer: () => ({value: {kind: 'number', unit: ''}, pairs: {kind: 'number', unit: ''}}),
    run: ctx => { const r = T.correlation(seriesIn(ctx, 'a').points, seriesIn(ctx, 'b').points, {on: ctx.config.on}); return {value: number(r.value), pairs: number(r.pairs)}; },
  },
  {
    type: 'liquidity_ratio', category: 'financial', label: 'Liquidity ratio', doc: 'Adds numerator ÷ denominator per row (for example 24 h volume ÷ liquidity, or volume ÷ market cap). Both fields must share a unit; unavailable when the denominator is ≤ 0.',
    inputs: [rowsPort],
    params: [{name: 'numerator', label: 'Numerator', kind: 'field', of: 'rows', numeric: true, required: true}, {name: 'denominator', label: 'Denominator', kind: 'field', of: 'rows', numeric: true, required: true}, {name: 'as', label: 'New field name', kind: 'field', default: 'turnover'}],
    infer: ctx => {
      const s = schemaOf(ctx, 'rows'), a = fieldIn(ctx, 'rows', 'numerator', {numeric: true}), b = fieldIn(ctx, 'rows', 'denominator', {numeric: true});
      if (a && b && a.unit !== b.unit) ctx.error('denominator', `Units differ (${a.unit || 'none'} vs ${b.unit || 'none'})`);
      if (s?.some(f => f.name === ctx.config.as)) ctx.error('as', `Field "${ctx.config.as}" already exists`);
      return {rows: {kind: 'table', fields: [...(s ?? []), fld(ctx.config.as, `${a?.label ?? ctx.config.numerator} ÷ ${b?.label ?? ctx.config.denominator}`, 'ratio')]}};
    },
    run: ctx => {
      const d = tableIn(ctx, 'rows'), c = ctx.config, a = d.fields.find(f => f.name === c.numerator), b = d.fields.find(f => f.name === c.denominator);
      return {rows: table([...d.fields, fld(c.as, `${a?.label ?? c.numerator} ÷ ${b?.label ?? c.denominator}`, 'ratio')], d.rows.map(r => ({...r, [c.as]: T.positiveRatio(num(r[c.numerator]) ? r[c.numerator] as number : null, num(r[c.denominator]) ? r[c.denominator] as number : null)})))};
    },
  },
  {
    type: 'moving_average', category: 'financial', label: 'Moving average', doc: 'Simple (null until the window is full or when it contains a gap) or exponential (α = 2 ÷ (n + 1), seeded with the SMA).',
    inputs: [seriesPort()], params: [{name: 'window', label: 'Window (observations)', kind: 'int', min: 2, max: 1000, default: 7}, {name: 'method', label: 'Method', kind: 'enum', options: ['sma', 'ema'], default: 'sma'}],
    infer: ctx => ({series: seriesType(ctx, 'series') ?? {kind: 'series', unit: '', valueType: 'quantity'}}),
    run: ctx => { const s = seriesIn(ctx, 'series'); const w = ctx.config.window as number; if (w > s.points.length) throw new CalcError(`Window ${w} exceeds the ${s.points.length} observations`); return {series: ser(ctx.config.method === 'ema' ? T.exponentialMovingAverage(s.points, w) : T.movingAverage(s.points, w), s.valueType, s.interval, s.unit)}; },
  },
  {
    type: 'index', category: 'financial', label: 'Index', doc: 'Fixed-weight index, base 100 at the first shared timestamp: Σ wᵢ·Pᵢ,ₜ ÷ Pᵢ,₀ × 100 ÷ Σ wᵢ. Timestamps missing any component are omitted.',
    inputs: [{name: 'components', label: 'Components', accepts: ['series'], multi: 8, minItems: 1}], params: [{name: 'weights', label: 'Weights (one per component)', kind: 'numbers', required: true, maxItems: 8}],
    infer: ctx => { const n = ((ctx.inputs.components ?? []) as unknown[]).length, w = (ctx.config.weights ?? []) as number[]; if (w.length !== n) ctx.error('weights', `Give ${n} weight(s), one per component`); if (w.some(x => x < 0)) ctx.error('weights', 'Weights must be non-negative'); return {series: {kind: 'series', unit: '', valueType: 'quantity'}}; },
    run: ctx => {
      const comps = (ctx.inputs.components as readonly Value[]).map((v, i) => ({id: String(i), points: (v as Extract<Value, {kind: 'series'}>).data.points, weight: (ctx.config.weights as number[])[i]!}));
      return {series: ser(T.weightedIndex(comps), 'quantity', (ctx.inputs.components as readonly Value[])[0]!.kind === 'series' ? ((ctx.inputs.components as readonly Value[])[0] as Extract<Value, {kind: 'series'}>).data.interval : '', 'index')};
    },
  },
];

// ── LOGIC ──────────────────────────────────────────────────────────────────

const scalarPort = (name: string, label: string): PortDef => ({name, label, accepts: ['number', 'text', 'boolean']});
const scalarOf = (v: Value | readonly Value[] | undefined): Scalar => !v || Array.isArray(v) ? null : (v as Value).kind === 'number' || (v as Value).kind === 'text' || (v as Value).kind === 'boolean' ? ((v as {value: Scalar}).value) : null;
const boolOf = (v: Value | readonly Value[] | undefined): boolean | null => { const s = scalarOf(v); return typeof s === 'boolean' ? s : null; };
const typeOfPort = (ctx: InferCtx, port: string): TypeInfo | undefined => { const t = ctx.inputs[port]; return t && !Array.isArray(t) ? t as TypeInfo : undefined; };

const logic: NodeType[] = [
  {
    type: 'compare', category: 'logic', label: 'Comparison', doc: 'Compares two values. Unavailable (null) when either side is unavailable.',
    inputs: [scalarPort('a', 'A'), scalarPort('b', 'B')], params: [{name: 'op', label: 'Operator', kind: 'enum', options: ['>', '>=', '<', '<=', '==', '!='], default: '>'}],
    infer: ctx => {
      const a = typeOfPort(ctx, 'a'), b = typeOfPort(ctx, 'b');
      if (a && b && a.kind !== b.kind) ctx.error('b', `Cannot compare ${a.kind} with ${b.kind}`);
      else if (a && a.kind !== 'number' && !['==', '!='].includes(ctx.config.op)) ctx.error('op', `${ctx.config.op} needs numbers`);
      else if (a?.kind === 'number' && b?.kind === 'number' && a.unit !== b.unit) ctx.error('b', `Units differ (${a.unit || 'none'} vs ${b.unit || 'none'})`);
      return {value: {kind: 'boolean'}};
    },
    run: ctx => {
      const a = scalarOf(ctx.inputs.a), b = scalarOf(ctx.inputs.b), op = ctx.config.op;
      if (a === null || b === null) return {value: bool(null)};
      const r = op === '==' ? a === b : op === '!=' ? a !== b : typeof a === 'number' && typeof b === 'number' ? (op === '>' ? a > b : op === '>=' ? a >= b : op === '<' ? a < b : a <= b) : null;
      return {value: bool(r)};
    },
  },
  {
    type: 'and', category: 'logic', label: 'AND', doc: 'True when every input is true; false when any is false; otherwise unavailable.',
    inputs: [{name: 'inputs', label: 'Conditions', accepts: ['boolean'], multi: 8}], params: [],
    infer: () => ({value: {kind: 'boolean'}}),
    run: ctx => { const xs = (ctx.inputs.inputs as readonly Value[]).map(v => boolOf(v)); return {value: bool(xs.includes(false) ? false : xs.every(x => x === true) ? true : null)}; },
  },
  {
    type: 'or', category: 'logic', label: 'OR', doc: 'True when any input is true; false when every input is false; otherwise unavailable.',
    inputs: [{name: 'inputs', label: 'Conditions', accepts: ['boolean'], multi: 8}], params: [],
    infer: () => ({value: {kind: 'boolean'}}),
    run: ctx => { const xs = (ctx.inputs.inputs as readonly Value[]).map(v => boolOf(v)); return {value: bool(xs.includes(true) ? true : xs.every(x => x === false) ? false : null)}; },
  },
  {
    type: 'not', category: 'logic', label: 'NOT', doc: 'Negates a condition; unavailable stays unavailable.',
    inputs: [{name: 'input', label: 'Condition', accepts: ['boolean']}], params: [],
    infer: () => ({value: {kind: 'boolean'}}),
    run: ctx => { const x = boolOf(ctx.inputs.input); return {value: bool(x === null ? null : !x)}; },
  },
  {
    type: 'threshold', category: 'logic', label: 'Threshold', doc: 'Whether a value is above (or below) a threshold. Connect the threshold to a slider to make it interactive.',
    inputs: [{name: 'value', label: 'Value', accepts: ['number']}, {name: 'threshold', label: 'Threshold', accepts: ['number']}],
    params: [{name: 'direction', label: 'Passes when value is', kind: 'enum', options: ['above', 'below'], default: 'above'}, {name: 'inclusive', label: 'Include equal', kind: 'bool', default: true}],
    infer: ctx => { const a = typeOfPort(ctx, 'value'), b = typeOfPort(ctx, 'threshold'); if (a?.kind === 'number' && b?.kind === 'number' && a.unit && b.unit && a.unit !== b.unit) ctx.error('threshold', `Units differ (${a.unit} vs ${b.unit})`); return {value: {kind: 'boolean'}}; },
    run: ctx => {
      const v = scalarOf(ctx.inputs.value), t = scalarOf(ctx.inputs.threshold);
      if (!num(v) || !num(t)) return {value: bool(null)};
      const above = ctx.config.direction === 'above';
      return {value: bool(ctx.config.inclusive ? (above ? v >= t : v <= t) : (above ? v > t : v < t))};
    },
  },
  {
    type: 'branch', category: 'logic', label: 'Conditional branch', doc: 'Passes "then" when the condition is true, "else" when false, and nothing (unavailable) when the condition is unavailable. Both branches must have the same type.',
    inputs: [{name: 'condition', label: 'Condition', accepts: ['boolean']}, {name: 'then', label: 'Then', accepts: ['number', 'text', 'boolean', 'table', 'series']}, {name: 'else', label: 'Else', accepts: ['number', 'text', 'boolean', 'table', 'series']}],
    params: [],
    infer: ctx => {
      const a = typeOfPort(ctx, 'then'), b = typeOfPort(ctx, 'else');
      if (a && b && a.kind !== b.kind) ctx.error('else', `Branches must have the same type (${a.kind} vs ${b.kind})`);
      if (a?.kind === 'table' && b?.kind === 'table' && JSON.stringify(a.fields.map(f => [f.name, f.type])) !== JSON.stringify(b.fields.map(f => [f.name, f.type]))) ctx.error('else', 'Both tables must have the same fields');
      return {value: a ?? b ?? {kind: 'number', unit: ''}};
    },
    run: ctx => {
      const c = boolOf(ctx.inputs.condition), pick = c === true ? ctx.inputs.then : c === false ? ctx.inputs.else : undefined;
      if (pick) return {value: pick as Value};
      const t = (ctx.inputs.then ?? ctx.inputs.else) as Value;
      if (t.kind === 'number') return {value: number(null, t.unit)};
      if (t.kind === 'boolean') return {value: bool(null)};
      if (t.kind === 'text') return {value: {kind: 'text', value: null}};
      throw new CalcError('Condition is unavailable, so neither branch applies');
    },
  },
  {
    type: 'coalesce', category: 'logic', label: 'Null handling: fallback', doc: 'The value, or the fallback when the value is unavailable. Use sparingly: a fallback is shown instead of "unavailable".',
    inputs: [scalarPort('value', 'Value'), scalarPort('fallback', 'Fallback')], params: [],
    infer: ctx => { const a = typeOfPort(ctx, 'value'), b = typeOfPort(ctx, 'fallback'); if (a && b && a.kind !== b.kind) ctx.error('fallback', `Fallback must be ${a.kind}`); return {value: a ?? b ?? {kind: 'number', unit: ''}}; },
    run: ctx => { const v = ctx.inputs.value as Value; return {value: scalarOf(v) === null ? ctx.inputs.fallback as Value : v}; },
  },
  {
    type: 'drop_missing', category: 'logic', label: 'Null handling: drop rows', doc: 'Removes rows where a field is unavailable, and reports how many were removed.',
    inputs: [rowsPort], params: [{name: 'field', label: 'Field', kind: 'field', of: 'rows', required: true}],
    infer: ctx => { fieldIn(ctx, 'rows', 'field'); return {...sameSchema(ctx), dropped: {kind: 'number', unit: ''}}; },
    run: ctx => { const d = tableIn(ctx, 'rows'), f = ctx.config.field as string, kept = d.rows.filter(r => r[f] !== null && r[f] !== undefined); return {rows: table(d.fields, kept), dropped: number(d.rows.length - kept.length)}; },
  },
  {
    type: 'when', category: 'logic', label: 'Conditional output', doc: 'The value when the condition is true; otherwise unavailable. Also outputs whether it is active.',
    inputs: [{name: 'condition', label: 'Condition', accepts: ['boolean']}, scalarPort('value', 'Value')], params: [],
    infer: ctx => ({value: typeOfPort(ctx, 'value') ?? {kind: 'number', unit: ''}, active: {kind: 'boolean'}}),
    run: ctx => {
      const on = boolOf(ctx.inputs.condition) === true, v = ctx.inputs.value as Value;
      const off: Value = v.kind === 'number' ? number(null, v.unit) : v.kind === 'boolean' ? bool(null) : {kind: 'text', value: null};
      return {value: on ? v : off, active: bool(on)};
    },
  },
  {
    type: 'formula', category: 'logic', label: 'Formula value', doc: 'One value from an allowlisted formula over variables ($name) and other values (@node).',
    inputs: [], params: [{name: 'expr', label: 'Formula', kind: 'expr', scope: 'scalar', required: true}, {name: 'unit', label: 'Unit', kind: 'enum', options: ['', '%', 'USD', '×'], default: ''}],
    infer: ctx => { const t = ctx.expr('expr'); return {value: t === 'boolean' ? {kind: 'boolean'} : t === 'string' ? {kind: 'text'} : {kind: 'number', unit: ctx.config.unit ?? ''}}; },
    run: ctx => { const v = ctx.expr('expr'); return {value: typeof v === 'boolean' ? bool(v) : typeof v === 'string' ? {kind: 'text', value: v} : number(v as number | null, ctx.config.unit ?? '')}; },
  },
];

// ── STATE AND INTERACTION ─────────────────────────────────────────────────

const state: NodeType[] = [
  {
    type: 'variable', category: 'state', label: 'Application variable', doc: 'Reads a state variable (set by controls, buttons and reset). "$name" in any binding is shorthand for this node.',
    inputs: [], params: [{name: 'var', label: 'Variable', kind: 'field', required: true}, {name: 'unit', label: 'Unit (numbers)', kind: 'enum', options: ['', '%', 'USD', '×'], default: ''}],
    reads: config => typeof config.var === 'string' ? [config.var] : [],
    infer: ctx => { const k = ctx.vars.get(ctx.config.var); if (!k) { ctx.error('var', `Unknown variable "${ctx.config.var}"`); return {value: {kind: 'number', unit: ''}}; } return {value: k === 'number' ? {kind: 'number', unit: ctx.config.unit} : k === 'boolean' ? {kind: 'boolean'} : {kind: 'text'}}; },
    run: ctx => { const v = ctx.state[ctx.config.var] ?? null; return {value: typeof v === 'boolean' ? bool(v) : typeof v === 'string' ? {kind: 'text', value: v} : number(typeof v === 'number' ? v : null, ctx.config.unit)}; },
  },
  {
    type: 'select_dataset', category: 'state', label: 'Dataset selection', doc: 'Passes the table whose key matches the selector (for example a dropdown choosing between coins and pools). All tables must have the same fields.',
    inputs: [{name: 'selector', label: 'Selector', accepts: ['text']}, {name: 'tables', label: 'Tables', accepts: ['table'], multi: 4}],
    params: [{name: 'keys', label: 'Keys (one per table, comma-separated)', kind: 'text', required: true, max: 200}],
    infer: ctx => {
      const list = (ctx.inputs.tables ?? []) as readonly (TypeInfo | undefined)[], keys = String(ctx.config.keys ?? '').split(',').map(s => s.trim()).filter(Boolean);
      if (keys.length !== list.length) ctx.error('keys', `Give ${list.length} key(s), one per table`);
      const first = list[0];
      if (list.some(t => t?.kind === 'table' && first?.kind === 'table' && JSON.stringify(t.fields.map(f => [f.name, f.type])) !== JSON.stringify(first.fields.map(f => [f.name, f.type])))) ctx.error('tables', 'All tables must have the same fields');
      return {rows: first?.kind === 'table' ? first : {kind: 'table', fields: []}};
    },
    run: ctx => {
      const keys = String(ctx.config.keys).split(',').map(s => s.trim()), sel = scalarOf(ctx.inputs.selector), i = keys.indexOf(String(sel));
      if (i < 0) throw new CalcError(`No dataset for selection "${sel}"`);
      return {rows: (ctx.inputs.tables as readonly Value[])[i]!};
    },
  },
];

/** Fields of `declared` that `actual` lacks or types differently (module port compatibility). */
export function missingFields(declared: readonly FieldSpec[], actual: readonly FieldSpec[]): string[] {
  return declared.filter(d => { const a = actual.find(f => f.name === d.name); return !a || (a.type !== d.type && !(isNumericType(a.type) && isNumericType(d.type))); }).map(d => d.name);
}
const isNumericType = (t: string) => !['text', 'boolean', 'timestamp'].includes(t);
const PORT_KINDS = ['table', 'series', 'ohlcv', 'number', 'boolean', 'text'] as const;

/** A module's input port after expansion: passes the app's value through, after checking that it
 *  has the type the module was validated with (a table must have every declared field). */
const modulePort: NodeType = {
  type: 'module_port', category: 'state', label: 'Module input', hidden: true,
  doc: 'Connects a value from the application to a module input.',
  inputs: [{name: 'value', label: 'Value', accepts: [...PORT_KINDS], optional: true}],
  params: [{name: 'kind', label: 'Kind', kind: 'enum', options: [...PORT_KINDS], required: true}, {name: 'fields', label: 'Required fields', kind: 'schema', maxItems: 40}, {name: 'unit', label: 'Unit', kind: 'text', max: 12, default: ''}, {name: 'label', label: 'Port', kind: 'text', max: 60, default: 'input'}],
  infer: ctx => {
    const t = typeOfPort(ctx, 'value'), kind = ctx.config.kind as TypeInfo['kind'], label = String(ctx.config.label);
    let ok = !!t;
    if (t && t.kind !== kind) { ok = false; ctx.error('value', `Module input "${label}" needs ${kind}, but this connection is ${t.kind}`); }
    if (t?.kind === 'table' && Array.isArray(ctx.config.fields)) {
      const missing = missingFields(ctx.config.fields as FieldSpec[], t.fields);
      if (missing.length) { ok = false; ctx.error('value', `Module input "${label}" needs field${missing.length > 1 ? 's' : ''} ${missing.map(m => `"${m}"`).join(', ')}`); }
    }
    // A compatible value passes through with its full type; otherwise the module's internals are
    // checked against the declared type, so one wrong connection gives one error, not a cascade.
    if (t && ok) return {value: t};
    return {value: kind === 'table' ? {kind, fields: (ctx.config.fields as FieldSpec[] | undefined) ?? []} : kind === 'series' ? {kind, unit: String(ctx.config.unit), valueType: 'quantity'} : kind === 'number' || kind === 'ohlcv' ? {kind, unit: String(ctx.config.unit)} : {kind}};
  },
  run: ctx => ({value: ctx.inputs.value as Value}),
};

export const NODE_TYPES: ReadonlyMap<string, NodeType> = new Map([...data, ...transform, ...financial, ...logic, ...state, modulePort].map(n => [n.type, n]));
export const nodeType = (type: string): NodeType | undefined => NODE_TYPES.get(type);

/** Resolves "$var" bindings in data-node parameters against the current state. */
export function resolveBindings(config: Config, params: readonly ParamDesc[], stateValues: Readonly<Record<string, Scalar>>): Config {
  const out: Config = {...config};
  for (const p of params) if (p.kind === 'bindable' && isBinding(out[p.name])) out[p.name] = stateValues[(out[p.name] as string).slice(1)] ?? null;
  return out;
}

export type {OhlcvSeries};
