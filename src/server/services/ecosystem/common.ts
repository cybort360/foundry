// Shared vocabulary of the creator ecosystem: categories, licenses, access rules and view mappers.
import {AppError, forbidden, notFound, unauthenticated} from '../../errors.ts';
import type {Row} from '../../persistence/repo.ts';
import type {Creator, Store} from '../../persistence/types.ts';
import {shortWallet} from '../../auth/service.ts';

export const CATEGORIES = ['markets', 'solana', 'defi', 'portfolio', 'research', 'tokenized-assets', 'education', 'other'] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_LABEL: Record<Category, string> = {markets: 'Markets', solana: 'Solana', defi: 'DeFi', portfolio: 'Portfolio', research: 'Research', 'tokenized-assets': 'Tokenized assets', education: 'Education', other: 'Other'};

/** Licenses a creator can attach to an application. `remixPolicy` decides whether remixing is allowed at all. */
export const LICENSES = {
  'CC-BY-4.0': 'Remix and share, including commercially, with attribution.',
  'CC-BY-NC-4.0': 'Remix and share with attribution, non-commercially.',
  'CC-BY-SA-4.0': 'Remix with attribution; remixes keep this license.',
  'MIT': 'Permissive: use, change and redistribute with the notice kept.',
  'ALL-RIGHTS-RESERVED': 'View and run only. No remixing or redistribution.',
} as const;
export type License = keyof typeof LICENSES;

export const VISIBILITIES = ['public', 'unlisted'] as const;
export const REMIX_POLICIES = ['open', 'closed'] as const;

export type Actor = Creator | null;
export type App = Row<'applications'>;
export type Version = Row<'applicationVersions'>;
export type Project = Row<'projects'>;

/** Requires an active account. Suspended accounts can read but not write. */
export function requireActive(actor: Actor, what = 'do this'): Creator {
  if (!actor) throw unauthenticated(`Sign in with a Solana wallet to ${what}`);
  if (actor.status === 'suspended') throw forbidden('This account is suspended');
  if (actor.status === 'deleted') throw unauthenticated();
  return actor;
}
export const isAdmin = (a: Actor) => a?.role === 'admin' && a.status === 'active';

/**
 * Whether `actor` may read an application. Public and unlisted published applications are open
 * to everyone (unlisted ones are only kept out of discovery). Unpublished and removed ones are
 * visible to their owner and to admins only.
 */
export function readableApp(app: App | null, actor: Actor): App {
  if (!app) throw notFound('Application not found');
  if (app.status === 'published') return app;
  if (actor && (actor.id === app.ownerId || isAdmin(actor))) return app;
  throw new AppError(404, 'not_found', app.status === 'removed' ? 'This application was removed by moderation' : 'This application has been unpublished by its creator');
}
export const discoverable = (app: App) => app.status === 'published' && app.visibility === 'public';

export interface CreatorCard { id: string; displayName: string; handle: string | null; walletShort: string; role: Creator['role']; deleted: boolean }
export async function creatorCards(store: Store, ids: (string | null)[]): Promise<Map<string, CreatorCard>> {
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  if (!unique.length) return new Map();
  const [creators, profiles] = await Promise.all([store.getCreators(unique), store.repo.find('creatorProfiles', {userId: unique})]);
  const handles = new Map(profiles.map(p => [p.userId, p.handle]));
  return new Map([...creators.values()].map(c => [c.id, {
    id: c.id, displayName: c.status === 'deleted' ? 'Deleted creator' : c.displayName, handle: c.status === 'deleted' ? null : handles.get(c.id) ?? null,
    walletShort: c.status === 'deleted' ? '' : shortWallet(c.wallet), role: c.role, deleted: c.status === 'deleted',
  }]));
}

/** URL-safe identifier from a title: lowercase letters, digits and dashes. */
export function slugify(title: string): string {
  const s = title.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return s.length >= 3 ? s : `app-${s || 'untitled'}`.slice(0, 48);
}

export const now = () => new Date().toISOString();
export const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

export function oneOf<T extends string>(v: unknown, allowed: readonly T[], name: string, fallback?: T): T {
  if (v === undefined && fallback !== undefined) return fallback;
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) throw new AppError(400, 'bad_request', `Invalid ${name}`);
  return v as T;
}
export function str(v: unknown, name: string, max: number, min = 0, fallback?: string): string {
  if (v === undefined && fallback !== undefined) return fallback;
  if (typeof v !== 'string' || v.trim().length < min || v.length > max) throw new AppError(400, 'bad_request', `Invalid ${name}`);
  return v.trim();
}
export function tagList(v: unknown): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 6) throw new AppError(400, 'bad_request', 'Up to 6 tags');
  return [...new Set(v.map(t => str(t, 'tag', 24, 1).toLowerCase()))];
}
