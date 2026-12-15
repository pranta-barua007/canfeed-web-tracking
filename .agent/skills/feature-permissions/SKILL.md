---
name: Feature-Based Permission Management
description: Architectural pattern for implementing feature permissions that combine plan-based entitlements with usage limits
---

# Feature-Based Permission Management

This skill provides a framework-agnostic architectural pattern for implementing feature permissions that combine subscription plan entitlements with usage-based limits.

---

## Overview

Modern SaaS applications require sophisticated permission systems that go beyond simple role-based access control (RBAC). This skill focuses on implementing **feature-based permissions** that combine:

1. **Plan-based entitlements** - What features a user's subscription includes
2. **Usage limits** - How many times a user can use a feature
3. **Feature-specific logic** - Custom permission rules per feature

This pattern is framework-agnostic and can be implemented with any authentication provider (Clerk, Auth0, Supabase, custom auth, etc.).

---

## Core Concepts

### 1. Permission Types

**Plan-Based Permissions (Entitlements)**
- Granted by subscription tier/plan
- Examples: `unlimited_interviews`, `premium_features`, `api_access`
- Managed by authentication/billing system
- Binary: user has it or doesn't

**Usage-Based Permissions (Quotas)**
- Limited by usage count
- Examples: `5_questions`, `10_exports`, `100_api_calls`
- Requires tracking actual usage
- Conditional: user has permission if under limit

**Hybrid Permissions**
- Combine plan + usage checks
- Example: "User can create interview if they have `unlimited_interviews` OR (`1_interview` AND used < 1)"
- Most flexible and common pattern

### 2. Permission Architecture

```
┌─────────────────────────────────────────┐
│  Authentication Provider                │
│  (Manages plan-based permissions)       │
└─────────────────────────────────────────┘
              ↓
┌─────────────────────────────────────────┐
│  Service Layer: hasPermission()         │
│  (Checks if user has permission)        │
└─────────────────────────────────────────┘
              ↓
┌─────────────────────────────────────────┐
│  Feature Layer: canCreateResource()     │
│  (Combines plan + usage checks)         │
└─────────────────────────────────────────┘
              ↓
┌─────────────────────────────────────────┐
│  Database: Usage Tracking               │
│  (Counts actual usage)                  │
└─────────────────────────────────────────┘
```

---

## Implementation Guide

### Step 1: Define Permission Types

Create a centralized type definition for all permissions:

**Purpose:**
- Single source of truth for all permissions
- Type-safe permission checks
- Easy to audit and update

**Pattern:**
```typescript
type Permission =
  // Unlimited permissions (plan-based)
  | "unlimited_feature_a"
  | "unlimited_feature_b"
  | "premium_access"
  
  // Limited permissions (usage-based)
  | "5_feature_a"
  | "10_feature_b"
  | "100_api_calls"
```

**Naming Convention:**
- Unlimited: `unlimited_[feature]`
- Limited: `[number]_[feature]`
- Boolean: `[feature]_access`

### Step 2: Implement Permission Check Service

Create a service layer that interfaces with your auth provider:

**File: `services/[auth-provider]/lib/hasPermission.ts`**

**Purpose:**
- Abstract auth provider details
- Provide simple permission check API
- Easy to swap auth providers

**Pattern:**
```typescript
export async function hasPermission(permission: Permission): Promise<boolean> {
  // Get current user from auth provider
  // Check if user has the permission
  // Return boolean result
}
```

**Key Principles:**
- Simple boolean return
- Async (may require API call)
- Type-safe with Permission type
- Provider-agnostic interface

### Step 3: Create Feature Permission Helpers

For each feature requiring permissions, create a dedicated permission file:

**File: `features/[feature]/permissions.ts`**

**Purpose:**
- Feature-specific permission logic
- Combine plan + usage checks
- Encapsulate complexity

**Pattern:**
```typescript
export async function canCreateResource(): Promise<boolean> {
  // Check unlimited permission OR limited permission + usage
  // Return boolean result
}
```

### Step 4: Implement Usage Tracking

Track actual usage in your database:

**Purpose:**
- Count how many times user has used feature
- Enable usage-based limits
- Provide analytics data

**Pattern:**
```typescript
async function getUserResourceCount(userId: string): Promise<number> {
  // Query database for count of user's resources
  // Return count
}
```

