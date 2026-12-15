import { ZONES, solarWindow, compareOptions, reasonsOf, demoPrice } from './rules.mjs';
export { ZONES, solarWindow, scoreKey, compareOptions, reasonsOf, advisoriesOf, demoPrice, pointAt } from './rules.mjs';

export const CONTRACT = 2;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const formats = new Map(Object.values(ZONES).map(zone => [zone,
  new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  })
]));

export class InputError extends Error {}
export class DataUnavailable extends Error {}
class InvalidLocalTime extends InputError {}

const isoDate = instant => new Date(instant).toISOString().slice(0, 10);
const utc = date => Date.parse(date + 'T00:00:00Z');
const following = date => isoDate(utc(date) + DAY);

function localParts(instant, zone) {
  const parts = Object.fromEntries(formats.get(zone).formatToParts(instant).map(p => [p.type, p.value]));
  return [parts.year + '-' + parts.month + '-' + parts.day, parts.hour + ':' + parts.minute + ':' + parts.second];
}

function offsetAt(instant, zone) {
  const [date, time] = localParts(instant, zone);
  return Date.parse(date + 'T' + time + 'Z') - Math.floor(instant / 1000) * 1000;
}

function localStamp(instant, zone) {
  const [date, time] = localParts(instant, zone);
  const offset = offsetAt(instant, zone) / 60_000;
  const pad = v => String(v).padStart(2, '0');
  const fraction = String(instant % 1000).padStart(3, '0');
  return date + 'T' + time + '.' + fraction + (offset < 0 ? '-' : '+')
    + pad(Math.floor(Math.abs(offset) / 60)) + ':' + pad(Math.abs(offset) % 60);
}

function clock(date, time, zone) {
  const naive = Date.parse(date + 'T' + time + ':00Z');
  const offsets = new Set([-DAY, 0, DAY].map(d => offsetAt(naive + d, zone)));
  const candidates = [...offsets].map(offset => naive - offset).filter(instant => {
    const [localDate, localTime] = localParts(instant, zone);
    return localDate === date && localTime === time + ':00';
  });
  if (candidates.length !== 1) {
    throw new InvalidLocalTime('This local time is skipped or repeated by daylight saving time.');
  }
  return candidates[0];
}

export function allocateDrive(daily, start, end, zone) {
  while (start < end) {
    const [date] = localParts(start, zone);
    const stop = Math.min(end, clock(following(date), '00:00', zone));
    daily[date] = (daily[date] ?? 0) + (stop - start) / 1000;
    start = stop;
  }
}

function exposure(start, seconds, gap, edge, solarCache) {
  const end = start + seconds * 1000;
  const windows = [];
  for (let day = Math.floor((start - 7 * HOUR) / DAY) * DAY; day <= end + gap * 1000 - 7 * HOUR; day += DAY) {
    const key = [day, edge.lat, edge.lon].join('/');
    if (!solarCache.has(key)) solarCache.set(key, solarWindow(day, edge.lat, edge.lon));
    windows.push(solarCache.get(key));
  }
  const shifts = new Set([0, gap * 1000]);
  for (const window of windows) {
    for (const event of window) {
      for (const bound of [start, end]) {
        const offset = event - bound;
        if (offset > 0 && offset < gap * 1000) shifts.add(offset);
      }
    }
  }
  function night(shift) {
    const daylight = windows.reduce((sum, [sunrise, sunset]) =>
      sum + Math.max(0, Math.min(end + shift, sunset) - Math.max(start + shift, sunrise)), 0);
    return Math.min(seconds, Math.max(0, seconds - daylight / 1000));
  }
  const values = [...shifts].map(night);
  return [night(0), Math.min(...values), Math.max(...values)];
}

