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

export interface ProviderTransfer {
  id: string;
  sourcePaymentId: string;
  linkedAccountId: string;
  amountMinor: number;
  currency: string;
  status: string;
  settlementStatus: string;
  settlementId: string | null;
}

export interface ProviderTransferReversal {
  id: string;
  transferId: string;
  amountMinor: number;
  currency: string;
}

/** Payment-linked Route transfers only. Wallet-funded transfers need a separate approved funding path. */
export interface PaymentTransferProvider {
  createPaymentTransfer(input: { paymentId: string; linkedAccountId: string;
    amountMinor: number; currency: string }): Promise<ProviderTransfer>;
  fetchTransfer(transferId: string): Promise<ProviderTransfer>;
  reverseTransfer(input: { transferId: string; amountMinor: number }): Promise<ProviderTransferReversal>;
}

export interface PaymentProvider {
  readonly key: string;
  createOrder(input: { amountMinor: number; currency: string; receipt: string }): Promise<ProviderOrder>;
  findOrdersByReceipt(receipt: string): Promise<ProviderOrder[]>;
  fetchOrder(orderId: string): Promise<ProviderOrder>;
  fetchPaymentsForOrder(orderId: string): Promise<ProviderPayment[]>;
  fetchPayment(paymentId: string): Promise<ProviderPayment>;
  capturePayment(input: { paymentId: string; amountMinor: number; currency: string }): Promise<ProviderPayment>;
  createRefund(input: { paymentId: string; amountMinor: number; receipt: string }): Promise<ProviderRefund>;
  fetchRefund(refundId: string): Promise<ProviderRefund>;
  verifyCheckout(input: { orderId: string; paymentId: string; signature: string }): boolean;
  verifyWebhook(rawBody: Buffer, signature: string): boolean;
}
