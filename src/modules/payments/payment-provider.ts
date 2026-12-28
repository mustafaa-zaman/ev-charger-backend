import type { Prisma } from '../../generated/prisma/client.js';

export interface ProviderOrder { id: string; amountMinor: number; currency: string; receipt: string; status: string }
export interface ProviderPayment { id: string; orderId: string; amountMinor: number; currency: string;
  status: 'PENDING' | 'AUTHORIZED' | 'CAPTURED' | 'FAILED' | 'REFUNDED_CAPTURED' }
export interface ProviderOrderState { order: ProviderOrder; payments: ProviderPayment[] }
export interface ProviderRefund { id: string; paymentId: string; amountMinor: number; currency: string;
  status: 'PROCESSING' | 'SUCCEEDED' | 'FAILED' }
export interface ProviderWebhookEvent { event: string; kind: 'payment' | 'refund' | 'ignored'; providerId?: string }

export class ProviderOrderError extends Error {
  constructor(readonly definitive: boolean) { super('Payment provider order request failed'); }
}

export class ProviderTemporaryError extends Error {
  constructor() { super('Payment provider temporarily unavailable'); }
}

export interface PaymentProvider {
  readonly key: string;
  readonly checkoutKey: string;
  readonly mode?: string;
  readonly currency: string;
  supportsCurrency(currency: string): boolean;
  toMinor(amount: Prisma.Decimal): number;
  fromMinor(amountMinor: number): Prisma.Decimal;
  parseWebhook(payload: Record<string, unknown>): ProviderWebhookEvent;
  createOrder(input: { amountMinor: number; currency: string; receipt: string }): Promise<ProviderOrder>;
  findOrdersByReceipt(receipt: string): Promise<ProviderOrder[]>;
  fetchPayment(id: string): Promise<ProviderPayment>;
  fetchOrderState(id: string): Promise<ProviderOrderState>;
  capturePayment(id: string, amountMinor: number, currency: string): Promise<ProviderPayment>;
  fetchRefund(id: string): Promise<ProviderRefund>;
  verifyCheckout(orderId: string, paymentId: string, signature: string): boolean;
  verifyWebhook(raw: Buffer, signature: string): boolean;
}
