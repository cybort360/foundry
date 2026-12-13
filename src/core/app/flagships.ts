// FOUNDRY's first-party applications and templates. Every one is an ordinary v3 specification built
// from the same nodes, components, Market Objects and runtime any creator uses: nothing here is read
// by the runtime as special, and each can be opened, edited and remixed in Studio. A template's
// guide (sources, graph, calculations, controls, customization, limitations) is compiled into a
// "How this app works" section of the specification itself, so it travels with every remix.
import type {SpecV3Input} from './spec.ts';

export type TemplateTier = 'release' | 'secondary' | 'stretch';
export interface TemplateGuide {
  sources: string[];
  graph: string;
  calculations: string[];
  controls: string[];
  customize: string[];
  limitations: string[];
}
export interface Template {
  /** Stable key for links and tests (the URL index is the position in the registry). */
  key: string;
  tier: TemplateTier;
  spec: SpecV3Input;
  guide: TemplateGuide;
}

const studio = {type: 'foundry', version: 3, author: 'Foundry Studio'} as const;

/** The guide as Markdown (the safe subset the markdown component renders). */
export function guideMarkdown(g: TemplateGuide): string {
  const list = (xs: string[]) => xs.map(x => `- ${x}`).join('\n');
  return [
    '**Data sources**', list(g.sources),
    '**Graph**', g.graph,
    '**Calculations**', list(g.calculations),
    '**Controls**', list(g.controls),
    '**Customize in Studio**', list(g.customize),
    '**Limitations**', list(g.limitations),
  ].join('\n\n');
}

/** Appends the guide to the specification as an ordinary section + markdown component. */
export function withGuide(t: Template): SpecV3Input {
  const ui = t.spec.ui as {children?: unknown[]};
  return {...t.spec, ui: {...ui, children: [...(ui.children ?? []), {type: 'section', id: 'method', title: 'How this app works', span: 'full', children: [{type: 'markdown', id: 'methodText', source: guideMarkdown(t.guide)}]}]}};
}

const COLLECTIONS = [
  {value: 'bitcoin,ethereum,solana,bonk,jupiter-exchange-solana,dogwifcoin', label: 'Crypto majors and Solana'},
  {value: 'solana,bonk,jupiter-exchange-solana,dogwifcoin', label: 'Solana ecosystem'},
  {value: 'bitcoin,ethereum,solana', label: 'Large caps only'},
  {value: 'usd-coin,tether,pax-gold,tether-gold', label: 'Stablecoins and tokenized gold'},
];
const COMPARABLE = [
  {value: 'bitcoin', label: 'Bitcoin'}, {value: 'ethereum', label: 'Ethereum'}, {value: 'solana', label: 'Solana'},
  {value: 'pax-gold', label: 'PAX Gold (tokenized gold)'}, {value: 'tether-gold', label: 'Tether Gold (tokenized gold)'},
  {value: 'jupiter-exchange-solana', label: 'Jupiter'},
];

// ── PULSE ────────────────────────────────────────────────────────────────────
const pulse: Template = {
  key: 'pulse', tier: 'release',
  spec: {
    ...studio, title: 'Pulse', theme: 'mint',
    description: 'Market and narrative intelligence: momentum, trading activity and sector performance for an asset collection you choose, with history for any asset in it.',
    meta: {tags: ['momentum', 'sectors', 'history']},
    inputs: [
      {id: 'collection', label: 'Asset collection', kind: 'choice', initial: COLLECTIONS[0]!.value, options: COLLECTIONS},
      {id: 'focus', label: 'Focus asset', kind: 'asset', initial: 'solana', options: COMPARABLE.slice(0, 3).concat([{value: 'dogwifcoin', label: 'dogwifhat'}])},
      {id: 'days', label: 'Observation window', kind: 'timeframe', initial: '30', options: [{value: '7', label: '7 days'}, {value: '30', label: '30 days'}, {value: '90', label: '90 days'}]},
      {id: 'minMomentum', label: 'Show assets with momentum above (%)', kind: 'number', unit: '%', initial: -20, min: -20, max: 20, step: 0.5},
    ],
    sources: [
      {id: 'assets', type: 'data.collection', config: {source: 'coingecko', ids: '$collection', count: 50}},
      {id: 'sectors', type: 'data.categories', config: {}},
      {id: 'focusHistory', type: 'data.history', config: {asset: '$focus', days: '$days'}},
      {id: 'btcHistory', type: 'data.history', config: {asset: 'bitcoin', days: '$days'}},
    ],
    graph: [
      {id: 'momentum', type: 'map', inputs: {rows: 'assets'}, config: {as: 'momentum', label: 'Blended momentum (%)', expr: 'round(change_24h * 0.3 + change_7d * 0.7, 2)', type: 'percentage'}},
      {id: 'activity', type: 'normalize', inputs: {rows: 'momentum'}, config: {field: 'volume_24h', method: 'share', as: 'volume_share'}},
      {id: 'shown', type: 'filter_compare', inputs: {rows: 'activity', threshold: '$minMomentum'}, config: {field: 'momentum', op: '>='}},
      {id: 'ranked', type: 'sort', inputs: {rows: 'shown'}, config: {by: 'momentum', dir: 'desc'}},
      {id: 'tracked', type: 'aggregate', inputs: {rows: 'assets'}, config: {fn: 'count', field: 'id'}},
      {id: 'gainers', type: 'filter', inputs: {rows: 'assets'}, config: {where: 'change_24h > 0'}},
      {id: 'gainerCount', type: 'aggregate', inputs: {rows: 'gainers'}, config: {fn: 'count', field: 'id'}},
      {id: 'marketMove', type: 'weighted_return', inputs: {rows: 'assets'}, config: {returnField: 'change_24h', weightField: 'market_cap'}},
      {id: 'totalVolume', type: 'aggregate', inputs: {rows: 'assets'}, config: {fn: 'sum', field: 'volume_24h'}},
      {id: 'sectorsRanked', type: 'sort', inputs: {rows: 'sectors'}, config: {by: 'market_cap_change_24h', dir: 'desc'}},
      {id: 'sectorAverage', type: 'aggregate', inputs: {rows: 'sectors'}, config: {fn: 'median', field: 'market_cap_change_24h'}},
      {id: 'priceChange', type: 'pct_change', inputs: {series: 'focusHistory.price'}},
      {id: 'volumeChange', type: 'pct_change', inputs: {series: 'focusHistory.volume'}},
      {id: 'vsBitcoin', type: 'relative_return', inputs: {asset: 'focusHistory.price', benchmark: 'btcHistory.price'}},
      {id: 'pair', type: 'align', inputs: {a: 'focusHistory.price', b: 'btcHistory.price'}},
      {id: 'focusIndexed', type: 'rebase', inputs: {series: 'pair.a', start: {value: 100}}},
      {id: 'btcIndexed', type: 'rebase', inputs: {series: 'pair.b', start: {value: 100}}},
    ],
    conditions: [{id: 'broadRally', label: 'Most assets are up', when: '@gainerCount * 2 > @tracked'}],
    ui: {type: 'grid', id: 'root', columns: 4, children: [
      {type: 'select', id: 'collectionSelect', var: 'collection', span: 'half'},
      {type: 'select', id: 'focusSelect', var: 'focus'},
      {type: 'select', id: 'daysSelect', var: 'days'},
      {type: 'metric', id: 'trackedCard', title: 'Assets tracked', value: 'tracked', caption: 'in the selected collection'},
      {type: 'metric', id: 'moveCard', title: 'Market-cap-weighted 24h move', value: 'marketMove'},
      {type: 'metric', id: 'volumeCard', title: 'Combined 24h volume', value: 'totalVolume'},
      {type: 'metric', id: 'sectorCard', title: 'Median sector 24h change', value: 'sectorAverage', caption: 'CoinGecko categories'},
      {type: 'indicator', id: 'breadth', title: 'Breadth', condition: 'broadRally', on: 'Most tracked assets rose over 24h', off: 'Most tracked assets were flat or down over 24h', span: 'full'},
      {type: 'tabs', id: 'views', span: 'full', tabs: [
        {label: 'Momentum', children: [
          {type: 'slider', id: 'momentumSlider', var: 'minMomentum'},
          {type: 'bar', id: 'momentumBars', title: 'Blended momentum (30% 24h, 70% 7d)', rows: 'ranked', value: 'momentum', label: 'name'},
          {type: 'table', id: 'overview', title: 'Market overview', rows: 'ranked', columns: ['name', 'price', 'change_24h', 'change_7d', 'momentum', 'volume_24h', 'volume_share', 'market_cap'], sortable: true, linkField: 'id', linkTo: 'coingecko-coin'},
        ]},
        {label: 'Sectors', children: [
          {type: 'bar', id: 'sectorBars', title: 'Sector market-cap change, 24h', rows: 'sectorsRanked', value: 'market_cap_change_24h', label: 'name', limit: 15},
          {type: 'table', id: 'sectorTable', title: 'Categories', rows: 'sectorsRanked', columns: ['name', 'market_cap', 'market_cap_change_24h', 'volume_24h', 'updated_at'], sortable: true, limit: 30},
        ]},
        {label: 'History', children: [
          {type: 'grid', id: 'historyCards', columns: 3, children: [
            {type: 'metric', id: 'priceChangeCard', title: 'Price change over window', value: 'priceChange'},
            {type: 'metric', id: 'volumeChangeCard', title: 'Trading activity change', value: 'volumeChange', caption: '24h rolling volume, first vs last observation'},
            {type: 'metric', id: 'vsBtcCard', title: 'Relative to Bitcoin', value: 'vsBitcoin.latest', caption: 'performance difference over the window'},
          ]},
          {type: 'line', id: 'indexedChart', title: 'Focus asset vs Bitcoin, indexed to 100', series: ['focusIndexed', 'btcIndexed'], labels: 'Focus asset, Bitcoin'},
          {type: 'area', id: 'volumeChart', title: '24h rolling trading volume', series: ['focusHistory.volume'], labels: 'Volume'},
          {type: 'text', id: 'coverage', text: 'Indexed lines use the {{@pair.shared}} timestamps both series observed ({{@pair.coverage}} of all observations).'},
        ]},
      ]},
    ]},
  },
  guide: {
    sources: [
      'Asset collection: CoinGecko /coins/markets for the ids of the chosen collection (price, 24h/7d change, volume, market cap).',
      'Sectors: CoinGecko /coins/categories (market cap, 24h market cap change, volume).',
      'History: CoinGecko /coins/{id}/market_chart for the focus asset and Bitcoin over the observation window.',
    ],
    graph: 'assets → momentum (map) → volume share (normalize) → momentum threshold (filter) → ranking (sort). In parallel: breadth (filter + count), weighted move, sector ranking, and focus history → price/volume change, relative return, alignment and rebasing.',
    calculations: [
      'Blended momentum = 0.3 × 24h change + 0.7 × 7d change (an editable formula, not a forecast).',
      'Market move = market-cap-weighted average of 24h price changes; assets without either value are skipped.',
      'Volume share = each asset\'s 24h volume ÷ the collection\'s total.',
      'Trading activity change = (last − first) ÷ first of the 24h rolling volume series over the window.',
      'Relative to Bitcoin = (A ÷ A₀) ÷ (BTC ÷ BTC₀) × 100 − 100 on shared timestamps.',
    ],
    controls: ['Asset collection (changes the universe loaded)', 'Focus asset and observation window (reload history)', 'Momentum threshold slider (recomputes the filter only)', 'Sortable overview and sector tables'],
    customize: ['Edit the collections in the "collection" input or replace the source with a CoinGecko category.', 'Change the momentum weights in the "momentum" map node.', 'Add a second benchmark by duplicating btcHistory and a relative_return node.'],
    limitations: ['Sector data are CoinGecko\'s category definitions; categories overlap.', 'History depth depends on the server\'s CoinGecko plan.', 'Momentum describes past price changes only.'],
  },
};

