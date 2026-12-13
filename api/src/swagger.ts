import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

/**
 * Interactive API docs at /api/docs. Request bodies come from the DTO classes
 * (via the @nestjs/swagger CLI plugin in nest-cli.json).
 * "Authorize" sets the X-User-Id header (auth stub, D10). GET /api/v1/users (public) lists the ids.
 */
export function setupSwagger(app: INestApplication): void {
  const config = new DocumentBuilder()
    .setTitle('Control Tower API')
    .setDescription(
      'Order promising and inventory control. Every write replans the affected SKUs. ' +
        'Errors: 400 validation, 401 unknown user, 403 role, 404 not found, 409 version or state conflict.',
    )
    .setVersion('1.0')
    // Tags in business order (Swagger UI lists them in this order).
    .addTag('orders')
    .addTag('returns')
    .addTag('receipts')
    .addTag('inventory')
    .addTag('exceptions')
    .addTag('ai')
    .addTag('catalog')
    .addTag('admin')
    .addTag('audit')
    .addTag('users')
    .addTag('health')
    .addApiKey({ type: 'apiKey', in: 'header', name: 'X-User-Id' }, 'actor')
    .addSecurityRequirements('actor')
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document, {
    swaggerOptions: { persistAuthorization: true },
  });
}
