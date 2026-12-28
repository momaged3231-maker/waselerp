/*
 * Backup storage drivers.
 *
 * A backup is only a backup when it lives somewhere other than the machine
 * that produced it. Two drivers:
 *
 *   local     — a directory (dev machine, CI runner, a mounted share).
 *   supabase  — a Supabase Storage bucket, reached over the Storage REST API
 *               with the project's service-role key. Free plan includes 1 GB.
 *
 * Both expose the same three operations, so backup.js / list.js /
 * restore-drill.js never care where the bytes are:
 *
 *   put(key, buffer, contentType)  -> { key, size }
 *   get(key)                       -> Buffer
 *   list(prefix)                   -> [{ key, size, updatedAt }]
 *   remove(key)                    -> void
 *
 * Env:
 *   BACKUP_STORAGE          local | supabase          (default: local)
 *   BACKUP_DIR              local directory           (default: tools/backup/out)
 *   SUPABASE_URL            https://<ref>.supabase.co
 *   SUPABASE_SERVICE_ROLE_KEY  service-role key (never the anon key)
 *   BACKUP_BUCKET           bucket name               (default: wasel-backups)
 */
const fs = require('node:fs');
const path = require('node:path');

function localDriver() {
  const base = path.resolve(process.env.BACKUP_DIR ?? path.join(__dirname, 'out'));
  fs.mkdirSync(base, { recursive: true });
  const full = (key) => path.join(base, key.replace(/^\/+/, ''));

  return {
    kind: 'local',
    location: base,
    async put(key, buffer) {
      const target = full(key);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      // Write then rename: a reader never sees a half-written dump.
      const tmp = `${target}.part`;
      fs.writeFileSync(tmp, buffer);
      fs.renameSync(tmp, target);
      return { key, size: buffer.length };
    },
    async get(key) {
      return fs.readFileSync(full(key));
    },
    async list(prefix = '') {
      const dir = full(prefix || '.');
      if (!fs.existsSync(dir)) return [];
      return fs
        .readdirSync(dir)
        .filter((name) => name.endsWith('.dump') || name.endsWith('.json'))
        .map((name) => {
          const stat = fs.statSync(path.join(dir, name));
          return {
            key: (prefix ? `${prefix.replace(/\/+$/, '')}/` : '') + name,
            size: stat.size,
            updatedAt: stat.mtime.toISOString(),
          };
        })
        .sort((a, b) => (a.key < b.key ? 1 : -1));
    },
    async remove(key) {
      const target = full(key);
      if (fs.existsSync(target)) fs.unlinkSync(target);
    },
  };
}

function supabaseDriver() {
  const url = (process.env.SUPABASE_URL ?? '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  const bucket = process.env.BACKUP_BUCKET ?? 'wasel-backups';
  if (!url || !key) {
    throw new Error(
      'تخزين Supabase يحتاج SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY (مفتاح service role لا anon)',
    );
  }
  const objectUrl = (objectKey) =>
    `${url}/storage/v1/object/${encodeURIComponent(bucket)}/${objectKey.split('/').map(encodeURIComponent).join('/')}`;
  const headers = { Authorization: `Bearer ${key}`, apikey: key };

  return {
    kind: 'supabase',
    location: `${url} · bucket ${bucket}`,
    async put(objectKey, buffer, contentType = 'application/octet-stream') {
      const response = await fetch(objectUrl(objectKey), {
        method: 'POST',
        headers: { ...headers, 'Content-Type': contentType, 'x-upsert': 'true' },
        body: buffer,
      });
      if (!response.ok) {
        throw new Error(`رفع النسخة إلى Supabase فشل (${response.status}): ${await response.text()}`);
      }
      return { key: objectKey, size: buffer.length };
    },
    async get(objectKey) {
      const response = await fetch(objectUrl(objectKey), { headers });
      if (!response.ok) {
        throw new Error(`تنزيل النسخة من Supabase فشل (${response.status}): ${await response.text()}`);
      }
      return Buffer.from(await response.arrayBuffer());
    },
    async list(prefix = '') {
      const response = await fetch(`${url}/storage/v1/object/list/${encodeURIComponent(bucket)}`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefix, limit: 1000, sortBy: { column: 'name', order: 'desc' } }),
      });
      if (!response.ok) {
        throw new Error(`قراءة قائمة النسخ من Supabase فشلت (${response.status}): ${await response.text()}`);
      }
      const rows = await response.json();
      return (Array.isArray(rows) ? rows : [])
        .filter((row) => row && typeof row.name === 'string' && !row.id === false)
        .map((row) => ({
          key: (prefix ? `${prefix.replace(/\/+$/, '')}/` : '') + row.name,
          size: Number(row?.metadata?.size ?? 0),
          updatedAt: row?.updated_at ?? row?.created_at ?? null,
        }))
        .sort((a, b) => (a.key < b.key ? 1 : -1));
    },
    async remove(objectKey) {
      const response = await fetch(objectUrl(objectKey), { method: 'DELETE', headers });
      if (!response.ok && response.status !== 404) {
        throw new Error(`حذف نسخة قديمة من Supabase فشل (${response.status}): ${await response.text()}`);
      }
    },
  };
}

function openStorage(kind = process.env.BACKUP_STORAGE ?? 'local') {
  if (kind === 'supabase') return supabaseDriver();
  if (kind === 'local') return localDriver();
  throw new Error(`تخزين غير معروف: ${kind} (المتاح: local أو supabase)`);
}

module.exports = { openStorage };
