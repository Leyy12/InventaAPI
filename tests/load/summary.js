// Shared end-of-test summary for the k6 scripts: the numbers recorded in
// docs/TEST-RESULTS.txt (users, duration, requests, requests/s, avg/median/p90/p95/
// p99, error rate, checks) plus the same per endpoint, saved as JSON and text.
//   export function handleSummary(data) { return summaryFiles(data, 'endpoints-load'); }
const ms = v => v === undefined ? '-' : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v.toFixed(2)} ms`;
const pct = v => `${(100 * (v || 0)).toFixed(2)}%`;
// k6's JavaScript engine has no toLocaleString with a locale.
const num = v => String(Math.round(v || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

export function summaryText(data, title) {
  const m = data.metrics;
  const d = m.http_req_duration?.values || {};
  const reqs = m.http_reqs?.values || {};
  const failed = m.http_req_failed?.values || {};
  const checks = m.checks?.values || {};
  const seconds = (data.state?.testRunDurationMs || 0) / 1000;
  const thresholds = Object.entries(m).filter(([name]) => !name.startsWith('http_req_duration{name:'))
    .flatMap(([name, metric]) => Object.entries(metric.thresholds || {})
    .map(([rule, result]) => `${result.ok ? 'PASS' : 'FAIL'}  ${name} ${rule}`));
  const passed = thresholds.every(line => line.startsWith('PASS'));
  const lines = [
    `${title}${thresholds.length ? `   Result: ${passed ? 'PASSED' : 'FAILED'}` : ''}`,
    '-'.repeat(80),
    `  Target            : ${__ENV.BASE_URL || 'http://localhost:5000'}`,
    `  Peak users (VUs)  : ${num(m.vus_max?.values?.max)}     Duration: ${seconds.toFixed(0)} s`,
    `  Requests          : ${num(reqs.count)}  (${(reqs.rate || 0).toFixed(2)} requests/second)`,
    `  Failed requests   : ${num((failed.rate || 0) * (reqs.count || 0))} (${pct(failed.rate)})`,
    `  Checks passed     : ${num(checks.passes)} / ${num((checks.passes || 0) + (checks.fails || 0))} (${pct(checks.rate)})`,
    `  Average           : ${ms(d.avg)}      Median : ${ms(d.med)}`,
    `  p90               : ${ms(d['p(90)'])}      p95    : ${ms(d['p(95)'])}`,
    `  p99               : ${ms(d['p(99)'])}      Max    : ${ms(d.max)}`,
  ];
  if (m.rate_limited_429) lines.push(`  Answered 429      : ${pct(m.rate_limited_429.values.rate)}`);
  const perEndpoint = Object.entries(m).filter(([name]) => name.startsWith('http_req_duration{name:'))
    .map(([name, metric]) => [name.slice('http_req_duration{name:'.length, -1), metric.values]);
  if (perEndpoint.length) {
    lines.push('', '  Endpoint                                   Avg        p95        p99        Max');
    for (const [name, v] of perEndpoint.sort()) {
      if (!v.max) { lines.push(`  ${name.padEnd(42)} not sampled in this run`); continue; }
      lines.push(`  ${name.padEnd(42)} ${ms(v.avg).padEnd(10)} ${ms(v['p(95)']).padEnd(10)} ${ms(v['p(99)']).padEnd(10)} ${ms(v.max)}`);
    }
  }
  if (thresholds.length) lines.push('', '  Thresholds', ...thresholds.map(line => `    ${line}`));
  return `${lines.join('\n')}\n`;
}

export function summaryFiles(data, name, title = name) {
  const dir = __ENV.RESULTS_DIR || 'test-results';
  const text = summaryText(data, title);
  return { stdout: text, [`${dir}/${name}.json`]: JSON.stringify(data, null, 1), [`${dir}/${name}.txt`]: text };
}
