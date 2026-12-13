// Studio templates and first-party applications as ordinary v3 specifications. Nothing about them is
// special to the runtime: they are compiled, executed and rendered exactly like a creator's app, and
// can be inspected, edited and remixed in Studio. The URL index (/foundry/play/N) is the position
// in `templates`; indices 0–5 keep their earlier titles (Pulse, Scout, Compare, Liquidity Radar,
// Trend Lab, Portfolio).
import type {SpecV3Input} from './spec.ts';
import {releaseTemplates, secondaryTemplates, stretchTemplates, withGuide, type Template} from './flagships.ts';

export {guideMarkdown, withGuide, type Template, type TemplateGuide, type TemplateTier} from './flagships.ts';

const studio = {type: 'foundry', version: 3, author: 'Foundry Studio'} as const;
const COLUMNS = ['name', 'price', 'change', 'volume', 'liquidity'];

/** The v0.2/v0.3 apps exactly as converted to v3 (kept for the compatibility tests that compare
 *  their numbers with the old engines), plus the first v0.5 originals. */
export const converted: SpecV3Input[] = [
  {
    ...studio, title: 'Pulse', theme: 'mint',
    description: 'Compare market momentum and trading activity across a curated asset universe.',
    meta: {tags: ['momentum', 'assets']},
    sources: [{id: 'source', type: 'data.collection', config: {source: 'curated'}}],
    inputs: [{id: 'gainersOnly', label: 'Only assets up over 24h', kind: 'boolean', initial: false}],
    graph: [
      {id: 'shown', type: 'filter', inputs: {rows: 'source'}, config: {where: 'not $gainersOnly or change > 0'}},
      {id: 'tracked', type: 'aggregate', inputs: {rows: 'shown'}, config: {fn: 'count', field: 'id'}},
      {id: 'combinedVolume', type: 'aggregate', inputs: {rows: 'shown'}, config: {fn: 'sum', field: 'volume'}},
      {id: 'gainers', type: 'filter', inputs: {rows: 'source'}, config: {where: 'change > 0'}},
      {id: 'gainerCount', type: 'aggregate', inputs: {rows: 'gainers'}, config: {fn: 'count', field: 'id'}},
      {id: 'total', type: 'aggregate', inputs: {rows: 'source'}, config: {fn: 'count', field: 'id'}},
    ],
    conditions: [{id: 'broadRally', label: 'Most assets are up', when: '@gainerCount * 2 > @total'}],
    ui: {type: 'grid', id: 'root', columns: 2, children: [
      {type: 'toggle', id: 'gainersToggle', var: 'gainersOnly', span: 'full'},
      {type: 'metric', id: 'w1', title: 'Tracked assets', value: 'tracked', caption: 'markets counted'},
      {type: 'metric', id: 'w2', title: 'Combined volume', value: 'combinedVolume', caption: 'sum · 24h volume'},
      {type: 'indicator', id: 'breadth', title: 'Market breadth', condition: 'broadRally', on: 'Most assets are up over 24h', off: 'Most assets are flat or down over 24h', span: 'full'},
      {type: 'bar', id: 'w3', title: '24h momentum', rows: 'shown', value: 'change', label: 'name'},
      {type: 'table', id: 'w4', title: 'Market overview', rows: 'shown', columns: COLUMNS},
    ]},
  },
  {
    ...studio, title: 'Scout', theme: 'amber',
    description: 'Discover Solana pools that meet your liquidity and momentum requirements.',
    meta: {tags: ['pools', 'screener']},
    sources: [{id: 'source', type: 'data.pools', config: {source: 'curated'}}],
    inputs: [
      {id: 'minLiquidity', label: 'Minimum liquidity (USD)', kind: 'number', unit: 'USD', initial: 100000, min: 0, max: 1000000, step: 10000},
      {id: 'positiveOnly', label: 'Require positive 24h change', kind: 'boolean', initial: true},
    ],
    graph: [
      {id: 'filtered', type: 'filter', inputs: {rows: 'source'}, config: {where: 'liquidity >= $minLiquidity and (not $positiveOnly or change >= 0)'}},
      {id: 'qualified', type: 'aggregate', inputs: {rows: 'filtered'}, config: {fn: 'count', field: 'id'}},
      {id: 'total', type: 'aggregate', inputs: {rows: 'source'}, config: {fn: 'count', field: 'id'}},
    ],
    ui: {type: 'grid', id: 'root', columns: 2, children: [
      {type: 'slider', id: 'liquiditySlider', var: 'minLiquidity'},
      {type: 'toggle', id: 'positiveToggle', var: 'positiveOnly'},
      {type: 'metric', id: 'w1', title: 'Qualified pools', value: 'qualified', caption: 'markets counted'},
      {type: 'progress', id: 'share', title: 'Share of pools qualifying', value: 'qualified', min: 0, max: 6},
      {type: 'text', id: 'none', title: 'No pools qualify', text: 'Lower the minimum liquidity or allow negative momentum.', visibleWhen: '@qualified == 0', span: 'full'},
      {type: 'bar', id: 'w2', title: 'Pool liquidity', rows: 'filtered', value: 'liquidity', label: 'name'},
      {type: 'table', id: 'w3', title: 'Qualified markets', rows: 'filtered', columns: COLUMNS},
      {type: 'text', id: 'footer', text: '{{@qualified}} of {{@total}} markets match', span: 'full'},
    ]},
  },
  {
    ...studio, title: 'Compare', theme: 'blue',
    description: 'Compare price performance and observed market activity in one view.',
    meta: {tags: ['comparison']},
    sources: [{id: 'source', type: 'data.collection', config: {source: 'curated'}}],
    inputs: [{id: 'view', label: 'Detail', kind: 'choice', initial: 'returns', options: [{value: 'returns', label: 'Returns and volume'}, {value: 'turnover', label: 'Turnover (volume ÷ market cap)'}]}],
    graph: [
      {id: 'turnover', type: 'liquidity_ratio', inputs: {rows: 'source'}, config: {numerator: 'volume', denominator: 'marketCap', as: 'turnover'}},
      {id: 'medianTurnover', type: 'aggregate', inputs: {rows: 'turnover'}, config: {fn: 'median', field: 'turnover'}},
    ],
    ui: {type: 'grid', id: 'root', columns: 2, children: [
      {type: 'select', id: 'viewSelect', var: 'view', span: 'full'},
      {type: 'bar', id: 'w1', title: 'Relative 24h returns', rows: 'source', value: 'change', label: 'name', visibleWhen: '$view == "returns"'},
      {type: 'bar', id: 'w2', title: 'Trading volume', rows: 'source', value: 'volume', label: 'name', visibleWhen: '$view == "returns"'},
      {type: 'metric', id: 'w4', title: 'Median turnover', value: 'medianTurnover', caption: '24h volume ÷ market cap', visibleWhen: '$view == "turnover"'},
      {type: 'bar', id: 'w5', title: 'Turnover', rows: 'turnover', value: 'turnover', label: 'name', visibleWhen: '$view == "turnover"'},
      {type: 'table', id: 'w3', title: 'Comparable assets', rows: 'source', columns: COLUMNS},
    ]},
  },
  {
    ...studio, title: 'Liquidity Radar', theme: 'violet',
    description: 'Screen Solana pools by liquidity and turnover, with a threshold you control.',
    meta: {tags: ['pools', 'turnover']},
    sources: [{id: 'pools', type: 'data.pools', config: {source: 'curated'}}],
    inputs: [{id: 'minLiquidity', label: 'Minimum liquidity (USD)', kind: 'number', unit: 'USD', initial: 100000, min: 0, max: 10000000, step: 10000}],
    graph: [
      {id: 'liquid', type: 'filter', inputs: {rows: 'pools'}, config: {where: 'liquidity >= $minLiquidity'}},
      {id: 'withTurnover', type: 'map', inputs: {rows: 'liquid'}, config: {as: 'turnover', label: 'Volume / liquidity', expr: 'round(ratio(volume, liquidity), 2)', type: 'quantity'}},
      {id: 'ranked', type: 'sort', inputs: {rows: 'withTurnover'}, config: {by: 'turnover', dir: 'desc'}},
      {id: 'count', type: 'aggregate', inputs: {rows: 'ranked'}, config: {fn: 'count', field: 'id'}},
      {id: 'medianTurnover', type: 'aggregate', inputs: {rows: 'ranked'}, config: {fn: 'median', field: 'turnover'}},
      {id: 'total', type: 'aggregate', inputs: {rows: 'pools'}, config: {fn: 'count', field: 'id'}},
    ],
    ui: {type: 'grid', id: 'root', columns: 2, children: [
      {type: 'number_input', id: 'minInput', var: 'minLiquidity', span: 'full'},
      {type: 'metric', id: 'qualified', title: 'Qualified pools', value: 'count', caption: 'markets counted'},
      {type: 'metric', id: 'turnover', title: 'Median turnover', value: 'medianTurnover', caption: 'median · 24h volume ÷ liquidity'},
      {type: 'text', id: 'none', title: 'No pools qualify', text: 'Lower the minimum liquidity to see more pools.', visibleWhen: '@count == 0', span: 'full'},
      {type: 'scatter', id: 'map', title: 'Liquidity vs 24h change', rows: 'ranked', x: 'liquidity', y: 'change', label: 'name'},
      {type: 'table', id: 'table', title: 'Ranked by turnover', rows: 'ranked', columns: ['name', 'liquidity', 'volume', 'turnover', 'change']},
      {type: 'text', id: 'footer', text: '{{@count}} of {{@total}} markets match', span: 'full'},
    ]},
  },
  {
    ...studio, title: 'Trend Lab', theme: 'blue',
    description: 'Price history, moving averages, realized volatility, drawdown and OHLC candles for the coin and window you pick.',
    meta: {tags: ['history', 'volatility']},
    inputs: [
      {id: 'asset', label: 'Asset', kind: 'asset', initial: 'bitcoin', options: [{value: 'bitcoin', label: 'Bitcoin'}, {value: 'ethereum', label: 'Ethereum'}, {value: 'solana', label: 'Solana'}]},
      {id: 'days', label: 'Window', kind: 'timeframe', initial: '30', options: [{value: '7', label: '7 days'}, {value: '30', label: '30 days'}, {value: '90', label: '90 days'}]},
      {id: 'volLimit', label: 'Volatility alert above (%)', kind: 'number', unit: '%', initial: 60, min: 10, max: 200, step: 5},
    ],
    sources: [
      {id: 'history', type: 'data.history', config: {asset: '$asset', days: '$days'}},
      {id: 'candles', type: 'data.history', config: {asset: '$asset', days: '$days', candles: true}},
    ],
    graph: [
      {id: 'ma', type: 'moving_average', inputs: {series: 'history.price'}, config: {window: 7, method: 'sma'}},
      {id: 'change', type: 'pct_change', inputs: {series: 'history.price'}},
      {id: 'vol', type: 'volatility', inputs: {series: 'history.price'}},
      {id: 'dd', type: 'drawdown', inputs: {series: 'history.price'}},
      {id: 'volLimitValue', type: 'variable', config: {var: 'volLimit', unit: '%'}},
      {id: 'volHigh', type: 'threshold', inputs: {value: 'vol.value', threshold: 'volLimitValue'}, config: {direction: 'above'}},
    ],
    ui: {type: 'grid', id: 'root', columns: 3, children: [
      {type: 'select', id: 'assetSelect', var: 'asset'},
      {type: 'select', id: 'daysSelect', var: 'days'},
      {type: 'slider', id: 'volSlider', var: 'volLimit'},
      {type: 'metric', id: 'changeCard', title: 'Change over window', value: 'change'},
      {type: 'metric', id: 'volCard', title: 'Realized volatility (annualized)', value: 'vol.value', caption: 'log returns, 365-day year'},
      {type: 'metric', id: 'ddCard', title: 'Maximum drawdown', value: 'dd.max'},
      {type: 'indicator', id: 'volAlert', title: 'Volatility alert', condition: 'volHigh', on: 'Above your limit', off: 'Within your limit', tone: 'bad', span: 'full'},
      {type: 'tabs', id: 'charts', tabs: [
        {label: 'Price', children: [{type: 'line', id: 'priceChart', title: 'Price and 7-observation average', series: ['history.price', 'ma'], labels: 'Price, 7-point SMA'}]},
        {label: 'Candles', children: [{type: 'candles', id: 'candleChart', title: 'OHLC candles', data: 'candles'}]},
        {label: 'Drawdown', children: [{type: 'area', id: 'ddChart', title: 'Drawdown from running peak', series: ['dd.series'], labels: 'Drawdown'}]},
      ]},
    ]},
  },
  {
    ...studio, title: 'Portfolio Check', theme: 'mint',
    description: 'Value a set of holdings at current prices, see each position\'s weight and the weighted 24h return.',
    meta: {tags: ['portfolio']},
    inputs: [{id: 'minWeight', label: 'Highlight positions above (% of portfolio)', kind: 'number', unit: '%', initial: 10, min: 0, max: 100, step: 1}],
    sources: [
      {id: 'holdings', type: 'data.static', config: {fields: [{name: 'id', label: 'Coin', type: 'text'}, {name: 'quantity', label: 'Quantity', type: 'quantity'}],
        rows: [{id: 'bitcoin', quantity: 0.25}, {id: 'ethereum', quantity: 4}, {id: 'solana', quantity: 120}, {id: 'dogwifcoin', quantity: 3000}]}},
      {id: 'prices', type: 'data.collection', config: {source: 'coingecko', ids: 'bitcoin,ethereum,solana,dogwifcoin', count: 10}},
    ],
    graph: [
      {id: 'portfolio', type: 'portfolio_value', inputs: {holdings: 'holdings', prices: 'prices'}, config: {quantity: 'quantity'}},
      {id: 'withReturns', type: 'join', inputs: {left: 'portfolio.positions', right: 'prices'}, config: {leftKey: 'id', rightKey: 'id', fields: ['change_24h'], prefix: 'px_', how: 'left'}},
      {id: 'dayReturn', type: 'weighted_return', inputs: {rows: 'withReturns'}, config: {returnField: 'px_change_24h', weightField: 'value'}},
      {id: 'large', type: 'filter', inputs: {rows: 'withReturns'}, config: {where: 'weight >= $minWeight'}},
    ],
    ui: {type: 'grid', id: 'root', columns: 3, children: [
      {type: 'metric', id: 'total', title: 'Portfolio value', value: 'portfolio.total'},
      {type: 'metric', id: 'ret', title: 'Weighted 24h return', value: 'dayReturn'},
      {type: 'metric', id: 'missing', title: 'Positions without a price', value: 'portfolio.missing'},
      {type: 'slider', id: 'weightSlider', var: 'minWeight', span: 'full'},
      {type: 'bar', id: 'weights', title: 'Largest positions by weight', rows: 'large', value: 'weight', label: 'id'},
      {type: 'table', id: 'positions', title: 'Positions', rows: 'withReturns', columns: ['id', 'quantity', 'price', 'value', 'weight', 'px_change_24h']},
    ]},
  },
];


