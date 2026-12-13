// Deterministic ed25519 wallets for browser tests (the staff wallet must be known to the server).
import {createPrivateKey, createPublicKey, type KeyObject} from 'node:crypto';
import {base58Encode} from '../src/core/solana/base58.ts';

export function seededKey(seedByte: number): {address: string; privateKey: KeyObject} {
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, seedByte)]);
  const privateKey = createPrivateKey({key: der, format: 'der', type: 'pkcs8'});
  const address = base58Encode(Buffer.from(createPublicKey(privateKey).export({format: 'jwk'}).x!, 'base64url'));
  return {address, privateKey};
}
/** The staff (admin) wallet used by e2e tests. */
export const STAFF = seededKey(7);
/** Receives the platform share of devnet payments in browser tests. */
export const TREASURY = seededKey(9);