// ── SCOUT ────────────────────────────────────────────────────────────────────
const scout: Template = {
  key: 'scout', tier: 'release',
  spec: {
    ...studio, title: 'Scout', theme: 'amber',
    description: 'Configurable Solana pool discovery: trending or newly created pools filtered by your liquidity, volume, price-change and age thresholds, with links to the on-chain records.',
    meta: {tags: ['solana', 'pools', 'discovery']},
    inputs: [
      {id: 'poolSet', label: 'Pools', kind: 'choice', initial: 'trending', options: [{value: 'trending', label: 'Trending pools'}, {value: 'new', label: 'Newly created pools (48h)'}]},
      {id: 'minLiquidity', label: 'Minimum liquidity (USD)', kind: 'number', unit: 'USD', initial: 100000, min: 0, max: 1000000, step: 10000},
      {id: 'minVolume', label: 'Minimum 24h volume (USD)', kind: 'number', unit: 'USD', initial: 0, min: 0, max: 5000000, step: 25000},
      {id: 'minChange', label: 'Minimum 24h price change (%)', kind: 'number', unit: '%', initial: -50, min: -50, max: 50, step: 1},
      {id: 'maxAge', label: 'Maximum pool age (hours)', kind: 'number', initial: 2000, min: 1, max: 8760, step: 1},
      {id: 'knownAgeOnly', label: 'Only pools with a known creation time', kind: 'boolean', initial: false},
    ],
    sources: [
      {id: 'trending', type: 'data.pools', config: {source: 'trending'}},
      {id: 'fresh', type: 'data.pools', config: {source: 'new'}},
    ],
    graph: [
      {id: 'pools', type: 'select_dataset', inputs: {selector: '$poolSet', tables: ['trending', 'fresh']}, config: {keys: 'trending,new'}},
      {id: 'liquid', type: 'filter_compare', inputs: {rows: 'pools', threshold: '$minLiquidity'}, config: {field: 'liquidity', op: '>='}},
      {id: 'active', type: 'filter_compare', inputs: {rows: 'liquid', threshold: '$minVolume'}, config: {field: 'volume_24h', op: '>='}},
      {id: 'moving', type: 'filter_compare', inputs: {rows: 'active', threshold: '$minChange'}, config: {field: 'change_24h', op: '>='}},
      {id: 'aged', type: 'filter', inputs: {rows: 'moving'}, config: {where: 'if(is_null(age_hours), not $knownAgeOnly, age_hours <= $maxAge)'}},
      {id: 'withTurnover', type: 'liquidity_ratio', inputs: {rows: 'aged'}, config: {numerator: 'volume_24h', denominator: 'liquidity', as: 'turnover'}},
      {id: 'withBuyShare', type: 'map', inputs: {rows: 'withTurnover'}, config: {as: 'buy_share', label: 'Buys share of 24h trades (%)', expr: 'round(ratio(buys_24h, buys_24h + sells_24h) * 100, 1)', type: 'percentage'}},
      {id: 'ranked', type: 'sort', inputs: {rows: 'withBuyShare'}, config: {by: 'volume_24h', dir: 'desc'}},
      {id: 'matching', type: 'aggregate', inputs: {rows: 'ranked'}, config: {fn: 'count', field: 'id'}},
      {id: 'available', type: 'aggregate', inputs: {rows: 'pools'}, config: {fn: 'count', field: 'id'}},
      {id: 'medianLiquidity', type: 'aggregate', inputs: {rows: 'ranked'}, config: {fn: 'median', field: 'liquidity'}},
      {id: 'unknownAge', type: 'filter', inputs: {rows: 'pools'}, config: {where: 'is_null(age_hours)'}},
      {id: 'unknownAgeCount', type: 'aggregate', inputs: {rows: 'unknownAge'}, config: {fn: 'count', field: 'id'}},
    ],
    ui: {type: 'grid', id: 'root', columns: 3, children: [
      {type: 'markdown', id: 'notAdvice', span: 'full', source: '**Thresholds are filters, not safety checks.** A pool that meets them can still lose most of its value or liquidity. Nothing here says a token is safe, legitimate or a good investment.'},
      {type: 'select', id: 'poolSetSelect', var: 'poolSet'},
      {type: 'slider', id: 'liquiditySlider', var: 'minLiquidity'},
      {type: 'slider', id: 'volumeSlider', var: 'minVolume'},
      {type: 'slider', id: 'changeSlider', var: 'minChange'},
      {type: 'slider', id: 'ageSlider', var: 'maxAge'},
      {type: 'toggle', id: 'knownAgeToggle', var: 'knownAgeOnly'},
      {type: 'metric', id: 'matchingCard', title: 'Pools matching', value: 'matching', caption: 'of the loaded set'},
      {type: 'metric', id: 'availableCard', title: 'Pools loaded', value: 'available', caption: 'first page of the provider list'},
      {type: 'metric', id: 'medianLiquidityCard', title: 'Median liquidity of matches', value: 'medianLiquidity'},
      {type: 'text', id: 'none', title: 'No pools match', text: 'Lower a threshold or switch the pool set.', visibleWhen: '@matching == 0', span: 'full'},
      {type: 'text', id: 'ageNote', text: '{{@unknownAgeCount}} loaded pools have no creation time; they are kept unless "known creation time" is on.', span: 'full'},
      {type: 'scatter', id: 'map', title: 'Liquidity vs 24h price change', rows: 'ranked', x: 'liquidity', y: 'change_24h', label: 'name', span: 'half'},
      {type: 'bar', id: 'volumeBars', title: '24h volume', rows: 'ranked', value: 'volume_24h', label: 'name', limit: 10},
      {type: 'table', id: 'results', title: 'Matching pools (click a column to sort)', span: 'full', rows: 'ranked', sortable: true, linkField: 'id', linkTo: 'geckoterminal-pool',
        columns: ['name', 'id', 'liquidity', 'volume_24h', 'change_1h', 'change_24h', 'turnover', 'buy_share', 'age_hours', 'created_at', 'base_token']},
      {type: 'table', id: 'tokens', title: 'Base token records', span: 'full', rows: 'ranked', columns: ['name', 'base_token', 'fdv', 'market_cap'], linkField: 'base_token', linkTo: 'solana-token', limit: 20},
    ]},
  },
  guide: {
    sources: ['GeckoTerminal (via the CoinGecko API) trending pools and new pools for Solana: first page, 20 pools each.', 'Retrieval time and provider are shown under Data sources; pool age is measured from creation to retrieval.'],
    graph: 'trending + new → select by pool set → liquidity, volume and price-change thresholds (filter_compare) → age condition (filter) → turnover and buy share (computed fields) → sort by volume.',
    calculations: ['Turnover = 24h volume ÷ liquidity.', 'Buy share = 24h buys ÷ (buys + sells) × 100 (counts of trades, not their size).', 'Pool age = hours from pool_created_at to retrieval; pools without a creation time stay unknown, never zero.'],
    controls: ['Pool set (trending or created in the last 48h)', 'Minimum liquidity, 24h volume and 24h price change', 'Maximum age and whether to drop pools with unknown age', 'Sortable results table; links open GeckoTerminal pools and Solscan token records'],
    customize: ['Add or edit conditions in the "aged" filter (any allowlisted formula over pool fields).', 'Switch the ranking field in the "ranked" sort node.', 'Add "Top pools" as a third data.pools source and key in the select node.'],
    limitations: ['Only the first provider page is loaded.', 'Liquidity is the provider\'s reserve estimate in USD.', 'Matching thresholds is not a safety, legitimacy or quality assessment.', 'Synthetic fixture rows are never linked to explorers.'],
  },
};

