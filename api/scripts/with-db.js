// Runs a command against a separate database on the same MySQL server, so the evaluation
// never touches the demo data. The URL comes from DATABASE_URL in .env with only the
// database name swapped (no second password written anywhere).
//   node scripts/with-db.js control_tower_eval npx prisma migrate deploy
const { config } = require('dotenv');
const { spawnSync } = require('child_process');
const path = require('path');

config({ path: path.resolve(__dirname, '../.env') });
const [dbName, ...cmd] = process.argv.slice(2);
if (!dbName || cmd.length === 0) {
  console.error('usage: node scripts/with-db.js <database> <command...>');
  process.exit(2);
}
const url = new URL(process.env.DATABASE_URL);
url.pathname = `/${dbName}`;
const r = spawnSync(cmd.join(' '), {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, DATABASE_URL: url.toString() },
});
process.exit(r.status ?? 1);
