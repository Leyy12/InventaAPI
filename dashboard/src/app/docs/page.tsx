import Link from 'next/link';
import CodeSnippet from '@/components/shared/CodeSnippet';
import PlanLimits from '@/components/subscription/PlanLimits';
import { LIMITS } from '../../../../functions/system-limits.mjs';

const daasIp = LIMITS.rateLimits.find(r => r.id === 'daas_ip')!.max;

const card = 'glass-card rounded-xl border border-slate-700 p-6 space-y-3';
const h2 = 'text-xl font-semibold text-white';
const code = 'code-panel rounded-lg p-4 overflow-x-auto text-xs';

const proMaxExample = {
  success: true,
  status: 'success',
  meta: {
    count: 1, total: 1, keyName: 'Pro Max API key', plan: 'Pro Max', variantsSent: 8,
    quota: {
      period: 'monthly', unit: 'products', scope: 'account', used: 157, limit: 20000, remaining: 19843,
      resetsAt: '2026-11-01T00:00:00.000Z',
    },
    segmentUsage: [
      { segment: 'Grocery', used: 81 }, { segment: 'Pharmacy', used: 49 }, { segment: 'Hardware', used: 27 },
    ],
    pagination: { page: 1, perPage: 1, total: 1, totalPages: 1, hasNextPage: false, nextPage: null },
  },
  products: [{ id: 'abc123', name: '555 Sardines', brand: '555', segment: 'Grocery', category: 'Canned Goods', variants: ['…8 variants…'],
    stores: [{ store: 'SM Supermarket', branch: 'Makati', location: 'Makati City', storeType: 'supermarket', stock: 120 },
      { store: 'S&R', branch: 'BGC', storeType: 'membership', stock: 300 }] }],
};
const storesExample = {
  success: true,
  status: 'success',
  meta: { count: 2, segment: null },
  stores: [
    { store: 'S&R', branch: 'BGC', location: null, storeType: 'membership', products: 14 },
    { store: 'SM Supermarket', branch: 'Makati', location: 'Makati City', storeType: 'supermarket', products: 52 },
  ],
};

