/**
 * F9 — which browser origins may call the API.
 *
 * `FRONTEND_URL` used to be a single exact origin, so a Vercel preview build
 * (a new subdomain on every push) could never call the API from a browser, and
 * no pull request could be checked before it was merged. It now takes a
 * comma-separated list, and an entry may contain `*` for one or more characters
 * so a project's preview subdomains are covered without listing each one.
 *
 * An entry with no `*` is matched exactly, so a single-origin configuration
 * behaves exactly as it did before, and an unset `FRONTEND_URL` still allows
 * any origin (the local development default).
 */

/** This team's Vercel preview deployments: `<project>-<hash>-<team>.vercel.app`. */
const PREVIEW_ORIGIN_PATTERNS = ['https://*-momaged3231-1245s-projects.vercel.app'];

export function parseAllowedOrigins(raw: string | null | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * The configured origins plus the preview deployments of this team's projects.
 *
 * With nothing configured the list stays empty, and an empty list means "allow
 * any origin" — the local development default, unchanged.
 */
export function allowedOrigins(raw: string | null | undefined = process.env.FRONTEND_URL): string[] {
  const configured = parseAllowedOrigins(raw);
  if (!configured.length) return [];
  return [...configured, ...PREVIEW_ORIGIN_PATTERNS];
}

/**
 * True when a request from `origin` may read the response.
 *
 * A request with no `Origin` header — curl, a server-to-server call, the print
 * agent — is not a browser cross-origin request and is not subject to CORS.
 */
export function isOriginAllowed(origin: string | null | undefined, allowed: string[]): boolean {
  if (!allowed.length) return true;
  if (!origin) return true;
  const target = normalize(origin);
  if (!target) return false;
  return allowed.some((pattern) => matches(target, normalize(pattern)));
}

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\/+$/, '');
}

function matches(origin: string, pattern: string): boolean {
  if (!pattern) return false;
  if (pattern === origin) return true;
  if (!pattern.includes('*')) return false;
  const body = pattern
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]*');
  return new RegExp(`^${body}$`).test(origin);
}
