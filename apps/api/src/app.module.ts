import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { DatabaseModule } from './common/database/database.module';
import { JwtAuthGuard, PermissionsGuard } from './common/security';
import { TenantModule } from './common/tenant/tenant.module';
import { TenantContextInterceptor } from './common/tenant/tenant.interceptor';
import { BankExpensesModule } from './modules/bank-expenses/bank-expenses.slice';
import { FixedAssetsModule } from './modules/fixed-assets/fixed-assets.slice';
import { BankReconModule } from './modules/bank-recon/bank-recon.slice';
import { AuthModule } from './modules/auth/auth.slice';
import { CatalogModule } from './modules/catalog/catalog.slice';
import { ItemsModule } from './modules/catalog/items.slice';
import { PartiesModule } from './modules/parties/parties.slice';
import { CustomerGroupsModule } from './modules/parties/customer-group.slice';
import { HrModule } from './modules/hr/hr.slice';
import { RemindersModule } from './modules/reminders/reminders.slice';
import { SalesModule } from './modules/sales/sales.module';
import { InventoryModule } from './modules/inventory/inventory.slice';
import { TreasuryModule } from './modules/treasury/treasury.slice';
import { ReportsModule } from './modules/reports/reports.slice';
import { ReportBuilderModule } from './modules/reports/report-builder.slice';
import { EventsModule } from './modules/events/events.slice';
import { InstallmentsModule } from './modules/installments/installments.slice';
import { ZatcaModule } from './modules/zatca/zatca.slice';
import { AdminModule } from './modules/admin/admin.slice';
import { AccountingModule } from './modules/accounting/accounting.slice';
import { PricingModule } from './modules/pricing/pricing.slice';
import { EtaModule } from './modules/eta/eta.slice';
import { AttachmentsModule } from './modules/attachments/attachments.slice';
import { BackupModule } from './modules/backup/backup.slice';
import { ShippingModule } from './modules/shipping/shipping.slice';
import { MaintenanceModule } from './modules/maintenance/maintenance.slice';
import { CrmModule } from './modules/crm/crm.slice';
import { ChecksModule } from './modules/checks/checks.slice';
import { PrintProfilesModule } from './modules/settings/print-profiles.slice';
import { DeleteTogglesModule } from './modules/settings/delete-toggles.slice';
import { PrintAgentsModule } from './modules/print-agents/print-agents.slice';
import { PurchaseReceiptModule } from './modules/purchases/purchase-receipt.slice';
import { PurchaseMatchModule } from './modules/purchases/purchase-match.slice';
import { SupplierStatementModule } from './modules/purchases/supplier-statement.slice';
import { SupplierCreditNotesModule } from './modules/purchases/supplier-credit-notes.slice';
import { SupplierClaimsModule } from './modules/purchases/supplier-claims.slice';
import { SupplierAdvancesModule } from './modules/purchases/supplier-advances.slice';
import { LandedCostModule } from './modules/purchases/landed-cost.slice';
import { TaxCategoriesModule } from './modules/catalog/tax-categories.slice';
import { CustomerAdvancesModule } from './modules/sales/customer-advances.slice';
import { PlatformModule } from './modules/platform/platform.slice';
import { OpsModule } from './modules/ops/ops.slice';
import { HealthModule } from './modules/health/health.slice';
import { resolveJwtSecret } from './common/jwt-secret';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    JwtModule.registerAsync({
      global: true,
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        // F6 — throws at boot when the secret is missing, published or too
        // short, instead of signing tokens with a value from the repo.
        secret: resolveJwtSecret(config),
        signOptions: { expiresIn: config.get<string>('JWT_EXPIRES') ?? '15m' },
      }),
    }),
    DatabaseModule,
    TenantModule,
    AuthModule,
    BankReconModule,
    FixedAssetsModule,
    BankExpensesModule,
    CatalogModule,
    ItemsModule,
    PartiesModule,
    CustomerGroupsModule,
    HrModule,
    RemindersModule,
    SalesModule,
    InventoryModule,
    TreasuryModule,
    ReportsModule,
    ReportBuilderModule,
    EventsModule,
    InstallmentsModule,
    ZatcaModule,
    AdminModule,
    AccountingModule,
    PricingModule,
    EtaModule,
    AttachmentsModule,
    BackupModule,
    ShippingModule,
    MaintenanceModule,
    CrmModule,
    ChecksModule,
    PrintProfilesModule,
    DeleteTogglesModule,
    PrintAgentsModule,
    PurchaseReceiptModule,
    PurchaseMatchModule,
    SupplierStatementModule,
    SupplierCreditNotesModule,
    SupplierClaimsModule,
    SupplierAdvancesModule,
    LandedCostModule,
    TaxCategoriesModule,
    CustomerAdvancesModule,
    PlatformModule,
    OpsModule,
    HealthModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
  ],
})
export class AppModule {}