export default function DocsPage() {
  return <div className="w-full px-6 max-sm:px-0 lg:px-8 pb-10 space-y-6 text-slate-300">
    <h1 className="text-3xl font-bold text-white">API Documentation</h1>

    <section className={card}>
      <h2 className={h2}>Quick start</h2>
      <ol className="list-decimal pl-5 space-y-1">
        <li>Choose products on the <Link href="/dashboard/products" className="text-indigo-300">Products page</Link> and add them to your API key (the key is created the first time).</li>
        <li>Copy the key when it is shown. You can copy it again later from <Link href="/dashboard/api-keys" className="text-indigo-300">API Keys</Link>, where you can also revoke it.</li>
        <li>Store the key in your server&apos;s secret configuration (for example an <code>.env</code> file as <code>INVENTA_API_KEY</code>).</li>
        <li>Call <code>GET /daas/v1/catalog</code> with the header <code>x-api-key: YOUR_API_KEY</code>.</li>
      </ol>
      <p>Never put a key in URLs, public repositories, browser code or analytics. The <code>x-api-key</code> header is different from the signed-in session (Bearer token) the Customer dashboard uses. Example hostnames must be replaced with your operator-confirmed API origin.</p>
    </section>

    <section className={card}>
      <h2 className={h2}>Plans, API keys and monthly allowance</h2>
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="text-slate-400"><tr>
            <th className="py-2 pr-4">Plan</th><th className="py-2 pr-4">API keys</th><th className="py-2 pr-4">Products per key (each variant counts)</th><th className="py-2">Monthly allowance</th>
          </tr></thead>
          <tbody className="align-top">
            <tr className="border-t border-slate-700">
              <td className="py-2 pr-4 font-semibold text-white">Free Trial (7 days)</td>
              <td className="py-2 pr-4">One key for your business segment</td>
              <td className="py-2 pr-4">Up to 50</td>
              <td className="py-2">No monthly allowance; calls do not use up products</td>
            </tr>
            <tr className="border-t border-slate-700">
              <td className="py-2 pr-4 font-semibold text-white">Pro</td>
              <td className="py-2 pr-4">One key for your business segment</td>
              <td className="py-2 pr-4">Up to 7,500</td>
              <td className="py-2">15,000 products per month</td>
            </tr>
            <tr className="border-t border-slate-700">
              <td className="py-2 pr-4 font-semibold text-white">Pro Max</td>
              <td className="py-2 pr-4">One key for all three segments (Grocery, Pharmacy, Hardware)</td>
              <td className="py-2 pr-4">Up to 15,000</td>
              <td className="py-2">20,000 products per month, shared by all three segments</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>Every plan has one API key, and you can use it in as many projects as you like. Pro and Pro Max add products with <strong>Add to my API key</strong> on the Products page; a second key is refused. Use secure one-for-one replacement if a secret is lost. Monthly allowances reset on the 1st of each month (UTC). Replacing or revoking a key never resets the count.</p>
    </section>

    <CodeSnippet />

    <section className={card}>
      <h2 className={h2}>GET /daas/v1/catalog</h2>
      <p>Returns the current, eligible products authorized by your key. Product updates show up on the next request through the same valid key; no key regeneration is required. This is not a push or real-time delivery guarantee.</p>
      <p className="font-semibold text-white">Optional query parameters</p>
      <ul className="list-disc pl-5 space-y-1">
        <li><code>segment</code>: <code>Grocery</code>, <code>Pharmacy</code> or <code>Hardware</code> returns only that segment&apos;s products. Useful with a Pro Max key, which holds all three: each of your stores can ask for just its own products and use only what it needs.</li>
        <li><code>q</code> (or <code>search</code>): search product text.</li>
        <li><code>brand</code>: only this brand, for example <code>brand=Nestlé</code>. Matches the whole name, ignoring upper and lower case.</li>
        <li><code>store</code>: only products sold at this store, for example <code>store=SM Supermarket</code> (whole name, any case).</li>
        <li><code>store_type</code>: only products sold at this kind of store: <code>supermarket</code>, <code>convenience</code>, <code>pharmacy</code>, <code>hardware</code> or <code>membership</code> (warehouse clubs). With <code>store</code> or <code>store_type</code>, each product&apos;s <code>stores</code> list shows only the stores that matched.</li>
        <li><code>page</code> and <code>perPage</code>: page through large catalogs. Follow <code>meta.pagination</code>. Both must be whole numbers of 1 or more; a page past the end returns no products (<code>hasNextPage: false</code>).</li>
      </ul>
      <pre className={code}>{`GET /daas/v1/catalog?segment=Grocery
x-api-key: YOUR_API_KEY`}</pre>
      <p>The response has <code>status: &quot;success&quot;</code>, <code>meta</code> and <code>products</code> (there is no <code>data</code> wrapper), plus <code>success: true</code>. Product IDs are strings. Read fields and variants from each product; do not assume every product has a variant or SKU.</p>
      <p className="font-semibold text-white">Usage fields in <code>meta</code> (Pro and Pro Max)</p>
      <ul className="list-disc pl-5 space-y-1">
        <li><code>quota</code>: this month&apos;s products for your account (<code>used</code> including this response, <code>limit</code>, <code>remaining</code>, <code>resetsAt</code>).</li>
        <li><code>variantsSent</code>: how many variants this response sent; <code>variantsCounted</code>: how many of them were new for this app and counted; <code>app</code>: the detected source (<code>source</code>, <code>kind</code>, <code>new</code>). Pro Max also returns <code>segmentUsage</code>, each segment&apos;s share this month.</li>
        <li><code>quotaLimited</code> and <code>quotaMessage</code>: present when the allowance ran out and the response was cut short.</li>
      </ul>
      <pre className={code}>{JSON.stringify(proMaxExample, null, 2)}</pre>
      <p>Each product has <code>brand</code> and <code>stores</code>: where it is sold, as <code>store</code>, <code>branch</code>, <code>location</code>, <code>storeType</code> and <code>stock</code> (that store&apos;s count). Any of these except <code>store</code> may be missing, and <code>stores</code> is an empty list when no store is recorded.</p>
      <p className="text-xs text-slate-400">Illustrative Pro Max response. Exact messages and optional metadata vary. There is no DaaS /products/:id route; use search above. <code>GET /daas/v1/health</code> is a health check, not a product request.</p>
    </section>

    <section className={card}>
      <h2 className={h2}>GET /daas/v1/brands and GET /daas/v1/stores</h2>
      <p>The brands, and the stores (each branch separately), in your key&apos;s catalog, with how many of your products each has. Use them to fill a brand or store picker, then call <code>/daas/v1/catalog?brand=…</code> or <code>?store=…</code>.</p>
      <ul className="list-disc pl-5 space-y-1">
        <li>Optional <code>segment</code>: only that segment. Any other query parameter is refused with <code>400 UNKNOWN_FIELD</code>.</li>
        <li>Each call counts as a request but sends no products, so it uses none of the monthly product allowance.</li>
      </ul>
      <pre className={code}>{`GET /daas/v1/stores
x-api-key: YOUR_API_KEY`}</pre>
      <pre className={code}>{JSON.stringify(storesExample, null, 2)}</pre>
      <p className="text-xs text-slate-400">Illustrative response. <code>/daas/v1/brands</code> returns <code>brands</code>: <code>{"{ brand, products }"}</code> for each brand.</p>
    </section>

    <section className={card}>
      <h2 className={h2}>How the monthly allowance is counted</h2>
      <ul className="list-disc pl-5 space-y-1">
        <li>Every product <strong>variant</strong> a catalog response sends counts as one; a product without variants counts as one. Example: one product with 8 variants uses 8.</li>
        <li>Each variant counts <strong>once per app per month</strong>. Syncing the same products again from the same website or server is free: a key with 5 products that gains a 6th uses 6, not 11. The same products sent to a different website or server count again for that app.</li>
        <li>Apps are detected automatically, with nothing to register: a website by its domain (the browser&apos;s <code>Origin</code> / <code>Referer</code>), otherwise a server or app by its IP range. Every call is listed in the request history with its source; the first call from a new source is marked &quot;New app&quot;.</li>
        <li>On the API Keys page, <strong>Apps using your API key</strong> lists every detected app. Block one you don&apos;t recognise: its calls then get <code>403 CONSUMER_BLOCKED</code>.</li>
        <li>Pro: {LIMITS.plans.pro.monthlyProducts.toLocaleString('en-US')} per month. Pro Max: {LIMITS.plans.pro_max.monthlyProducts.toLocaleString('en-US')} per month, <strong>shared</strong> by Grocery, Pharmacy and Hardware. Your Overview shows how much each segment used.</li>
        <li>When fewer are left than a page needs, only what fits is sent and <code>quotaLimited</code> is set. Once nothing is left, calls get <code>429</code> until the 1st of next month (UTC).</li>
        <li>Searches with no results use nothing. The same request repeated within {LIMITS.requests.repeatWindowSeconds} seconds reuses the first answer and is not counted again. Each IP address can also make up to {daasIp} requests per minute.</li>
        <li>The Free Trial has no monthly allowance: calls do not use up products or shorten the Trial. After the Trial ends, protected API access pauses until a paid plan is active.</li>
      </ul>
      <p>Your current usage is on the dashboard Overview and the API Keys page. In the request history you can tick rows (or Select all) and delete them, or Clear all; this only removes them from your view. Key Name in request history is the key alias recorded at request time; older records may have unavailable fields.</p>
    </section>

    <div id="limits"><PlanLimits title="Limits" /></div>
    <p className="text-sm">The same numbers are available as JSON from <code>GET /api/v1/limits</code> (no key needed).</p>

    <section className={card}>
      <h2 className={h2}>Errors</h2>
      <p>Always check the HTTP status before using data. A network error is not an empty catalog.</p>
      <ul className="list-disc pl-5 space-y-1">
        <li><code>401</code>: invalid, revoked or missing key.</li>
        <li><code>403 UPGRADE_REQUIRED</code>: no active Trial or paid plan. <code>403 CONSUMER_BLOCKED</code>: the key owner blocked this website or app. Other <code>403</code>: account, plan or product scope denied.</li>
        <li><code>429</code>: the monthly product allowance is used up, or too many requests from one IP address ({daasIp} per minute). Respect the reset time in <code>quota</code> or the <code>Retry-After</code> header.</li>
        <li>503 with QUOTA_CUTOVER_PENDING: paid account activation hold. Other <code>500</code>/<code>503</code>: server or verification unavailable.</li>
        <li><code>400</code>: a bad request. <code>INVALID_PAGE</code> (page or perPage not a whole number of 1 or more), <code>INVALID_SEGMENT</code> (not Grocery, Pharmacy or Hardware), <code>INVALID_STORE_TYPE</code> (not one of the five store types), <code>INVALID_BRAND</code> / <code>INVALID_STORE</code> (over 120 characters), <code>INVALID_JSON</code>, <code>UNKNOWN_FIELD</code> (a field the endpoint does not accept; the response lists the allowed fields), or a malformed sale or date range. <code>404 NOT_FOUND</code>: no such endpoint. <code>409</code>: conflicting sale reference.</li>
      </ul>
      <p className="font-semibold text-white">When creating keys or adding products</p>
      <ul className="list-disc pl-5 space-y-1">
        <li><code>409 API_KEY_DAILY_GENERATION_LIMIT</code>: a key was already generated today; <code>nextEligibleAt</code> gives the next 00:00 UTC.</li>
        <li><code>409 PRO_SINGLE_KEY</code> / <code>PRO_MAX_SINGLE_KEY</code> / <code>TRIAL_KEY_LIMIT</code>: your plan includes one key. Add products to it instead.</li>
        <li><code>400 KEY_PRODUCT_LIMIT</code>: the key is full (Pro 7,500, Pro Max 15,000 products, each variant counting as one).</li>
      </ul>
      <p>Every error has the same fields: <code>success: false</code>, <code>code</code> (stable, for your code), <code>message</code> (for people) and <code>error</code> (the same code or message, kept for older clients). Some add details such as <code>quota</code>. Do not retry by generating keys.</p>
      <p>Need help? <a href="mailto:support@inventaapi.com" className="text-indigo-300">Contact support</a>.</p>
    </section>
  </div>;
}
