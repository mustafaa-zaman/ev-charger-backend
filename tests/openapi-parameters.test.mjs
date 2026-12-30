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
    const webhook=served.paths['/api/v1/payments/webhooks/razorpay']?.post;
    assert.deepEqual(webhook?.security, [], 'Provider webhook must not require Bearer authentication');
    for(const name of ['x-razorpay-signature','x-razorpay-event-id']){
      assert.ok(webhook?.parameters?.some(parameter=>parameter.in==='header'&&
        parameter.name===name&&parameter.required===true),
      `Webhook must document required ${name} header`);
    }
    for(const path of ['/api/v1/payments/intents','/api/v1/payments/confirm',
      '/api/v1/payments/webhooks/razorpay','/api/v1/invoices/{id}/settle']){
      const response=served.paths[path]?.post?.responses;
      assert.ok(response?.['201']?.content?.['application/json']?.schema,
        `POST ${path} must document the observed 201 response`);
      assert.equal(response?.['200'],undefined,
        `POST ${path} must not document an unobserved 200 response`);
    }
    for(const [path,model,fields] of [
      ['/api/v1/admin/charging/sessions/{id}/stop','StaffStopResponseDto',
        ['sessionId','commandId','status']],
      ['/api/v1/admin/reservations/{id}/cancel','StaffCancelResponseDto',
        ['reservationId','status']],
      ['/api/v1/admin/charging/sessions/{id}/force-close','StaffForceCloseResponseDto',
        ['sessionId','status','failureCode']],
      ['/api/v1/organizations/{organizationId}/charging/sessions/{sessionId}/stop',
        'StaffStopResponseDto',['sessionId','commandId','status']],
      ['/api/v1/organizations/{organizationId}/reservations/{reservationId}/cancel',
        'StaffCancelResponseDto',['reservationId','status']],
      ['/api/v1/organizations/{organizationId}/charging/sessions/{sessionId}/force-close',
        'StaffForceCloseResponseDto',['sessionId','status','failureCode']],
    ]){
      const responses=served.paths[path]?.post?.responses;
      assert.equal(responses?.['201']?.content?.['application/json']?.schema?.allOf?.[1]
        ?.properties?.data?.$ref,`#/components/schemas/${model}`,
      `POST ${path} must document its 201 data envelope`);
      for(const field of fields)assert.ok(served.components.schemas[model]?.properties?.[field],
        `${model}.${field} missing from Swagger`);
    }
    for(const [method,path,status,model,fields] of [
      ['patch','/api/v1/admin/organizations/{id}/commission','200','CommissionResponseDto',
        ['organizationId','configured','commissionRatePercent']],
      ['get','/api/v1/admin/finance/organizations','200','FinanceOrganizationResponseDto',
        ['organizationName','organizationStatus','accounts']],
      ['get','/api/v1/admin/finance/entries/{id}','200','AdminFinanceEntryResponseDto',
        ['type','grossAmount','taxAmount','commissionAmount','payableAmount','currency','recordedByUserId']],
      ['post','/api/v1/admin/finance/statements','201','FinanceStatementDetailResponseDto',
        ['openingBalance','closingBalance','outstandingPayable','eligiblePayoutAmount','payouts']],
      ['post','/api/v1/admin/finance/statements/{id}/payout','201','AdminFinanceEntryResponseDto',
        ['statementId','bankReference','bankEventAt']],
      ['post','/api/v1/admin/finance/payouts/{id}/reversal','201','AdminFinanceEntryResponseDto',
        ['reversalType','reversesEntryId']],
      ['get','/api/v1/organizations/{organizationId}/finance/summary','200','FinanceSummaryResponseDto',
        ['commissionRatePercent','accounts']],
    ]){
      const schema=served.paths[path]?.[method]?.responses?.[status]?.content?.['application/json']?.schema;
      const data=schema?.allOf?.[1]?.properties?.data;
      assert.equal(data?.$ref??data?.items?.$ref,`#/components/schemas/${model}`,
        `${method} ${path} must document its ${status} data`);
      for(const field of fields)assert.ok(served.components.schemas[model]?.properties?.[field],
        `${model}.${field} missing from Swagger`);
    }
    assert.equal(served.components.schemas.FinanceEntryResponseDto?.properties?.recordedByUserId,undefined,
      'Owners must not receive the administrator identity');
    for(const path of ['/api/v1/admin/finance/statements/{id}/export',
      '/api/v1/organizations/{organizationId}/finance/statements/{statementId}/export'])
      assert.ok(served.paths[path]?.get?.responses?.['200']?.content?.['text/csv'],
        `${path} must document its CSV body`);
    for(const [path,status,model,fields] of [
      ['/api/v1/reservations','201','ReservationResponseDto',
        ['id','stationId','evseId','status','startsAt','endsAt','reservationFee',
          'taxRate','taxInclusive','totalPayable','currency','createdAt']],
      ['/api/v1/reservations/{id}/cancel','200','ReservationCancelResponseDto',
        ['reservationId','status','commandId']],
      ['/api/v1/charging/sessions/start','201','ChargingStartResponseDto',
        ['sessionId','commandId','status']],
      ['/api/v1/charging/sessions/{id}/stop','201','ChargingStopResponseDto',
        ['sessionId','commandId','status']],
    ]){
      const response=served.paths[path]?.post?.responses?.[status];
      assert.equal(response?.content?.['application/json']?.schema?.allOf?.[1]
        ?.properties?.data?.$ref,`#/components/schemas/${model}`,
      `POST ${path} must document its ${status} data envelope`);
      const properties=served.components.schemas[model]?.properties;
      for(const field of fields)assert.ok(properties?.[field],
        `${model}.${field} missing from Swagger`);
    }
    assert.equal(served.components.schemas.ReservationCancelResponseDto.required
      ?.includes('commandId')??false,false,
    'Cancellation commandId is absent when an unsent booking is cancelled');
    for(const field of ['taxRate','taxInclusive','totalPayable']){
      assert.ok(served.components.schemas.ReservationSlotResponseDto?.properties?.[field]);
      assert.equal(served.components.schemas.ReservationResponseDto?.properties?.[field]
        ?.nullable??false,false,`Legacy reservation ${field} has a non-null fallback`);
    }
    for(const field of ['pricePerUnit','taxRate','taxInclusive'])
      assert.ok(served.components.schemas.PublicTariffComponentDto?.properties?.[field]);
    assert.equal(served.components.schemas.AdminOrganizationVerificationDto.required
      ?.includes('registrationNumber')??false,false);
    assert.ok(served.components.schemas.AdminClosureDeleteResponseDto.properties.ended);
    assert.ok(numericParameters >= 40, 'Expected pagination and radius parameters');
    for(const [method,path] of [
      ['patch','/api/v1/admin/chargers/{id}'],
      ['patch','/api/v1/admin/chargers/{id}/connectors/{connectorId}'],
      ['get','/api/v1/admin/chargers/{id}/capabilities'],
      ['get','/api/v1/admin/qr'],['get','/api/v1/admin/qr/{id}'],
      ['get','/api/v1/admin/stations/{id}/closures'],
      ['patch','/api/v1/admin/stations/{id}/closures/{closureId}'],
      ['delete','/api/v1/admin/stations/{id}/closures/{closureId}'],
      ['get','/api/v1/admin/invoices/{id}'],['get','/api/v1/admin/payments/{id}'],
      ['get','/api/v1/organizations/{organizationId}/stations/{stationId}/closures'],
      ['patch','/api/v1/organizations/{organizationId}/stations/{stationId}/closures/{closureId}'],
      ['delete','/api/v1/organizations/{organizationId}/stations/{stationId}/closures/{closureId}'],
    ]){
      const operation=served.paths[path]?.[method];
      assert.ok(operation,`${method.toUpperCase()} ${path} missing from Swagger`);
      assert.ok(operation.responses['200']?.content?.['application/json']?.schema,
        `${method.toUpperCase()} ${path} missing success response schema`);
      assert.ok(operation.responses['403'] && operation.responses['404'] &&
        operation.responses['409'],`${method.toUpperCase()} ${path} missing error statuses`);
    }
    for(const [method,path] of [
      ['post','/api/v1/admin/chargers/{id}/connectors'],
      ['patch','/api/v1/admin/chargers/{id}'],
      ['patch','/api/v1/admin/chargers/{id}/connectors/{connectorId}'],
      ['patch','/api/v1/admin/stations/{id}/closures/{closureId}'],
      ['patch','/api/v1/organizations/{organizationId}/stations/{stationId}/closures/{closureId}'],
    ])assert.ok(served.paths[path]?.[method]?.requestBody?.content?.['application/json']?.schema,
      `${method.toUpperCase()} ${path} missing request schema`);
    for(const [model,field] of [
      ['AdminInvoiceDetailResponseDto','items'],
      ['AdminInvoiceDetailResponseDto','settlements'],
      ['AdminInvoiceDetailResponseDto','creditNotes'],
      ['AdminPaymentDetailResponseDto','refunds'],
      ['ManagementStationDetailResponseDto','hours'],
      ['ManagementStationDetailResponseDto','closures'],
      ['ManagementStationDetailResponseDto','chargers'],
      ['OrganizationStationDetailResponseDto','hours'],
      ['OrganizationStationDetailResponseDto','closures'],
      ['ManagementChargerResponseDto','evses'],
      ['ManagementEvseResponseDto','connectors'],
    ])assert.ok(served.components.schemas[model]?.properties?.[field]?.items?.$ref,
      `${model}.${field} missing nested response schema`);
    for(const path of ['/api/v1/admin/stations/{id}/closures',
      '/api/v1/organizations/{organizationId}/stations/{stationId}/closures']){
      const operation=served.paths[path].get;
      const query=operation.parameters.filter(p=>p.in==='query');
      assert.deepEqual(query.map(p=>p.name).sort(),['limit','page']);
      assert.equal(query.find(p=>p.name==='page').schema.default,1);
      assert.equal(query.find(p=>p.name==='limit').schema.maximum,100);
      assert.ok(operation.responses['200'].content['application/json'].schema
        .allOf[1].properties.meta.$ref);
    }
    for(const [path,expected] of [
      ['/api/v1/admin/platform-settings',['page','limit','sortOrder']],
      ['/api/v1/admin/tariffs/assignments',['page','limit','sortOrder','organizationId']],
      ['/api/v1/admin/chargers',['page','limit','sortOrder','organizationId']],
      ['/api/v1/admin/organizations',['page','limit','sortOrder','status']],
      ['/api/v1/admin/payments',['page','limit','sortOrder','status']],
      ['/api/v1/admin/audit-logs',['page','limit','sortOrder','organizationId']],
    ]){
      const actual=served.paths[path].get.parameters.filter(p=>p.in==='query')
        .map(p=>p.name).sort();
      assert.deepEqual(actual,expected.sort(),path);
    }
    for(const [model,legacy,current] of [
      ['ManagementStationHourResponseDto','day_of_week','dayOfWeek'],
      ['ManagementStationClosureResponseDto','starts_at','startsAt'],
    ]){
      const properties=served.components.schemas[model].properties;
      assert.equal(legacy in properties,false);
      assert.ok(current in properties);
    }
    for(const [model,legacy] of [
      ['OrganizationStationHourResponseDto','day_of_week'],
      ['OrganizationStationClosureResponseDto','starts_at'],
    ])assert.equal(served.components.schemas[model].properties[legacy].deprecated,true);
    for(const model of ['ManagementStationHourResponseDto',
      'ManagementStationClosureResponseDto','ManagementChargerResponseDto',
      'ManagementEvseResponseDto','ManagementConnectorResponseDto',
      'BillingSettingsResponseDto']){
      for(const key of Object.keys(served.components.schemas[model].properties))
        assert.match(key,/^[a-z][A-Za-z0-9]*$/,`${model}.${key} must be camelCase`);
    }
    const hourSchema=served.components.schemas.ManagementStationHourResponseDto;
    for(const key of ['opensAt','closesAt']){
      assert.equal(hourSchema.properties[key].nullable,true);
      assert.ok(hourSchema.required.includes(key));
    }
    for(const key of ['validFrom','validUntil']){
      assert.equal(hourSchema.properties[key].format,'date');
      assert.equal(hourSchema.properties[key].nullable,true);
    }
    const billingSchema=served.components.schemas.BillingSettingsResponseDto;
    assert.ok(billingSchema.required.includes('reservationRequiredSource'));
    for(const key of ['defaultTariffId','chargingRatePerKwh','reservationFee',
      'cancellationFee','taxRate']){
      assert.ok(billingSchema.required.includes(key));
      assert.equal(billingSchema.properties[key].nullable,true);
      assert.equal(billingSchema.properties[key].type,'string');
    }
    const envelopeData=served.components.schemas.ApiSuccessResponseDto.properties.data;
    assert.equal(envelopeData.type,undefined);
    assert.ok(envelopeData.anyOf.some(schema=>schema.type==='array'));
    for(const [model,fields] of [
      ['ManagementStationHourResponseDto',{opensAt:'string',closesAt:'string',
        validFrom:'string',validUntil:'string'}],
      ['ManagementStationClosureResponseDto',{reason:'string'}],
      ['ManagementEvseResponseDto',{evseNumericId:'number'}],
      ['AdminInvoiceDetailResponseDto',{issuedAt:'string',dueAt:'string'}],
    ]){
      const component=served.components.schemas[model];
      for(const [field,type] of Object.entries(fields)){
        assert.equal(component.properties[field].type,type,`${model}.${field}`);
        assert.equal(component.properties[field].nullable,true,`${model}.${field}`);
        assert.ok(component.required.includes(field),`${model}.${field} is nullable, not optional`);
      }
    }
    for(const [method,path] of [
      ['get','/api/v1/admin/organizations/{id}/billing-settings'],
      ['patch','/api/v1/admin/organizations/{id}/billing-settings'],
      ['get','/api/v1/organizations/{organizationId}/billing-settings'],
      ['patch','/api/v1/organizations/{organizationId}/billing-settings'],
    ])assert.ok(served.paths[path]?.[method]?.responses['200']?.content?.['application/json']
      ?.schema,`${method.toUpperCase()} ${path} missing billing response schema`);
    for(const path of ['/api/v1/admin/stations',
      '/api/v1/admin/stations/{id}/closures',
      '/api/v1/organizations/{organizationId}/stations',
      '/api/v1/organizations/{organizationId}/stations/{stationId}/closures'])
      assert.ok(served.paths[path]?.post?.responses['201'],
        `POST ${path} must document its actual HTTP 201 status`);
    assert.equal(served.paths['/api/v1/admin/qr'].get.parameters.find(
      p=>p.name==='connectorId').schema.format,'uuid');
    const nearby = served.paths['/api/v1/stations/nearby'].get.parameters;
    assert.equal(nearby.find((p) => p.name === 'latitude').schema.type, 'number');
    assert.equal(nearby.find((p) => p.name === 'longitude').schema.type, 'number');
  } finally {
    await app.close();
  }
});
