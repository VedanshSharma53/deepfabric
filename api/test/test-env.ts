/**
 * Runs before every test file. Points the app at the TEST database and pins "today",
 * so results are the same on every machine and every day.
 * The test URL is the dev URL from .env with the database name swapped, so no second
 * password needs to be written anywhere. (In CI, set TEST_DATABASE_URL instead.)
 */
import { config } from 'dotenv';
import { resolve } from 'path';

config({ path: resolve(__dirname, '../.env') });

export function testDatabaseUrl(): string {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  const dev = process.env.DATABASE_URL;
  if (!dev) throw new Error('DATABASE_URL is not set (api/.env)');
  const url = new URL(dev);
  url.pathname = '/control_tower_test';
  return url.toString();
}

process.env.DATABASE_URL = testDatabaseUrl();
process.env.PLANNING_TODAY = '2026-12-08';
// Tests never call a paid API: the AI features run on the rules fallback.
process.env.AI_PROVIDER = 'fallback';
// The ETag also changes every cache window (60 s by default). Tests compare ETags a few
// milliseconds apart; a long window keeps a boundary from landing between them.
process.env.READ_CACHE_TTL_MS = '3600000';
