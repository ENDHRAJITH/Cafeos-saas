#!/usr/bin/env node
/**
 * Small load test with no dependencies (Node 20+).
 *
 *   node scripts/load-test.mjs --url http://localhost:3000/order/demo/<qr-token> --concurrency 20 --duration 30
 *
 * Repeat --url to spread load over several pages. Only GET requests: it never
 * places orders or payments. Point it at a staging deployment, never at a
 * live business without telling them.
 */
const args = process.argv.slice(2);
const urls = [];
let concurrency = 10, duration = 20, timeoutMs = 15_000;
for (let i = 0; i < args.length; i++) {
  const a = args[i], v = args[i + 1];
  if (a === "--url") { urls.push(v); i++; }
  else if (a === "--concurrency") { concurrency = Number(v); i++; }
  else if (a === "--duration") { duration = Number(v); i++; }
  else if (a === "--timeout") { timeoutMs = Number(v); i++; }
}
if (!urls.length || !(concurrency > 0) || !(duration > 0)) {
  console.error("usage: node scripts/load-test.mjs --url <url> [--url <url>] [--concurrency 10] [--duration 20]");
  process.exit(2);
}

const latencies = [];
const statuses = new Map();
let errors = 0, bytes = 0, n = 0;
const end = Date.now() + duration * 1000;

async function worker() {
  while (Date.now() < end) {
    const url = urls[n++ % urls.length];
    const t0 = performance.now();
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { "user-agent": "cafeos-load-test" } });
      const body = await res.arrayBuffer();
      bytes += body.byteLength;
      statuses.set(res.status, (statuses.get(res.status) ?? 0) + 1);
    } catch {
      errors++;
    }
    latencies.push(performance.now() - t0);
  }
}

const started = performance.now();
await Promise.all(Array.from({ length: concurrency }, worker));
const secs = (performance.now() - started) / 1000;
latencies.sort((a, b) => a - b);
const pct = (p) => latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))].toFixed(0) : "-";
console.log(JSON.stringify({
  urls, concurrency, duration_s: Number(secs.toFixed(1)),
  requests: latencies.length, rps: Number((latencies.length / secs).toFixed(1)),
  latency_ms: { p50: Number(pct(50)), p90: Number(pct(90)), p99: Number(pct(99)), max: Number(latencies.at(-1)?.toFixed(0) ?? 0) },
  statuses: Object.fromEntries(statuses), errors, mb: Number((bytes / 1e6).toFixed(1)),
}, null, 2));
const ok = [...statuses.entries()].filter(([s]) => s < 400).reduce((a, [, c]) => a + c, 0);
process.exit(errors || ok < latencies.length ? 1 : 0);
