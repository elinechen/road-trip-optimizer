import { demoPrice } from './planner.mjs';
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
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const usd = cents => currency.format(cents / 100);
const duration = seconds => {
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? minutes + ' min' : Math.floor(minutes / 60) + ' hr ' + minutes % 60 + ' min';
};
function stamp(text) {
  const hour = Number(text.slice(11, 13));
  return text.slice(0, 10) + ' · ' + (hour % 12 || 12) + ':' + text.slice(14, 16)
    + (hour < 12 ? ' AM' : ' PM') + ' (UTC' + text.slice(-6) + ')';
}

let worker;
let requestID = 0;
const pending = new Map();
function send(type, input) {
  return new Promise((resolve, reject) => {
    if (!worker) {
      worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
      worker.addEventListener('message', ({ data: { id, result, problem } }) => {
        const request = pending.get(id);
        pending.delete(id);
        if (problem) request?.reject(problem);
        else request?.resolve(result);
      });
      worker.addEventListener('error', () => {
        worker.terminate();
        worker = undefined;
        for (const request of pending.values()) request.reject({ kind: 'data', message: 'The planner could not start. Try reloading the geographic data.' });
        pending.clear();
      });
    }
    const id = ++requestID;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, type, input });
  });
}

let catalog;
let cities;
let route = [];
const visits = new Map();
const offers = new Map();
let result;
let revision = 0;
let busy = false;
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
    attractions: catalog.attractions.filter(place => visits.has(place.id) && route.includes(place.city)),
    hotels: catalog.hotels.filter(place => route.slice(1).some(id => activeOffer(id) && offers.get(id).hotel === place.id))
  };
}
const map = routeMap(mapInputs);

function refreshMap() {
  $('routeTitle').textContent = route.map(id => city(id).name).join(' → ');
  map.draw();
}

function stale() {
  revision++;
  if (result || busy || $('status').classList.contains('error')) {
    status('Inputs changed. Compare again when ready.');
    $('results').replaceChildren(node('p', 'Compare again to see results for your updated trip.', 'panel hint'));
    result = undefined;
  }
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
    if (!demo) cost.placeholder = 'Include taxes and fees';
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
    row.append(checkLabel, label(catalog.source === 'synthetic_demo' ? 'Optional demo hotel' : 'Optional OSM lodging listing', hotel), customField, label(demo ? 'Fictional city price (USD)' : 'Your one-night total (USD)', cost));
    container.append(row);
  }
}

function metric(name, value) {
  const box = node('div', undefined, 'metric');
  box.append(node('small', name), node('strong', value));
  return box;
}

function statusLabel(option) {
  const reasons = [];
  if (!option.within_budget) reasons.push('Over budget');
  if (!option.daily_ok) {
    const excess = Math.max(...Object.values(option.daily_drives)) - Number($('max_drive').value) * 3600;
    const display = excess < 60 ? Math.max(.1, excess).toFixed(1) + ' sec' : duration(excess);
    reasons.push('Exceeds the daily driving limit by ' + display);
  }
  if (option.status === 'outside') reasons.push('The model estimates driving after dark');
  if (option.status === 'unverified') reasons.push('Daylight is uncertain with the available route data');
  if (option.status === 'review') reasons.push('Review the modeled night driving');
  return reasons.join(' · ') || 'Fits the selected preference in this model';
}

function card(option, selected) {
  const element = node('article', undefined, 'panel card' + (selected ? ' preferred' : ''));
  if (selected) element.append(node('span', 'Recommended', 'badge'));
  const title = option.stays.map(s => city(s.city).name).join(' → ');
  element.append(node('h3', title + ' · ' + usd(option.price_cents)), node('p', option.stays.map(s => s.name).join(' / '), 'hint'),
    node('p', statusLabel(option), 'hint'));
  const metrics = node('div', undefined, 'metrics');
  metrics.append(metric('First stay arrival', stamp(option.arrival)),
    metric('Trip finish', stamp(option.finish)), metric('Drive before first stay', duration(option.drive_today)),
    metric('Drive after first stay', duration(option.drive_tomorrow)), metric('Decision score', option.score.toFixed(2)),
    metric('Drive without night analysis', duration(option.unassessed_seconds)));
  element.append(metrics);

  const breakdown = node('details');
  const rows = node('ul');
  for (const [key, amount] of [['Lodging', option.price_cents / 100], ['Later driving weight', option.time_penalty], ['Road review weight', option.review_penalty]]) {
    rows.append(node('li', key + ' · ' + amount.toFixed(2)));
  }
  breakdown.append(node('summary', 'Score and daily driving'), rows,
    node('p', 'The decision score includes preference weights. Use the lodging total for your budget.', 'hint'));
  const daily = node('ul');
  for (const [date, seconds] of Object.entries(option.daily_drives).sort()) {
    daily.append(node('li', date + ' · ' + duration(seconds)));
  }
  breakdown.append(daily);

  const itinerary = node('details');
  itinerary.append(node('summary', 'Itinerary timeline'));
  let segment = 0;
  for (const entry of option.timeline) {
    if (segment !== entry.day) {
      segment = entry.day;
      itinerary.append(node('p', 'Trip segment ' + segment, 'timeline-heading'));
    }
    const item = node('div', entry.name, 'event');
    const provenance = entry.source === 'user_override' ? 'Your visit duration' : entry.source ? 'Estimated visit duration' : '';
    const timing = [stamp(entry.time), entry.minutes === undefined ? '' : Math.round(entry.minutes) + ' min',
      entry.arrival ? 'Arrive ' + stamp(entry.arrival) : '', provenance].filter(Boolean);
    item.append(node('small', timing.join(' · ')));
    itinerary.append(item);
  }

  const roads = node('details');
  roads.append(node('summary', 'Road analysis by leg'));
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
  element.append(breakdown, itinerary, roads);
  return element;
}

