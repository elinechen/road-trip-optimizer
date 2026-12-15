import { productCases } from "./product-browser-cases.mjs";
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const { values } = parseArgs({ options: { chrome: { type: 'string' }, out: { type: 'string' }, dataset: { type: 'string' } } });
assert.ok(values.chrome, 'Pass --chrome with a local Chrome or Chromium executable.');
const work = await mkdtemp(join(tmpdir(), 'road-trip-browser-'));
const out = values.out ?? work;
await mkdir(out, { recursive: true });

const root = fileURLToPath(new URL('../web/', import.meta.url));
const datasetBytes = await readFile(values.dataset ?? join(root, '../tests/fixtures/synthetic-dataset.json'));
const dataset = JSON.parse(datasetBytes);
const headers = Object.fromEntries((await readFile(join(root, '_headers'), 'utf8')).split('\n')
  .filter(line => line.startsWith('  ')).map(line => {
    const separator = line.indexOf(':');
    return [line.slice(0, separator).trim(), line.slice(separator + 1).trim()];
  }));
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ...['app', 'client', 'evening', 'format', 'map', 'planner', 'rules', 'worker'].map(name => ['/' + name + '.mjs', [name + '.mjs', 'text/javascript']]),
  ['/style.css', ['style.css', 'text/css']], ['/logo.svg', ['logo.svg', 'image/svg+xml']], ['/data/dataset.json', [null, 'application/json']],
  ['/vendor/leaflet.css', ['vendor/leaflet.css', 'text/css']], ['/vendor/leaflet.js', ['vendor/leaflet.js', 'text/javascript']]
]);
// Serve a tiny local fixture so the attribution stays visible after tiles load.
const mockTile = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN48/YZAAWIAsDpZfkJAAAAAElFTkSuQmCC', 'base64');
const normal = { file: 'ok', worker: 'ok', map: 'ok', tiles: 'blocked' };
let mode = { ...normal };
let requested = new Set();
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const asset = assets.get(path);
  const send = (code, body, type) => res.writeHead(code, { ...headers, 'Content-Type': type, 'Cache-Control': 'no-store' }).end(body);
  requested.add(path);
  if (!asset) return send(404, 'Not found', 'text/plain');
  if ((path === '/data/dataset.json' && mode.file === 'missing')
      || (path === '/worker.mjs' && mode.worker === 'missing')
      || (path.startsWith('/vendor/') && mode.map === 'missing')) return send(503, 'Unavailable', 'text/plain');
  const [name, type] = asset;
  let body = name ? await readFile(join(root, name)) : undefined;
  if (path === '/data/dataset.json' && mode.file === 'ok') body = datasetBytes;
  else if (path === '/data/dataset.json') {
    const data = structuredClone(dataset);
    if (mode.file === 'missing-route') delete data.routes['7-1'];
    if (mode.file === 'mismatched-detail') data.details['7-1'].seconds = data.routes['7-1'].seconds + 10;
    if (mode.file === 'literal') {
      data.hotels.find(a => a.city === 1).name = 'Audit <b> literal & text';
      data.attractions.find(a => a.city === 7 && a.type === 'viewpoint').name = 'Audit <b> literal & text';
    }
    body = JSON.stringify(data);
  }
  if (path === '/vendor/leaflet.js' && mode.map === 'tampered') {
    body = Buffer.concat([body, Buffer.from('\n/* changed during integrity verification */\n')]);
  }
  send(200, body, type);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;

const chrome = spawn(values.chrome, [
  '--headless', '--disable-gpu', '--remote-debugging-pipe', '--user-data-dir=' + join(work, 'chrome'),
  '--disable-background-networking', '--disable-component-update', '--disable-domain-reliability',
  '--disable-sync', '--no-first-run', '--no-default-browser-check', '--disable-features=MediaRouter',
  '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
  'about:blank'
], { env: { PATH: process.env.PATH ?? '', TMPDIR: work }, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });

