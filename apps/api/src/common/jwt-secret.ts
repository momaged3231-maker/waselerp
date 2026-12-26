import { ConfigService } from '@nestjs/config';

/**
 * F6 — the API used to fall back to a signing secret written in this
 * repository when JWT_SECRET was missing, so anyone who can read the code
 * could mint a token the server accepted. A published secret is not a weak
 * secret, it is no secret at all: the process now refuses to start instead.
 */
export const MIN_JWT_SECRET_LENGTH = 32;

/** Values that shipped in the repository (or its docs) and are therefore public. */
const PUBLISHED_SECRETS = new Set([
  'wasel-dev-secret-change-me',
  'wasel-agent-secret-2026',
  'wasel-local-agent',
  'ci-secret-not-for-production',
  'changeme',
  'change-me',
  'secret',
  'jwt-secret',
]);

export function resolveJwtSecret(config: ConfigService): string {
  const value = String(config.get<string>('JWT_SECRET') ?? '').trim();
  if (!value) {
    throw new Error(
      'JWT_SECRET غير مضبوط — يجب ضبط سرّ توقيع خاص بهذه النسخة (32 حرفًا على الأقل) قبل تشغيل الـAPI. '
      + 'JWT_SECRET is not set: the API refuses to start without a private signing secret.',
    );
  }
  if (PUBLISHED_SECRETS.has(value.toLowerCase())) {
    throw new Error(
      'JWT_SECRET يستخدم قيمة منشورة في المستودع — أي شخص يقرأ الكود يستطيع تزوير توكن. '
      + 'Set a private JWT_SECRET; the value in the repository is public and is refused.',
    );
  }
  if (value.length < MIN_JWT_SECRET_LENGTH) {
    throw new Error(
      `JWT_SECRET أقصر من ${MIN_JWT_SECRET_LENGTH} حرفًا — استخدم سرًّا أطول. `
      + `JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters.`,
    );
  }
  return value;
}
