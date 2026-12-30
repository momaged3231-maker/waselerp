import {
  Body, Controller, ForbiddenException, Get, Injectable, Module, Param, ParseIntPipe, Post, Put, Query,
  BadRequestException, Req, Res,
} from '@nestjs/common';
import { Response, Request } from 'express';
import { PoolClient } from 'pg';
import { DatabaseService } from '../../common/database/database.service';
import { applyMovement, getWarehouseCost, toBaseUnits, MoveType } from '../../common/stock';
import { getBooleanSetting, assertClientRequestId } from '../../common/settings';
import { asIsoDate, dateParam, todayIso } from '../../common/dates';
import { resolveTaxCategory } from '../../common/tax';
import { companyCurrency, resolveDocumentCurrency, toBase, round4 } from '../../common/currency';
import { postInvoiceJournal, resolveMapping, resolvePeriod, reverseJournal } from '../../common/posting';
import { logActivity } from '../../common/audit';
import { resolvePrices, asRunner } from '../../common/pricing';
import { getEffectivePrice } from '../../common/price-list-versions';
import { resolvePriceListId } from '../../common/price-list-resolver';
import {
  AuthUser, CurrentBranch, CurrentUser, RequireAnyPermission, RequirePermissions,
} from '../../common/security';
import { LiveEventsService } from '../events/live-events.service';
import { EventsModule } from '../events/events.slice';

export interface CartLineInput {
  itemId: number;
  unitId: number;
  quantity: number;
  unitPrice: number;
  discountPct?: number;
  taxPct?: number;
  serialNo?: string;
  expiryDate?: string;
  notes?: string;
  /** A giveaway: the customer pays nothing but the stock still leaves. */
  isGift?: boolean;
  /** Modifier (extra) attached to another line of the same invoice. */
  parentLineIndex?: number;
  /** B5.2 — original sale line id this return line refers to (per-line qty budget). */
  parentLineId?: number;
  /** B5.3 — damaged portion of a sales return (rest goes back to sellable stock). */
  damagedQty?: number;
  /** SALES-026 — per-line tax category (falls back to item → party → default). */
  taxCategoryId?: number | null;
  /** B5.4 — pre-tax settlement amount of a credit note on the referenced line. */
  settleAmount?: number;
  /** The modifier this line belongs to (for the maximum quantity check). */
  modifierId?: number;
}

export interface InvoicePaymentInput {
  method?: number;          // 1 cash, 2 card, 3 bank transfer, 4 wallet, 5 cheque
  amount: number;
  cashAccountId?: number;
  referenceNo?: string;
  notes?: string;
}

export interface InvoiceInput {
  invoiceType: number;     // 1 sales, 2 purchase, 3 sales return, 4 purchase return
  branchId?: number;
  warehouseId: number;
  partyId?: number;
  repId?: number;
  /** Document timestamp (date + clock). Displayed on the invoice/receipt. */
  invoiceDate?: string;
  /** F2 — payment due date (`YYYY-MM-DD`); defaults to the document date plus the party's terms. */
  dueDate?: string;
  /** Accounting/business date (`YYYY-MM-DD`); defaults to the date part of invoiceDate. */
  businessDate?: string;
  paymentType: number;     // 1 cash, 2 credit, 3 mixed
  cashAccountId?: number;
  paidAmount?: number;
  /** Several payments on one invoice (cash + card + wallet…). */
  payments?: InvoicePaymentInput[];
  discountPct?: number;
  discountAmount?: number;
  /** Promotional coupon code — applied on top of the line discounts. */
  couponCode?: string;
  /** 1 counter, 2 delivery, 3 takeaway, 4 room/table. */
  orderType?: number;
  deliveryAddress?: string;
  deliveryFee?: number;
  /** Restaurant service charge (per guest). */
  serviceCharge?: number;
  driverName?: string;
  driverPhone?: string;
  tableRef?: string;
  parentInvoiceId?: number;
  /** B2/D-18: optional GRN receipt lines to match against this purchase invoice. */
  receiptLinks?: { receiptLineId: number; qty: number }[];
  /** B5.1: optional credit-limit override (requires sales.approve_over_credit + reason). */
  creditOverrideReason?: string;
  lines: CartLineInput[];
  notes?: string;
  clientRequestId?: string;
  /** PURCH-035 — supplier e-invoice evidence (purchase invoices only). */
  supplierEInvoiceUuid?: string;
  supplierTaxRegistration?: string;
  /**
   * F4 — the currency the document is issued in (defaults to the company base
   * currency). `exchangeRate` is base units per 1 unit of that currency; when
   * omitted the rate of the document date is used.
   */
  currencyCode?: string;
  exchangeRate?: number;
  /** SALES-022 — price list whose active version supplies prices for this invoice. */
  priceListId?: number;
}

const TYPE_MOVE: Record<number, MoveType> = {
  1: 'sales', 2: 'purchase', 3: 'salesReturn', 4: 'purchaseReturn',
  5: 'adjustment', // B5.3 gift/sample return — stock in, zero value
};

const TYPE_PREFIX: Record<number, string> = { 1: 'S', 2: 'P', 3: 'SR', 4: 'PR', 5: 'GR', 6: 'CN' };

/** GAP-01 Part A — typed audit action for posted invoices (one action per financial type). */
const INVOICE_POST_ACTION: Record<number, string> = {
  1: 'invoice.post.sale',
  2: 'invoice.post.purchase',
  3: 'invoice.post.return_sale',
  4: 'invoice.post.return_purchase',
  5: 'invoice.post.gift_return',
  6: 'invoice.post.credit_note',
};

/** Money is rounded to two decimals — the ledger has no room for fractions of a piastre. */
const round2 = (value: number) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const round6 = (value: number) => Math.round((Number(value) + Number.EPSILON) * 1e6) / 1e6;

@Injectable()
export class SalesService {
  constructor(private readonly db: DatabaseService, private readonly live: LiveEventsService) {}

  /**
   * Company identity + receipt/print presentation settings, readable by any POS/sales user.
   * The raw app_settings table is admin-only; printed output needs the same values.
   * All presentation booleans default to visible; numbers are clamped to sane ranges.
   *
   * D2 station profiles: when `profileId` is given (and belongs to the caller's branch)
   * the profile overrides the global settings — printer name, paper size, copies,
   * kitchen ticket and the four receipt show/hide flags (NULL = keep global).
   * An unknown/foreign profileId is silently ignored so receipts always print.
   */
  async printContext(profileId?: number, branchId?: number) {
    const rows = await this.db.query<{ setting_key: string; setting_value: string | null }>(
      `SELECT setting_key, setting_value FROM app_settings WHERE setting_key = ANY($1::text[])`,
      [['CompanyName', 'CompanyPhone', 'CompanyAddress', 'TaxNumber',
        'CompanyLogoUrl', 'CompanySignatureUrl',
        'InvoiceFooter', 'ShowTaxOnReceipt', 'TaxName',
        'ReceiptShowBranchName', 'ReceiptShowPartyName', 'ReceiptShowTotals',
        'ReceiptCopies', 'ReceiptPaperSize', 'KitchenTicketEnabled', 'KitchenTicketCopies', 'KitchenPrinterName',
        'DefaultPaymentType', 'AutoPrintReceipt', 'DefaultOrderType',
        'KitchenTicketShowPrice', 'KitchenTicketPerCategory', 'KitchenDisplayAutoRefresh',
        'RestaurantAutoPay', 'RestaurantDefaultTableCount', 'RestaurantHideHall', 'RestaurantHideDelivery', 'RestaurantsEnabled']],
    );
    const map = new Map(rows.map((row) => [row.setting_key, row.setting_value]));
    const value = (key: string) => map.get(key) ?? '';
    const bool = (key: string, fallback = true) => {
      const raw = (value(key) || (fallback ? 'true' : 'false')).trim().toLowerCase();
      return raw !== 'false' && raw !== '0';
    };
    const int = (key: string, min: number, max: number, fallback: number) => {
      const n = Number(value(key));
      if (!Number.isFinite(n)) return fallback;
      return Math.min(max, Math.max(min, Math.trunc(n)));
    };
    const paperSize = ['thermal80', 'thermal58', 'a5', 'a4'].includes(value('ReceiptPaperSize'))
      ? value('ReceiptPaperSize')
      : 'thermal80';
    const defaultPaymentType = [1, 2, 3].includes(Number(value('DefaultPaymentType')))
      ? Number(value('DefaultPaymentType'))
      : 1;
    const ctx = {
      companyName: value('CompanyName'),
      companyPhone: value('CompanyPhone'),
      companyAddress: value('CompanyAddress'),
      taxNumber: value('TaxNumber'),
      // F10 — empty means the printed invoice is exactly what it was before.
      companyLogoUrl: value('CompanyLogoUrl'),
      companySignatureUrl: value('CompanySignatureUrl'),
      logoUrl: value('CompanyLogoUrl'),
      signatureUrl: value('CompanySignatureUrl'),
      invoiceFooter: value('InvoiceFooter') || 'شكراً لتعاملكم معنا',
      showTaxOnReceipt: bool('ShowTaxOnReceipt', true),
      taxName: value('TaxName') || 'الضريبة',
      receiptShowBranchName: bool('ReceiptShowBranchName', true),
      receiptShowPartyName: bool('ReceiptShowPartyName', true),
      receiptShowTotals: bool('ReceiptShowTotals', true),
      receiptCopies: int('ReceiptCopies', 1, 5, 1),
      receiptPaperSize: paperSize,
      kitchenTicketEnabled: bool('KitchenTicketEnabled', false),
      kitchenTicketCopies: int('KitchenTicketCopies', 1, 3, 1),
      kitchenPrinterName: value('KitchenPrinterName'),
      kitchenTicketShowPrice: bool('KitchenTicketShowPrice', false),
      kitchenTicketPerCategory: bool('KitchenTicketPerCategory', false),
      kitchenDisplayAutoRefresh: bool('KitchenDisplayAutoRefresh', true),
      restaurantAutoPay: bool('RestaurantAutoPay', false),
      restaurantDefaultTableCount: int('RestaurantDefaultTableCount', 1, 99, 20),
      restaurantHideHall: bool('RestaurantHideHall', false),
      restaurantHideDelivery: bool('RestaurantHideDelivery', false),
      restaurantsEnabled: bool('RestaurantsEnabled', true),
      defaultPaymentType,
      autoPrintReceipt: bool('AutoPrintReceipt', true),
      defaultOrderType: [1, 2, 3, 4].includes(Number(value('DefaultOrderType')))
        ? Number(value('DefaultOrderType'))
        : 1,
      profileId: null as number | null,
      profileName: null as string | null,
      defaultPrinter: '',
      autoOpenDrawer: true,
      receiptWidth: 42,
    };
    if (profileId && branchId) {
      const profile = await this.db.one<any>(
        `SELECT profile_id, name, default_printer, paper_size, receipt_copies, auto_open_drawer,
                receipt_width, kitchen_ticket_enabled, kitchen_ticket_copies, kitchen_printer_name,
                show_tax_on_receipt, receipt_show_branch_name, receipt_show_party_name, receipt_show_totals,
                logo_url, signature_url
           FROM print_profiles
          WHERE profile_id = $1::int AND branch_id = $2::int`,
        [profileId, branchId],
      );
      if (profile) {
        ctx.profileId = Number(profile.profile_id);
        ctx.profileName = profile.name;
        ctx.defaultPrinter = profile.default_printer ?? '';
        ctx.receiptPaperSize = ['thermal80', 'thermal58', 'a5', 'a4'].includes(profile.paper_size)
          ? profile.paper_size
          : ctx.receiptPaperSize;
        ctx.receiptCopies = Math.min(5, Math.max(1, Number(profile.receipt_copies) || ctx.receiptCopies));
        ctx.autoOpenDrawer = profile.auto_open_drawer ?? ctx.autoOpenDrawer;
        ctx.receiptWidth = Math.min(48, Math.max(20, Number(profile.receipt_width) || ctx.receiptWidth));
        if (profile.kitchen_ticket_enabled !== null && profile.kitchen_ticket_enabled !== undefined) {
          ctx.kitchenTicketEnabled = !!profile.kitchen_ticket_enabled;
        }
        ctx.kitchenTicketCopies = Math.min(3, Math.max(1, Number(profile.kitchen_ticket_copies) || ctx.kitchenTicketCopies));
        if (profile.kitchen_printer_name !== null && profile.kitchen_printer_name !== undefined) {
          ctx.kitchenPrinterName = profile.kitchen_printer_name;
        }
        // A profile image replaces the company one only when it is set.
        if (profile.logo_url) ctx.logoUrl = profile.logo_url;
        if (profile.signature_url) ctx.signatureUrl = profile.signature_url;
        if (profile.show_tax_on_receipt !== null && profile.show_tax_on_receipt !== undefined) {
          ctx.showTaxOnReceipt = !!profile.show_tax_on_receipt;
        }
        if (profile.receipt_show_branch_name !== null && profile.receipt_show_branch_name !== undefined) {
          ctx.receiptShowBranchName = !!profile.receipt_show_branch_name;
        }
        if (profile.receipt_show_party_name !== null && profile.receipt_show_party_name !== undefined) {
          ctx.receiptShowPartyName = !!profile.receipt_show_party_name;
        }
        if (profile.receipt_show_totals !== null && profile.receipt_show_totals !== undefined) {
          ctx.receiptShowTotals = !!profile.receipt_show_totals;
        }
      }
    }
    return ctx;
  }

  /** Sales representatives active in the system (used by POS to assign repId). */
  reps() {
    return this.db.query(
      `SELECT user_id AS "userId", full_name AS "fullName", user_name AS "userName", commission_pct AS "commissionPct"
         FROM users
        WHERE is_active = true AND is_sales_rep = true
        ORDER BY full_name`,
    );
  }

