// Client for the free ThemeParks.wiki API (https://api.themeparks.wiki/docs).
// NOTE: written against the documented response shape; verify against live data.
const { fetchRetry } = require('./http');
let BASE = 'https://api.themeparks.wiki/v1';
// Point the client somewhere else (tests, mirrors). Called by the Worker from its env vars.
function configure({ base } = {}) { if (base) BASE = base.replace(/\/+$/, ''); }
const TTL_MS = 60_000;
const cache = new Map();

async function getJson(path, ttl = TTL_MS) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  const res = await fetchRetry(BASE + path, { headers: { 'user-agent': 'disney-helper/0.1' } });
  if (!res.ok) throw new Error(`ThemeParks.wiki ${path} -> ${res.status}`);
  const data = await res.json();
  cache.set(path, { at: Date.now(), data });
  return data;
}

// Walt Disney World's four parks, resolved by name so we don't hardcode IDs.
async function getParks() {
  const { destinations } = await getJson('/destinations', 6 * 3600_000);
  const wdw = destinations.find((d) => /walt disney world/i.test(d.name));
  if (!wdw) throw new Error('Walt Disney World not found in destinations');
  return wdw.parks.map((p) => ({ id: p.id, name: p.name }));
}

// Normalize one live entry into the shape the app uses.
function normalize(e) {
  const q = e.queue || {};
  const paid = q.PAID_RETURN_TIME;
  const ret = q.RETURN_TIME;
  return {
    id: e.id,
    name: e.name,
    status: e.status,                                   // OPERATING / DOWN / CLOSED / REFURBISHMENT
    standby: q.STANDBY?.waitTime ?? null,
    llSingle: paid ? {                                  // paid Lightning Lane (Single Pass / Premier)
      state: paid.state, start: paid.returnStart ?? null,
      end: paid.returnEnd ?? null, price: paid.price?.amount != null ? paid.price.amount / 100 : null,
    } : null,
    llMulti: ret ? { state: ret.state, start: ret.returnStart ?? null, end: ret.returnEnd ?? null } : null,
    lastUpdated: e.lastUpdated ?? null,
  };
}

// Ride coordinates and park center, cached for a day (they rarely change).
async function getLocations(parkId) {
  const day = 24 * 3600_000;
  const [park, kids] = await Promise.all([getJson(`/entity/${parkId}`, day), getJson(`/entity/${parkId}/children`, day)]);
  const rides = {};
  for (const c of kids.children || []) {
    if (c.entityType === 'ATTRACTION' && c.location?.latitude != null) {
      rides[c.id] = { lat: c.location.latitude, lng: c.location.longitude };
    }
  }
  const center = park.location?.latitude != null ? { lat: park.location.latitude, lng: park.location.longitude } : null;
  return { rides, center };
}

async function getLive(parkId, { locations = true } = {}) {
  const data = await getJson(`/entity/${parkId}/live`);
  const rides = (data.liveData || []).filter((e) => e.entityType === 'ATTRACTION').map(normalize);
  if (!locations) return rides;
  try {
    const { rides: loc } = await getLocations(parkId);
    for (const r of rides) if (loc[r.id]) Object.assign(r, loc[r.id]);
  } catch { /* map data is optional; list still works */ }
  return rides;
}

async function getSchedule(parkId) {
  const data = await getJson(`/entity/${parkId}/schedule`, 15 * 60_000);
  return data.schedule || [];
}

const { TZ } = require('./time');
const { classify } = require('./food');

// Restaurants in a park: name + location from /children, live status (when Disney reports one) from /live.
async function getRestaurants(parkId) {
  const [kids, live] = await Promise.all([getJson(`/entity/${parkId}/children`, 24 * 3600_000), getJson(`/entity/${parkId}/live`)]);
  const status = new Map((live.liveData || []).filter((e) => e.entityType === 'RESTAURANT').map((e) => [e.id, e.status]));
  return (kids.children || []).filter((c) => c.entityType === 'RESTAURANT' && c.name).map((c) => ({
    id: c.id, name: c.name.replace(/™|®/g, ''), status: status.get(c.id) || null,
    lat: c.location?.latitude ?? null, lng: c.location?.longitude ?? null, ...classify(c.name),
  }));
}

const ymd = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);

// Shows / entertainment with their showtimes (from the same cached /live call).
async function getShows(parkId) {
  const data = await getJson(`/entity/${parkId}/live`);
  return (data.liveData || [])
    .filter((e) => e.entityType === 'SHOW' && (e.showtimes || []).length)
    .map((e) => ({
      id: e.id, name: e.name, status: e.status,
      times: e.showtimes.map((t) => ({ type: t.type, start: t.startTime, end: t.endTime })),
    }));
}

// Today's opening hours, early entry and Lightning Lane Multi Pass price.
async function getParkHours(parkId) {
  const sched = await getSchedule(parkId);
  const today = ymd();
  const op = sched.find((x) => x.date === today && x.type === 'OPERATING');
  if (!op) return null;
  const early = sched.find((x) => x.date === today && x.type === 'TICKETED_EVENT' && /early entry/i.test(x.description || ''));
  const multi = (op.purchases || []).find((x) => x.type === 'PACKAGE' && /multi pass/i.test(x.name));
  return {
    date: today, open: op.openingTime, close: op.closingTime,
    earlyEntry: early ? { open: early.openingTime, close: early.closingTime } : null,
    multiPass: multi ? { price: multi.price?.amount != null ? multi.price.amount / 100 : null, available: !!multi.available } : null,
  };
}

module.exports = { configure, getParks, getLive, getLocations, getSchedule, getShows, getRestaurants, getParkHours, normalize };
