import { Injectable } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import { DatabaseService } from '../../common/database/database.service';

export type LiveEventType =
  | 'stock.changed'
  | 'item.updated'
  | 'invoice.posted'
  | 'cash.moved';

export interface LiveEvent {
  type: LiveEventType;
  /**
   * F10 — the company this event belongs to. The bus is one process-wide
   * emitter, so without this an event published for one company reached every
   * connected company: a second company's dashboard received another
   * company's invoice number and items.
   */
  tenantId?: number | null;
  branchId?: number | null;
  warehouseId?: number | null;
  itemIds?: number[];
  invoiceId?: number | null;
  at: string;
}

/**
 * In-process event bus used to push live updates (SSE) to every connected
 * branch. Swap the EventEmitter for Redis pub/sub when running more than
 * one API instance.
 */
@Injectable()
export class LiveEventsService {
  private readonly emitter = new EventEmitter();

  constructor(private readonly db?: DatabaseService) {
    this.emitter.setMaxListeners(0);
  }

  /** The company of the current async flow, stamped on every event it publishes. */
  private currentTenantId(): number | null {
    const scope = this.db?.currentTenant() ?? null;
    if (!scope || scope.isPlatform) return null;
    return scope.tenantId ?? null;
  }

  publish(event: Omit<LiveEvent, 'at' | 'tenantId'>) {
    const payload: LiveEvent = {
      ...event,
      tenantId: this.currentTenantId(),
      at: new Date().toISOString(),
    };
    this.emitter.emit('live', payload);
  }

  subscribe(handler: (event: LiveEvent) => void): () => void {
    this.emitter.on('live', handler);
    return () => this.emitter.off('live', handler);
  }
}
