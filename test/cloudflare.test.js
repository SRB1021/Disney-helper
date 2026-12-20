const test = require('node:test');
const assert = require('node:assert');
const { DatabaseSync } = require('node:sqlite');
const { createD1Db, createNullDb } = require('../src/db-d1');
const { pollOnce } = require('../src/poller');

// A stand-in for Cloudflare D1 that runs the same SQL on an in-memory SQLite database.
function fakeD1() {
  const db = new DatabaseSync(':memory:');
  const stmt = (sql, binds = []) => ({
    bind: (...b) => stmt(sql, b),
    all: async () => ({ results: db.prepare(sql).all(...binds) }),
    _run: () => db.prepare(sql).run(...binds),
  });
  return {
    prepare: (sql) => stmt(sql),
    batch: async (list) => {
      db.exec('BEGIN');
      try { for (const s of list) s._run(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
      return list.map(() => ({}));
    },
  };
}
const row = (i, extra = {}) => ({ rideId: 'r' + (i % 3), parkId: 'p1', ts: 1_000 + i, dow: 2, hour: 10, status: 'OPERATING', standby: 10 + i, ...extra });

test('D1 adapter saves in batches and reads back history and samples', async () => {
  const db = createD1Db(fakeD1());
  await db.saveSnapshots(Array.from({ length: 120 }, (_, i) => row(i)));   // more than one 50-row batch
  assert.equal(await db.count(), 120);
  const hist = await db.history('r0', 0);
  assert.equal(hist.length, 40);
  assert.ok(hist.every((h, i) => i === 0 || h.ts >= hist[i - 1].ts));
  assert.equal((await db.samplesByHour('r1', 0)).length, 40);
  assert.equal((await db.samplesByPark('p1', 0)).length, 120);
  assert.equal((await db.samplesByPark('p1', 1_100)).length, 20);          // time window
  assert.equal((await db.samplesByPark('nope', 0)).length, 0);
  await db.saveSnapshot(row(500, { standby: null, llState: 'AVAILABLE', llPrice: 18 }));
  assert.equal((await db.samplesByPark('p1', 0)).length, 120);              // null waits are not samples
});

test('without a D1 database the fallback keeps the site working', async () => {
  const db = createNullDb();
  await db.saveSnapshots([row(1)]);
  assert.deepEqual(await db.history('r1', 0), []);
  assert.equal(await db.count(), 0);
});

test('pollOnce saves open and down rides only, without fetching coordinates', async () => {
  const calls = [];
  const api = {
    getParks: async () => [{ id: 'p1', name: 'Park One' }, { id: 'p2', name: 'Park Two' }],
    getLive: async (id, opts) => {
      calls.push([id, opts]);
      if (id === 'p2') throw new Error('upstream down');
      return [
        { id: 'a', status: 'OPERATING', standby: 15, llSingle: { state: 'AVAILABLE', start: 'x', price: 12 }, llMulti: null },
        { id: 'b', status: 'DOWN', standby: null, llSingle: null, llMulti: null },
        { id: 'c', status: 'CLOSED', standby: null, llSingle: null, llMulti: null },
      ];
    },
  };
  const d1 = createD1Db(fakeD1());
  const errors = [];
  const n = await pollOnce({ db: d1, api, log: { error: (...a) => errors.push(a.join(' ')) }, now: Date.UTC(2026, 10, 5, 15, 0) });
  assert.equal(n, 2);                                    // Park Two failed, closed ride skipped
  assert.deepEqual(calls.map((c) => c[1]), [{ locations: false }, { locations: false }]);
  assert.equal(errors.length, 1);
  const saved = await d1.history('a', 0);
  assert.equal(saved[0].ll_price, 12);
  assert.equal(saved[0].standby, 15);
});

test('Cloudflare Worker serves the API and runs the cron poll', async () => {
  // Fake ThemeParks.wiki / Open-Meteo so no network is needed.
  const bodies = {
    '/v1/destinations': { destinations: [{ name: 'Walt Disney World Resort', parks: [{ id: 'p1', name: 'Magic Kingdom Park' }] }] },
    '/v1/entity/p1/live': { liveData: [
      { id: 'r1', name: 'Haunted Mansion', entityType: 'ATTRACTION', status: 'OPERATING', queue: { STANDBY: { waitTime: 20 } } },
      { id: 'r2', name: 'Space Mountain', entityType: 'ATTRACTION', status: 'CLOSED', queue: {} },
    ] },
    '/v1/entity/p1/children': { children: [
      { id: 'r1', entityType: 'ATTRACTION', location: { latitude: 28.42, longitude: -81.58 } },
      { id: 'r2', entityType: 'ATTRACTION', location: { latitude: 28.419, longitude: -81.579 } },
    ] },
    '/v1/entity/p1': { location: { latitude: 28.4195, longitude: -81.581 } },
  };
  const weatherBody = {
    hourly: { time: ['2026-11-05T09:00'], temperature_2m: [72], precipitation_probability: [10], weather_code: [1] },
    daily: { time: ['2026-11-05'], temperature_2m_max: [84], temperature_2m_min: [66], precipitation_probability_max: [20], weather_code: [2], sunrise: ['2026-11-05T06:50'], sunset: ['2026-11-05T17:40'] },
  };
  globalThis.fetch = async (input) => {
    const u = new URL(String(input));
    const body = u.hostname === 'api.open-meteo.com' ? weatherBody : bodies[u.pathname];
    return body ? new Response(JSON.stringify(body)) : new Response('{}', { status: 404 });
  };

  const worker = (await import('../src/worker.mjs')).default;
  const env = { DB: fakeD1(), ASSETS: { fetch: async () => new Response('<html>site</html>') } };
  const call = async (path, init) => {
    const res = await worker.fetch(new Request('https://x.test' + path, init), env);
    return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text() };
  };

  assert.equal((await call('/')).body, '<html>site</html>');                         // static site passes through
  assert.deepEqual((await call('/api/parks')).body, [{ id: 'p1', name: 'Magic Kingdom Park' }]);
  const live = (await call('/api/parks/p1/live')).body;
  assert.equal(live[0].standby, 20);
  assert.equal(live[0].lat, 28.42);
  assert.equal(live[0].rideMin, 9);                                                  // Haunted Mansion length
  const summary = (await call('/api/parks/p1/summary')).body;
  assert.equal(summary.crowd.avg, 20);
  assert.equal((await call('/api/parks/p1/weather')).body.days[0].hi, 84);
  assert.equal((await call('/api/parks/p1/forecast')).body.ready, false);            // no history yet

  const plan = await call('/api/plan', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ parkId: 'p1', mustDos: ['r1', 'r2'], startMin: 540, endMin: 1260 }) });
  assert.equal(plan.status, 200);
  assert.deepEqual(plan.body.steps.map((s) => s.rideId), ['r1']);                    // closed ride left out
  assert.deepEqual(plan.body.unavailable.map((u) => u.id), ['r2']);
  assert.equal((await call('/api/plan', { method: 'POST', body: '{}' })).status, 400);
  assert.equal((await call('/api/nope')).status, 404);

  // Cron Trigger: saves a snapshot for the one open ride, then history and health reflect it.
  const pending = [];
  await worker.scheduled({}, env, { waitUntil: (p) => pending.push(p) });
  await Promise.all(pending);
  assert.equal((await call('/api/health')).body.snapshots, 1);
  assert.equal((await call('/api/rides/r1/history?hours=24')).body.length, 1);

  // No D1 attached: still serves everything, history just stays empty.
  const bare = await worker.fetch(new Request('https://x.test/api/health'), { ASSETS: env.ASSETS });
  assert.deepEqual(await bare.json(), { ok: true, snapshots: 0 });
});
