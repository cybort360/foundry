// Base58 (Bitcoin alphabet), used for Solana public keys and signatures. Isomorphic, no dependencies.
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const INDEX = new Map([...ALPHABET].map((c, i) => [c, i]));

export function base58Encode(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits: number[] = [];
  for (const byte of bytes.subarray(zeros)) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) { carry += digits[i]! << 8; digits[i] = carry % 58; carry = (carry / 58) | 0; }
    while (carry) { digits.push(carry % 58); carry = (carry / 58) | 0; }
  }
  return '1'.repeat(zeros) + digits.reverse().map(d => ALPHABET[d]).join('');
}

/** Decodes base58; returns null for any character outside the alphabet. */
export function base58Decode(text: string): Uint8Array | null {
  if (text.length > 256) return null;
  let zeros = 0;
  while (zeros < text.length && text[zeros] === '1') zeros++;
  const bytes: number[] = [];
  for (const c of text.slice(zeros)) {
    const value = INDEX.get(c);
    if (value === undefined) return null;
    let carry = value;
    for (let i = 0; i < bytes.length; i++) { carry += bytes[i]! * 58; bytes[i] = carry & 0xff; carry >>= 8; }
    while (carry) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  return new Uint8Array([...new Array(zeros).fill(0), ...bytes.reverse()]);
}

/** A Solana address is the base58 encoding of a 32-byte ed25519 public key. */
export const isSolanaAddress = (s: unknown): s is string => typeof s === 'string' && s.length >= 32 && s.length <= 44 && base58Decode(s)?.length === 32;