  async create(dto: InvoiceInput, user: AuthUser, branchId: number, ip: string, editOf?: number) {
    await assertClientRequestId(this.db, dto);
    if (!dto.lines?.length) throw new BadRequestException('لا توجد أصناف في الفاتورة');

    let invoiceType = Number(dto.invoiceType ?? 1);
    if (![1, 2, 3, 4, 5, 6].includes(invoiceType)) throw new BadRequestException('نوع الفاتورة غير صحيح');
    let isPurchase = invoiceType === 2 || invoiceType === 4;
    let isReturn = invoiceType === 3 || invoiceType === 4;
    // B5.3 — type 5 = gift/sample return.
    const isGiftReturn = invoiceType === 5;
    // B5.4 — type 6 = sales credit note: financial-only (no stock / COGS / cash).
    const isCreditNote = invoiceType === 6;

    // Editing an invoice: the permission follows the invoice that is edited.
    if (editOf) {
      const existing = await this.db.one<any>(
        'SELECT invoice_id, invoice_type FROM invoices WHERE invoice_id = $1::bigint',
        [editOf],
      );
      if (!existing) throw new BadRequestException('الفاتورة غير موجودة');
      invoiceType = Number(existing.invoice_type);
      isPurchase = invoiceType === 2 || invoiceType === 4;
      isReturn = invoiceType === 3 || invoiceType === 4;
    }

    // The route accepts sales and purchases; the document type decides the permission.
    const allowed = isPurchase
      ? user.permissions.includes('purchases.manage')
      : user.permissions.includes('sales.manage') || user.permissions.includes('pos.operate');
    if (!allowed) throw new ForbiddenException('ليس لديك صلاحية لهذا النوع من الفواتير');

    for (const line of dto.lines) {
      if (!line.itemId || !line.unitId) throw new BadRequestException('بيانات الصنف غير كاملة');
      if (!(Number(line.quantity) > 0)) throw new BadRequestException('الكمية يجب أن تكون أكبر من صفر');
    }
    // B5.3 — a gift/sample return is a stock adjustment and MUST carry a memo reason.
    if (isGiftReturn && !(dto.notes ?? '').trim()) {
      throw new BadRequestException('سبب تسوية الهدية إلزامي');
    }
    // B5.4 — a credit note is a reason-bearing financial document.
    if (isCreditNote && !(dto.notes ?? '').trim()) {
      throw new BadRequestException('سبب إشعار الدائن إلزامي');
    }

    // Server-side discount cap (the POS cap alone can be bypassed by calling the API directly).
    const maxDiscount = Number(user.maxDiscountPct ?? 0);
    if (maxDiscount < 100) {
      if (Number(dto.discountPct ?? 0) > maxDiscount + 0.0001) {
        throw new BadRequestException(`الخصم يتجاوز الحد المسموح لك (${maxDiscount}%)`);
      }
      for (const line of dto.lines) {
        if (Number(line.discountPct ?? 0) > maxDiscount + 0.0001) {
          throw new BadRequestException(`خصم أحد السطور يتجاوز الحد المسموح لك (${maxDiscount}%)`);
        }
      }
    }

    // GAP-06: idempotency key (null/undefined/empty => no dedupe).
    // Fast path: retry after committed request — short-circuit before validations
    // that depend on state mutated by the original (stock/credit/balances).
    // Race path: catch UNIQUE 23505 on insert remains the authoritative guard.
    const clientRequestId = String(dto.clientRequestId ?? '').trim() || null;
    if (clientRequestId) {
      const existing = await this.db.one<any>(
        `SELECT invoice_id AS "invoiceId", invoice_no AS "invoiceNo", total_amount AS "totalAmount",
                paid_amount AS "paidAmount", (total_amount - paid_amount) AS "remaining",
                parent_invoice_id AS "parentInvoiceId"
           FROM invoices WHERE client_request_id = $1`,
        [clientRequestId],
      );
      if (existing) return { ...existing, duplicate: true };
    }

    const effectiveBranch = dto.branchId ?? branchId;

    // A body-level branch must still be one the user is allowed to use.
    if (dto.branchId && user.branchIds.length && !user.branchIds.includes(Number(dto.branchId))) {
      throw new ForbiddenException('هذا الفرع غير مسموح لك');
    }

    // TD-17 — hard block on fully-expired tracked items. Run OUTSIDE the invoice
    // transaction so the audit row survives the rollback (separate committed
    // insert; no nested transaction while the outer client is still active).
    if (!isPurchase && !isReturn && !isCreditNote && !isGiftReturn) {
      for (const line of dto.lines) {
        if (line.isGift) continue;
        const item = await this.db.one<any>('SELECT name, track_expiry, base_unit_id FROM items WHERE item_id=$1::int', [line.itemId]);
        if (!item?.track_expiry) continue;
        const bal = await this.db.one<any>(
          'SELECT COALESCE(on_hand_qty,0) AS q FROM item_warehouse_qty WHERE item_id=$1::int AND warehouse_id=$2::int AND unit_id=$3::int',
          [line.itemId, dto.warehouseId, item.base_unit_id],
        );
        const qty = Number(bal?.q ?? 0);
        if (qty <= 0.000001) continue;
        const valid = await this.db.one<{ c: number }>(
          `SELECT COUNT(*)::int AS c FROM stock_movements
            WHERE item_id=$1::int AND warehouse_id=$2::int AND unit_id=$3::int
              AND move_type IN (1,3,5,7,9,10)
              AND expiry_date IS NOT NULL AND expiry_date >= CURRENT_DATE`,
          [line.itemId, dto.warehouseId, item.base_unit_id],
        );
        if (Number(valid?.c ?? 0) === 0) {
          await this.db.query(
            `INSERT INTO activity_log (user_id, branch_id, action, entity, entity_id, details, ip_address)
             VALUES ($1::int,$2::int,'inventory.expiry_blocked','item',$3::text,$4::text,$5::text)`,
            [user.userId, effectiveBranch, String(line.itemId),
              `الصنف «${item.name}» منتهي الصلاحية بالكامل — لا يمكن البيع. راجع المخزون (المتوفر ${qty})`, ip ?? null],
          );
          throw new BadRequestException(`الصنف «${item.name}» منتهي الصلاحية بالكامل — لا يمكن البيع. راجع المخزون`);
        }
      }
    }

    try {
      return await this.db.transaction(async (client) => {
      // Sales rep may be mandatory (settings: RequireRepOnSale) — sales types only.
      if (!isPurchase && !dto.repId) {
        const repRequired = await getBooleanSetting(client, 'RequireRepOnSale', false);
        if (repRequired) {
          throw new BadRequestException('المندوب إلزامي عند تسجيل الفاتورة — حدده من خانة «المندوب» أو عطّل «طلب المندوب إلزامي» من الإعدادات');
        }
      }

      // Customer may be mandatory (settings: RequireCustomerOnSale) — sales types only.
      // Table orders (orderType 4) are anonymous by nature, so the guard never applies to them.
      if (!isPurchase && Number(dto.orderType) !== 4 && !dto.partyId) {
        const customerRequired = await getBooleanSetting(client, 'RequireCustomerOnSale', false);
        if (customerRequired) {
          throw new BadRequestException('تحديد العميل إلزامي عند تسجيل الفاتورة — اختر العميل أو عطّل «طلب تحديد العميل» من الإعدادات');
        }
      }

      // The whole restaurant unit can be disabled («الإعدادات ← مطاعم»): refuse table orders outright.
      if (!isPurchase && Number(dto.orderType) === 4) {
        const restaurantsEnabled = await getBooleanSetting(client, 'RestaurantsEnabled', true);
        if (!restaurantsEnabled) {
          throw new BadRequestException('وحدة المطاعم معطلة من «الإعدادات ← مطاعم» — فعّلها أولًا لإصدار طلب صالة');
        }
      }

      // Order types hidden by settings («مطعم» tab): hall mode and delivery can be disabled per site.
      if (!isPurchase && Number(dto.orderType) === 4) {
        const hideHall = await getBooleanSetting(client, 'RestaurantHideHall', false);
        if (hideHall) {
          throw new BadRequestException('نظام الصالة مُخفى من الإعدادات — فعّله من «الإعدادات ← مطاعم»');
        }
      }
      if (!isPurchase && Number(dto.orderType) === 2) {
        const hideDelivery = await getBooleanSetting(client, 'RestaurantHideDelivery', false);
        if (hideDelivery) {
          throw new BadRequestException('نظام التوصيل مُخفى من الإعدادات — فعّله من «الإعدادات ← مطاعم»');
        }
      }

      // Block selling below cost (settings: BlockBelowCostSale) — sales types only.
      if (!isPurchase) {
        const blockBelowCost = await getBooleanSetting(client, 'BlockBelowCostSale', false);
        if (blockBelowCost) {
          const itemIds = [...new Set(dto.lines.map((line) => Number(line.itemId)).filter((n) => Number.isFinite(n) && n > 0))];
          if (itemIds.length) {
            const itemRows = await client.query<any>(
              `SELECT item_id, name FROM items WHERE item_id = ANY($1::int[])`,
              [itemIds],
            );
            const nameById = new Map(itemRows.rows.map((row: any) => [Number(row.item_id), String(row.name)]));
            // TD-13 — the floor is the warehouse/unit weighted average, not the
            // item-card cost price. No stock row (or zero average) = no floor.
            const costRows = await client.query<any>(
              `SELECT item_id, unit_id, avg_cost FROM item_warehouse_qty
                WHERE item_id = ANY($1::int[]) AND warehouse_id = $2::int`,
              [itemIds, dto.warehouseId],
            );
            const costByKey = new Map(costRows.rows.map((row: any) =>
              [`${row.item_id}:${row.unit_id}`, Number(row.avg_cost ?? 0)]));
            const below = [...new Set(
              dto.lines
                .filter((line) => {
                  const floor = costByKey.get(`${Number(line.itemId)}:${Number(line.unitId)}`) ?? 0;
                  return !line.isGift && floor > 0 && Number(line.unitPrice) < floor - 0.0001;
                })
                .map((line) => nameById.get(Number(line.itemId)) ?? `#${line.itemId}`),
            )];
            if (below.length) {
              throw new BadRequestException(`سعر البيع أقل من التكلفة ل: ${below.slice(0, 3).join('، ')} — نظام يرفض البيع بأقل من التكلفة (عطّله من الإعدادات لو محتاج)`);
            }
          }
        }
      }

      const warehouse = await client.query<{ branch_id: number }>(
        'SELECT branch_id FROM warehouses WHERE warehouse_id = $1',
        [dto.warehouseId],
      );
      if (!warehouse.rows.length) throw new BadRequestException('المخزن غير موجود');
      if (Number(warehouse.rows[0].branch_id) !== Number(effectiveBranch)) {
        throw new BadRequestException('المخزن لا يتبع الفرع الحالي');
      }

      // Editing an invoice: undo the previous version before writing the new
      // one, so the stock, the ledger and the journal end up consistent.
      const editedInvoice = editOf
        ? await this.reverseForEdit(client, editOf, user, ip)
        : null;
      if (editedInvoice) {
        // The type of an invoice never changes while editing it.
        invoiceType = Number(editedInvoice.invoice_type);
        dto = { ...dto, invoiceType };
      }

      // ---- cashier shift -------------------------------------------------
      // The shift belongs to the branch (one open shift per branch) — the POS
      // of any cashier of that branch sells while the branch shift is open.
      const requireShift = await getBooleanSetting(client, 'RequireCashierShift', false);
      const shiftResult = await client.query<{ shift_id: number; cash_account_id: number }>(
        `SELECT shift_id, cash_account_id FROM shifts
          WHERE branch_id = $1 AND status = 1 ORDER BY opened_at DESC LIMIT 1`,
        [effectiveBranch],
      );
      const openShift = shiftResult.rows[0] ?? null;
      if (requireShift && user.isCashier && !openShift) {
        throw new BadRequestException('يجب فتح وردية قبل تسجيل البيع');
      }
      const shiftId = openShift ? Number(openShift.shift_id) : null;
      const shiftAccountId = openShift ? Number(openShift.cash_account_id) : null;
      if (openShift && dto.cashAccountId && Number(dto.cashAccountId) !== shiftAccountId) {
        throw new BadRequestException('حساب الخزينة لا يطابق وردية الفترة المفتوحة');
      }
      const cashAccountId = dto.cashAccountId ?? shiftAccountId ?? null;
      if (cashAccountId) {
        const account = await client.query<{ branch_id: number }>(
          'SELECT branch_id FROM cash_accounts WHERE cash_account_id = $1',
          [cashAccountId],
        );
        if (!account.rows.length) throw new BadRequestException('حساب الخزينة غير موجود');
        if (Number(account.rows[0].branch_id) !== Number(effectiveBranch)) {
          throw new BadRequestException('حساب الخزينة لا يتبع الفرع الحالي');
        }
      }

      // ---- payments (an invoice may be settled with several methods) -----
      const paymentRows: {
        method: number; amount: number; cashAccountId: number;
        referenceNo: string | null; notes: string | null;
      }[] = [];
      for (const payment of (!isCreditNote && Array.isArray(dto.payments)) ? dto.payments : []) {
        const amount = Number(payment.amount ?? 0);
        if (!(amount > 0)) continue;
        const accountId = payment.cashAccountId ? Number(payment.cashAccountId) : cashAccountId;
        if (!accountId) throw new BadRequestException('حدد حساب الخزينة لكل دفعة');
        const account = await client.query<{ branch_id: number }>(
          'SELECT branch_id FROM cash_accounts WHERE cash_account_id = $1',
          [accountId],
        );
        if (!account.rows.length) throw new BadRequestException('حساب الخزينة غير موجود');
        if (Number(account.rows[0].branch_id) !== Number(effectiveBranch)) {
          throw new BadRequestException('حساب الخزينة لا يتبع الفرع الحالي');
        }
        paymentRows.push({
          method: Number(payment.method ?? 1),
          amount,
          cashAccountId: accountId,
          referenceNo: payment.referenceNo ?? null,
          notes: payment.notes ?? null,
        });
      }

      // ---- original invoice for returns ----------------------------------
      let parent: any = null;
      let partyId = dto.partyId ? Number(dto.partyId) : undefined;
      // DAA-07 — for purchase returns, whether the parent invoice has GRN links.
      let parentHasGrnLinks = false;
      // F1 — whether the parent document actually put the goods into inventory
      // (a GRN, or an invoice-first purchase posted after this fix).
      let parentDebitedInventory = false;
      if (isReturn || isCreditNote) {
        if (!dto.parentInvoiceId) {
          throw new BadRequestException(isCreditNote
            ? 'الفاتورة الأصلية مطلوبة لإشعار الدائن'
            : 'الفاتورة الأصلية مطلوبة للمرتجع');
        }
        const parentResult = await client.query<any>(
          'SELECT * FROM invoices WHERE invoice_id = $1 FOR UPDATE',
          [dto.parentInvoiceId],
        );
        parent = parentResult.rows[0];
        if (!parent) throw new BadRequestException('الفاتورة الأصلية غير موجودة');
        if (Number(parent.status) === 3) {
          throw new BadRequestException(isCreditNote
            ? 'لا يمكن إصدار إشعار دائن لفاتورة ملغاة'
            : 'لا يمكن إرجاع فاتورة ملغاة');
        }
        if (Number(parent.status) !== 2 || (isCreditNote && !parent.gl_journal_id)) {
          throw new BadRequestException(isCreditNote
            ? 'الفاتورة الأصلية غير مرحّلة محاسبيًا — لا يمكن إصدار إشعار دائن'
            : 'الفاتورة الأصلية معلّقة أو غير معتمدة — لا يمكن إرجاعها');
        }
        if (isReturn) {
          // B5.2a — the PERIOD OF THE PARENT document must be open, not the return's date.
          const parentPeriod = await client.query<{ is_closed: boolean; name: string | null }>(
            `SELECT is_closed, name FROM periods
              WHERE branch_id=$1 AND start_date <= $2::date
                AND (end_date IS NULL OR end_date >= $2::date)
              ORDER BY (end_date IS NULL) ASC, start_date DESC LIMIT 1`,
            [effectiveBranch, parent.invoice_date],
          );
          if (parentPeriod.rows.length && parentPeriod.rows[0].is_closed) {
            throw new BadRequestException(`الفاتورة الأصلية في فترة مقفولة «${parentPeriod.rows[0].name}» — لا يمكن إرجاعها`);
          }
        }
        const expectedParentType = isCreditNote ? 1 : invoiceType === 3 ? 1 : 2;
        if (Number(parent.invoice_type) !== expectedParentType) {
          throw new BadRequestException(isCreditNote
            ? 'إشعار الدائن يجب أن يرتبط بفاتورة مبيعات'
            : 'نوع الفاتورة الأصلية لا يطابق نوع المرتجع');
        }
        if (Number(parent.branch_id) !== Number(effectiveBranch)) {
          throw new BadRequestException('الفاتورة الأصلية تخص فرعًا آخر');
        }
        const parentParty = parent.party_id ? Number(parent.party_id) : undefined;
        if ((partyId ?? 0) !== (parentParty ?? 0)) {
          throw new BadRequestException(isCreditNote
            ? 'عميل إشعار الدائن يجب أن يطابق عميل الفاتورة الأصلية'
            : 'طرف المرتجع يجب أن يطابق طرف الفاتورة الأصلية');
        }
        partyId = parentParty;

        // DAA-07 — for purchase returns, check if parent invoice has GRN links.
        // If no GRN links (invoice-first), the return credits GRNI not INVENTORY.
        if (isReturn && invoiceType === 4) {
          const links = await client.query<any>(
            'SELECT count(*)::int AS c FROM purchase_invoice_links WHERE invoice_id=$1::bigint AND voided_at IS NULL',
            [dto.parentInvoiceId],
          );
          parentHasGrnLinks = Number(links.rows[0].c) > 0;
          parentDebitedInventory = parentHasGrnLinks;
          if (!parentHasGrnLinks) {
            // F1 — an invoice-first purchase now writes its own inbound stock
            // movement, so its return reverses INVENTORY and takes the goods
            // out. Documents posted before F1 have no such movement and keep
            // crediting GRNI, which is what they debited.
            const moved = await client.query<{ c: number }>(
              `SELECT count(*)::int AS c FROM stock_movements
                WHERE reference_type = 1 AND reference_id = $1::bigint AND reference_no = $2::text`,
              [Number(parent.invoice_id), String(parent.invoice_no)],
            );
            parentDebitedInventory = Number(moved.rows[0].c) > 0;
          }
        }

      }
      // B5.3 — gift/sample returns are anonymous: no party, no AR.
      if (isGiftReturn) partyId = undefined;

      // ---- party validation + credit limit -------------------------------
      let creditLimit = 0;
      let partyBalance = 0;
      let repId = dto.repId ? Number(dto.repId) : undefined;
      // F2 — the credit days the party was granted; the due date is the
      // document date plus these days (0 = due on issue, as before).
      let partyTermsDays = 0;
      if (partyId) {
        const party = await client.query<any>(
          `SELECT p.party_type, p.credit_limit, p.sales_rep_id,
                  COALESCE(p.payment_terms_days, 0) AS payment_terms_days,
                  COALESCE((SELECT SUM(CASE WHEN l.direction = 1 THEN l.amount ELSE -l.amount END)
                              FROM ledger_entries l WHERE l.party_id = p.party_id), p.opening_balance) AS balance
             FROM parties p WHERE p.party_id = $1`,
          [partyId],
        );
        partyTermsDays = Number(party.rows[0]?.payment_terms_days ?? 0);
        if (!party.rows.length) throw new BadRequestException('العميل/المورد غير موجود');
        const partyType = Number(party.rows[0].party_type);
        const expectedTypes = isPurchase ? [2, 3] : [1, 3];
        if (!expectedTypes.includes(partyType)) {
          throw new BadRequestException('نوع الطرف لا يطابق نوع الفاتورة');
        }
        creditLimit = Number(party.rows[0].credit_limit ?? 0);
        partyBalance = Number(party.rows[0].balance ?? 0);
        if (!repId && party.rows[0].sales_rep_id) repId = Number(party.rows[0].sales_rep_id);
      }
      if (invoiceType !== 1) repId = undefined;

      // ---- period + items ------------------------------------------------
      // The accounting date stays a business date even when the document carries a clock.
      // POS sends both invoiceDate (full timestamp for display) and businessDate (period/journal).
      const businessDate = asIsoDate(dto.businessDate)
        ?? asIsoDate(dto.invoiceDate)
        ?? asIsoDate(editedInvoice?.invoice_date)
        ?? todayIso();

      // ---- F4 — the currency of this document -----------------------------
      // A return or a credit note mirrors its parent: same currency AND the
      // parent's rate, so it takes back exactly what the original posted —
      // re-pricing a reversal at today's rate would create a fake FX result.
      // F9 — a currency sent on a return is checked like any other document,
      // so a client cannot quietly ask for one the company does not use: the
      // request is refused instead of being ignored.
      if ((isReturn || isCreditNote) && dto.currencyCode) {
        await companyCurrency(client, dto.currencyCode);
      }
      const docCurrency = isReturn || isCreditNote
        ? await resolveDocumentCurrency(client, {
          currencyCode: parent?.currency_code ?? undefined,
          exchangeRate: parent?.exchange_rate ?? undefined,
          date: String(parent?.fx_rate_date ?? parent?.invoice_date ?? businessDate).slice(0, 10),
        })
        : await resolveDocumentCurrency(client, {
          currencyCode: dto.currencyCode,
          exchangeRate: dto.exchangeRate,
          date: businessDate,
        });
      const fxRate = docCurrency.exchangeRate;
      // A foreign invoice is collected in its own currency: the drawer cannot
      // hold dollars the invoice never asked for. Anything else is settled
      // later with a receipt voucher, where the FX difference is booked.
      if (docCurrency.isForeign) {
        // The drawer is either the explicit payment list or the single
        // `cashAccountId` the POS sends with a paid amount.
        const drawers = paymentRows.length
          ? paymentRows.map((payment) => Number(payment.cashAccountId))
          : (cashAccountId && Number(dto.paidAmount ?? 0) > 0 ? [Number(cashAccountId)] : []);
        for (const drawerId of drawers) {
          const currencyRow = await client.query<{ currency_code: string }>(
            'SELECT currency_code FROM cash_accounts WHERE cash_account_id = $1::int',
            [drawerId],
          );
          const accountCurrency = String(currencyRow.rows[0]?.currency_code ?? '').toUpperCase();
          if (accountCurrency !== docCurrency.currencyCode) {
            throw new BadRequestException(
              `فاتورة بعملة ${docCurrency.currencyCode} تُحصَّل في خزينة بنفس العملة (${accountCurrency || 'غير محددة'}) — افتح خزينة ${docCurrency.currencyCode} أو سجّل الفاتورة آجلة وسدّدها بسند قبض`,
            );
          }
        }
      }
      const period = await client.query<{ period_id: number; is_closed: boolean; manual_lock: boolean; name: string | null }>(
        `SELECT period_id, is_closed, manual_lock, name FROM periods
          WHERE branch_id = $1
            AND start_date <= $2::date
            AND (end_date IS NULL OR end_date >= $2::date)
          ORDER BY (end_date IS NULL) ASC, start_date DESC
          LIMIT 1`,
        [effectiveBranch, businessDate],
      );
      const periodId = period.rows.length ? Number(period.rows[0].period_id) : null;
      // F3b — a document dated inside a closed period is allowed for a user
      // holding the backpost permission, and refused for everyone else. The
      // authority to touch a closed period is the permission itself, not a
      // blanket rule; every use is written to the activity log as
      // `period.backpost` by assertPeriodOpen.
      let documentBackpostReason: string | null = null;
      if (period.rows.length && (period.rows[0].is_closed || period.rows[0].manual_lock)) {
        if (!user.permissions.includes('accounting.backpost')) {
          throw new BadRequestException(
            `الفترة المحاسبية «${period.rows[0].name}» مقفلة — الترحيل فيها يحتاج صلاحية «ترحيل إلى فترة مقفلة» (accounting.backpost)`,
          );
        }
        documentBackpostReason = `مستند بتاريخ ${businessDate} داخل فترة مقفلة «${period.rows[0].name}» بتصريح`;
      }

      const itemIds = [...new Set(dto.lines.map((l) => Number(l.itemId)))];
      const items = await client.query<any>(
        `SELECT item_id, code, name, base_unit_id, cost_price, sell_price, vat_pct, discount_pct, track_quantity
           FROM items WHERE item_id = ANY($1::int[])`,
        [itemIds],
      );
      const itemMap = new Map(items.rows.map((r: any) => [Number(r.item_id), r]));

      // ---- B5.2b/c/d — per-line return budget + price/tax snapshot + original cost
      const parentLines = new Map<string, {
        lineId: number; itemId: number; unitId: number;
        unitPrice: number; taxPct: number; unitCost: number; remaining: number;
      }>();
      if (isReturn && parent) {
        const rows = await client.query<any>(
          `SELECT l.invoice_line_id, l.item_id, l.unit_id, l.quantity, l.unit_price, l.foreign_unit_price, l.tax_pct, l.unit_cost,
                  GREATEST(
                    COALESCE((SELECT SUM(rl.quantity) FROM invoice_lines rl
                               JOIN invoices ri ON ri.invoice_id = rl.invoice_id
                              WHERE rl.returned_from_line_id = l.invoice_line_id AND ri.status <> 3), 0),
                    COALESCE((SELECT SUM(rl.quantity) FROM invoice_lines rl
                               JOIN invoices ri ON ri.invoice_id = rl.invoice_id
                              WHERE ri.parent_invoice_id = $1 AND ri.status <> 3
                                AND rl.item_id = l.item_id AND rl.unit_id = l.unit_id), 0)
                  ) AS returned_qty
             FROM invoice_lines l
            WHERE l.invoice_id = $1`,
          [dto.parentInvoiceId],
        );
        for (const row of rows.rows) {
          const entry = {
            lineId: Number(row.invoice_line_id), itemId: Number(row.item_id), unitId: Number(row.unit_id),
            unitPrice: Number(row.unit_price), taxPct: Number(row.tax_pct ?? 0),
            // F4 — the parent's OWN price is what a return mirrors; `unit_price`
            // is the base value, so returning it would convert twice.
            foreignUnitPrice: Number(row.foreign_unit_price ?? 0) || Number(row.unit_price),
            unitCost: Number(row.unit_cost), remaining: Number(row.quantity) - Number(row.returned_qty),
          };
          parentLines.set(`${row.item_id}:${row.unit_id}`, entry);
          parentLines.set(`line:${entry.lineId}`, entry);
        }
      }

      // ---- B5.4 — per-line FINANCIAL budget for credit notes ----------------
      // Locks the original lines so two concurrent partial notes cannot both
      // spend the same balance. Returns already consumed part of the line.
      if (isCreditNote && parent) {
        const rows = await client.query<any>(
          `SELECT l.invoice_line_id, l.item_id, l.unit_id, l.unit_price, l.foreign_unit_price, l.tax_pct,
                  (l.line_total - l.tax_amount) AS original_net,
                  COALESCE((SELECT SUM(rl.line_total - rl.tax_amount)
                              FROM invoice_lines rl
                              JOIN invoices ri ON ri.invoice_id = rl.invoice_id
                             WHERE rl.returned_from_line_id = l.invoice_line_id
                               AND ri.status <> 3), 0) AS returned_net,
                  COALESCE((SELECT SUM(rl.line_total - rl.tax_amount)
                              FROM invoice_lines rl
                              JOIN invoices ri ON ri.invoice_id = rl.invoice_id
                             WHERE rl.cn_parent_line_id = l.invoice_line_id
                               AND ri.invoice_type = 6 AND ri.status <> 3), 0) AS cn_net
             FROM invoice_lines l
            WHERE l.invoice_id = $1
            FOR UPDATE OF l`,
          [dto.parentInvoiceId],
        );
        for (const row of rows.rows) {
          const entry = {
            lineId: Number(row.invoice_line_id), itemId: Number(row.item_id), unitId: Number(row.unit_id),
            unitPrice: Number(row.unit_price), taxPct: Number(row.tax_pct ?? 0),
            foreignUnitPrice: Number(row.foreign_unit_price ?? 0) || Number(row.unit_price),
            unitCost: 0,
            remaining: round2(Number(row.original_net) - Number(row.returned_net) - Number(row.cn_net)),
          };
          parentLines.set(`line:${entry.lineId}`, entry);
        }
      }

      let subTotal = 0, discountTotal = 0, taxTotal = 0, lineTotalSum = 0, costTotal = 0, damagedCostTotal = 0;
      let landedReturnTotal = 0; // DAA-10 freight share inside purchase-return cost
      const computed: any[] = [];

      // Prices of the customer's list are used when the line carries no price.
      const listPrices = partyId
        ? await resolvePrices(asRunner(client), {
          itemIds: itemIds.map((id) => Number(id)),
          partyId,
          branchId: effectiveBranch,
        })
        : new Map<number, { price: number; minPrice: number; priceListName: string }>();

      // SALES-025 — explicit → customer → group → branch → company → none.
      const resolvedPriceListId = await resolvePriceListId(client, {
        customerId: partyId ?? undefined,
        branchId: effectiveBranch,
        explicitPriceListId: dto.priceListId ? Number(dto.priceListId) : undefined,
      });
      let tradeDiscountPct = 0;
      if (resolvedPriceListId && partyId) {
        const grp = await client.query<{ default_trade_discount_pct: number | null }>(
          `SELECT g.default_trade_discount_pct
             FROM parties p JOIN customer_groups g ON g.customer_group_id = p.customer_group_id
            WHERE p.party_id=$1::int`, [partyId]);
        tradeDiscountPct = Number(grp.rows[0]?.default_trade_discount_pct ?? 0);
      }
      let tradeDiscountApplied = false;

      // A modifier may only be used up to its maximum quantity; a zero
      // maximum means the extra is not offered at all.
      if (invoiceType === 1) {
        const modifierTotals = new Map<number, number>();
        for (const line of dto.lines) {
          if (!line.modifierId) continue;
          const id = Number(line.modifierId);
          modifierTotals.set(id, (modifierTotals.get(id) ?? 0) + Number(line.quantity ?? 0));
        }
        for (const [modifierId, quantity] of modifierTotals) {
          const modifierResult = await client.query<any>(
            'SELECT name, max_quantity FROM item_modifiers WHERE modifier_id = $1::int',
            [modifierId],
          );
          const name = modifierResult.rows[0]?.name ?? '';
          const max = Number(modifierResult.rows[0]?.max_quantity ?? 0);
          if (max <= 0) {
            throw new BadRequestException(`لا توجد إضافات مسموح بها — حدّد أقصى كمية للإضافة «${name}»`);
          }
          if (quantity > max + 0.000001) {
            throw new BadRequestException(
              `عفوا الكمية المختار اكبر من الكمية المسموح به — «${name}» (الحد ${max})`,
            );
          }
        }
      }

      for (const [index, line] of dto.lines.entries()) {
        const item = itemMap.get(Number(line.itemId));
        if (!item) throw new BadRequestException(`الصنف رقم ${line.itemId} غير موجود`);

        let quantity = Number(line.quantity);
        if (isCreditNote) quantity = 1; // credit notes are monetary, not quantity-based
        const listPrice = listPrices.get(Number(line.itemId));
        const resolvedPrice = listPrice?.price ?? item.sell_price ?? 0;

        // A modifier (extra) hangs under the item it belongs to. Its price is
        // its own, and a zero price means a free extra.
        const isModifier = line.parentLineIndex !== undefined && line.parentLineIndex !== null;
        let modifierRow: any = null;
        if (isModifier && line.modifierId) {
          const modifierResult = await client.query<any>(
            'SELECT modifier_id, name, price, max_quantity FROM item_modifiers WHERE modifier_id = $1::int',
            [Number(line.modifierId)],
          );
          if (!modifierResult.rows.length) {
            throw new BadRequestException('الإضافة الإضافية غير موجودة');
          }
          modifierRow = modifierResult.rows[0];
        }

        // A giveaway is free for the customer but still leaves the stock, so
        // the company carries its cost. Only a manager may hand one out.
        let unitPrice = Number(line.unitPrice ?? 0);
        let returnParentLine: any = null;
        let cnParentLine: any = null;
        let isGift = false;
        if (line.isGift) {
          if (!user.permissions.includes('sales.giveaway')) {
            throw new BadRequestException('ليس لديك صلاحية منح أصناف مجانًا');
          }
          isGift = true;
          unitPrice = 0;
        } else if (isModifier) {
          unitPrice = Number(modifierRow.price ?? 0);
          if (unitPrice === 0) isGift = true;
        } else if (line.unitPrice === undefined || line.unitPrice === null) {
          unitPrice = Number(resolvedPrice);
        }
        // SALES-022 — an explicit price list wins over the legacy fallback
        // (party list → item card) when it has an active version on this date.
        // Manual prices, gifts, modifiers, returns and credit notes keep their
        // own price rules; invoices without priceListId behave exactly as before.
        let priceListVersionId: number | null = null;
        let priceListVersionItemId: number | null = null;
        let effectiveUsed = false;
        if (resolvedPriceListId && !isGift && !isModifier && !isReturn && !isCreditNote && !isGiftReturn
            && (line.unitPrice === undefined || line.unitPrice === null)) {
          const effective = await getEffectivePrice(client, {
            itemId: Number(line.itemId), unitId: Number(line.unitId),
            priceListId: resolvedPriceListId, atDate: businessDate,
          });
          if (effective) {
            unitPrice = effective.price;
            priceListVersionId = effective.version_id;
            priceListVersionItemId = effective.version_item_id;
            effectiveUsed = true;
            if (tradeDiscountPct > 0) tradeDiscountApplied = true;
          }
        }
        // B5.2c — a return line is a snapshot of the ORIGINAL line: price and VAT
        // are never taken from the current price list or from user input.
        if (isReturn) {
          const rkey = `${item.item_id}:${line.unitId}`;
          returnParentLine = line.parentLineId
            ? parentLines.get(`line:${Number(line.parentLineId)}`)
            : parentLines.get(rkey);
          if (!returnParentLine) {
            throw new BadRequestException('الصنف أو وحدة القياس غير موجودة في الفاتورة الأصلية');
          }
          if (line.unitPrice !== undefined && line.unitPrice !== null
              && Math.abs(Number(line.unitPrice) - Number(returnParentLine.foreignUnitPrice ?? returnParentLine.unitPrice)) > 0.000001) {
            throw new BadRequestException('لا يمكن تعديل سعر سطر المرتجع — يُؤخذ من الفاتورة الأصلية');
          }
          // F4 — the parent's document-currency price, so the return prints the
          // same number as the invoice it reverses.
          unitPrice = round2(Number(returnParentLine.foreignUnitPrice ?? returnParentLine.unitPrice));
        }
        // B5.4 — credit note settles an exact pre-tax amount on one original line.
        if (isCreditNote) {
          if (!line.parentLineId) {
            throw new BadRequestException('إشعار الدائن يحتاج إلى سطر الفاتورة الأصلية');
          }
          cnParentLine = parentLines.get(`line:${Number(line.parentLineId)}`);
          if (!cnParentLine) {
            throw new BadRequestException('السطر المشار إليه غير موجود في الفاتورة الأصلية');
          }
          const settleAmount = Number(line.settleAmount);
          if (!(settleAmount > 0)) throw new BadRequestException('قيمة التسوية يجب أن تكون أكبر من صفر');
          if (line.taxPct !== undefined && line.taxPct !== null
              && Math.abs(Number(line.taxPct) - Number(cnParentLine.taxPct)) > 0.000001) {
            throw new BadRequestException('لا يمكن تعديل نسبة الضريبة — تُنسخ من الفاتورة الأصلية');
          }
          if (settleAmount > cnParentLine.remaining + 0.005) {
            throw new BadRequestException(`تجاوز إشعار الدائن الرصيد المتاح للسطر (المتبقي = ${cnParentLine.remaining})`);
          }
          cnParentLine.remaining = round2(cnParentLine.remaining - settleAmount);
          // F4 — the credit note is issued in the parent's currency: the
          // remaining balance is a base figure, so it is stated back in the
          // document currency before it becomes a line price.
          unitPrice = fxRate > 0 && fxRate !== 1 ? round2(settleAmount / fxRate) : round2(settleAmount);
        }
        if (isGiftReturn) unitPrice = 0;
        if (!isGift && !isModifier && listPrice && listPrice.minPrice > 0 && unitPrice > 0 && unitPrice < listPrice.minPrice) {
          throw new BadRequestException(
            `سعر الصنف «${item.name}» أقل من الحد الأدنى المسموح به في قائمة الأسعار`,
          );
        }
        // SALES-025 — group trade discount is applied first; the remainder is
        // left for manual caps. It never stacks on top of an unpriced line.
        const discountPct = isGift || isCreditNote ? 0
          : Math.round((Number(line.discountPct ?? 0) + (effectiveUsed ? tradeDiscountPct : 0)) * 10000) / 10000;
        // SALES-026 — per-line tax category resolution (line → item → party → default).
        // Legacy invoices (no category) still resolve to the default standard rate.
        const requestedCategory = (line as any).taxCategoryId ?? null;
        if (requestedCategory != null) {
          const found = await client.query('SELECT 1 FROM tax_categories WHERE tax_category_id=$1::int AND is_active=true', [requestedCategory]);
          if (!found.rows.length) throw new BadRequestException(`تصنيف ضريبي غير صالح للسطر ${index + 1}`);
        }
        const resolvedTax = await resolveTaxCategory(client, {
          lineCategoryId: (line as any).taxCategoryId ?? null,
          itemCategoryId: (item as any).tax_category_id ?? null,
          partyCategoryId: partyId ? (await client.query<{ tax_category_id: number | null }>(
            'SELECT tax_category_id FROM parties WHERE party_id=$1::int', [partyId])).rows[0]?.tax_category_id ?? null : null,
        });
        let taxPct = isGift ? 0 : (line.taxPct ?? resolvedTax.rate);
        if (isReturn && returnParentLine) taxPct = round2(Number(returnParentLine.taxPct ?? 0));
        if (isGiftReturn) taxPct = 0;
        if (isCreditNote && cnParentLine) taxPct = round2(Number(cnParentLine.taxPct ?? 0));

        const gross = round2(quantity * unitPrice);
        const discountAmount = round2(gross * (discountPct / 100));
        const net = round2(gross - discountAmount);
        const taxAmount = round2(net * (taxPct / 100));
        const lineTotal = round2(net + taxAmount);

        const baseQty = await toBaseUnits(client, Number(item.item_id), Number(line.unitId), quantity);
        const key = `${item.item_id}:${line.unitId}`;

        // B5.3 — split a return into sellable + damaged portions (base units).
        let damagedQty = 0, damagedBaseQty = 0, goodBaseQty = baseQty;
        if (isReturn) {
          damagedQty = Number(line.damagedQty ?? 0);
          if (!(damagedQty >= 0)) throw new BadRequestException('كمية التلف غير صحيحة');
          if (damagedQty > quantity + 0.000001) {
            throw new BadRequestException('كمية التلف لا يمكن أن تتجاوز الكمية المرتجعة');
          }
          if (damagedQty > 0) {
            damagedBaseQty = await toBaseUnits(client, Number(item.item_id), Number(line.unitId), damagedQty);
          }
          if (damagedBaseQty > baseQty + 0.000001) {
            throw new BadRequestException('كمية التلف لا يمكن أن تتجاوز الكمية المرتجعة');
          }
          goodBaseQty = Math.max(0, baseQty - damagedBaseQty);
        }

        let baseUnitCost = 0;
        if (isCreditNote) {
          // B5.4 — financial only: no inventory valuation and no COGS effect.
          baseUnitCost = 0;
        } else if (isGiftReturn) {
          // B5.3 review fix — a returned gift re-enters stock at its receipt
          // (current warehouse) cost; the matching GL is Dr 1104 / Cr 5115.
          // Revenue / VAT / AR remain untouched (total stays 0).
          baseUnitCost = await getWarehouseCost(client, Number(item.item_id), Number(dto.warehouseId));
          if (!(baseUnitCost > 0)) baseUnitCost = Number(item.cost_price ?? 0);
        } else if (invoiceType === 2) {
          // Purchase: the price on the line becomes the new weighted-average cost.
          baseUnitCost = baseQty > 0 ? toBase(net, fxRate) / baseQty : 0;
        } else if (invoiceType === 1) {
          // Sale: cost of goods sold comes from the warehouse average, not the item card.
          baseUnitCost = await getWarehouseCost(client, Number(item.item_id), Number(dto.warehouseId));
          if (!(baseUnitCost > 0)) baseUnitCost = Number(item.cost_price ?? 0);
          // TD-16 — NRV write-down reduces the effective cost (per IAS 2 §28).
          const nrvRow = await client.query<any>(
            `SELECT on_hand_qty, nrv_write_down FROM item_warehouse_qty
              WHERE item_id=$1::int AND warehouse_id=$2::int AND unit_id=$3::int`,
            [Number(item.item_id), Number(dto.warehouseId), Number(item.base_unit_id)],
          );
          const onHand = Number(nrvRow.rows[0]?.on_hand_qty ?? 0);
          const nrvTotal = Number(nrvRow.rows[0]?.nrv_write_down ?? 0);
          if (onHand > 0 && nrvTotal > 0) {
            const nrvPerUnit = nrvTotal / onHand;
            baseUnitCost = Math.max(0, baseUnitCost - nrvPerUnit);
            (line as any)._nrvPerUnit = nrvPerUnit;
          }
        } else {
          const entry = returnParentLine;
          if (quantity > entry.remaining + 0.000001) {
            throw new BadRequestException(`الكمية المرتجعة أكبر من المتاح للإرجاع (المتبقي = ${entry.remaining})`);
          }
          entry.remaining -= quantity;
          // B5.2d — cost comes from the ORIGINAL outbound stock movement of the
          // parent invoice, never from the current warehouse average.
          // DAA-07 — for purchase returns on invoice-first (no GRN), there is no
          // stock movement; use the invoice line's unit_cost directly.
          if (invoiceType === 4 && !parentHasGrnLinks) {
            baseUnitCost = Number(entry.unitCost ?? entry.baseUnitCost ?? 0);
            if (!(baseUnitCost > 0)) {
              throw new BadRequestException('لا يمكن إرجاع سطر بلا تكلفة مخزون أصلية');
            }
          } else if (invoiceType === 4 && parentHasGrnLinks) {
            // DAA-07 — purchase return with GRN: cost comes from the GRN's
            // inbound stock movement (reference_type=1, move_type=1 — the GRN
            // slice writes reference_type=1 with reference_no = receipt_no),
            // not from the invoice (which doesn't create stock movements).
            const grnLink = await client.query<{ receipt_id: number; receipt_no: string }>(
              `SELECT pil.receipt_id, pr.receipt_no FROM purchase_invoice_links pil
                 JOIN purchase_receipts pr ON pr.receipt_id = pil.receipt_id
                WHERE pil.invoice_id=$1::bigint AND pil.item_id=$2::int
                ORDER BY pil.link_id LIMIT 1`,
              [parent.invoice_id, item.item_id],
            );
            if (!grnLink.rows.length) {
              throw new BadRequestException('لا يوجد ربط محضر استلام لهذا الصنف');
            }
            const orig = await client.query<{ unit_cost: string }>(
              `SELECT unit_cost FROM stock_movements
                WHERE reference_type=1 AND reference_id=$1::bigint AND reference_no=$4::text
                  AND item_id=$2::int AND unit_id=$3::int AND move_type=1
                ORDER BY stock_movement_id LIMIT 1`,
              [grnLink.rows[0].receipt_id, item.item_id, item.base_unit_id, grnLink.rows[0].receipt_no],
            );
            if (!orig.rows.length) {
              throw new BadRequestException('لا يمكن إرجاع سطر بلا حركة مخزون أصلية (محضر الاستلام)');
            }
            baseUnitCost = Number(orig.rows[0].unit_cost);
            if (!(baseUnitCost > 0)) {
              throw new BadRequestException('لا يمكن إرجاع سطر بلا تكلفة مخزون أصلية');
            }
            // DAA-10 — a returned unit carries its landed-cost (freight) share
            // back out of inventory, mirroring the capitalization recorded
            // against this receipt. Cancelled landed docs are excluded.
            const landed = await client.query<{ delta: string }>(
              `SELECT COALESCE(SUM(l.allocated_amount),0) / NULLIF(SUM(l.base_qty),0) AS delta
                 FROM landed_cost_lines l
                 JOIN landed_cost_documents d ON d.doc_id = l.doc_id AND d.status = 1
                 JOIN purchase_receipt_lines rl ON rl.line_id = l.receipt_line_id
                WHERE rl.receipt_id = $1::bigint AND l.item_id = $2::int`,
              [grnLink.rows[0].receipt_id, item.item_id],
            );
            const landedDelta = Number(landed.rows[0]?.delta ?? 0);
            if (landedDelta > 0) {
              baseUnitCost = Math.round((baseUnitCost + landedDelta) * 10000) / 10000;
              landedReturnTotal = round2(landedReturnTotal + round2(baseQty * landedDelta));
            }
          } else {
            // Sales return (type 3): cost from original invoice's outbound movement
            const orig = await client.query<{ unit_cost: string }>(
              `SELECT unit_cost FROM stock_movements
                WHERE reference_type=1 AND reference_id=$1::bigint
                  AND item_id=$2::int AND unit_id=$3::int AND move_type=2
                ORDER BY stock_movement_id LIMIT 1`,
              [parent.invoice_id, item.item_id, item.base_unit_id],
            );
            if (!orig.rows.length) {
              throw new BadRequestException('لا يمكن إرجاع سطر بلا حركة مخزون أصلية');
            }
            baseUnitCost = Number(orig.rows[0].unit_cost);
            if (!(baseUnitCost > 0)) {
              throw new BadRequestException('لا يمكن إرجاع سطر بلا تكلفة مخزون أصلية');
            }
          }
        }

        // The purchase value is the line net; deriving it back from the base
        // unit cost would introduce a float drift that breaks the journal.
        const lineCost = invoiceType === 2 ? toBase(net, fxRate) : round2(baseQty * baseUnitCost);
        const unitCostSelling = quantity > 0 ? lineCost / quantity : 0;

        subTotal = round2(subTotal + gross);
        discountTotal = round2(discountTotal + discountAmount);
        taxTotal = round2(taxTotal + taxAmount);
        lineTotalSum = round2(lineTotalSum + lineTotal);
        costTotal = round2(costTotal + lineCost);
        damagedCostTotal = round2(damagedCostTotal + round2(damagedBaseQty * baseUnitCost));

        computed.push({
          lineNumber: index + 1,
          taxCategoryId: resolvedTax.tax_category_id || null,
          priceListId: priceListVersionId ? resolvedPriceListId : null,
          priceListVersionId,
          priceListVersionItemId,
          itemId: Number(item.item_id),
          unitId: Number(line.unitId),
          baseUnitId: Number(item.base_unit_id),
          quantity,
          unitPrice,
          discountPct,
          discountAmount,
          taxPct,
          taxAmount,
          lineTotal,
          unitCost: unitCostSelling,
          baseUnitCost,
          nrvPerUnit: (line as any)._nrvPerUnit ?? 0,
          baseQty,
          serialNo: line.serialNo ?? null,
          expiryDate: line.expiryDate ?? null,
          notes: isModifier
            ? `-- ${line.notes ?? modifierRow?.name ?? ''}`.trim()
            : line.notes ?? null,
          parentLineIndex: isModifier ? Number(line.parentLineIndex) : undefined,
          returnedFromLineId: isReturn && returnParentLine ? Number(returnParentLine.lineId) : null,
          cnParentLineId: isCreditNote && cnParentLine ? Number(cnParentLine.lineId) : null,
          damagedQty,
          damagedBaseQty,
          goodBaseQty,
          isModifier,
          trackQuantity: item.track_quantity,
        });
      }

      let headerDiscount = Number(dto.discountAmount ?? 0);
      const userDiscount = headerDiscount;

      // ---- coupon ------------------------------------------------------
      let couponDiscount = 0;
      let couponVatAdjustment = 0;
      let couponRow: any = null;
      if (dto.couponCode && invoiceType === 1) {
        couponRow = await this.resolveCoupon(client, String(dto.couponCode), effectiveBranch);
        const netBeforeCoupon = lineTotalSum - taxTotal;
        if (netBeforeCoupon < Number(couponRow.min_invoice_amount)) {
          throw new BadRequestException(
            `الكوبون يتطلب فاتورة لا تقل عن ${Number(couponRow.min_invoice_amount).toFixed(2)}`,
          );
        }
        couponDiscount = couponRow.discount_type === 1
          ? (netBeforeCoupon * Number(couponRow.discount_value)) / 100
          : Number(couponRow.discount_value);
        if (couponRow.max_discount) {
          couponDiscount = Math.min(couponDiscount, Number(couponRow.max_discount));
        }
        couponDiscount = Math.min(couponDiscount, netBeforeCoupon);
        couponDiscount = Math.round(couponDiscount * 100) / 100;
        // DAA-03 — the coupon is computed on the VAT-EXCLUSIVE net, so it is a
        // price reduction: output VAT must be charged on the net actually
        // collected. Redistribute the coupon across lines proportionally and
        // recompute VAT per line (mixed 14%/0% invoices stay exact).
        if (couponDiscount > 0 && netBeforeCoupon > 0) {
          const discountedTaxTotal = round2(computed.reduce((sum, line) => {
            const lineNet = round2(Number(line.lineTotal) - Number(line.taxAmount));
            const discountedNet = lineNet - couponDiscount * (lineNet / netBeforeCoupon);
            return round2(sum + discountedNet * (Number(line.taxPct ?? 0) / 100));
          }, 0));
          couponVatAdjustment = round2(taxTotal - discountedTaxTotal);
          taxTotal = discountedTaxTotal;
        }
      }
      headerDiscount += couponDiscount;

      // ---- gift offers (buy X get Y free) ------------------------------
      if (invoiceType === 1) {
        const offers = await client.query<any>(
          `SELECT * FROM gift_offers
            WHERE is_active = true
              AND (start_date IS NULL OR start_date <= CURRENT_DATE)
              AND (end_date IS NULL OR end_date >= CURRENT_DATE)
            ORDER BY gift_offer_id`,
        );
        for (const offer of offers.rows) {
          const sourceQty = computed
            .filter((line) => line.itemId === Number(offer.source_item_id))
            .reduce((sum, line) => sum + line.quantity, 0);
          if (sourceQty < Number(offer.source_quantity)) continue;
          const multiples = Math.floor(sourceQty / Number(offer.source_quantity));
          if (multiples < 1) continue;

          const giftItem = await client.query<any>(
            'SELECT item_id, base_unit_id, vat_pct FROM items WHERE item_id = $1::int',
            [offer.gift_item_id],
          );
          if (!giftItem.rows.length) continue;
          const gift = giftItem.rows[0];

          // The gift leaves the stock but brings no revenue.
          const giftQty = Number(offer.gift_quantity) * multiples;
          const giftUnitId = offer.gift_unit_id ?? Number(gift.base_unit_id);
          const giftBaseQty = await toBaseUnits(
            client, Number(gift.item_id), Number(giftUnitId), giftQty,
          );
          const giftCost = await getWarehouseCost(client, Number(gift.item_id), Number(dto.warehouseId));

          computed.push({
            lineNumber: computed.length + 1,
            itemId: Number(gift.item_id),
            unitId: Number(giftUnitId),
            baseUnitId: Number(gift.base_unit_id),
            quantity: giftQty,
            unitPrice: 0,
            discountPct: 0,
            discountAmount: 0,
            taxPct: 0,
            taxAmount: 0,
            lineTotal: 0,
            unitCost: giftQty > 0 ? giftCost : 0,
            baseUnitCost: giftCost,
            baseQty: giftBaseQty,
            serialNo: null,
            expiryDate: null,
            notes: `هدية: ${offer.name}`,
            trackQuantity: true,
          });
          costTotal += giftBaseQty * giftCost;
        }
      }

      if (maxDiscount < 100 && subTotal > 0) {
        // A coupon is a promotion, not a discount the user granted, so it is
        // not part of the cashier's discount cap.
        const effectivePct = ((discountTotal + userDiscount) / subTotal) * 100;
        if (effectivePct > maxDiscount + 0.0001) {
          throw new BadRequestException(`إجمالي الخصم يتجاوز الحد المسموح لك (${maxDiscount}%)`);
        }
      }

      const deliveryFee = invoiceType === 1 ? Math.max(0, round2(Number(dto.deliveryFee ?? 0))) : 0;
      const serviceCharge = invoiceType === 1 ? Math.max(0, round2(Number(dto.serviceCharge ?? 0))) : 0;
      // The VAT saving belongs to the customer: AR falls by the coupon AND by
      // the VAT no longer due on it, otherwise the invoice stays VAT-inclusive
      // while the declared VAT (and the GL) assume the discounted net.
      const totalAmount = round2(lineTotalSum - headerDiscount - couponVatAdjustment + deliveryFee + serviceCharge);
      const paymentTotal = paymentRows.reduce((sum, payment) => sum + payment.amount, 0);
      let paidAmount = paymentRows.length
        ? round2(paymentTotal)
        : round2(Math.max(0, Math.min(Number(dto.paidAmount ?? 0), totalAmount)));
      if (paymentRows.length && paidAmount > totalAmount + 0.005) {
        throw new BadRequestException('إجمالي المدفوع أكبر من إجمالي الفاتورة');
      }
      const remaining = round2(Math.max(0, totalAmount - paidAmount));

      // ---- F4 — base-currency figures -------------------------------------
      // Everything typed above is in the DOCUMENT currency. The books are kept
      // in the company base currency at the rate of the document date; the
      // document's own numbers are stored untouched in `foreign_*` so the
      // customer's invoice still says 100.00 USD and not 4,850 EGP.
      const foreignSubTotal = subTotal;
      const foreignDiscountAmount = round2(discountTotal + headerDiscount);
      const foreignTaxAmount = taxTotal;
      const foreignTotalAmount = totalAmount;
      const foreignPaidAmount = paidAmount;
      const foreignDeliveryFee = deliveryFee;
      const foreignServiceCharge = serviceCharge;
      const baseSubTotal = toBase(foreignSubTotal, fxRate);
      const baseDiscountAmount = toBase(foreignDiscountAmount, fxRate);
      const baseTaxAmount = toBase(foreignTaxAmount, fxRate);
      const baseTotalAmount = toBase(foreignTotalAmount, fxRate);
      const basePaidAmount = toBase(foreignPaidAmount, fxRate);
      const baseRemaining = round2(baseTotalAmount - basePaidAmount);
      // costTotal is already base (warehouse average cost), so the margin is a
      // base-currency figure and never a mix of two currencies.
      const baseProfit = round2(baseTotalAmount - baseTaxAmount - costTotal);

      // A collected amount must land in a cash account, otherwise the drawer
      // and the invoice would disagree with no trace of where the money went.
      if (paidAmount > 0 && !paymentRows.length && !cashAccountId) {
        throw new BadRequestException('حدد حساب الخزينة لتحصيل المبلغ');
      }
      // A single cash payment keeps the old behaviour working.
      if (!paymentRows.length && paidAmount > 0) {
        paymentRows.push({
          method: 1, amount: paidAmount, cashAccountId: cashAccountId as number,
          referenceNo: null, notes: null,
        });
      }

      // ---- B5.1 credit limit + overdue gate (credit sales only) ------------
      // DEC-SALES-001/005/006/008: 0/NULL limit = block (unless credit_unlimited);
      // exposure from v_customer_exposure (ledger + uncollected PDC, no GL change TD-37);
      // overdue + over-limit = absolute block; over-limit alone = permission override.
      let pendingCreditOverride: { exposure: number; limit: number; excess: number; reason: string } | null = null;
      if (invoiceType === 1 && partyId && baseRemaining > 0) {
        const exp = await client.query<any>(
          'SELECT credit_limit, credit_unlimited, grace_days, exposure, ledger_balance, uncollected_pdc FROM v_customer_exposure WHERE party_id=$1::int',
          [partyId],
        );
        const e = exp.rows[0] ?? { credit_limit: creditLimit, credit_unlimited: false, grace_days: 0, exposure: partyBalance, ledger_balance: partyBalance, uncollected_pdc: 0 };
        const limit = Number(e.credit_limit ?? 0);
        const exposure = Number(e.exposure ?? partyBalance);
        const isUnlimited = e.credit_unlimited === true;

        if (!isUnlimited) {
          if (!(limit > 0)) {
            throw new BadRequestException('حد الائتمان غير محدد لهذا العميل — لا يمكن البيع الآجل');
          }
          if (exposure + baseRemaining > limit + 0.005) {
            // DEC-SALES-006: overdue is a FACT (today > due_date, aging only);
            // hard block is POLICY (today > due_date + grace_days). Only the
            // latter triggers the absolute block; within grace → override path.
            const od = await client.query<{ c: number }>(
              `SELECT COUNT(*)::int c FROM v_invoice_overdue
                WHERE party_id=$1::int AND invoice_type=1 AND remaining > 0
                  AND is_hard_block = true`,
              [partyId],
            );
            const isHardBlock = Number(od.rows[0]?.c ?? 0) > 0;
            const excess = round2(exposure + baseRemaining - limit);
            if (isHardBlock) {
              throw new ForbiddenException('العميل متأخر بعد فترة السماح ومتجاوز لحد الائتمان — يجب السداد أولًا (حظر مطلق)');
            }
            if (!user.permissions?.includes('sales.approve_over_credit')) {
              throw new ForbiddenException('تجاوز حد الائتمان يتطلب صلاحية sales.approve_over_credit — أو سداد جزء من الرصيد');
            }
            const reason = String(dto.creditOverrideReason ?? '').trim();
            if (!reason) throw new BadRequestException('سبب اعتماد تجاوز حد الائتمان إلزامي');
            pendingCreditOverride = { exposure: round2(exposure), limit, excess, reason };
          }
        }
      }

      const sequenceKey = `invoice:${effectiveBranch}:${invoiceType}`;
      let invoiceNo = '';
      if (editedInvoice) {
        invoiceNo = String(editedInvoice.invoice_no);
      } else {
        const serial = await this.db.nextNumber(client, sequenceKey);
        invoiceNo = `${TYPE_PREFIX[invoiceType] ?? 'X'}-${new Date().getFullYear()}-${String(serial).padStart(6, '0')}`;
      }

      const invoice = editedInvoice
        ? await client.query<{ invoice_id: number }>(
          `UPDATE invoices
              SET invoice_type = $2::smallint, warehouse_id = $3::int, party_id = $4::int,
                  invoice_date = COALESCE($5::timestamptz, invoice_date), period_id = $6::int,
                  payment_type = $7::int, sub_total = $8::numeric, discount_amount = $9::numeric,
                  discount_pct = $10::numeric, tax_amount = $11::numeric, total_amount = $12::numeric,
                  paid_amount = $13::numeric, cost_total = $14::numeric, profit_amount = $15::numeric,
                  cash_account_id = $16::int, notes = $17::text, coupon_code = $18::text,
                  order_type = $19::smallint, delivery_address = $20::text, delivery_fee = $21::numeric,
                  driver_name = $22::text, driver_phone = $23::text, table_ref = $24::text,
                  rep_id = $25::int,
                  currency_code = $26::text, exchange_rate = $27::numeric, fx_rate_date = $28::date,
                  foreign_sub_total = $29::numeric, foreign_discount_amount = $30::numeric,
                  foreign_tax_amount = $31::numeric, foreign_total_amount = $32::numeric,
                  foreign_paid_amount = $33::numeric,
                  gl_journal_id = NULL, is_posted = true, posted_at = now()
            WHERE invoice_id = $1::bigint
            RETURNING invoice_id`,
          [
            Number(editedInvoice.invoice_id), invoiceType, dto.warehouseId, partyId ?? null,
            dto.invoiceDate ?? null, periodId, dto.paymentType ?? 1,
            baseSubTotal, baseDiscountAmount, Number(dto.discountPct ?? 0), baseTaxAmount,
            baseTotalAmount, basePaidAmount, costTotal, baseProfit, cashAccountId, dto.notes ?? null,
            couponRow?.code ?? null,
            Number(dto.orderType ?? 1), dto.deliveryAddress ?? null, toBase(deliveryFee, fxRate),
            dto.driverName ?? null, dto.driverPhone ?? null, dto.tableRef ?? null,
            repId ?? null,
            docCurrency.currencyCode, fxRate, docCurrency.rateDate,
            foreignSubTotal, foreignDiscountAmount, foreignTaxAmount, foreignTotalAmount, foreignPaidAmount,
          ],
        )
        : await client.query<{ invoice_id: number }>(
        `INSERT INTO invoices
           (invoice_no, invoice_type, branch_id, warehouse_id, party_id, invoice_date, period_id, status, payment_type,
            sub_total, discount_amount, discount_pct, tax_amount, total_amount, paid_amount, cost_total, profit_amount,
            cash_account_id, cashier_id, created_by, notes, is_posted, posted_at, client_request_id, parent_invoice_id,
            coupon_code, order_type, delivery_address, delivery_fee, service_charge, driver_name, driver_phone, table_ref, rep_id,
             supplier_e_invoice_uuid, supplier_tax_registration, due_date,
             currency_code, exchange_rate, fx_rate_date, foreign_sub_total, foreign_discount_amount,
             foreign_tax_amount, foreign_total_amount, foreign_paid_amount)
         VALUES ($1,$2,$3,$4,$5, COALESCE($6, now()), $7, 2, $8, $9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20, true, now(), $21, $22, $23,
                 $24::smallint, $25::text, $26::numeric, $27::numeric, $28::text, $29::text, $30::text, $31::int, $32::text, $33::text,
                 COALESCE($34::date, COALESCE($6::date, CURRENT_DATE) + $35::int),
                 $36::text, $37::numeric, $38::date, $39::numeric, $40::numeric, $41::numeric, $42::numeric, $43::numeric)
         RETURNING invoice_id`,
        [
          invoiceNo, invoiceType, effectiveBranch, dto.warehouseId, partyId ?? null,
          dto.invoiceDate ?? null, periodId, dto.paymentType ?? 1,
          baseSubTotal, baseDiscountAmount, Number(dto.discountPct ?? 0), baseTaxAmount, baseTotalAmount, basePaidAmount,
          costTotal, baseProfit, cashAccountId, user.userId, user.userId, dto.notes ?? null,
          clientRequestId, dto.parentInvoiceId ?? null,
          couponRow?.code ?? null,
          Number(dto.orderType ?? 1), dto.deliveryAddress ?? null, toBase(deliveryFee, fxRate), toBase(serviceCharge, fxRate),
          dto.driverName ?? null, dto.driverPhone ?? null, dto.tableRef ?? null, repId ?? null,
           invoiceType === 2 ? (String(dto.supplierEInvoiceUuid ?? '').trim() || null) : null,
           invoiceType === 2 ? (String(dto.supplierTaxRegistration ?? '').trim() || null) : null,
           // F2 — an explicit due date wins; otherwise the party's terms.
           asIsoDate(dto.dueDate) ?? null, partyTermsDays,
           docCurrency.currencyCode, fxRate, docCurrency.rateDate,
           foreignSubTotal, foreignDiscountAmount, foreignTaxAmount, foreignTotalAmount, foreignPaidAmount,
        ],
      );
      const invoiceId = Number(invoice.rows[0].invoice_id);

      // B5.1 — persist the approved credit-limit override (decision taken pre-insert).
      if (pendingCreditOverride && partyId) {
        await client.query(
          `INSERT INTO sales_credit_overrides
             (invoice_id, party_id, branch_id, exposure, credit_limit, excess, was_overdue, overridden_by, reason)
           VALUES ($1::bigint,$2::int,$3::int,$4::numeric,$5::numeric,$6::numeric,$7,$8::int,$9)`,
          [invoiceId, partyId, effectiveBranch, pendingCreditOverride.exposure, pendingCreditOverride.limit,
           pendingCreditOverride.excess, false, user.userId, pendingCreditOverride.reason],
        );
      }

      // ---- B2 / D-18: GRN matching for purchase invoices ----------------
      // Explicit receipt_links win; otherwise FIFO over open GRN lines for the
      // same item. grnProvisional = Σ(link.qty × receipt_line.unit_cost).
      // purchase_invoice_links records every link (partial/multiple supported).
      let grnProvisional = 0;
      // F1 — how much of each item was already received through a GRN. The
      // invoice adds only the rest to stock, so nothing is counted twice.
      const grnMatchedByItem = new Map<number, number>();
      if (invoiceType === 2) {
        const links = Array.isArray(dto.receiptLinks) ? dto.receiptLinks : [];
        if (links.length) {
          for (const link of links) {
            const receiptLineId = Number((link as any).receiptLineId ?? (link as any).receipt_line_id ?? 0);
            const qty = round6(Number(link.qty ?? 0));
            if (!receiptLineId || !(qty > 0)) throw new BadRequestException('بيانات ربط الاستلام غير صحيحة');
            const rl = await client.query<any>(
              `SELECT prl.receipt_id, prl.item_id, prl.unit_id, prl.accepted_qty, prl.unit_cost,
                      pr.branch_id, pr.party_id, pr.status, pr.posting_status
                 FROM purchase_receipt_lines prl
                 JOIN purchase_receipts pr ON pr.receipt_id = prl.receipt_id
                WHERE prl.line_id = $1::bigint
                FOR UPDATE OF prl, pr`,
              [receiptLineId],
            );
            if (!rl.rows.length) throw new BadRequestException('سطر محضر الاستلام غير موجود');
            const row = rl.rows[0];
            if (Number(row.branch_id) !== Number(effectiveBranch)) {
              throw new BadRequestException('سطر الاستلام يخص فرعًا آخر');
            }
            if (Number(row.status) === 5) throw new BadRequestException('محضر الاستلام ملغي');
            // Lock + recheck the receipt header: reversal holds the SAME row
            // lock, so either the link commits first (reversal then refuses)
            // or the reversal commits first (this path refuses here).
            if (Number(row.posting_status) !== 2) {
              throw new BadRequestException('محضر الاستلام معكوس أو غير مرحّل — لا يمكن ربط فاتورة به');
            }
            const already = await client.query<{ used: number }>(
              `SELECT COALESCE(SUM(invoiced_qty), 0) AS used
                 FROM purchase_invoice_links
                WHERE receipt_line_id = $1::bigint AND voided_at IS NULL`,
              [receiptLineId],
            );
            if (Number(already.rows[0].used) + qty > Number(row.accepted_qty) + 1e-6) {
              if (!user.permissions.includes('purchases.approve_exception')) {
                throw new BadRequestException(
                  `الكمية المطلوبة ربطها (${qty}) تتجاوز المقبول في محضر الاستلام (${row.accepted_qty})`,
                );
              }
              // With exception permission the excess is recorded unmatched (escalated).
            }
            const matchQty = Math.min(qty, Number(row.accepted_qty) - Number(already.rows[0].used));
            if (matchQty > 0) {
              await client.query(
                `INSERT INTO purchase_invoice_links
                   (invoice_id, receipt_id, receipt_line_id, item_id, invoiced_qty)
                 VALUES ($1::bigint,$2::bigint,$3::bigint,$4::int,$5::numeric)
                 ON CONFLICT (invoice_id, receipt_id, receipt_line_id, item_id)
                 DO UPDATE SET invoiced_qty = EXCLUDED.invoiced_qty`,
                [invoiceId, row.receipt_id, receiptLineId, row.item_id, matchQty],
              );
              grnProvisional = round2(grnProvisional + round2(matchQty * Number(row.unit_cost)));
              // F1 — receipt lines are stated in their own unit; stock is base
              // units, so convert before deciding what the invoice still owes.
              const matchedBase = await toBaseUnits(
                client, Number(row.item_id), Number(row.unit_id), matchQty,
              );
              grnMatchedByItem.set(
                Number(row.item_id),
                round6((grnMatchedByItem.get(Number(row.item_id)) ?? 0) + matchedBase),
              );
            }
          }
        } else {
          // FIFO: oldest open GRN line per invoice item, same branch + supplier.
          for (const line of computed) {
            const open = await client.query<any>(
              `SELECT prl.line_id, prl.receipt_id, prl.item_id, prl.unit_id, prl.unit_cost, pr.posting_status,
                      prl.accepted_qty - COALESCE((SELECT SUM(pil.invoiced_qty) FROM purchase_invoice_links pil
                        WHERE pil.receipt_line_id = prl.line_id AND pil.voided_at IS NULL), 0) AS open_qty
                 FROM purchase_receipt_lines prl
                 JOIN purchase_receipts pr ON pr.receipt_id = prl.receipt_id
                WHERE prl.item_id = $1::int AND pr.branch_id = $2::int
                  AND ($3::int = 0 OR pr.party_id = $3::int)
                  AND pr.status <> 5 AND pr.posting_status = 2 AND prl.accepted_qty > 0
                ORDER BY pr.receipt_date, prl.receipt_id, prl.line_no
                FOR UPDATE OF prl, pr`,
              [line.itemId, effectiveBranch, partyId ?? 0],
            );
            let need = round6(line.baseQty);
            for (const r of open.rows) {
              if (need <= 1e-6) break;
              const take = Math.min(need, round6(Number(r.open_qty)));
              if (take <= 1e-6) continue;
              await client.query(
                `INSERT INTO purchase_invoice_links
                   (invoice_id, receipt_id, receipt_line_id, item_id, invoiced_qty)
                 VALUES ($1::bigint,$2::bigint,$3::bigint,$4::int,$5::numeric)
                 ON CONFLICT (invoice_id, receipt_id, receipt_line_id, item_id)
                 DO UPDATE SET invoiced_qty = EXCLUDED.invoiced_qty`,
                [invoiceId, r.receipt_id, r.line_id, r.item_id, take],
              );
              grnProvisional = round2(grnProvisional + round2(take * Number(r.unit_cost)));
              const matchedBase = await toBaseUnits(
                client, Number(r.item_id), Number(r.unit_id), take,
              );
              grnMatchedByItem.set(
                Number(r.item_id),
                round6((grnMatchedByItem.get(Number(r.item_id)) ?? 0) + matchedBase),
              );
              need = round6(need - take);
            }
          }
        }
      }

      // F1 — spread the matched receipt quantities over the invoice lines so
      // each line knows what part of it is already in stock.
      const matchedQtyByLine = new Map<number, number>();
      let purchaseMatchedValue = 0;
      if (invoiceType === 2 && grnMatchedByItem.size) {
        const left = new Map(grnMatchedByItem);
        for (const line of computed) {
          const available = left.get(Number(line.itemId)) ?? 0;
          if (available <= 1e-6) continue;
          const take = round6(Math.min(Number(line.baseQty), available));
          if (take <= 1e-6) continue;
          matchedQtyByLine.set(line.lineNumber, take);
          left.set(Number(line.itemId), round6(available - take));
          purchaseMatchedValue = round2(purchaseMatchedValue + round2(take * Number(line.baseUnitCost)));
        }
      }

      if (tradeDiscountApplied) {
        await logActivity(client, { userId: user.userId, branchId: effectiveBranch,
          action: 'sales.trade_discount.applied', entity: 'invoice', entityId: String(invoiceId),
          details: `خصم تجاري ${tradeDiscountPct}% من قائمة الأسعار ${resolvedPriceListId}`, ip });
      }

      const insertedLineIds: number[] = [];
      for (const line of computed) {
        const parentLineId = line.parentLineIndex !== undefined
          ? insertedLineIds[line.parentLineIndex] ?? null
          : null;
        const insertedLine = await client.query<{ invoice_line_id: number }>(
          `INSERT INTO invoice_lines
             (invoice_id, line_number, item_id, unit_id, quantity, unit_price, discount_pct, discount_amount,
              tax_pct, tax_amount, line_total, unit_cost, serial_no, expiry_date, notes,
              parent_line_id, is_modifier, returned_from_line_id, damaged_qty, cn_parent_line_id, tax_category_id,
              price_list_id, price_list_version_id,
              foreign_unit_price, foreign_discount_amount, foreign_tax_amount, foreign_line_total)
           VALUES ($1::bigint,$2::int,$3::int,$4::int,$5::numeric,$6::numeric,$7::numeric,$8::numeric,
                   $9::numeric,$10::numeric,$11::numeric,$12::numeric,$13::text,$14::date,$15::text,
                   $16::bigint,$17::boolean,$18::bigint,$19::numeric,$20::bigint,$21::smallint,
                   $22::bigint,$23::bigint,
                   $24::numeric,$25::numeric,$26::numeric,$27::numeric)
           RETURNING invoice_line_id`,
          [
            invoiceId, line.lineNumber, line.itemId, line.unitId, line.quantity,
            // F4 — the accounting columns carry the base-currency value; the
            // `foreign_*` columns keep exactly what the document printed.
            round4(Number(line.unitPrice) * fxRate), line.discountPct, toBase(line.discountAmount, fxRate),
            line.taxPct, toBase(line.taxAmount, fxRate), toBase(line.lineTotal, fxRate), line.unitCost, line.serialNo,
            line.expiryDate, line.notes, parentLineId, !!line.isModifier, line.returnedFromLineId ?? null, line.damagedQty ?? 0, line.cnParentLineId ?? null, line.taxCategoryId ?? null,
            line.priceListId ?? null, line.priceListVersionId ?? null,
            Number(line.unitPrice), line.discountAmount, line.taxAmount, line.lineTotal,
          ],
        );
        insertedLineIds.push(Number(insertedLine.rows[0].invoice_line_id));

        // F1 — a purchase invoice brings in the goods it was not already
        // handed through a GRN. The receipt already added the matched
        // quantity, so moving it again would double count; the unmatched part
        // is the invoice's own goods-in, at the invoice price.
        // DAA-07 — a purchase return moves stock only when the parent put the
        // goods into inventory (a GRN, or an invoice-first purchase after F1).
        const matchedBaseQty = matchedQtyByLine.get(line.lineNumber) ?? 0;
        const purchaseMoveQty = invoiceType === 2 ? round6(line.baseQty - matchedBaseQty) : 0;
        const movesOther = invoiceType !== 2 && line.trackQuantity && !isCreditNote
          && !(invoiceType === 4 && !parentDebitedInventory);
        const movesPurchase = invoiceType === 2 && line.trackQuantity && purchaseMoveQty > 1e-6;
        if (!isCreditNote && (movesOther || movesPurchase)) {
          await applyMovement(client, {
            branchId: effectiveBranch,
            warehouseId: dto.warehouseId,
            itemId: line.itemId,
            unitId: line.unitId,
            baseUnitId: line.baseUnitId,
            moveType: TYPE_MOVE[invoiceType] ?? 'sales',
            ip,
            quantity: movesPurchase ? purchaseMoveQty : (isReturn ? line.goodBaseQty : line.baseQty),
            unitCost: line.baseUnitCost,
            referenceType: 1,
            referenceId: invoiceId,
            referenceNo: invoiceNo,
            periodId,
            movementDate: businessDate, // DAA-13: same business date as the journal below
            preserveAvgCost: isReturn,
            serialNo: line.serialNo,
            expiryDate: line.expiryDate,
            userId: user.userId,
          });
          // TD-16 — release the write-down proportionally to the sold qty.
          const nrvPerUnit = Number(line.nrvPerUnit ?? 0);
          if (nrvPerUnit > 0 && (isReturn ? line.goodBaseQty : line.baseQty) > 0) {
            const soldQty = isReturn ? line.goodBaseQty : line.baseQty;
            await client.query(
              `UPDATE item_warehouse_qty SET nrv_write_down = GREATEST(nrv_write_down - $4, 0)
                WHERE item_id = $1::int AND warehouse_id = $2::int AND unit_id = $3::int`,
              [line.itemId, dto.warehouseId, line.baseUnitId, nrvPerUnit * soldQty],
            );
          }
        }

      }
      // F5 — a credit sale must name its customer. The journal debits the
      // receivables control account (1103) whether or not a party is set, so a
      // sale left with a balance and no customer grew AR with nobody on the
      // other side of it: the balance sheet showed receivables no statement
      // could explain. A cash sale paid in full is unaffected.
      // Scope: the credit sale (payment type 3, "آجل"). A cash invoice that
      // happens to be partly paid is a normal POS flow in this app and is left
      // as it is; the credit document is the one that must name its customer.
      if (!partyId && remaining !== 0 && invoiceType === 1 && Number(dto.paymentType ?? 1) === 3) {
        throw new BadRequestException(
          'البيع الآجل يتطلب تحديد العميل — لا يمكن ترك مبلغ مستحق على فاتورة بلا عميل',
        );
      }
      // customer / supplier ledger
      if (partyId && baseRemaining !== 0) {
        const partyDebit = invoiceType === 1 || invoiceType === 4;
        await client.query(
          `INSERT INTO ledger_entries
             (branch_id, party_id, entry_date, direction, entry_type, amount, invoice_id, cash_account_id,
              reference_no, notes, created_by)
           VALUES ($1,$2,$10::date, $3, 1, $4, $5, $6, $7, $8, $9)`,
          [
            effectiveBranch, partyId, partyDebit ? 1 : 2, baseRemaining, invoiceId, cashAccountId,
            invoiceNo, dto.notes ?? null, user.userId,
            // F4 — the subsidiary ledger is dated by the document, never by the
            // moment it was typed, or the statement disagrees with the GL.
            businessDate,
          ],
        );
      }

      // cash movement for every collected payment
      const cashIn = invoiceType === 1 || invoiceType === 4;
      const glPayments: { glAccountId: number; amount: number }[] = [];
      for (const payment of paymentRows) {
        await client.query(
          `INSERT INTO invoice_payments
             (invoice_id, payment_method, amount, cash_account_id, reference_no, notes, created_by)
           VALUES ($1::bigint,$2::int,$3::numeric,$4::int,$5::text,$6::text,$7::int)`,
          [invoiceId, payment.method, toBase(payment.amount, fxRate), payment.cashAccountId,
            payment.referenceNo, payment.notes, user.userId],
        );
        await client.query(
          `INSERT INTO cash_transactions
             (branch_id, cash_account_id, direction, amount, transaction_date, description, party_id, invoice_id,
              period_id, shift_id, created_by, currency_code, exchange_rate, base_amount)
           VALUES ($1,$2,$3,$4, $11::date, $5, $6, $7, $8, $9, $10, $12::text, $13::numeric, $14::numeric)`,
          [
            effectiveBranch, payment.cashAccountId, cashIn ? 1 : 2, payment.amount,
            `فاتورة ${invoiceNo}`, partyId ?? null, invoiceId, periodId,
            payment.cashAccountId === shiftAccountId ? shiftId : null, user.userId,
            businessDate,
            docCurrency.currencyCode, fxRate, toBase(payment.amount, fxRate),
          ],
        );
        const glAccount = await client.query<{ gl_account_id: number | null }>(
          'SELECT gl_account_id FROM cash_accounts WHERE cash_account_id = $1::int',
          [payment.cashAccountId],
        );
        const glAccountId = glAccount.rows[0]?.gl_account_id
          ?? (await resolveMapping(client, 'CASH'))?.accountId;
        if (glAccountId) glPayments.push({ glAccountId: Number(glAccountId), amount: toBase(payment.amount, fxRate) });
      }

      // ---- general ledger ------------------------------------------------
      // The invoice and its journal are written inside the same transaction,
      // so the ledger can never drift away from the operational tables.
      const journalId = await postInvoiceJournal(client, {
        branchId: effectiveBranch,
        invoiceType,
        invoiceId,
        invoiceNo,
        partyId: partyId ?? null,
        cashAccountId: cashAccountId ?? null,
        paidAmount: basePaidAmount,
        remaining: baseRemaining,
        payments: glPayments,
        grossSales: baseSubTotal,
        discountTotal: baseDiscountAmount,
        headerDiscount: toBase(headerDiscount, fxRate),
        taxTotal: baseTaxAmount,
        deliveryFee: toBase(deliveryFee, fxRate),
        serviceCharge: toBase(serviceCharge, fxRate),
        costTotal,
        damagedCost: isReturn ? damagedCostTotal : 0,
        grnProvisional: invoiceType === 2 ? grnProvisional : 0,
        // F1 — value of the invoice net that a GRN did not already cover: it
        // debits INVENTORY (and moves stock) instead of GRNI.
        matchedInvoiceValue: invoiceType === 2 ? purchaseMatchedValue : 0,
        parentHasGrnLinks: invoiceType === 4 ? parentHasGrnLinks : undefined,
        parentDebitedInventory: invoiceType === 4 ? parentDebitedInventory : undefined,
        landedCostAmount: invoiceType === 4 ? landedReturnTotal : undefined,
        userId: user.userId,
        journalDate: businessDate,
        // F4 — the journal records the document's currency and rate while its
        // entry amounts stay in the base currency.
        currencyCode: docCurrency.currencyCode,
        exchangeRate: fxRate,
        backpostReason: documentBackpostReason,
      });
      if (journalId) {
        await client.query('UPDATE invoices SET gl_journal_id = $2::bigint WHERE invoice_id = $1::bigint',
          [invoiceId, journalId]);
      }

      // The coupon is consumed by this invoice.
      if (couponRow) {
        await client.query(
          'UPDATE coupons SET used_count = used_count + 1 WHERE coupon_id = $1::int',
          [Number(couponRow.coupon_id)],
        );
      }

      // GAP-01 Part C — an edit re-writes the invoice through this same method,
      // but the edit is already attributed by `invoice.edit` in reverseForEdit.
      // Logging `invoice.post.*` again would create a SECOND row for the same
      // invoice_id (C8: post=2, total=3) — only log the original posting.
      if (!editOf) {
        await logActivity(client, {
          userId: user.userId,
          branchId: effectiveBranch,
          action: INVOICE_POST_ACTION[invoiceType] ?? 'invoice.post',
          entity: 'invoice',
          entityId: String(invoiceId),
          details: `رقم ${invoiceNo}`,
          ip,
        });
      }

      this.live.publish({
        type: 'invoice.posted',
        branchId: effectiveBranch,
        warehouseId: dto.warehouseId,
        itemIds: computed.map((line) => line.itemId),
        invoiceId,
      });

      return {
        invoiceId, invoiceNo,
        // Base-currency figures (the books) plus the document's own figures.
        totalAmount: baseTotalAmount, paidAmount: basePaidAmount, remaining: baseRemaining,
        currencyCode: docCurrency.currencyCode, exchangeRate: fxRate, rateDate: docCurrency.rateDate,
        foreignTotalAmount, foreignPaidAmount,
        parentInvoiceId: dto.parentInvoiceId ?? null,
      };
    });
    } catch (err: any) {
      // GAP-06: atomic idempotency — on concurrent duplicate insert the UNIQUE
      // index aborts the tx; re-read the original and return duplicate (200).
      if (clientRequestId && err?.code === '23505' && String(err?.constraint ?? '') === 'ux_invoices_client_request') {
        const existing = await this.db.one<any>(
          `SELECT invoice_id AS "invoiceId", invoice_no AS "invoiceNo", total_amount AS "totalAmount",
                  paid_amount AS "paidAmount", (total_amount - paid_amount) AS "remaining",
                  parent_invoice_id AS "parentInvoiceId"
             FROM invoices WHERE client_request_id = $1`,
          [clientRequestId],
        );
        if (existing) return { ...existing, duplicate: true };
      }
      throw err;
    }
  }

