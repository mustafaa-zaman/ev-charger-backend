import Razorpay from 'razorpay';
import { validatePaymentVerification } from 'razorpay/dist/utils/razorpay-utils.js';
import { Prisma } from '../../generated/prisma/client.js';
import { ApiException } from '../../common/api-exception.js';
import { ProviderOrderError, ProviderTemporaryError, type PaymentProvider, type ProviderOrder, type ProviderPayment,
  type ProviderOrderState, type ProviderRefund, type ProviderWebhookEvent } from './payment-provider.js';

const idPattern = /^(?:order|pay|rfnd)_[A-Za-z0-9]+$/;
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid provider response');
  return value as Record<string, unknown>;
}
function providerId(value: unknown, prefix: string): string {
  if (typeof value !== 'string' || !idPattern.test(value) || !value.startsWith(`${prefix}_`))
    throw new Error('Invalid provider identifier');
  return value;
}
function money(value: unknown): number {
  const amount = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 0)
    throw new Error('Invalid provider amount');
  return amount;
}
function order(value: unknown): ProviderOrder {
  const row = record(value);
  return { id: providerId(row.id, 'order'), amountMinor: money(row.amount),
    currency: String(row.currency), receipt: String(row.receipt), status: String(row.status) };
}
function payment(value: unknown): ProviderPayment {
  const row = record(value);
  const amountMinor = money(row.amount);
  const refundedMinor = row.amount_refunded === undefined ? 0 : money(row.amount_refunded);
  if (refundedMinor > amountMinor || (row.refund_status !== null &&
    row.refund_status !== undefined && row.refund_status !== 'partial' && row.refund_status !== 'full'))
    throw new Error('Invalid provider refund state');
  const hasRefund = row.status === 'refunded' || refundedMinor > 0 ||
    row.refund_status === 'partial' || row.refund_status === 'full';
  let status: ProviderPayment['status'] = row.status === 'authorized' ? 'AUTHORIZED' :
    row.status === 'captured' ? 'CAPTURED' : row.status === 'failed' ? 'FAILED' : 'PENDING';
  if (hasRefund) {
    if (row.captured === true) status = 'REFUNDED_CAPTURED';
    else if (row.status === 'refunded' && row.captured === false &&
      row.refund_status !== 'partial' && (refundedMinor === 0 || refundedMinor === amountMinor))
      status = 'FAILED';
    else throw new Error('Ambiguous provider refund state');
  }
  return { id: providerId(row.id, 'pay'), orderId: providerId(row.order_id, 'order'),
    amountMinor, currency: String(row.currency), status };
}
function refund(value: unknown): ProviderRefund {
  const row = record(value);
  const status = row.status === 'processed' ? 'SUCCEEDED' :
    row.status === 'failed' ? 'FAILED' : 'PROCESSING';
  return { id: providerId(row.id, 'rfnd'), paymentId: providerId(row.payment_id, 'pay'),
    amountMinor: money(row.amount), currency: String(row.currency), status };
}

