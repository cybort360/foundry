// Optional CoinGecko WebSocket price stream (channel CGSimplePrice, "C1").
// Docs (read 2026-12-10): https://docs.coingecko.com/websocket/index and /websocket/cgsimpleprice
//   - Paid plans (Basic and above), currently in beta and outside CoinGecko's SLA.
//   - wss://stream.coingecko.com/v1, key via the `x_cg_pro_api_key` query parameter.
//   - Subscribe: {"command":"subscribe","identifier":"{\"channel\":\"CGSimplePrice\"}"}
//   - Choose coins: {"command":"message","identifier":…,"data":"{\"coin_id\":[…],\"vs_currencies\":[\"usd\"],\"action\":\"set_tokens\"}"}
//   - Updates: {c:"C1", i:coin_id, vs, p:price, pp:24h change %, m:market cap, v:24h volume, t:unix seconds}
//   - 0.1 credit per message; at most 100 subscriptions per channel per socket.
// One server-side socket serves every application: apps read the latest quotes from memory and
// never open provider connections themselves. Credits are charged against the shared budget.
import type {Logger} from '../logger.ts';
import {satisfies, type Tier} from './plans.ts';

export interface Quote { id: string; price: number | null; change24h: number | null; marketCap: number | null; volume24h: number | null; observedAt: string | null; receivedAt: string }

/** Minimal WebSocket surface (the WHATWG WebSocket in Node ≥ 22 satisfies it). */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (ev: {data?: unknown}) => void): void;
}
export type SocketFactory = (url: string) => SocketLike;

export interface StreamStatus { enabled: boolean; state: 'disabled' | 'connecting' | 'subscribed' | 'reconnecting' | 'paused'; reason: string | null; tracked: number; quotes: number; messages: number; reconnects: number; lastMessageAt: string | null }

export interface PriceStream {
  /** Adds coins to the subscription (bounded); returns the ids actually tracked. */
  track(ids: string[]): string[];
  quote(id: string): Quote | null;
  status(): StreamStatus;
  close(): void;
}

export const STREAM_URL = 'wss://stream.coingecko.com/v1';
const IDENTIFIER = JSON.stringify({channel: 'CGSimplePrice'});
const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x) ? x : null;

export function createPriceStream({key, tier, enabled, socketFactory, now = Date.now, chargeCredits, logger, maxCoins = 100, reconnect = {baseMs: 2_000, maxMs: 120_000}}: {
  key: string; tier: Tier; enabled: boolean; socketFactory?: SocketFactory; now?: () => number; chargeCredits: (credits: number) => boolean;
  logger?: Pick<Logger, 'info' | 'warn'>; maxCoins?: number; reconnect?: {baseMs: number; maxMs: number};
}): PriceStream {
  const tracked = new Set<string>();
  const quotes = new Map<string, Quote>();
  const st: StreamStatus = {enabled: false, state: 'disabled', reason: null, tracked: 0, quotes: 0, messages: 0, reconnects: 0, lastMessageAt: null};
  let socket: SocketLike | null = null, subscribed = false, attempts = 0, timer: ReturnType<typeof setTimeout> | null = null, closed = false;

  const usable = enabled && !!key && satisfies(tier, 'basic');
  if (!enabled) st.reason = 'CG_WEBSOCKET is off';
  else if (!key) st.reason = 'No API key configured';
  else if (!satisfies(tier, 'basic')) st.reason = 'WebSocket streaming needs a paid CoinGecko plan (Basic or above)';
  st.enabled = usable;
  const factory: SocketFactory = socketFactory ?? (url => new WebSocket(url) as unknown as SocketLike);

  const send = (msg: unknown) => { if (socket && socket.readyState === 1) socket.send(JSON.stringify(msg)); };
  const setTokens = (ids: string[]) => { if (subscribed && ids.length) send({command: 'message', identifier: IDENTIFIER, data: JSON.stringify({coin_id: ids, vs_currencies: ['usd'], action: 'set_tokens'})}); };

  function connect() {
    if (closed || !usable || st.state === 'paused') return;
    st.state = attempts ? 'reconnecting' : 'connecting';
    subscribed = false;
    // The key is only ever placed in this URL, which is never logged.
    const s = factory(`${STREAM_URL}?x_cg_pro_api_key=${encodeURIComponent(key)}`);
    socket = s;
    s.addEventListener('open', () => send({command: 'subscribe', identifier: IDENTIFIER}));
    s.addEventListener('message', ev => {
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(String(ev.data)) as Record<string, unknown>; } catch { return; }
      if (msg.type === 'confirm_subscription') { subscribed = true; attempts = 0; st.state = 'subscribed'; setTokens([...tracked]); return; }
      if (msg.c !== 'C1' || typeof msg.i !== 'string') return;
      st.messages++;
      if (!chargeCredits(0.1)) { st.state = 'paused'; st.reason = 'Credit budget exhausted; streaming paused'; logger?.warn('price stream paused: credit budget exhausted'); s.close(); return; }
      const t = num(msg.t);
      quotes.set(msg.i, {id: msg.i, price: num(msg.p), change24h: num(msg.pp), marketCap: num(msg.m), volume24h: num(msg.v), observedAt: t === null ? null : new Date(t * 1000).toISOString(), receivedAt: new Date(now()).toISOString()});
      st.lastMessageAt = new Date(now()).toISOString();
    });
    const retry = () => {
      if (socket !== s) return;
      socket = null; subscribed = false;
      if (closed || st.state === 'paused') return;
      st.state = 'reconnecting'; st.reconnects++;
      const wait = Math.min(reconnect.maxMs, reconnect.baseMs * 2 ** attempts++);
      logger?.warn('price stream disconnected; reconnecting', {inMs: wait});
      timer = setTimeout(connect, wait);
      (timer as {unref?: () => void}).unref?.();
    };
    s.addEventListener('close', retry);
    s.addEventListener('error', () => { try { s.close(); } catch { /* already closed */ } });
  }

  return {
    track(ids) {
      if (!usable) return [];
      const added: string[] = [];
      for (const id of ids) if (!tracked.has(id) && tracked.size < maxCoins) { tracked.add(id); added.push(id); }
      st.tracked = tracked.size;
      if (!socket && st.state !== 'paused') connect();
      else setTokens(added);
      return ids.filter(id => tracked.has(id));
    },
    quote: id => quotes.get(id) ?? null,
    status: () => ({...st, quotes: quotes.size}),
    close() { closed = true; if (timer) clearTimeout(timer); socket?.close(); socket = null; },
  };
}
