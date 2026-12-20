// Framework-neutral API handlers. The Express server (Node) and the Cloudflare Worker both call these,
// so the behavior is identical on every host. Every handler is async and may throw HttpError.
const { typicalByHour, bestHour, crowdFrom } = require('./predict');
const { rideInfo } = require('./durations');
const { planDay, distM, pathLength, DEFAULT_PACE } = require('./planner');
const { localParts, isoToLocalMinutes } = require('./time');
const { matches } = require('./food');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const HISTORY_DAYS = 60; // how far back predictions look
const DAY_MS = 86_400_000;

// Ride length: the user's own number if they set one (1-120 min), else our table.
function rideMinutes(ride, overrides) {
  const v = Number(overrides?.[ride.id]);
  return Number.isFinite(v) && v >= 1 && v <= 120 ? Math.round(v) : rideInfo(ride.name).minutes;
}

function createHandlers({ db, api, weatherApi }) {
  const memo = new Map();
  const cached = async (key, ttlMs, fn) => {
    const hit = memo.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    const value = await fn();
    memo.set(key, { at: Date.now(), value });
    return value;
  };
  const since = () => Date.now() - HISTORY_DAYS * DAY_MS;

  return {
    async health() { return { ok: true, snapshots: await db.count() }; },

    parks: () => api.getParks(),

    // Live list. Adds a "trend" vs. ~30 minutes ago when history exists.
    async live(parkId) {
      const rides = await api.getLive(parkId);
      const sinceTs = Date.now() - 35 * 60_000;
      await Promise.all(rides.map(async (r) => {
        const info = rideInfo(r.name);
        r.rideMin = info.minutes; r.rideMinSource = info.source;      // how long the ride itself lasts
        const past = (await db.history(r.id, sinceTs))[0];
        r.trend = past && past.standby != null && r.standby != null ? r.standby - past.standby : null;
      }));
      return rides;
    },

    // Today's hours + how busy the park is right now.
    async summary(parkId) {
      const [hours, rides] = await Promise.all([api.getParkHours(parkId).catch(() => null), api.getLive(parkId, { locations: false })]);
      return { hours, crowd: crowdFrom(rides) };
    },

    shows: (parkId) => api.getShows(parkId),

    // Restaurants with kind/theme tags; client sorts by distance from the user.
    async food(parkId) {
      const list = await api.getRestaurants(parkId);
      const themes = [...new Set(list.flatMap((r) => r.themes))].sort();
      return { restaurants: list, themes };
    },

    // Typical wait by hour across the whole park (needs a few days of history).
    forecast: (parkId) => cached(`forecast:${parkId}`, 10 * 60_000, async () => {
      const typical = typicalByHour(await db.samplesByPark(parkId, since()), localParts(Date.now()).dow);
      return { ...typical, ready: Object.keys(typical.hours).length >= 4 };   // need several different hours
    }),

    async weather(parkId) {
      const { center } = await api.getLocations(parkId);
      if (!center) throw new HttpError(404, 'No location for this park');
      return weatherApi.getWeather(center.lat, center.lng);
    },

    async center(parkId) { return (await api.getLocations(parkId)).center; },

    async history(rideId, hoursParam) {
      const hours = Math.min(Number(hoursParam) || 24, 24 * 14);
      return db.history(rideId, Date.now() - hours * 3600_000);
    },

    async predict(rideId) {
      const typical = typicalByHour(await db.samplesByHour(rideId, since()), localParts(Date.now()).dow);
      return { ...typical, best: bestHour(typical.hours), ready: Object.keys(typical.hours).length >= 3 };
    },

    async plan(body) {
      const { parkId, mustDos = [], startMin, endMin, walkMin, events = [], from, pace, durations = {}, repeats = {} } = body || {};
      const cleanEvents = (Array.isArray(events) ? events : []).filter((e) => e && Number.isFinite(e.startMin) && Number.isFinite(e.durMin) && e.durMin > 0)
        .slice(0, 20).map((e) => ({ name: String(e.name || 'Event').slice(0, 80), startMin: e.startMin, durMin: e.durMin,
          ...(e.food && typeof e.food === 'object' ? { food: { id: e.food.id ? String(e.food.id) : undefined, kind: String(e.food.kind || 'any'), theme: String(e.food.theme || 'any') } } : {}) }));
      if (!parkId || !Array.isArray(mustDos) || !mustDos.length) throw new HttpError(400, 'parkId and a non-empty mustDos[] are required');
      const live = await api.getLive(parkId);
      // Food stops: attach the restaurants that fit (named one, or any matching kind/theme). The planner picks the nearest.
      if (cleanEvents.some((e) => e.food)) {
        const all = (await api.getRestaurants(parkId).catch(() => [])).filter((r) => r.lat != null);
        for (const e of cleanEvents) if (e.food) { e.choices = all.filter((r) => matches(r, e.food)); delete e.food; }
      }
      const found = mustDos.map((id) => live.find((r) => r.id === id)).filter(Boolean);
      // Only open rides can be planned; closed/down ones are reported back instead of scheduled.
      const unavailable = found.filter((r) => r.status !== 'OPERATING').map((r) => ({ id: r.id, name: r.name, status: r.status }));
      const dow = localParts(Date.now()).dow;
      const rides = await Promise.all(found.filter((r) => r.status === 'OPERATING').map(async (r) => {
        const { hours } = typicalByHour(await db.samplesByHour(r.id, since()), dow);
        const ll = r.llSingle?.state === 'AVAILABLE' ? r.llSingle : r.llMulti?.state === 'AVAILABLE' ? r.llMulti : null;
        return {
          id: r.id, name: r.name, currentWait: r.standby, durationMin: rideMinutes(r, durations), lat: r.lat, lng: r.lng,
          predicted: Object.fromEntries(Object.entries(hours).map(([h, v]) => [h, v.median])),
          llStart: ll?.start ? isoToLocalMinutes(ll.start) : undefined,
        };
      }));
      // "Ride it N times": extra copies of the ride (no second Lightning Lane), numbered after planning.
      const reps = repeats && typeof repeats === 'object' ? repeats : {};
      const baseRides = [...rides];
      for (const r of baseRides) {
        const n = Math.min(5, Math.max(1, Math.round(Number(reps[r.id])) || 1));
        for (let k = 2; k <= n && rides.length < 30; k++) rides.push({ ...r, id: `${r.id}#${k}`, llStart: undefined });
      }
      // Start point: the user's location if they're actually at the park, else the middle of the park.
      const { center } = await api.getLocations(parkId).catch(() => ({ center: null }));
      const here = from && Number.isFinite(from.lat) && Number.isFinite(from.lng) ? { lat: from.lat, lng: from.lng } : null;
      const atPark = here && (!center || distM(here, center) < 6000);
      const start = atPark ? here : center;
      const paceM = Number.isFinite(pace) ? Math.min(140, Math.max(40, pace)) : DEFAULT_PACE;
      const plan = planDay(rides, { startMin, endMin, walkMin, events: cleanEvents, start, pace: paceM });
      const baseId = (id) => String(id).split('#')[0];
      const seen = {}, total = {};
      for (const st of plan.steps) if (st.kind === 'ride') total[baseId(st.rideId)] = (total[baseId(st.rideId)] || 0) + 1;
      for (const st of plan.steps) if (st.kind === 'ride') {
        const b = baseId(st.rideId); st.rideId = b;
        if (total[b] > 1) { st.lap = seen[b] = (seen[b] || 0) + 1; st.laps = total[b]; st.name = `${st.name} (ride ${st.lap} of ${st.laps})`; }
      }
      plan.skipped = [...new Set(plan.skipped.map(baseId))];
      plan.startedFrom = atPark ? 'you' : center ? 'park' : 'unknown';
      plan.unavailable = unavailable;
      // For comparison: how far you'd walk visiting the same rides in shortest-wait order.
      if (plan.mode === 'proximity') {
        const byWait = [...rides].sort((a, b) => (a.currentWait ?? 30) - (b.currentWait ?? 30));
        plan.naiveWalkM = Math.round(pathLength(byWait, start));
      }
      return plan;
    },
  };
}

module.exports = { createHandlers, HttpError, rideMinutes };
