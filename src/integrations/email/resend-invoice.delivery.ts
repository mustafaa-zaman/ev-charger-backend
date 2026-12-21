export type InvoiceEmailRequest = {
  from: string;
  to: [string];
  subject: string;
  html: string;
  text: string;
  attachments: [{ filename: string; content: string; content_type: 'application/pdf' }];
};

export type InvoiceEmailResult =
  | { kind: 'SENT'; providerId: string }
  | { kind: 'RETRY'; code: string; uncertain: boolean; retryAfterMs?: number }
  | { kind: 'DEAD'; code: string; uncertain: boolean };

function retryAfterMs(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  const delay = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000
    : Date.parse(value) - Date.now();
  return Number.isFinite(delay) && delay >= 0 && delay <= 8.64e15 - Date.now()
    ? delay : undefined;
}

/** The exact serialized body is persisted before the first network attempt. */
export class ResendInvoiceDelivery {
  constructor(private readonly apiKey: string, private readonly sendRequest: typeof fetch = fetch) {}

  async send(body: string, idempotencyKey: string): Promise<InvoiceEmailResult> {
    try {
      const response = await this.sendRequest('https://api.resend.com/emails', {
        method: 'POST', signal: AbortSignal.timeout(15_000),
        headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey },
        body,
      });
      if (response.ok) {
        const result: unknown = await response.json().catch(() => null);
        const id = result && typeof result === 'object' && 'id' in result ? result.id : null;
        return typeof id === 'string' && id ? { kind: 'SENT', providerId: id }
          : { kind: 'RETRY', code: 'SUCCESS_ID_MISSING', uncertain: true };
      }
      if (response.status === 409) {
        const result: unknown = await response.json().catch(() => null);
        const name = result && typeof result === 'object' && 'name' in result ? result.name : null;
        return name === 'concurrent_idempotent_requests'
          ? { kind: 'RETRY', code: 'CONCURRENT_IDEMPOTENT_REQUEST', uncertain: true }
          : { kind: 'DEAD', code: 'IDEMPOTENCY_CONFLICT', uncertain: true };
      }
      if (response.status === 429) return { kind: 'RETRY', code: 'HTTP_429',
        uncertain: false, retryAfterMs: retryAfterMs(response.headers.get('retry-after')) };
      if (response.status === 401 || response.status === 403)
        return { kind: 'RETRY', code: `CONFIG_HTTP_${response.status}`, uncertain: false };
      if (response.status >= 500)
        return { kind: 'RETRY', code: `HTTP_${response.status}`, uncertain: true };
      return { kind: 'DEAD', code: `HTTP_${response.status}`, uncertain: false };
    } catch {
      // A timeout can occur after Resend accepts the request. Retry only inside its
      // 24-hour idempotency window, using the same key and byte-identical body.
      return { kind: 'RETRY', code: 'NETWORK_OUTCOME_UNKNOWN', uncertain: true };
    }
  }
}
