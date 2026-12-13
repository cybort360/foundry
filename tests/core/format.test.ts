import test from 'node:test';
import assert from 'node:assert/strict';
import {fmt, fmtV02} from '../../src/core/format.ts';

test('small non-zero values never display as 0; currency shows cents', () => {
  // Live GeckoTerminal prices for long-tail Solana tokens are often far below 0.01.
  assert.equal(fmt(0.0007438484), '0.0007438');
  assert.equal(fmt(-0.0123), '-0.0123');
  assert.equal(fmt(0), '0');
  assert.equal(fmt(12.345), '12.35');
  assert.equal(fmt(204446.8, 'USD'), '$204,446.80');
  assert.equal(fmt(449709, 'USD'), '$449,709'); // whole dollars as in v0.2
  assert.equal(fmt(0.07440585, 'USD'), '$0.07440585');
  assert.equal(fmt(2_670_000, 'USD'), '$2.67M');
  assert.equal(fmt(null), '—');
});

test('the v0.2 renderer keeps its original formatting', () => {
  assert.equal(fmtV02(0.0007438484), '0');
  assert.equal(fmtV02(204446.8, 'USD'), '$204,446.8');
});
