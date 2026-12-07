// ENDPOINT TEST: the real API paths (sign-in check, products, catalog, API keys,
// usage, notifications, reports, admin and the payment webhook), not just the
// public pages. Each virtual user is one customer with their own sign-in token and
// API key, so the database sees many accounts, as in real use.
//
//   k6 run -e STAGES=smoke  tests/load/endpoints.js     1 user, 30 s
//   k6 run -e STAGES=load   tests/load/endpoints.js     ramp to 20 users, 4 min
//   k6 run -e STAGES=stress tests/load/endpoints.js     50 → 100 → 200 → 300 users
//   k6 run -e STAGES=spike  tests/load/endpoints.js     5 → 100 users in 10 s
//   k6 run -e STAGES=soak   tests/load/endpoints.js     30 users for 30 min (SOAK_MINUTES)
//
// Accounts: ACCOUNTS (default ./local/.accounts.json, written by local/seed.mjs):
//   [{ "uid", "token", "apiKey" }, …, { "uid", "token", "admin": true }]
// Per-user IPs: the API allows 300 requests/min per IP on /api and 60 on /daas. From
// one machine every user shares an IP, so set PROXY_SECRET to the server's
// INVENTA_PROXY_SECRET (local runs only) and each user gets its own client IP.
// Results: summary JSON and text in RESULTS_DIR (default test-results/).
import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Trend, Rate } from 'k6/metrics';
import { summaryFiles } from './summary.js';
import { BASE_URL, CLOUD_OPTIONS } from './config.js';

const accounts = JSON.parse(open(__ENV.ACCOUNTS || './local/.accounts.json'));
const customers = accounts.filter(a => !a.admin);
const admin = accounts.find(a => a.admin);
const STAGE_SETS = {
  smoke: [{ duration: '30s', target: 1 }],
  load: [{ duration: '30s', target: 20 }, { duration: '3m', target: 20 }, { duration: '30s', target: 0 }],
  stress: [{ duration: '1m', target: 50 }, { duration: '2m', target: 50 }, { duration: '1m', target: 100 }, { duration: '2m', target: 100 },
    { duration: '1m', target: 200 }, { duration: '2m', target: 200 }, { duration: '1m', target: 300 }, { duration: '2m', target: 300 },
    { duration: '1m', target: 0 }],
  spike: [{ duration: '30s', target: 5 }, { duration: '10s', target: 100 }, { duration: '1m', target: 100 }, { duration: '10s', target: 5 },
    { duration: '1m', target: 5 }, { duration: '10s', target: 0 }],
  soak: [{ duration: '1m', target: 30 }, { duration: `${Number(__ENV.SOAK_MINUTES || 30)}m`, target: 30 }, { duration: '1m', target: 0 }],
};
const STAGES = __ENV.STAGES || 'smoke';
if (!STAGE_SETS[STAGES]) throw new Error(`STAGES must be one of ${Object.keys(STAGE_SETS).join(', ')}`);
const live = __ENV.PROFILE === 'live';

const ENDPOINTS = ['GET /api/v1/products', 'GET /api/v1/products/:id', 'GET /api/v1/api-keys', 'GET /api/v1/account/usage',
  'GET /api/v1/notifications', 'GET /api/v1/reports/category-usage', 'GET /api/v1/limits', 'GET /daas/v1/catalog',
  'GET /api/v1/admin/stats', 'GET /api/v1/admin/traffic', 'GET /api/v1/admin/api-keys/inventory', 'POST /api/webhooks/paymongo'];
// An always-true threshold per endpoint makes k6 report each endpoint's times.
const perEndpoint = Object.fromEntries(ENDPOINTS.map(name => [`http_req_duration{name:${name}}`, ['max>=0']]));

