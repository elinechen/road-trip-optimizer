import { plan } from '../web/planner.mjs';
import { readFile } from 'node:fs/promises';
// Worker client reliability and result wording. Run: node --test tests/client.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { plannerClient, CONTRACT, TIMEOUTS } from '../web/client.mjs';
import { rejectionText, recommendationText, ADVISORY_TEXT } from '../web/format.mjs';
import { reasonsOf, advisoriesOf, demoPrice } from '../web/rules.mjs';
import { demoPrice as plannerDemoPrice } from '../web/planner.mjs';

const GOOD = { contract: CONTRACT, options: [], rejected: [], ranked: [], unranked: [], lights: [], sun: [] };
const CATALOG = { cities: [], attractions: [], hotels: [], geometry: {} };

function harness(options = {}) {
  const made = [];
  const create = () => {
    if (options.failStart?.(made.length)) { made.push(null); throw new Error('blocked'); }
    const worker = {
      sent: [], terminated: false, listeners: {},
      addEventListener(type, fn) { this.listeners[type] = fn; },
      postMessage(message) { if (options.failPost?.()) throw new Error('clone'); this.sent.push(message); },
      terminate() { this.terminated = true; },
      reply(data) { this.listeners.message({ data }); },
      crash(type = 'error') { this.listeners[type]({}); }
    };
    made.push(worker);
    return worker;
  };
  return { made, client: plannerClient(create) };
}

test('request ids match replies, in any order', async () => {
  const { made, client } = harness();
  const [a, b] = [client.plan({ n: 1 }), client.plan({ n: 2 })];
  const [first, second] = made[0].sent;
  assert.notEqual(first.id, second.id);
  assert.equal(made.length, 1);
  made[0].reply({ id: second.id, result: { ...GOOD, tag: 2 } });
  made[0].reply({ id: first.id, result: { ...GOOD, tag: 1 } });
  assert.equal((await a).tag, 1);
  assert.equal((await b).tag, 2);
  assert.equal(client.pending(), 0);
});

test('unknown, repeated and empty replies are ignored', async () => {
  const { made, client } = harness();
  const request = client.plan({});
  made[0].reply({ id: 999, result: GOOD });
  made[0].reply(undefined);
  assert.equal(client.pending(), 1);
  made[0].reply({ id: made[0].sent[0].id, result: GOOD });
  made[0].reply({ id: made[0].sent[0].id, problem: { kind: 'data', message: 'late' } });
  assert.deepEqual(await request, GOOD);
});

test('InputError and DataUnavailable pass through and keep the worker', async () => {
  const { made, client } = harness();
  for (const problem of [{ kind: 'input', message: 'Bad price.' }, { kind: 'data', message: 'No route.' }]) {
    const request = client.plan({});
    made[0].reply({ id: made[0].sent.at(-1).id, problem });
    await assert.rejects(request, problem);
  }
  assert.equal(made.length, 1);
  assert.equal(made[0].terminated, false);
});

test('a crash rejects everything pending, and the retry uses a new worker', async () => {
  for (const type of ['error', 'messageerror']) {
    const { made, client } = harness();
    const requests = [client.catalog(), client.plan({})];
    made[0].crash(type);
    for (const request of requests) await assert.rejects(request, { kind: 'data', message: /could not start/ });
    assert.equal(client.pending(), 0);
    assert.ok(made[0].terminated);
    const retry = client.plan({});
    assert.equal(made.length, 2);
    made[0].reply({ id: made[1].sent[0].id, result: { ...GOOD, tag: 'stale' } });
    made[0].crash();
    assert.equal(client.pending(), 1, 'events from the replaced worker are ignored');
    made[1].reply({ id: made[1].sent[0].id, result: GOOD });
    assert.deepEqual(await retry, GOOD);
  }
});

test('a worker that cannot start or cannot take the message rejects cleanly and recovers', async () => {
  let blocked = true;
  const start = harness({ failStart: () => blocked });
  await assert.rejects(start.client.plan({}), { kind: 'data' });
  blocked = false;
  const request = start.client.plan({});
  start.made[1].reply({ id: start.made[1].sent[0].id, result: GOOD });
  assert.deepEqual(await request, GOOD);
  const post = harness({ failPost: () => true });
  await assert.rejects(post.client.plan({}), { kind: 'data' });
  assert.equal(post.client.pending(), 0);
});

test('a wrong contract version or shape is refused and the worker is replaced', async () => {
  for (const [method, result, message] of [['plan', { options: [] }, /out of date/], ['plan', { ...GOOD, contract: 1 }, /out of date/],
    ['plan', null, /temporarily unavailable/], ['catalog', {}, /temporarily unavailable/]]) {
    const { made, client } = harness();
    const request = client[method]({});
    const other = client.plan({});
    made[0].reply({ id: made[0].sent[0].id, result });
    await assert.rejects(request, { kind: 'data', message });
    await assert.rejects(other, { kind: 'data' });
    assert.ok(made[0].terminated);
    assert.equal(client.pending(), 0);
  }
  const { made, client } = harness();
  const catalog = client.catalog();
  made[0].reply({ id: made[0].sent[0].id, result: CATALOG });
  assert.deepEqual(await catalog, CATALOG);
});

