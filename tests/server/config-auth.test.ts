import test from 'node:test';
import assert from 'node:assert/strict';
import {loadConfig, ConfigError} from '../../src/server/config.ts';
import {verifyWalletSignature} from '../../src/server/auth/solana-signature.ts';
import {can} from '../../src/server/auth/policy.ts';
import {createLogger} from '../../src/server/logger.ts';
import {base58Decode, base58Encode, isSolanaAddress} from '../../src/core/solana/base58.ts';
import type {Creator, Publication} from '../../src/server/persistence/types.ts';
import {testWallet} from '../helpers.ts';

test('configuration: defaults, coercion and actionable errors', () => {
  const c = loadConfig({}, '/app');
  assert.equal(c.port, 3001);
  assert.equal(c.storage.driver, 'json');
  assert.equal(c.storage.dir, '/app/.storage');
  assert.equal(c.auth.allowAnonymousPublish, false, 'publishing requires an account unless explicitly opted in');
  assert.equal(loadConfig({ALLOW_ANONYMOUS_PUBLISH: 'true'}, '/app').auth.allowAnonymousPublish, true);
  assert.equal(c.marketplace.mode, 'off');
  assert.throws(() => loadConfig({PORT: 'abc'}), ConfigError);
  assert.throws(() => loadConfig({STORAGE_DRIVER: 'postgres'}), /DATABASE_URL: required when STORAGE_DRIVER=postgres/);
  assert.throws(() => loadConfig({NODE_ENV: 'production'}), /PUBLIC_ORIGIN: required in production/);
  assert.throws(() => loadConfig({NODE_ENV: 'production', PUBLIC_ORIGIN: 'https://foundry.example/'}), /production needs STORAGE_DRIVER=postgres/);
  assert.doesNotThrow(() => loadConfig({NODE_ENV: 'production', PUBLIC_ORIGIN: 'https://foundry.example/', ALLOW_JSON_STORAGE: 'true'}));
  const prod = loadConfig({NODE_ENV: 'production', PUBLIC_ORIGIN: 'https://foundry.example/', ADMIN_WALLETS: 'a, b', STORAGE_DRIVER: 'postgres', DATABASE_URL: 'postgres://u@h/db'});
  assert.equal(prod.auth.allowAnonymousPublish, false, 'anonymous publishing is off in production unless enabled');
  assert.equal(prod.publicOrigin, 'https://foundry.example');
  assert.deepEqual([...prod.auth.adminWallets], ['a', 'b']);
  assert.throws(() => loadConfig({DATABASE_URL: 'mysql://x'}), /postgres:\/\//);
});

test('logger emits JSON lines and redacts secrets', () => {
  const lines: string[] = [];
  const log = createLogger('info', {service: 't'}, line => lines.push(line));
  log.debug('hidden');
  log.info('hello', {apiKey: 'secret', sessionToken: 'abc', ok: 1});
  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0]!);
  assert.deepEqual([entry.msg, entry.service, entry.apiKey, entry.sessionToken, entry.ok], ['hello', 't', '[redacted]', '[redacted]', 1]);
});

test('base58 round-trips and validates Solana addresses', () => {
  for (const bytes of [new Uint8Array([0, 0, 1, 2, 255]), new Uint8Array(32).fill(7), new Uint8Array(0)]) assert.deepEqual(base58Decode(base58Encode(bytes)), bytes);
  assert.equal(base58Encode(new Uint8Array([0, 0, 0])), '111');
  assert.equal(isSolanaAddress('11111111111111111111111111111111'), true, 'system program id');
  assert.equal(isSolanaAddress('0OIl'), false);
  assert.equal(base58Decode('0'), null);
});

test('ed25519 wallet signatures verify only for the right key and message', () => {
  const w = testWallet(), other = testWallet();
  const sig = w.sign('hello');
  assert.equal(verifyWalletSignature(w.address, 'hello', sig), true);
  assert.equal(verifyWalletSignature(w.address, 'hello!', sig), false);
  assert.equal(verifyWalletSignature(other.address, 'hello', sig), false);
  assert.equal(verifyWalletSignature(w.address, 'hello', Buffer.from(base58Decode(sig)!).toString('base64')), true, 'base64 accepted');
  assert.equal(verifyWalletSignature('not-a-key', 'hello', sig), false);
  assert.equal(verifyWalletSignature(w.address, 'hello', 'garbage'), false);
});

test('authorization policy', () => {
  const creator = (id: string, role: Creator['role'] = 'creator'): Creator => ({id, wallet: id, displayName: id, bio: '', role, status: 'active', createdAt: ''});
  const pub = (creatorId: string | null, extra: Partial<Publication> = {}): Publication => ({id: 'p', createdAt: '', parent: null, spec: {} as never, specVersion: 2, contentHash: '', creatorId, status: 'listed', attestation: null, ...extra});
  const alice = creator('alice'), bob = creator('bob'), admin = creator('root', 'admin');
  const open = {allowAnonymousPublish: true}, closed = {allowAnonymousPublish: false};
  assert.equal(can(null, {type: 'publish'}, open), true);
  assert.equal(can(null, {type: 'publish'}, closed), false);
  assert.equal(can(alice, {type: 'publish'}, closed), true);
  assert.equal(can(alice, {type: 'publication.unlist', publication: pub('alice')}, open), true);
  assert.equal(can(bob, {type: 'publication.unlist', publication: pub('alice')}, open), false);
  assert.equal(can(alice, {type: 'publication.remove', publication: pub('alice')}, open), false, 'removal is moderation');
  assert.equal(can(admin, {type: 'publication.remove', publication: pub('alice')}, open), true);
  assert.equal(can(alice, {type: 'publication.relist', publication: pub('alice', {status: 'removed'})}, open), false, 'owners cannot undo moderation');
  assert.equal(can(alice, {type: 'publication.attest', publication: pub('alice')}, open), true);
  assert.equal(can(alice, {type: 'publication.attest', publication: pub('alice', {attestation: {} as never})}, open), false, 'attest once');
  assert.equal(can(alice, {type: 'publication.attest', publication: pub(null)}, open), false, 'anonymous versions cannot be claimed');
  assert.equal(can(bob, {type: 'draft.read', draft: {id: 'd', creatorId: 'alice', title: '', spec: {}, createdAt: '', updatedAt: ''}}, open), false);
});
