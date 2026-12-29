import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe, Logger } from '@nestjs/common';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/http-error.filter';
import { normalizeBlankDateQuery } from './common/query-dates';
import * as express from 'express';
import { allowedOrigins, isOriginAllowed } from './common/cors';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    // F9 — a comma-separated list, with `*` allowed in an entry so a Vercel
    // preview build can call the API without widening the production origin.
    cors: {
      origin: (origin: string | undefined, callback: (error: Error | null, allow?: boolean) => void) => {
        callback(null, isOriginAllowed(origin, allowedOrigins()));
      },
      credentials: true,
    },
    bodyParser: false,
  });

  // TD-55 — trust exactly one proxy hop by default (Cloudflare / nginx in front
  // of the API). Set TRUST_PROXY=2 (etc.) for multi-layer deployments so req.ip
  // resolves to the real client instead of the last proxy.
  app.getHttpAdapter().getInstance().set('trust proxy', Number.parseInt(process.env.TRUST_PROXY ?? '1', 10));

  // F8 - `?from=&to=` from an untouched date box is not a date: drop the blank
  // value before Nest binds it, so every report answers "everything" instead
  // of failing on `''::date`.
  app.use(normalizeBlankDateQuery);
  app.use(express.json({ limit: 50 * 1024 * 1024 }));
  app.use(express.urlencoded({ extended: true, limit: 50 * 1024 * 1024 }));

  app.setGlobalPrefix('api');
  // F8 - an unexpected failure is logged with an id the user can quote, and
  // the response never carries internals.
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));

  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port, '0.0.0.0');
  Logger.log(`WaselERP API listening on http://localhost:${port}/api`, 'Bootstrap');
}

bootstrap();
