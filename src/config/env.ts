import { isIP } from 'node:net';
import { z } from 'zod';

export function parseTrustedProxyCidrs(raw: string): string[] {
  if (!raw.trim()) return [];
  return raw.split(',').map((value) => {
    const entry = value.trim();
    const parts = entry.split('/');
    const family = isIP(parts[0] ?? '');
    if (!entry || !family || parts.length > 2 ||
      (parts.length === 2 && (!/^(?:0|[1-9]\d*)$/.test(parts[1] ?? '') ||
        Number(parts[1]) > (family === 4 ? 32 : 128))) ||
      (family === 4 && (entry === '0.0.0.0' || entry === '0.0.0.0/0')) ||
      (family === 6 && (entry === '::' || entry === '::/0'))) {
      throw new Error('Invalid trusted proxy IP or CIDR');
    }
    return entry;
  });
}

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z.url().startsWith('postgresql://').optional(),
    DATABASE_POOL_MAX: z.coerce.number().int().min(10).max(40).default(10),
    OCPP_MAX_CONCURRENT_CHARGERS: z.coerce.number().int().min(2).max(32).default(5),
    OCPP_COMMAND_WORKER_ENABLED: z.enum(['true', 'false']).default('false'),
    AUTH_SIGNING_KEY_BASE64: z.string().optional(),
    OTP_HASH_KEY_BASE64: z.string().optional(),
    RESEND_API_KEY: z.string().optional(),
    INVOICE_EMAIL_WORKER_ENABLED: z.enum(['true', 'false']).default('false'),
    RESEND_FROM_EMAIL: z.preprocess((value) => value === '' ? undefined : value, z.email().optional()),
    RESEND_VERIFIED_DOMAIN: z.preprocess((value) => value === '' ? undefined : value,
      z.string().regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i).optional()),
    SMS_OTP_ENABLED: z.enum(['true', 'false']).default('false'),
    SMS_PROVIDER: z.enum(['textbee']).default('textbee'),
    TEXTBEE_API_KEY: z.string().optional(),
    TEXTBEE_DEVICE_ID: z.string().optional(),
    TEXTBEE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(10000),
    SMS_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().min(30).max(300).default(60),
    SMS_DAILY_REQUEST_LIMIT: z.coerce.number().int().min(0).max(1000000).default(50),
    SMS_MONTHLY_REQUEST_LIMIT: z.coerce.number().int().min(1).max(10000000).default(300),
    GOOGLE_CLIENT_IDS: z.string().default(''),
    CORS_ORIGINS: z.string().default(''),
    TRUSTED_PROXY_CIDRS: z.string().default(''),
    SWAGGER_ENABLED: z.enum(['true', 'false']).optional(),
    TLS_CERT_PATH: z.string().min(1).optional(),
    TLS_KEY_PATH: z.string().min(1).optional(),
    OCPP_PUBLIC_WSS_BASE_URL: z.string().url().startsWith('wss://').optional(),
    RAZORPAY_KEY_ID: z.string().optional(),
    RAZORPAY_KEY_SECRET: z.string().optional(),
    RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  })
  .superRefine((value, context) => {
    try {
      parseTrustedProxyCidrs(value.TRUSTED_PROXY_CIDRS);
    } catch {
      context.addIssue({ code: 'custom', path: ['TRUSTED_PROXY_CIDRS'],
        message: 'List only valid proxy IPs or CIDRs' });
    }
    if (value.NODE_ENV === 'production' && !value.DATABASE_URL) {
      context.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL is required in production',
      });
    }
    if (Boolean(value.TLS_CERT_PATH) !== Boolean(value.TLS_KEY_PATH)) {
      context.addIssue({ code: 'custom', path: ['TLS_CERT_PATH'],
        message: 'TLS_CERT_PATH and TLS_KEY_PATH must be configured together' });
    }
    if (value.NODE_ENV === 'production' && !value.OCPP_PUBLIC_WSS_BASE_URL) {
      context.addIssue({code:'custom',path:['OCPP_PUBLIC_WSS_BASE_URL'],
        message:'Public OCPP WSS endpoint is required in production'});
    }
    const configured = [value.RAZORPAY_KEY_ID, value.RAZORPAY_KEY_SECRET,
      value.RAZORPAY_WEBHOOK_SECRET].filter(Boolean).length;
    if (configured !== 0 && configured !== 3)
      context.addIssue({ code: 'custom', path: ['RAZORPAY_KEY_ID'],
        message: 'All three Razorpay credentials must be configured together' });
    if (value.RAZORPAY_KEY_ID && !/^rzp_(?:test|live)_[A-Za-z0-9]+$/.test(value.RAZORPAY_KEY_ID))
      context.addIssue({ code: 'custom', path: ['RAZORPAY_KEY_ID'],
        message: 'Razorpay key must identify test or live mode' });
    if (value.NODE_ENV === 'production' && value.RAZORPAY_KEY_ID?.startsWith('rzp_test_'))
      context.addIssue({ code: 'custom', path: ['RAZORPAY_KEY_ID'],
        message: 'Razorpay test credentials cannot fund production wallets' });
  });

const result = schema.safeParse(process.env);
if (!result.success) {
  throw new Error(`Invalid environment: ${z.prettifyError(result.error)}`);
}

export const env = {
  ...result.data,
  corsOrigins: result.data.CORS_ORIGINS.split(',').map((value) => value.trim()).filter(Boolean),
  swaggerEnabled:
    result.data.SWAGGER_ENABLED === 'true' ||
    (result.data.SWAGGER_ENABLED === undefined && result.data.NODE_ENV !== 'production'),
  googleClientIds: result.data.GOOGLE_CLIENT_IDS.split(',').map((value) => value.trim()).filter(Boolean),
  trustedProxyCidrs: parseTrustedProxyCidrs(result.data.TRUSTED_PROXY_CIDRS),
};
