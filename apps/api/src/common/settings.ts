import { PoolClient } from 'pg';
import { BadRequestException } from '@nestjs/common';
import { DatabaseService } from './database/database.service';

/** Reads one system setting inside the caller's transaction. */
export async function getSetting(client: PoolClient, key: string): Promise<string | null> {
  const { rows } = await client.query<{ setting_value: string | null }>(
    'SELECT setting_value FROM app_settings WHERE setting_key = $1',
    [key],
  );
  return rows.length ? rows[0].setting_value : null;
}

/** Reads a boolean setting. Values are stored as the strings `true` / `false`. */
export async function getBooleanSetting(client: PoolClient, key: string, fallback = false): Promise<boolean> {
  const value = await getSetting(client, key);
  if (value === null) return fallback;
  return value === 'true' || value === '1';
}

/**
 * TD-46 — optional idempotency enforcement on document-creating endpoints.
 * Default (`enforce_client_request_id` absent/false) keeps legacy callers working.
 */
export async function assertClientRequestId(db: DatabaseService, dto: any): Promise<void> {
  const row = await db.one<{ setting_value: string | null }>(
    'SELECT setting_value FROM app_settings WHERE setting_key=$1', ['enforce_client_request_id']);
  const on = row?.setting_value === 'true' || row?.setting_value === '1';
  if (on && !String(dto?.clientRequestId ?? '').trim()) {
    throw new BadRequestException('clientRequestId مطلوب');
  }
}
