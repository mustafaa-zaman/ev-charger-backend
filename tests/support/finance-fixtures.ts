import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { owner } from './finance-database.js';
import { Prisma } from '../../src/generated/prisma/client.js';
import { PrismaService } from '../../src/database/prisma.service.js';
import { ChargingDraftInvoiceService } from '../../src/modules/charging/charging-draft-invoice.service.js';
import { ChargingInvoiceAccrualService } from '../../src/modules/charging/charging-invoice-accrual.service.js';
import { OcppCommandOutbox, encryptToken } from '../../src/modules/ocpp/ocpp-command-outbox.service.js';
import { PaymentCheckoutService } from '../../src/modules/payments/payment-checkout.service.js';
import type { PaymentProvider, ProviderOrder, ProviderPayment } from '../../src/modules/payments/payment-provider.js';

process.env.OCPP_COMMAND_KEY_BASE64 ??= randomBytes(32).toString('base64');

export type Organization = { id: string; station: string; device: string; evse: string;
  connector: string; currency: string };
export type InvoiceTerms = { price: string; taxRate?: string; taxInclusive?: boolean };

export async function createUser(name = 'Finance User'): Promise<string> {
  const id = randomUUID();
  await owner.query(`INSERT INTO users(id,first_name,email,status) VALUES($1,$2,$3,'ACTIVE')`,
    [id, name, `finance-${id}@example.test`]);
  return id;
}
export async function createAdmin(): Promise<string> {
  const id = await createUser('Finance Admin');
  await owner.query(`INSERT INTO roles(id,organization_id,key,name,scope,is_system)
    SELECT $1,NULL,'SUPER_ADMIN','Super Admin','PLATFORM',true
    WHERE NOT EXISTS (SELECT 1 FROM roles WHERE key='SUPER_ADMIN' AND scope='PLATFORM')`, [randomUUID()]);
  await owner.query(`INSERT INTO user_platform_roles(user_id,role_id)
    SELECT $1,id FROM roles WHERE key='SUPER_ADMIN' AND scope='PLATFORM'`, [id]);
  return id;
}
export async function createStation(organization: string, name = 'Finance station') {
  const station = randomUUID(), device = randomUUID(), evse = randomUUID(), connector = randomUUID();
  await owner.query(`INSERT INTO stations(id,organization_id,name,slug,address_line_1,city,country_code,
    latitude,longitude,timezone,status,opening_type)
    VALUES($1,$2,$3,$4,'Road','City','IN',18.5,73.8,'Asia/Kolkata','ACTIVE','24_HOURS')`,
  [station, organization, name, `finance-${station}`]);
  await owner.query(`INSERT INTO charging_devices(id,organization_id,station_id,protocol_version,
    charge_point_identity,connection_status) VALUES($1,$2,$3,'1.6J',$4,'DISCONNECTED')`,
  [device, organization, station, `finance-${device}`]);
  await owner.query(`INSERT INTO evses(id,organization_id,station_id,charging_device_id,evse_uid,status)
    VALUES($1,$2,$3,$4,'1','AVAILABLE')`, [evse, organization, station, device]);
  await owner.query(`INSERT INTO connectors(id,organization_id,station_id,charging_device_id,evse_id,
    connector_number,connector_standard,power_type,current_status)
    VALUES($1,$2,$3,$4,$5,1,'TYPE2','AC_1_PHASE','AVAILABLE')`,
  [connector, organization, station, device, evse]);
  return { station, device, evse, connector };
}
/** "rate" stays unset for an organization whose commission was never configured. */
export async function createOrganization(options: { rate?: string; timezone?: string;
  currency?: string; country?: string } = {}): Promise<Organization> {
  const id = randomUUID(), currency = options.currency ?? 'INR';
  await owner.query(`INSERT INTO organizations(id,name,slug,country_code,default_currency,
    default_timezone,status) VALUES($1,'Finance CPO',$2,$3,$4,$5,'ACTIVE')`,
  [id, `finance-${id}`, options.country ?? 'IN', currency, options.timezone ?? 'Asia/Kolkata']);
  await owner.query(`INSERT INTO organization_settings(id,organization_id) VALUES($1,$2)`,
    [randomUUID(), id]);
  const organization = { id, currency, ...await createStation(id) };
  if (options.rate !== undefined) await setRate(id, options.rate);
  return organization;
}
export async function setRate(organization: string, rate: string) {
  await owner.query('BEGIN');
  await owner.query(`SELECT set_config('app.is_platform_admin','true',true)`);
  await owner.query('UPDATE organization_settings SET commission_rate_percent=$2 WHERE organization_id=$1',
    [organization, rate]);
  await owner.query('COMMIT');
}

