// Node host (local dev, Render, any VM). The Cloudflare host is src/worker.mjs; both use src/api.js.
const path = require('node:path');
const express = require('express');
const api = require('./src/themeparks');
const { openDb } = require('./src/db');
const { startPoller } = require('./src/poller');
const weather = require('./src/weather');
const { createHandlers } = require('./src/api');

function createApp({ db, api, weatherApi = weather }) {
  const h = createHandlers({ db, api, weatherApi });
  const app = express();
  app.use(express.json());
  app.use(express.static(path.join(__dirname, 'public')));   // includes public/vendor (Leaflet, Chart.js)

  // Run a handler; HttpError keeps its status, anything else (e.g. an upstream failure) is a 502.
  const route = (fn) => async (req, res) => {
    try { res.json(await fn(req)); } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
  };

  app.get('/api/health', route(() => h.health()));
  app.get('/api/parks', route(() => h.parks()));
  app.get('/api/parks/:id/live', route((r) => h.live(r.params.id)));
  app.get('/api/parks/:id/summary', route((r) => h.summary(r.params.id)));
  app.get('/api/parks/:id/shows', route((r) => h.shows(r.params.id)));
  app.get('/api/parks/:id/food', route((r) => h.food(r.params.id)));
  app.get('/api/parks/:id/forecast', route((r) => h.forecast(r.params.id)));
  app.get('/api/parks/:id/weather', route((r) => h.weather(r.params.id)));
  app.get('/api/parks/:id/center', route((r) => h.center(r.params.id)));
  app.get('/api/rides/:id/history', route((r) => h.history(r.params.id, r.query.hours)));
  app.get('/api/rides/:id/predict', route((r) => h.predict(r.params.id)));
  app.post('/api/plan', route((r) => h.plan(r.body)));
  return app;
}

if (require.main === module) {
  const db = openDb();
  const app = createApp({ db, api });
  startPoller({ db, api });
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`Disney Helper on :${port}`));
}

module.exports = { createApp };