  /** Looks up a coupon and rejects the ones that cannot be used. */
  private async resolveCoupon(client: PoolClient, code: string, branchId: number) {
    const result = await client.query<any>(
      `SELECT * FROM coupons
        WHERE UPPER(code) = UPPER($1::text)
          AND is_active = true
          AND (branch_id IS NULL OR branch_id = $2::int)
        LIMIT 1`,
      [code.trim(), branchId],
    );
    if (!result.rows.length) throw new BadRequestException('كود الكوبون غير صحيح');
    const coupon = result.rows[0];
    if (coupon.start_date && new Date(coupon.start_date) > new Date()) {
      throw new BadRequestException('الكوبون لم يبدأ بعد');
    }
    if (coupon.end_date && new Date(coupon.end_date) < new Date()) {
      throw new BadRequestException('انتهت صلاحية الكوبون');
    }
    if (coupon.usage_limit && Number(coupon.used_count) >= Number(coupon.usage_limit)) {
      throw new BadRequestException('انتهى عدد مرات استخدام الكوبون');
    }
    return coupon;
  }

  /**
   * Reverses every effect of an invoice so that it can be edited.
   * The original movements stay in the ledger as reversals (audit friendly)
   * and the invoice is then written again with the new data.
   */
  private async reverseForEdit(client: PoolClient, invoiceId: number, user: AuthUser, ip: string) {
    const header = await client.query<any>(
      'SELECT * FROM invoices WHERE invoice_id = $1::bigint FOR UPDATE',
      [invoiceId],
    );
    if (!header.rows.length) throw new BadRequestException('الفاتورة غير موجودة');
    const invoice = header.rows[0];
    if (Number(invoice.status) === 3) throw new BadRequestException('الفاتورة ملغاة بالفعل');

    const invoiceType = Number(invoice.invoice_type);
    if (![1, 2].includes(invoiceType)) {
      throw new BadRequestException('تعديل المرتجعات غير مسموح — ألغِ الفاتورة الأصلية بدلًا من ذلك');
    }

    // A settled invoice must not change underneath its voucher.
    const allocations = await client.query<{ c: number }>(
      'SELECT count(*)::int AS c FROM invoice_allocations WHERE invoice_id = $1::bigint',
      [invoiceId],
    );
    if (Number(allocations.rows[0].c) > 0) {
      throw new BadRequestException('الفاتورة مخصَّصة لسند — ألغِ السند أولاً');
    }
    // Tax documents are immutable once issued.
    const zatca = await client.query<{ c: number }>(
      'SELECT count(*)::int AS c FROM zatca_invoices WHERE invoice_id = $1::bigint',
      [invoiceId],
    );
    const eta = await client.query<{ c: number }>(
      'SELECT count(*)::int AS c FROM eta_invoices WHERE invoice_id = $1::bigint',
      [invoiceId],
    );
    if (Number(zatca.rows[0].c) > 0 || Number(eta.rows[0].c) > 0) {
      throw new BadRequestException('الفاتورة مرتبطة بمستند ضريبي — لا يمكن تعديلها');
    }

    const lines = await client.query<any>(
      'SELECT * FROM invoice_lines WHERE invoice_id = $1::bigint ORDER BY line_number',
      [invoiceId],
    );
    const reverseType: Record<number, MoveType> = { 1: 'salesReturn', 2: 'purchaseReturn', 3: 'sales', 4: 'purchase' };

    // F1 — reverse exactly the movements this invoice wrote. An invoice-first
    // purchase only moved the quantity no GRN had already received, so
    // reversing the whole line quantity would take stock that never came from
    // the invoice. Documents with no movement of their own reverse nothing.
    const written = await client.query<any>(
      `SELECT item_id, unit_id, move_type, quantity, unit_cost
         FROM stock_movements
        WHERE reference_type = 1 AND reference_id = $1::bigint AND reference_no = $2::text
        ORDER BY stock_movement_id`,
      [invoiceId, invoice.invoice_no],
    );
    // move_type holds MOVE_CODE (1 purchase, 2 sales, 3 sales return,
    // 4 purchase return); quantity is signed, so the mirror is by code and
    // the size is the absolute value.
    const mirrorByCode: Record<number, MoveType> = {
      1: 'purchaseReturn', 2: 'salesReturn', 3: 'purchase', 4: 'sales',
    };
    for (const row of written.rows) {
      const movedQty = Math.abs(Number(row.quantity));
      if (!(movedQty > 0)) continue;
      await applyMovement(client, {
        branchId: Number(invoice.branch_id),
        warehouseId: Number(invoice.warehouse_id),
        itemId: Number(row.item_id),
        unitId: Number(row.unit_id),
        moveType: mirrorByCode[Number(row.move_type)] ?? reverseType[invoiceType] ?? 'adjustmentOut',
        quantity: movedQty,
        unitCost: Number(row.unit_cost),
        referenceType: 1,
        referenceId: invoiceId,
        referenceNo: `${invoice.invoice_no}-E`,
        periodId: invoice.period_id,
        userId: user.userId,
        notes: 'تعديل فاتورة',
      });
    }

    // The party ledger and the cash movements are reversed with entries so
    // the history of the invoice stays visible.
    await client.query(
      `INSERT INTO ledger_entries
         (branch_id, party_id, entry_date, direction, entry_type, amount, invoice_id, cash_account_id,
          reference_no, notes, created_by)
       SELECT branch_id, party_id, $4::date, CASE WHEN direction = 1 THEN 2 ELSE 1 END, 5, amount,
              invoice_id, cash_account_id, COALESCE(reference_no, '') || '-E', $2, $3
         FROM ledger_entries
        WHERE invoice_id = $1 AND entry_type <> 5`,
      [invoiceId, `عكس تعديل فاتورة ${invoice.invoice_no}`, user.userId, invoice.invoice_date],
    );

    await client.query(
      `INSERT INTO cash_transactions
         (branch_id, cash_account_id, direction, category_id, amount, transaction_date, description,
          party_id, invoice_id, transfer_group_id, period_id, shift_id, created_by)
       SELECT branch_id, cash_account_id, CASE WHEN direction = 1 THEN 2 ELSE 1 END, category_id, amount,
              $4::date, $2, party_id, invoice_id, transfer_group_id, period_id, shift_id, $3
         FROM cash_transactions
        WHERE invoice_id = $1 AND COALESCE(description, '') NOT LIKE 'عكس%'`,
      [invoiceId, `عكس تعديل فاتورة ${invoice.invoice_no}`, user.userId, invoice.invoice_date],
    );

    // The payments of the previous version are superseded.
    await client.query('DELETE FROM invoice_payments WHERE invoice_id = $1::bigint', [invoiceId]);
    await client.query('DELETE FROM invoice_lines WHERE invoice_id = $1::bigint', [invoiceId]);

    // The coupon that was consumed by the old version is released.
    if (invoice.coupon_code) {
      await client.query(
        'UPDATE coupons SET used_count = GREATEST(used_count - 1, 0) WHERE UPPER(code) = UPPER($1::text)',
        [invoice.coupon_code],
      );
    }

    // The accounting journal is reversed with a mirror entry, dated on the
    // document. When that period is closed the reversal needs the backpost
    // permission: the same authority that lets a user touch a closed period.
    let editBackpostReason: string | null = null;
    if (invoice.gl_journal_id) {
      const originalPeriod = await resolvePeriod(
        client, Number(invoice.branch_id), asIsoDate(invoice.invoice_date) ?? todayIso(),
      );
      if (originalPeriod.isClosed || originalPeriod.manualLock) {
        if (!user.permissions.includes('accounting.backpost')) {
          throw new BadRequestException(
            `الفاتورة في فترة مقفلة «${originalPeriod.name}» — تعديلها يحتاج صلاحية «ترحيل إلى فترة مقفلة» (accounting.backpost)`,
          );
        }
        editBackpostReason = `عكس تعديل فاتورة ${invoice.invoice_no} داخل فترة مقفلة «${originalPeriod.name}» بتصريح`;
      }
      await reverseJournal(client, Number(invoice.gl_journal_id), {
        userId: user.userId,
        description: `عكس تعديل فاتورة ${invoice.invoice_no}`,
        backpostReason: editBackpostReason,
      });
    }

    await logActivity(client, {
      userId: user.userId,
      branchId: Number(invoice.branch_id),
      action: 'invoice.edit',
      entity: 'invoice',
      entityId: String(invoiceId),
      details: `تعديل فاتورة ${invoice.invoice_no}`,
      ip,
    });

    return invoice;
  }