// ── COMPARE ──────────────────────────────────────────────────────────────────
const compare: Template = {
  key: 'compare', tier: 'release',
  spec: {
    ...studio, title: 'Compare', theme: 'blue',
    description: 'Cross-market comparison of two assets and a benchmark: normalized performance, relative returns, volatility, drawdown and correlation over a timeframe you choose.',
    meta: {tags: ['comparison', 'history', 'tokenized']},
    inputs: [
      {id: 'assetA', label: 'Asset A', kind: 'asset', initial: 'solana', options: COMPARABLE},
      {id: 'assetB', label: 'Asset B', kind: 'asset', initial: 'ethereum', options: COMPARABLE},
      {id: 'benchmark', label: 'Benchmark', kind: 'asset', initial: 'bitcoin', options: COMPARABLE},
      {id: 'days', label: 'Timeframe', kind: 'timeframe', initial: '90', options: [{value: '30', label: '30 days'}, {value: '90', label: '90 days'}, {value: '180', label: '180 days'}, {value: '365', label: '1 year'}]},
      {id: 'start', label: 'Starting value (USD)', kind: 'number', unit: 'USD', initial: 10000, min: 1, max: 100000000, step: 100},
    ],
    sources: [
      {id: 'histA', type: 'data.history', config: {asset: '$assetA', days: '$days'}},
      {id: 'histB', type: 'data.history', config: {asset: '$assetB', days: '$days'}},
      {id: 'histBench', type: 'data.history', config: {asset: '$benchmark', days: '$days'}},
    ],
    graph: [
      {id: 'dailyA', type: 'resample', inputs: {series: 'histA.price'}, config: {interval: 'day', method: 'last'}},
      {id: 'dailyB', type: 'resample', inputs: {series: 'histB.price'}, config: {interval: 'day', method: 'last'}},
      {id: 'dailyBench', type: 'resample', inputs: {series: 'histBench.price'}, config: {interval: 'day', method: 'last'}},
      {id: 'pairAB', type: 'align', inputs: {a: 'dailyA', b: 'dailyB'}},
      {id: 'pairABench', type: 'align', inputs: {a: 'pairAB.a', b: 'dailyBench'}},
      {id: 'pairBBench', type: 'align', inputs: {a: 'pairAB.b', b: 'dailyBench'}},
      {id: 'valueA', type: 'rebase', inputs: {series: 'pairABench.a', start: '$start'}},
      {id: 'valueB', type: 'rebase', inputs: {series: 'pairBBench.a', start: '$start'}},
      {id: 'valueBench', type: 'rebase', inputs: {series: 'pairABench.b', start: '$start'}},
      {id: 'returnA', type: 'pct_change', inputs: {series: 'pairAB.a'}},
      {id: 'returnB', type: 'pct_change', inputs: {series: 'pairAB.b'}},
      {id: 'returnBench', type: 'pct_change', inputs: {series: 'pairABench.b'}},
      {id: 'relA', type: 'relative_return', inputs: {asset: 'dailyA', benchmark: 'dailyBench'}},
      {id: 'relB', type: 'relative_return', inputs: {asset: 'dailyB', benchmark: 'dailyBench'}},
      {id: 'volA', type: 'volatility', inputs: {series: 'pairAB.a'}},
      {id: 'volB', type: 'volatility', inputs: {series: 'pairAB.b'}},
      {id: 'volBench', type: 'volatility', inputs: {series: 'pairABench.b'}},
      {id: 'ddA', type: 'drawdown', inputs: {series: 'pairAB.a'}},
      {id: 'ddB', type: 'drawdown', inputs: {series: 'pairAB.b'}},
      {id: 'ddBench', type: 'drawdown', inputs: {series: 'pairABench.b'}},
      {id: 'corrAB', type: 'correlation', inputs: {a: 'pairAB.a', b: 'pairAB.b'}, config: {on: 'returns'}},
      {id: 'endA', type: 'formula', config: {expr: '$start * (1 + @returnA / 100)', unit: 'USD'}},
      {id: 'endB', type: 'formula', config: {expr: '$start * (1 + @returnB / 100)', unit: 'USD'}},
    ],
    ui: {type: 'grid', id: 'root', columns: 4, children: [
      {type: 'select', id: 'aSelect', var: 'assetA'},
      {type: 'select', id: 'bSelect', var: 'assetB'},
      {type: 'select', id: 'benchSelect', var: 'benchmark'},
      {type: 'select', id: 'daysSelect', var: 'days'},
      {type: 'number_input', id: 'startInput', var: 'start'},
      {type: 'metric', id: 'endACard', title: 'Asset A: value at end', value: 'endA', caption: 'starting value × (1 + return)'},
      {type: 'metric', id: 'endBCard', title: 'Asset B: value at end', value: 'endB', caption: 'starting value × (1 + return)'},
      {type: 'metric', id: 'coverageCard', title: 'Shared daily observations', value: 'pairAB.coverage', caption: 'days both assets observed (no interpolation)'},
      {type: 'tabs', id: 'views', span: 'full', tabs: [
        {label: 'Performance', children: [
          {type: 'line', id: 'valueChart', title: 'Starting value, normalized (A, B, benchmark)', series: ['valueA', 'valueB', 'valueBench'], labels: 'Asset A, Asset B, Benchmark'},
          {type: 'grid', id: 'returnCards', columns: 3, children: [
            {type: 'metric', id: 'retACard', title: 'Asset A return', value: 'returnA'},
            {type: 'metric', id: 'retBCard', title: 'Asset B return', value: 'returnB'},
            {type: 'metric', id: 'retBenchCard', title: 'Benchmark return', value: 'returnBench'},
          ]},
        ]},
        {label: 'Relative', children: [
          {type: 'line', id: 'relChart', title: 'Return relative to the benchmark (%)', series: ['relA.series', 'relB.series'], labels: 'Asset A vs benchmark, Asset B vs benchmark'},
          {type: 'grid', id: 'relCards', columns: 2, children: [
            {type: 'metric', id: 'relACard', title: 'Asset A vs benchmark', value: 'relA.latest'},
            {type: 'metric', id: 'relBCard', title: 'Asset B vs benchmark', value: 'relB.latest'},
          ]},
        ]},
        {label: 'Risk', children: [
          {type: 'grid', id: 'riskCards', columns: 3, children: [
            {type: 'metric', id: 'volACard', title: 'Asset A volatility (annualized)', value: 'volA.value'},
            {type: 'metric', id: 'volBCard', title: 'Asset B volatility (annualized)', value: 'volB.value'},
            {type: 'metric', id: 'volBenchCard', title: 'Benchmark volatility (annualized)', value: 'volBench.value'},
            {type: 'metric', id: 'ddACard', title: 'Asset A maximum drawdown', value: 'ddA.max'},
            {type: 'metric', id: 'ddBCard', title: 'Asset B maximum drawdown', value: 'ddB.max'},
            {type: 'metric', id: 'ddBenchCard', title: 'Benchmark maximum drawdown', value: 'ddBench.max'},
          ]},
          {type: 'area', id: 'ddChart', title: 'Drawdown from running peak (%)', series: ['ddA.series', 'ddB.series', 'ddBench.series'], labels: 'Asset A, Asset B, Benchmark'},
        ]},
        {label: 'Correlation', children: [
          {type: 'metric', id: 'corrCard', title: 'Correlation of daily log returns, A vs B', value: 'corrAB.value', caption: 'Pearson; needs at least 10 shared returns'},
          {type: 'text', id: 'pairsText', text: 'Computed from {{@corrAB.pairs}} shared daily returns. Correlation describes the past co-movement of prices only.'},
        ]},
      ]},
      {type: 'markdown', id: 'rights', span: 'full', source: '**Tokenized assets are not the underlying.** A token that tracks gold or a security carries the issuer\'s terms, custody and redemption rules; two tokens tracking the same asset can confer different legal and economic rights. All prices are in USD from the same provider.'},
    ]},
  },
  guide: {
    sources: ['CoinGecko /coins/{id}/market_chart for asset A, asset B and the benchmark over the same timeframe, all in USD.'],
    graph: 'Each history → daily resample (last price per UTC day) → align pairs on shared days → rebase, returns, volatility, drawdown, correlation; relative returns use each asset against the benchmark.',
    calculations: [
      'Daily close = last observation of each UTC day; days without an observation are omitted, never filled.',
      'Normalized value = starting value × Pₜ ÷ P₀ from the first shared day.',
      'Return = (last − first) ÷ first over shared days; relative return = (A ÷ A₀) ÷ (B ÷ B₀) × 100 − 100.',
      'Volatility = sample standard deviation of daily log returns × √365 × 100.',
      'Drawdown = Pₜ ÷ running peak − 1; correlation = Pearson of daily log returns on shared days (≥ 10 pairs).',
    ],
    controls: ['Asset A, asset B and benchmark (cryptocurrencies and tokenized gold)', 'Timeframe (reloads history)', 'Starting value (recomputes normalized values only)'],
    customize: ['Edit the asset lists in the inputs, or bind histories to other CoinGecko ids.', 'Change the resample interval (hour/day/week) on the resample nodes.', 'Add a third asset by duplicating histA → dailyA → align → rebase.'],
    limitations: ['Markets with different trading hours share fewer days; the coverage metric shows how many.', 'Tokenized representations do not carry identical legal or economic rights.', 'Volatility needs at least 10 regularly spaced returns; shorter windows show unavailable.'],
  },
};

