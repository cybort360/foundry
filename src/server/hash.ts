import {createHash, randomBytes} from 'node:crypto';
import {canonicalJson} from '../core/spec/diff.ts';

export const sha256Hex = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
/** Content address of a specification: stable across key order and whitespace. */
export const contentHash = (spec: unknown) => `sha256:${sha256Hex(canonicalJson(spec))}`;
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
