// Field schemas of the provider datasets FOUNDRY uses. Isomorphic: the server catalog normalizes
// payloads into exactly these fields, and the app compiler type-checks graphs against them before
// any data is loaded. Single source of truth for both.
import type {FieldSpec, FieldType, NumericScalarType} from './values.ts';

export interface SeriesKey { readonly name: string; readonly label: string; readonly valueType: NumericScalarType; readonly description: string }

export const field = (name: string, label: string, type: FieldType, description: string, unit = ''): FieldSpec =>
  ({name, label, type, unit: type === 'money' ? 'USD' : type === 'percentage' ? '%' : type === 'ratio' ? '×' : unit, description});

const f = field;

export const CHANGE_WINDOWS = ['1h', '24h', '7d', '14d', '30d', '200d', '1y'] as const;

export const COIN_FIELDS: FieldSpec[] = [
  f('id', 'Coin id', 'text', 'CoinGecko coin id'),
  f('name', 'Name', 'text', 'Coin name'),
  f('symbol', 'Symbol', 'text', 'Ticker symbol (upper-cased)'),
  f('price', 'Price', 'money', 'current_price in USD'),
  f('market_cap', 'Market cap', 'money', 'market_cap in USD'),
  f('market_cap_rank', 'Market cap rank', 'quantity', 'market_cap_rank', 'rank'),
  f('fdv', 'Fully diluted valuation', 'money', 'fully_diluted_valuation in USD'),
  f('volume_24h', '24h volume', 'money', 'total_volume: trading volume over the last 24 h in USD'),
  f('high_24h', '24h high', 'money', 'high_24h'),
  f('low_24h', '24h low', 'money', 'low_24h'),
  ...CHANGE_WINDOWS.map(w => f(`change_${w}`, `${w} price change`, 'percentage', `price_change_percentage_${w}_in_currency`)),
  f('market_cap_change_24h', '24h market cap change', 'percentage', 'market_cap_change_percentage_24h'),
  f('circulating_supply', 'Circulating supply', 'quantity', 'circulating_supply', 'tokens'),
  f('total_supply', 'Total supply', 'quantity', 'total_supply', 'tokens'),
  f('max_supply', 'Max supply', 'quantity', 'max_supply; unavailable when uncapped', 'tokens'),
  f('ath', 'All-time high', 'money', 'ath'),
  f('ath_change', 'Change from all-time high', 'percentage', 'ath_change_percentage'),
  f('high_low_range_24h', '24h high-low range (proxy)', 'percentage', '(high_24h − low_24h) ÷ price × 100. A one-day range proxy, not realized volatility.'),
  f('last_updated', 'Provider last updated', 'timestamp', 'last_updated'),
];

export const POOL_FIELDS: FieldSpec[] = [
  f('id', 'Pool address', 'text', 'On-chain pool address'),
  f('name', 'Pool', 'text', 'Pool name (base / quote)'),
  f('price', 'Base token price', 'money', 'base_token_price_usd'),
  f('liquidity', 'Liquidity', 'money', 'reserve_in_usd: total value of the pool reserves'),
  f('volume_24h', '24h volume', 'money', 'volume_usd.h24'),
  f('volume_1h', '1h volume', 'money', 'volume_usd.h1'),
  f('change_24h', '24h price change', 'percentage', 'price_change_percentage.h24 (base token)'),
  f('change_1h', '1h price change', 'percentage', 'price_change_percentage.h1 (base token)'),
  f('fdv', 'Fully diluted valuation', 'money', 'fdv_usd'),
  f('market_cap', 'Market cap', 'money', 'market_cap_usd; often unavailable for on-chain tokens'),
  f('buys_24h', '24h buys', 'quantity', 'transactions.h24.buys', 'transactions'),
  f('sells_24h', '24h sells', 'quantity', 'transactions.h24.sells', 'transactions'),
  f('buyers_24h', '24h unique buyers', 'quantity', 'transactions.h24.buyers', 'wallets'),
  f('created_at', 'Pool created', 'timestamp', 'pool_created_at'),
  f('age_hours', 'Pool age (hours)', 'quantity', 'Hours from pool_created_at to the time the data was retrieved (not to now)'),
  f('base_token', 'Base token address', 'text', 'relationships.base_token: the mint address of the base token'),
];

export const CHART_KEYS: SeriesKey[] = [
  {name: 'price', label: 'Price', valueType: 'money', description: 'prices'},
  {name: 'market_cap', label: 'Market cap', valueType: 'money', description: 'market_caps'},
  {name: 'volume', label: 'Volume', valueType: 'money', description: 'total_volumes: 24 h rolling volume at each timestamp'},
];