/** Razorpay's SDK owns the API calls and signature algorithms. */
export class RazorpayAdapter implements PaymentProvider {
  readonly key: string;
  readonly checkoutKey: string;
  readonly mode: 'test' | 'live';
  readonly currency = 'INR';
  supportsCurrency(currency: string): boolean { return currency === this.currency; }
  private readonly sdk: Razorpay;
  constructor(keyId: string, private readonly secret: string,
    private readonly webhookSecret: string, sdk?: Razorpay) {
    if (!/^rzp_(?:test|live)_[A-Za-z0-9]+$/.test(keyId)) throw new Error('Invalid Razorpay key');
    this.mode = keyId.startsWith('rzp_test_') ? 'test' : 'live';
    this.key = this.mode === 'test' ? 'RAZORPAY_TEST' : 'RAZORPAY_LIVE';
    this.checkoutKey = keyId;
    this.sdk = sdk ?? new Razorpay({ key_id: keyId, key_secret: secret });
    if (!sdk) {
      // SDK 2.9.8 uses Axios internally but does not expose a timeout option.
      // A timed-out create remains ambiguous and is reconciled by receipt.
      const internal = this.sdk.api as unknown as { rq: { defaults: { timeout: number } } };
      internal.rq.defaults.timeout = 10_000;
    }
  }
  private async call<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation(); }
    catch (error) {
      const details = error && typeof error === 'object' ? error : null;
      const status = details && 'statusCode' in details ? details.statusCode : undefined;
      const code = details && 'code' in details ? details.code : undefined;
      if (status === undefined || status === 408 || status === 429 ||
        typeof status === 'number' && status >= 500 && status <= 599 ||
        typeof code === 'string' && ['ETIMEDOUT', 'ECONNABORTED', 'ECONNRESET',
          'ENETUNREACH', 'EHOSTUNREACH'].includes(code)) throw new ProviderTemporaryError();
      throw new Error('Payment provider request failed');
    }
  }
  toMinor(amount: Prisma.Decimal): number {
    const value = amount.mul(100);
    if (!value.isInteger() || !Number.isSafeInteger(value.toNumber()) || value.lt(100))
      throw new ApiException('PAYMENT_AMOUNT_UNSUPPORTED', 'Payment amount is not supported', 409);
    return value.toNumber();
  }
  fromMinor(amountMinor: number): Prisma.Decimal {
    if (!Number.isSafeInteger(amountMinor) || amountMinor < 0)
      throw new Error('Invalid provider amount');
    return new Prisma.Decimal(amountMinor).div(100);
  }
  parseWebhook(payload: Record<string, unknown>): ProviderWebhookEvent {
    const event = String(payload.event ?? '');
    const kind = event.startsWith('payment.') ? 'payment' :
      event.startsWith('refund.') ? 'refund' : 'ignored';
    const entity = (payload.payload as Record<string, { entity?: { id?: unknown } }> | undefined)
      ?.[kind]?.entity;
    return { event, kind, providerId: typeof entity?.id === 'string' ? entity.id : undefined };
  }
  async createOrder(input: { amountMinor: number; currency: string; receipt: string }) {
    let created: unknown;
    try { created = await this.sdk.orders.create({
      amount: input.amountMinor, currency: input.currency, receipt: input.receipt }); }
    catch (error) {
      const status = (error as { statusCode?: unknown })?.statusCode;
      throw new ProviderOrderError(typeof status === 'number' && status >= 400 && status < 500 &&
        ![408, 409, 429].includes(status));
    }
    const result = order(created);
    if (result.amountMinor !== input.amountMinor || result.currency !== input.currency ||
      result.receipt !== input.receipt) throw new Error('Provider order mismatch');
    return result;
  }
  async findOrdersByReceipt(receipt: string) {
    const found: ProviderOrder[] = [];
    for (let skip = 0; skip < 1000; skip += 100) {
      const result = record(await this.call(() => this.sdk.orders.all({ receipt, count: 100, skip })));
      if (!Array.isArray(result.items) || result.items.length > 100) throw new Error('Invalid order collection');
      for (const item of result.items) {
        const candidate = order(item);
        if (candidate.receipt === receipt) found.push(candidate);
      }
      if (result.items.length < 100) return found;
    }
    throw new Error('Order search incomplete');
  }
  async fetchPayment(id: string) {
    const requested = providerId(id, 'pay');
    const result = payment(await this.call(() => this.sdk.payments.fetch(requested)));
    if (result.id !== requested) throw new Error('Provider payment mismatch');
    return result;
  }
  async fetchOrderState(id: string): Promise<ProviderOrderState> {
    const orderId = providerId(id, 'order');
    const [collection, orderRecord] = await Promise.all([
      this.call(() => this.sdk.orders.fetchPayments(orderId)),
      this.call(() => this.sdk.orders.fetch(orderId)),
    ]);
    const rows = record(collection);
    if (!Array.isArray(rows.items)) throw new Error('Invalid payment collection');
    const fetchedOrder = order(orderRecord);
    if (fetchedOrder.id !== orderId) throw new Error('Provider order mismatch');
    const attempts = money(record(orderRecord).attempts);
    if (rows.items.length < attempts) throw new Error('Order payment search incomplete');
    const payments = rows.items.map(item => {
      const candidate = payment(item);
      if (candidate.orderId !== orderId) throw new Error('Order payment mismatch');
      return candidate;
    });
    return { order: fetchedOrder, payments };
  }
  async capturePayment(id: string, amountMinor: number, currency: string) {
    const paymentId = providerId(id, 'pay');
    const result = payment(await this.call(() => this.sdk.payments.capture(paymentId, amountMinor, currency)));
    if (result.id !== paymentId || result.amountMinor !== amountMinor || result.currency !== currency)
      throw new Error('Provider capture mismatch');
    return result;
  }
  async fetchRefund(id: string) {
    const refundId = providerId(id, 'rfnd');
    const result = refund(await this.call(() => this.sdk.refunds.fetch(refundId)));
    if (result.id !== refundId) throw new Error('Provider refund mismatch');
    return result;
  }
  verifyCheckout(orderId: string, paymentId: string, signature: string) {
    if (!/^order_[A-Za-z0-9]+$/.test(orderId) || !/^pay_[A-Za-z0-9]+$/.test(paymentId) ||
      !/^[a-f0-9]{64}$/i.test(signature)) return false;
    return validatePaymentVerification({ order_id: orderId, payment_id: paymentId }, signature, this.secret);
  }
  verifyWebhook(raw: Buffer, signature: string) {
    if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
    return Razorpay.validateWebhookSignature(raw.toString('utf8'), signature, this.webhookSecret);
  }
}