  /** Invoice types the current user is allowed to read. */
  private allowedTypes(user: AuthUser): number[] {
    const types: number[] = [];
    if (user.permissions.includes('sales.view') || user.permissions.includes('pos.operate')) {
      types.push(1, 3, 6); // 6 = B5.4 sales credit note
    }
    if (user.permissions.includes('purchases.view') || user.permissions.includes('purchases.manage')) {
      types.push(2, 4);
    }
    if (!types.length) throw new ForbiddenException('ليس لديك صلاحية لعرض الفواتير');
    return types;
  }

  async list(params: {
    type?: number; types?: number[]; partyId?: number; branchId?: number; search?: string; from?: string; to?: string;
    page: number; pageSize: number; user: AuthUser;
  }) {
    const offset = (params.page - 1) * params.pageSize;
    const search = params.search?.trim() ?? '';
    const like = `%${search}%`;
    let allowedTypes = this.allowedTypes(params.user);
    if (params.types?.length) {
      allowedTypes = allowedTypes.filter((t) => params.types!.includes(t));
      if (!allowedTypes.length) throw new ForbiddenException('ليس لديك صلاحية لعرض هذا النوع من الفواتير');
    }
    if (params.type && !allowedTypes.includes(params.type)) {
      throw new ForbiddenException('ليس لديك صلاحية لعرض هذا النوع من الفواتير');
    }

    const from = `
       FROM invoices i
       LEFT JOIN parties p ON p.party_id = i.party_id
       LEFT JOIN branches b ON b.branch_id = i.branch_id
       LEFT JOIN warehouses w ON w.warehouse_id = i.warehouse_id`;

    const where = `WHERE ($1::int = 0 OR i.invoice_type = $1)
                   AND ($2::int = 0 OR i.branch_id = $2)
                   AND ($3::text = '' OR i.invoice_no ILIKE $4 OR COALESCE(p.name,'') ILIKE $4)
                   AND ($5::date IS NULL OR i.invoice_date >= $5::date)
                   AND ($6::date IS NULL OR i.invoice_date <= $6::date)
                   AND i.status <> 3
                   AND ($8::int = 0 OR i.party_id = $8)
                   AND i.invoice_type = ANY($7::int[])`;

    const args = [
      params.type ?? 0, params.branchId ?? 0, search, like, params.from || null, params.to || null, allowedTypes,
      params.partyId ?? 0,
    ];

    const items = await this.db.query(
      `SELECT i.invoice_id AS "invoiceId", i.invoice_no AS "invoiceNo", i.invoice_type AS "invoiceType",
              i.branch_id AS "branchId", b.name AS "branchName", i.warehouse_id AS "warehouseId",
              w.name AS "warehouseName", i.party_id AS "partyId", p.name AS "partyName", i.invoice_date AS "invoiceDate",
              i.created_at AS "createdAt",
              i.payment_type AS "paymentType", i.sub_total AS "subTotal", i.discount_amount AS "discountAmount",
              i.tax_amount AS "taxAmount", i.total_amount AS "totalAmount", i.paid_amount AS "paidAmount",
              (i.total_amount - i.paid_amount) AS remaining,
              i.profit_amount AS "profitAmount", i.status, i.notes, i.parent_invoice_id AS "parentInvoiceId",
              i.currency_code AS "currencyCode", i.exchange_rate AS "exchangeRate",
              i.foreign_total_amount AS "foreignTotalAmount", i.foreign_paid_amount AS "foreignPaidAmount"
         ${from} ${where}
        ORDER BY i.invoice_date DESC, i.invoice_id DESC
        LIMIT $9 OFFSET $10`,
      [...args, params.pageSize, offset],
    );

    const total = await this.db.count(`SELECT COUNT(*)::int AS count ${from} ${where}`, args);
    const totals = await this.db.one<any>(
      `SELECT COALESCE(SUM(i.total_amount),0) AS total, COALESCE(SUM(i.paid_amount),0) AS paid
         ${from} ${where}`,
      args,
    );

    return { items, total, page: params.page, pageSize: params.pageSize, totals };
  }

