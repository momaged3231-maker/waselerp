import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Request, Response } from 'express';

/**
 * F8 — an unexpected failure must be diagnosable from the log alone.
 *
 * Nest answered a 500 with the generic "Internal server error" and, at best, a
 * stack trace with no idea which request produced it: no path, no company, no
 * user, and nothing the person on the phone could quote. Every 5xx now carries
 * an error id that is logged next to the method, path, company, user and stack,
 * and returned to the client, so support can find the exact failure from what
 * the user sees. The response body stays free of internals.
 *
 * 4xx responses keep Nest's shape (the web reads `message`, including arrays of
 * validation messages) — only unexpected failures change.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpError');

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const request = context.getRequest<Request & { user?: { userId?: number; tenantId?: number | null } }>();
    const response = context.getResponse<Response>();

    const status =
      exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;

    if (status < 500) {
      const body = exception instanceof HttpException ? exception.getResponse() : 'خطأ في الطلب';
      if (typeof body === 'string') {
        response.status(status).json({ statusCode: status, message: body });
      } else {
        response.status(status).json(body);
      }
      return;
    }

    const errorId = randomUUID();
    const error = exception as any;
    const method = request.method;
    const path = (request.originalUrl ?? request.url ?? '').split('?')[0];
    const user = request.user;
    const tenant = user?.tenantId ?? null;
    const userId = user?.userId ?? null;

    this.logger.error(
      `[${errorId}] ${method} ${path} -> ${status} tenant=${tenant ?? '-'} user=${userId ?? '-'} ` +
        `name=${error?.name ?? 'Error'} message=${error?.message ?? String(exception)}`,
      error?.stack,
    );

    response.status(status).json({
      statusCode: status,
      message: 'حدث خطأ غير متوقع في الخادم — أبلغ الدعم بهذا الكود',
      errorId,
      path,
      timestamp: new Date().toISOString(),
    });
  }
}
