/**
 * Once per test run: bring the test database up to the latest migration (same command production
 * uses). It never drops data; each test empties the tables itself (helpers.freshWorld).
 */
import { execSync } from 'child_process';
import { resolve } from 'path';
import { testDatabaseUrl } from './test-env';

export default function globalSetup() {
  execSync('npx prisma migrate deploy', {
    cwd: resolve(__dirname, '..'),
    env: { ...process.env, DATABASE_URL: testDatabaseUrl() },
    stdio: 'ignore',
  });
}