function render(data) {
  result = data;
  const preferred = data.options.find(option => option.key === data.recommendation);
  const heading = preferred ? 'Preferred itinerary: ' + preferred.stays.map(s => city(s.city).name).join(' → ') : 'No eligible itinerary';
  const hero = node('div', undefined, 'result-hero');
  hero.append(node('h3', heading));
  if (preferred) {
    const label = data.price_source === 'demo' ? 'Fictional lodging total' : 'Your lodging total';
    hero.append(node('p', label + ' ' + usd(preferred.price_cents) + ' · ' + statusLabel(preferred)));
  } else {
    hero.append(node('p', 'Adjust the budget, driving limits, departure time, or overnight cities and compare again.'));
  }
  for (const rejected of data.rejected) {
    const name = rejected.cities.map(id => city(id).name).join(' → ');
    hero.append(node('p', name + ' was skipped. ' + rejected.reason, 'hint'));
  }
  const cards = node('div', undefined, 'cards');
  for (const option of data.options) cards.append(card(option, option === preferred));
  $('results').replaceChildren(hero, cards);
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

async function compare() {
  if (!catalog || busy) return;
  const submitted = revision;
  busy = true;
  $('run').disabled = true;
  $('results').setAttribute('aria-busy', 'true');
  status('Comparing itineraries…');
  try {
    const result = await send('plan', input());
    if (submitted !== revision) return;
    render(result);
    status('Comparison complete.');
  } catch (error) {
    if (submitted !== revision) return;
    result = undefined;
    const explanation = error.message || 'The planner could not complete this request.';
    $('results').replaceChildren(node('p', explanation, 'panel error'));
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
  return [node('summary', 'Data & methods'), license,
    node('p', '' + (generated ? 'Listings and routes come from the dated snapshot. Lodging amounts are your own inputs.' : 'Listings and routes are archived. Lodging amounts are fictional demo values or your own inputs.') + ' Departures and arrivals use city reference points.'),
    node('p', 'Road tags and daylight estimates illustrate planning preferences. Traffic, availability, current lighting, and road safety are outside this model.'), methods];
}

async function initialize() {
  $('retry').hidden = true;
  status('Loading geographic data…');
  try {
    catalog = await send('catalog');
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
    for (const a of catalog.attractions.filter(a => a.city === route[0] && a.type === 'viewpoint').slice(0, 2)) visits.set(a.id, a.minutes);
    for (const kind of [...new Set(catalog.attractions.map(a => a.type))].sort()) {
      $('kind').append(new Option(typeName(kind), kind));
    }
    rebuild();
    $('liveToggle').disabled = false;
    $('run').disabled = false;
    if (catalog.source === 'osm_extract') {
      status('Enter lodging totals to compare itineraries.');
      $('results').replaceChildren(node('p', 'Add your one-night totals under Lodging & budget. Uncheck stops you do not want to price.', 'panel'));
    } else await compare();
  } catch (error) {
    status(error.message || 'The geographic dataset could not be loaded.', true);
    $('retry').hidden = false;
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
for (const id of ['date', 'start', 'next_start', 'buffer', 'nights', 'budget', 'mode', 'max_drive', 'value', 'review']) {
  $(id).addEventListener('input', stale);
}
form.addEventListener('submit', event => {
  event.preventDefault();
  compare();
});
form.addEventListener('invalid', event => {
  const details = event.target.closest('details');
  if (details) details.open = true;
}, true);
initialize();