  async findOne(id: number, user: AuthUser) {
    const header = await this.db.one<any>(
      `SELECT i.invoice_id AS "invoiceId", i.invoice_no AS "invoiceNo", i.invoice_type AS "invoiceType",
              i.branch_id AS "branchId", b.name AS "branchName", i.warehouse_id AS "warehouseId", w.name AS "warehouseName",
              i.party_id AS "partyId", p.name AS "partyName", i.invoice_date AS "invoiceDate",
              i.created_at AS "createdAt", i.due_date AS "dueDate",
              i.payment_type AS "paymentType", i.sub_total AS "subTotal", i.discount_amount AS "discountAmount",
              i.tax_amount AS "taxAmount", i.total_amount AS "totalAmount", i.paid_amount AS "paidAmount",
              i.cost_total AS "costTotal", i.profit_amount AS "profitAmount", i.status, i.notes,
              i.cash_account_id AS "cashAccountId", i.created_by AS "createdBy", u.full_name AS "createdByName",
              i.coupon_code AS "couponCode",
              i.order_type AS "orderType", i.delivery_address AS "deliveryAddress",
              i.delivery_fee AS "deliveryFee", i.service_charge AS "serviceCharge",
              i.driver_name AS "driverName",
              i.driver_phone AS "driverPhone", i.table_ref AS "tableRef",
              i.gl_journal_id AS "glJournalId",
              i.currency_code AS "currencyCode", i.exchange_rate AS "exchangeRate", i.fx_rate_date AS "fxRateDate",
              i.foreign_sub_total AS "foreignSubTotal", i.foreign_discount_amount AS "foreignDiscountAmount",
              i.foreign_tax_amount AS "foreignTaxAmount", i.foreign_total_amount AS "foreignTotalAmount",
              i.foreign_paid_amount AS "foreignPaidAmount", i.fx_difference AS "fxDifference",
              i.parent_invoice_id AS "parentInvoiceId", pi.invoice_no AS "parentInvoiceNo"
         FROM invoices i
         LEFT JOIN parties p ON p.party_id = i.party_id
         LEFT JOIN branches b ON b.branch_id = i.branch_id
         LEFT JOIN warehouses w ON w.warehouse_id = i.warehouse_id
         LEFT JOIN users u ON u.user_id = i.created_by
         LEFT JOIN invoices pi ON pi.invoice_id = i.parent_invoice_id
        WHERE i.invoice_id = $1`,
      [id],
    );
    if (!header) return null;

    if (!this.allowedTypes(user).includes(Number(header.invoiceType))) {
      throw new ForbiddenException('ليس لديك صلاحية لعرض هذه الفاتورة');
    }

    const lines = await this.db.query(
      `SELECT l.invoice_line_id AS "invoiceLineId", l.line_number AS "lineNumber", l.item_id AS "itemId",
              it.code AS "itemCode", it.name AS "itemName", l.unit_id AS "unitId", u.name AS "unitName",
              l.quantity, l.unit_price AS "unitPrice", l.discount_pct AS "discountPct",
              l.discount_amount AS "discountAmount", l.tax_pct AS "taxPct", l.tax_amount AS "taxAmount",
              l.line_total AS "lineTotal", l.unit_cost AS "unitCost", l.serial_no AS "serialNo",
              l.foreign_unit_price AS "foreignUnitPrice", l.foreign_discount_amount AS "foreignDiscountAmount",
              l.foreign_tax_amount AS "foreignTaxAmount", l.foreign_line_total AS "foreignLineTotal",
              l.expiry_date AS "expiryDate", l.notes,
              l.parent_line_id AS "parentLineId", l.is_modifier AS "isModifier"
         FROM invoice_lines l
         JOIN items it ON it.item_id = l.item_id
         LEFT JOIN units u ON u.unit_id = l.unit_id
        WHERE l.invoice_id = $1 ORDER BY l.line_number`,
      [id],
    );

    const payments = await this.db.query(
      `SELECT p.invoice_payment_id AS "paymentId", p.payment_method AS "method", p.amount,
              p.cash_account_id AS "cashAccountId", c.name AS "cashAccountName",
              p.reference_no AS "referenceNo", p.notes, p.created_at AS "paidAt"
         FROM invoice_payments p
         LEFT JOIN cash_accounts c ON c.cash_account_id = p.cash_account_id
        WHERE p.invoice_id = $1::bigint ORDER BY p.invoice_payment_id`,
      [id],
    );

    return { header, lines, payments };
  }