export const releaseTemplates: Template[] = [pulse, scout, compare];

// ── GRAVEYARD (secondary) ────────────────────────────────────────────────────
// Historical pool liquidity is not available from the connected APIs, so survival and retention
// are shown on a clearly labelled synthetic demonstration cohort; the live part only describes the
// current activity of pools created in the last 48 hours.
const COHORT_FIELDS = [
  {name: 'pool', label: 'Pool', type: 'text'}, {name: 'cohort', label: 'Launch cohort', type: 'text'},
  {name: 'liquidity_launch', label: 'Liquidity at launch', type: 'money'}, {name: 'liquidity_day30', label: 'Liquidity on day 30', type: 'money'},
  {name: 'trades_day30', label: 'Trades on day 30', type: 'quantity'},
];
const cohortRow = (pool: string, cohort: string, launch: number, day30: number | null, trades: number | null) => ({pool, cohort, liquidity_launch: launch, liquidity_day30: day30, trades_day30: trades});
const graveyard: Template = {
  key: 'graveyard', tier: 'secondary',
  spec: {
    ...studio, title: 'Graveyard', theme: 'violet',
    description: 'Market lifecycle analysis: current activity of newly created Solana pools, and survival and liquidity retention on a labelled synthetic demonstration cohort.',
    meta: {tags: ['lifecycle', 'pools', 'research']},
    inputs: [
      {id: 'quietVolume', label: 'Quiet if 1h volume at or below (USD)', kind: 'number', unit: 'USD', initial: 0, min: 0, max: 50000, step: 500},
      {id: 'thinLiquidity', label: 'Thin if liquidity below (USD)', kind: 'number', unit: 'USD', initial: 25000, min: 0, max: 500000, step: 5000},
      {id: 'minTrades', label: 'Active on day 30 with at least (trades)', kind: 'number', initial: 10, min: 1, max: 500, step: 1},
      {id: 'minRetention', label: 'Retained if day-30 liquidity at least (% of launch)', kind: 'number', unit: '%', initial: 25, min: 1, max: 100, step: 1},
    ],
    sources: [
      {id: 'fresh', type: 'data.pools', config: {source: 'new'}},
      {id: 'cohort', type: 'data.static', config: {fields: COHORT_FIELDS, rows: [
        cohortRow('DEMO-A1', 'Week 1', 120000, 95000, 340), cohortRow('DEMO-A2', 'Week 1', 45000, 2000, 3), cohortRow('DEMO-A3', 'Week 1', 80000, 0, 0),
        cohortRow('DEMO-A4', 'Week 1', 300000, 410000, 1200), cohortRow('DEMO-A5', 'Week 1', 15000, null, null), cohortRow('DEMO-A6', 'Week 1', 60000, 15000, 22),
        cohortRow('DEMO-B1', 'Week 2', 200000, 30000, 18), cohortRow('DEMO-B2', 'Week 2', 35000, 0, 0), cohortRow('DEMO-B3', 'Week 2', 90000, 88000, 410),
        cohortRow('DEMO-B4', 'Week 2', 25000, 1000, 1), cohortRow('DEMO-B5', 'Week 2', 150000, null, null), cohortRow('DEMO-B6', 'Week 2', 70000, 40000, 95),
        cohortRow('DEMO-C1', 'Week 3', 500000, 120000, 260), cohortRow('DEMO-C2', 'Week 3', 40000, 500, 0), cohortRow('DEMO-C3', 'Week 3', 65000, 70000, 130),
        cohortRow('DEMO-C4', 'Week 3', 18000, 0, 0), cohortRow('DEMO-C5', 'Week 3', 220000, 60000, 48), cohortRow('DEMO-C6', 'Week 3', 30000, null, null),
      ]}},
    ],
    graph: [
      {id: 'freshCount', type: 'aggregate', inputs: {rows: 'fresh'}, config: {fn: 'count', field: 'id'}},
      {id: 'quiet', type: 'filter_compare', inputs: {rows: 'fresh', threshold: '$quietVolume'}, config: {field: 'volume_1h', op: '<='}},
      {id: 'quietCount', type: 'aggregate', inputs: {rows: 'quiet'}, config: {fn: 'count', field: 'id'}},
      {id: 'thin', type: 'filter_compare', inputs: {rows: 'fresh', threshold: '$thinLiquidity'}, config: {field: 'liquidity', op: '<'}},
      {id: 'thinCount', type: 'aggregate', inputs: {rows: 'thin'}, config: {fn: 'count', field: 'id'}},
      {id: 'freshRanked', type: 'sort', inputs: {rows: 'fresh'}, config: {by: 'age_hours', dir: 'asc'}},
      {id: 'withRetention', type: 'map', inputs: {rows: 'cohort'}, config: {as: 'retention', label: 'Liquidity retained (%)', expr: 'round(ratio(liquidity_day30, liquidity_launch) * 100, 1)', type: 'percentage'}},
      {id: 'observed', type: 'filter', inputs: {rows: 'withRetention'}, config: {where: 'not is_null(liquidity_day30)'}},
      {id: 'cohortSize', type: 'aggregate', inputs: {rows: 'cohort'}, config: {fn: 'count', field: 'pool'}},
      {id: 'observedCount', type: 'aggregate', inputs: {rows: 'observed'}, config: {fn: 'count', field: 'pool'}},
      {id: 'active', type: 'filter_compare', inputs: {rows: 'observed', threshold: '$minTrades'}, config: {field: 'trades_day30', op: '>='}},
      {id: 'activeCount', type: 'aggregate', inputs: {rows: 'active'}, config: {fn: 'count', field: 'pool'}},
      {id: 'retained', type: 'filter_compare', inputs: {rows: 'observed', threshold: '$minRetention'}, config: {field: 'retention', op: '>='}},
      {id: 'retainedCount', type: 'aggregate', inputs: {rows: 'retained'}, config: {fn: 'count', field: 'pool'}},
      {id: 'survivalRate', type: 'formula', config: {expr: 'round(ratio(@activeCount, @observedCount) * 100, 1)', unit: '%'}},
      {id: 'retentionRate', type: 'formula', config: {expr: 'round(ratio(@retainedCount, @observedCount) * 100, 1)', unit: '%'}},
      {id: 'medianRetention', type: 'aggregate', inputs: {rows: 'observed'}, config: {fn: 'median', field: 'retention'}},
      {id: 'byCohort', type: 'group', inputs: {rows: 'observed'}, config: {by: 'cohort', fn: 'median', field: 'retention'}},
    ],
    ui: {type: 'grid', id: 'root', columns: 3, children: [
      {type: 'markdown', id: 'scope', span: 'full', source: '**Inactivity is not evidence of fraud.** Pools go quiet for many ordinary reasons. This app describes activity and liquidity; it does not judge intent, and it does not claim complete market coverage.'},
      {type: 'section', id: 'liveSection', title: 'Live: pools created in the last 48 hours', span: 'full', description: 'GeckoTerminal new pools, first page. Activity right now, not long-run survival.', children: [
        {type: 'grid', id: 'liveGrid', columns: 3, children: [
          {type: 'slider', id: 'quietSlider', var: 'quietVolume'},
          {type: 'slider', id: 'thinSlider', var: 'thinLiquidity'},
          {type: 'metric', id: 'freshCard', title: 'New pools loaded', value: 'freshCount'},
          {type: 'metric', id: 'quietCard', title: 'Quiet in the last hour', value: 'quietCount', caption: '1h volume at or below your level'},
          {type: 'metric', id: 'thinCard', title: 'Thin liquidity', value: 'thinCount', caption: 'below your level'},
        ]},
        {type: 'table', id: 'freshTable', title: 'New pools by age', rows: 'freshRanked', sortable: true, linkField: 'id', linkTo: 'geckoterminal-pool', columns: ['name', 'id', 'age_hours', 'liquidity', 'volume_1h', 'volume_24h', 'buys_24h', 'sells_24h']},
      ]},
      {type: 'section', id: 'demoSection', title: 'Limited: survival analysis (synthetic demonstration)', span: 'full', description: 'SYNTHETIC DEMONSTRATION COHORT, NOT MARKET DATA. The connected APIs do not provide historical liquidity for past pools, so survival is demonstrated on made-up rows.', children: [
        {type: 'grid', id: 'demoGrid', columns: 3, children: [
          {type: 'slider', id: 'tradesSlider', var: 'minTrades'},
          {type: 'slider', id: 'retentionSlider', var: 'minRetention'},
          {type: 'metric', id: 'cohortCard', title: 'Demo pools observed on day 30', value: 'observedCount', caption: 'pools with no day-30 observation are excluded, not counted as dead'},
          {type: 'metric', id: 'survivalCard', title: 'Active on day 30 (demo)', value: 'survivalRate', caption: 'of observed demo pools'},
          {type: 'metric', id: 'retentionCard', title: 'Retained liquidity (demo)', value: 'retentionRate', caption: 'of observed demo pools'},
          {type: 'metric', id: 'medianRetentionCard', title: 'Median liquidity retained (demo)', value: 'medianRetention'},
        ]},
        {type: 'bar', id: 'cohortBars', title: 'Median liquidity retained by launch cohort (demo)', rows: 'byCohort', value: 'value', label: 'cohort'},
        {type: 'table', id: 'cohortTable', title: 'Demonstration cohort (synthetic)', rows: 'withRetention', sortable: true, columns: ['pool', 'cohort', 'liquidity_launch', 'liquidity_day30', 'retention', 'trades_day30']},
      ]},
    ]},
  },
  guide: {
    sources: ['Live: GeckoTerminal new pools on Solana (created within 48 hours), first page.', 'Demonstration: a synthetic cohort typed into a static dataset; every label says so.'],
    graph: 'Live: new pools → quiet (1h volume) and thin (liquidity) thresholds → counts. Demo: cohort → retention field → observed rows → active and retained thresholds → rates; grouped by launch cohort.',
    calculations: ['Retention = day-30 liquidity ÷ launch liquidity × 100.', 'Survival (active) rate = pools with at least N trades on day 30 ÷ pools observed on day 30.', 'Pools without a day-30 observation are excluded from rates, never counted as dead.'],
    controls: ['Quiet and thin thresholds (live)', 'Active-trade and retention thresholds (demo)', 'Sortable tables'],
    customize: ['Replace the static cohort with your own observations (fields: pool, cohort, liquidity_launch, liquidity_day30, trades_day30).', 'Define "active" differently in the active and retained filters.'],
    limitations: ['No historical pool liquidity is available from the connected APIs: survival analysis is a synthetic demonstration only.', 'The live view covers the first provider page of pools created in the last 48 hours, not the whole market.', 'Inactivity or lost liquidity is not evidence of fraud.'],
  },
};

