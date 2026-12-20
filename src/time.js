// Park-local (Walt Disney World) time helpers. Pure: works in Node and Cloudflare Workers.
const TZ = 'America/New_York';

function localParts(ts) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, weekday: 'short', hour: 'numeric', hour12: false,
  }).formatToParts(new Date(ts));
  const get = (t) => parts.find((p) => p.type === t).value;
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return { dow, hour: Number(get('hour')) % 24 };
}

// "2026-11-05T20:10:00-05:00" -> minutes since midnight in park time
function isoToLocalMinutes(iso) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(new Date(iso));
  const g = (t) => Number(parts.find((p) => p.type === t).value);
  return (g('hour') % 24) * 60 + g('minute');
}

module.exports = { TZ, localParts, isoToLocalMinutes };