  /** Cancels an invoice and reverses its stock, ledger and cash effects with new entries. */
  async cancel(id: number, user: AuthUser, expectedTypes: number[], ip: string, cancelReason?: string) {
    return this.db.transaction(async (client) => {
      const invoice = await client.query<any>('SELECT * FROM invoices WHERE invoice_id = $1 FOR UPDATE', [id]);
      if (!invoice.rows.length) throw new BadRequestException('الفاتورة غير موجودة');
      const header = invoice.rows[0];
      if (Number(header.status) === 3) throw new BadRequestException('الفاتورة ملغاة بالفعل');

      const invoiceType = Number(header.invoice_type);
      if (expectedTypes && !expectedTypes.includes(invoiceType)) {
        throw new BadRequestException('نوع الفاتورة لا يطابق المسار المطلوب');
      }
      const canCancel = invoiceType === 2 || invoiceType === 4
        ? user.permissions.includes('purchases.manage')
        : user.permissions.includes('sales.manage');
      if (!canCancel) throw new ForbiddenException('ليس لديك صلاحية إلغاء هذه الفاتورة');

      // F3b — cancelling a document whose period is closed needs the backpost
      // permission; the reversal is dated on the document, so it lands inside
      // that period and assertPeriodOpen demands a documented authority.
      let cancelBackpostReason: string | null = null;
      const documentPeriod = await resolvePeriod(
        client, Number(header.branch_id), asIsoDate(header.invoice_date) ?? todayIso(),
      );
      if (documentPeriod.isClosed || documentPeriod.manualLock) {
        if (!user.permissions.includes('accounting.backpost')) {
          throw new BadRequestException(
            `الفاتورة في فترة مقفلة «${documentPeriod.name}» — إلغاؤها يحتاج صلاحية «ترحيل إلى فترة مقفلة» (accounting.backpost)`,
          );
        }
        cancelBackpostReason = `عكس إلغاء فاتورة ${header.invoice_no} داخل فترة مقفلة «${documentPeriod.name}» بتصريح`;
      }

      // DAA-04 — an invoice with a live voucher allocation must not be
      // cancelled: the voucher would keep pointing at a dead invoice and the
      // customer ledger would keep a credit with no document behind it.
      // The same guard protects PUT; cancelling the voucher releases the
      // allocation, after which this path is allowed again.
      const allocations = await client.query<{ c: number }>(
        'SELECT count(*)::int AS c FROM invoice_allocations WHERE invoice_id = $1::bigint', [id],
      );
      if (Number(allocations.rows[0].c) > 0) {
        throw new BadRequestException('الفاتورة مخصصة لسند — ألغِ السند أولًا');
      }

      // F8 — an invoice already reported to a tax authority cannot be edited
      // (PUT refuses it), so cancelling it must be refused too: cancelling a
      // reported invoice leaves the authority holding a document the books no
      // longer carry. A credit note is the way out.
      const taxDocs = await client.query<{ zatca: number; eta: number }>(
        `SELECT (SELECT count(*)::int FROM zatca_invoices WHERE invoice_id = $1::bigint) AS zatca,
                (SELECT count(*)::int FROM eta_invoices WHERE invoice_id = $1::bigint) AS eta`,
        [id],
      );
      if (Number(taxDocs.rows[0]?.zatca ?? 0) > 0 || Number(taxDocs.rows[0]?.eta ?? 0) > 0) {
        throw new BadRequestException(
          'الفاتورة مرتبطة بمستند ضريبي مُبلَّغ للهيئة — لا يمكن إلغاؤها. أصدر إشعار دائن بدلًا من ذلك',
        );
      }

      const lines = await client.query<any>('SELECT * FROM invoice_lines WHERE invoice_id = $1', [id]);
      const reverseType: Record<number, MoveType> = { 1: 'salesReturn', 2: 'purchaseReturn', 3: 'sales', 4: 'purchase' };

      // F1 — reverse exactly the movements this invoice wrote: an invoice-first
      // purchase only moved the quantity no receipt had already brought in, so
      // reversing the whole line quantity would take stock that never came from
      // it. Documents with no movement of their own reverse nothing.
      const writtenMovements = await client.query<any>(
        `SELECT item_id, unit_id, move_type, quantity, unit_cost
           FROM stock_movements
          WHERE reference_type = 1 AND reference_id = $1::bigint AND reference_no = $2::text
          ORDER BY stock_movement_id`,
        [id, header.invoice_no],
      );
      const mirrorByCode: Record<number, MoveType> = {
        1: 'purchaseReturn', 2: 'salesReturn', 3: 'purchase', 4: 'sales',
      };
      for (const row of writtenMovements.rows) {
        const movedQty = Math.abs(Number(row.quantity));
        if (!(movedQty > 0)) continue;
        await applyMovement(client, {
          branchId: Number(header.branch_id),
          warehouseId: Number(header.warehouse_id),
          itemId: Number(row.item_id),
          unitId: Number(row.unit_id),
          moveType: mirrorByCode[Number(row.move_type)] ?? reverseType[invoiceType] ?? 'adjustmentOut',
          quantity: movedQty,
          unitCost: Number(row.unit_cost),
          referenceType: 1,
          referenceId: id,
          referenceNo: `${header.invoice_no}-C`,
          periodId: header.period_id,
          userId: user.userId,
          notes: 'إلغاء فاتورة',
        });
      }

      // Reversal entries keep the original audit trail intact.
      await client.query(
        `INSERT INTO ledger_entries
           (branch_id, party_id, entry_date, direction, entry_type, amount, invoice_id, cash_account_id,
            reference_no, notes, created_by)
         SELECT branch_id, party_id, $4::date, CASE WHEN direction = 1 THEN 2 ELSE 1 END, 5, amount,
                invoice_id, cash_account_id, COALESCE(reference_no, '') || '-C', $2, $3
           FROM ledger_entries
          WHERE invoice_id = $1 AND entry_type <> 5`,
        [id, `عكس إلغاء فاتورة ${header.invoice_no}`, user.userId, header.invoice_date],
      );

      await client.query(
        `INSERT INTO cash_transactions
           (branch_id, cash_account_id, direction, category_id, amount, transaction_date, description,
            party_id, invoice_id, transfer_group_id, period_id, shift_id, created_by)
         SELECT branch_id, cash_account_id, CASE WHEN direction = 1 THEN 2 ELSE 1 END, category_id, amount,
                $4::date, $2, party_id, invoice_id, transfer_group_id, period_id, shift_id, $3
           FROM cash_transactions
          WHERE invoice_id = $1 AND COALESCE(description, '') NOT LIKE 'عكس%'`,
        [id, `عكس إلغاء فاتورة ${header.invoice_no}`, user.userId, header.invoice_date],
      );

      await client.query(
        `UPDATE invoices SET status = 3, is_posted = false WHERE invoice_id = $1`,
        [id],
      );

      // B2-12: a post-B2 purchase invoice voids its GRN links (audit trail kept),
      // reopening GRNI via the mirror journal below. Old invoices have no links.
      if (invoiceType === 2) {
        await client.query(
          `UPDATE purchase_invoice_links SET voided_at = now()
            WHERE invoice_id = $1::bigint AND voided_at IS NULL`,
          [id],
        );
      }

      // Reverse the general ledger journal with a mirror entry; the original
      // journal stays untouched for the audit trail.
      if (header.gl_journal_id) {
        const reversal = await reverseJournal(client, Number(header.gl_journal_id), {
          userId: user.userId,
          description: `عكس فاتورة ${header.invoice_no}`,
          backpostReason: cancelBackpostReason,
        });
        if (reversal) {
          await client.query(
            'UPDATE invoices SET gl_journal_id = $2::bigint WHERE invoice_id = $1::bigint',
            [id, reversal],
          );
        }
      }

      await logActivity(client, {
        userId: user.userId,
        branchId: header.branch_id,
        action: 'invoice.cancel',
        entity: 'invoice',
        entityId: String(id),
        details: `إلغاء فاتورة ${header.invoice_no}${cancelReason ? ` — ${cancelReason}` : ''}`,
        ip,
      });
      return { invoiceId: id, cancelled: true };
    });
  }

