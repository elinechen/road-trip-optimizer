// Planner contract V2 invariants. Run: node --test tests/contract.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { plan, InputError, CONTRACT, scoreKey, compareOptions, reasonsOf, solarWindow, pointAt } from '../web/planner.mjs';

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const REAL = read('../web/data/dataset.json');
const SYNTH = read('./fixtures/synthetic-dataset.json');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const near = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance, `${message}: ${a} vs ${b}`);
const edgesOf = (data, key) => data.details[key]?.edges ?? [];
const edgeSeconds = edge => Array.isArray(edge) ? edge[0] : edge.seconds;

function request(route, changes = {}) {
  return {
    route, date: '2027-02-15', start: '14:00', next_start: '09:00', mode: 'major', price_source: 'manual',
    budget: '150', value: '25', review: '0.50', buffer: 60, nights: 1, max_drive: '0', visits: [],
    offers: route.slice(1).map(city => ({ city, hotel: null, price: city === 1 ? '80' : city === 9 ? '130' : '100' })),
    ...changes
  };
}

// Every invariant of the V2 contract, checked on one result.
function checkContract(data, result) {
  assert.equal(result.contract, CONTRACT);
  const keys = result.options.map(option => option.key);
  const byKey = new Map(result.options.map(option => [option.key, option]));

  // Ranking.
  assert.deepEqual([...result.ranked, ...result.unranked].sort(), [...keys].sort());
  assert.equal(result.recommendation, result.ranked[0] ?? null);
  assert.deepEqual(result.ranked, result.options.filter(o => o.eligible).sort(compareOptions).map(o => o.key));
  assert.deepEqual(result.unranked, result.options.filter(o => !o.eligible).sort(compareOptions).map(o => o.key));
  for (const option of result.options) {
    assert.equal(option.rank, option.eligible ? result.ranked.indexOf(option.key) + 1 : null);
    assert.deepEqual(option.reasons, reasonsOf(option));
    assert.equal(option.reasons.length === 0, option.eligible, 'reasons are empty exactly when eligible');
  }
  for (const rejected of result.rejected) assert.equal(rejected.code, 'invalid_local_time');

  // Light runs, one entry per distinct (leg, departure).
  const referenced = new Set(result.options.flatMap(option => option.legs.map(leg => leg.light)));
  assert.equal(referenced.size, result.lights.length, 'every light entry is used by an option');
  const seen = new Set();
  for (const entry of result.lights) {
    const id = entry.leg + '@' + entry.departure;
    assert.ok(!seen.has(id), 'light entries are not duplicated');
    seen.add(id);
  }
  for (const option of result.options) for (const leg of option.legs) {
    const light = result.lights[leg.light];
    assert.ok(light, 'leg.light indexes result.lights');
    assert.equal(light.leg, leg.key);
    assert.equal(light.departure, leg.departure);
    checkLight(data, leg, light);
  }

  // Sun table: every route city, consecutive days from the departure date.
  assert.deepEqual(result.sun.map(row => row.city), result.route);
  const firstDay = result.sun[0].days[0][0];
  for (const row of result.sun) {
    assert.equal(row.days[0][0], firstDay);
    row.days.forEach(([day, sunrise, sunset], index) => {
      if (index) assert.equal(Date.parse(day) - Date.parse(row.days[index - 1][0]), DAY);
      assert.ok(Date.parse(sunrise) < Date.parse(sunset));
      const city = data.cities.find(c => c.id === row.city);
      const [rise, set] = solarWindow(Date.parse(day + 'T00:00:00Z'), city.lat, city.lon);
      near(Date.parse(sunrise), rise, 0.5, 'sunrise stamp');
      near(Date.parse(sunset), set, 0.5, 'sunset stamp');
    });
  }
  return byKey;
}

