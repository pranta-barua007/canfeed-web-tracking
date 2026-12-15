---
name: Next.js Caching Management
description: Comprehensive guide for implementing and managing caching in Next.js applications using cache tags and hierarchical invalidation strategies
---

# Next.js Caching Management

This skill provides a comprehensive framework for implementing effective caching strategies in Next.js applications, focusing on cache tags, hierarchical invalidation, and performance optimization.

---

## Overview

Modern Next.js applications (v13+) provide powerful caching mechanisms through:
- **React Cache API** - Function-level memoization
- **Next.js Cache Tags** - Granular cache invalidation
- **`"use cache"` directive** - Explicit cache control (Next.js 15+)
- **`revalidateTag()`** - On-demand cache invalidation

This skill focuses on implementing a **hierarchical cache tag system** that enables efficient, granular cache invalidation across your application.

---

## Core Concepts

### 1. Cache Tag Hierarchy

Implement a **three-tier cache tag system** for maximum flexibility:

```
┌─────────────────────────────────────┐
│  Global Tag: "global:resources"     │  ← Invalidates ALL resources
│  (e.g., "global:posts")             │
└─────────────────────────────────────┘
              ↓
┌─────────────────────────────────────┐
│  User Tag: "user:123:resources"     │  ← Invalidates user's resources
│  (e.g., "user:123:posts")           │
└─────────────────────────────────────┘
              ↓
┌─────────────────────────────────────┐
│  ID Tag: "id:abc:resources"         │  ← Invalidates specific resource
│  (e.g., "id:abc:posts")             │
└─────────────────────────────────────┘
```

**Why Three Tiers?**
- **Global**: Dashboard views, admin panels, public lists
- **User-scoped**: User-specific lists, personalized views
- **ID-scoped**: Detail pages, specific resource views

### 2. Cache Tag Naming Convention

Use consistent, predictable naming:

```
Format: [scope]:[identifier]:[resource-type]

Examples:
- global:posts
- user:user-123:posts
- id:post-abc:posts
- global:comments
- user:user-456:comments
- id:comment-xyz:comments
```

**Benefits:**
- Easy to understand and debug
- Predictable invalidation patterns
- Scalable across features

---

## Implementation Guide

### Step 1: Create Cache Tag Helpers

Create a centralized utility file for cache tag generation:

**File: `src/lib/dataCache.ts`**

**Purpose:**
- Define all resource types in one place
- Provide consistent tag generation functions
- Type-safe cache tag creation

**Implementation:**
1. Define a union type of all cacheable resources
2. Create helper functions for each tier
3. Export for use across features

**Pattern:**
```typescript
// Define resource types
type CacheTag = "users" | "posts" | "comments" | "products"

// Global tag helper
function getGlobalTag(tag: CacheTag): string

// User-scoped tag helper
function getUserTag(tag: CacheTag, userId: string): string

// ID-scoped tag helper
function getIdTag(tag: CacheTag, id: string): string
```

### Step 2: Create Feature-Specific Cache Module

For each feature, create a dedicated cache management file:

**File: `src/features/[feature]/dbCache.ts`**

**Purpose:**
- Feature-specific cache tag helpers
- Centralized invalidation logic
- Single source of truth for cache management

**Implementation:**
1. Import global cache helpers
2. Create feature-specific tag getters
3. Implement invalidation function

**Pattern:**
```typescript
// Import global helpers
import { getGlobalTag, getUserTag, getIdTag } from "@/lib/dataCache"
import { revalidateTag } from "next/cache"

// Feature-specific tag getters
export function getFeatureGlobalTag()
export function getFeatureUserTag(userId: string)
export function getFeatureIdTag(id: string)

// Invalidation function
export function revalidateFeatureCache({ id, userId })
```

**Key Principle:** Always invalidate all three tiers to ensure consistency.

### Step 3: Tag Cached Queries

Apply cache tags to all read operations:

**Pattern:**
```typescript
async function getResource(id: string, userId: string) {
  "use cache"  // Next.js 15+ caching directive
  cacheTag(getResourceIdTag(id))  // Apply cache tag
  
  // Perform database query
  return db.query.ResourceTable.findFirst({
    where: and(
      eq(ResourceTable.id, id),
      eq(ResourceTable.userId, userId)  // Security: user-scoped
    )
  })
}
```