function analyze(detail, start, duration, mode, solarCache) {
  const totals = [0, 0, 0];
  const road = { major: [0, 0, 0], other: [0, 0, 0], unknown: [0, 0, 0] };
  const light = { yes: 0, no: 0, unknown: 0 };
  let elapsed = 0;
  let allDay = true;
  let allNight = true;
  for (const stored of detail.edges) {
    const edge = Array.isArray(stored)
      ? { seconds: stored[0], lat: stored[1], lon: stored[2], road: stored[3], lighting: stored[4] }
      : stored;
    const [estimate, low, high] = exposure(start + elapsed * 1000, edge.seconds, detail.gap, edge, solarCache);
    for (const sums of [totals, road[edge.road]]) {
      sums[0] += estimate;
      sums[1] += low;
      sums[2] += high;
    }
    light[edge.lighting] += estimate;
    elapsed += edge.seconds;
    if (detail.gap) {
      const [, lower, upper] = exposure(start, duration, 0, edge, solarCache);
      allDay &&= upper < 1e-5;
      allNight &&= lower >= duration - 1e-5;
    }
  }
  const gapUpper = allDay ? 0 : detail.gap;
  const upper = Math.min(duration, totals[2] + gapUpper);
  const lower = Math.min(upper, totals[1] + (allNight ? detail.gap : 0));
  const review = road.other[2] + road.unknown[2] + gapUpper;
  let verdict = 'meets';
  if (mode === 'day') verdict = lower > 1e-5 ? 'outside' : upper > 1e-5 ? 'unverified' : 'meets';
  if (mode === 'major' && review > 1e-5) verdict = 'review';
  return {
    verdict, night_bounds: [lower, upper], review_seconds: review, lighting_unknown: light.unknown,
    road_night: Object.fromEntries(Object.entries(road).map(([key, sums]) => [key, sums[0]]))
  };
}

// Contract V2: the planner's own night estimate (shift 0: every edge at its nominal time,
// the untimed gap after the last edge) as ordered runs of day, night and unassessed time.
// Runs: [state, from_s, to_s, from_pos, to_pos]; seconds after departure rounded to 1 ms;
// pos = edge index + fraction along that edge (rounded to 1e-6), null for unassessed time with no geometry.
const ms = value => Math.round(value * 1000) / 1000;
function lightRuns(detail, start, duration, solarCache) {
  const totals = { day: 0, night: 0, unassessed: 0 };
  const runs = [];
  // Pieces arrive in time order and touch. A run starts where the previous one ended; a piece
  // shorter than the 1 ms run resolution is absorbed by the run before it (totals stay exact).
  const add = (state, from, to, p0, p1) => {
    if (!(to > from)) return;
    totals[state] += (to - from) / 1000;
    const last = runs.at(-1);
    const end = ms((to - start) / 1000);
    if (last && last[0] === state) { last[2] = end; last[4] = p1; return; }
    const begin = last ? last[2] : ms((from - start) / 1000);
    if (end > begin) runs.push([state, begin, end, p0, p1]);
    else if (last) last[2] = Math.max(last[2], end);
  };
  let elapsed = 0;
  detail.edges.forEach((stored, index) => {
    const [seconds, lat, lon] = Array.isArray(stored) ? stored : [stored.seconds, stored.lat, stored.lon];
    const t0 = start + elapsed * 1000;
    const t1 = t0 + seconds * 1000;
    const at = t => Math.round((index + (seconds > 0 ? (t - t0) / (seconds * 1000) : 0)) * 1e6) / 1e6;
    let cursor = t0;
    for (let day = Math.floor((t0 - 7 * HOUR) / DAY) * DAY; day <= t1 - 7 * HOUR; day += DAY) {
      const key = [day, lat, lon].join('/');
      if (!solarCache.has(key)) solarCache.set(key, solarWindow(day, lat, lon));
      const [sunrise, sunset] = solarCache.get(key);
      const [a, b] = [Math.max(t0, sunrise), Math.min(t1, sunset)];
      if (b > a) {
        add('night', cursor, a, at(cursor), at(a));
        add('day', a, b, at(a), at(b));
        cursor = b;
      }
    }
    add('night', cursor, t1, at(cursor), at(t1));
    elapsed += seconds;
  });
  add('unassessed', start + elapsed * 1000, start + duration * 1000, null, null);
  return { basis: 'estimate', runs, day_seconds: totals.day, night_seconds: totals.night, unassessed_seconds: totals.unassessed };
}