  /** B5.1d — list credit-limit overrides for a month. */
  async creditOverrides(month: string) {
    return this.db.query<any>(
      `SELECT o.override_id, o.invoice_id, p.name AS party_name, o.party_id, o.exposure,
              o.credit_limit, o.excess, o.was_overdue, u.full_name AS overridden_by,
              o.reason, o.created_at
         FROM sales_credit_overrides o
         JOIN parties p ON p.party_id = o.party_id
         LEFT JOIN users u ON u.user_id = o.overridden_by
        WHERE to_char(o.created_at, 'YYYY-MM') = $1
        ORDER BY o.created_at DESC`,
      [month],
    );
  }

  /** B5.2i — sales-returns report rows. */
  async returnsReport(from?: string, to?: string, partyId?: number, itemId?: number) {
    return this.db.query<any>(
      `SELECT r.invoice_id AS return_invoice_id, r.invoice_no AS return_no,
              r.invoice_date::date AS return_date, pi.invoice_no AS parent_invoice_no,
              pty.name AS party_name, i.code AS item_code, i.name AS item_name,
              l.quantity AS return_qty, l.unit_price, l.line_total AS value,
              l.damaged_qty AS damaged_qty,
              round(l.damaged_qty * l.unit_cost, 2) AS damaged_value,
              CASE WHEN r.invoice_type = 5 THEN 'gift_return' ELSE 'sale_return' END AS doc_type,
              r.notes AS reason, l.returned_from_line_id AS parent_line_id,
              r.total_amount AS return_total, r.status
         FROM invoices r
         JOIN invoice_lines l ON l.invoice_id = r.invoice_id
         LEFT JOIN invoices pi ON pi.invoice_id = r.parent_invoice_id
         LEFT JOIN parties pty ON pty.party_id = r.party_id
         LEFT JOIN items i ON i.item_id = l.item_id
        WHERE r.invoice_type IN (3, 5)
          AND ($1::date IS NULL OR r.invoice_date::date >= $1::date)
          AND ($2::date IS NULL OR r.invoice_date::date <= $2::date)
          AND ($3::int IS NULL OR r.party_id = $3::int)
          AND ($4::int IS NULL OR EXISTS (
                SELECT 1 FROM invoice_lines q
                 WHERE q.invoice_id = r.invoice_id AND q.item_id = $4::int))
        ORDER BY r.invoice_date DESC, r.invoice_no, l.line_number`,
      [dateParam(from), dateParam(to), partyId ?? null, itemId ?? null],
    );
  }