const diagnostics = [];
chrome.stderr.on('data', data => diagnostics.push(String(data)));
chrome.on('error', error => diagnostics.push(error.message));
const deadline = setTimeout(() => {
  console.error('Browser tests timed out.', diagnostics.slice(-3));
  chrome.kill();
  server.close();
  process.exit(2);
}, 120_000);
let sequence = 0, receive = '', session;
const decoder = new StringDecoder();
const pending = new Map();
let tileRequests = 0;
const capturedErrors = [];
const consoleErrors = [];
const resourceErrors = new Map();

function cdp(method, params = {}, tab = session) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, ...(tab && { sessionId: tab }) }) + '\0');
  });
}

chrome.stdio[4].on('data', bytes => {
  receive += decoder.write(bytes);
  let end;
  while ((end = receive.indexOf('\0')) >= 0) {
    const msg = JSON.parse(receive.slice(0, end));
    receive = receive.slice(end + 1);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
    if (msg.method === 'Fetch.requestPaused') {
      const { requestId, request } = msg.params;
      const url = new URL(request.url);
      let action;
      if (url.origin === origin) {
        action = cdp('Fetch.continueRequest', { requestId });
      } else if (url.hostname === 'tile.openstreetmap.org' && (mode.tiles === 'mock' || (mode.tiles === 'mixed' && tileRequests % 2 === 0))) {
        tileRequests++;
        action = cdp('Fetch.fulfillRequest', {
          requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'image/png' }],
          body: mockTile.toString('base64')
        });
      } else {
        if (url.hostname === 'tile.openstreetmap.org') tileRequests++;
        action = cdp('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' });
      }
      action.catch(error => diagnostics.push(error.message));
    }
    if (msg.method === 'Runtime.exceptionThrown') capturedErrors.push(msg.params.exceptionDetails.text);
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') consoleErrors.push(msg.params.args.map(a => a.type));
    if (msg.method === 'Network.loadingFailed' && msg.params.errorText !== 'net::ERR_ABORTED') {
      const key = msg.params.type + ' ' + msg.params.errorText;
      resourceErrors.set(key, (resourceErrors.get(key) ?? 0) + 1);
    }
  }
});

async function evaluate(expression) {
  const response = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
  return response.result.value;
}

