import { z } from 'zod';

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z.url().startsWith('postgresql://').optional(),
    AUTH_SIGNING_KEY_BASE64: z.string().optional(),
    OTP_HASH_KEY_BASE64: z.string().optional(),
    GOOGLE_CLIENT_IDS: z.string().default(''),
    APPLE_CLIENT_IDS: z.string().default(''),
    CORS_ORIGINS: z.string().default(''),
    SWAGGER_ENABLED: z.enum(['true', 'false']).optional(),
  })
  .superRefine((value, context) => {
    if (value.NODE_ENV === 'production' && !value.DATABASE_URL) {
      context.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL is required in production',
      });
    }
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
  appleClientIds: result.data.APPLE_CLIENT_IDS.split(',').map((value) => value.trim()).filter(Boolean),
};