export const options = {
  cloud: { ...CLOUD_OPTIONS, name: `InventaAPI endpoints (${STAGES})` },
  stages: STAGE_SETS[STAGES],
  // Stress and spike look for the breaking point, so only smoke/load/soak must pass.
  thresholds: { ...perEndpoint, ...(['stress', 'spike'].includes(STAGES) ? { http_req_failed: ['rate<0.05'] } : {
    http_req_failed: ['rate<0.01'],
    http_req_duration: live ? ['p(95)<1000', 'p(99)<2000'] : ['p(95)<500', 'p(99)<1500'],
    checks: ['rate>0.99'],
  }) },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const groupTimes = {};
for (const name of ['customer_dashboard', 'catalog_api', 'admin', 'webhook']) groupTimes[name] = new Trend(`journey_${name}`, true);
const rateLimited = new Rate('rate_limited_429');

function headers(extra, vu) {
  const h = { ...extra };
  if (__ENV.PROXY_SECRET) {
    h['x-inventa-proxy-key'] = __ENV.PROXY_SECRET;
    h['x-inventa-client-ip'] = `10.${(vu >> 16) & 255}.${(vu >> 8) & 255}.${vu & 255}`;
  }
  return h;
}
function get(path, hdrs, name) {
  const res = http.get(`${BASE_URL}${path}`, { headers: hdrs, tags: { name } });
  rateLimited.add(res.status === 429);
  return res;
}
const ok = (res, name) => check(res, { [`${name} 200`]: r => r.status === 200 });

export default function () {
  const vu = __VU;
  const me = customers[(vu - 1) % customers.length];
  const auth = headers({ Authorization: `Bearer ${me.token}` }, vu);
  const roll = Math.random();

  if (roll < 0.55) {
    // A customer using the dashboard: about the API calls a page load makes.
    const started = Date.now();
    group('customer dashboard', () => {
      ok(get('/api/v1/products?limit=24', auth, 'GET /api/v1/products'), 'products');
      ok(get(`/api/v1/products/load-p${String(Math.floor(Math.random() * 300)).padStart(3, '0')}`, auth, 'GET /api/v1/products/:id'), 'product');
      ok(get('/api/v1/api-keys', auth, 'GET /api/v1/api-keys'), 'api-keys');
      ok(get('/api/v1/account/usage?days=30', auth, 'GET /api/v1/account/usage'), 'usage');
      ok(get(`/api/v1/notifications?user_email=${encodeURIComponent(`${me.uid}@loadtest.local`)}`, auth, 'GET /api/v1/notifications'), 'notifications');
      ok(get('/api/v1/reports/category-usage', auth, 'GET /api/v1/reports/category-usage'), 'reports');
      ok(get('/api/v1/limits', headers({}, vu), 'GET /api/v1/limits'), 'limits');
    });
    groupTimes.customer_dashboard.add(Date.now() - started);
  } else if (roll < 0.9) {
    // An integration calling the product API with its key (different pages, so the
    // 2-second repeat guard does not answer from memory).
    const started = Date.now();
    group('catalog api', () => {
      const page = 1 + Math.floor(Math.random() * 12);
      const res = get(`/daas/v1/catalog?page=${page}&perPage=5`, headers({ 'x-api-key': me.apiKey }, vu), 'GET /daas/v1/catalog');
      check(res, { 'catalog 200': r => r.status === 200, 'catalog has products': r => r.status === 200 && Array.isArray(r.json('products')) });
    });
    groupTimes.catalog_api.add(Date.now() - started);
  } else if (roll < 0.97 && admin) {
    const started = Date.now();
    const adminAuth = headers({ Authorization: `Bearer ${admin.token}` }, vu);
    group('admin', () => {
      ok(get('/api/v1/admin/stats', adminAuth, 'GET /api/v1/admin/stats'), 'admin stats');
      ok(get('/api/v1/admin/traffic', adminAuth, 'GET /api/v1/admin/traffic'), 'admin traffic');
      ok(get('/api/v1/admin/api-keys/inventory', adminAuth, 'GET /api/v1/admin/api-keys/inventory'), 'admin key inventory');
    });
    groupTimes.admin.add(Date.now() - started);
  } else {
    // Payment webhook with no valid signature: must be refused (403) quickly and
    // write nothing. Signed sandbox events are tested in the payment test suites.
    const started = Date.now();
    group('webhook', () => {
      const res = http.post(`${BASE_URL}/api/webhooks/paymongo`, JSON.stringify({ data: { id: 'evt_load', attributes: { type: 'payment.paid' } } }),
        { headers: headers({ 'content-type': 'application/json', 'paymongo-signature': 't=1,te=bad' }, vu), tags: { name: 'POST /api/webhooks/paymongo' },
          responseCallback: http.expectedStatuses(400, 401, 403) });
      check(res, { 'unsigned webhook refused': r => [400, 401, 403].includes(r.status) });
    });
    groupTimes.webhook.add(Date.now() - started);
  }
  sleep(Math.random() * 1 + 0.5);
}

export function handleSummary(data) {
  return summaryFiles(data, `endpoints-${STAGES}${live ? '-live' : ''}`, `Endpoint test: ${STAGES}${live ? ' (deployed)' : ' (local)'}`);
}
