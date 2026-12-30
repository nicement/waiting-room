import 'dotenv/config';

const isProduction = process.env.NODE_ENV === 'production';

export const config = {
  /** Server */
  PORT: Number(process.env.PORT) || 3000,
  NODE_ENV: process.env.NODE_ENV || 'development',
  DESTINATION_URL: process.env.DESTINATION_URL || 'https://naver.com',
  IS_PRODUCTION: isProduction,

  /** Redis */
  REDIS_URL: process.env.REDIS_URL || 'redis://localhost:6379',

  /** Queue */
  MAX_CAPACITY: Number(process.env.MAX_CAPACITY) || 10_000,
  SEAT_TTL_SECONDS: Number(process.env.SEAT_TTL_SECONDS) || 300,

  /** JWT */
  JWT_SECRET: process.env.JWT_SECRET || 'secret',

  /** Rate Limiting */
  RATE_LIMIT_MAX: Number(process.env.RATE_LIMIT_MAX) || 100,
  RATE_LIMIT_WINDOW: process.env.RATE_LIMIT_WINDOW || '1 minute',

  /** Scheduler */
  ADMISSION_INTERVAL_MS: Number(process.env.ADMISSION_INTERVAL_MS) || 1_000,

  /** Ticket */
  TICKET_TTL_SECONDS: Number(process.env.TICKET_TTL_SECONDS) || 60,
} as const;

if (isProduction && config.JWT_SECRET === 'secret') {
  throw new Error('JWT_SECRET must be set in production.');
}
