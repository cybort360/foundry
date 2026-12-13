// Authorization policy: every permission decision in one place, as pure functions.
import type {Creator, Draft, Publication} from '../persistence/types.ts';

export type Actor = Creator | null;

export type Action =
  | {type: 'publish'}
  | {type: 'publication.unlist' | 'publication.relist'; publication: Publication}
  | {type: 'publication.remove' | 'publication.restore'; publication: Publication}
  | {type: 'publication.attest'; publication: Publication}
  | {type: 'publication.audit'; publication: Publication}
  | {type: 'draft.read' | 'draft.write' | 'draft.delete'; draft: Draft}
  | {type: 'draft.create'}
  | {type: 'profile.update'; creator: Creator};

export interface PolicyOptions { allowAnonymousPublish: boolean }

export function can(actor: Actor, action: Action, opts: PolicyOptions): boolean {
  const admin = actor?.role === 'admin';
  switch (action.type) {
    case 'publish': return !!actor || opts.allowAnonymousPublish;
    case 'publication.unlist': case 'publication.relist':
      // Owners can hide or re-show their own versions; removal is moderation and stays admin-only.
      return action.publication.status !== 'removed' && (admin || (!!actor && action.publication.creatorId === actor.id));
    case 'publication.remove': case 'publication.restore': case 'publication.audit': return admin;
    case 'publication.attest': return !!actor && action.publication.creatorId === actor.id && !action.publication.attestation && action.publication.status !== 'removed';
    case 'draft.create': return !!actor;
    case 'draft.read': case 'draft.write': case 'draft.delete': return !!actor && action.draft.creatorId === actor.id;
    case 'profile.update': return !!actor && (actor.id === action.creator.id || admin);
  }
}
