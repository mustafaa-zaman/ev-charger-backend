import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PaymentProvider, PaymentTransferProvider, ProviderOrder, ProviderPayment,
  ProviderRefund, ProviderTransfer, ProviderTransferReversal } from './payment-provider.js';

const providerId = /^(?:order|pay|rfnd)_[A-Za-z0-9]+$/;
const signatureHex = /^[a-f0-9]{64}$/i;

function safeEqual(expected: string, received: string): boolean {
  if (!signatureHex.test(received)) return false;
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(received, 'hex'));
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid payment provider response');
  return value as Record<string, unknown>;
}

function id(value: unknown, prefix: 'order' | 'pay' | 'rfnd'): string {
  if (typeof value !== 'string' || !providerId.test(value) || !value.startsWith(prefix + '_'))
    throw new Error('Invalid payment provider identifier');
  return value;
}

function amount(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new Error('Invalid payment provider amount');
  return value as number;
}

function currency(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value))
    throw new Error('Invalid payment provider currency');
  return value;
}

function order(value: unknown): ProviderOrder {
  const row = object(value);
  return { id: id(row.id, 'order'), amountMinor: amount(row.amount),
    currency: currency(row.currency), status: String(row.status ?? '') };
}

function payment(value: unknown): ProviderPayment {
  const row = object(value);
  const status = String(row.status ?? '');
  return { id: id(row.id, 'pay'), orderId: id(row.order_id, 'order'),
    amountMinor: amount(row.amount), currency: currency(row.currency),
    status: ['created', 'authorized', 'captured', 'failed', 'refunded'].includes(status)
      ? status as ProviderPayment['status'] : 'other' };
}

function refund(value: unknown): ProviderRefund {
  const row = object(value);
  return { id: id(row.id, 'rfnd'), paymentId: id(row.payment_id, 'pay'),
    amountMinor: amount(row.amount), currency: currency(row.currency),
    status: String(row.status ?? '') };
}

function routeId(value: unknown, prefix: 'trf' | 'acc' | 'rvrsl'): string {
  if (typeof value !== 'string' || !new RegExp(`^${prefix}_[A-Za-z0-9]+$`).test(value))
    throw new Error('Invalid Route identifier');
  return value;
}

function transfer(value: unknown): ProviderTransfer {
  const row = object(value);
  const settlementId = row.recipient_settlement_id;
  if (settlementId !== null && settlementId !== undefined &&
    (typeof settlementId !== 'string' || !/^setl_[A-Za-z0-9]+$/.test(settlementId)))
    throw new Error('Invalid Route settlement identifier');
  return { id: routeId(row.id, 'trf'), sourcePaymentId: id(row.source, 'pay'),
    linkedAccountId: routeId(row.recipient, 'acc'), amountMinor: amount(row.amount),
    currency: currency(row.currency), status: String(row.status ?? ''),
    settlementStatus: String(row.settlement_status ?? ''), settlementId: settlementId ?? null };
}

/** Only the test or live Razorpay credential determines where money goes. */
export class RazorpayAdapter implements PaymentProvider, PaymentTransferProvider {
  readonly key = 'RAZORPAY';
  constructor(private readonly credentials: { keyId: string; keySecret: string; webhookSecret: string },
    private readonly transport: typeof fetch = fetch) {
    if (!credentials.keyId || !credentials.keySecret || !credentials.webhookSecret)
      throw new Error('Razorpay credentials are incomplete');
    if (!credentials.keyId.startsWith('rzp_test_'))
      throw new Error('Only Razorpay test-mode credentials are permitted');
  }

  private async request(path: string, method: 'GET' | 'POST', body?: object): Promise<unknown> {
    const response = await this.transport(`https://api.razorpay.com/v1/${path}`, {
      method,
      headers: { Authorization: 'Basic ' + Buffer.from(
        this.credentials.keyId + ':' + this.credentials.keySecret).toString('base64'),
        ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10_000),
    });
    // Provider error bodies may contain customer data. Never echo them to callers or logs.
    if (!response.ok) throw new Error(`Payment provider request failed (${response.status})`);
    return response.json();
  }

