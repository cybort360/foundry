// Operational metrics in the Prometheus text format (version 0.0.4). Counters live in this process;
// scrape every instance. Exposed at /api/metrics only when METRICS_TOKEN is set, behind that token.
import type {ProviderHealth} from './market/ingestion.ts';

const BUCKETS_MS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];

export function createMetrics(now: () => number = Date.now) {
  const started = now();
  const requests = new Map<string, number>();
  const latency = {buckets: BUCKETS_MS.map(() => 0), sum: 0, count: 0};
  return {
    /** Records one finished HTTP request. `kind` is "api" or "static", never the raw path (bounded labels). */
    request(kind: 'api' | 'static', method: string, status: number, ms: number) {
      const key = `${kind}|${/^(GET|HEAD|POST|PATCH|DELETE)$/.test(method) ? method : 'OTHER'}|${Math.floor(status / 100)}xx`;
      requests.set(key, (requests.get(key) ?? 0) + 1);
      latency.count++; latency.sum += ms;
      BUCKETS_MS.forEach((b, i) => { if (ms <= b) latency.buckets[i]!++; });
    },
    render(p: {provider: ProviderHealth; storageHealthy: boolean; version: string}): string {
      const out: string[] = [];
      const metric = (name: string, type: 'counter' | 'gauge' | 'histogram', help: string, lines: string[]) => { out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...lines); };
      const num = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? 'NaN' : String(x));
      metric('foundry_info', 'gauge', 'Build information.', [`foundry_info{version="${p.version.replace(/"/g, '')}"} 1`]);
      metric('foundry_uptime_seconds', 'gauge', 'Seconds since this process started.', [`foundry_uptime_seconds ${Math.round((now() - started) / 1000)}`]);
      const mem = process.memoryUsage();
      metric('foundry_memory_bytes', 'gauge', 'Process memory.', [`foundry_memory_bytes{kind="rss"} ${mem.rss}`, `foundry_memory_bytes{kind="heap_used"} ${mem.heapUsed}`]);
      metric('foundry_storage_healthy', 'gauge', '1 when the database answered the last health check.', [`foundry_storage_healthy ${p.storageHealthy ? 1 : 0}`]);
      metric('foundry_http_requests_total', 'counter', 'HTTP requests by kind, method and status class.',
        [...requests].map(([k, v]) => { const [kind, method, cls] = k.split('|'); return `foundry_http_requests_total{kind="${kind}",method="${method}",status="${cls}"} ${v}`; }));
      metric('foundry_http_request_duration_ms', 'histogram', 'HTTP request duration in milliseconds.', [
        ...BUCKETS_MS.map((b, i) => `foundry_http_request_duration_ms_bucket{le="${b}"} ${latency.buckets[i]}`),
        `foundry_http_request_duration_ms_bucket{le="+Inf"} ${latency.count}`, `foundry_http_request_duration_ms_sum ${Math.round(latency.sum)}`, `foundry_http_request_duration_ms_count ${latency.count}`]);
      const s = p.provider.stats;
      const status = ['healthy', 'degraded', 'down', 'unconfigured'];
      metric('foundry_provider_status', 'gauge', 'CoinGecko provider status (1 for the current one).', status.map(x => `foundry_provider_status{provider="coingecko",status="${x}"} ${p.provider.status === x ? 1 : 0}`));
      metric('foundry_provider_cooldown_seconds', 'gauge', 'Seconds until the provider is retried after invalid credentials or rate limiting.', [`foundry_provider_cooldown_seconds{provider="coingecko"} ${p.provider.cooldownSeconds}`]);
      const counters: [string, number][] = [['upstream_calls', s.upstreamCalls], ['cache_hits', s.cacheHits], ['deduplicated', s.deduplicated], ['stale_served', s.staleServed],
        ['failures', s.failures], ['rate_limited', s.rateLimited], ['credit_rejections', s.creditRejections], ['batched_requests', s.batchedRequests]];
      metric('foundry_provider_events_total', 'counter', 'CoinGecko ingestion events since start (upstream calls, cache hits, de-duplicated requests, failures, ...).',
        counters.map(([k, v]) => `foundry_provider_events_total{provider="coingecko",event="${k}"} ${v}`));
      metric('foundry_provider_credits_used', 'gauge', 'CoinGecko credits used in the current UTC period (shared across instances when stored in PostgreSQL).',
        [`foundry_provider_credits_used{provider="coingecko",period="day"} ${num(s.credits.today)}`, `foundry_provider_credits_used{provider="coingecko",period="month"} ${num(s.credits.month)}`]);
      metric('foundry_provider_credits_budget', 'gauge', 'Configured CoinGecko credit budget (NaN = no FOUNDRY cap).',
        [`foundry_provider_credits_budget{provider="coingecko",period="day"} ${num(s.credits.dailyBudget)}`, `foundry_provider_credits_budget{provider="coingecko",period="month"} ${num(s.credits.monthlyBudget)}`]);
      metric('foundry_provider_requests_last_minute', 'gauge', 'Upstream requests in the last minute, and the per-minute ceiling.',
        [`foundry_provider_requests_last_minute{provider="coingecko"} ${s.rate.lastMinute}`, `foundry_provider_requests_per_minute_limit{provider="coingecko"} ${s.rate.perMinute}`]);
      metric('foundry_provider_cache_entries', 'gauge', 'Entries in the shared CoinGecko response cache.', [`foundry_provider_cache_entries{provider="coingecko"} ${s.cache.entries}`]);
      return out.join('\n') + '\n';
    },
  };
}