function integer(value, low, high, label) {
  if (!Number.isInteger(value) || value < low || value > high) {
    throw new InputError(label + ' must be between ' + low + ' and ' + high + '.');
  }
  return value;
}

function money(value) {
  const text = typeof value === 'number' || typeof value === 'string' ? String(value).trim() : '';
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text);
  if (text.length <= 64 && match && (match[2] || match[3])) {
    const [, sign, whole, fraction = '', exponent = '0'] = match;
    const number = Number(text);
    const significant = (whole + fraction).replace(/^0+/, '').replace(/0+$/, '');
    const trailing = (whole + fraction).length - (whole + fraction).replace(/0+$/, '').length;
    const places = fraction.length - Number(exponent) - trailing;
    if (Number.isFinite(number) && number <= 100_000 && (sign !== '-' || !significant) && (!significant || places <= 2)) {
      return Math.round(number * 100);
    }
  }
  throw new InputError('Enter a nonnegative amount with up to two decimal places.');
}

const lookup = rows => new Map(rows.map(row => [row.id, row]));
const sum = values => values.reduce((total, value) => total + value, 0);
const isList = (rows, low, high) => Array.isArray(rows) && rows.length >= low && rows.length <= high;
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);

function* combinations(ids, count, start = 0, chosen = []) {
  if (!count) {
    yield chosen;
    return;
  }
  for (let index = start; index <= ids.length - count; index++) {
    yield* combinations(ids, count - 1, index + 1, [...chosen, ids[index]]);
  }
}

function validDate(value) {
  const instant = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? utc(value) : NaN;
  return Number.isFinite(instant) && isoDate(instant) === value && value >= '2000-01-01' && value <= '2100-12-31';
}

