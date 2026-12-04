// k6 load test: the prioritization API (GET /api/queue) plus /api/health and /api/intelligence.
// Ramps 10 -> 50 virtual users over ~90 s. SMOKE=1 runs 5 VUs for 10 s (script check only).
// Writes results/summary.json (compact, read by the Health page) and results/REPORT.md.
import http from 'k6/http'
import { check, sleep } from 'k6'

const BASE = __ENV.BASE_URL || 'http://host.docker.internal:8080'
const OUT = __ENV.RESULTS_DIR || '/loadtest/results'
const SMOKE = !!__ENV.SMOKE

export const options = {
  scenarios: {
    ramp: SMOKE
      ? { executor: 'constant-vus', vus: 5, duration: '10s' }
      : { executor: 'ramping-vus', startVUs: 10, gracefulRampDown: '5s', stages: [
          { duration: '15s', target: 10 }, { duration: '20s', target: 25 }, { duration: '25s', target: 50 }, { duration: '25s', target: 50 }, { duration: '5s', target: 0 },
        ] },
  },
  thresholds: {
    http_req_duration: ['p(95)<300'],
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'], // a 200 with a wrong body (e.g. an empty queue) is a failure too
    'http_req_duration{endpoint:queue}': ['p(95)<300'],
    'http_req_duration{endpoint:health}': ['p(95)<300'],
    'http_req_duration{endpoint:intelligence}': ['p(95)<300'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'],
}

const ENDPOINTS = [
  ['queue', '/api/queue', (b) => Array.isArray(b.items) && b.items.length > 0],
  ['health', '/api/health', (b) => b.status === 'ok' || b.status === 'degraded'],
  ['intelligence', '/api/intelligence', (b) => !!b.roles],
]

export default function () {
  for (const [name, path, ok] of ENDPOINTS) {
    const r = http.get(`${BASE}${path}`, { tags: { endpoint: name } })
    check(r, { [`${name} 200`]: (x) => x.status === 200, [`${name} body`]: (x) => { try { return ok(x.json()) } catch (e) { return false } } })
  }
  sleep(0.2)
}

const ms = (v) => (v === undefined ? null : Math.round(v * 10) / 10)

export function handleSummary(data) {
  const m = data.metrics
  const d = m.http_req_duration.values
  const per = {}
  for (const [name] of ENDPOINTS) {
    const e = m[`http_req_duration{endpoint:${name}}`]
    if (e) per[name] = { p50: ms(e.values.med), p95: ms(e.values['p(95)']), p99: ms(e.values['p(99)']) }
  }
  const s = {
    tool: 'grafana/k6',
    finished_at: new Date().toISOString(),
    base_url: BASE,
    smoke: SMOKE,
    method: SMOKE ? '5 VUs, 10 s (script smoke check)' : 'ramping VUs 10 -> 25 -> 50, 90 s; each iteration GETs /api/queue, /api/health, /api/intelligence, then sleeps 200 ms',
    duration_s: Math.round(data.state.testRunDurationMs / 100) / 10,
    vus_max: m.vus_max.values.max,
    requests: m.http_reqs.values.count,
    rps: Math.round(m.http_reqs.values.rate * 10) / 10,
    error_rate: Math.round(m.http_req_failed.values.rate * 10000) / 10000,
    checks_pass_rate: m.checks ? Math.round(m.checks.values.rate * 10000) / 10000 : null,
    latency_ms: { avg: ms(d.avg), p50: ms(d.med), p90: ms(d['p(90)']), p95: ms(d['p(95)']), p99: ms(d['p(99)']), max: ms(d.max) },
    per_endpoint: per,
    thresholds: Object.entries(m).flatMap(([k, v]) => Object.entries(v.thresholds || {}).map(([t, r]) => ({ metric: k, rule: t, passed: r.ok }))),
  }
  s.passed = s.thresholds.every((t) => t.passed)
  const L = s.latency_ms
  const md = `# Load test report

Tool: ${s.tool} | Target: ${s.base_url} | Finished: ${s.finished_at}${SMOKE ? ' | SMOKE RUN (not a result)' : ''}

**Method.** ${s.method}.

| Measure | Value |
|---|---|
| Peak concurrency | ${s.vus_max} virtual users |
| Duration | ${s.duration_s} s |
| Requests | ${s.requests} (${s.rps} req/s) |
| Error rate (non-2xx or failed) | ${(s.error_rate * 100).toFixed(2)} % |
| Latency p50 / p90 / p95 / p99 | ${L.p50} / ${L.p90} / ${L.p95} / ${L.p99} ms (max ${L.max} ms) |

| Endpoint | p50 ms | p95 ms | p99 ms |
|---|---|---|---|
${Object.entries(per).map(([k, v]) => `| ${k} | ${v.p50} | ${v.p95} | ${v.p99} |`).join('\n')}

| Threshold | Result |
|---|---|
${s.thresholds.map((t) => `| ${t.metric}: ${t.rule} | ${t.passed ? 'pass' : 'FAIL'} |`).join('\n')}
`
  return { [`${OUT}/summary.json`]: JSON.stringify(s, null, 2), [`${OUT}/REPORT.md`]: md, stdout: md }
}
