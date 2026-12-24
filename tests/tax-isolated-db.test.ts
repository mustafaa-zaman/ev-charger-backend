import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { Prisma } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { ChargingTariffSnapshotService } from '../src/modules/charging/charging-tariff-snapshot.service.js';
import { ChargingDraftInvoiceService } from '../src/modules/charging/charging-draft-invoice.service.js';
import { ChargingInvoiceAccrualService } from '../src/modules/charging/charging-invoice-accrual.service.js';
import { InvoicesService } from '../src/modules/invoices/invoices.service.js';
import { invoiceDocumentSelect, invoicePdfData } from '../src/modules/invoices/invoice-document.js';
import { renderInvoicePdf } from '../src/modules/invoices/invoice-pdf.js';

const migrationUrl = process.env.MIGRATION_DATABASE_URL;
const runtimeUrl = process.env.DATABASE_URL;
if (!migrationUrl || !runtimeUrl ||
    ![migrationUrl, runtimeUrl].every(value => {
      const url = new URL(value);
      return url.hostname === '127.0.0.1' && url.port &&
        ['/ev_organization_test', '/ev_quality_tax_test'].includes(url.pathname);
    }) || new URL(migrationUrl).pathname !== new URL(runtimeUrl).pathname) {
  throw new Error('Tax integration requires matching disposable local database URLs');
}