function checkLight(data, leg, light) {
  const edges = edgesOf(data, leg.key);
  const detailed = leg.coverage === 'detailed';
  assert.equal(light.basis, detailed ? 'estimate' : 'none');
  assert.equal(leg.night_bounds === null, !detailed);
  const { runs } = light;
  assert.ok(runs.length >= 1);
  assert.equal(runs[0][1], 0, 'runs start at departure');
  near(runs.at(-1)[2], leg.seconds, 0.0005, 'runs end at arrival');
  runs.forEach(([state, from, to, p0, p1], index) => {
    assert.ok(['day', 'night', 'unassessed'].includes(state));
    assert.ok(to > from, 'runs have positive length');
    if (index) {
      assert.equal(from, runs[index - 1][2], 'runs touch');
      assert.notEqual(state, runs[index - 1][0], 'adjacent runs differ');
    }
    if (state === 'unassessed') {
      assert.equal(index, runs.length - 1, 'unassessed time is last');
      assert.ok(p0 === null && p1 === null);
    } else {
      assert.ok(0 <= p0 && p0 <= p1 && p1 <= edges.length, 'positions advance inside the geometry');
      if (index) assert.ok(p0 >= (runs[index - 1][4] ?? 0));
    }
  });
  // Totals: exact estimate, never folded into day or night.
  near(light.day_seconds + light.night_seconds + light.unassessed_seconds, leg.seconds, 1e-6, 'totals cover the leg');
  for (const state of ['day', 'night', 'unassessed']) {
    const fromRuns = runs.filter(run => run[0] === state).reduce((s, run) => s + run[2] - run[1], 0);
    near(fromRuns, light[state + '_seconds'], 0.001 * runs.length, state + ' runs match the total');
  }
  if (detailed) {
    const gap = data.details[leg.key].gap;
    near(light.unassessed_seconds, gap, 1e-6, 'unassessed equals the untimed gap');
    near(light.night_seconds, Object.values(leg.road_night).reduce((a, b) => a + b, 0), 1e-6, 'night equals road_night');
    const [low, high] = leg.night_bounds;
    assert.ok(light.night_seconds <= high + 1e-6, 'estimate within the upper bound');
    assert.ok(light.night_seconds + light.unassessed_seconds >= low - 1e-6, 'lower bound reachable with the gap');
  } else {
    assert.deepEqual(runs, [['unassessed', 0, Math.round(leg.seconds * 1000) / 1000, null, null]]);
    assert.equal(light.night_seconds, 0);
    assert.equal(light.unassessed_seconds, leg.seconds);
  }
}

// Independent check of one day/night boundary: recompute the sun at that edge.
function checkBoundary(data, leg, light, kind) {
  const edges = edgesOf(data, leg.key);
  const departure = Date.parse(leg.departure);
  let found = 0;
  for (let i = 1; i < light.runs.length; i++) {
    const [before, after] = [light.runs[i - 1][0], light.runs[i][0]];
    if (!(kind === 'sunset' ? before === 'day' && after === 'night' : before === 'night' && after === 'day')) continue;
    const position = light.runs[i][3];
    const fraction = position - Math.floor(position);
    // A boundary exactly on an edge joint comes from the two edges' own sun windows, not from a sun event.
    if (fraction < 1e-6 || fraction > 1 - 1e-6) continue;
    const index = Math.min(Math.floor(position), edges.length - 1);
    const start = departure + edges.slice(0, index).reduce((s, e) => s + edgeSeconds(e), 0) * 1000;
    const [, lat, lon] = edges[index];
    const day = Math.floor((start - 7 * HOUR) / DAY) * DAY;
    const events = [day, day + DAY].flatMap(d => solarWindow(d, lat, lon));
    const event = events.reduce((best, t) => Math.abs(t - (departure + light.runs[i][1] * 1000)) < Math.abs(best - (departure + light.runs[i][1] * 1000)) ? t : best);
    near(light.runs[i][1], (event - departure) / 1000, 0.0015, kind + ' time at its edge');
    near(position, index + (event - start) / (edgeSeconds(edges[index]) * 1000), 1e-5, kind + ' position inside its edge');
    found++;
  }
  return found;
}

const realCases = [];
const ids = REAL.cities.map(city => city.id);
for (const a of ids) for (const b of ids) if (a !== b) for (const mode of ['day', 'major', 'flexible']) {
  realCases.push(request([a, b], { mode, start: '22:45', budget: '500' }), request([a, b], { mode, start: '05:45', budget: '500' }));
}
for (const nights of [1, 2, 3]) for (const date of ['2027-02-15', '2027-07-15', '2027-12-21']) {
  realCases.push(request([7, 8, 4, 6, 5, 3, 2, 1, 9], { nights, date, budget: '1000' }));
  realCases.push(request([9, 1, 2, 3, 4], { nights, date, start: '16:30', mode: 'flexible', max_drive: '4', budget: '400' }));
}

test('V2 invariants hold on 432 directed-pair cases and 18 multi-night trips (production data)', () => {
  for (const input of realCases) checkContract(REAL, plan(REAL, input));
});