export function plan(data, input) {
  if (!record(input)) throw new InputError('Enter the details for your trip.');
  const cities = lookup(data.cities);
  const attractions = lookup(data.attractions);
  const hotels = lookup(data.hotels);
  const { route, mode, price_source: source, date, start, next_start: next } = input;
  if (!isList(route, 2, 9) || new Set(route).size !== route.length || route.some(id => !cities.has(id))) {
    throw new InputError('Choose 2–9 distinct cities in travel order.');
  }
  if (!validDate(date)) throw new InputError('Choose a date from 2000 through 2100.');
  if ([start, next].some(t => typeof t !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(t))) {
    throw new InputError('Enter valid local departure times.');
  }
  if (!['day', 'major', 'flexible'].includes(mode) || !['demo', 'manual'].includes(source)) {
    throw new InputError('Choose a driving preference and lodging price source.');
  }
  const nights = integer(input.nights ?? 1, 1, 3, 'Overnight count');
  const buffer = integer(input.buffer, 0, 360, 'Local buffer');
  const limit = money(input.max_drive ?? 0) * 36;
  if (limit > 86_400) throw new InputError('The daily driving limit must be between 0 and 24 hours.');
  const [budget, value, review] = [input.budget, input.value, input.review].map(money);
  if (!isList(input.visits, 0, 60) || !isList(input.offers, 1, 8)) {
    throw new InputError('Choose up to 60 attractions and 1–8 overnight options.');
  }
  const byCity = new Map(route.map(city => [city, []]));
  const seen = new Set();
  for (const visit of input.visits) {
    const row = record(visit) && attractions.get(visit.id);
    if (!row || seen.has(visit.id) || !byCity.has(row.city)) {
      throw new InputError('Choose unique attractions on the selected route.');
    }
    const minutes = integer(visit.minutes, 1, 1440, 'Visit duration');
    byCity.get(row.city).push({ ...row, minutes, source: minutes === row.minutes ? row.source : 'user_override' });
    seen.add(visit.id);
  }
  const offered = new Map();
  for (const offer of input.offers) {
    if (!record(offer) || !route.slice(1).includes(offer.city) || offered.has(offer.city)) {
      throw new InputError('Choose one overnight option per city after departure.');
    }
    const { city, hotel = null, custom_name: suppliedName } = offer;
    const price = money(offer.price);
    if (hotel !== null && hotels.get(hotel)?.city !== city) throw new InputError('The hotel must belong to the overnight city.');
    if (source === 'demo' && price !== demoPrice(city) * 100) throw new InputError('Use the fixed fictional city prices in demo mode.');
    let customName;
    if (suppliedName !== undefined) {
      customName = typeof suppliedName === 'string' ? suppliedName.trim() : '';
      if (source !== 'manual' || hotel !== null || !customName || customName.length > 100
          || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(customName)) {
        throw new InputError('Enter a custom hotel name of 1–100 characters with a manual price.');
      }
    }
    offered.set(city, { hotel, price, customName });
  }
  const candidates = route.slice(1).filter(city => offered.has(city));
  if (candidates.length < nights) throw new InputError('Select at least one candidate city per requested night.');
  const zone = city => ZONES[cities.get(city).state];
  const stamp = (instant, city) => localStamp(instant, zone(city));
  const first = clock(date, start, zone(route[0]));
  const solarCache = new Map();
  const evaluations = new Map();
  const lights = [];
  const lightIndex = new Map();
  let lastInstant = first;

  function drive(a, b, instant, section) {
    const key = a + '-' + b;
    const row = data.routes[key];
    if (!row || !Number.isFinite(row.seconds) || row.seconds <= 0 || !Number.isFinite(row.meters) || row.meters <= 0) {
      throw new DataUnavailable('A required route is unavailable.');
    }
    const detail = data.details[key];
    if (detail && ((detail.seconds ?? row.seconds) !== row.seconds || (detail.meters ?? row.meters) !== row.meters)) {
      throw new DataUnavailable('Route detail does not match the distance or time estimate.');
    }
    const { seconds, meters } = row;
    const end = instant + Math.round(seconds * 1000);
    const analysisAvailable = Boolean(detail?.edges?.length);
    const analysisKey = key + '/' + instant;
    if (analysisAvailable && !evaluations.has(analysisKey)) {
      evaluations.set(analysisKey, analyze(detail, instant, seconds, mode, solarCache));
    }
    const analysis = analysisAvailable ? evaluations.get(analysisKey) : {
      verdict: mode === 'flexible' ? 'meets' : 'unverified', night_bounds: null, road_night: null,
      lighting_unknown: null, review_seconds: seconds
    };
    if (!lightIndex.has(analysisKey)) {
      lightIndex.set(analysisKey, lights.length);
      lights.push({ leg: key, departure: stamp(instant, a), ...(analysisAvailable ? lightRuns(detail, instant, seconds, solarCache)
        : { basis: 'none', runs: [['unassessed', 0, ms(seconds), null, null]], day_seconds: 0, night_seconds: 0, unassessed_seconds: seconds }) });
    }
    return [{
      key, origin: a, destination: b, seconds, meters, day: section + 1, departure: stamp(instant, a),
      arrival: stamp(end, b), coverage: analysisAvailable ? 'detailed' : (detail ? 'geometry_only' : 'matrix_only'), ...analysis,
      light: lightIndex.get(analysisKey)
    }, end];
  }

  const options = [];
  const rejected = [];
  for (const chosen of combinations(candidates, nights)) {
    const key = chosen.join('-');
    let instant = first;
    let section = 0;
    const timeline = [];
    const legs = [];
    const stays = [];
    const sectionDrive = Array(nights + 1).fill(0);
    const daily = {};
    const event = (kind, city, name, fields = {}) => timeline.push({
      day: section + 1, kind, city, time: stamp(instant, city), name, ...fields
    });
    try {
      for (const [index, city] of route.entries()) {
        if (index) {
          const previous = route[index - 1];
          if (chosen.includes(previous)) {
            const [lastDate] = localParts(instant, zone(previous));
            instant = clock(following(lastDate), next, zone(previous));
            section++;
            event('start', previous, 'Resume trip');
          }
          const [leg, arrival] = drive(previous, city, instant, section);
          legs.push(leg);
          sectionDrive[section] += leg.seconds;
          event('drive', previous, cities.get(previous).name + ' → ' + cities.get(city).name,
            { minutes: leg.seconds / 60, arrival: leg.arrival });
          allocateDrive(daily, instant, arrival, zone(previous));
          instant = arrival;
        }
        const visits = byCity.get(city);
        for (const visit of visits) {
          event('visit', city, visit.name, { minutes: visit.minutes, source: visit.source });
          instant += visit.minutes * 60_000;
        }
        if (visits.length && buffer) {
          event('buffer', city, 'Local transfers and breaks', { minutes: buffer });
          instant += buffer * 60_000;
        }
        if (chosen.includes(city)) {
          const { hotel, price, customName } = offered.get(city);
          const name = customName ?? hotels.get(hotel)?.name ?? ('Stay in ' + cities.get(city).name);
          stays.push({ city, hotel, name, price_cents: price, arrival: stamp(instant, city) });
          event('stay', city, name);
        }
      }
    } catch (error) {
      if (!(error instanceof InvalidLocalTime)) throw error;
      rejected.push({ key, cities: chosen, reason: error.message, code: 'invalid_local_time' });
      continue;
    }
    lastInstant = Math.max(lastInstant, instant);
    const verdicts = new Set(legs.map(leg => leg.verdict));
    let status = 'meets';
    if (verdicts.has('outside')) status = 'outside';
    else if (mode === 'day' && verdicts.has('unverified')) status = 'unverified';
    else if (mode === 'major' && (verdicts.has('review') || verdicts.has('unverified'))) status = 'review';
    const price = sum(stays.map(stay => stay.price_cents));
    const dailyOk = !limit || Object.values(daily).every(seconds => seconds <= limit + 0.000001);
    const eligible = price <= budget && dailyOk && !['outside', 'unverified'].includes(status);
    const later = sum(sectionDrive.slice(1));
    const timePenalty = later * value / 360_000;
    const reviewPenalty = mode === 'major' ? sum(legs.map(leg => leg.review_seconds)) * review / 6000 : 0;
    options.push({
      key, stays, daily_ok: dailyOk, daily_drives: daily, day_drives: sectionDrive, price_cents: price,
      within_budget: price <= budget, eligible, status, score: price / 100 + timePenalty + reviewPenalty,
      time_penalty: timePenalty, review_penalty: reviewPenalty, arrival: stays[0].arrival,
      finish: stamp(instant, route.at(-1)), drive_today: sectionDrive[0], drive_tomorrow: later,
      unassessed_seconds: sum(legs.filter(leg => leg.night_bounds === null).map(leg => leg.seconds)),
      legs, timeline
    });
  }
  // Drop light entries used only by options that were later rejected (DST), keeping first-use order.
  const used = [...new Set(options.flatMap(option => option.legs.map(leg => leg.light)))].sort((x, y) => x - y);
  const remap = new Map(used.map((index, position) => [index, position]));
  for (const option of options) for (const leg of option.legs) leg.light = remap.get(leg.light);
  const kept = used.map(index => lights[index]);
  const ranked = options.filter(option => option.eligible).sort(compareOptions).map(option => option.key);
  const unranked = options.filter(option => !option.eligible).sort(compareOptions).map(option => option.key);
  for (const option of options) {
    option.rank = option.eligible ? ranked.indexOf(option.key) + 1 : null;
    option.reasons = reasonsOf(option);
  }
  // Sunrise and sunset at each route city for every day the comparison covers (days anchored at UTC-7, as above).
  const sun = route.map(city => {
    const { lat, lon } = cities.get(city);
    const days = [];
    for (let day = Math.floor((first - 7 * HOUR) / DAY) * DAY; day <= lastInstant - 7 * HOUR; day += DAY) {
      const [sunrise, sunset] = solarWindow(day, lat, lon).map(Math.round);
      days.push([isoDate(day), stamp(sunrise, city), stamp(sunset, city)]);
    }
    return { city, days };
  });
  return { route, options, rejected, recommendation: ranked[0] ?? null, price_source: source,
    contract: CONTRACT, ranked, unranked, lights: kept, sun };
}