/** One application instance with its own connection pool and an in-memory payment provider. */
export class FinanceApplication {
  readonly prisma = new PrismaService();
  readonly payments = new PaymentCheckoutService(this.prisma);
  readonly accrual = new ChargingInvoiceAccrualService(this.prisma,
    new ChargingDraftInvoiceService(this.prisma));
  readonly commands = new OcppCommandOutbox(this.prisma, { isLocalChargerReady: () => true,
    isLocalLeaseValid: async () => true, sendCommand: async () => ({ status: 'Accepted' }) } as never);

  constructor(readonly provider = new MemoryProvider('INR')) {
    (this.payments as unknown as { active: PaymentProvider }).active = provider.adapter;
  }
  close() { return this.prisma.onApplicationShutdown(); }

  /** Completed session billed by the real invoice accrual: one kWh at the given price. */
  async chargingInvoice(o: Organization, user: string, terms: InvoiceTerms): Promise<string> {
    const session = randomUUID();
    await owner.query(`INSERT INTO charging_sessions(id,organization_id,user_id,station_id,
      charging_device_id,evse_id,connector_id,status,start_source,start_meter_wh,end_meter_wh,
      energy_kwh,duration_seconds,completed_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,'COMPLETED','APP',0,1000,1,3600,now())`,
    [session, o.id, user, o.station, o.device, o.evse, o.connector]);
    await owner.query(`INSERT INTO session_tariff_snapshots(id,organization_id,charging_session_id,
      currency,calculated_at,snapshot) VALUES($1,$2,$3,$4,now(),$5)`,
    [randomUUID(), o.id, session, o.currency, JSON.stringify({ version: 1, source: 'ORGANIZATION',
      legal: { supplierName: 'Finance CPO' }, components: [{ type: 'ENERGY', unit: 'KWH', stepSizeWh: 1,
        pricePerUnit: terms.price, taxRateFraction: terms.taxRate ?? '0',
        taxInclusive: terms.taxInclusive ?? false }] })]);
    return (await this.accrual.accrue(session)).invoiceId;
  }

  /** Booking confirmed by the charger; the real command outbox issues its fee invoice. */
  async reservation(o: Organization, user: string, terms: InvoiceTerms,
    policy: Record<string, unknown> = {}, startsAt = new Date(Date.now() + 86_400_000)) {
    const id = randomUUID(), endsAt = new Date(startsAt.getTime() + 1_800_000);
    const slot = await createStation(o.id, 'Reservation station');
    await owner.query(`INSERT INTO reservations(id,organization_id,user_id,station_id,charging_device_id,
      evse_id,connector_id,reservation_code,status,starts_at,ends_at,policy_snapshot,reservation_fee,currency)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'PENDING',$9,$10,$11,$12,$13)`,
    [id, o.id, user, slot.station, slot.device, slot.evse, slot.connector, `FIN-${id.slice(0, 20)}`,
      startsAt, endsAt, JSON.stringify({ startsAt: startsAt.toISOString(), gracePeriodMinutes: 60,
        cancellationCutoffMinutes: 0, lateCancellationFee: '0', taxRate: terms.taxRate ?? '0.0000',
        taxInclusive: terms.taxInclusive ?? false, ...policy }), terms.price, o.currency]);
    await this.command(o, slot.device, 'RESERVE', { action: 'ReserveNow', reservationId: id,
      ocppReservationId: 1, connectorNumber: 1, evseNumericId: null, expiresAt: endsAt.toISOString() }, id);
    const invoice = await owner.query('SELECT id FROM invoices WHERE reservation_id=$1', [id]);
    return { id, invoice: invoice.rows[0].id as string, device: slot.device, startsAt, endsAt };
  }
  /** The charger accepts the cancellation, which applies the booking's cancellation policy. */
  async cancelReservation(o: Organization, booking: { id: string; device: string; endsAt: Date }) {
    await this.command(o, booking.device, 'CANCEL_RESERVATION', { action: 'CancelReservation',
      reservationId: booking.id, ocppReservationId: 1, connectorNumber: 0, evseNumericId: null,
      expiresAt: booking.endsAt.toISOString() }, booking.id, `CANCEL_RES:${booking.id}`);
  }
  private async command(o: Organization, device: string, type: string, payload: object,
    reservation: string, key = `RESERVE:${reservation}`) {
    const id = randomUUID();
    await owner.query(`INSERT INTO charger_commands(id,organization_id,charging_device_id,command_type,
      protocol_version,command_payload,status,idempotency_key,requested_at,expires_at)
      VALUES($1,$2,$3,$4,'1.6J',$5,'PENDING',$6,now(),now()+interval '1 minute')`,
    [id, o.id, device, type, JSON.stringify({ ...payload,
      encryptedToken: encryptToken('finance-test-token', `${id}:${reservation}`) }), key]);
    await this.commands.dispatch(id);
  }

