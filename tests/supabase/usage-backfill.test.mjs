// The Analytics history backfill (supabase/migrations/20261207020000_api_usage_daily_backfill.sql)
// turns the request log into the same daily rows the live counter writes.
// Needs TEST_DATABASE_URL pointing at a database with supabase/migrations applied;
// skipped otherwise. Runs inside a transaction that is rolled back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { createUsageMetrics } from '../../services/usage-metrics.js';

const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : 'TEST_DATABASE_URL not set';
const sql = readFileSync(new URL('../../supabase/migrations/20261207020000_api_usage_daily_backfill.sql', import.meta.url), 'utf8');

// Requests as the API logged them (timestamps stored the way the data store saves them).
const logged = [
  { at: '2026-11-26T01:07:47.695Z', userId: 'u1', apiKeyId: 'k1', keyName: 'Shop key', endpoint: '/catalog', statusCode: 200 },
  { at: '2026-11-26T01:39:59.593Z', userId: 'u1', apiKeyId: 'k1', keyName: 'Shop key', endpoint: '/catalog', statusCode: 200 },
  { at: '2026-11-26T23:59:59.000Z', userId: 'u1', apiKeyId: 'k1', keyName: 'Shop key', endpoint: '/catalog?search=x', statusCode: 403 },
  { at: '2026-11-27T00:00:01.000Z', userId: 'u1', apiKeyId: 'k1', keyName: 'Shop key', endpoint: '/catalog', statusCode: 200 },
  { at: '2026-11-27T08:15:00.000Z', userId: 'u2', apiKeyId: 'k2', keyName: 'Other', endpoint: '/sales-feed/', statusCode: 500 },
];

function memoryDb() {
  const rows = new Map();
  return { rows, collection: () => ({
    doc: id => ({ get: async () => ({ exists: rows.has(id), data: () => rows.get(id) && structuredClone(rows.get(id)) }),
      set: async data => { rows.set(id, structuredClone(data)); } }),
    where() { const query = { where: () => query, get: async () => ({ docs: [...rows.values()].map(data => ({ data: () => data })) }) }; return query; },
  }), runTransaction: async fn => fn({ get: ref => ref.get(), set: (ref, data) => ref.set(data) }) };
}

async function withRollback(run) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('begin');
    await client.query('delete from public.api_telemetry; delete from public.api_usage_daily');
    for (const [i, r] of logged.entries()) {
      const { at, ...data } = r;
      await client.query('insert into public.api_telemetry (id, data) values ($1, $2)',
        [`t${i}`, { ...data, method: 'GET', success: r.statusCode < 400, timestamp: { __ts: at } }]);
    }
    await run(client);
  } finally { await client.query('rollback'); await client.end(); }
}

const strip = ({ updatedAt, source, ...row }) => row;

test('the backfill writes exactly what the live counter would have written', { skip }, async () => {
  await withRollback(async client => {
    await client.query(sql);
    const { rows } = await client.query('select id, data from public.api_usage_daily order by id');
    assert.deepEqual(rows.map(r => r.id), ['k1_2026-11-26', 'k1_2026-11-27', 'k2_2026-11-27']);
    assert.ok(rows.every(r => r.data.source === 'api_telemetry'));

    // The same requests through the live counter.
    const db = memoryDb();
    for (const r of logged) {
      const metrics = createUsageMetrics({ getDb: () => db, clock: () => new Date(r.at), log: { warn() {} }, alerts: async () => null });
      await metrics.record({ userId: r.userId, keyId: r.apiKeyId, keyName: r.keyName, endpoint: r.endpoint, statusCode: r.statusCode });
    }
    for (const row of rows) assert.deepEqual(strip(row.data), strip(db.rows.get(row.id)), row.id);

    // And Analytics reads them.
    const reader = memoryDb();
    for (const row of rows) reader.rows.set(row.id, row.data);
    const usage = await createUsageMetrics({ getDb: () => reader, clock: () => new Date('2026-12-07T12:00:00Z'), log: { warn() {} } })
      .accountUsage('u1', { days: 30 });
    assert.equal(usage.period, 4);
    assert.deepEqual(usage.codes, { 200: 3, 403: 1 });
    assert.equal(usage.daily.find(d => d.day === '2026-11-26').total, 3);
  });
});

test('running it again changes nothing and keeps days already counted', { skip }, async () => {
  await withRollback(async client => {
    await client.query(`insert into public.api_usage_daily (id, data) values ('k1_2026-11-27', '{"userId":"u1","keyId":"k1","day":"2026-11-27","total":99}')`);
    await client.query(sql);
    await client.query(sql);
    const { rows } = await client.query('select id, data from public.api_usage_daily order by id');
    assert.equal(rows.length, 3);
    assert.equal(rows.find(r => r.id === 'k1_2026-11-27').data.total, 99, 'live counts are never overwritten');
    assert.equal(rows.find(r => r.id === 'k1_2026-11-26').data.total, 3);
  });
});
