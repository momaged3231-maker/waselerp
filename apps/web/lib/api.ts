// API base: prefer the build-time env override; otherwise resolve against the
// device that loaded the page, so LAN browsers (tablet on the shop floor,
// another PC) can reach the API on the server host instead of their own
// localhost.
export const API_BASE =
  process.env.NEXT_PUBLIC_API_BASE ??
  (typeof window !== 'undefined'
    ? (isPreviewDeployment(window.location.hostname)
      // A Vercel preview build carries no NEXT_PUBLIC_API_BASE, so it used to
      // fall back to http://<preview-host>:4000/api and could never reach the
      // API — which is why no pull request could be checked before merging.
      // Preview deployments of this team's projects point at the deployed API;
      // a build that does carry the variable never reaches this branch.
      ? 'https://waselerp.vercel.app/api'
      : `http://${window.location.hostname}:4000/api`)
    : 'http://localhost:4000/api');

/** `<project>-<hash>-<team>.vercel.app` is a preview deployment, never production. */
function isPreviewDeployment(hostname: string): boolean {
  return /-projects\.vercel\.app$/i.test(hostname);
}

export type BranchInfo = { branchId: number; code: string; name: string };
export type UserInfo = {
  userId: number; userName: string; fullName: string;
  defaultBranchId: number | null; isCashier: boolean; isSalesRep: boolean; maxDiscountPct: number;
  isPlatformAdmin?: boolean;
};

/** The company a session belongs to (null for the platform super admin). */
export type TenantInfo = { id: number; code: string; name: string; status: string };

export type Session = {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  user: UserInfo;
  permissions: string[];
  branches: BranchInfo[];
  activeBranchId: number | null;
  tenant?: TenantInfo | null;
};

const STORAGE_KEY = 'wasel.session';

export function loadSession(): Session | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

export function saveSession(session: Session | null) {
  if (typeof window === 'undefined') return;
  if (session) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  else window.localStorage.removeItem(STORAGE_KEY);
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function apiFetch<T = any>(
  path: string,
  options: { method?: string; body?: any; branchId?: number | null } = {},
): Promise<T> {
  const session = loadSession();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (session?.accessToken) headers.Authorization = `Bearer ${session.accessToken}`;
  const branchId = options.branchId ?? session?.activeBranchId;
  if (branchId) headers['x-branch-id'] = String(branchId);

  const response = await fetch(`${API_BASE}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
    cache: 'no-store',
  });

  if (response.status === 401 && session?.refreshToken) {
    const refreshed = await tryRefresh(session.refreshToken);
    if (refreshed) {
      const retry = await fetch(`${API_BASE}${path}`, {
        method: options.method ?? 'GET',
        headers: { ...headers, Authorization: `Bearer ${refreshed.accessToken}` },
        body: options.body ? JSON.stringify(options.body) : undefined,
        cache: 'no-store',
      });
      if (retry.ok) return retry.json();
    }
    saveSession(null);
    if (typeof window !== 'undefined') window.location.href = '/login/';
    throw new ApiError('انتهت الجلسة، سجل دخول من جديد', 401);
  }

  if (!response.ok) {
    let message = `خطأ ${response.status}`;
    const body = await response.json().catch(() => ({}));
    message = body.message ?? message;
    if (Array.isArray(body.message)) message = body.message.join(' • ');
    throw new ApiError(message, response.status);
  }

  if (response.status === 204) return undefined as T;
  return response.json();
}

async function tryRefresh(refreshToken: string): Promise<Session | null> {
  try {
    const response = await fetch(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });
    if (!response.ok) return null;
    const data = await response.json();
    const current = loadSession();
    if (!current) return null;
    const next: Session = { ...current, accessToken: data.accessToken, expiresAt: data.expiresAt };
    saveSession(next);
    return next;
  } catch {
    return null;
  }
}

export function hasPermission(permissions: string[] | undefined, code: string): boolean {
  if (!permissions?.length) return false;
  return permissions.includes(code);
}

export function formatMoney(value: number | string | null | undefined, currency = 'ج.م'): string {
  const number = Number(value ?? 0);
  return `${number.toLocaleString('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
}

/**
 * Formats a calendar date. A `YYYY-MM-DD` value is rendered literally (no
 * timezone shift); an instant is rendered in `timeZone` or the device zone.
 */
export function formatDate(value: string | Date | null | undefined, timeZone?: string): string {
  if (!value) return '';
  if (typeof value === 'string') {
    const text = value.trim();
    const pure = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (pure) {
      return new Intl.DateTimeFormat('ar-EG', {
        timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(new Date(Date.UTC(Number(pure[1]), Number(pure[2]) - 1, Number(pure[3]))));
    }
  }
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('ar-EG', {
      ...(timeZone && timeZone.trim() ? { timeZone } : {}),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return date.toLocaleDateString('ar-EG');
  }
}
