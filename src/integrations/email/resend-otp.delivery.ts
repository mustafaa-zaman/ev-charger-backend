import { ApiException } from '../../common/api-exception.js';
import type { OtpDelivery } from '../../modules/auth/otp-delivery.js';

export class ResendOtpDelivery implements OtpDelivery {
  constructor(private readonly apiKey: string, private readonly domain: string,
    private readonly sendRequest: typeof fetch = fetch) {}

  async send(input: Parameters<OtpDelivery['send']>[0]): Promise<void> {
    if (input.channel !== 'EMAIL') throw new ApiException('SMS_OTP_UNAVAILABLE', 'SMS OTP is unavailable', 503);
    const html = `<!doctype html><html><body style="margin:0;padding:32px;background:#f4f7fb;font-family:Arial,sans-serif;color:#172033"><main style="max-width:520px;margin:auto;padding:32px;background:#fff;border-radius:12px"><h1 style="font-size:24px">EV Charger sign-in code</h1><p>Enter this code to sign in:</p><p style="font-size:36px;font-weight:bold;letter-spacing:8px">${input.code}</p><p>This code expires in 5 minutes and can be used once.</p><p style="color:#657184">If you did not request it, you can ignore this email. Never share this code.</p></main></body></html>`;
    try {
      const response = await this.sendRequest('https://api.resend.com/emails', {
        method: 'POST', signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: `no-reply@${this.domain}`, to: [input.destination],
          subject: 'Your EV Charger sign-in code', html }),
      });
      if (response.ok) return;
    } catch { /* Never surface provider or network details to clients. */ }
    throw new ApiException('OTP_DELIVERY_UNAVAILABLE', 'Email OTP delivery is unavailable', 503);
  }
}
