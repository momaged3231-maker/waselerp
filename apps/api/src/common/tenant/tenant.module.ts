import { Global, Module } from '@nestjs/common';
import { TenantRegistryService } from './tenant.registry';
import { TenantProvisioner } from './tenant-provisioner';

/**
 * Global so that the auth guard (registered with `APP_GUARD`) can resolve the
 * company of every incoming request without importing the module everywhere.
 */
@Global()
@Module({
  providers: [TenantRegistryService, TenantProvisioner],
  exports: [TenantRegistryService, TenantProvisioner],
})
export class TenantModule {}
