const test = require('node:test');
const assert = require('node:assert');
const { classify, matches } = require('../src/food');
const { planDay } = require('../src/planner');
const { createHandlers } = require('../src/api');
const { createNullDb } = require('../src/db-d1');

test('classifies restaurants by kind and theme', () => {
  assert.equal(classify('Be Our Guest Restaurant').kind, 'sit');
  assert.equal(classify("Oga's Cantina").kind, 'bar');
  assert.equal(classify('Plaza Ice Cream Parlor').kind, 'snack');
  assert.equal(classify('Casey\'s Corner').kind, 'quick');
  assert.ok(classify("Cinderella's Royal Table").character);
  assert.ok(classify('Via Napoli Ristorante e Pizzeria').themes.includes('Italian'));
  assert.ok(classify('Space 220 Restaurant').themes.includes('Sci-fi & space'));
  assert.ok(classify('Totally Unknown Place').themes.length >= 1);
});

test('matches filters by id, kind, theme and skips closed places', () => {
  const r = { id: 'x', status: null, kind: 'sit', themes: ['Italian'] };
  assert.ok(matches(r, { kind: 'sit', theme: 'Italian' }));
  assert.ok(!matches(r, { kind: 'quick' }));
  assert.ok(!matches(r, { theme: 'French' }));
  assert.ok(matches(r, { id: 'x' }));
  assert.ok(!matches({ ...r, status: 'CLOSED' }, { id: 'x' }));
});

test('a food stop goes to the nearest matching restaurant and counts the walk', () => {
  const rides = [{ id: 'a', name: 'A', currentWait: 10, lat: 28.4200, lng: -81.5800 }];
  const near = { id: 'n', name: 'Near', lat: 28.4202, lng: -81.5800, kind: 'quick', themes: ['American'] };
  const far = { id: 'f', name: 'Far', lat: 28.4300, lng: -81.5800, kind: 'quick', themes: ['American'] };
  const plan = planDay(rides, { startMin: 540, endMin: 1260, start: { lat: 28.42, lng: -81.58 },
    events: [{ name: '🍽️ Food', startMin: 700, durMin: 40, choices: [far, near] }] });
  const ev = plan.steps.find((s) => s.kind === 'event');
  assert.equal(ev.place.id, 'n');
  assert.ok(ev.name.includes('Near'));
  assert.ok(ev.endMin - ev.startMin === 40);
});

test('no matching restaurant gives a note instead of crashing', () => {
  const rides = [{ id: 'a', name: 'A', currentWait: 10, lat: 28.42, lng: -81.58 }];
  const plan = planDay(rides, { startMin: 540, events: [{ name: '🍽️ Food', startMin: 700, durMin: 40, choices: [] }] });
  assert.ok(plan.steps.some((s) => s.noPlace));
});

test('the plan API resolves a food request using the park restaurants', async () => {
  const ride = { id: 'r1', name: 'Ride', status: 'OPERATING', standby: 10, lat: 28.42, lng: -81.58 };
  const rest = [
    { id: 'p1', name: 'Pasta', lat: 28.4201, lng: -81.58, kind: 'sit', themes: ['Italian'], status: null },
    { id: 'p2', name: 'Burgers', lat: 28.4199, lng: -81.58, kind: 'quick', themes: ['American'], status: null },
  ];
  const api = { getLive: async () => [ride], getRestaurants: async () => rest, getLocations: async () => ({ center: { lat: 28.42, lng: -81.58 } }) };
  const h = createHandlers({ db: createNullDb(), api, weatherApi: {} });
  const plan = await h.plan({ parkId: 'p', mustDos: ['r1'], startMin: 540, endMin: 1260,
    events: [{ name: 'Food', startMin: 700, durMin: 30, food: { kind: 'sit', theme: 'Italian' } }] });
  assert.equal(plan.steps.find((s) => s.kind === 'event').place.id, 'p1');
  const food = await h.food('p');
  assert.deepEqual(food.themes, ['American', 'Italian']);
});

test('"ride it N times" adds laps of the same ride, labeled, with one Lightning Lane use at most', async () => {
  const mk = (id, lat) => ({ id, name: id.toUpperCase(), status: 'OPERATING', standby: 10, lat, lng: -81.58, llMulti: null, llSingle: null });
  const api = { getLive: async () => [mk('a', 28.42), mk('b', 28.425)], getLocations: async () => ({ center: { lat: 28.42, lng: -81.58 } }) };
  const h = createHandlers({ db: createNullDb(), api, weatherApi: {} });
  const plan = await h.plan({ parkId: 'p', mustDos: ['a', 'b'], repeats: { a: 3, b: 1 }, startMin: 540, endMin: 1260 });
  const rides = plan.steps.filter((s) => s.kind === 'ride');
  assert.equal(rides.length, 4);
  assert.deepEqual(rides.filter((s) => s.rideId === 'a').map((s) => s.lap), [1, 2, 3]);
  assert.ok(rides.every((s) => !s.rideId.includes('#')));
  assert.ok(rides.find((s) => s.lap === 2).name.includes('(ride 2 of 3)'));
  assert.equal(rides.find((s) => s.rideId === 'b').lap, undefined);
});