test('V1 fields keep their meaning: recommendation is the first ranked key', () => {
  const result = plan(REAL, request([7, 3, 1, 9], { offers: [{ city: 3, price: '95' }, { city: 1, price: '80' }, { city: 9, price: '165' }] }));
  assert.equal(result.recommendation, '1');
  assert.deepEqual(result.ranked, ['1', '3']);
  assert.deepEqual(result.unranked, ['9']);
  assert.deepEqual(result.options.find(o => o.key === '9').reasons, ['over_budget']);
});

test('sunset and sunrise inside an edge are placed by fraction at that edge', () => {
  let sunsets = 0;
  let sunrises = 0;
  for (const input of [request([7, 1, 9], { start: '16:30' }), request([4, 1, 9], { start: '05:30', date: '2027-06-21' }),
    request([9, 1, 4], { start: '04:30', date: '2027-12-21' }), request([1, 9], { start: '15:30' })]) {
    const result = plan(REAL, input);
    for (const option of result.options) for (const leg of option.legs) {
      sunsets += checkBoundary(REAL, leg, result.lights[leg.light], 'sunset');
      sunrises += checkBoundary(REAL, leg, result.lights[leg.light], 'sunrise');
    }
  }
  assert.ok(sunsets > 0 && sunrises > 0, `found ${sunsets} sunsets and ${sunrises} sunrises`);
});

test('driving across midnight stays one continuous night run', () => {
  const result = plan(REAL, request([9, 1, 4], { start: '22:45', max_drive: '4', mode: 'flexible', offers: [{ city: 1, price: '80' }, { city: 4, price: '100' }] }));
  checkContract(REAL, result);
  const leg = result.options[0].legs[0];
  const states = result.lights[leg.light].runs.map(run => run[0]);
  assert.deepEqual(states, ['night', 'unassessed']);
  assert.ok(Object.keys(result.options[0].daily_drives).length >= 1);
});

test('missing route detail and geometry gaps are reported as unassessed, never as day or night', () => {
  const synthetic = plan(SYNTH, { ...request([7, 1, 9]), price_source: 'demo', offers: [{ city: 1, price: 80 }, { city: 9, price: 130 }] });
  checkContract(SYNTH, synthetic);
  const legs = synthetic.options.flatMap(option => option.legs);
  assert.ok(legs.some(leg => leg.coverage === 'detailed'));
  const copy = structuredClone(REAL);
  copy.details['1-9'] = { ...copy.details['1-9'], edges: [] };
  delete copy.details['7-1'];
  const result = plan(copy, request([7, 1, 9]));
  checkContract(copy, result);
  const kinds = result.options.flatMap(o => o.legs).map(leg => [leg.coverage, result.lights[leg.light].basis]);
  assert.ok(kinds.some(([c, b]) => c === 'matrix_only' && b === 'none'));
  assert.ok(kinds.some(([c, b]) => c === 'geometry_only' && b === 'none'));
  const gapLeg = plan(REAL, request([1, 9])).options[0].legs[0];
  assert.ok(REAL.details['1-9'].gap > 0, 'production leg 1-9 has an untimed gap');
  assert.equal(plan(REAL, request([1, 9])).lights[gapLeg.light].runs.at(-1)[0], 'unassessed');
});

test('ties keep the rc.1 rule: equal status and score fall back to the key', () => {
  const result = plan(REAL, request([4, 3, 2, 1], { mode: 'flexible', value: '0', budget: '500', offers: [3, 2, 1].map(city => ({ city, price: '0' })) }));
  checkContract(REAL, result);
  assert.deepEqual(result.ranked, ['1', '2', '3']);
  assert.ok(new Set(result.options.map(o => o.score)).size === 1);
});

test('no eligible option means no recommendation and a reason for every option', () => {
  for (const input of [request([7, 3, 1, 9], { budget: '10' }), request([7, 1, 9], { max_drive: '1', mode: 'flexible' }),
    request([9, 1, 7], { mode: 'day', start: '16:30', date: '2027-12-21' })]) {
    const result = plan(REAL, input);
    checkContract(REAL, result);
    assert.equal(result.recommendation, null);
    assert.deepEqual(result.ranked, []);
    assert.ok(result.options.every(o => o.rank === null && o.reasons.length));
  }
});

test('blank and invalid prices stop the comparison instead of returning a result', () => {
  for (const price of ['', '8.001', '-1', 'abc']) {
    assert.throws(() => plan(REAL, request([7, 1, 9], { offers: [{ city: 1, price }, { city: 9, price: '130' }] })), InputError);
  }
});