**Best Practices:**
- Always use `"use cache"` directive for cacheable queries
- Apply the most specific cache tag (usually ID-scoped)
- Include user ID in queries for security
- Add additional tags if resource depends on related data

**Multiple Tags Example:**
```typescript
async function getResourceWithRelations(id: string, userId: string) {
  "use cache"
  cacheTag(getResourceIdTag(id))
  cacheTag(getRelatedResourceIdTag(relatedId))  // Tag related resource too
  
  return db.query.ResourceTable.findFirst({
    where: and(eq(ResourceTable.id, id), eq(ResourceTable.userId, userId)),
    with: { relatedResource: true }
  })
}
```

### Step 4: Invalidate Cache on Mutations

Call invalidation after every database mutation:

**Pattern:**
```typescript
// In db.ts
export async function insertResource(data) {
  const [newResource] = await db
    .insert(ResourceTable)
    .values(data)
    .returning({ id: ResourceTable.id, userId: ResourceTable.userId })
  
  revalidateResourceCache(newResource)  // Invalidate immediately
  return newResource
}

export async function updateResource(id: string, data) {
  const [updated] = await db
    .update(ResourceTable)
    .set(data)
    .where(eq(ResourceTable.id, id))
    .returning({ id: ResourceTable.id, userId: ResourceTable.userId })
  
  revalidateResourceCache(updated)  // Invalidate immediately
  return updated
}

export async function deleteResource(id: string, userId: string) {
  await db.delete(ResourceTable).where(eq(ResourceTable.id, id))
  revalidateResourceCache({ id, userId })  // Invalidate immediately
}
```

**Key Principles:**
- Invalidate immediately after mutation
- Return minimal data needed for invalidation (id, userId)
- Always call the centralized invalidation function
- Never skip invalidation

---

## Advanced Patterns

### Pattern 1: Cross-Feature Invalidation

When one resource affects another:

**Example:** Creating a comment should invalidate the post cache

```typescript
export async function insertComment(comment) {
  const [newComment] = await db
    .insert(CommentTable)
    .values(comment)
    .returning({ id: CommentTable.id, userId: CommentTable.userId, postId: CommentTable.postId })
  
  // Invalidate comment cache
  revalidateCommentCache(newComment)
  
  // Also invalidate related post cache
  revalidatePostCache({ id: newComment.postId, userId: newComment.userId })
  
  return newComment
}
```

### Pattern 2: Conditional Caching

Cache only when appropriate:

```typescript
async function getResource(id: string, options: { cache?: boolean } = {}) {
  if (options.cache !== false) {
    "use cache"
    cacheTag(getResourceIdTag(id))
  }
  
  return db.query.ResourceTable.findFirst({ where: eq(ResourceTable.id, id) })
}
```

### Pattern 3: Time-Based Revalidation

Combine cache tags with time-based revalidation:

```typescript
async function getPublicResources() {
  "use cache"
  cacheTag(getResourceGlobalTag())
  
  // Also set time-based revalidation
  revalidate(3600)  // Revalidate after 1 hour
  
  return db.query.ResourceTable.findMany()
}
```

### Pattern 4: Optimistic Cache Invalidation

Invalidate before mutation for instant UI updates:

```typescript
export async function updateResource(id: string, userId: string, data) {
  // Invalidate first for optimistic UI
  revalidateResourceCache({ id, userId })
  
  // Then perform mutation
  const [updated] = await db
    .update(ResourceTable)
    .set(data)
    .where(eq(ResourceTable.id, id))
    .returning({ id: ResourceTable.id, userId: ResourceTable.userId })
  
  return updated
}
```

---

## Best Practices

### 1. Cache Tag Organization

✅ **DO:**
- Use consistent naming conventions
- Create feature-specific cache modules
- Centralize tag generation
- Document cache dependencies

❌ **DON'T:**
- Hardcode cache tags in queries
- Skip cache invalidation
- Use inconsistent naming
- Create circular cache dependencies

### 2. Invalidation Strategy

✅ **DO:**
- Invalidate all three tiers (global, user, id)
- Invalidate immediately after mutations
- Invalidate related resources when needed
- Test invalidation thoroughly

❌ **DON'T:**
- Invalidate only one tier
- Delay invalidation
- Forget cross-feature invalidation
- Over-invalidate (performance impact)

### 3. Query Tagging