  /** B5.4 — sales credit notes report (JSON + CSV via controller). */
  async creditNotesReport(from?: string, to?: string, partyId?: number, invoiceId?: number) {
    return this.db.query<any>(
      `SELECT cn.invoice_id AS credit_note_id, cn.invoice_no AS credit_note_no,
              cn.invoice_date::date AS credit_note_date, pi.invoice_no AS parent_invoice_no,
              p.name AS party_name, b.name AS branch_name,
              cn.sub_total AS settlement_amount, cn.tax_amount AS tax_amount,
              cn.total_amount AS total_amount, cn.notes AS reason,
              cn.status, u.full_name AS user_name,
              (cn.gl_journal_id IS NOT NULL) AS posted
         FROM invoices cn
         LEFT JOIN invoices pi ON pi.invoice_id = cn.parent_invoice_id
         LEFT JOIN parties p ON p.party_id = cn.party_id
         LEFT JOIN branches b ON b.branch_id = cn.branch_id
         LEFT JOIN users u ON u.user_id = cn.created_by
        WHERE cn.invoice_type = 6
          AND ($1::date IS NULL OR cn.invoice_date::date >= $1::date)
          AND ($2::date IS NULL OR cn.invoice_date::date <= $2::date)
          AND ($3::int IS NULL OR cn.party_id = $3::int)
          AND ($4::bigint IS NULL OR cn.parent_invoice_id = $4::bigint)
        ORDER BY cn.invoice_date DESC, cn.invoice_no`,
      [dateParam(from), dateParam(to), partyId ?? null, invoiceId ?? null],
    );
  }
}

@Controller('sales')
export class SalesController {
  constructor(private readonly service: SalesService) {}

  @RequireAnyPermission('sales.view', 'purchases.view', 'pos.operate')
  @Get('print-context')
  printContext(@Query('profileId') profileId?: string, @CurrentBranch() branchId?: number) {
    const id = Number(profileId);
    return this.service.printContext(Number.isFinite(id) && id > 0 ? id : undefined, branchId);
  }

  @RequireAnyPermission('sales.view', 'purchases.view', 'pos.operate')
  @Get('reps')
  reps() {
    return this.service.reps();
  }

  @RequireAnyPermission('sales.view', 'purchases.view', 'pos.operate')
  @Get('invoices')
  list(
    @Query('type') type: string,
    @Query('partyId') partyId: string,
    @Query('branchId') branchId: string,
    @Query('search') search: string,
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('page') page: string,
    @Query('pageSize') pageSize: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.list({
      type: type ? Number(type) : 0,
      partyId: partyId ? Number(partyId) : 0,
      branchId: branchId ? Number(branchId) : 0,
      search, from, to,
      page: Number(page) || 1,
      pageSize: Math.min(Number(pageSize) || 20, 200),
      user,
    });
  }

  @RequireAnyPermission('sales.view', 'purchases.view', 'pos.operate')
  @Get('invoices/:id')
  findOne(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.service.findOne(id, user);
  }

  @RequireAnyPermission('sales.manage', 'purchases.manage', 'pos.operate')
  @Post('invoices')
  async create(
    @Body() dto: InvoiceInput,
    @CurrentUser() user: AuthUser,
    @CurrentBranch() branchId: number,
    @Res({ passthrough: true }) res: Response,
    @Req() req: Request,
  ) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    const result = await this.service.create(dto, user, branchId, ip);
    if (result?.duplicate) res.status(200);
    return result;
  }

  /** Edits a posted invoice: the old version is reversed and written again. */
  @RequireAnyPermission('sales.manage', 'purchases.manage')
  @Put('invoices/:id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: InvoiceInput,
    @CurrentUser() user: AuthUser,
    @CurrentBranch() branchId: number,
    @Req() req: Request,
  ) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    return this.service.create({ ...dto, invoiceType: dto.invoiceType ?? 1 }, user, branchId, ip, id);
  }

  @RequireAnyPermission('sales.manage', 'purchases.manage')
  @Post('invoices/:id/cancel')
  cancel(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser, @Req() req: Request) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    return this.service.cancel(id, user, [1, 3], ip);
  }

  /** B5.1d — monthly credit-limit override report (JSON + CSV). */
  @RequireAnyPermission('sales.view', 'sales.manage')
  @Get('reports/credit-overrides')
  async creditOverrides(
    @Query('month') month: string,
    @Query('format') format: string,
  ) {
    const m = /^\d{4}-\d{2}$/.test(month) ? month : new Date().toISOString().slice(0, 7);
    const rows = await this.service.creditOverrides(m);
    if (String(format).toLowerCase() === 'csv') {
      const cell = (v: any) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      const lines = [['تاريخ', 'العميل', 'الفاتورة', 'التعرّض', 'الحد', 'التجاوز', 'متأخر', 'اعتمد بواسطة', 'السبب']];
      for (const r of rows) lines.push([String(r.created_at).slice(0,10), r.party_name, r.invoice_id, r.exposure, r.credit_limit, r.excess, r.was_overdue ? 'نعم' : 'لا', r.overridden_by, r.reason]);
      const csv = lines.map((l) => l.map(cell).join(',')).join('\r\n') + '\r\n';
      return { fileName: `credit-overrides-${m}.csv`, mimeType: 'text/csv; charset=utf-8', base64: Buffer.from('\uFEFF' + csv, 'utf-8').toString('base64') };
    }
    return { month: m, items: rows };
  }

  @RequireAnyPermission('sales.view', 'sales.manage')
  @Get('reports/returns')
  async returnsReport(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('party_id') partyId?: string,
    @Query('item_id') itemId?: string,
    @Query('format') format?: string,
  ) {
    const rows = await this.service.returnsReport(
      from, to, partyId ? Number(partyId) : undefined, itemId ? Number(itemId) : undefined,
    );
    if (String(format).toLowerCase() === 'csv') {
      const cell = (v: any) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      const lines = [['نوع المستند', 'تاريخ المرتجع', 'رقم المرتجع', 'الفاتورة الأصلية', 'العميل', 'الصنف', 'الكمية', 'السعر', 'القيمة', 'الكمية التالفة', 'قيمة التلف', 'السبب']];
      for (const r of rows) lines.push([r.doc_type, r.return_date, r.return_no, r.parent_invoice_no, r.party_name, r.item_name, r.return_qty, r.unit_price, r.value, r.damaged_qty, r.damaged_value, r.reason]);
      const csv = lines.map((l) => l.map(cell).join(',')).join('\r\n') + '\r\n';
      return { fileName: 'sales-returns.csv', mimeType: 'text/csv; charset=utf-8', base64: Buffer.from('\uFEFF' + csv, 'utf-8').toString('base64') };
    }
    return { items: rows };
  }

  @RequireAnyPermission('sales.manage', 'pos.operate')
  @Post('credit-notes')
  createCreditNote(@Body() dto: InvoiceInput, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    return this.service.create({ ...dto, invoiceType: 6 }, user, branchId, ip);
  }

  @RequireAnyPermission('sales.manage')
  @Post('credit-notes/:id/cancel')
  cancelCreditNote(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { reason?: string },
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    if (!(body?.reason ?? '').trim()) throw new BadRequestException('سبب إلغاء إشعار الدائن إلزامي');
    return this.service.cancel(id, user, [6], body.reason!.trim(), ip);
  }

  @RequireAnyPermission('sales.view', 'sales.manage')
  @Get('reports/credit-notes')
  async creditNotesReport(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('party_id') partyId?: string,
    @Query('invoice_id') invoiceId?: string,
    @Query('format') format?: string,
  ) {
    const rows = await this.service.creditNotesReport(
      from, to, partyId ? Number(partyId) : undefined, invoiceId ? Number(invoiceId) : undefined,
    );
    if (String(format).toLowerCase() === 'csv') {
      const cell = (v: any) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      const lines = [['رقم إشعار الدائن', 'الفاتورة الأصلية', 'العميل', 'الفرع', 'التاريخ', 'قيمة التسوية', 'الضريبة', 'الإجمالي', 'السبب', 'الحالة', 'المستخدم', 'مرحّل']];
      for (const r of rows) lines.push([r.credit_note_no, r.parent_invoice_no, r.party_name, r.branch_name, r.credit_note_date, r.settlement_amount, r.tax_amount, r.total_amount, r.reason, r.status, r.user_name, r.posted ? 'نعم' : 'لا']);
      const csv = lines.map((l) => l.map(cell).join(',')).join('\r\n') + '\r\n';
      return { fileName: 'sales-credit-notes.csv', mimeType: 'text/csv; charset=utf-8', base64: Buffer.from('\uFEFF' + csv, 'utf-8').toString('base64') };
    }
    return { items: rows };
  }
}

@Controller('purchases')
export class PurchasesController {
  constructor(private readonly service: SalesService) {}

  @RequireAnyPermission('purchases.view')
  @Get('invoices')
  list(
    @Query('type') type: string,
    @Query('partyId') partyId: string,
    @Query('branchId') branchId: string,
    @Query('search') search: string,
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('page') page: string,
    @Query('pageSize') pageSize: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.list({
      type: type ? Number(type) : 0,
      types: [2, 4],
      partyId: partyId ? Number(partyId) : 0,
      branchId: branchId ? Number(branchId) : 0,
      search, from, to,
      page: Number(page) || 1,
      pageSize: Math.min(Number(pageSize) || 20, 200),
      user,
    });
  }

  @RequireAnyPermission('purchases.view')
  @Get('invoices/:id')
  async findOne(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    const result = await this.service.findOne(id, user);
    if (result && ![2, 4].includes(Number(result.header.invoiceType))) {
      throw new ForbiddenException('هذه الفاتورة ليست فاتورة مشتريات');
    }
    return result;
  }

  @RequireAnyPermission('purchases.manage')
  @Post('invoices')
  async create(
    @Body() dto: InvoiceInput,
    @CurrentUser() user: AuthUser,
    @CurrentBranch() branchId: number,
    @Res({ passthrough: true }) res: Response,
    @Req() req: Request,
  ) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    const invoiceType = Number(dto.invoiceType ?? 2);
    if (invoiceType !== 2 && invoiceType !== 4) {
      throw new BadRequestException('فواتير المشتريات تقبل النوع 2 (شراء) أو 4 (مرتجع شراء) فقط');
    }
    const result = await this.service.create({ ...dto, invoiceType }, user, branchId, ip);
    if (result?.duplicate) res.status(200);
    return result;
  }

  @RequireAnyPermission('purchases.manage')
  @Post('invoices/:id/cancel')
  cancel(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser, @Req() req: Request) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    return this.service.cancel(id, user, [2, 4], ip);
  }
}

@Module({
  imports: [EventsModule],
  controllers: [SalesController, PurchasesController],
  providers: [SalesService],
  exports: [SalesService],
})
export class SalesModule {}