**Key Principles:**
- Efficient queries (use COUNT, not fetch all)
- User-scoped (only count user's resources)
- Cached when appropriate
- Consider soft deletes

### Step 5: Combine Checks in Permission Helper

Implement the hybrid permission logic:

**Pattern:**
```typescript
export async function canCreateResource(): Promise<boolean> {
  return await Promise.any([
    // Check 1: Unlimited permission
    hasPermission("unlimited_resources").then(
      bool => bool || Promise.reject()
    ),
    
    // Check 2: Limited permission + usage check
    Promise.all([
      hasPermission("5_resources"),
      getUserResourceCount()
    ]).then(([has, count]) => {
      if (has && count < 5) return true
      return Promise.reject()
    })
  ]).catch(() => false)
}
```

**Why This Pattern?**
- Uses `Promise.any()` for "OR" logic
- Checks unlimited first (fast path)
- Falls back to limited + usage check
- Returns `false` if all checks fail
- Efficient: stops at first success

### Step 6: Use Permissions in Server Actions

Check permissions before expensive operations:

**Pattern:**
```typescript
export async function createResource(data: ResourceInput) {
  // 1. Check authentication
  const { userId } = await getCurrentUser()
  if (userId == null) {
    return { error: true, message: "Unauthorized" }
  }
  
  // 2. Check permissions
  if (!(await canCreateResource())) {
    return { error: true, message: "Upgrade your plan to continue" }
  }
  
  // 3. Validate input
  const { success, data: validData } = schema.safeParse(data)
  if (!success) {
    return { error: true, message: "Invalid data" }
  }
  
  // 4. Perform operation
  const resource = await insertResource({ ...validData, userId })
  
  // 5. Return success
  return { error: false, id: resource.id }
}
```

**Key Principles:**
- Check auth first (cheapest)
- Check permissions before validation (avoid wasted work)
- Provide clear error messages
- Return early on failure

---

## Advanced Patterns

### Pattern 1: Time-Based Permissions

Reset usage counts periodically:

**Use Case:** "5 exports per month"

**Implementation:**
- Store timestamp with each usage
- Filter by date range when counting
- Reset counts automatically

**Example:**
```typescript
async function getUserResourceCountThisMonth(userId: string): Promise<number> {
  const startOfMonth = new Date()
  startOfMonth.setDate(1)
  startOfMonth.setHours(0, 0, 0, 0)
  
  return db.query.ResourceTable.count({
    where: and(
      eq(ResourceTable.userId, userId),
      gte(ResourceTable.createdAt, startOfMonth)
    )
  })
}
```

### Pattern 2: Tiered Permissions

Different limits for different plans:

**Use Case:** "Basic: 5 exports, Pro: 50 exports, Enterprise: unlimited"

**Implementation:**
```typescript
export async function canCreateResource(): Promise<boolean> {
  return await Promise.any([
    // Enterprise: unlimited
    hasPermission("unlimited_resources").then(bool => bool || Promise.reject()),
    
    // Pro: 50 resources
    Promise.all([hasPermission("50_resources"), getUserResourceCount()]).then(
      ([has, count]) => {
        if (has && count < 50) return true
        return Promise.reject()
      }
    ),
    
    // Basic: 5 resources
    Promise.all([hasPermission("5_resources"), getUserResourceCount()]).then(
      ([has, count]) => {
        if (has && count < 5) return true
        return Promise.reject()
      }
    )
  ]).catch(() => false)
}
```

### Pattern 3: Conditional Permissions

Permissions based on resource state:

**Use Case:** "Can only edit own resources" or "Can only delete draft resources"

**Implementation:**
```typescript
export async function canEditResource(resourceId: string): Promise<boolean> {
  const { userId } = await getCurrentUser()
  if (userId == null) return false
  
  const resource = await getResource(resourceId)
  if (resource == null) return false
  
  // Check ownership
  if (resource.userId !== userId) return false
  
  // Check state
  if (resource.status === "published") {
    return hasPermission("edit_published_resources")
  }
  
  return true  // Can edit own draft resources
}
```

### Pattern 4: Composite Permissions

Multiple permissions required:

**Use Case:** "Need both premium_access AND api_enabled"

**Implementation:**
```typescript
export async function canUseAPI(): Promise<boolean> {
  const [hasPremium, hasAPI] = await Promise.all([
    hasPermission("premium_access"),
    hasPermission("api_enabled")
  ])
  
  return hasPremium && hasAPI
}
```

### Pattern 5: Graceful Degradation

Provide limited functionality without permission:

**Use Case:** "Free users can view 3 results, premium users see all"

**Implementation:**
```typescript
export async function getResourceLimit(): Promise<number> {
  const hasUnlimited = await hasPermission("unlimited_resources")
  if (hasUnlimited) return Infinity
  
  const hasPremium = await hasPermission("premium_access")
  if (hasPremium) return 100
  
  return 3  // Free tier
}

// Usage
const limit = await getResourceLimit()
const resources = await db.query.ResourceTable.findMany({
  limit,
  where: eq(ResourceTable.userId, userId)
})
```

---

## Best Practices

### 1. Permission Organization

✅ **DO:**
- Centralize permission type definitions
- Create feature-specific permission files
- Use consistent naming conventions
- Document permission requirements

❌ **DON'T:**
- Scatter permission checks throughout codebase
- Hardcode permission strings
- Mix permission logic with business logic
- Create circular dependencies

### 2. Permission Checks

✅ **DO:**
- Check permissions early in request flow
- Provide clear error messages
- Cache permission results when appropriate
- Log permission denials for debugging

❌ **DON'T:**
- Check permissions after expensive operations
- Return generic error messages
- Check same permission multiple times
- Ignore permission failures silently

### 3. Usage Tracking

✅ **DO:**
- Use efficient database queries (COUNT)
- Consider time-based resets
- Track soft deletes appropriately
- Provide usage analytics to users

❌ **DON'T:**
- Fetch all records to count
- Forget to filter by user
- Count deleted resources
- Hide usage information from users

### 4. Error Handling

✅ **DO:**
- Distinguish between auth and permission errors
- Provide upgrade paths in error messages
- Log permission denials
- Handle edge cases gracefully

❌ **DON'T:**
- Use same error for all failures
- Expose internal permission logic
- Fail silently
- Assume permissions never change

---

## Common Pitfalls

### Pitfall 1: Checking Permissions Too Late

**Problem:** Performing expensive operations before permission check

**Solution:** Check permissions immediately after authentication

### Pitfall 2: Inconsistent Permission Naming

**Problem:** Hard to understand and maintain permissions

**Solution:** Use consistent naming convention (unlimited_, number_)

### Pitfall 3: Not Tracking Usage

**Problem:** Cannot enforce usage-based limits

**Solution:** Implement proper usage counting in database

### Pitfall 4: Forgetting to Update Counts

**Problem:** Usage counts become inaccurate

**Solution:** Ensure counts update on create/delete operations

### Pitfall 5: Caching Permission Results Too Long

**Problem:** Users don't see permission changes immediately

**Solution:** Cache briefly or invalidate on plan changes

### Pitfall 6: Not Providing Upgrade Paths

**Problem:** Users hit limits without knowing how to proceed

**Solution:** Include upgrade information in error messages

---

## Security Considerations

### 1. Server-Side Checks Only

**Critical:** Never rely on client-side permission checks for security

**Pattern:**
- Check permissions in server actions
- Verify on every request
- Don't trust client state

### 2. User Ownership Verification

**Critical:** Always verify user owns the resource

**Pattern:**
```typescript
const resource = await getResource(id)
if (resource.userId !== userId) {
  return { error: true, message: "Unauthorized" }
}
```

### 3. Permission Escalation Prevention

**Critical:** Prevent users from granting themselves permissions

**Pattern:**
- Permissions managed by auth provider only
- No user-facing permission updates
- Audit permission changes

### 4. Rate Limiting

**Important:** Combine permissions with rate limiting

**Pattern:**
- Prevent abuse even with permissions
- Protect expensive operations
- Use user-scoped rate limits

---

## Testing Strategy

### Unit Tests

Test permission logic in isolation:

```typescript
describe("canCreateResource", () => {
  it("returns true for unlimited permission", async () => {
    mockHasPermission("unlimited_resources", true)
    expect(await canCreateResource()).toBe(true)
  })
  
  it("returns true for limited permission under limit", async () => {
    mockHasPermission("unlimited_resources", false)
    mockHasPermission("5_resources", true)
    mockGetUserResourceCount(3)
    expect(await canCreateResource()).toBe(true)
  })
  
  it("returns false for limited permission at limit", async () => {
    mockHasPermission("unlimited_resources", false)
    mockHasPermission("5_resources", true)
    mockGetUserResourceCount(5)
    expect(await canCreateResource()).toBe(false)
  })
  
  it("returns false with no permissions", async () => {
    mockHasPermission("unlimited_resources", false)
    mockHasPermission("5_resources", false)
    expect(await canCreateResource()).toBe(false)
  })
})
```

### Integration Tests

Test permission enforcement in actions:

```typescript
describe("createResource action", () => {
  it("creates resource with permission", async () => {
    mockHasPermission("unlimited_resources", true)
    const result = await createResource(validData)
    expect(result.error).toBe(false)
  })
  
  it("denies creation without permission", async () => {
    mockHasPermission("unlimited_resources", false)
    mockHasPermission("5_resources", false)
    const result = await createResource(validData)
    expect(result.error).toBe(true)
    expect(result.message).toContain("Upgrade")
  })
})
```

---

## Migration Guide

### From Simple RBAC to Feature Permissions

**Step 1:** Identify features requiring limits
**Step 2:** Define permission types
**Step 3:** Implement usage tracking
**Step 4:** Create permission helpers
**Step 5:** Update server actions
**Step 6:** Test thoroughly

### From Hardcoded Limits to Permission-Based

**Step 1:** Extract hardcoded limits to permission system
**Step 2:** Create permission types for each limit
**Step 3:** Update auth provider with permissions
**Step 4:** Refactor code to use permission checks
**Step 5:** Migrate existing users to appropriate plans

---

## Implementation Checklist

When implementing permissions for a new feature:

- [ ] Define permission types (unlimited, limited)
- [ ] Add permissions to centralized type definition
- [ ] Configure permissions in auth provider
- [ ] Create `permissions.ts` for feature
- [ ] Implement usage counting function
- [ ] Implement `canCreateResource()` helper
- [ ] Add permission checks to server actions
- [ ] Provide clear error messages
- [ ] Test all permission scenarios
- [ ] Test usage limit enforcement
- [ ] Document permission requirements
- [ ] Add usage analytics (optional)

---

## Reference Architecture

```
src/
├── services/
│   └── [auth-provider]/
│       └── lib/
│           └── hasPermission.ts       # Permission check service
├── features/
│   └── [feature]/
│       ├── permissions.ts             # Feature permission helpers
│       ├── actions.ts                 # Server actions (use permissions)
│       └── db.ts                      # Database operations (count usage)
└── lib/
    └── errorMessages.ts               # Centralized error messages
```

---

## Error Messages

Provide helpful, actionable error messages:

**Good:**
- "Upgrade to Pro to create more than 5 interviews"
- "You've reached your monthly limit. Upgrade or wait until next month"
- "This feature requires a Premium subscription"

**Bad:**
- "Permission denied"
- "Unauthorized"
- "Error"

**Pattern:**
```typescript
// Centralized error messages
export const PLAN_LIMIT_MESSAGE = "Upgrade your plan to continue"
export const USAGE_LIMIT_MESSAGE = "You've reached your usage limit"
export const PERMISSION_DENIED_MESSAGE = "You don't have permission to do this"

// Usage in actions
if (!(await canCreateResource())) {
  return { error: true, message: PLAN_LIMIT_MESSAGE }
}
```

---

## Monitoring & Analytics

Track permission-related metrics:

**Metrics to Monitor:**
- Permission denial rate by feature
- Usage patterns by plan tier
- Conversion rate (free → paid after limit)
- Most-limited features

**Implementation:**
```typescript
export async function canCreateResource(): Promise<boolean> {
  const result = await checkPermissions()
  
  if (!result) {
    // Log permission denial
    analytics.track("permission_denied", {
      feature: "resources",
      userId: getCurrentUserId()
    })
  }
  
  return result
}
```

---

## Summary

Effective feature-based permission management requires:

1. **Clear permission types** - Unlimited, limited, hybrid
2. **Centralized definitions** - Single source of truth
3. **Feature-specific helpers** - Encapsulate complexity
4. **Usage tracking** - Enable usage-based limits
5. **Early checks** - Check permissions before expensive operations
6. **Clear errors** - Help users understand and upgrade
7. **Security first** - Server-side checks, ownership verification
8. **Thorough testing** - Unit and integration tests

Follow this pattern to implement a robust, scalable permission system that supports flexible pricing models and provides excellent user experience.
