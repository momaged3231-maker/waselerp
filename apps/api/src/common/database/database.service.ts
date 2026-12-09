import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool, PoolClient, QueryResultRow, types } from 'pg';
import { TENANT_STORAGE, TenantScope, assertSafeSchemaName } from '../tenant/tenant-context';

// `bigint` columns (document ids) come back as strings by default, which
// makes ids inconsistent with the `integer` ones. Every id in this project
// fits in a JS number, so they are parsed as numbers everywhere.
types.setTypeParser(20, (value: string) => Number(value));

// `date` columns keep their calendar form (`YYYY-MM-DD`). node-pg would turn
// them into a JS Date at the *server's* local midnight, and JSON then
// serialises that instant (`2026-11-17T22:00:00.000Z` for 18 Nov in Cairo) —
// every client outside the server zone would render the previous day. A
// calendar date has no instant, so it is passed through untouched.
types.setTypeParser(1082, (value: string) => value);

export type QueryParam = unknown;

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly pool: Pool;

  constructor(config: ConfigService) {
    // node-postgres (newer releases) treats `sslmode=require` in the URL as
    // verify-full, which fails against Supabase's chain even when an explicit
    // ssl object is passed. We control TLS explicitly below, so strip the
    // parameter out of the URL first.
    const connectionString = (config.get<string>('DATABASE_URL') ??
      'postgres://postgres:postgres@localhost:5432/wasel').replace(/[?&]sslmode=[^&]*/g, '');
    // Managed Postgres providers (Supabase pooler, Neon, Render, ...) require
    // TLS. node-postgres only honours `sslmode=require` written inside the URL
    // itself, so a managed host without it would fail with a silent handshake
    // error on every query. Detect those hosts and force TLS explicitly.
    const managedHost =
      /sslmode=require/i.test(config.get<string>('DATABASE_URL') ?? '') ||
      /pooler\.|supabase\.|neon\.tech|render\.com/i.test(connectionString);
    this.pool = new Pool({
      connectionString,
      max: config.get<number>('DB_POOL_MAX') ?? 20,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ssl: managedHost ? { rejectUnauthorized: false } : undefined,
    });
  }

  /**
   * The company scope of the current async flow (null → the default schema).
   * Every query issued while a scope is active is redirected to that
   * company's own Postgres schema.
   */
  currentTenant(): TenantScope | null {
    return TENANT_STORAGE.getStore() ?? null;
  }

  /** Runs `work` with `scope` active — the whole async subtree sees it. */
  runInTenant<T>(scope: TenantScope, work: () => T): T {
    return TENANT_STORAGE.run(scope, work);
  }

  async query<T extends QueryResultRow = any>(sql: string, params: QueryParam[] = []): Promise<T[]> {
    const scope = this.currentTenant();
    // No company scope (platform work) → the pool's default search_path.
    if (!scope || scope.isPlatform) {
      const result = await this.pool.query<T>(sql, params as any[]);
      return result.rows;
    }

    // A company scope must never leak into the next borrower of this pooled
    // connection, so the search path is set with `SET LOCAL` — it lives and
    // dies with the transaction below. (Session-level `SET search_path` is
    // unsafe behind a transaction-mode pooler such as Supabase's.)
    // `BEGIN` + `SET LOCAL` travel together in one round trip.
    const schema = assertSafeSchemaName(scope.schemaName);
    const client = await this.pool.connect();
    try {
      await client.query(`BEGIN; SET LOCAL search_path TO "${schema}"`);
      const result = await client.query<T>(sql, params as any[]);
      await client.query('COMMIT');
      return result.rows;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async one<T extends QueryResultRow = any>(sql: string, params: QueryParam[] = []): Promise<T | null> {
    const rows = await this.query<T>(sql, params);
    return rows.length ? rows[0] : null;
  }

  async count(sql: string, params: QueryParam[] = []): Promise<number> {
    const row = await this.one<{ count: string }>(sql, params);
    return row ? Number(row.count) : 0;
  }

  /** Runs `work` inside a single transaction; rolls back on any error. */
  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const scope = this.currentTenant();
    try {
      if (scope && !scope.isPlatform) {
        const schema = assertSafeSchemaName(scope.schemaName);
        await client.query(`BEGIN; SET LOCAL search_path TO "${schema}"`);
      } else {
        await client.query('BEGIN');
      }
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** Atomically increments and returns the next number of a document sequence. */
  async nextNumber(client: PoolClient, key: string): Promise<number> {
    const { rows } = await client.query<{ last_number: string }>(
      `INSERT INTO number_sequences (sequence_key, last_number) VALUES ($1, 1)
       ON CONFLICT (sequence_key) DO UPDATE SET last_number = number_sequences.last_number + 1
       RETURNING last_number`,
      [key],
    );
    return Number(rows[0].last_number);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
