// Process entry: load and validate configuration, open storage, start HTTP, shut down cleanly.
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ConfigError, loadConfig, readDotEnv} from './config.ts';
import {createLogger} from './logger.ts';
import {createStore} from './persistence/index.ts';
import {makeGateway} from './providers/gateway.ts';
import {makeSolanaRpc} from './providers/solana-rpc.ts';
import {createIngestor} from './market/ingestion.ts';
import {createPriceStream} from './market/stream.ts';
import {createMarketService} from './market/service.ts';
import {createApp, VERSION} from './app.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
readDotEnv(path.join(root, '.env'));

let config;
try { config = loadConfig(process.env, root); }
catch (e) {
  if (e instanceof ConfigError) { process.stderr.write(`FOUNDRY cannot start. ${e.message}\nSee docs/ENVIRONMENT.md.\n`); process.exit(1); }
  throw e;
}

const logger = createLogger(config.logLevel, {service: 'foundry'});
const store = await createStore(config.storage);
try { await store.init(); }
catch (e) { logger.error('storage initialization failed', {error: e, driver: config.storage.driver}); process.exit(1); }

const {coingecko: cg} = config;
// One ingestor for the whole process: every CoinGecko request shares its cache, limits and budget.
const ingestor = createIngestor({key: cg.apiKey, tier: cg.tier, rateLimitPerMinute: cg.budgetPerMinute, creditBudget: cg.creditBudget,
  cache: {maxEntries: cg.cacheMaxEntries, maxBytes: cg.cacheMaxBytes}, timeoutMs: cg.timeoutMs, logger: logger.child({component: 'ingestion'}),
  creditStore: async (delta, day, month) => { const t = await store.addProviderCredits('coingecko', [day, month], delta, new Date().toISOString()); return {day: t[day] ?? 0, month: t[month] ?? 0}; }});
// Credit spend is durable and shared: start from the recorded totals, then write through every few seconds.
if (!(await ingestor.syncCredits())) logger.warn('could not read recorded CoinGecko credit usage; counting from zero until storage answers');
const creditSync = setInterval(() => { void ingestor.syncCredits().then(ok => { if (!ok) logger.warn('credit usage sync failed; will retry'); }); }, 5_000);
creditSync.unref();
const stream = createPriceStream({key: cg.apiKey, tier: cg.tier, enabled: cg.websocket, chargeCredits: c => ingestor.chargeCredits(c), logger: logger.child({component: 'stream'})});
const gateway = makeGateway({ingestor, ttl: cg.cacheTtlMs});
const rpc = makeSolanaRpc(config.solana.rpcUrl, {network: 'mainnet'});
const market = createMarketService({ingestor, stream, rpc});
const app = createApp({config, store, gateway, market, rpc, logger, root});
const server = http.createServer((req, res) => { void app.handle(req, res); });
server.headersTimeout = 15_000;
server.requestTimeout = 30_000;

server.listen(config.port, config.host, () => {
  // First line on stdout signals readiness (relied on by tests and process managers).
  logger.info(`FOUNDRY ready at http://${config.host}:${config.port}`, {version: VERSION, env: config.env, storage: store.driver, liveData: gateway.configured, coingeckoTier: cg.tier, streaming: stream.status().enabled, anonymousPublish: config.auth.allowAnonymousPublish});
});

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  logger.info('shutting down', {signal});
  const force = setTimeout(() => process.exit(1), 5_000);
  force.unref();
  stream.close();
  clearInterval(creditSync);
  await ingestor.syncCredits().catch(() => false);
  server.close();
  server.closeIdleConnections();
  await store.close().catch(e => logger.error('storage close failed', {error: e}));
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
