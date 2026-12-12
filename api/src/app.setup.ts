import { INestApplication, ValidationPipe } from '@nestjs/common';
import { PrismaExceptionFilter } from './common/prisma-exception.filter';

/** Shared by main.ts and the API tests, so tests run the app exactly as production does. */
export function configureApp(app: INestApplication): INestApplication {
  // Every route lives under /api/v1, so a future v2 can run side by side.
  app.setGlobalPrefix('api/v1');
  // Reject bad input: strip unknown fields, error on extra ones, convert types.
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(new PrismaExceptionFilter());
  // Only the listed frontend URLs may call this API from a browser.
  app.enableCors({
    origin: (process.env.CORS_ORIGIN ?? 'http://localhost:5173').split(','),
    allowedHeaders: ['Content-Type', 'X-User-Id'],
  });
  return app;
}
