import { demoPrice, advisoriesOf } from './rules.mjs';
import { plannerClient } from './client.mjs';
import { usd, duration, dayText, clockText, zoneText, nightText, rejectionText, ADVISORY_TEXT, recommendationText } from './format.mjs';
import { eveningClock, EVENING_KEY } from './evening.mjs';
import { routeMap } from './map.mjs';

const $ = id => document.getElementById(id);
const form = $('form');
const node = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};
const label = (text, input) => {
  const element = node('label', text);
  element.append(input);
  return element;
};
const button = (text, action) => {
  const element = node('button', text, 'quiet');
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
};
const select = (options, selected) => {
  const element = node('select');
  for (const [value, text] of options) {
    const option = node('option', text);
    option.value = value;
    element.append(option);
  }
  element.value = selected;
  return element;
};
const number = (value, min, max, step = 1) => {
  const input = node('input');
  Object.assign(input, { type: 'number', value, min, max, step, required: true });
  return input;
};
const checkbox = (text, checked) => {
  const input = node('input');
  input.type = 'checkbox';
  input.checked = checked;
  const element = node('label', undefined, 'checkbox');
  element.append(input, document.createTextNode(text));
  return [element, input];
};
function when(text, withDay = true, zoneName = '') {
  const element = node('time', (withDay ? dayText(text) + ', ' : '') + clockText(text));
  element.dateTime = text;
  if (zoneName) element.append(node('span', ' ' + zoneName, 'offset'));
  return element;
}

const planner = plannerClient();

let catalog;
let cities;
let route = [];
const visits = new Map();
const offers = new Map();
let result;
let revision = 0;
let focused;
let busy = false;
let comparedLimit = 0; // daily limit in hours of the comparison on screen
let beforeExample; // the visitor's own inputs while the example trip is loaded
let drawClock; // redraws the evening clock of the comparison on screen
const CUSTOM_LODGING = 'custom';
const city = id => cities.get(id);
const status = (text, problem = false) => {
  $('status').textContent = text;
  $('status').classList.toggle('error', problem);
};
const typeName = kind => kind[0].toUpperCase() + kind.slice(1).replaceAll('_', ' ');
const activeOffer = id => offers.get(id)?.enabled;

function mapInputs() {
  return {
    cities: route.map(city),
    synthetic: catalog.source === 'synthetic_demo',
    generated: catalog.source === 'osm_extract',
    geometry: catalog.geometry,
    overnight: focused ? focused.stays.map(stay => stay.city) : [],
    attractions: catalog.attractions.filter(place => visits.has(place.id) && route.includes(place.city)),
    hotels: catalog.hotels.filter(place => route.slice(1).some(id => activeOffer(id) && offers.get(id).hotel === place.id)),
    // Night runs of the plan on screen, straight from the planner.
    lights: focused ? focused.legs.map(leg => result.lights[leg.light]) : []
  };
}
const map = routeMap(mapInputs);

const narrow = matchMedia('(max-width: 560px)');
narrow.addEventListener('change', () => describeTrip());

// The trip itself is the page title.
function describeTrip() {
  if (!catalog || !route.length) return;
  $('title').textContent = city(route[0]).name + ' to ' + city(route.at(-1)).name;
  const via = route.slice(1, -1).map(id => city(id).name);
  const nights = Number($('nights').value);
  // Phones get one short line; the cities go last because the map lists them too.
  const short = narrow.matches;
  const stops = via.length ? 'via ' + via.join(', ') : 'Direct';
  const parts = [$('date').value ? (short ? dayText($('date').value).replace(/^[^,]*, /, '') : dayText($('date').value)) : 'No date',
    $('start').value ? (short ? '' : 'leave ') + clockText('0000-00-00T' + $('start').value) : 'no start time',
    nights + (nights === 1 ? ' night' : ' nights')];
  if (short) parts.push(...($('budget').value !== '' ? ['$' + $('budget').value] : []), stops);
  else parts.unshift(stops);
  if (!short && $('budget').value !== '') parts.push('$' + $('budget').value + ' lodging budget');
  $('tripFacts').textContent = parts.join(' · ');
}

const HEADINGS = { plan: 'Compare overnight plans', compare: 'Compare overnight plans', journey: 'Your journey' };

