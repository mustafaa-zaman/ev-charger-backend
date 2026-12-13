/** Provider API amounts are integer minor units; domain amounts stay decimal. */
export interface ProviderOrder {
  id: string;
  amountMinor: number;
  currency: string;
  status: string;
}

export interface ProviderPayment {
  id: string;
  orderId: string;
  amountMinor: number;
  currency: string;
  status: 'created' | 'authorized' | 'captured' | 'failed' | 'refunded' | 'other';
}

export interface ProviderRefund {
  id: string;
  paymentId: string;
  amountMinor: number;
  currency: string;
  status: string;
}

export interface PaymentProvider {
  readonly key: string;
  createOrder(input: { amountMinor: number; currency: string; receipt: string }): Promise<ProviderOrder>;
  fetchOrder(orderId: string): Promise<ProviderOrder>;
  fetchPayment(paymentId: string): Promise<ProviderPayment>;
  capturePayment(input: { paymentId: string; amountMinor: number; currency: string }): Promise<ProviderPayment>;
  createRefund(input: { paymentId: string; amountMinor: number; receipt: string }): Promise<ProviderRefund>;
  fetchRefund(refundId: string): Promise<ProviderRefund>;
  verifyCheckout(input: { orderId: string; paymentId: string; signature: string }): boolean;
  verifyWebhook(rawBody: Buffer, signature: string): boolean;
}
