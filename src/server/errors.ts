/**
 * Structured application errors. Every error that reaches the HTTP layer becomes
 * `{error, code, details?, requestId}`; `error` keeps the v0.2 response contract.
 */
export type ErrorCode =
  | 'bad_request' | 'validation_failed' | 'payload_too_large' | 'unauthenticated' | 'forbidden' | 'not_found'
  | 'method_not_allowed' | 'conflict' | 'rate_limited' | 'storage_full'
  | 'provider_not_configured' | 'provider_error' | 'provider_unavailable' | 'provider_budget_exhausted'
  | 'provider_auth_failed' | 'provider_rate_limited' | 'provider_credits_exhausted' | 'provider_not_found' | 'provider_rejected_request'
  | 'provider_payload_invalid' | 'plan_required' | 'stream_unavailable'
  | 'rpc_unavailable' | 'rpc_error' | 'wrong_network' | 'verification_failed' | 'internal';

export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details?: unknown;
  /** Seconds a client should wait before retrying (sets Retry-After). */
  readonly retryAfter?: number;
  /** Whether `message` is safe to show to clients. Internal errors are masked. */
  readonly expose: boolean;
  constructor(status: number, code: ErrorCode, message: string, opts: {details?: unknown; retryAfter?: number; expose?: boolean; cause?: unknown} = {}) {
    super(message, opts.cause === undefined ? undefined : {cause: opts.cause});
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    if (opts.details !== undefined) this.details = opts.details;
    if (opts.retryAfter !== undefined) this.retryAfter = opts.retryAfter;
    this.expose = opts.expose ?? (status < 500 || status === 502 || status === 503);
  }
}

export const badRequest = (message: string, details?: unknown) => new AppError(400, 'bad_request', message, {details});
export const unauthenticated = (message = 'Sign in required') => new AppError(401, 'unauthenticated', message);
export const forbidden = (message = 'Not allowed') => new AppError(403, 'forbidden', message);
export const notFound = (message = 'Not found') => new AppError(404, 'not_found', message);