  async topUp(user: string, amount: string) {
    const order = await this.payments.initiate(user, { purpose: 'WALLET_TOPUP', amount,
      currency: this.provider.currency, idempotencyKey: randomUUID() });
    await this.payments.applyPayment(this.provider.capture(order.checkout.order_id));
  }
  async order(user: string, invoiceId: string): Promise<string> {
    return (await this.payments.initiate(user, { purpose: 'INVOICE', invoiceId,
      idempotencyKey: randomUUID() })).checkout.order_id;
  }
  async payByProvider(user: string, invoiceId: string) {
    return this.payments.applyPayment(this.provider.capture(await this.order(user, invoiceId)));
  }
  payByWallet(user: string, invoiceId: string) {
    return this.payments.settleInvoice(user, invoiceId, randomUUID());
  }

  /** Runs "work" in the payment context, as every settlement and refund path does. */
  inPayment<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.prisma.withPaymentTransaction(work);
  }
  /**
   * Stops the next transaction of the given kind after its work and before its commit.
   * "reached" resolves there; "release" lets it commit; a thrown "fail" rolls it back.
   */
  holdNext(kind: 'withPaymentTransaction' | 'withVerifiedPlatformTransaction' | 'withPlatformTransaction',
    when: (tx: Prisma.TransactionClient) => Promise<boolean> = async () => true) {
    let reached!: () => void, release!: () => void, fail!: (error: Error) => void;
    const at = new Promise<void>(resolve => { reached = resolve; });
    const gate = new Promise<void>((resolve, reject) => { release = resolve; fail = reject; });
    gate.catch(() => undefined);
    const target = this.prisma as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const original = target[kind]!.bind(this.prisma);
    target[kind] = (...args: unknown[]) => {
      const work = args.pop() as (tx: Prisma.TransactionClient) => Promise<unknown>;
      return original(...args, async (tx: Prisma.TransactionClient) => {
        const result = await work(tx);
        if (target[kind] !== original && await when(tx)) {
          target[kind] = original;
          reached();
          await gate;
        }
        return result;
      });
    };
    return { reached: at, release, fail };
  }
}

export class MemoryProvider {
  private readonly orders = new Map<string, ProviderOrder>();
  private readonly captured = new Map<string, ProviderPayment>();
  readonly adapter: PaymentProvider;

  constructor(readonly currency: string, key = `FIN_${randomUUID().slice(0, 8)}`) {
    this.adapter = { key, checkoutKey: 'rzp_test_public', mode: 'test', currency,
      supportsCurrency: value => value === currency,
      toMinor: amount => amount.mul(100).toNumber(),
      fromMinor: units => new Prisma.Decimal(units).div(100),
      parseWebhook: payload => ({ event: 'payment.captured', kind: 'payment',
        providerId: String(payload.paymentId) }),
      createOrder: async input => {
        const order = { id: `order_${randomUUID()}`, ...input, status: 'created' };
        this.orders.set(order.id, order);
        return order;
      },
      findOrdersByReceipt: async receipt => [...this.orders.values()].filter(o => o.receipt === receipt),
      fetchOrderState: async id => ({ order: this.orders.get(id)!,
        payments: [...this.captured.values()].filter(payment => payment.orderId === id) }),
      fetchPayment: async id => this.captured.get(id)!,
      capturePayment: async id => this.captured.get(id)!,
      fetchRefund: async () => { throw new Error('Provider refunds are not used'); },
      verifyCheckout: (order, payment, signature) => signature ===
        createHmac('sha256', 'checkout').update(`${order}|${payment}`).digest('hex'),
      verifyWebhook: (_raw, signature) => signature === 'valid' };
  }
  capture(orderId: string): ProviderPayment {
    const order = this.orders.get(orderId)!;
    const payment = { id: `pay_${randomUUID()}`, orderId, amountMinor: order.amountMinor,
      currency: order.currency, status: 'CAPTURED' as const };
    this.captured.set(payment.id, payment);
    return payment;
  }
  failed(orderId: string): ProviderPayment {
    return { ...this.capture(orderId), id: `pay_${randomUUID()}`, status: 'FAILED' };
  }
}