async function until(expression) {
  for (let i = 0; i < 100; i++) {
    if (await evaluate(expression)) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Condition did not occur: ' + expression);
}

async function navigate(ready = true) {
  const result = await cdp('Page.navigate', { url: origin + '/' });
  assert.equal(result.errorText, undefined);
  await until("document.readyState === 'complete' && !!document.querySelector('#run')");
  if (ready) await until("document.querySelector('#status').textContent === 'Comparison complete.'");
}

const click = selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
const dimensions = (width, height, mobile = false) =>
  cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
async function screenshot(name) {
  const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(join(out, name + '.png'), Buffer.from(data, 'base64'));
}
const results = {};
async function test(name, run) {
  mode = { ...normal };
  requested = new Set();
  try { results[name] = { passed: true, detail: await run() }; }
  catch (error) { results[name] = { passed: false, detail: error.message }; }
  console.log(name, JSON.stringify(results[name]));
}

try {
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' }, null);
  ({ sessionId: session } = await cdp('Target.attachToTarget', { targetId, flatten: true }, null));
  await cdp('Page.enable');
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `
    const originalPost = Worker.prototype.postMessage;
    const originalAdd = Worker.prototype.addEventListener;
    window.qaPlanRequests = 0;
    Worker.prototype.postMessage = function(message, ...args) {
      if (message.type === 'plan') window.qaPlanRequests++;
      return originalPost.call(this, message, ...args);
    };
    Worker.prototype.addEventListener = function(type, listener, options) {
      if (type === 'message' && typeof listener === 'function') {
        const originalListener = listener;
        listener = event => window.qaDelayMs
          ? setTimeout(() => originalListener.call(this, event), window.qaDelayMs)
          : originalListener.call(this, event);
      }
      return originalAdd.call(this, type, listener, options);
    };
    Object.defineProperty(window, 'L', {
      configurable: true,
      set(library) {
        Object.defineProperty(window, 'L', { value: library, configurable: true, writable: true });
        if (!library?.map) return;
        const createMap = library.map;
        library.map = (...args) => (window.qaMap = createMap(...args));
      }
    });
  ` });

  await cdp('Runtime.enable');
  await cdp('Network.enable');
  await cdp('Performance.enable');
  await cdp('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*' }] });

  if (!values.dataset) {
  await test('desktop_default_worker_and_no_external_map_requests', async () => {
    await dimensions(1440, 960);
    const before = tileRequests;
    await navigate();
    assert.match(await evaluate("document.querySelector('#results h3').textContent"), /Preferred itinerary: Kingman/);
    assert.ok(requested.has('/worker.mjs') && requested.has('/data/dataset.json'));
    assert.equal(tileRequests, before);
    const layout = await evaluate(`({
      columns: getComputedStyle(document.querySelector('.workspace')).gridTemplateColumns,
      width: document.documentElement.clientWidth, content: document.documentElement.scrollWidth,
      lines: document.querySelectorAll('#map polyline').length
    })`);
    assert.equal(layout.columns.split(' ').length, 2);
    assert.equal(layout.width, layout.content);
    assert.equal(layout.lines, 2);
    await screenshot('desktop');
    return layout;
  });

  for (const width of [390, 320]) {
    await test('mobile_' + width + '_no_overflow', async () => {
      await dimensions(width, 844, true);
      await navigate();
      const layout = await evaluate(`({
        columns: getComputedStyle(document.querySelector('.workspace')).gridTemplateColumns,
        width: document.documentElement.clientWidth, content: document.documentElement.scrollWidth
      })`);
      assert.equal(layout.columns.split(' ').length, 1);
      assert.equal(layout.width, width);
      assert.equal(layout.content, width);
      await screenshot('mobile-' + width);
      if (width === 390) {
        await evaluate("document.querySelector('.map-panel').scrollIntoView()");
        await screenshot('mobile-390-map-results');
      }
      return layout;
    });
  }

  for (const width of [1440, 390, 320]) {
    await test('street_map_attribution_stays_within_its_control_' + width, async () => {
      mode.tiles = 'mock';
      await dimensions(width, width === 1440 ? 900 : 844, width < 1440);
      await navigate();
      await click('#liveToggle');
      await until("document.querySelector('.leaflet-tile-loaded')?.naturalWidth > 0");
      const map = await evaluate(`(() => {
        const panel = document.querySelector('#liveMap');
        const control = panel.querySelector('.leaflet-control-attribution');
        const badge = control.querySelector('.leaflet-attribution-flag');
        const badgeSize = badge.getBoundingClientRect();
        const frame = panel.getBoundingClientRect();
        const position = control.getBoundingClientRect();
        const overlay = panel.querySelector('.leaflet-overlay-pane svg');
        return {
          badgeWidth: badgeSize.width, badgeHeight: badgeSize.height,
          badgeDisplay: getComputedStyle(badge).display,
          overlayHeight: overlay.getBoundingClientRect().height,
          leaflet: control.querySelector('a[href^="https://leafletjs.com"]').textContent.trim(),
          osm: control.querySelector('a[href="https://www.openstreetmap.org/copyright"]').textContent,
          viewportWidth: document.documentElement.scrollWidth,
          creditFits: position.left >= frame.left - 1 && position.right <= frame.right + 1
            && position.top >= frame.top && position.bottom <= frame.bottom + 1
        };
      })()`);
      assert.ok(map.badgeWidth > 0 && map.badgeWidth <= 24 && map.badgeHeight > 0 && map.badgeHeight <= 16,
        'Leaflet flag must stay icon sized. Actual geometry ' + JSON.stringify(map));
      assert.notEqual(map.badgeDisplay, 'block');
      assert.ok(map.overlayHeight > 0);
      assert.equal(map.leaflet, 'Leaflet');
      assert.equal(map.osm, 'OpenStreetMap');
      assert.ok(map.creditFits);
      assert.ok(map.viewportWidth <= width);
      return map;
    });
  }

  await test('trip_settings_scroll_without_hiding_the_compare_button', async () => {
    await dimensions(1440, 900);
    await navigate();
    await click('[data-go=plan]'); // the form lives in the Plan view
    const desktop = await evaluate(`(() => {
      document.querySelectorAll('.step').forEach(section => { section.open = true; });
      const form = document.querySelector('.controls form');
      const body = form.querySelector('.form-fields');
      const run = document.querySelector('#run');
      const before = run.getBoundingClientRect();
      const canScroll = body.scrollHeight > body.clientHeight;
      body.scrollTop = body.scrollHeight;
      const after = run.getBoundingClientRect();
      const reachesLastField = document.querySelector('#review').getBoundingClientRect().bottom
        <= body.getBoundingClientRect().bottom + 1;
      return { canScroll, scrollTop: body.scrollTop, reachesLastField,
        buttonInViewport: before.top >= 0 && before.bottom <= innerHeight && after.bottom <= innerHeight };
    })()`);
    assert.ok(desktop.canScroll && desktop.scrollTop > 0 && desktop.reachesLastField && desktop.buttonInViewport);
    for (const width of [390, 320]) {
      await dimensions(width, 844, true);
      await navigate();
      await click('[data-go=plan]');
      const mobile = await evaluate(`(() => {
        document.querySelectorAll('.step').forEach(section => { section.open = true; });
        const body = document.querySelector('.form-fields');
        const run = document.querySelector('#run');
        run.scrollIntoView({ block: 'center' });
        const rect = run.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, height: innerHeight, scroll: scrollY,
          noNestedScroll: body.scrollHeight <= body.clientHeight + 1, width: document.documentElement.scrollWidth };
      })()`);
      assert.ok(mobile.noNestedScroll && mobile.scroll > 0 && mobile.top >= 0 && mobile.bottom <= mobile.height);
      assert.equal(mobile.width, width);
      assert.equal(await evaluate("document.querySelector('#run').disabled"), false);
    }
    return desktop;
  });

  await test('custom_route_visit_and_budget', async () => {
    await dimensions(1440, 960);
    await navigate();
    await evaluate(`(() => {
      document.querySelector('#add').click();
      const stop = document.querySelectorAll('#route select')[2];
      stop.value = '4';
      stop.dispatchEvent(new Event('change', { bubbles: true }));
      const visit = document.querySelector('#visits input[aria-label$="visit minutes"]:enabled');
      visit.value = '47';
      visit.dispatchEvent(new Event('input', { bubbles: true }));
      const budget = document.querySelector('#budget');
      budget.value = '2';
      budget.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await click('#run');
    await until("document.querySelector('#status').textContent === 'Comparison complete.'");
    assert.match(await evaluate("document.querySelector('#routeTitle').textContent"), /Kingman → Flagstaff → Las Vegas/);
    assert.match(await evaluate("document.querySelector('#results').textContent"), /47 min · Your visit duration/);
    assert.match(await evaluate("document.querySelector('#results h3').textContent"), /No eligible itinerary/);
  });

  await test('unavailable_map_assets_keep_outline', async () => {
    mode.map = 'missing';
    await navigate();
    await click('#liveToggle');
    await until("document.querySelector('#mapStatus').textContent.includes('Street map unavailable')");
    assert.equal(await evaluate("document.querySelector('#outlineWrap').hidden"), false);
  });

  await test('modified_vendor_asset_rejected_by_sri', async () => {
    mode.map = 'tampered';
    await navigate();
    const before = tileRequests;
    await click('#liveToggle');
    await until("document.querySelector('#mapStatus').textContent.includes('Street map unavailable')");
    assert.equal(await evaluate("typeof window.L"), 'undefined');
    assert.equal(tileRequests, before);
  });

  await test('all_tile_failures_automatically_restore_outline', async () => {
    await navigate();
    const before = tileRequests;
    await click('#liveToggle');
    await until("document.querySelector('#mapStatus').textContent.includes('Showing the offline outline')");
    assert.ok(tileRequests > before);
    assert.equal(await evaluate("window.L.version"), '1.9.4');
    assert.equal(await evaluate("document.querySelector('#outlineWrap').hidden"), false);
    return { blockedTileRequests: tileRequests - before };
  });

  await test('partial_tile_failure_clears_after_a_successful_zoom', async () => {
    mode.tiles = 'mixed';
    await navigate();
    await click('#liveToggle');
    await until("document.querySelector('#mapStatus').textContent.includes('Some tiles failed')");
    assert.ok(await evaluate("!document.querySelector('#liveMap').hidden && !!document.querySelector('.leaflet-tile-loaded')"));
    mode.tiles = 'mock';
    await click('.leaflet-control-zoom-in');
    await until("!document.querySelector('#mapStatus').textContent.includes('Some tiles failed')");
    assert.equal(await evaluate("document.querySelector('#outlineWrap').hidden"), true);
  });

  await test('already_loaded_trip_can_be_replanned_during_network_loss', async () => {
    await navigate();
    const network = { latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
    await cdp('Network.emulateNetworkConditions', { ...network, offline: true });
    try {
      await evaluate(`(() => {
        const budget = document.querySelector('#budget');
        budget.value = '79.99';
        budget.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await click('#run');
      await until("document.querySelector('#status').textContent === 'Comparison complete.'");
      assert.equal(await evaluate("document.querySelector('#results h3').textContent"), 'No eligible itinerary');
    } finally {
      await cdp('Network.emulateNetworkConditions', { ...network, offline: false });
    }
  });

  await test('failed_catalog_can_be_retried', async () => {
    mode.file = 'missing';
    await navigate(false);
    await until("!document.querySelector('#retry').hidden");
    assert.equal(await evaluate("document.querySelector('#run').disabled"), true);
    mode.file = 'ok';
    await click('#retry');
    await until("document.querySelector('#status').textContent === 'Comparison complete.'");
  });

  await test('missing_matrix_has_data_error_message', async () => {
    mode.file = 'missing-route';
    await navigate(false);
    await until("document.querySelector('#status').textContent.includes('Trip data is unavailable')");
    assert.match(await evaluate("document.querySelector('#results').textContent"), /A required route is unavailable/);
  });

  await test('worker_failure_has_retry', async () => {
    mode.worker = 'missing';
    await navigate(false);
    await until("!document.querySelector('#retry').hidden");
    mode.worker = 'ok';
    await click('#retry');
    await until("document.querySelector('#status').textContent === 'Comparison complete.'");
  });

  await test('catalog_values_render_as_text_under_csp', async () => {
    mode.file = 'literal';
    await navigate();
    const evidence = await evaluate(`({
      labels: document.querySelector('#visits').textContent,
      hotels: document.querySelector('#offers').textContent,
      unexpected: !!document.querySelector('#visits b, #offers b')
    })`);
    assert.match(evidence.labels, /Audit <b> literal/);
    assert.match(evidence.hotels, /Audit <b> literal/);
    assert.equal(evidence.unexpected, false);
    const response = await fetch(origin);
    assert.match(response.headers.get('content-security-policy'), /worker-src 'self'/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await fetch(origin + '/database/road_trip.db')).status, 404);
  });

  }
  await productCases({ dataset, test, cdp, evaluate, click, modeFor: fields => Object.assign(mode, fields),
    dimensions, navigate, until, screenshot });
  await writeFile(join(out, 'browser-results.json'), JSON.stringify({
    browser: (await cdp('Browser.getVersion', {}, null)).product, source: dataset.source, results, runtimeExceptions: capturedErrors.length,
    consoleErrors: consoleErrors.length, interceptedResourceErrors: Object.fromEntries(resourceErrors)
  }, null, 2));
  if (Object.values(results).some(result => !result.passed) || capturedErrors.length) process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  chrome.kill();
  server.close();
}