// ── PARITY (secondary) ───────────────────────────────────────────────────────
const parity: Template = {
  key: 'parity', tier: 'secondary',
  spec: {
    ...studio, title: 'Parity', theme: 'amber',
    description: 'Compare tokenized representations of the same asset: current prices, liquidity and activity, and the historical price difference between two gold tokens, with every limitation stated.',
    meta: {tags: ['tokenized', 'rwa', 'tracking']},
    inputs: [
      {id: 'assetType', label: 'Tokenized asset type', kind: 'choice', initial: 'all', options: [{value: 'all', label: 'All'}, {value: 'stock', label: 'Stocks'}, {value: 'commodity', label: 'Commodities'}, {value: 'etf', label: 'ETFs'}]},
      {id: 'days', label: 'History window', kind: 'timeframe', initial: '90', options: [{value: '30', label: '30 days'}, {value: '90', label: '90 days'}, {value: '365', label: '1 year'}]},
      {id: 'referencePrice', label: 'Your gold reference, USD per troy oz (0 = none)', kind: 'number', unit: 'USD', initial: 0, min: 0, max: 100000, step: 1},
    ],
    sources: [
      {id: 'rwas', type: 'data.rwa', config: {assetType: 'all'}},
      {id: 'goldTokens', type: 'data.collection', config: {source: 'coingecko', ids: 'pax-gold,tether-gold', count: 10}},
      {id: 'paxHistory', type: 'data.history', config: {asset: 'pax-gold', days: '$days'}},
      {id: 'xautHistory', type: 'data.history', config: {asset: 'tether-gold', days: '$days'}},
    ],
    graph: [
      {id: 'rwaShown', type: 'filter', inputs: {rows: 'rwas'}, config: {where: '$assetType == "all" or asset_type == $assetType'}},
      {id: 'rwaRanked', type: 'sort', inputs: {rows: 'rwaShown'}, config: {by: 'market_cap', dir: 'desc'}},
      {id: 'goldVsReference', type: 'map', inputs: {rows: 'goldTokens'}, config: {as: 'vs_reference', label: 'Difference from your reference (%)', expr: 'round(ratio(price, $referencePrice) * 100 - 100, 3)', type: 'percentage'}},
      {id: 'dailyPax', type: 'resample', inputs: {series: 'paxHistory.price'}, config: {interval: 'day', method: 'last'}},
      {id: 'dailyXaut', type: 'resample', inputs: {series: 'xautHistory.price'}, config: {interval: 'day', method: 'last'}},
      {id: 'goldPair', type: 'align', inputs: {a: 'dailyPax', b: 'dailyXaut'}},
      {id: 'tracking', type: 'spread', inputs: {a: 'goldPair.a', b: 'goldPair.b'}},
    ],
    ui: {type: 'grid', id: 'root', columns: 4, children: [
      {type: 'markdown', id: 'noArbitrage', span: 'full', source: '**A price difference is not a guaranteed arbitrage.** Minting, redemption, custody, fees, transfer limits, jurisdiction and market hours differ between representations, and tokens tracking the same asset can confer different rights.'},
      {type: 'section', id: 'goldSection', title: 'Two representations of gold: PAX Gold and Tether Gold', span: 'full', children: [
        {type: 'grid', id: 'goldGrid', columns: 4, children: [
          {type: 'select', id: 'daysSelect', var: 'days'},
          {type: 'metric', id: 'latestCard', title: 'Latest difference, PAXG vs XAUT', value: 'tracking.latest', caption: '(PAXG ÷ XAUT − 1) × 100'},
          {type: 'metric', id: 'meanCard', title: 'Mean difference over window', value: 'tracking.mean'},
          {type: 'metric', id: 'maxCard', title: 'Largest absolute difference', value: 'tracking.maxAbs'},
        ]},
        {type: 'line', id: 'trackingChart', title: 'Daily price difference (%)', series: ['tracking.series'], labels: 'PAXG vs XAUT'},
        {type: 'line', id: 'pricesChart', title: 'Daily prices (USD)', series: ['goldPair.a', 'goldPair.b'], labels: 'PAX Gold, Tether Gold'},
        {type: 'text', id: 'pairText', text: '{{@goldPair.shared}} shared days ({{@goldPair.coverage}} coverage); days either token lacks are omitted.'},
        {type: 'number_input', id: 'referenceInput', var: 'referencePrice'},
        {type: 'table', id: 'goldTable', title: 'Current prices, liquidity and activity', rows: 'goldVsReference', columns: ['name', 'symbol', 'price', 'vs_reference', 'volume_24h', 'market_cap', 'change_24h'], linkField: 'id', linkTo: 'coingecko-coin'},
        {type: 'markdown', id: 'referenceNote', source: 'Reference market data: FOUNDRY has no licensed spot-gold or exchange reference feed, so no reference price is shown unless **you** enter one. An entered reference is your own figure, not verified data. Issuer metadata (custodian, audits, redemption terms) is not provided by the connected sources; consult each issuer.'},
      ]},
      {type: 'section', id: 'rwaSection', title: 'Tokenized real-world assets', span: 'full', children: [
        {type: 'select', id: 'typeSelect', var: 'assetType'},
        {type: 'table', id: 'rwaTable', title: 'Tokenized stocks, commodities and ETFs', rows: 'rwaRanked', sortable: true, columns: ['name', 'symbol', 'asset_type', 'price', 'market_cap', 'volume_24h', 'last_updated']},
        {type: 'markdown', id: 'hours', source: 'Market hours: tokens trade on-chain at all hours, while the underlying markets do not. US equities trade on exchange days only; the over-the-counter gold market trades around the clock on weekdays. Outside those hours a token\'s price reflects on-chain trading, not a live underlying price.'},
      ]},
    ]},
  },
  guide: {
    sources: ['CoinGecko /coins/markets for PAX Gold and Tether Gold (price, volume, market cap).', 'CoinGecko /coins/{id}/market_chart for both tokens (USD).', 'CoinGecko /rwas/markets for tokenized stocks, commodities and ETFs.'],
    graph: 'Gold histories → daily resample → align → price difference (spread). Gold tokens → difference from an optional reference you enter. RWA list → type filter → sort.',
    calculations: ['Difference = (PAXG ÷ XAUT − 1) × 100 on days both observed; latest, mean and largest absolute value.', 'Difference from reference = price ÷ your reference × 100 − 100 (unavailable when no reference is entered).'],
    controls: ['History window', 'Optional reference price', 'Tokenized asset type filter', 'Sortable RWA table'],
    customize: ['Swap the gold pair for any two CoinGecko ids that track the same asset.', 'Add a third representation with another history and spread node.'],
    limitations: ['No reference (spot/exchange) market data is available in FOUNDRY.', 'Issuer metadata is not available from verified connected sources.', 'A price difference is not a guaranteed arbitrage; representations confer different rights.'],
  },
};

