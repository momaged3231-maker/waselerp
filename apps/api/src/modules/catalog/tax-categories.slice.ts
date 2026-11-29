import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { DatabaseService } from '../../common/database/database.service';
import { RequirePermissions } from '../../common/security';

@Injectable()
export class TaxCategoriesService {
  constructor(private readonly db: DatabaseService) {}
  list() {
    return this.db.query<any>(
      `SELECT tax_category_id AS "taxCategoryId", code, name, rate::numeric AS rate,
              is_default AS "isDefault", is_active AS "isActive"
         FROM tax_categories WHERE is_active = true ORDER BY tax_category_id`);
  }
}

@Controller('tax-categories')
export class TaxCategoriesController {
  constructor(private readonly svc: TaxCategoriesService) {}
  @RequirePermissions('items.view') @Get()
  list() { return this.svc.list(); }
}

@Module({ controllers: [TaxCategoriesController], providers: [TaxCategoriesService] })
export class TaxCategoriesModule {}
