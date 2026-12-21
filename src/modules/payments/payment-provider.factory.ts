import { env } from '../../config/env.js';
import type { PaymentProvider } from './payment-provider.js';
import { RazorpayAdapter } from './razorpay.adapter.js';

export function configuredPaymentProvider(): PaymentProvider | null {
  if (!env.RAZORPAY_KEY_ID) return null;
  return new RazorpayAdapter(
    env.RAZORPAY_KEY_ID, env.RAZORPAY_KEY_SECRET!, env.RAZORPAY_WEBHOOK_SECRET!);
}
