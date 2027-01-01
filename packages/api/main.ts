import * as dotenv from 'dotenv';
dotenv.config();

import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe, Logger } from '@nestjs/common';
import { RedisIoAdapter } from './redis-io.adapter';
import helmet from 'helmet';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import { AllExceptionsFilter } from './common/filters/http-exception.filter';
import { LoggingInterceptor } from './common/interceptors';
import { corsOriginValidator } from './common/cors.util';

function validateProductionEnvironment() {
  if (process.env.NODE_ENV !== 'production') return;

  const useInstanceRole = process.env.AWS_USE_INSTANCE_ROLE === 'true';
  const required = [
    'DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME',
    'REDIS_URL', 'JWT_SECRET', 'WALLET_SECRET', 'PIN_PEPPER', 'ALLOWED_ORIGINS',
    // Object storage: media and KYC documents must never land on container
    // disk, which is wiped on every deploy (see S3Service local fallback).
    ...(useInstanceRole ? [] : ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']),
    'AWS_REGION', 'AWS_S3_BUCKET', 'AWS_S3_PRIVATE_BUCKET',
  ];
  // ThaiBulkSMS keys are only required when the deprecated ThaiBulkSMS OTP
  // fallback is enabled. Firebase Phone Auth is the MASTER provider.
  if ((process.env.OTP_PROVIDER || 'firebase') !== 'firebase') {
    required.push('THAIBULKSMS_APP_KEY', 'THAIBULKSMS_APP_SECRET');
  }
  const missing = required.filter((key) => !process.env[key]?.trim());
  if (missing.length) {
    throw new Error(`Missing required production environment variables: ${missing.join(', ')}`);
  }
  if (process.env.JWT_SECRET.length < 64 || /change|your-/i.test(process.env.JWT_SECRET)) {
    throw new Error('JWT_SECRET must be a non-placeholder secret of at least 64 characters');
  }
  const pepper = process.env.PIN_PEPPER || '';
  if (pepper.length < 32 || /change-me/i.test(pepper)) {
    throw new Error('PIN_PEPPER must be a non-placeholder secret of at least 32 characters');
  }
  if (process.env.ALLOW_TEST_OTP === 'true') {
    throw new Error('ALLOW_TEST_OTP must be disabled in production');
  }
  if (process.env.ALLOW_REGISTRATION_WITHOUT_OTP === 'true') {
    throw new Error('ALLOW_REGISTRATION_WITHOUT_OTP must be disabled in production');
  }
  if (!useInstanceRole && /your-aws|change-me/i.test(process.env.AWS_ACCESS_KEY_ID || '')) {
    throw new Error('AWS_ACCESS_KEY_ID still contains the placeholder value');
  }
  if (
    process.env.ADMIN_SEED_PASSWORD &&
    (process.env.ADMIN_SEED_PASSWORD.length < 12 || /GozippAdmin2026|change-me|changeme/i.test(process.env.ADMIN_SEED_PASSWORD))
  ) {
    throw new Error('ADMIN_SEED_PASSWORD must be a strong non-placeholder password of at least 12 characters');
  }
}

async function bootstrap() {
  validateProductionEnvironment();
  const logger = new Logger('Bootstrap');
  // rawBody: needed to verify payment webhook signatures (Omise, Stripe) over the exact bytes received.
  const app = await NestFactory.create(AppModule, { rawBody: true });

  // 0. Trust Proxy (Cloudflare / NGINX / AWS ALB reverse proxy client IP resolution)
  const httpAdapter = app.getHttpAdapter();
  if (httpAdapter && typeof (httpAdapter as any).getInstance === 'function') {
    (httpAdapter as any).getInstance().set('trust proxy', 1);
  }

  // 0.1. Global Exception Filter & Logging
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalInterceptors(new LoggingInterceptor());

  // 1. Security: Helmet Headers (Hardened)
  app.use(helmet({
    contentSecurityPolicy: process.env.NODE_ENV === 'production' ? undefined : false,
  }));

  // 2. Enable GZIP Compression
  app.use(compression());

  // 2.5. Cookie Parser for HttpOnly Cookies
  app.use(cookieParser());

  // 3. Global Validation Pipe (Strict)
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    errorHttpStatusCode: 422,
  }));

  // 4. Secure CORS (Production Grade — no wildcard preview domains)
  app.enableCors({
    origin: corsOriginValidator,
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
  });

  // 5. Global API Prefix
  app.setGlobalPrefix('api/v1');

  // 6. Setup Redis Adapter for WebSockets
  if (process.env.REDIS_URL) {
    const redisIoAdapter = new RedisIoAdapter(app);
    try {
      await redisIoAdapter.connectToRedis();
      app.useWebSocketAdapter(redisIoAdapter);
      logger.log('Redis Adapter for Socket.IO initialized');
    } catch (e) {
      logger.error('Failed to connect to Redis for Socket.IO');
    }
  }

  // 7. Start Server
  const port = process.env.PORT || 3000;
  await app.listen(port);
  logger.log(`GOZIPP Backend is running on port: ${port} (v1)`);
}
bootstrap();