// ── RUNWAY (stretch) ─────────────────────────────────────────────────────────
const runway: Template = {
  key: 'runway', tier: 'stretch',
  spec: {
    ...studio, title: 'Runway', theme: 'mint',
    description: 'Treasury exposure and stablecoin runway: value holdings at current prices, split stablecoins from volatile assets and stress the volatile part.',
    meta: {tags: ['treasury', 'stablecoins']},
    inputs: [
      {id: 'monthlyBurn', label: 'Monthly spending (USD)', kind: 'number', unit: 'USD', initial: 250000, min: 1000, max: 10000000, step: 1000},
      {id: 'stress', label: 'Stress: volatile assets fall by (%)', kind: 'number', unit: '%', initial: 40, min: 0, max: 100, step: 5},
    ],
    sources: [
      {id: 'treasury', type: 'data.static', config: {fields: [{name: 'id', label: 'Asset', type: 'text'}, {name: 'quantity', label: 'Quantity', type: 'quantity'}, {name: 'kind', label: 'Kind', type: 'text'}],
        rows: [{id: 'usd-coin', quantity: 1500000, kind: 'stablecoin'}, {id: 'tether', quantity: 500000, kind: 'stablecoin'}, {id: 'solana', quantity: 8000, kind: 'volatile'}, {id: 'ethereum', quantity: 150, kind: 'volatile'}, {id: 'bitcoin', quantity: 5, kind: 'volatile'}]}},
      {id: 'prices', type: 'data.collection', config: {source: 'coingecko', ids: 'usd-coin,tether,solana,ethereum,bitcoin', count: 10}},
    ],
    graph: [
      {id: 'valued', type: 'portfolio_value', inputs: {holdings: 'treasury', prices: 'prices'}, config: {quantity: 'quantity'}},
      {id: 'withKind', type: 'join', inputs: {left: 'valued.positions', right: 'treasury'}, config: {leftKey: 'id', rightKey: 'id', fields: ['kind'], prefix: 'h_', how: 'left'}},
      {id: 'stable', type: 'filter', inputs: {rows: 'withKind'}, config: {where: 'h_kind == "stablecoin"'}},
      {id: 'volatile', type: 'filter', inputs: {rows: 'withKind'}, config: {where: 'h_kind == "volatile"'}},
      {id: 'stableValue', type: 'aggregate', inputs: {rows: 'stable'}, config: {fn: 'sum', field: 'value'}},
      {id: 'volatileValue', type: 'aggregate', inputs: {rows: 'volatile'}, config: {fn: 'sum', field: 'value'}},
      {id: 'stableRunway', type: 'formula', config: {expr: 'round(ratio(@stableValue, $monthlyBurn), 1)'}},
      {id: 'stressedTotal', type: 'formula', config: {expr: '@stableValue + @volatileValue * (1 - $stress / 100)', unit: 'USD'}},
      {id: 'stressedRunway', type: 'formula', config: {expr: 'round(ratio(@stressedTotal, $monthlyBurn), 1)'}},
      {id: 'stableShare', type: 'formula', config: {expr: 'round(ratio(@stableValue, @stableValue + @volatileValue) * 100, 1)', unit: '%'}},
    ],
    ui: {type: 'grid', id: 'root', columns: 3, children: [
      {type: 'number_input', id: 'burnInput', var: 'monthlyBurn'},
      {type: 'slider', id: 'stressSlider', var: 'stress', span: 'half'},
      {type: 'metric', id: 'stableRunwayCard', title: 'Stablecoin runway (months)', value: 'stableRunway', caption: 'stablecoins only ÷ monthly spending'},
      {type: 'metric', id: 'stressedRunwayCard', title: 'Stressed runway (months)', value: 'stressedRunway', caption: 'stablecoins + volatile after the stress'},
      {type: 'metric', id: 'stableShareCard', title: 'Stablecoin share of treasury', value: 'stableShare'},
      {type: 'metric', id: 'missingCard', title: 'Holdings without a price', value: 'valued.missing', caption: 'excluded from totals, never valued at zero'},
      {type: 'bar', id: 'weights', title: 'Exposure by asset (% of treasury)', rows: 'withKind', value: 'weight', label: 'id'},
      {type: 'table', id: 'positions', title: 'Holdings', rows: 'withKind', columns: ['id', 'h_kind', 'quantity', 'price', 'value', 'weight'], sortable: true, span: 'full'},
    ]},
  },
  guide: {
    sources: ['Holdings: a static table the creator edits (asset id, quantity, kind).', 'Prices: CoinGecko /coins/markets for the held ids.'],
    graph: 'holdings + prices → portfolio value → kind joined back → stablecoin and volatile subtotals → runway formulas.',
    calculations: ['Stablecoin runway = stablecoin value ÷ monthly spending (assumes stablecoins hold their peg).', 'Stressed runway = (stablecoins + volatile × (1 − stress)) ÷ monthly spending.'],
    controls: ['Monthly spending', 'Stress on volatile assets'],
    customize: ['Edit the holdings rows in the treasury source.', 'Add a depeg stress for stablecoins with another formula.'],
    limitations: ['Holdings are entered by hand; no wallet or custodian is read.', 'Assumes current prices; no yield, vesting or liquidity costs.'],
  },
};

