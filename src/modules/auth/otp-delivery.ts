export type OtpChannel = 'EMAIL' | 'SMS';

export interface OtpDelivery {
  send(input: {
    channel: OtpChannel;
    destination: string;
    code: string;
    expiresAt: Date;
    challengeId?: string;
  }): Promise<void>;
}

// A timed-out send may already be queued by the gateway. Keep its challenge
// and cooldown rather than immediately issuing another SMS.
export class UnknownOtpDeliveryError extends Error {}