  async createOrder(input: { amountMinor: number; currency: string; receipt: string }): Promise<ProviderOrder> {
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 ||
      input.currency !== 'INR' || !/^[A-Za-z0-9_-]{1,40}$/.test(input.receipt))
      throw new Error('Invalid Razorpay order input');
    const result = order(await this.request('orders', 'POST', {
      amount: input.amountMinor, currency: input.currency, receipt: input.receipt }));
    if (result.amountMinor !== input.amountMinor || result.currency !== input.currency)
      throw new Error('Payment provider order mismatch');
    return result;
  }

  async fetchOrder(orderId: string): Promise<ProviderOrder> {
    const requested = id(orderId, 'order');
    const result = order(await this.request(`orders/${requested}`, 'GET'));
    if (result.id !== requested) throw new Error('Payment provider order mismatch');
    return result;
  }

  async fetchPaymentsForOrder(orderId: string): Promise<ProviderPayment[]> {
    const requested = id(orderId, 'order');
    const payments: ProviderPayment[] = [];
    for (let page = 0; page < 10; page++) {
      const collection = object(await this.request(
        `orders/${requested}/payments?count=100&skip=${page * 100}`, 'GET'));
      if (!Array.isArray(collection.items) || collection.items.length > 100)
        throw new Error('Invalid order payment collection');
      for (const item of collection.items) {
        const entry = payment(item);
        if (entry.orderId !== requested) throw new Error('Order payment mismatch');
        payments.push(entry);
      }
      if (collection.items.length < 100) return payments;
    }
    throw new Error('Order payment search is incomplete');
  }

  async findOrdersByReceipt(receipt: string): Promise<ProviderOrder[]> {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(receipt))
      throw new Error('Invalid Razorpay receipt');
    const exact: ProviderOrder[] = [];
    for (let page = 0; page < 10; page++) {
      const collection = object(await this.request(
        `orders?receipt=${encodeURIComponent(receipt)}&count=100&skip=${page * 100}`, 'GET'));
      if (!Array.isArray(collection.items) || collection.items.length > 100)
        throw new Error('Invalid payment provider order collection');
      for (const item of collection.items) {
        const row = object(item);
        if (row.receipt === receipt) exact.push(order(row));
      }
      if (collection.items.length < 100) return exact;
    }
    throw new Error('Payment provider order search is incomplete');
  }

  async fetchPayment(paymentId: string): Promise<ProviderPayment> {
    const requested = id(paymentId, 'pay');
    const result = payment(await this.request(`payments/${requested}`, 'GET'));
    if (result.id !== requested) throw new Error('Payment provider payment mismatch');
    return result;
  }

  async capturePayment(input: { paymentId: string; amountMinor: number; currency: string }): Promise<ProviderPayment> {
    const paymentId = id(input.paymentId, 'pay');
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 || input.currency !== 'INR')
      throw new Error('Invalid Razorpay capture input');
    const result = payment(await this.request(`payments/${paymentId}/capture`, 'POST', {
      amount: input.amountMinor, currency: input.currency }));
    if (result.id !== paymentId || result.amountMinor !== input.amountMinor ||
      result.currency !== input.currency || result.status !== 'captured')
      throw new Error('Payment provider capture mismatch');
    return result;
  }

  async createRefund(input: { paymentId: string; amountMinor: number; receipt: string }): Promise<ProviderRefund> {
    const paymentId = id(input.paymentId, 'pay');
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 ||
      !/^[A-Za-z0-9_-]{1,40}$/.test(input.receipt)) throw new Error('Invalid Razorpay refund input');
    const result = refund(await this.request(`payments/${paymentId}/refund`, 'POST', {
      amount: input.amountMinor, receipt: input.receipt }));
    if (result.paymentId !== paymentId || result.amountMinor !== input.amountMinor)
      throw new Error('Payment provider refund mismatch');
    return result;
  }

  async fetchRefund(refundId: string): Promise<ProviderRefund> {
    const requested = id(refundId, 'rfnd');
    const result = refund(await this.request(`refunds/${requested}`, 'GET'));
    if (result.id !== requested) throw new Error('Payment provider refund mismatch');
    return result;
  }

  async createPaymentTransfer(input: { paymentId: string; linkedAccountId: string;
    amountMinor: number; currency: string }): Promise<ProviderTransfer> {
    const paymentId = id(input.paymentId, 'pay');
    const linkedAccountId = routeId(input.linkedAccountId, 'acc');
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 || input.currency !== 'INR')
      throw new Error('Invalid Route transfer input');
    const collection = object(await this.request(`payments/${paymentId}/transfers`, 'POST', {
      transfers: [{ account: linkedAccountId, amount: input.amountMinor,
        currency: input.currency, on_hold: true }],
    }));
    if (!Array.isArray(collection.items) || collection.items.length !== 1)
      throw new Error('Invalid Route transfer response');
    const result = transfer(collection.items[0]);
    if (result.sourcePaymentId !== paymentId || result.linkedAccountId !== linkedAccountId ||
      result.amountMinor !== input.amountMinor || result.currency !== input.currency)
      throw new Error('Route transfer mismatch');
    return result;
  }

  async fetchTransfer(transferId: string): Promise<ProviderTransfer> {
    const verifiedId = routeId(transferId, 'trf');
    const result = transfer(await this.request(`transfers/${verifiedId}`, 'GET'));
    if (result.id !== verifiedId) throw new Error('Route transfer mismatch');
    return result;
  }

  async reverseTransfer(input: { transferId: string; amountMinor: number }): Promise<ProviderTransferReversal> {
    const transferId = routeId(input.transferId, 'trf');
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0)
      throw new Error('Invalid Route reversal input');
    const row = object(await this.request(`transfers/${transferId}/reversals`, 'POST', {
      amount: input.amountMinor }));
    const result = { id: routeId(row.id, 'rvrsl'), transferId: routeId(row.transfer_id, 'trf'),
      amountMinor: amount(row.amount), currency: currency(row.currency) };
    if (result.transferId !== transferId || result.amountMinor !== input.amountMinor ||
      result.currency !== 'INR') throw new Error('Route reversal mismatch');
    return result;
  }

  verifyCheckout(input: { orderId: string; paymentId: string; signature: string }): boolean {
    const expected = createHmac('sha256', this.credentials.keySecret)
      .update(input.orderId + '|' + input.paymentId).digest('hex');
    return safeEqual(expected, input.signature);
  }

  verifyWebhook(rawBody: Buffer, signature: string): boolean {
    const expected = createHmac('sha256', this.credentials.webhookSecret)
      .update(rawBody).digest('hex');
    return safeEqual(expected, signature);
  }
}
