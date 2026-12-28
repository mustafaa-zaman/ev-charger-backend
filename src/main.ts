import 'dotenv/config';
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import helmet from '@fastify/helmet';
import { Logger, ValidationPipe, VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module.js';
import { env } from './config/env.js';
import { HttpExceptionFilter } from './common/http-exception.filter.js';
import { RejectNulPipe } from './common/reject-nul.pipe.js';
import { OcppGatewayService } from './modules/ocpp/ocpp-gateway.service.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ logger: { redact: {
      paths:['req.headers.authorization','req.headers.cookie','req.body.password',
        'req.headers.x-razorpay-signature','res.body.password','response.body.password'],censor:'[Redacted]',
    } },
      trustProxy: env.trustedProxyCidrs.length ? env.trustedProxyCidrs : false,
      ...(env.TLS_CERT_PATH && env.TLS_KEY_PATH ? { https: {
        cert: readFileSync(env.TLS_CERT_PATH), key: readFileSync(env.TLS_KEY_PATH),
      } } : {}) }),
    { rawBody: true },
  );

  await app.register(helmet);
  app.enableCors({ origin: env.corsOrigins, credentials: false });
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(new RejectNulPipe(),
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new HttpExceptionFilter());
  app.enableShutdownHooks();
  app.get(OcppGatewayService).attach(app.getHttpServer());

  if (env.swaggerEnabled) {
    const config = new DocumentBuilder()
      .setTitle('EV Charging Platform API')
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, config));
  }

  await app.listen({ host: env.HOST, port: env.PORT });
  Logger.log(`API listening on ${env.TLS_CERT_PATH ? 'https' : 'http'}://${env.HOST}:${env.PORT}/api/v1`, 'Bootstrap');
}

bootstrap().catch((error: unknown) => {
  Logger.error(error, undefined, 'Bootstrap');
  process.exitCode = 1;
});
