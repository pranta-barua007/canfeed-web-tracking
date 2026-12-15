import { createHash } from 'node:crypto';

export type CacheTag = string & { readonly __brand: 'CacheTag' };

export const CACHE_RESOURCES = [
  'comments',
  'dashboard',
] as const;

export type CacheResource = (typeof CACHE_RESOURCES)[number];

export type CacheScopeKind = 'user' | 'org' | 'url';

const MAX_RAW_SCOPE_LENGTH = 96;

function asCacheTag(value: string): CacheTag {
  return value as CacheTag;
}

function normalizeScopeId(scopeKind: CacheScopeKind, scopeId: string): string {
  if (scopeKind === 'url' || scopeId.length > MAX_RAW_SCOPE_LENGTH || scopeId.includes(':')) {
    return createHash('sha256').update(scopeId).digest('hex').slice(0, 24);
  }
  return scopeId;
}

export function globalTag(resource: CacheResource): CacheTag {
  return asCacheTag(`global:${resource}`);
}

export function scopeTag(
  resource: CacheResource,
  scopeKind: CacheScopeKind,
  scopeId: string,
): CacheTag {
  return asCacheTag(`${scopeKind}:${normalizeScopeId(scopeKind, scopeId)}:${resource}`);
}

export function recordTag(resource: CacheResource, id: string): CacheTag {
  const safeId = id.length > MAX_RAW_SCOPE_LENGTH || id.includes(':')
    ? createHash('sha256').update(id).digest('hex').slice(0, 24)
    : id;
  return asCacheTag(`id:${safeId}:${resource}`);
}
