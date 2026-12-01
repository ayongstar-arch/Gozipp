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

function validateProductionEnvironment() {
  if (process.env.NODE_ENV !== 'production') return;

  const required = [
    'DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME',
    'REDIS_URL', 'JWT_SECRET', 'WALLET_SECRET', 'PIN_PEPPER', 'ALLOWED_ORIGINS',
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
}

async function bootstrap() {
  validateProductionEnvironment();
  const logger = new Logger('Bootstrap');
  // rawBody: needed to verify payment webhook signatures (Omise) over the exact bytes received.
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

  // 4. Secure CORS (Production Grade)
  const configuredOrigins = process.env.ALLOWED_ORIGINS 
    ? process.env.ALLOWED_ORIGINS.split(',').map(origin => origin.trim()).filter(Boolean)
    : [];

  const defaultAllowedOrigins = [
    'https://gozipp.app',
    'https://www.gozipp.app',
    'https://driver.gozipp.app',
    'https://admin.gozipp.app',
    'http://localhost:5173',
    'http://localhost:3000',
    'http://localhost:5174',
  ];

  const allowedOrigins = Array.from(new Set([...defaultAllowedOrigins, ...configuredOrigins]));

  const isAllowedOrigin = (origin?: string) => {
    if (!origin) return true;
    if (allowedOrigins.includes(origin)) return true;
    if (/^https:\/\/([a-z0-9-]+\.)?gozipp\.app$/i.test(origin)) return true;
    if (/^https:\/\/gozipp(-[a-z0-9-]+)?\.vercel\.app$/i.test(origin)) return true;
    if (process.env.NODE_ENV !== 'production' && /^http:\/\/localhost:[0-9]+$/i.test(origin)) return true;
    return false;
  };

  app.enableCors({
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin)) {
        callback(null, true);
      } else {
        logger.warn(`CORS request blocked from unauthorized origin: ${origin}`);
        callback(new Error(`Origin ${origin} not allowed by CORS policy`));
      }
    },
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
