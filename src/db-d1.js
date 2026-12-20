// Same interface as src/db.js, backed by Cloudflare D1 (async). Also a no-op fallback so the site still
// works (without history/predictions) before a D1 database has been attached.
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS snapshots (
    ride_id TEXT NOT NULL, park_id TEXT NOT NULL, ts INTEGER NOT NULL, dow INTEGER NOT NULL, hour INTEGER NOT NULL,
    status TEXT, standby INTEGER, ll_state TEXT, ll_start TEXT, ll_price REAL)`,
  'CREATE INDEX IF NOT EXISTS idx_ride_ts ON snapshots (ride_id, ts)',
  'CREATE INDEX IF NOT EXISTS idx_park_ts ON snapshots (park_id, ts)',
];
const BATCH = 50; // statements per D1 batch call

function createD1Db(d1) {
  let ready;
  const init = () => (ready ||= d1.batch(SCHEMA.map((sql) => d1.prepare(sql))).catch((e) => { ready = null; throw e; }));
  const rows = async (sql, ...binds) => { await init(); return (await d1.prepare(sql).bind(...binds).all()).results || []; };
  const INSERT = `INSERT INTO snapshots (ride_id, park_id, ts, dow, hour, status, standby, ll_state, ll_start, ll_price)
    VALUES (?,?,?,?,?,?,?,?,?,?)`;
  return {
    async saveSnapshots(list) {
      await init();
      for (let i = 0; i < list.length; i += BATCH) {
        await d1.batch(list.slice(i, i + BATCH).map((r) => d1.prepare(INSERT).bind(
          r.rideId, r.parkId, r.ts, r.dow, r.hour, r.status ?? null, r.standby ?? null,
          r.llState ?? null, r.llStart ?? null, r.llPrice ?? null)));
      }
    },
    saveSnapshot(r) { return this.saveSnapshots([r]); },
    history: (rideId, sinceTs) => rows(`SELECT ts, status, standby, ll_state, ll_start, ll_price
      FROM snapshots WHERE ride_id = ? AND ts >= ? ORDER BY ts`, rideId, sinceTs),
    samplesByHour: (rideId, sinceTs = 0) => rows(`SELECT dow, hour, standby FROM snapshots
      WHERE ride_id = ? AND ts >= ? AND standby IS NOT NULL`, rideId, sinceTs),
    samplesByPark: (parkId, sinceTs = 0) => rows(`SELECT dow, hour, standby FROM snapshots
      WHERE park_id = ? AND ts >= ? AND standby IS NOT NULL`, parkId, sinceTs),
    // Approximate (rowid of the newest row) so the health check stays cheap on a big table.
    async count() { const [r] = await rows('SELECT COALESCE(MAX(rowid), 0) AS n FROM snapshots'); return r?.n ?? 0; },
  };
}

function createNullDb() {
  return {
    async saveSnapshots() {}, async saveSnapshot() {}, async history() { return []; },
    async samplesByHour() { return []; }, async samplesByPark() { return []; }, async count() { return 0; },
  };
}

module.exports = { createD1Db, createNullDb, SCHEMA };
