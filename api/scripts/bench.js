// Load test for the main read endpoints. Run with the API up: npm run bench
// Prints requests/second and latency for each endpoint, so caching changes can be measured.
const autocannon = require('autocannon');

const base = process.env.BENCH_URL ?? 'http://127.0.0.1:3000/api/v1';
const seconds = Number(process.env.BENCH_SECONDS ?? 10);

async function main() {
  const users = await (await fetch(`${base}/users`)).json();
  const userId = String(users[0].id);
  const headers = { 'x-user-id': userId };
  const orders = await (await fetch(`${base}/orders?pageSize=20`, { headers })).json();
  const orderId = orders.items[0].id;

  const targets = [
    `/orders?pageSize=20&sort=risk`,
    `/orders/${orderId}`,
    `/exceptions`,
    `/inventory`,
  ];
  const rows = [];
  for (const path of targets) {
    const r = await autocannon({ url: base + path, headers, connections: 10, duration: seconds });
    rows.push({
      endpoint: 'GET ' + path,
      'req/s': Math.round(r.requests.average),
      'p50 ms': r.latency.p50,
      'p99 ms': r.latency.p99,
      errors: r.errors + r.non2xx,
    });
  }
  console.table(rows);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