✅ **DO:**
- Tag all cacheable queries
- Use most specific tag available
- Add multiple tags for related data
- Include user ID for security

❌ **DON'T:**
- Skip cache tags
- Use overly broad tags
- Forget security checks
- Cache user-specific data globally

### 4. Performance Considerations

✅ **DO:**
- Cache expensive queries
- Use hierarchical tags for granular control
- Monitor cache hit rates
- Profile cache performance

❌ **DON'T:**
- Cache everything blindly
- Create too many cache tags
- Invalidate too frequently
- Ignore cache memory usage

---

## Common Pitfalls

### Pitfall 1: Forgetting to Invalidate

**Problem:** Cache becomes stale after mutations

**Solution:** Always call invalidation in database mutation functions

### Pitfall 2: Inconsistent Tag Naming

**Problem:** Hard to track and debug cache issues

**Solution:** Use centralized tag generation helpers

### Pitfall 3: Over-Caching

**Problem:** Stale data, memory issues

**Solution:** Cache only expensive queries, use appropriate revalidation

### Pitfall 4: Under-Invalidating

**Problem:** Users see outdated data

**Solution:** Invalidate all three tiers and related resources

### Pitfall 5: Missing Security Checks

**Problem:** Users can access cached data from other users

**Solution:** Always include user ID in queries and cache tags

---

## Debugging Cache Issues

### Check Cache Tags

```typescript
// Add logging to see which tags are being used
cacheTag(getResourceIdTag(id))
console.log(`Cache tag applied: ${getResourceIdTag(id)}`)
```

### Verify Invalidation

```typescript
// Log invalidation calls
export function revalidateResourceCache({ id, userId }) {
  console.log(`Invalidating cache for resource ${id}`)
  revalidateTag(getResourceGlobalTag())
  revalidateTag(getResourceUserTag(userId))
  revalidateTag(getResourceIdTag(id))
}
```

### Test Cache Behavior

1. **Create a resource** → Verify it appears in lists
2. **Update the resource** → Verify changes appear immediately
3. **Delete the resource** → Verify it disappears from lists
4. **Check other users** → Verify they don't see cached data

---

## Migration Guide

### From No Caching to Hierarchical Caching

**Step 1:** Create cache tag helpers
**Step 2:** Add cache tags to existing queries
**Step 3:** Implement invalidation in mutations
**Step 4:** Test thoroughly
**Step 5:** Monitor performance

### From Simple Caching to Hierarchical

**Step 1:** Identify current cache tags
**Step 2:** Refactor to three-tier system
**Step 3:** Update invalidation logic
**Step 4:** Test all features
**Step 5:** Remove old cache tags

---

## Checklist

When implementing caching for a new feature:

- [ ] Create `dbCache.ts` with tag helpers
- [ ] Add resource type to global cache tag union
- [ ] Implement three-tier tag getters
- [ ] Create invalidation function
- [ ] Add `"use cache"` to all queries
- [ ] Apply appropriate cache tags
- [ ] Call invalidation after all mutations
- [ ] Test create, update, delete operations
- [ ] Verify cache invalidation works
- [ ] Check for cross-feature dependencies
- [ ] Document cache dependencies
- [ ] Monitor cache performance

---

## Reference Architecture

```
src/
├── lib/
│   └── dataCache.ts              # Global cache tag helpers
├── features/
│   └── [feature]/
│       ├── db.ts                 # Database operations + invalidation
│       ├── dbCache.ts            # Feature cache helpers
│       └── actions.ts            # Server actions (use db.ts)
└── app/
    └── [routes]/
        └── page.tsx              # Cached queries with tags
```

---

## Additional Resources

- **Next.js Caching Docs**: https://nextjs.org/docs/app/building-your-application/caching
- **React Cache API**: https://react.dev/reference/react/cache
- **Cache Tag Best Practices**: See project's `architecture_analysis.md`
- **Performance Monitoring**: Use Next.js built-in analytics

---

## Summary

Effective caching in Next.js requires:
1. **Hierarchical cache tags** (global, user, id)
2. **Consistent tag naming** conventions
3. **Centralized cache management** per feature
4. **Immediate invalidation** after mutations
5. **Security-conscious** query patterns
6. **Thorough testing** of cache behavior

Follow this skill to implement a robust, scalable caching strategy that improves performance while maintaining data consistency.
