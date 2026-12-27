/* Shared helpers for the UI mirror of the API test suites. */
import { expect, type Page } from '@playwright/test';

export const API = process.env.E2E_API_BASE ?? 'http://127.0.0.1:4000/api';
export const MUTATING = process.env.E2E_MUTATING === '1';
export const MAIN_CODE = process.env.E2E_COMPANY_CODE ?? 'MAIN';
export const ADMIN = process.env.E2E_ADMIN_USER ?? 'admin';
export const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? 'admin123';
export const PLATFORM_USER = process.env.E2E_PLATFORM_USER ?? 'superadmin';
export const PLATFORM_PASSWORD = process.env.E2E_PLATFORM_PASSWORD ?? 'Platform#2026';

export type Session = {
  accessToken: string;
  refreshToken?: string;
  user: any;
  permissions: string[];
  branches: any[];
  activeBranchId: number;
  tenant: any;
  companyCode?: string;
};

/** Direct API calls — the same ones the API smoke tests assert on. */
export async function api<T = any>(
  method: string,
  path: string,
  body?: any,
  token?: string,
  branchId?: number,
): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (branchId) headers['x-branch-id'] = String(branchId);
  const response = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) {
    const error = new Error(`${method} ${path} → ${response.status}: ${JSON.stringify(data)}`) as any;
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data as T;
}

/** Logs in through the API (setup for tests whose subject is a different screen). */
export async function loginApi(
  userName: string,
  password: string,
  companyCode?: string,
): Promise<Session> {
  return api<Session>('POST', '/auth/login', { userName, password, companyCode: companyCode ?? '' });
}

/** Logs in through the login FORM — the UI side of the API login checks. */
export async function loginViaUI(
  page: Page,
  { code = MAIN_CODE, userName = ADMIN, password = ADMIN_PASSWORD } = {},
) {
  await page.goto('/login');
  // Fill the code last — some browsers autofill the other fields after a
  // re-render and clear a code typed too early.
  await page.getByLabel('اسم المستخدم').fill(userName);
  await page.getByLabel('كلمة المرور').fill(password);
  await page.getByLabel('كود الشركة').fill(code);
  await page.getByRole('button', { name: 'تسجيل الدخول' }).click();
  const branchPicker = page.getByText('اختر الفرع الذي تريد العمل عليه');
  await expect(branchPicker.or(page.getByRole('heading', { name: 'لوحة المعلومات' }))).toBeVisible({ timeout: 20_000 });
  if (await branchPicker.isVisible()) {
    await page.getByRole('button').filter({ hasText: /MAIN|الفرع الرئيسي/ }).first().click();
  }
  await expect(page.getByRole('heading', { name: 'لوحة المعلومات' })).toBeVisible({ timeout: 30_000 });
}

/** Puts a session in localStorage before the app loads (fast setup). */
export async function injectSession(page: Page, session: Session) {
  await page.addInitScript(
    (s) => window.localStorage.setItem('wasel.session', JSON.stringify(s)),
    session,
  );
}

export function suffix() {
  return Date.now().toString().slice(-7);
}

/** Creates a stocked item directly in the API — the UI then only displays it. */
export async function makeItem(token: string, branchId: number, code: string, price = 100) {
  const units = await api<any[]>('GET', '/catalog/units', undefined, token, branchId);
  const pcs = units.find((u) => u.code === 'PCS') ?? units[0];
  return api<any>('POST', '/items', {
    code, name: `صنف المرآة ${code}`, baseUnitId: pcs.unitId,
    costPrice: price / 2, sellPrice: price, vatPct: 14, reorderPoint: 1, isActive: true,
  }, token, branchId);
}

export async function stockItem(token: string, branchId: number, itemId: number, quantity = 20) {
  const warehouses = await api<any[]>('GET', '/catalog/warehouses', undefined, token, branchId);
  const wh = warehouses.find((w) => Number(w.branchId) === Number(branchId)) ?? warehouses[0];
  let supplier = (await api<any[]>('GET', '/parties?type=2&pageSize=5', undefined, token, branchId))[0];
  if (!supplier) {
    supplier = await api<any>('POST', '/parties', {
      name: `مورد المرآة ${suffix()}`, partyType: 2, phone: '01000000000',
    }, token, branchId);
  }
  const order = await api<any>('POST', '/orders', {
    orderType: 2, partyId: supplier.partyId, warehouseId: wh.warehouseId,
    expectedDate: new Date().toISOString().slice(0, 10),
    lines: [{ itemId, unitId: 1, quantity, unitPrice: 50, taxPct: 14 }],
  }, token, branchId);
  await api('POST', `/orders/${order.orderId}/status`, { status: 2 }, token, branchId);
  const detail = await api<any>('GET', `/orders/${order.orderId}`, undefined, token, branchId);
  const receipt = await api<any>('POST', '/purchases/receipts', {
    orderId: order.orderId, warehouseId: wh.warehouseId,
    receivedBy: 1, inspectedBy: 1,
    receiptDate: new Date().toISOString().slice(0, 10),
    lines: (detail.lines ?? []).map((line: any) => ({
      orderLineId: line.lineId ?? line.orderLineId, acceptedQty: Number(line.quantity),
    })),
    clientRequestId: `mirror-grn-${itemId}-${suffix()}`,
  }, token, branchId);
  return receipt;
}

/** The API's own assertion, reused to prove what the UI shows is real. */
export async function balanceOf(token: string, branchId: number, itemId: number) {
  const rows = await api<any[]>('GET', '/inventory/balances', undefined, token, branchId);
  return Number((rows.find((r) => Number(r.itemId) === Number(itemId)) ?? {}).onHandQty ?? 0);
}