const radar: Template = {
  key: 'radar', tier: 'stretch', spec: converted[3]!,
  guide: {
    sources: ['Curated Solana pools snapshot (synthetic scenarios in demo mode).'],
    graph: 'pools → liquidity filter → turnover field → median and ranking → scatter and table.',
    calculations: ['Turnover = 24h volume ÷ liquidity, rounded to 2 decimals.', 'Median turnover over qualifying pools.'],
    controls: ['Minimum liquidity'],
    customize: ['Change the filter formula or the ranking field.'],
    limitations: ['Curated six-pool universe; switch the source to trending pools for live data.'],
  },
};
const trendLab: Template = {
  key: 'trend-lab', tier: 'stretch', spec: converted[4]!,
  guide: {
    sources: ['CoinGecko /coins/{id}/market_chart and /coins/{id}/ohlc for the chosen asset and window.'],
    graph: 'history → moving average, change, volatility, drawdown; volatility → threshold against your limit.',
    calculations: ['7-observation simple moving average.', 'Annualized realized volatility of log returns (365-day year).', 'Drawdown from the running peak.'],
    controls: ['Asset', 'Window', 'Volatility alert limit'],
    customize: ['Change the moving-average window or add an EMA.'],
    limitations: ['OHLC candles have no volume; history depth depends on the CoinGecko plan.'],
  },
};
const portfolio: Template = {
  key: 'portfolio', tier: 'stretch',
  spec: {
    ...studio, title: 'Portfolio', theme: 'mint',
    description: 'Read-only portfolio exposure: value holdings at current prices, see exposure by asset and sector, the stablecoin share and the weighted 24h return.',
    meta: {tags: ['portfolio', 'exposure']},
    inputs: [{id: 'minWeight', label: 'Highlight positions above (% of portfolio)', kind: 'number', unit: '%', initial: 10, min: 0, max: 100, step: 1}],
    sources: [
      {id: 'holdings', type: 'data.static', config: {fields: [{name: 'id', label: 'Coin', type: 'text'}, {name: 'quantity', label: 'Quantity', type: 'quantity'}, {name: 'sector', label: 'Sector', type: 'text'}],
        rows: [{id: 'bitcoin', quantity: 0.25, sector: 'Layer 1'}, {id: 'ethereum', quantity: 4, sector: 'Layer 1'}, {id: 'solana', quantity: 120, sector: 'Layer 1'}, {id: 'dogwifcoin', quantity: 3000, sector: 'Meme'}, {id: 'usd-coin', quantity: 5000, sector: 'Stablecoin'}]}},
      {id: 'prices', type: 'data.collection', config: {source: 'coingecko', ids: 'bitcoin,ethereum,solana,dogwifcoin,usd-coin', count: 10}},
    ],
    graph: [
      {id: 'portfolio', type: 'portfolio_value', inputs: {holdings: 'holdings', prices: 'prices'}, config: {quantity: 'quantity'}},
      {id: 'withReturns', type: 'join', inputs: {left: 'portfolio.positions', right: 'prices'}, config: {leftKey: 'id', rightKey: 'id', fields: ['change_24h'], prefix: 'px_', how: 'left'}},
      {id: 'withSector', type: 'join', inputs: {left: 'withReturns', right: 'holdings'}, config: {leftKey: 'id', rightKey: 'id', fields: ['sector'], prefix: 'h_', how: 'left'}},
      {id: 'dayReturn', type: 'weighted_return', inputs: {rows: 'withSector'}, config: {returnField: 'px_change_24h', weightField: 'value'}},
      {id: 'bySector', type: 'group', inputs: {rows: 'withSector'}, config: {by: 'h_sector', fn: 'sum', field: 'weight'}},
      {id: 'stable', type: 'filter', inputs: {rows: 'withSector'}, config: {where: 'h_sector == "Stablecoin"'}},
      {id: 'stableShare', type: 'aggregate', inputs: {rows: 'stable'}, config: {fn: 'sum', field: 'weight'}},
      {id: 'large', type: 'filter_compare', inputs: {rows: 'withSector', threshold: '$minWeight'}, config: {field: 'weight', op: '>='}},
    ],
    ui: {type: 'grid', id: 'root', columns: 4, children: [
      {type: 'metric', id: 'total', title: 'Portfolio value', value: 'portfolio.total'},
      {type: 'metric', id: 'ret', title: 'Weighted 24h return', value: 'dayReturn'},
      {type: 'metric', id: 'stableCard', title: 'Stablecoin share', value: 'stableShare'},
      {type: 'metric', id: 'missing', title: 'Positions without a price', value: 'portfolio.missing', caption: 'excluded, never valued at zero'},
      {type: 'bar', id: 'sectors', title: 'Exposure by sector (% of portfolio)', rows: 'bySector', value: 'value', label: 'h_sector', span: 'half'},
      {type: 'bar', id: 'weights', title: 'Positions above your highlight level', rows: 'large', value: 'weight', label: 'id', span: 'half'},
      {type: 'slider', id: 'weightSlider', var: 'minWeight', span: 'full'},
      {type: 'table', id: 'positions', title: 'Positions', rows: 'withSector', sortable: true, linkField: 'id', linkTo: 'coingecko-coin', span: 'full', columns: ['id', 'h_sector', 'quantity', 'price', 'value', 'weight', 'px_change_24h']},
    ]},
  },
  guide: {
    sources: ['Holdings: a static table (coin id, quantity, sector) the creator edits.', 'Prices: CoinGecko /coins/markets for the held ids.'],
    graph: 'holdings + prices → positions (value, weight) → 24h returns and sectors joined → weighted return, sector exposure, stablecoin share.',
    calculations: ['Value = quantity × price; weight = value ÷ total of priced positions.', 'Weighted 24h return = Σ weight × 24h change ÷ Σ weight.'],
    controls: ['Highlight level for large positions', 'Sortable positions table'],
    customize: ['Edit the holdings rows and sectors.', 'Group by another field you add to the holdings.'],
    limitations: ['Read-only: holdings are typed in; no wallet balances are read and nothing is traded.', 'Positions without a price are excluded and counted.'],
  },
};

/** The template registry in URL order. */
export const templates: Template[] = [...releaseTemplates, radar, trendLab, portfolio, ...secondaryTemplates, ...stretchTemplates];
/** Each template's specification with its "How this app works" section. */
export const originals: SpecV3Input[] = templates.map(withGuide);