test('DST: skipped or repeated start times fail; a skipped next-day start rejects only that option', () => {
  assert.throws(() => plan(REAL, request([9, 1], { date: '2027-03-14', start: '02:30' })), InputError);
  assert.throws(() => plan(REAL, request([9, 1], { date: '2027-11-07', start: '01:30' })), InputError);
  for (const changes of [{ date: '2027-03-13', next_start: '02:30' }, { date: '2027-11-06', next_start: '01:30' }]) {
    const result = plan(REAL, request([7, 9, 1, 4], { ...changes, nights: 2, budget: '500' }));
    checkContract(REAL, result);
    assert.ok(result.rejected.length > 0);
    assert.ok(result.rejected.every(r => r.code === 'invalid_local_time' && !result.ranked.includes(r.key)));
  }
});

test('nine cities and three nights: 56 options and shared light entries', () => {
  const result = plan(REAL, request([7, 8, 4, 6, 5, 3, 2, 1, 9], { nights: 3, budget: '1000' }));
  checkContract(REAL, result);
  assert.equal(result.options.length, 56);
  assert.ok(result.lights.length < result.options.reduce((s, o) => s + o.legs.length, 0));
});

test('results are deterministic', () => {
  const input = request([7, 8, 4, 6, 5, 3, 2, 1, 9], { nights: 2, budget: '1000', start: '16:30' });
  assert.equal(JSON.stringify(plan(REAL, input)), JSON.stringify(plan(REAL, input)));
});

test('pointAt interpolates along the leg geometry', () => {
  const geometry = REAL.details['1-9'].geometry;
  assert.deepEqual(pointAt(geometry, 0), geometry[0]);
  assert.deepEqual(pointAt(geometry, geometry.length - 1), geometry.at(-1));
  const mid = pointAt(geometry, 2.5);
  near(mid[0], (geometry[2][0] + geometry[3][0]) / 2, 1e-12, 'lon');
  near(mid[1], (geometry[2][1] + geometry[3][1]) / 2, 1e-12, 'lat');
  for (const bad of [null, -0.1, geometry.length, NaN]) assert.throws(() => pointAt(geometry, bad), RangeError);
});

const option = (key, score, status = 'meets') => ({ key, score, status });
const order = list => [...list].sort(compareOptions).map(o => o.key);
const permutations = list => list.length < 2 ? [list] : list.flatMap((x, i) => permutations(list.filter((_, j) => j !== i)).map(rest => [x, ...rest]));

test('ranking: exact and float-noise ties fall back to the option key; meets stays first', () => {
  assert.deepEqual(order([option('2', 100), option('1', 100)]), ['1', '2']);
  assert.deepEqual(order([option('1-2-4', 887.4366666666665), option('1-2-3', 887.4366666666667)]), ['1-2-3', '1-2-4']);
  assert.deepEqual(order([option('1', 5, 'review'), option('9', 500)]), ['9', '1']);
});

test('ranking: near ties and quantization boundaries', () => {
  assert.deepEqual(order([option('1', 10.000002), option('2', 10.000001)]), ['2', '1']);
  assert.equal(scoreKey(10.0000004), scoreKey(10));
  assert.equal(scoreKey(10.0000006), scoreKey(10) + 1);
  assert.ok(Number.isSafeInteger(scoreKey(7e8)));
});

test('ranking: a three-way near-tie chain sorts the same from every input order', () => {
  const chain = [option('c', 1.0000000), option('b', 1.0000006), option('a', 1.0000012)];
  for (const input of permutations(chain)) assert.deepEqual(order(input), ['c', 'a', 'b']);
});

test('ranking: tietop-2455 recommends by the option key, not by float noise', () => {
  const input = request([7, 1, 8, 2, 6, 3], { date: '2027-06-21', start: '08:00', next_start: '08:00', mode: 'flexible', budget: '260', value: '0.07', review: '0', buffer: 0, nights: 3,
    offers: [[1, '1000'], [8, '50'], [2, '100'], [6, '100'], [3, '100']].map(([city, price]) => ({ city, price })) });
  const result = plan(REAL, input);
  checkContract(REAL, result);
  assert.equal(result.recommendation, '8-2-3');
  const [winner, rival] = ['8-2-3', '8-2-6'].map(key => result.options.find(o => o.key === key));
  assert.ok(rival.score < winner.score, 'the raw float order favors 8-2-6');
  assert.equal(scoreKey(rival.score), scoreKey(winner.score));
  assert.deepEqual(plan(REAL, { ...input, offers: [...input.offers].reverse() }).ranked, result.ranked);
});
