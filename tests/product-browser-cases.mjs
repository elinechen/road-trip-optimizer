import assert from 'node:assert/strict';

const WIDTHS = [1920, 1440, 1280, 768, 430, 390, 375, 320];

export async function productCases(qa) {
  const { dataset, test, cdp, evaluate, click, modeFor, dimensions, navigate, until, screenshot } = qa;
  const generated = dataset.source === 'osm_extract';
  const real = generated || dataset.source === 'private_osm_osrm';
  const knownGeometry = ids => ids.slice(1).map((city, i) => dataset.details[ids[i] + '-' + city]).filter(Boolean);
  const cityBy = new Map(dataset.cities.map(city => [city.id, city]));
  const ids = [...cityBy.keys()];
  const geo = id => [cityBy.get(id).lat, cityBy.get(id).lon];
  const price = id => ({ 1: 80, 9: 130 }[id] ?? 100);
  async function provideLodgingTotals() {
    if (!generated) return;
    await evaluate(`(() => {
      const cities = [...document.querySelectorAll('#route select')].slice(1);
      for (const [index, input] of [...document.querySelectorAll('#offers input[type=number]')].entries()) {
        if (input.value) continue;
        input.value = {1: 80, 9: 130}[cities[index].value] ?? 100;
        input.dispatchEvent(new Event('input', {bubbles: true}));
      }
    })()`);
  }
  async function openPlanner() {
    if (!generated) { await navigate(); return; }
    await navigate(false);
    await until("document.querySelector('#status').textContent === 'Enter lodging totals to compare itineraries.'");
  }
  const init = async () => {
    await dimensions(1440, 900);
    await openPlanner();
    await click('[data-go=plan]'); // the form lives in the Plan view
    if (generated) {
      await provideLodgingTotals();
      await compare();
    }
  };
  const compare = async () => {
    await provideLodgingTotals();
    await click('#run');
    await until("document.querySelector('#status').textContent === 'Comparison complete.'");
    await click('[data-go=plan]'); // back to the form, as a visitor editing the trip would
  };
  const heading = () => evaluate("document.querySelector('#results h3')?.textContent ?? ''");
  const timeline = () => evaluate("[...document.querySelectorAll('#results .event')].map(e=>e.textContent).join(' | ')");

  async function fill(selector, value, event = 'input') {
    return evaluate(`(() => {
      const field = document.querySelector(${JSON.stringify(selector)});
      field.closest('details') && (field.closest('details').open = true);
      field.value = ${JSON.stringify(String(value))};
      field.dispatchEvent(new Event(${JSON.stringify(event)}, { bubbles: true }));
      return field.value;
    })()`);
  }
  async function setRoute(wanted) {
    const current = await evaluate("[...document.querySelectorAll('#route select')].map(e => +e.value)");
    while (current.length > wanted.length) {
      await click('#route .city-row:nth-child(2) button');
      current.splice(1, 1);
    }
    while (current.length < wanted.length) {
      await click('#add');
      current.splice(current.length - 1, 0, ids.find(id => !current.includes(id)));
    }
    for (let i = 0; i < wanted.length; i++) {
      if (current[i] === wanted[i]) continue;
      const swap = current.indexOf(wanted[i]);
      if (swap >= 0) {
        const spare = ids.find(id => !current.includes(id));
        if (!spare) throw new Error('A nine-city permutation needs a shorter test route first.');
        await fill('#route .city-row:nth-child(' + (swap + 1) + ') select', spare, 'change');
        current[swap] = spare;
      }
      await fill('#route .city-row:nth-child(' + (i + 1) + ') select', wanted[i], 'change');
      current[i] = wanted[i];
    }
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#route select')].map(e=>+e.value)"), wanted);
    await provideLodgingTotals();
  }

  async function live() {
    await click('#liveToggle');
    await until("document.querySelector('.leaflet-tile-loaded')?.naturalWidth > 0");
  }
  async function readMarkers(route) {
    return evaluate(`(() => {
      const map = window.qaMap;
      const host = document.querySelector('#liveMap');
      const origin = host.getBoundingClientRect();
      const controls = [...host.querySelectorAll('.leaflet-control-zoom, .leaflet-control-attribution')]
        .map(control => control.getBoundingClientRect());
      return [...document.querySelectorAll('.city-pin')].map((pin, i) => {
        const marker = pin.getBoundingClientRect();
        const glyph = document.createRange();
        glyph.selectNodeContents(pin.querySelector('span'));
        const number = glyph.getBoundingClientRect();
        const target = map.latLngToContainerPoint(${JSON.stringify(route.map(geo))}[i]);
        return { text: pin.textContent, label: pin.getAttribute('aria-label'), anchorX: marker.x + marker.width/2 - origin.x - host.clientLeft - target.x,
          anchorY: marker.y + marker.height/2 - origin.y - host.clientTop - target.y,
          dx: number.x + number.width/2 - (marker.x + marker.width/2),
          dy: number.y + number.height/2 - (marker.y + marker.height/2),
          x: target.x, y: target.y, mapWidth: origin.width, mapHeight: origin.height,
          display: getComputedStyle(pin).display, zIndex: +getComputedStyle(pin.parentElement).zIndex,
          coversControl: controls.some(r => marker.left < r.right && marker.right > r.left
            && marker.top < r.bottom && marker.bottom > r.top) };
      });
    })()`);
  }
  function assertMarkers(markers, route, inFrame = false) {
    assert.equal(markers.length, route.length);
    for (const [i, marker] of markers.entries()) {
      assert.equal(marker.text, String(i + 1));
      assert.equal(marker.label, 'Stop ' + (i + 1) + ', ' + cityBy.get(route[i]).name);
      assert.equal(marker.display, 'grid');
      assert.ok(marker.zIndex >= 600);
      assert.ok(Math.abs(marker.dx) <= 1 && Math.abs(marker.dy) <= 1 && Math.abs(marker.anchorX) <= 1.01 && Math.abs(marker.anchorY) <= 1.01, JSON.stringify(marker));
      if (inFrame) {
        assert.ok(marker.x >= 11 && marker.y >= 11 && marker.x <= marker.mapWidth - 11 && marker.y <= marker.mapHeight - 11,
          'Reference point is outside usable map bounds: ' + JSON.stringify(marker));
        assert.equal(marker.coversControl, false, 'Map control covers stop ' + marker.text);
      }
    }
  }

  for (const width of WIDTHS) {
    await test('product_map_and_readability_' + width, async () => {
      modeFor({ tiles: 'mock' });
      await dimensions(width, width > 900 ? 960 : 844, width <= 768);
      await openPlanner();
      const layout = await evaluate(`(() => {
        const r = document.querySelector('#outlineWrap').getBoundingClientRect();
        const heading = document.querySelector('h1');
        const status = document.querySelector('#status');
        return { width: document.documentElement.scrollWidth, mapHeight: r.height,
          readyMs: Math.round(performance.now()), fontSize: parseFloat(getComputedStyle(heading).fontSize), status: status.textContent,
          copy: document.querySelector('#resultProvenance').textContent };
      })()`);
      assert.ok(layout.width <= width && layout.mapHeight >= 250 && layout.fontSize >= 30);
      assert.equal(layout.status, generated ? 'Enter lodging totals to compare itineraries.' : 'Comparison complete.');
      if (generated) {
        assert.equal(await evaluate("document.querySelector('#price_source').closest('label').hidden"), true);
        assert.ok(await evaluate("[...document.querySelectorAll('#offers input[type=number]')].every(e => e.value === '')"));
        await compare();
      }
      const firstComparisonMs = await evaluate("Math.round(performance.now())");
      assert.match(layout.copy, generated ? /OSRM drive estimates from/ : real ? /Archived OSRM drive estimates/ : /synthetic route data/);
      await live();
      const markers = await readMarkers([7, 1, 9]);
      assertMarkers(markers, [7, 1, 9], true);
      const credit = await evaluate(`(() => {
        const flag = document.querySelector('.leaflet-attribution-flag').getBoundingClientRect();
        return { text: document.querySelector('.leaflet-control-attribution').textContent,
          flag: [flag.width, flag.height], legs: document.querySelectorAll('.routed-leg').length,
          status: document.querySelector('#mapStatus').textContent };
      })()`);
      assert.match(credit.text, /Leaflet.*OpenStreetMap contributors/);
      assert.deepEqual(credit.flag, [12, 8]);
      assert.equal(credit.legs, real ? 2 : 0);
      assert.match(credit.status, generated ? /OSRM road geometry/ : real ? /Archived OSRM geometry/ : /Street geometry unavailable/);
      if ([1440, 390, 320].includes(width)) {
        if (width <= 768) await evaluate("document.querySelector('.map-panel').scrollIntoView()");
        await screenshot((real ? 'private' : 'synthetic') + '-markers-' + width);
      }
      await click('#liveToggle');
      assert.equal(await evaluate("document.querySelector('#outlineWrap').hidden"), false);
      const browserMemory = cdp
        ? (await cdp('Performance.getMetrics')).metrics.find(m => m.name === 'JSHeapUsedSize')?.value
        : undefined;
      return { readyMs: layout.readyMs, firstComparisonMs, mainThreadHeapBytes: browserMemory, width: layout.width, mapHeight: layout.mapHeight, markerOffsets: markers.map(({ dx, dy }) => [dx, dy]), ...credit };
    });
  }

  await test('product_map_zoom_pan_resize_and_changed_route', async () => {
    modeFor({ tiles: 'mock' });
    await init();
    const attraction = dataset.attractions.find(place => place.city === 7 && place.type === 'viewpoint');
    const lodging = dataset.hotels.find(place => place.city === 1);
    await fill('#offers .offer:first-child select', lodging.id, 'change');
    // Real trips start with no visits picked, so pick the one this case needs.
    await evaluate(`(() => {
      const row = [...document.querySelectorAll('#visits .visit-row')].find(r => r.querySelector('label').textContent.startsWith(${JSON.stringify(attraction.name)}));
      const check = row.querySelector('input[type=checkbox]');
      if (!check.checked) check.click();
    })()`);
    await live();
    const marker = await evaluate(`(() => {
      const map = window.qaMap;
      const paths = [];
      const points = {};
      map.eachLayer(layer => {
        if (layer.options?.className === 'routed-leg') paths.push(layer.getLatLngs().map(p => [p.lng, p.lat]));
        if (layer.options?.className?.startsWith('route-')) (points[layer.options.className] ??= []).push([
          layer.getLatLng().lat, layer.getLatLng().lng, layer.getPopup().getContent().querySelector('strong').textContent
        ]);
      });
      return { paths, points, zoom: map.getZoom() };
    })()`);
    assert.ok(marker.points['route-attraction'].some(p => p[0] === attraction.lat && p[1] === attraction.lon && p[2] === attraction.name));
    assert.deepEqual(marker.points['route-lodging'], [[lodging.lat, lodging.lon, lodging.name]]);
    if (real) {
      assert.equal(marker.paths.length, 2);
      assert.deepEqual(marker.paths, ['7-1', '1-9'].map(key => dataset.details[key].geometry));
    } else assert.equal(marker.paths.length, 0);
    await evaluate(`(async () => {
      const completed = new Promise(resolve => window.qaMap.once('zoomend', resolve));
      document.querySelector('.leaflet-control-zoom-in').click();
      await completed;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    })()`);
    assert.equal(await evaluate("window.qaMap.getZoom()"), marker.zoom + 1);
    assertMarkers(await readMarkers([7, 1, 9]), [7, 1, 9]);
    const pan = await evaluate(`(() => {
      const map = window.qaMap;
      const before = map.getCenter().lng;
      map.panBy([45, 0], { animate: false });
      return map.getCenter().lng - before;
    })()`);
    assert.ok(pan > 0);
    assertMarkers(await readMarkers([7, 1, 9]), [7, 1, 9]);
    await dimensions(320, 844, true);
    await until("window.qaMap.getSize().x < 320");
    assertMarkers(await readMarkers([7, 1, 9]), [7, 1, 9], true);
    await setRoute([7, 8, 9]);
    assertMarkers(await readMarkers([7, 8, 9]), [7, 8, 9], true);
    assert.equal(await evaluate("document.querySelectorAll('.route-lodging').length"), 0);
    assert.equal(await evaluate("document.querySelectorAll('.routed-leg').length"), real ? knownGeometry([7, 8, 9]).length : 0);
    assert.match(await evaluate("document.querySelector('#mapStatus').textContent"), generated ? /OSRM road geometry/ : /Street geometry unavailable/);
    assert.match(await evaluate("document.querySelector('#mapStatus').textContent"), /Zoom in to separate nearby stops/);
    return { referencePoints: 3, projectedOverlayDirections: marker.paths.length, originalZoom: marker.zoom };
  });

  await test('product_route_create_modify_remove_and_1_2_3_nights', async () => {
    await init();
    await click('#add');
    assert.match(await evaluate("document.querySelector('#routeTitle').textContent"), /Kingman → Seligman/);
    await fill('#route .city-row:nth-child(3) select', 4, 'change');
    assert.equal(await evaluate("document.activeElement.value"), '4');
    await fill('#route .city-row:nth-child(3) select', 9, 'change');
    assert.match(await evaluate("document.querySelector('#status').textContent"), /Choose distinct cities/);
    assert.equal(await evaluate("document.querySelector('#route .city-row:nth-child(3) select').value"), '4');
    await fill('#mode', 'flexible');
    await fill('#budget', '1000');
    for (const [nights, count] of [[1, 3], [2, 3], [3, 1]]) {
      await fill('#nights', nights);
      await compare();
      assert.equal(await evaluate("document.querySelectorAll('#results .card').length"), count);
      assert.match(await heading(), /^Preferred itinerary:/);
    }
    assert.match(await heading(), /Kingman → Flagstaff → Las Vegas/);
    await click('#route .city-row:nth-child(3) button');
    assert.equal(await evaluate("document.activeElement.value"), '9');
    await evaluate("document.querySelector('#form').reportValidity()");
    await click('#run');
    await until("document.querySelector('#results').textContent.includes('one candidate city per requested night')");
    return { candidateCounts: [3, 3, 1], duplicateRejected: true };
  });

  await test('product_visit_search_filter_duration_and_manual_hotel_totals', async () => {
    await init();
    const attraction = dataset.attractions.find(place => place.city === 7 && place.type === 'viewpoint');
    const hotel = dataset.hotels.find(place => place.city === 1);
    await fill('#search', 'not an actual attraction');
    assert.match(await evaluate("document.querySelector('#visits').textContent"), /No attractions match/);
    await fill('#search', attraction.name);
    await fill('#kind', 'museum', 'change');
    assert.match(await evaluate("document.querySelector('#visits').textContent"), /No attractions match/);
    await fill('#kind', 'viewpoint', 'change');
    assert.ok((await evaluate("document.querySelector('#visits').textContent")).includes(attraction.name));
    const visit = '#visits .visit-row:first-of-type input[type=number]';
    if (await evaluate("document.querySelector('#visits input[type=checkbox]').checked === false")) await click('#visits input[type=checkbox]');
    await fill(visit, 0);
    assert.equal(await evaluate("document.querySelector('#form').checkValidity()"), false);
    await fill(visit, 75);
    await fill('#price_source', 'manual', 'change');
    await fill('#offers .offer:first-child select', hotel.id, 'change');
    await fill('#offers .offer:first-child input[type=number]', '91.23');
    await fill('#offers .offer:nth-child(2) input[type=number]', '250');
    await fill('#budget', '91.23');
    await fill('#mode', 'flexible');
    await compare();
    assert.match(await heading(), /Kingman/);
    assert.match(await timeline(), /75 min · Your visit duration/);
    assert.ok((await timeline()).includes(hotel.name));
    assert.match(await evaluate("document.querySelector('#results .result-hero').textContent"), /\$91\.23/);
    await fill('#budget', '91.22');
    await compare();
    assert.equal(await heading(), 'No eligible itinerary');
    assert.match(await evaluate("document.querySelector('#results .card').textContent"), /Over budget/);
  });

  await test('custom_hotel_name_and_manual_price_no_invented_marker', async () => {
    modeFor({tiles: 'mock'});
    await init();
    await fill('#price_source', 'manual', 'change');
    await fill('#offers .offer:first-child select', 'custom', 'change');
    const customInput = '#offers .offer:first-child input[type=text]';
    assert.equal(await evaluate("document.querySelector('#form').checkValidity()"), false);
    const name = 'Outside Catalog <b> Hotel';
    await fill(customInput, name);
    await fill('#offers .offer:first-child input[type=number]', '82.37');
    await fill('#offers .offer:nth-child(2) input[type=number]', '201');
    await fill('#budget', '82.37');
    await fill('#mode', 'flexible');
    await compare();
    assert.match(await heading(), /Kingman/);
    assert.ok((await timeline()).includes(name));
    assert.equal(await evaluate("document.querySelector('#results b')"), null);
    await live();
    assert.equal(await evaluate("document.querySelectorAll('.route-lodging').length"), 0);
    assertMarkers(await readMarkers([7, 1, 9]), [7, 1, 9], true);
    if (!generated) await fill('#price_source', 'demo', 'change');
    else await fill('#offers .offer:first-child select', '', 'change');
    assert.equal(await evaluate("document.querySelector('#offers .offer:first-child input[type=text]').disabled"), true);
    return { budget: 82.37, textOnly: true, lodgingMarkers: 0 };
  });

  await test('product_night_preferences_and_daily_limit', async () => {
    await init();
    await fill('#start', '19:00');
    await fill('#mode', 'day');
    await compare();
    assert.equal(await heading(), 'No eligible itinerary');
    assert.match(await evaluate("document.querySelector('#results').textContent"), /driving after dark/);
    await fill('#mode', 'major');
    await compare();
    assert.match(await heading(), /^Preferred itinerary/);
    assert.match(await evaluate("document.querySelector('#results').textContent"), /Review the modeled night driving/);
    await fill('#mode', 'flexible');
    await fill('#max_drive', '0.01');
    await compare();
    assert.equal(await heading(), 'No eligible itinerary');
    assert.match(await evaluate("document.querySelector('#results').textContent"), /Exceeds the daily driving limit/);
    await fill('#max_drive', '24');
    await compare();
    assert.match(await heading(), /^Preferred itinerary/);
    await setRoute([1, 2]);
    const routeSeconds = dataset.routes['1-2'].seconds;
    const nearLimit = ((Math.ceil(routeSeconds / 36) - 1) / 100).toFixed(2);
    await fill('#max_drive', nearLimit);
    await compare();
    assert.equal(await heading(), 'No eligible itinerary');
    assert.match(await evaluate("document.querySelector('#results').textContent"), /Exceeds the daily driving limit by [\d.]+ sec/);
  });

  await test('product_DST_midnight_cross_timezone_and_candidate_isolation', async () => {
    await init();
    await setRoute([9, 1]);
    await fill('#mode', 'flexible');
    await fill('#date', '2027-03-14');
    await fill('#start', '02:30');
    await click('#run');
    await until("document.querySelector('#results').textContent.includes('skipped or repeated')");
    await fill('#date', '2027-11-07');
    assert.equal(await evaluate("document.querySelector('#status').classList.contains('error')"), false);
    await fill('#start', '01:30');
    await click('#run');
    await until("document.querySelector('#results').textContent.includes('skipped or repeated')");
    await fill('#date', '2027-02-15');
    await fill('#start', '23:45');
    await compare();
    assert.match(await evaluate("[...document.querySelectorAll('#results .event time')].map(e=>e.dateTime).join(' | ')"),
      /2027-02-15T[\d:.]+-08:00.*2027-02-16T[\d:.]+-07:00/);
    await setRoute([7, 9, 1]);
    await fill('#date', '2027-03-13');
    await fill('#start', '14:00');
    await fill('#next_start', '02:30');
    await compare();
    assert.match(await evaluate("document.querySelector('#results').textContent"), /Las Vegas was skipped/);
    assert.match(await heading(), /Kingman/);
  });

  await test('product_rapid_changes_and_repeated_submit', async () => {
    await init();
    const initial = await evaluate('window.qaPlanRequests');
    await evaluate('window.qaDelayMs = 200');
    await click('#run');
    await fill('#budget', '20');
    await fill('#budget', '21');
    await fill('#budget', '22');
    await evaluate("document.querySelector('#form').requestSubmit(); document.querySelector('#form').requestSubmit()");
    assert.equal(await evaluate('window.qaPlanRequests'), initial + 1);
    assert.match(await evaluate("document.querySelector('#status').textContent"), /Inputs changed/);
    await until("!document.querySelector('#run').disabled");
    assert.match(await heading(), /^$/);
    await compare();
    assert.equal(await heading(), 'No eligible itinerary');
    assert.equal(await evaluate('window.qaPlanRequests'), initial + 2);
  });

  await test('product_nine_city_mobile_boundary_and_56_combinations', async () => {
    modeFor({ tiles: 'mock' });
    await dimensions(320, 844, true);
    await openPlanner();
    for (let i = 0; i < 6; i++) await click('#add');
    const route = await evaluate("[...document.querySelectorAll('#route select')].map(e=>+e.value)");
    assert.equal(new Set(route).size, 9);
    assert.equal(await evaluate("document.querySelector('#add').disabled"), true);
    await fill('#mode', 'flexible');
    await fill('#budget', '1000');
    await fill('#nights', '3');
    await compare();
    assert.equal(await evaluate("document.querySelectorAll('#results .card').length"), 56);
    assert.equal(await evaluate("document.documentElement.scrollWidth"), 320);
    await live();
    assertMarkers(await readMarkers(route), route, true);
    assert.match(await evaluate("document.querySelector('#mapStatus').textContent"), /Zoom in to separate nearby stops/);
    return { cityPins: 9, combinations: 56 };
  });

  await test('missing_road_keeps_the_map_without_inventing_geometry', async () => {
    modeFor({ file: 'missing-route', tiles: 'mock' });
    await dimensions(1440, 900);
    if (generated) {
      await openPlanner();
      await provideLodgingTotals();
      await click('#run');
    } else await navigate(false);
    await until("document.querySelector('#results').textContent.includes('A required route is unavailable')");
    await live();
    assert.equal(await evaluate("document.querySelectorAll('.routed-leg').length"), real ? 1 : 0);
    assert.match(await evaluate("document.querySelector('#mapStatus').textContent"), /Street geometry unavailable/);
  });

  await test('product_linked_snapshot_mismatch_is_rejected', async () => {
    modeFor({ file: 'mismatched-detail' });
    await dimensions(1440, 900);
    await navigate(false);
    await until("document.querySelector('#status').textContent.includes('does not match')");
    assert.equal(await evaluate("document.querySelector('#run').disabled"), true);
    assert.equal(await evaluate("document.querySelector('#liveToggle').disabled"), true);
  });

  if (generated) {
    await test('real_first_trip_lodging_and_primary_action_are_reachable', async () => {
      await dimensions(1440, 900);
      await openPlanner();
      const desktop = await evaluate(`(() => {
        const fields = document.querySelector('.form-fields');
        const action = document.querySelector('#run');
        const original = action.getBoundingClientRect();
        fields.scrollTop = fields.scrollHeight;
        const scrolled = action.getBoundingClientRect();
        return { scroll: fields.scrollTop, fixed: original.y === scrolled.y,
          actionInView: scrolled.top >= 0 && scrolled.bottom <= innerHeight,
          lodgingOpen: document.querySelector('#offers').closest('details').open };
      })()`);
      assert.ok(desktop.scroll > 0 && desktop.fixed && desktop.actionInView && desktop.lodgingOpen);
      await dimensions(390, 844, true);
      await openPlanner();
      const mobile = await evaluate(`(() => {
        const action = document.querySelector('#run');
        action.scrollIntoView({ block: 'center' });
        const rect = action.getBoundingClientRect();
        return { documentScrolled: scrollY > 0, inView: rect.top >= 0 && rect.bottom <= innerHeight,
          hitsAction: action.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)) };
      })()`);
      assert.ok(mobile.documentScrolled && mobile.inView && mobile.hitsAction);
      await compare();
      assert.match(await heading(), /^Preferred itinerary:/);
      return { desktop, mobile };
    });
    await test('real_catalog_and_worker_failures_can_recover', async () => {
      await dimensions(1440, 900);
      for (const problem of ['file', 'worker']) {
        modeFor({[problem]: 'missing'});
        await navigate(false);
        await until("!document.querySelector('#retry').hidden");
        assert.equal(await evaluate("document.querySelector('#run').disabled"), true);
        modeFor({[problem]: 'ok'});
        await click('#retry');
        await until("document.querySelector('#status').textContent === 'Enter lodging totals to compare itineraries.'");
        await compare();
      }
    });
    await test('real_route_and_comparison_survive_tile_failure', async () => {
      await init();
      await click('#liveToggle');
      await until("document.querySelector('#mapStatus').textContent.includes('Showing the offline outline')");
      assert.equal(await evaluate("document.querySelector('#outlineWrap').hidden"), false);
      assert.equal(await evaluate("document.querySelectorAll('#map polyline').length"), 2);
      await fill('#budget', '79.99');
      await compare();
      assert.equal(await heading(), 'No eligible itinerary');
    });
    await test('real_las_vegas_strip_lodging_by_name_and_exact_coordinates', async () => {
      modeFor({ tiles: 'mock' });
      await init();
      const hotel = dataset.hotels.find(place => place.city === 9 && /treasure island/i.test(place.name));
      assert.ok(hotel, 'The pinned dataset must contain a matching Las Vegas listing');
      await setRoute([1, 9]);
      await fill('#offers select', hotel.id, 'change');
      await fill('#mode', 'flexible');
      await compare();
      assert.ok((await timeline()).includes(hotel.name));
      await live();
      assert.deepEqual(await evaluate(`(() => {
        const markers = [];
        window.qaMap.eachLayer(layer => {
          if (layer.options?.className === 'route-lodging') {
            const point = layer.getLatLng();
            markers.push([point.lat, point.lng]);
          }
        });
        return markers;
      })()`), [[hotel.lat, hotel.lon]]);
      return { hotel: hotel.name, markerFromCatalog: true };
    });
  }

  if (real) {
    await test('private_all_72_directions_render_in_the_planning_UI', async () => {
      modeFor({ tiles: 'mock' });
      await init();
      await setRoute([7, 9]);
      await fill('#mode', 'flexible');
      await fill('#budget', '1000');
      await live();
      let verified = 0;
      for (const a of ids) for (const b of ids) {
        if (a === b) continue;
        await setRoute([a, b]);
        await compare();
        const key = a + '-' + b;
        const now = await evaluate(`(() => ({
          route: document.querySelector('#routeTitle').textContent,
          result: document.querySelector('#results h3').textContent,
          line: document.querySelector('#results .card details:last-child li').textContent,
          cards: document.querySelectorAll('#results .card').length
        }))()`);
        assert.equal(now.route, cityBy.get(a).name + ' → ' + cityBy.get(b).name);
        assert.equal(now.result, 'Preferred itinerary: ' + cityBy.get(b).name);
        assert.ok(now.cards === 1 && now.line.includes((dataset.routes[key].meters / 1609.344).toFixed(1) + ' mi'), JSON.stringify(now));
        assert.match(now.line, dataset.details[key]?.edges?.length ? /Modeled night driving/ : /modeled distance and drive time only/);
        const actual = await evaluate(`(() => {
          const paths = [];
          window.qaMap.eachLayer(layer => {
            if (layer.options?.className === 'routed-leg') paths.push(layer.getLatLngs().map(({lng, lat}) => [lng, lat]));
          });
          return paths;
        })()`);
        assert.deepEqual(actual, dataset.details[key] ? [dataset.details[key].geometry] : [], key);
        verified++;
      }
      return { directedRoutes: verified, detailed: Object.keys(dataset.details).length, matrixOnly: 72 - Object.keys(dataset.details).length };
    });

    await test('private_all_216_worker_calculations_and_golden_detailed_cases', async () => {
      await init();
      const points = ids.flatMap(a => ids.filter(b => a !== b).flatMap(b => ['day', 'major', 'flexible'].map(mode => [a, b, mode])));
      const inputs = points.map(([a, b, mode]) => ({
        route: [a, b], mode, date: '2027-02-15', start: '22:45', next_start: '09:00',
        price_source: generated ? 'manual' : 'demo', budget: 1000, value: 25, review: .5, buffer: 0, max_drive: 0, visits: [],
        offers: [{ city: b, hotel: null, price: price(b) }]
      }));
      for (const route of [[7, 1], [1, 9]]) {
        const target = route[1];
        inputs.push({ ...inputs[0], start: '08:00', route, offers: [{ city: target, hotel: null, price: price(target) }] });
      }
      const result = await evaluate(`(async () => {
        const worker = new Worker('/worker.mjs', { type: 'module' });
        const inputs = ${JSON.stringify(inputs)};
        return await new Promise((resolve, reject) => {
          const entries = new Array(inputs.length);
          let received = 0;
          worker.addEventListener('message', ({ data }) => {
            if (data.problem) { worker.terminate(); reject(new Error(data.problem.message)); return; }
            const r = data.result;
            const option = r.options[0];
            entries[data.id] = { leg: option.legs[0], drives: option.daily_drives, status: option.status,
              price: option.price_cents, recommended: r.recommendation };
            if (++received === inputs.length) { worker.terminate(); resolve(entries); }
          });
          inputs.forEach((input, id) => worker.postMessage({ id, type: 'plan', input }));
        });
      })()`);
      for (const [i, [a, b, mode]] of points.entries()) {
        const item = result[i];
        const key = a + '-' + b;
        const cached = dataset.routes[key];
        assert.equal(item.leg.key, key);
        assert.equal(item.leg.seconds, cached.seconds);
        assert.equal(item.leg.meters, cached.meters);
        assert.equal(Date.parse(item.leg.arrival) - Date.parse(item.leg.departure), Math.round(cached.seconds * 1000));
        assert.equal(item.leg.departure.slice(-6), a === 9 ? '-08:00' : '-07:00');
        assert.equal(item.leg.arrival.slice(-6), b === 9 ? '-08:00' : '-07:00');
        assert.ok(Math.abs(Object.values(item.drives).reduce((x,y)=>x+y,0) - cached.seconds) < .001);
        assert.equal(item.price, price(b)*100);
        assert.equal(item.recommended, mode === 'day' ? null : String(b));
        if (dataset.details[key]?.edges?.length) {
          assert.ok(item.leg.night_bounds.every(seconds => Math.abs(seconds - cached.seconds) <= .001));
          const unknown = dataset.details[key].edges.reduce((total, edge) => total + (
            (edge.lighting ?? edge[4]) === 'unknown' ? (edge.seconds ?? edge[0]) : 0), 0);
          assert.ok(Math.abs(item.leg.lighting_unknown - unknown) < .001);
        } else assert.equal(item.leg.night_bounds, null);
      }
      for (const morning of result.slice(points.length)) {
        assert.deepEqual(morning.leg.night_bounds, [0, 0]);
        assert.equal(morning.status, 'meets');
      }
      return { decisions: points.length, independentMorningChecks: 2 };
    });
  }
}
