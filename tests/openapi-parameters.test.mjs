import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NestFactory } from '@nestjs/core';
import { VersioningType } from '@nestjs/common';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from '../dist/app.module.js';

test('Swagger serves executable numeric query parameters across the API', async () => {
  const app = await NestFactory.create(AppModule, new FastifyAdapter({ logger: false }),
    { logger: false });
  try {
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    const document = SwaggerModule.createDocument(app,
      new DocumentBuilder().setTitle('EV API').setVersion('1').addBearerAuth().build());
    SwaggerModule.setup('api/docs', app, document);
    await app.init();
    const response = await app.inject({ method: 'GET', url: '/api/docs-json' });
    assert.equal(response.statusCode, 200);
    const served = response.json();
    assert.equal(served.components.securitySchemes.bearer.type, 'http');
    assert.equal(served.components.securitySchemes.bearer.scheme, 'bearer');
    const publicRoutes = new Set([
      'GET /api/v1/health/live', 'GET /api/v1/health/ready',
      'POST /api/v1/auth/otp/request', 'POST /api/v1/auth/otp/verify',
      'POST /api/v1/auth/social/nonce', 'POST /api/v1/auth/social',
      'POST /api/v1/auth/refresh', 'GET /api/v1/stations/nearby',
      'GET /api/v1/stations', 'GET /api/v1/stations/{id}',
      'GET /api/v1/stations/{id}/chargers', 'GET /api/v1/stations/{id}/connectors',
      'GET /api/v1/stations/{id}/evses', 'GET /api/v1/stations/{id}/availability',
      'GET /api/v1/stations/{id}/tariffs', 'GET /api/v1/tariffs/{id}',
      'GET /api/v1/chargers/{id}/status',
      'GET /api/v1/stations/{stationId}/reviews', 'GET /api/v1/promotions',
      'GET /api/v1/stations/{stationId}/reservation-slots',
      'POST /api/v1/payments/webhooks/razorpay',
    ]);
    let numericParameters = 0;
    let operationCount = 0;
    for (const [path, operations] of Object.entries(served.paths)) {
      for (const [method, operation] of Object.entries(operations)) {
        operationCount++;
        const key = `${method.toUpperCase()} ${path}`;
        const bearer = operation.security?.some((requirement) =>
          Array.isArray(requirement.bearer));
        if (publicRoutes.has(key)) {
          if (key === 'GET /api/v1/stations/{id}') {
            assert.deepEqual(operation.security, [{}, { bearer: [] }]);
          } else {
            assert.equal(bearer ?? false, false, key);
          }
        } else {
          assert.equal(bearer, true, `${key} must send the Swagger Bearer token`);
        }
        for (const parameter of operation.parameters ?? []) {
          if (parameter.in !== 'query') continue;
          assert.notEqual(parameter.schema?.type, 'object',
            `${method.toUpperCase()} ${path} ${parameter.name}`);
          if (['page', 'limit', 'radiusMeters'].includes(parameter.name)) {
            assert.equal(parameter.schema?.type, 'integer',
              `${method.toUpperCase()} ${path} ${parameter.name}`);
            numericParameters++;
          }
        }
      }
    }
    assert.ok(operationCount >= 120, 'Expected all implemented API operations');
    assert.ok(numericParameters >= 40, 'Expected pagination and radius parameters');
    const nearby = served.paths['/api/v1/stations/nearby'].get.parameters;
    assert.equal(nearby.find((p) => p.name === 'latitude').schema.type, 'number');
    assert.equal(nearby.find((p) => p.name === 'longitude').schema.type, 'number');
  } finally {
    await app.close();
  }
});