test('rejection reasons, advisories and the recommendation text stay separate', () => {
  const eligible = { within_budget: true, daily_ok: true, status: 'review' };
  assert.deepEqual(reasonsOf(eligible), []);
  assert.deepEqual(advisoriesOf(eligible), ['night_review']);
  assert.equal(ADVISORY_TEXT.night_review, 'Review the modeled night driving');
  const both = { within_budget: false, daily_ok: false, status: 'review', daily_drives: { '2027-02-15': 3 * 3600 + 30 } };
  assert.deepEqual(reasonsOf(both), ['over_budget', 'over_daily_limit']);
  assert.deepEqual(advisoriesOf(both), ['night_review']);
  assert.equal(rejectionText('over_budget', both, 3), 'Over budget');
  assert.equal(rejectionText('over_daily_limit', both, 3), 'Exceeds the daily driving limit by 30.0 sec');
  assert.equal(rejectionText('after_dark', both, 0), 'The model estimates driving after dark');
  assert.equal(rejectionText('dark_unverified', both, 0), 'Daylight is uncertain with the available route data');
  assert.match(recommendationText({ status: 'meets' }), /meets your driving preference/);
  assert.match(recommendationText({ status: 'review' }), /no eligible plan fully meets/);
});

test('demo price has one source and the planner re-exports it', () => {
  assert.equal(plannerDemoPrice, demoPrice);
  assert.deepEqual([1, 9, 4].map(demoPrice), [80, 130, 100]);
});

test('a request that never gets an answer times out, clears pending and allows a retry', async () => {
  const made = [];
  const client = plannerClient(() => {
    const listeners = {};
    const worker = { sent: [], terminated: false, addEventListener: (type, fn) => { listeners[type] = fn; },
      postMessage: message => worker.sent.push(message), terminate: () => { worker.terminated = true; },
      reply: data => listeners.message({ data }) };
    made.push(worker);
    return worker;
  }, { catalog: 1000, plan: 20 });
  const catalog = client.catalog();
  made[0].reply({ id: made[0].sent[0].id, result: CATALOG });
  await catalog;
  await assert.rejects(client.plan({}), { kind: 'data', message: /too long/ });
  assert.equal(client.pending(), 0);
  assert.equal(made[0].terminated, true);
  const retry = client.plan({});
  made[0].reply({ id: made[1].sent[0].id, result: { ...GOOD, tag: 'late' } });
  made[1].reply({ id: made[1].sent[0].id, result: { ...GOOD, tag: 'fresh' } });
  assert.equal((await retry).tag, 'fresh');
  assert.equal(made.length, 2);
});

test('the catalog and a plan have separate time limits', () => {
  assert.ok(TIMEOUTS.catalog > TIMEOUTS.plan && TIMEOUTS.plan >= 10_000);
});

test('a plan missing anything the page draws from is refused', async () => {
  const option = { key: '1', reasons: [], stays: [], timeline: [], legs: [{ light: 0 }] };
  const full = { ...GOOD, options: [option], ranked: ['1'], lights: [{ runs: [] }], sun: [{ city: 1, days: [] }] };
  for (const broken of [{ lights: undefined }, { sun: undefined }, { sun: [{}] }, { lights: [{}] }, { lights: [] },
    { ranked: ['2'] }, { ranked: [] }, { options: [{ ...option, reasons: undefined }] }]) {
    const { made, client } = harness();
    const request = client.plan({});
    made[0].reply({ id: made[0].sent[0].id, result: { ...full, ...broken } });
    await assert.rejects(request, { kind: 'data' });
  }
  const { made, client } = harness();
  const request = client.plan({});
  made[0].reply({ id: made[0].sent[0].id, result: full });
  assert.deepEqual(await request, full);
});

test('the evening clock draws the planner night runs and picks the sunset on the local calendar day', async () => {
  const { dayRow } = await import('../web/evening.mjs');
  const data = JSON.parse(await readFile(new URL('./fixtures/synthetic-dataset.json', import.meta.url)));
  const result = plan(data, { route: [7, 1, 9], date: '2027-06-15', start: '18:00', next_start: '09:00', nights: 1,
    budget: 1000, mode: 'flexible', value: 25, review: .5, max_drive: 0, buffer: 0, price_source: 'demo', visits: [],
    offers: [1, 9].map(city => ({ city, hotel: null, price: demoPrice(city) })) });
  for (const option of result.options) {
    for (let day = 1; day <= Math.max(...option.timeline.map(e => e.day)); day++) {
      const row = dayRow(result, option, day, -420);
      const night = row.spans.filter(s => s.kind === 'night').reduce((n, s) => n + (s.to - s.from) * 3600, 0);
      const expected = option.legs.filter(l => l.day === day).reduce((n, l) => n + result.lights[l.light].night_seconds, 0);
      assert.ok(Math.abs(night - expected) < .01, `night seconds ${night} vs ${expected}`);
      assert.equal(row.sunsetStamp.slice(0, 10), row.endStamp.slice(0, 10));
    }
  }
});
