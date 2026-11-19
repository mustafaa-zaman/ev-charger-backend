export type OtpChannel = 'EMAIL' | 'SMS';

export interface OtpDelivery {
  send(input: {
    channel: OtpChannel;
    destination: string;
    code: string;
    expiresAt: Date;
  }): Promise<void>;
}
