// Cloudflare Workers host. Static files in /public are served by Workers Static Assets; only /api/* and the
// 5-minute cron reach this code. All behavior lives in src/api.js (shared with the Node server).
import * as themeparks from './themeparks.js';
import * as weather from './weather.js';
import { createHandlers } from './api.js';
import { createD1Db, createNullDb } from './db-d1.js';
import { pollOnce } from './poller.js';

// [method, path pattern, handler(h, matchGroups, request)]
const ROUTES = [
  ['GET', /^\/api\/health$/, (h) => h.health()],
  ['GET', /^\/api\/parks$/, (h) => h.parks()],
  ['GET', /^\/api\/parks\/([^/]+)\/live$/, (h, [id]) => h.live(id)],
  ['GET', /^\/api\/parks\/([^/]+)\/summary$/, (h, [id]) => h.summary(id)],
  ['GET', /^\/api\/parks\/([^/]+)\/shows$/, (h, [id]) => h.shows(id)],
  ['GET', /^\/api\/parks\/([^/]+)\/food$/, (h, [id]) => h.food(id)],
  ['GET', /^\/api\/parks\/([^/]+)\/forecast$/, (h, [id]) => h.forecast(id)],
  ['GET', /^\/api\/parks\/([^/]+)\/weather$/, (h, [id]) => h.weather(id)],
  ['GET', /^\/api\/parks\/([^/]+)\/center$/, (h, [id]) => h.center(id)],
  ['GET', /^\/api\/rides\/([^/]+)\/history$/, (h, [id], url) => h.history(id, url.searchParams.get('hours'))],
  ['GET', /^\/api\/rides\/([^/]+)\/predict$/, (h, [id]) => h.predict(id)],
  ['POST', /^\/api\/plan$/, async (h, _m, _url, request) => h.plan(await request.json().catch(() => ({})))],
];

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

// Built once per isolate (the handlers keep small in-memory caches). Optional env vars point the data
// clients at another server (used for local testing); in production they are unset.
let current;
function setup(env) {
  if (current && current.dbRef === env.DB) return current;
  themeparks.configure({ base: env.THEMEPARKS_BASE_URL });
  weather.configure({ base: env.WEATHER_BASE_URL });
  const db = env.DB ? createD1Db(env.DB) : createNullDb();   // no D1 attached yet: site works, history is off
  current = { dbRef: env.DB, db, handlers: createHandlers({ db, api: themeparks, weatherApi: weather }) };
  return current;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
    }
    const { handlers } = setup(env);
    for (const [method, pattern, run] of ROUTES) {
      if (request.method !== method) continue;
      const m = url.pathname.match(pattern);
      if (!m) continue;
      try {
        return json(await run(handlers, m.slice(1).map(decodeURIComponent), url, request));
      } catch (e) {
        return json({ error: e.message }, e.status || 502);
      }
    }
    return json({ error: 'Not found' }, 404);
  },

  // Cron Trigger (every 5 minutes): save a snapshot of every ride's wait times.
  async scheduled(_event, env, ctx) {
    const { db } = setup(env);
    ctx.waitUntil(pollOnce({ db, api: themeparks }).then((n) => console.log(`saved ${n} snapshots`),
      (e) => console.error('poll failed:', e.message)));
  },
};
