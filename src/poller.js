// Saves a snapshot of every ride's wait/LL state so we can build history.
// pollOnce() is runtime-neutral: Node calls it on a timer, Cloudflare calls it from a Cron Trigger.
const { TZ, localParts } = require('./time');

async function pollOnce({ db, api, log = console, now = Date.now() }) {
  const parks = await api.getParks();
  const { dow, hour } = localParts(now);
  const rows = [];
  for (const park of parks) {
    let rides;
    try { rides = await api.getLive(park.id, { locations: false }); }   // coordinates aren't stored
    catch (err) { log.error(`poll ${park.name} failed:`, err.message); continue; }
    for (const r of rides) {
      if (r.status !== 'OPERATING' && r.status !== 'DOWN') continue;    // skip closed rides
      const ll = r.llSingle || r.llMulti;
      rows.push({
        rideId: r.id, parkId: park.id, ts: now, dow, hour, status: r.status,
        standby: r.standby, llState: ll?.state, llStart: ll?.start, llPrice: r.llSingle?.price,
      });
    }
  }
  if (rows.length) await db.saveSnapshots(rows);
  return rows.length;
}

// Node only: poll on a timer.
function startPoller({ db, api, intervalMs = 5 * 60_000, log = console }) {
  const tick = () => pollOnce({ db, api, log }).catch((err) => log.error('poll failed:', err.message));
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer), tick };
}

module.exports = { pollOnce, startPoller, localParts, TZ };
