import { ApiException } from '../../common/api-exception.js';
import type { OtpDelivery } from './otp-delivery.js';

export class ChannelOtpDelivery implements OtpDelivery {
  constructor(private readonly email: OtpDelivery, private readonly sms?: OtpDelivery) {}

  async send(input: Parameters<OtpDelivery['send']>[0]): Promise<void> {
    if (input.channel === 'EMAIL') return this.email.send(input);
    if (!this.sms) throw new ApiException('SMS_OTP_UNAVAILABLE', 'SMS OTP is unavailable', 503);
    return this.sms.send(input);
  }
}