// ── INDEX (stretch) ──────────────────────────────────────────────────────────
const indexTemplate: Template = {
  key: 'index', tier: 'stretch',
  spec: {
    ...studio, title: 'Index', theme: 'blue',
    description: 'A configurable fixed-weight index of four assets, base 100, compared with Bitcoin, with its return, volatility and drawdown.',
    meta: {tags: ['index', 'weights']},
    inputs: [{id: 'days', label: 'Window', kind: 'timeframe', initial: '90', options: [{value: '30', label: '30 days'}, {value: '90', label: '90 days'}, {value: '365', label: '1 year'}]}],
    sources: [
      {id: 'h1', type: 'data.history', config: {asset: 'bitcoin', days: '$days'}},
      {id: 'h2', type: 'data.history', config: {asset: 'ethereum', days: '$days'}},
      {id: 'h3', type: 'data.history', config: {asset: 'solana', days: '$days'}},
      {id: 'h4', type: 'data.history', config: {asset: 'jupiter-exchange-solana', days: '$days'}},
    ],
    graph: [
      {id: 'd1', type: 'resample', inputs: {series: 'h1.price'}, config: {interval: 'day', method: 'last'}},
      {id: 'd2', type: 'resample', inputs: {series: 'h2.price'}, config: {interval: 'day', method: 'last'}},
      {id: 'd3', type: 'resample', inputs: {series: 'h3.price'}, config: {interval: 'day', method: 'last'}},
      {id: 'd4', type: 'resample', inputs: {series: 'h4.price'}, config: {interval: 'day', method: 'last'}},
      {id: 'basket', type: 'index', inputs: {components: ['d1', 'd2', 'd3', 'd4']}, config: {weights: [40, 30, 20, 10]}},
      {id: 'btcBase', type: 'rebase', inputs: {series: 'd1', start: {value: 100}}},
      {id: 'indexReturn', type: 'pct_change', inputs: {series: 'basket'}},
      {id: 'indexVol', type: 'volatility', inputs: {series: 'basket'}},
      {id: 'indexDd', type: 'drawdown', inputs: {series: 'basket'}},
      {id: 'vsBtc', type: 'relative_return', inputs: {asset: 'basket', benchmark: 'd1'}},
    ],
    ui: {type: 'grid', id: 'root', columns: 4, children: [
      {type: 'select', id: 'daysSelect', var: 'days'},
      {type: 'metric', id: 'retCard', title: 'Index return', value: 'indexReturn'},
      {type: 'metric', id: 'volCard', title: 'Volatility (annualized)', value: 'indexVol.value'},
      {type: 'metric', id: 'ddCard', title: 'Maximum drawdown', value: 'indexDd.max'},
      {type: 'line', id: 'indexChart', title: 'Index vs Bitcoin, base 100', series: ['basket', 'btcBase'], labels: 'Index (BTC 40, ETH 30, SOL 20, JUP 10), Bitcoin', span: 'full'},
      {type: 'metric', id: 'vsBtcCard', title: 'Index vs Bitcoin', value: 'vsBtc.latest'},
    ]},
  },
  guide: {
    sources: ['CoinGecko /coins/{id}/market_chart for four assets.'],
    graph: 'four histories → daily resample → weighted index → return, volatility, drawdown, relative to Bitcoin.',
    calculations: ['Index = Σ wᵢ·Pᵢ,ₜ ÷ Pᵢ,₀ × 100 ÷ Σ wᵢ from the first shared day (fixed weights, no rebalancing).'],
    controls: ['Window'],
    customize: ['Change components by editing the history sources and the weights on the "basket" node.'],
    limitations: ['Fixed weights drift with prices; days missing any component are omitted.'],
  },
};

