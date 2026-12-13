import type {SpecV1, SpecV2} from './spec/index.ts';

const widget = (kind: SpecV1['widgets'][number]['kind'], title: string, metric: SpecV1['widgets'][number]['metric'] = 'change', operation: SpecV1['widgets'][number]['operation'] = 'average') => ({kind, title, metric, operation});

/**
 * Studio originals. Indices 0–2 are the v0.2 templates and are addressed by URL
 * (`/foundry/play/0`, `/foundry/studio?template=2`), so their order and content are frozen.
 */
export const apps: SpecV1[] = [
  {type: 'foundry', title: 'Pulse', description: 'Compare market momentum and trading activity across a curated asset universe.', author: 'Foundry Studio', theme: 'mint', source: 'coins', filters: [], widgets: [widget('metric', 'Tracked assets', 'price', 'count'), widget('metric', 'Combined volume', 'volume', 'sum'), widget('chart', '24h momentum'), widget('table', 'Market overview')]},
  {type: 'foundry', title: 'Scout', description: 'Discover Solana pools that meet your liquidity and momentum requirements.', author: 'Foundry Studio', theme: 'amber', source: 'pools', filters: [{metric: 'liquidity', op: 'gte', value: 100000}, {metric: 'change', op: 'gte', value: 0}], widgets: [widget('metric', 'Qualified pools', 'price', 'count'), widget('chart', 'Pool liquidity', 'liquidity'), widget('table', 'Qualified markets')]},
  {type: 'foundry', title: 'Compare', description: 'Compare price performance and observed market activity in one view.', author: 'Foundry Studio', theme: 'blue', source: 'coins', filters: [], widgets: [widget('chart', 'Relative 24h returns', 'change'), widget('chart', 'Trading volume', 'volume'), widget('table', 'Comparable assets')]},
];

/** Graph-native originals that use inputs, derived fields, scalars and conditional views. */
export const graphApps: SpecV2[] = [
  {
    type: 'foundry', version: 2, title: 'Liquidity Radar', theme: 'violet', author: 'Foundry Studio',
    description: 'Screen Solana pools by liquidity and turnover, with a threshold you control.',
    inputs: [{id: 'minLiquidity', label: 'Minimum liquidity (USD)', kind: 'number', default: 100000, min: 0, max: 10000000, step: 10000}],
    nodes: [
      {id: 'pools', op: 'source', source: 'pools'},
      {id: 'liquid', op: 'filter', input: 'pools', where: 'liquidity >= $minLiquidity'},
      {id: 'withTurnover', op: 'derive', input: 'liquid', field: 'turnover', label: 'Volume / liquidity', unit: '', expr: 'round(ratio(volume, liquidity), 2)'},
      {id: 'ranked', op: 'sort', input: 'withTurnover', by: 'turnover', dir: 'desc'},
      {id: 'count', op: 'aggregate', input: 'ranked', fn: 'count', field: 'id'},
      {id: 'medianTurnover', op: 'aggregate', input: 'ranked', fn: 'median', field: 'turnover'},
    ],
    views: [
      {id: 'qualified', kind: 'metric', title: 'Qualified pools', node: 'count'},
      {id: 'turnover', kind: 'metric', title: 'Median turnover', node: 'medianTurnover', caption: 'median · 24h volume ÷ liquidity'},
      {id: 'none', kind: 'text', title: 'No pools qualify', body: 'Lower the minimum liquidity to see more pools.', when: '@count == 0', width: 'full'},
      {id: 'map', kind: 'scatter', title: 'Liquidity vs 24h change', node: 'ranked', x: 'liquidity', y: 'change'},
      {id: 'table', kind: 'table', title: 'Ranked by turnover', node: 'ranked', columns: ['name', 'liquidity', 'volume', 'turnover', 'change'], limit: 50},
    ],
    primary: 'ranked',
  },
];
