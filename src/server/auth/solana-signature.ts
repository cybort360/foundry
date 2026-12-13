// Ed25519 signature verification for Solana wallets using Node's built-in crypto (no dependency).
import {createPublicKey, verify} from 'node:crypto';
import {base58Decode} from '../../core/solana/base58.ts';

// DER prefix of an Ed25519 SubjectPublicKeyInfo; the 32-byte raw key follows it.
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/** Accepts base58 (wallet standard) or base64 signatures. Returns null when malformed. */
export function decodeSignature(signature: string): Uint8Array | null {
  if (typeof signature !== 'string' || signature.length > 200) return null;
  const b58 = base58Decode(signature);
  if (b58?.length === 64) return b58;
  if (/^[A-Za-z0-9+/=_-]+$/.test(signature)) {
    const b64 = Buffer.from(signature, 'base64');
    if (b64.length === 64) return b64;
  }
  return null;
}

/** True only if `signature` is a valid ed25519 signature of `message` by `wallet`. Never throws. */
export function verifyWalletSignature(wallet: string, message: string, signature: string): boolean {
  try {
    const raw = base58Decode(wallet);
    const sig = decodeSignature(signature);
    if (raw?.length !== 32 || !sig) return false;
    const key = createPublicKey({key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki'});
    return verify(null, Buffer.from(message, 'utf8'), key, sig);
  } catch {
    return false;
  }
}
