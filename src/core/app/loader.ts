// Maps runtime data requests onto the FOUNDRY market API. Shared by the browser host (HTTP client)
// and the Node tests (service called in-process), so both exercise identical provenance handling.
// Apps never name a URL: they can only reach the gateway's validated catalog endpoints.
import type {Snapshot} from '../types.ts';
import type {DataMode, Freshness, MarketObject, NormalizedData, Provenance as DatasetProvenance} from '../market/object.ts';
import type {DataRequest, LoadedData} from './types.ts';

/** demo: synthetic fixtures (scenarios); live: latest observations; historical: only sources that
 *  serve past windows (others report that they have no history instead of showing live values). */
export type ViewMode = 'demo' | 'live' | 'historical';
export class HistoricalUnavailable extends Error {}

export interface MarketApi {
  market(source: 'coins' | 'pools', mode: ViewMode, scenario: string): Promise<Snapshot>;
  dataset(id: string, mode: DataMode, params: Record<string, string>): Promise<{data: NormalizedData; provenance: DatasetProvenance; freshness: Freshness; warnings: readonly string[]}>;
  resolve(definition: unknown, mode: DataMode): Promise<{object: MarketObject}>;
  /** Live mode of a catalog entry ('live' for latest observations, 'historical' for history). */
  liveMode(datasetId: string): DataMode;
}

export function createLoader(api: MarketApi, view: () => {mode: ViewMode; scenario: string}) {
  return async (req: DataRequest): Promise<LoadedData> => {
    const {mode, scenario} = view();
    if (mode === 'historical') {
      const ds = req.kind === 'dataset' ? req.dataset : req.kind === 'snapshot' ? '' : String(req.definition.dataset ?? '');
      if (req.kind === 'snapshot' || api.liveMode(ds) !== 'historical') throw new HistoricalUnavailable(`Historical mode: ${req.kind === 'snapshot' ? `the curated ${req.source} snapshot` : ds} provides latest observations only, so it has no past window to show`);
    }
    if (req.kind === 'snapshot') {
      const s = await api.market(req.source, mode, scenario);
      return {payload: s, provenance: {
        provider: s.mode === 'live' ? s.provider : 'Synthetic fixture', endpoint: req.source === 'pools' ? '/onchain/networks/solana/trending_pools' : '/coins/markets',
        mode: s.mode === 'live' ? 'live' : `demo · ${s.scenario ?? scenario}`, retrievedAt: s.asOf, freshness: s.mode === 'live' ? 'fresh' : 'synthetic', rows: s.rows.length,
        ...(s.rejectedRows ? {rejected: s.rejectedRows} : {}), ...(s.cached && s.ageMs !== undefined ? {note: `Served from the shared cache, ${Math.round(s.ageMs / 1000)} s old`} : {}),
      }};
    }
    if (req.kind === 'dataset') {
      const m: DataMode = mode === 'demo' ? 'fixture' : api.liveMode(req.dataset);
      const r = await api.dataset(req.dataset, m, Object.fromEntries(Object.entries(req.params).map(([k, v]) => [k, String(v)])));
      const rows = r.data.kind === 'dataset' ? r.data.dataset.rows.length : r.data.kind === 'ohlcv' ? r.data.ohlcv.candles.length : Object.values(r.data.series)[0]?.points.length;
      return {payload: r.data, provenance: {
        provider: r.provenance.provider, endpoint: r.provenance.path, mode: r.provenance.mode, retrievedAt: r.provenance.retrievedAt, observedAt: r.data.observedAt,
        freshness: r.freshness.status, note: r.freshness.note, ...(rows !== undefined ? {rows} : {}), ...(r.data.rejected ? {rejected: r.data.rejected} : {}),
        attribution: r.provenance.attribution, warnings: [...r.warnings],
      }};
    }
    const dataset = typeof req.definition.dataset === 'string' ? req.definition.dataset : '';
    const m: DataMode = mode === 'demo' ? 'fixture' : api.liveMode(dataset);
    const {object} = await api.resolve(req.definition, m);
    return {payload: object, provenance: {provider: object.provider, endpoint: object.source.path, mode: object.mode, retrievedAt: object.timestamp.retrievedAt, observedAt: object.timestamp.observedAt, freshness: object.freshness.status, note: object.freshness.note, attribution: object.attribution}};
  };
}
