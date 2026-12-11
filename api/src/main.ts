import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';

async function bootstrap() {
  const app = configureApp(await NestFactory.create(AppModule));
  app.enableShutdownHooks();
  // Hosting platforms pass the port in PORT; 0.0.0.0 accepts outside traffic.
  await app.listen(process.env.PORT ?? 3000, '0.0.0.0');
}
bootstrap();