export const CATEGORY_FIELDS: FieldSpec[] = [
  f('id', 'Category id', 'text', 'id (use as the Category parameter of Coin markets)'), f('name', 'Category', 'text', 'name'),
  f('market_cap', 'Market cap', 'money', 'market_cap: total of member coins'), f('market_cap_change_24h', '24h market cap change', 'percentage', 'market_cap_change_24h (percent)'),
  f('volume_24h', '24h volume', 'money', 'volume_24h'), f('top_coins', 'Top coins', 'text', 'top_3_coins_id'), f('updated_at', 'Provider last updated', 'timestamp', 'updated_at'),
];

export const RWA_FIELDS: FieldSpec[] = [
  f('id', 'RWA id', 'text', 'id'), f('name', 'Name', 'text', 'name'), f('symbol', 'Symbol', 'text', 'symbol'), f('asset_type', 'Asset type', 'text', 'asset_type: stock, commodity or etf'),
  f('price', 'Price', 'money', 'tokenized_market_data.current_price (USD)'), f('market_cap', 'Tokenized market cap', 'money', 'tokenized_market_data.market_cap'),
  f('volume_24h', '24h volume', 'money', 'tokenized_market_data.total_volume'),
  ...(['24h', '7d', '30d', '1y'] as const).map(w => f(`change_${w}`, `${w} price change`, 'percentage', `price_change_percentage_${w}_in_currency`)),
  f('last_updated', 'Provider last updated', 'timestamp', 'tokenized_market_data.last_updated'),
];

// ── Solana on-chain (read from Solana JSON-RPC, not CoinGecko) ─────────────
export const SOLANA_TOKEN_FIELDS: FieldSpec[] = [
  f('id', 'Mint address', 'text', 'SPL token mint address'),
  f('symbol', 'Symbol', 'text', 'Symbol from FOUNDRY\'s known-mint list; empty for other mints (on-chain mints carry no symbol)'),
  f('name', 'Name', 'text', 'Name from FOUNDRY\'s known-mint list'),
  f('supply', 'Supply', 'quantity', 'Mint supply in whole tokens (raw supply ÷ 10^decimals)', 'tokens'),
  f('decimals', 'Decimals', 'quantity', 'Mint decimals'),
  f('mint_authority', 'Mint authority', 'text', 'Address that can mint more tokens; empty when minting is disabled'),
  f('freeze_authority', 'Freeze authority', 'text', 'Address that can freeze token accounts; empty when none'),
  f('program', 'Token program', 'text', 'Owning program: SPL Token or Token-2022'),
  f('verified', 'Verified mint', 'boolean', 'True when the account exists on chain, is owned by the Token or Token-2022 program and is an initialized mint'),
  f('coingecko_id', 'CoinGecko id', 'text', 'Matching CoinGecko coin id when FOUNDRY knows it'),
];
export const SOLANA_HOLDER_FIELDS: FieldSpec[] = [
  f('id', 'Token account', 'text', 'Token account address (holders are token accounts, not wallets)'),
  f('rank', 'Rank', 'quantity', 'Position by balance', 'rank'),
  f('amount', 'Balance', 'quantity', 'Balance in whole tokens', 'tokens'),
  f('share', 'Share of supply', 'percentage', 'Balance ÷ mint supply × 100'),
];
export const SOLANA_ACCOUNT_FIELDS: FieldSpec[] = [
  f('id', 'Address', 'text', 'Account address'),
  f('exists', 'Exists', 'boolean', 'False when the address has no account on chain'),
  f('sol', 'SOL balance', 'quantity', 'Lamports ÷ 10^9', 'SOL'),
  f('owner', 'Owner program', 'text', 'Program that owns the account'),
  f('owner_label', 'Owner', 'text', 'Known name of the owner program'),
  f('executable', 'Executable', 'boolean', 'True for program accounts'),
  f('space', 'Data size', 'quantity', 'Account data length in bytes', 'bytes'),
];
export const SOLANA_SIGNATURE_FIELDS: FieldSpec[] = [
  f('id', 'Signature', 'text', 'Transaction signature'),
  f('slot', 'Slot', 'quantity', 'Slot that included the transaction', 'slot'),
  f('block_time', 'Block time', 'timestamp', 'Estimated production time of the block'),
  f('status', 'Status', 'text', '"ok" or "failed"'),
  f('memo', 'Memo', 'text', 'Memo text, if the transaction carried one'),
];
export const SOLANA_WALLET_FIELDS: FieldSpec[] = [
  f('id', 'Mint', 'text', 'Token mint address, or "native" for SOL'),
  f('symbol', 'Symbol', 'text', 'SOL, or the symbol from FOUNDRY\'s known-mint list'),
  f('amount', 'Balance', 'quantity', 'Balance in whole tokens', 'tokens'),
  f('decimals', 'Decimals', 'quantity', 'Token decimals'),
  f('token_account', 'Token account', 'text', 'The token account holding the balance (empty for SOL)'),
];