test('effective tax is snapped for charging invoices and historical documents', async () => {
  const owner = new pg.Client({ connectionString: migrationUrl });
  await owner.connect();
  const prisma = new PrismaService();
  const tariffs = new ChargingTariffSnapshotService();
  const accrual = new ChargingInvoiceAccrualService(prisma,
    new ChargingDraftInvoiceService(prisma));
  const invoices = new InvoicesService(prisma);
  const org = randomUUID(), user = randomUUID(), station = randomUUID();
  const device = randomUUID(), evse = randomUUID(), connector = randomUUID();
  const platform = randomUUID();
  try {
    await owner.query(`TRUNCATE TABLE platform_settings, organizations, users CASCADE`);
    await owner.query(`INSERT INTO users(id,first_name,email,status)
      VALUES($1,'Tax Customer',$2,'ACTIVE')`, [user, `tax-${user}@example.test`]);
    await owner.query(`INSERT INTO organizations(id,name,slug,country_code,
      default_currency,default_timezone,status)
      VALUES($1,'Tax Supplier',$2,'PK','PKR','Asia/Karachi','ACTIVE')`,
    [org, `tax-${org}`]);
    await owner.query(`INSERT INTO platform_settings(id,country_code,currency,
      charging_rate_per_kwh,deferred_billing_enabled,tax_rate,tax_inclusive)
      VALUES($1,'PK','PKR',25,true,0,false)`, [platform]);
    await owner.query(`INSERT INTO organization_settings(id,organization_id)
      VALUES($1,$2)`, [randomUUID(), org]);
    await owner.query(`INSERT INTO stations(id,organization_id,name,slug,
      address_line_1,city,country_code,latitude,longitude,timezone,status,opening_type)
      VALUES($1,$2,'Tax station',$3,'Road','Lahore','PK',31.5,74.3,
      'Asia/Karachi','ACTIVE','24_HOURS')`, [station, org, `tax-${station}`]);
    await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,
      protocol_version,charge_point_identity,connection_status)
      VALUES($1,$2,$3,'1.6J',$4,'DISCONNECTED')`,
    [device, org, station, `tax-${device}`]);
    await owner.query(`INSERT INTO evses(id,organization_id,station_id,
      charging_device_id,evse_uid,status) VALUES($1,$2,$3,$4,'1','AVAILABLE')`,
    [evse, org, station, device]);
    await owner.query(`INSERT INTO connectors(id,organization_id,station_id,
      charging_device_id,evse_id,connector_number,connector_standard,power_type,current_status)
      VALUES($1,$2,$3,$4,$5,1,'TYPE2','AC_1_PHASE','AVAILABLE')`,
    [connector, org, station, device, evse]);

    const capture = async () => {
      const session = randomUUID();
      await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,
        station_id,charging_device_id,evse_id,connector_id,status,start_source,
        start_meter_wh,end_meter_wh,energy_kwh,duration_seconds,completed_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP',0,1000,1,3600,now())`,
      [session, org, user, station, device, evse, connector]);
      await prisma.withPlatformTransaction(tx => tariffs.capture(tx, {
        sessionId: session, organizationId: org, stationId: station,
        evseId: evse, connectorId: connector, at: new Date(),
      }));
      return session;
    };
    const assertInvoice = async (session: string, subtotal: string, tax: string,
      total: string, rate: string, inclusive: boolean) => {
      const result = await accrual.accrue(session);
      assert.equal(result.amount, total);
      const row = await prisma.withPlatformTransaction(tx => tx.invoice.findFirstOrThrow({
        where: { charging_session_id: session }, select: invoiceDocumentSelect,
      }));
      assert.equal(row.subtotal.toFixed(6), subtotal);
      assert.equal(row.tax_total.toFixed(6), tax);
      assert.equal(row.grand_total.toFixed(6), total);
      const snapshot = await owner.query(`SELECT snapshot FROM session_tariff_snapshots
        WHERE charging_session_id=$1`, [session]);
      assert.equal(snapshot.rows[0].snapshot.components[0].taxRateFraction, rate);
      assert.equal(snapshot.rows[0].snapshot.components[0].taxInclusive, inclusive);
      const detail = await invoices.get(user, result.invoiceId);
      assert.equal(new Prisma.Decimal(detail.outstandingAmount).toFixed(6), total);
      assert.equal(new Prisma.Decimal(detail.items[0].taxAmount).toFixed(6), tax);
      const pdfData = invoicePdfData(row);
      assert.deepEqual([pdfData.subtotal, pdfData.tax, pdfData.total],
        [subtotal, tax, total]);
      assert.match((await renderInvoicePdf(pdfData)).toString('latin1'), /^%PDF-/);
      return result.invoiceId;
    };

    const zero = await capture();
    await assertInvoice(zero, '25.000000', '0.000000', '25.000000', '0.0000', false);
    await owner.query(`UPDATE platform_settings SET tax_rate=0.1800 WHERE id=$1`, [platform]);
    const exclusive = await capture();
    await assertInvoice(exclusive, '25.000000', '4.500000', '29.500000', '0.1800', false);
    await owner.query(`UPDATE platform_settings SET tax_inclusive=true WHERE id=$1`, [platform]);
    const inclusive = await capture();
    await assertInvoice(inclusive, '21.186441', '3.813559', '25.000000', '0.1800', true);
    await owner.query(`UPDATE organization_settings SET tax_rate_override=0,
      tax_inclusive_override=false WHERE organization_id=$1`, [org]);
    const overrideZero = await capture();
    await assertInvoice(overrideZero, '25.000000', '0.000000', '25.000000', '0.0000', false);
    await owner.query(`UPDATE organization_settings SET tax_rate_override=0.1200,
      tax_inclusive_override=NULL WHERE organization_id=$1`, [org]);
    const overrideRate = await capture();
    await assertInvoice(overrideRate, '22.321429', '2.678571', '25.000000', '0.1200', true);

    const historical = await capture();
    await owner.query(`UPDATE organization_settings SET tax_rate_override=0,
      tax_inclusive_override=false WHERE organization_id=$1`, [org]);
    await assertInvoice(historical, '22.321429', '2.678571', '25.000000', '0.1200', true);
    assert.equal((await invoices.get(user, (await accrual.accrue(exclusive)).invoiceId))
      .grandTotal, '29.5');

    const tariff = randomUUID(), element = randomUUID();
    await owner.query(`INSERT INTO tariffs(id,organization_id,name,currency,
      tariff_type,is_public,status)
      VALUES($1,$2,'Assigned charging rate','PKR','ENERGY',true,'ACTIVE')`,
    [tariff, org]);
    await owner.query(`INSERT INTO tariff_elements(id,tariff_id,sequence,restrictions)
      VALUES($1,$2,1,'{}')`, [element, tariff]);
    await owner.query(`INSERT INTO tariff_price_components(id,tariff_element_id,
      component_type,price_per_unit,step_size,unit)
      VALUES($1,$2,'ENERGY',30,1,'KWH')`, [randomUUID(), element]);
    await assert.rejects(owner.query(`INSERT INTO tariff_assignments(id,organization_id,
      tariff_id) VALUES($1,$2,$3)`, [randomUUID(), org, tariff]),
    /tariff_target_ck/);
    await owner.query(`INSERT INTO tariff_assignments(id,organization_id,
      tariff_id,station_id) VALUES($1,$2,$3,$4)`,
    [randomUUID(), org, tariff, station]);
    const assigned = await capture();
    const assignedInvoice = await accrual.accrue(assigned);
    assert.equal(assignedInvoice.amount, '30.000000');
    const selected = await owner.query(`SELECT tariff_id FROM session_tariff_snapshots
      WHERE charging_session_id=$1`, [assigned]);
    assert.equal(selected.rows[0].tariff_id, tariff);
  } finally {
    await prisma.onApplicationShutdown();
    await owner.query(`TRUNCATE TABLE platform_settings, organizations, users CASCADE`);
    await owner.end();
  }
});