function setView(view, { top = false } = {}) {
  const changed = document.body.dataset.view !== view;
  document.body.dataset.view = view;
  for (const tab of document.querySelectorAll('[data-go]')) {
    if (tab.dataset.go === view) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  $('results-heading').textContent = HEADINGS[view];
  if (view === 'journey') openJourney();
  if (top) window.scrollTo(0, 0);
  if (!changed) return;
  map.resize();
  drawClock?.();
}

// The journey shows one plan: the one on the map, or the closest one when none is recommended.
function openJourney() {
  // With no recommendation, the first listed plan goes on the map and clock too.
  if (!focused && plans.length) showPlan(plans[0]);
  const cards = [...$('results').querySelectorAll('.card')];
  const chosen = cards.find(card => card.dataset.key === focused?.key);
  const itinerary = chosen?.querySelector('.itinerary');
  if (itinerary) {
    itinerary.build();
    itinerary.open = true;
  }
  const pick = $('journeyPick');
  if (pick && chosen) pick.value = chosen.dataset.key;
}

function refreshMap() {
  describeTrip();
  $('routeTitle').textContent = route.map(id => city(id).name).join(' → ');
  map.draw();
}

function stale() {
  revision++;
  if (result || busy || $('status').classList.contains('error')) {
    status('Inputs changed. Compare again when ready.');
    $('results').replaceChildren(node('p', 'Compare again to see results for your updated trip.', 'panel hint'));
    result = undefined;
    drawClock = undefined;
    plans = [];
    if (focused) {
      focused = undefined;
      map.draw();
    }
  }
  describeTrip();
  $('visitCount').textContent = visits.size ? '(' + visits.size + ' selected)' : '';
}

function rebuild() {
  for (const entry of catalog.attractions) {
    if (!route.includes(entry.city)) visits.delete(entry.id);
  }
  renderRoute();
  renderVisits();
  renderOffers();
  stale();
  map.reset();
  refreshMap();
}

function renderRoute() {
  $('route').replaceChildren();
  for (const [index, id] of route.entries()) {
    const row = node('div', undefined, 'city-row');
    const control = select(catalog.cities.map(c => [c.id, c.name]), id);
    control.addEventListener('change', () => {
      const value = Number(control.value);
      if (route.includes(value)) {
        control.value = id;
        status('Choose distinct cities.', true);
        return;
      }
      route[index] = value;
      rebuild();
      $('route').querySelectorAll('select')[index].focus();
    });
    row.append(label(index === 0 ? 'Origin' : index === route.length - 1 ? 'Destination' : 'Stop ' + index, control));
    if (index > 0 && index < route.length - 1) {
      const remove = button('×', () => {
        route.splice(index, 1);
        rebuild();
        $('route').querySelectorAll('select')[Math.min(index, route.length - 1)].focus();
      });
      remove.setAttribute('aria-label', 'Remove stop ' + index + ', ' + city(id).name);
      row.append(remove);
    }
    $('route').append(row);
  }
  $('add').disabled = route.length === catalog.cities.length;
}

function renderVisits() {
  const search = $('search').value.trim().toLowerCase();
  const kind = $('kind').value;
  const container = $('visits');
  container.replaceChildren();
  for (const id of route) {
    const choices = catalog.attractions.filter(a => a.city === id && a.name.toLowerCase().includes(search) && (!kind || a.type === kind));
    if (!choices.length) continue;
    container.append(node('h3', city(id).name));
    for (const place of choices) {
      const row = node('div', undefined, 'visit-row');
      const name = place.name + (place.same_name ? ' #' + place.id : '');
      const [checkLabel, check] = checkbox(name, visits.has(place.id));
      const minutes = number(visits.get(place.id) ?? place.minutes, 1, 1440);
      minutes.disabled = !check.checked;
      minutes.setAttribute('aria-label', name + ' visit minutes');
      check.addEventListener('change', () => {
        minutes.disabled = !check.checked;
        if (check.checked) visits.set(place.id, Number(minutes.value));
        else visits.delete(place.id);
        stale();
        refreshMap();
      });
      minutes.addEventListener('input', () => {
        visits.set(place.id, Number(minutes.value));
        stale();
      });
      row.append(checkLabel, minutes);
      container.append(row);
    }
  }
  if (!container.children.length) container.append(node('p', 'No attractions match these filters.', 'hint'));
}

function renderOffers() {
  const container = $('offers');
  container.replaceChildren();
  const demo = $('price_source').value === 'demo';
  for (const id of route.slice(1)) {
    if (!offers.has(id)) offers.set(id, { enabled: true, hotel: null, price: '', customName: '' });
    const offer = offers.get(id);
    const row = node('div', undefined, 'offer');
    const [checkLabel, check] = checkbox(city(id).name, offer.enabled);
    const choices = [['', 'City-level stay']];
    if (!demo) choices.push([CUSTOM_LODGING, 'Enter a custom hotel name']);
    choices.push(...catalog.hotels.filter(h => h.city === id).map(h => [h.id, h.name + (h.same_name ? ' #' + h.id : '')]));
    const hotel = select(choices, demo && offer.hotel === CUSTOM_LODGING ? '' : (offer.hotel ?? ''));
    const cost = number(demo ? demoPrice(id) : offer.price, 0, 100_000, '.01');
    const customName = node('input');
    Object.assign(customName, { type: 'text', value: offer.customName, maxLength: 100, required: true });
    const customField = label('Custom hotel name', customName);
    customField.append(node('small', 'Routing stays at the city reference point. This hotel has no map pin.', 'hint'));
    function syncFields() {
      hotel.disabled = cost.disabled = !offer.enabled;
      const custom = !demo && offer.hotel === CUSTOM_LODGING;
      customField.hidden = !custom;
      customName.disabled = !custom || !offer.enabled;
    }
    cost.readOnly = demo;
    if (!demo) cost.placeholder = 'With taxes';
    syncFields();
    check.addEventListener('change', () => {
      offer.enabled = check.checked;
      syncFields();
      stale();
      refreshMap();
    });
    hotel.addEventListener('change', () => {
      offer.hotel = hotel.value === CUSTOM_LODGING ? CUSTOM_LODGING : (hotel.value ? Number(hotel.value) : null);
      syncFields();
      stale();
      refreshMap();
    });
    customName.addEventListener('input', () => {
      offer.customName = customName.value;
      stale();
    });
    cost.addEventListener('input', () => {
      offer.price = cost.value;
      stale();
    });
    row.append(checkLabel, label(catalog.source === 'synthetic_demo' ? 'Optional demo hotel' : 'Optional OSM lodging listing', hotel), customField,
      label(demo ? 'Fictional city price (USD)' : beforeExample ? 'Example price, not a live rate (USD)' : 'Your one-night total (USD)', cost));
    container.append(row);
  }
}

function metric(name, value) {
  const box = node('div', undefined, 'metric');
  const strong = node('strong');
  strong.append(value);
  box.append(node('small', name), strong);
  return box;
}

// Rejection reasons first, then advisories that do not reject the plan.
const reasonsFor = option => [
  ...option.reasons.map(code => rejectionText(code, option, comparedLimit)),
  ...advisoriesOf(option).map(code => ADVISORY_TEXT[code])
];

const statusLabel = option => reasonsFor(option).join(' · ') || 'Fits the selected preference in this model';
const tone = option => !option.eligible ? 'blocked' : option.status === 'meets' ? 'meets' : 'review';
const chip = option => node('span', { meets: 'Meets your preference', review: 'Eligible, review night driving', blocked: 'Not eligible' }[tone(option)], 'chip ' + tone(option));
const overnight = option => option.stays.map(s => city(s.city).name).join(' → ');
const lodgingLabel = () => beforeExample ? 'Illustrative lodging total' : result.price_source === 'demo' ? 'Fictional lodging total' : 'Your lodging total';
const zone = (stamp, id) => zoneText(stamp, city(id).state);
const clockAt = (stamp, id) => clockText(stamp) + ' ' + zone(stamp, id);

function driveBar(option, scale) {
  const svgNS = 'http://www.w3.org/2000/svg';
  const wrap = node('div', undefined, 'drive-split');
  const chart = document.createElementNS(svgNS, 'svg');
  chart.setAttribute('viewBox', '0 0 100 8');
  chart.setAttribute('preserveAspectRatio', 'none');
  chart.setAttribute('aria-hidden', 'true');
  let x = 0;
  for (const [seconds, name] of [[option.drive_today, 'before'], [option.drive_tomorrow, 'after']]) {
    const width = seconds / scale * 100;
    const bar = document.createElementNS(svgNS, 'rect');
    for (const [key, value] of Object.entries({ x, y: 0, width: Math.max(0, width - .6), height: 8, class: name })) bar.setAttribute(key, value);
    chart.append(bar);
    x += width;
  }
  const key = node('p', undefined, 'split-key');
  key.append(node('span', 'Before first stay ' + duration(option.drive_today), 'before'),
    node('span', 'After first stay ' + duration(option.drive_tomorrow), 'after'));
  wrap.append(chart, key);
  return wrap;
}

function difference(option, preferred) {
  const parts = [];
  const price = option.price_cents - preferred.price_cents;
  parts.push(price ? usd(Math.abs(price)) + (price < 0 ? ' less' : ' more') + ' for lodging' : 'Same lodging total');
  const later = option.drive_tomorrow - preferred.drive_tomorrow;
  parts.push(Math.round(Math.abs(later) / 60) ? duration(Math.abs(later)) + (later < 0 ? ' less' : ' more') + ' driving after the first stay' : 'same driving after the first stay');
  return 'Compared with the recommended plan: ' + parts.join(', ') + '.';
}

const EVENT_KINDS = { start: 'Depart', drive: 'Drive', visit: 'Visit', buffer: 'Break', stay: 'Overnight, estimated arrival' };

// The whole trip in a few plain sentences, ahead of the step-by-step list.
function story(option) {
  const first = option.timeline[0];
  const sentences = [`Leave ${city(result.route[0]).name} on ${dayText(first.time)} at ${clockAt(first.time, first.city)}.`];
  for (const [index, stay] of option.stays.entries()) {
    sentences.push(`${index ? 'Then reach' : 'Reach'} ${city(stay.city).name} for the night at about ${clockAt(stay.arrival, stay.city)}.`);
  }
  const end = result.route.at(-1);
  if (option.finish !== option.stays.at(-1).arrival) sentences.push(`Finish in ${city(end).name} on ${dayText(option.finish)} at about ${clockAt(option.finish, end)}.`);
  if (option.timeline.some(entry => entry.kind === 'visit')) sentences.push('Visit times are estimates and opening hours are not checked.');
  return node('p', sentences.join(' '), 'story');
}

function timelineFor(option) {
  const itinerary = node('div');
  itinerary.append(story(option));
  let segment = 0;
  let drives = 0;
  let list;
  let shownZone; // named at the first entry and again whenever the clock changes
  for (const entry of option.timeline) {
    if (segment !== entry.day) {
      segment = entry.day;
      list = node('ol', undefined, 'timeline');
      itinerary.append(node('p', 'Trip segment ' + segment + ' · ' + dayText(entry.time), 'timeline-heading'), list);
    }
    const item = node('li', undefined, 'event ' + entry.kind);
    const time = node('div', undefined, 'event-time');
    const entryZone = zone(entry.time, entry.city);
    time.append(when(entry.time, false, entryZone === shownZone ? '' : entryZone));
    shownZone = entryZone;
    const body = node('div', undefined, 'event-body');
    body.append(node('small', EVENT_KINDS[entry.kind] ?? entry.kind, 'event-kind'), node('strong', entry.name));
    const provenance = entry.source === 'user_override' ? 'Your visit duration' : entry.source ? 'Estimated visit duration' : '';
    const detail = [entry.minutes === undefined ? '' : (entry.kind === 'drive' ? duration(entry.minutes * 60) : Math.round(entry.minutes) + ' min'), provenance].filter(Boolean).join(' · ');
    if (detail) body.append(node('small', detail));
    if (entry.arrival) {
      const arrive = node('small', 'Arrive ');
      const end = zone(entry.arrival, option.legs[drives].destination);
      arrive.append(when(entry.arrival, true, end === entryZone ? '' : end));
      body.append(arrive);
    }
    if (entry.kind === 'drive') {
      const leg = option.legs[drives++];
      if (!leg.night_bounds) body.append(node('small', 'Night driving is not assessed for this leg.', 'reminder'));
      else if (leg.night_bounds[1] > 30) {
        const [low, high] = leg.night_bounds.map(s => Math.round(s / 60));
        body.append(node('small', 'Modeled night driving ' + (low === high ? low : low + '–' + high) + ' min.', 'reminder'));
      }
    }
    item.append(time, body);
    list.append(item);
  }
  return itinerary;
}

function card(option, preferred, scale, first, later) {
  const recommended = option === preferred;
  const element = node('article', undefined, 'panel card' + (recommended ? ' preferred' : ''));
  const head = node('div', undefined, 'card-head');
  const title = node('div');
  if (recommended) title.append(node('span', 'Recommended', 'badge'));
  else if (option.rank) title.append(node('span', 'Rank ' + option.rank, 'rank'));
  const listing = option.stays.map(s => s.name).join(' / ');
  const generic = option.stays.every(s => s.name === 'Stay in ' + city(s.city).name);
  title.append(node('h3', overnight(option)), node('p', listing, generic ? 'hint generic' : 'hint'));
  title.className = 'card-title';
  const price = node('p', undefined, 'card-price');
  price.append(node('small', 'Lodging'), node('strong', usd(option.price_cents)));
  head.append(title, price);
  const state = node('p', undefined, 'card-status');
  state.append(chip(option), node('span', statusLabel(option)));
  element.dataset.key = option.key;
  element.append(head);
  // The three things that separate the plans: when you arrive, how much is after dark, the status.
  const night = node('p', nightText(option), 'card-night' + (nightText(option).startsWith('No ') ? '' : ' dark'));
  const arrive = node('p', undefined, 'card-arrive');
  arrive.append('Estimated arrival ', node('strong', clockAt(option.arrival, option.stays[0].city)));
  element.append(arrive, night);
  if (!recommended) element.append(state);
  if (preferred && !recommended) element.append(node('p', difference(option, preferred), 'tradeoff'));
  if (option.unassessed_seconds) element.append(node('p', 'Drive without night analysis: ' + duration(option.unassessed_seconds), 'hint'));
  element.drive = () => {
    const times = node('p', undefined, 'card-times');
    times.append('Arrive ', when(option.arrival, true, zone(option.arrival, option.stays[0].city)),
      ' · Finish ', when(option.finish, true, zone(option.finish, result.route.at(-1))));
    return [times, driveBar(option, scale)];
  };

  const itinerary = node('details', undefined, 'itinerary');
  itinerary.append(node('summary', 'Day-by-day itinerary'));
  // Built when first opened, so long comparisons stay light.
  const build = () => { if (itinerary.children.length === 1) itinerary.append(timelineFor(option)); };
  itinerary.build = build;
  itinerary.addEventListener('toggle', () => { if (itinerary.open) build(); });
  if (option === focused) {
    itinerary.open = true;
    build();
  } else if (first && !preferred) build(); // no recommendation: the closest plan is ready to read

  const actions = node('div', undefined, 'card-actions');
  const journey = button('View journey', () => {
    showPlan(option);
    setView('journey', { top: true });
  });
  journey.classList.add('to-journey');
  const onMap = button('Show on map', () => {
    showPlan(option);
    document.querySelector('.map-panel').scrollIntoView({ block: 'nearest' });
  });
  onMap.classList.add('on-map');
  onMap.dataset.key = option.key;
  onMap.setAttribute('aria-pressed', String(option === focused));
  actions.append(journey, onMap);

  const breakdown = node('details');
  breakdown.append(node('summary', 'Score ' + option.score.toFixed(2)));
  const roads = node('details');
  roads.append(node('summary', 'Road analysis'));
  const fillScore = () => {
    const rows = node('ul');
    for (const [key, amount] of [['Lodging', option.price_cents / 100], ['Later driving weight', option.time_penalty], ['Road review weight', option.review_penalty]]) {
      rows.append(node('li', key + ' · ' + amount.toFixed(2)));
    }
    breakdown.append(...element.drive(), rows,
      node('p', 'Lower scores rank higher. The score includes preference weights, so use the lodging total for your budget.', 'hint'));
    const daily = node('ul');
    for (const [date, seconds] of Object.entries(option.daily_drives).sort()) {
      daily.append(node('li', dayText(date) + ' · ' + duration(seconds)));
    }
    breakdown.append(daily);
  };
  const fillRoads = () => {
    const legs = node('ul');
    for (const leg of option.legs) {
      const head = city(leg.origin).name + ' → ' + city(leg.destination).name + ' · ' + (leg.meters / 1609.344).toFixed(1) + ' mi (modeled)';
      const text = leg.night_bounds
        ? 'Modeled night driving ' + leg.night_bounds.map(s => Math.round(s / 60)).join('–') + ' min. '
          + Object.entries(leg.road_night).map(([kind, s]) => typeName(kind) + ' roads ' + duration(s)).join(' · ')
          + '. Lighting unknown ' + duration(leg.lighting_unknown) + '.'
        : 'This leg has modeled distance and drive time only.';
      legs.append(node('li', head + '. ' + text));
    }
    roads.append(legs);
  };
  // Cards behind "Show all" wait until opened; the ones on screen are filled now.
  for (const [details, fill] of [[breakdown, fillScore], [roads, fillRoads]]) {
    if (later) details.addEventListener('toggle', fill, { once: true });
    else fill();
  }
  actions.append(breakdown, roads);
  element.append(actions, itinerary);
  return element;
}

function showPlan(option) {
  focused = option;
  // The plan on the map stays listed, even past the first few.
  for (const card of $('results').querySelectorAll('.card')) card.classList.toggle('is-focused', card.dataset.key === option.key);
  for (const other of $('results').querySelectorAll('.on-map')) {
    const on = other.dataset.key === option.key;
    other.setAttribute('aria-pressed', String(on));
    if (on) other.closest('.card').querySelector('.itinerary').open = true;
  }
  drawClock?.();
  map.draw();
}

// The distance sign: the one place the answer is stated.
function sign(data, preferred) {
  const board = node('div', undefined, 'result-hero sign');
  const nights = preferred.stays.length;
  board.append(node('p', nights === 1 ? 'Best fit tonight' : 'Best fit, ' + nights + ' nights', 'sign-head'),
    node('h3', 'Preferred itinerary: ' + overnight(preferred), 'sr-only'));
  const rows = node('ol', undefined, 'sign-rows');
  let driven = 0;
  let legIndex = 0;
  for (const stay of preferred.stays) {
    while (legIndex < preferred.legs.length) {
      const leg = preferred.legs[legIndex++];
      driven += leg.meters;
      if (leg.destination === stay.city) break;
    }
    const row = node('li', undefined, 'sign-row');
    const time = when(stay.arrival, false);
    time.className = 'sign-time';
    time.replaceChildren(node('strong', clockText(stay.arrival)), node('small', zone(stay.arrival, stay.city)));
    row.append(node('span', city(stay.city).name, 'sign-town'), time,
      node('span', (nights > 1 ? dayText(stay.arrival) + ' · ' : '') + 'Estimated arrival · mile ' + Math.round(driven / 1609.344), 'sign-mile'));
    rows.append(row);
  }
  const under = Math.round(Number($('budget').value) * 100) - preferred.price_cents;
  const plates = node('p', undefined, 'sign-plates');
  plates.append(node('span', (beforeExample ? 'Example ' : '') + usd(preferred.price_cents) + (under > 0 ? ' · ' + usd(under) + ' under budget' : ' · on budget'), 'plate'),
    node('span', nightText(preferred), 'plate' + (nightText(preferred).startsWith('No ') ? '' : ' warn')));
  board.append(rows, plates);
  return board;
}

// Why the sign says what it says.
function why(data, preferred) {
  const box = node('div', undefined, 'why');
  const facts = node('div', undefined, 'facts');
  facts.append(metric(lodgingLabel(), usd(preferred.price_cents)),
    metric('Total driving', duration(preferred.drive_today + preferred.drive_tomorrow)),
    metric('Trip finish', when(preferred.finish, true, zone(preferred.finish, data.route.at(-1)))));
  const state = node('p', undefined, 'card-status');
  state.append(chip(preferred));
  const eligible = data.options.filter(option => option.eligible).length;
  const more = node('details', undefined, 'why-more');
  more.append(node('summary', 'Why this plan'), facts, node('p', statusLabel(preferred), 'hint'),
    node('p', recommendationText(preferred) + ' ' + eligible + ' of ' + data.options.length + (data.options.length === 1 ? ' plan is' : ' plans are') + ' eligible.', 'hint'));
  box.append(state, more);
  if (beforeExample) more.append(node('p', 'Example prices are illustrative, not live hotel rates.', 'hint'));
  return box;
}

function summary(data, preferred) {
  const hero = preferred ? sign(data, preferred) : node('div', undefined, 'result-hero none');
  if (!preferred) {
    hero.append(node('h3', 'No eligible itinerary'),
      node('p', 'Adjust the budget, driving limits, departure time, or overnight cities and compare again.'));
    const list = node('ul');
    const options = data.options;
    const count = (...codes) => options.filter(option => option.reasons.some(code => codes.includes(code))).length;
    const over = count('over_budget');
    const long = count('over_daily_limit');
    const dark = count('after_dark', 'dark_unverified');
    const total = ' of ' + options.length + (options.length === 1 ? ' plan' : ' plans');
    if (over) list.append(node('li', over + total + ' over budget. The lowest lodging total is ' + usd(Math.min(...options.map(o => o.price_cents))) + '.'));
    if (long) list.append(node('li', long + total + ' over the daily driving limit.'));
    if (dark) list.append(node('li', dark + total + ' outside the daylight preference.'));
    hero.append(list);
  }
  const rest = preferred ? why(data, preferred) : hero;
  for (const rejected of data.rejected) {
    const name = rejected.cities.map(id => city(id).name).join(' → ');
    rest.append(node('p', name + ' was skipped. ' + rejected.reason, 'hint'));
  }
  return preferred ? [hero, rest] : [hero];
}

const SHOWN = 4;
let plans = [];

function evening(ordered) {
  const section = node('section', undefined, 'evening');
  section.setAttribute('aria-labelledby', 'evening-heading');
  const title = node('h3', 'Evening clock');
  title.id = 'evening-heading';
  const chart = node('div', undefined, 'ev-wrap');
  const caption = node('p', undefined, 'hint');
  const key = node('ul', undefined, 'ev-legend');
  for (const [kind, text] of EVENING_KEY) {
    const item = node('li', text);
    item.prepend(node('i', undefined, 'sw sw-' + kind));
    key.append(item);
  }
  section.append(title, chart, key, caption);
  drawClock = () => {
    const width = $('results').clientWidth - 2;
    const chosen = focused ?? ordered[0];
    // The journey is about one plan; the comparison shows every first-night town.
    const listed = document.body.dataset.view === 'journey' ? [chosen] : ordered.slice(0, SHOWN);
    const drawn = eveningClock(result, listed, chosen, width, id => city(id).name, zone);
    chart.replaceChildren(drawn.svg);
    caption.textContent = drawn.caption;
  };
  return section;
}

let clockWidth = 0;
new ResizeObserver(([entry]) => {
  const width = Math.round(entry.contentRect.width);
  if (width === clockWidth) return;
  clockWidth = width;
  requestAnimationFrame(() => drawClock?.());
}).observe($('results'));

function render(data) {
  result = data;
  const preferred = data.options.find(option => option.key === data.recommendation);
  focused = preferred;
  // The planner owns the order: eligible plans by rank, then the rest.
  const byKey = new Map(data.options.map(option => [option.key, option]));
  const ordered = [...data.ranked, ...data.unranked].map(key => byKey.get(key));
  const scale = Math.max(1, ...data.options.map(option => option.drive_today + option.drive_tomorrow));
  plans = ordered;
  const cards = node('div', undefined, 'cards');
  for (const [index, option] of ordered.entries()) {
    const element = card(option, preferred, scale, index === 0, index >= SHOWN);
    element.classList.toggle('beyond', index >= SHOWN);
    element.classList.toggle('is-focused', option === focused);
    cards.append(element);
  }
  drawClock = undefined;
  $('results').replaceChildren(...summary(data, preferred));
  if (ordered.length) {
    const heading = node('h3', 'All plans, ranked', 'list-heading');
    const pick = select(ordered.map(option => [option.key, overnight(option) + (option.rank ? ' · rank ' + option.rank : ' · not eligible')]), (preferred ?? ordered[0]).key);
    pick.id = 'journeyPick';
    pick.addEventListener('change', () => {
      showPlan(ordered.find(option => option.key === pick.value));
      openJourney();
    });
    const journeyHead = label('Plan shown', pick);
    journeyHead.className = 'journey-head';
    $('results').append(journeyHead, evening(ordered), heading, cards);
    drawClock();
  }
  if (ordered.length > SHOWN) {
    const more = button('Show all ' + ordered.length + ' plans', () => {
      for (const element of cards.children) element.classList.remove('beyond');
      cards.children[SHOWN].querySelector('button, summary').focus();
      more.remove();
    });
    more.classList.add('more');
    $('results').append(more);
  }
  map.draw();
}

function input() {
  const values = Object.fromEntries(['date', 'start', 'next_start', 'mode', 'price_source', 'budget', 'value', 'review', 'max_drive'].map(k => [k, $(k).value]));
  return {
    ...values, route: [...route], buffer: Number($('buffer').value), nights: Number($('nights').value),
    visits: route.flatMap(id => catalog.attractions.filter(a => a.city === id && visits.has(a.id)).map(a => ({ id: a.id, minutes: visits.get(a.id) }))),
    offers: route.slice(1).filter(activeOffer).map(city => {
      const offer = offers.get(city);
      const manual = values.price_source === 'manual';
      const selected = Number.isInteger(offer.hotel) ? offer.hotel : null;
      const option = { city, hotel: selected, price: manual ? offer.price : demoPrice(city) };
      if (manual && offer.hotel === CUSTOM_LODGING) option.custom_name = offer.customName;
      return option;
    })
  };
}

const EXAMPLE_PRICES = [[3, '119'], [1, '84'], [9, '164']];
const EXAMPLE_FIELDS = ['date', 'start', 'next_start', 'buffer', 'nights', 'budget', 'mode', 'max_drive', 'value', 'review'];

function showExample(on) {
  $('exampleNotice').hidden = !on;
  $('exampleOffer').hidden = $('example').hidden = on || catalog.source === 'synthetic_demo';
}

// A labeled walkthrough with illustrative prices. The visitor's own inputs come back on exit.
async function startExample() {
  if (busy || beforeExample) return;
  beforeExample = {
    fields: EXAMPLE_FIELDS.map(id => [id, $(id).value]), route: [...route],
    offers: [...offers].map(([id, offer]) => [id, { ...offer }]), visits: [...visits], source: $('price_source').value
  };
  form.reset();
  $('price_source').value = 'manual';
  // An autumn afternoon where the three towns really differ: daylight, a little dark, over budget.
  $('date').value = '2027-10-15';
  $('start').value = '15:00';
  route = [7, 3, 1, 9];
  offers.clear();
  for (const [id, price] of EXAMPLE_PRICES) offers.set(id, { enabled: true, hotel: null, price, customName: '' });
  visits.clear();
  showExample(true);
  rebuild();
  await compare(true);
}

function endExample() {
  const own = beforeExample;
  if (!own) return;
  beforeExample = undefined;
  for (const [id, value] of own.fields) $(id).value = value;
  $('price_source').value = own.source;
  route = own.route;
  offers.clear();
  for (const [id, offer] of own.offers) offers.set(id, offer);
  visits.clear();
  for (const [id, minutes] of own.visits) visits.set(id, minutes);
  showExample(false);
  rebuild();
  emptyState();
  setView('plan', { top: true });
  $('example').focus();
}

// What a visitor with no prices yet sees: how to get an answer, and no recommendation.
function emptyState() {
  status('Enter lodging totals to compare itineraries.');
  const empty = node('div', undefined, 'panel empty');
  const enter = button('Enter lodging totals', () => {
    setView('plan');
    const field = $('offers').querySelector('input[type=number]:enabled');
    $('offers').closest('details').open = true;
    field?.focus();
    field?.scrollIntoView({ block: 'center' });
  });
  const actions = node('div', undefined, 'empty-actions');
  actions.append(enter, button('See an example trip', startExample));
  empty.append(node('strong', 'Add lodging totals to see your options'),
    node('p', 'Add your one-night totals under Lodging and budget. Uncheck stops you do not want to price.', 'hint'), actions);
  $('results').replaceChildren(empty);
}

// A failure is shown in the view the visitor is on, with its way forward.
function failurePanel(message, retry) {
  const panel = node('div', undefined, 'panel failure');
  const actions = node('div', undefined, 'empty-actions');
  if (retry) {
    retry.dataset.retry = '';
    actions.append(retry);
  }
  const edit = button('Edit trip', () => {
    setView('plan', { top: true });
    $('run').focus();
  });
  edit.dataset.edit = '';
  actions.append(edit);
  panel.append(node('p', message, 'error'), actions);
  $('results').replaceChildren(panel);
}

async function compare(reveal = false) {
  if (!catalog || busy) return;
  const submitted = revision;
  busy = true;
  $('run').disabled = true;
  $('results').setAttribute('aria-busy', 'true');
  status('Comparing itineraries…');
  try {
    const request = input();
    const result = await planner.plan(request);
    if (submitted !== revision) return;
    comparedLimit = Number(request.max_drive);
    render(result);
    status('Comparison complete.');
    setView('compare', { top: reveal });
  } catch (error) {
    if (submitted !== revision) return;
    result = undefined;
    focused = undefined;
    drawClock = undefined;
    plans = [];
    map.draw();
    const explanation = error.message || 'The planner could not complete this request.';
    failurePanel(explanation, error.kind === 'input' ? undefined : button('Try again', async () => {
      await compare(true);
      document.querySelector('[data-go=compare]').focus();
    }));
    setView('compare', { top: reveal });
    status(error.kind === 'input' ? 'Check your trip settings and try again.' : 'Trip data is unavailable. Try again.', true);
  } finally {
    busy = false;
    $('run').disabled = false;
    $('results').removeAttribute('aria-busy');
  }
}

function realProvenance(generated) {
  const link = node('a', 'OpenStreetMap contributors');
  link.href = 'https://www.openstreetmap.org/copyright';
  const license = node('p', 'Place data © ');
  license.append(link, document.createTextNode(generated
    ? ' (ODbL). Drive estimates come from local OSRM using the same dated OSM extract.'
    : ' (ODbL). Drive estimates come from a private FOSSGIS OSRM snapshot.'));
  const solar = node('a', 'NOAA GML solar equations');
  solar.href = 'https://gml.noaa.gov/grad/solcalc/solareqns.PDF';
  const methods = node('p', 'Daylight estimates use ');
  methods.append(solar, document.createTextNode('. Trip entries stay in this browser session.'));
  return [node('summary', 'Data provenance'), license,
    node('p', '' + (generated ? 'Listings and routes come from the dated snapshot. Lodging amounts are your own inputs.' : 'Listings and routes are archived. Lodging amounts are fictional demo values or your own inputs.') + ' Departures and arrivals use city reference points.'),
    node('p', 'Road tags and daylight estimates illustrate planning preferences. Traffic, availability, current lighting, and road safety are outside this model.'), methods];
}

async function initialize() {
  $('retry').hidden = true;
  status('Loading geographic data…');
  try {
    catalog = await planner.catalog();
    cities = new Map(catalog.cities.map(c => [c.id, c]));
    if (catalog.source === 'synthetic_demo') {
      $('dataKind').textContent = 'Synthetic demo data';
      $('price_source').closest('label').hidden = false;
      $('dataCaption').textContent = 'Synthetic routes · Approximate city reference points';
      $('visitProvenance').textContent = 'Demo attractions with estimated visit times.';
      $('resultProvenance').textContent = 'Drive times and daylight estimates use the synthetic route data.';
      $('data').append(node('p', 'This test fixture uses fictional places, roads, and city-level lodging prices. Travel times and daylight are estimates.'));
    } else {
      const generated = catalog.source === 'osm_extract';
      $('dataKind').textContent = generated ? 'OSM snapshot · ' + catalog.sourceDate : 'Private OSM / OSRM snapshot';
      $('routeCredit').hidden = false;
      if (generated) {
        $('price_source').value = 'manual';
        $('price_source').closest('label').hidden = true;
        $('price_source').closest('details').open = true;
        $('dataCaption').textContent = 'OSRM routes · City reference points';
      }
      if (!generated) {
        $('price_source').closest('label').hidden = false;
        $('dataCaption').textContent = 'Archived routes · City reference points';
      }
      $('visitProvenance').textContent = 'OpenStreetMap listings with estimated visit durations.';
      $('resultProvenance').textContent = generated
        ? 'OSRM drive estimates from ' + catalog.sourceDate + '. Road-tag and daylight analysis covers ' + catalog.analyzed + ' directions.'
        : 'Archived OSRM drive estimates. Detailed geometry and night analysis cover two directed routes.';
      $('data').replaceChildren(...realProvenance(generated));
    }
    route = [7, 1, 9];
    // Only the synthetic demo starts with visits picked; a real trip starts with none.
    if (catalog.source === 'synthetic_demo') {
      for (const a of catalog.attractions.filter(a => a.city === route[0] && a.type === 'viewpoint').slice(0, 2)) visits.set(a.id, a.minutes);
    }
    showExample(false);
    for (const kind of [...new Set(catalog.attractions.map(a => a.type))].sort()) {
      $('kind').append(new Option(typeName(kind), kind));
    }
    rebuild();
    $('liveToggle').disabled = false;
    $('run').disabled = false;
    if (catalog.source === 'osm_extract') {
      emptyState();
    } else await compare();
  } catch (error) {
    const explanation = error.message || 'The geographic dataset could not be loaded.';
    status(explanation, true);
    $('retry').hidden = false;
    failurePanel(explanation, button('Reload geographic data', initialize));
  }
}

$('add').addEventListener('click', () => {
  const next = catalog.cities.find(c => !route.includes(c.id));
  if (next) {
    route.splice(route.length - 1, 0, next.id);
    rebuild();
  }
});
$('search').addEventListener('input', renderVisits);
$('kind').addEventListener('change', renderVisits);
$('price_source').addEventListener('change', () => {
  renderOffers();
  stale();
});
$('retry').addEventListener('click', initialize);
for (const tab of document.querySelectorAll('[data-go]')) tab.addEventListener('click', () => setView(tab.dataset.go, { top: true }));
$('example').addEventListener('click', startExample);
$('exampleExit').addEventListener('click', endExample);
for (const id of ['date', 'start', 'next_start', 'buffer', 'nights', 'budget', 'mode', 'max_drive', 'value', 'review']) {
  $(id).addEventListener('input', stale);
}
form.addEventListener('submit', event => {
  event.preventDefault();
  compare(true);
});
form.addEventListener('invalid', event => {
  const details = event.target.closest('details');
  if (details) details.open = true;
}, true);
initialize();
