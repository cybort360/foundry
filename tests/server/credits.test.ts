// Durable credit accounting: a restart or a second instance must not reset the CoinGecko budget.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createCreditLedger, type CreditStore} from '../../src/server/market/ingestion.ts';
import {createJsonStore} from '../../src/server/persistence/json-store.ts';
import {createPostgresStore} from '../../src/server/persistence/postgres/store.ts';
import type {Store} from '../../src/server/persistence/types.ts';
import {TEST_DATABASE_URL} from '../helpers.ts';

const NOW = Date.UTC(2026, 11, 11, 12);
const via = (store: Store): CreditStore => async (delta, day, month) => {
  const t = await store.addProviderCredits('coingecko', [day, month], delta, new Date(NOW).toISOString());
  return {day: t[day]!, month: t[month]!};
};

async function scenario(store: Store) {
  const budget = {daily: 10, monthly: 100};
  // Process 1 spends 8 credits and syncs.
  const first = createCreditLedger(budget, () => NOW, via(store));
  for (let i = 0; i < 8; i++) first.charge(1);
  assert.equal(await first.sync(), true);
  // A restart (a fresh ledger) starts from the recorded 8, so only 2 more fit today.
  const restarted = createCreditLedger(budget, () => NOW, via(store));
  assert.equal(restarted.check(3), null, 'before syncing, a fresh process knows nothing');
  await restarted.sync();
  assert.equal(restarted.usage().today, 8);
  assert.deepEqual(restarted.check(3), {scope: 'daily', retryAfter: 12 * 3600});
  assert.equal(restarted.check(2), null);
  // Two instances share the budget: each sees the other's spend after a sync.
  const a = createCreditLedger(budget, () => NOW, via(store)), b = createCreditLedger(budget, () => NOW, via(store));
  await Promise.all([a.sync(), b.sync()]);
  a.charge(1); b.charge(1);
  await a.sync(); await b.sync(); await a.sync();
  assert.equal(a.usage().today, 10);
  assert.equal(b.usage().today, 10);
  assert.ok(a.check(1) && b.check(1), 'the shared daily budget is exhausted for both');
  // The next UTC day starts at zero; the month keeps counting.
  const tomorrow = createCreditLedger(budget, () => NOW + 24 * 3600_000, via(store));
  await tomorrow.sync();
  assert.deepEqual([tomorrow.usage().today, tomorrow.usage().month], [0, 10]);
}

test('credit usage survives restarts and is shared between instances (JSON store)', async () => {
  const store = createJsonStore(await mkdtemp(path.join(tmpdir(), 'foundry-credits-')));
  await store.init();
  await scenario(store);
});

test('a storage outage keeps charges pending instead of losing them', async () => {
  let fail = true, total = 0;
  const flaky: CreditStore = async delta => { if (fail) throw new Error('down'); total += delta; return {day: total, month: total}; };
  const ledger = createCreditLedger({daily: null, monthly: null}, () => NOW, flaky);
  ledger.charge(2.5);
  assert.equal(await ledger.sync(), false);
  ledger.charge(0.5);
  fail = false;
  assert.equal(await ledger.sync(), true);
  assert.equal(total, 3);
  assert.equal(ledger.usage().today, 3);
});

test('credit usage (PostgreSQL): restarts, shared instances and concurrent atomic increments', {skip: !TEST_DATABASE_URL}, async () => {
  const store = createPostgresStore({url: TEST_DATABASE_URL!});
  await store.init();
  try {
    await store.pool.query(`delete from provider_usage where provider = 'coingecko'`);
    await scenario(store);
    // 50 concurrent increments of 0.1 lose nothing (the addition happens in the database).
    await store.pool.query(`delete from provider_usage where provider = 'race'`);
    await Promise.all(Array.from({length: 50}, () => store.addProviderCredits('race', ['day:2026-12-11'], 0.1, new Date(NOW).toISOString())));
    const {rows} = await store.pool.query(`select credits from provider_usage where provider = 'race'`);
    assert.ok(Math.abs(Number(rows[0].credits) - 5) < 1e-9, `got ${rows[0].credits}`);
  } finally { await store.close(); }
});
