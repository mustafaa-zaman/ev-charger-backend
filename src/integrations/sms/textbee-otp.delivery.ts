import { Logger } from '@nestjs/common';
import { ApiException } from '../../common/api-exception.js';
import { UnknownOtpDeliveryError, type OtpDelivery } from '../../modules/auth/otp-delivery.js';

const ENDPOINT = 'https://api.textbee.dev/api/v1/gateway/send-sms';

export class TextBeeOtpDelivery implements OtpDelivery {
  private readonly logger = new Logger(TextBeeOtpDelivery.name);

  constructor(private readonly apiKey?: string, private readonly deviceId?: string,
    private readonly timeoutMs = 10_000, private readonly sendRequest: typeof fetch = fetch) {}

  async send(input: Parameters<OtpDelivery['send']>[0]): Promise<void> {
    if (input.channel !== 'SMS') throw new ApiException('OTP_DELIVERY_UNAVAILABLE',
      'SMS delivery is unavailable', 503);
    if (!this.apiKey || !this.deviceId) throw new ApiException('SMS_OTP_UNAVAILABLE',
      'SMS OTP is not configured', 503);
    let response: Response;
    try {
      response = await this.sendRequest(ENDPOINT, {
        method: 'POST', signal: AbortSignal.timeout(this.timeoutMs),
        headers: { 'Content-Type': 'application/json', 'x-api-key': this.apiKey },
        body: JSON.stringify({ deviceId: this.deviceId, recipients: [input.destination],
          message: `Your EV Charger verification code is ${input.code}. It expires in 5 minutes. Do not share this code.` }),
      });
    } catch {
      // The gateway may have accepted a request before the connection failed.
      throw new UnknownOtpDeliveryError('SMS delivery outcome is unknown');
    }
    if (response.status === 429) throw new ApiException('SMS_PROVIDER_QUOTA_EXHAUSTED',
      'SMS delivery is temporarily unavailable', 503);
    if (response.status === 401 || response.status === 403)
      throw new ApiException('SMS_PROVIDER_AUTH_FAILED', 'SMS delivery is unavailable', 503);
    if (response.status >= 500 || response.status === 408)
      throw new UnknownOtpDeliveryError('SMS delivery outcome is unknown');
    if (response.status !== 200) throw new ApiException('SMS_DELIVERY_UNAVAILABLE',
      'SMS delivery is unavailable', 503);
    let payload: unknown;
    try { payload = await response.json(); }
    catch { throw new UnknownOtpDeliveryError('SMS delivery outcome is unknown'); }
    const data = payload && typeof payload === 'object' && 'data' in payload ? payload.data : null;
    if (!data || typeof data !== 'object' || !('success' in data))
      throw new UnknownOtpDeliveryError('SMS delivery outcome is unknown');
    if (data.success !== true) throw new ApiException('SMS_DELIVERY_UNAVAILABLE',
      'SMS delivery is unavailable', 503);
    const batchId = 'smsBatchId' in data ? data.smsBatchId : undefined;
    const recipientCount = 'recipientCount' in data ? data.recipientCount : undefined;
    if (typeof batchId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(batchId) ||
        recipientCount !== 1) throw new UnknownOtpDeliveryError('SMS delivery outcome is unknown');
    this.logger.log({ message: 'SMS gateway accepted OTP request',
      challengeId: input.challengeId, providerBatchId: batchId });
  }
}