// ── MARKET STORY (stretch) ───────────────────────────────────────────────────
const story: Template = {
  key: 'story', tier: 'stretch',
  spec: {
    ...studio, title: 'Market Story', theme: 'violet',
    description: 'A data-backed publication: a short Solana market story whose every number is computed live from the graph.',
    meta: {tags: ['publication', 'narrative']},
    inputs: [{id: 'days', label: 'Story window', kind: 'timeframe', initial: '30', options: [{value: '7', label: '7 days'}, {value: '30', label: '30 days'}, {value: '90', label: '90 days'}]}],
    sources: [
      {id: 'sol', type: 'data.asset', config: {asset: 'solana'}},
      {id: 'solHistory', type: 'data.history', config: {asset: 'solana', days: '$days'}},
      {id: 'btcHistory', type: 'data.history', config: {asset: 'bitcoin', days: '$days'}},
      {id: 'sectors', type: 'data.categories', config: {}},
    ],
    graph: [
      {id: 'solMove', type: 'pct_change', inputs: {series: 'solHistory.price'}},
      {id: 'solDd', type: 'drawdown', inputs: {series: 'solHistory.price'}},
      {id: 'vsBtc', type: 'relative_return', inputs: {asset: 'solHistory.price', benchmark: 'btcHistory.price'}},
      {id: 'activity', type: 'pct_change', inputs: {series: 'solHistory.volume'}},
      {id: 'sectorsRanked', type: 'sort', inputs: {rows: 'sectors'}, config: {by: 'market_cap_change_24h', dir: 'desc'}},
      {id: 'leaders', type: 'limit', inputs: {rows: 'sectorsRanked'}, config: {count: 5}},
    ],
    ui: {type: 'container', id: 'root', children: [
      {type: 'markdown', id: 'headline', source: '## Solana, in numbers\n\nEvery figure below is calculated from market data when you open the page; change the window and the story updates.'},
      {type: 'select', id: 'daysSelect', var: 'days'},
      {type: 'text', id: 'lede', text: 'SOL trades at {{@sol.price}}, {{@sol.change_24h}} over the last day. Over the chosen window it moved {{@solMove}}, and {{@vsBtc.latest}} relative to Bitcoin.'},
      {type: 'line', id: 'priceChart', title: 'SOL price over the window', series: ['solHistory.price'], labels: 'SOL'},
      {type: 'text', id: 'risk', text: 'The deepest fall from a running high in this window was {{@solDd.max}}. Rolling 24h trading volume changed {{@activity}} from the first to the last observation.'},
      {type: 'bar', id: 'leadersChart', title: 'Leading sectors by 24h market-cap change', rows: 'leaders', value: 'market_cap_change_24h', label: 'name'},
      {type: 'markdown', id: 'note', source: '*Figures describe the past and are not a forecast or investment advice. Sector definitions are CoinGecko categories.*'},
    ]},
  },
  guide: {
    sources: ['CoinGecko /coins/markets (SOL), /coins/{id}/market_chart (SOL and BTC), /coins/categories.'],
    graph: 'asset + histories + categories → change, drawdown, relative return, activity change, sector leaders → text components that insert values with {{@node.port}}.',
    calculations: ['Window move = (last − first) ÷ first of the price series.', 'Relative to Bitcoin and drawdown as in Compare.'],
    controls: ['Story window'],
    customize: ['Edit the paragraphs: {{@node}} and {{@node.port}} insert any scalar result.', 'Swap SOL for another asset in the three data sources.'],
    limitations: ['Text is templated, not generated: the creator writes every sentence.'],
  },
};

// ── EXECUTION (stretch) ──────────────────────────────────────────────────────
const execution: Template = {
  key: 'execution', tier: 'stretch',
  spec: {
    ...studio, title: 'Execution', theme: 'amber',
    description: 'Market liquidity comparison for a trade size: which Solana pools for a token have the reserves to absorb it, by an estimated price impact.',
    meta: {tags: ['liquidity', 'execution', 'pools']},
    inputs: [
      {id: 'token', label: 'Token in the pool name', kind: 'choice', initial: 'SOL', options: [{value: 'SOL', label: 'SOL'}, {value: 'BONK', label: 'BONK'}, {value: 'JUP', label: 'JUP'}, {value: 'WIF', label: 'WIF'}]},
      {id: 'size', label: 'Trade size (USD)', kind: 'number', unit: 'USD', initial: 10000, min: 100, max: 1000000, step: 100},
    ],
    sources: [{id: 'pools', type: 'data.pools', config: {source: 'top'}}],
    graph: [
      {id: 'forToken', type: 'filter', inputs: {rows: 'pools'}, config: {where: 'contains(upper(name), $token)'}},
      {id: 'impact', type: 'map', inputs: {rows: 'forToken'}, config: {as: 'est_impact', label: 'Estimated price impact (%)', expr: 'round(ratio($size, liquidity / 2 + $size) * 100, 3)', type: 'percentage'}},
      {id: 'ranked', type: 'sort', inputs: {rows: 'impact'}, config: {by: 'est_impact', dir: 'asc'}},
      {id: 'best', type: 'aggregate', inputs: {rows: 'impact'}, config: {fn: 'min', field: 'est_impact'}},
      {id: 'poolCount', type: 'aggregate', inputs: {rows: 'forToken'}, config: {fn: 'count', field: 'id'}},
    ],
    ui: {type: 'grid', id: 'root', columns: 3, children: [
      {type: 'markdown', id: 'notQuote', span: 'full', source: '**Estimates, not quotes.** Impact is estimated from each pool\'s reported reserves with a constant-product model. Concentrated liquidity, fees, routing and price movement change real execution. FOUNDRY does not place or route trades.'},
      {type: 'select', id: 'tokenSelect', var: 'token'},
      {type: 'slider', id: 'sizeSlider', var: 'size', span: 'half'},
      {type: 'metric', id: 'countCard', title: 'Pools found', value: 'poolCount', caption: 'in the top-pools list'},
      {type: 'metric', id: 'bestCard', title: 'Lowest estimated impact', value: 'best'},
      {type: 'bar', id: 'impactBars', title: 'Estimated price impact by pool (%)', rows: 'ranked', value: 'est_impact', label: 'name'},
      {type: 'table', id: 'poolTable', title: 'Pools', rows: 'ranked', sortable: true, linkField: 'id', linkTo: 'geckoterminal-pool', span: 'full', columns: ['name', 'id', 'liquidity', 'volume_24h', 'est_impact', 'change_24h']},
    ]},
  },
  guide: {
    sources: ['GeckoTerminal top pools on Solana (via the CoinGecko API), first page.'],
    graph: 'top pools → pools whose name contains the token → estimated impact field → sort.',
    calculations: ['Estimated impact = size ÷ (liquidity ÷ 2 + size) × 100: a constant-product swap of `size` into one side holding half the reserves.'],
    controls: ['Token', 'Trade size'],
    customize: ['Use a different impact model in the "impact" map node.', 'Add trending or new pools with select_dataset.'],
    limitations: ['No executable quotes are available; this compares reported liquidity only.', 'Matching by pool name can include unrelated tokens with similar symbols.'],
  },
};

export const secondaryTemplates: Template[] = [graveyard, parity];
export const stretchTemplates: Template[] = [runway, indexTemplate, story, execution];
