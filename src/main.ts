import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import express, { NextFunction, Request, Response } from 'express';
import { existsSync } from 'fs';
import helmet from 'helmet';
import { join } from 'path';
import { AppModule } from './app.module.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { ResponseInterceptor } from './common/interceptors/response.interceptor.js';
import { parseCorsOrigins } from './common/utils/cors.util.js';

const API_ROUTE_PREFIXES = [
  '/auth',
  '/users',
  '/routes',
  '/buses',
  '/tracking',
  '/api',
  '/graph',
  '/ml',
  '/reports',
  '/assistant',
  '/uploads',
  '/docs',
  '/health',
  '/socket.io',
] as const;

function isApiRoute(path: string): boolean {
  return API_ROUTE_PREFIXES.some(
    (prefix) =>
      path === prefix ||
      path.startsWith(`${prefix}/`) ||
      (prefix === '/docs' && path.startsWith('/docs-')),
  );
}

function resolveWebDistDir(): string | null {
  const candidates = [
    join(process.cwd(), 'web', 'dist'),
    join(import.meta.dirname, '..', 'web', 'dist'),
  ];
  return candidates.find((dir) => existsSync(join(dir, 'index.html'))) ?? null;
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const expressApp = app.getHttpAdapter().getInstance() as express.Express;
  expressApp.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: [
            "'self'",
            'data:',
            'blob:',
            'https://tiles.openfreemap.org',
            'https://*.openfreemap.org',
            'https://tile.openstreetmap.org',
            'https://*.tile.openstreetmap.org',
            'https://server.arcgisonline.com',
            'https://*.arcgisonline.com',
          ],
          connectSrc: [
            "'self'",
            'ws:',
            'wss:',
            'http://localhost:*',
            'https://tiles.openfreemap.org',
            'https://*.openfreemap.org',
            'https://router.project-osrm.org',
            'https://valhalla1.openstreetmap.de',
            'https://tile.openstreetmap.org',
            'https://*.tile.openstreetmap.org',
            'https://server.arcgisonline.com',
            'https://*.arcgisonline.com',
          ],
          workerSrc: ["'self'", 'blob:'],
          childSrc: ["'self'", 'blob:'],
        },
      },
    }),
  );

  app.enableCors({
    origin: parseCorsOrigins(process.env.CORS_ORIGIN),
    credentials: true,
  });

  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalInterceptors(new ResponseInterceptor());

  const config = new DocumentBuilder()
    .setTitle('VelocityTrack API')
    .setDescription('Real-time bus tracking for Addis Ababa')
    .setVersion('2.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, config));

  const webDistDir = resolveWebDistDir();
  if (webDistDir) {
    const indexHtmlPath = join(webDistDir, 'index.html');
    app.use(express.static(webDistDir, { index: false }));
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' || isApiRoute(req.path)) {
        next();
        return;
      }
      const accept = req.headers.accept ?? '';
      const wantsHtml =
        accept.includes('text/html') ||
        (req.path === '/' && !accept.includes('application/json'));
      if (!wantsHtml) {
        next();
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  }

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, '0.0.0.0');
  new Logger('Bootstrap').log(`Running on http://localhost:${port}  |  Docs: /docs`);
}

void bootstrap();
