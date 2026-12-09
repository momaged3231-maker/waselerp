import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { DatabaseService } from '../database/database.service';
import { TenantScope } from './tenant-context';

/**
 * Runs the request handler inside the company scope resolved by the auth
 * guard.
 *
 * The guard resolves *who* the caller is (and therefore which schema owns
 * their data); this interceptor makes that scope active for every query the
 * handler executes — including param decorators such as `@CurrentBranch()`.
 *
 * Platform (super) administrators have no company scope: their endpoints
 * address the `platform` schema explicitly.
 */
@Injectable()
export class TenantContextInterceptor implements NestInterceptor {
  constructor(private readonly db: DatabaseService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest();
    const scope: TenantScope | undefined = request?.tenantScope;
    if (!scope || scope.isPlatform) return next.handle();

    // The handler only runs when the returned observable is subscribed, so the
    // company scope has to wrap the *subscription* — not the creation of the
    // observable — otherwise the scope would already be gone.
    return new Observable((subscriber) =>
      this.db.runInTenant(scope, () => next.handle().subscribe(subscriber)),
    );
  }
}
