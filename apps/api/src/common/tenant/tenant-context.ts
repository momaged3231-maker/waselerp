import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Multi-tenancy = one Postgres schema per company (schema-per-company).
 *
 * The platform registry lives in its own `platform` schema; every company
 * gets a private schema (`public` is the first one, company code `MAIN`).
 * Tenant data is never queried through a shared table with a `tenant_id`
 * column — each company physically owns its tables.
 *
 * `TenantScope` describes *whose* data the current async flow may touch.
 * It is carried by an AsyncLocalStorage so that a request never has to pass
 * the schema around explicitly, and so two concurrent requests can work on
 * two different schemas at the same time.
 */
export interface TenantScope {
  /** Postgres schema that holds this tenant's tables. */
  schemaName: string;
  /** `platform.tenants.tenant_id` — null for platform-level (super admin) work. */
  tenantId: number | null;
  /** true when the caller is a platform administrator (no company scope). */
  isPlatform: boolean;
}

export const TENANT_STORAGE = new AsyncLocalStorage<TenantScope>();

/**
 * Schema names are built by this application (never taken raw from a request),
 * but they are interpolated into `SET LOCAL search_path` — so they are still
 * validated against Postgres' identifier rules before use.
 */
export function isSafeSchemaName(name: string): boolean {
  return typeof name === 'string' && /^[a-z_][a-z0-9_]{0,62}$/.test(name);
}

export function assertSafeSchemaName(name: string): string {
  if (!isSafeSchemaName(name)) throw new Error(`اسم مخطط غير صالح: ${name}`);
  return name;
}

/** The scope of the current async flow, or null when no company is selected. */
export function currentTenantScope(): TenantScope | null {
  return TENANT_STORAGE.getStore() ?? null;
}
