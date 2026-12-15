// Evening clock: when each plan is on the road and when it gets dark, drawn from Contract V2 only.
// Night runs come from the planner's `lights`, sunsets from its `sun`. No solar math happens here.
import { clockText } from './format.mjs';

const MINUTE = 60_000;
const HOUR = 3_600_000;
const offsetMinutes = stamp => (stamp.at(-6) === '-' ? -1 : 1) * (Number(stamp.slice(-5, -3)) * 60 + Number(stamp.slice(-2)));
const localDate = stamp => stamp.slice(0, 10);

// One row per trip day: what happens, on one clock (`axisOffset`, minutes east of UTC).
export function dayRow(result, option, day, axisOffset) {
  const dayEvents = option.timeline.filter(event => event.day === day);
  if (!dayEvents.length) return null;
  const date = localDate(dayEvents[0].time);
  const midnight = Date.parse(date + 'T00:00:00Z') - axisOffset * MINUTE;
  const hours = stamp => (Date.parse(stamp) - midnight) / HOUR;
  const spans = [];
  for (const leg of option.legs.filter(leg => leg.day === day)) {
    const start = hours(leg.departure);
    for (const [state, from, to] of result.lights[leg.light].runs) {
      spans.push({ kind: state === 'night' ? 'night' : state === 'day' ? 'drive' : 'unassessed', from: start + from / 3600, to: start + to / 3600 });
    }
  }
  for (const event of dayEvents) {
    if (event.kind === 'visit' || event.kind === 'buffer') {
      spans.push({ kind: 'stop', from: hours(event.time), to: hours(event.time) + event.minutes / 60 });
    }
  }
  const stay = dayEvents.findLast(event => event.kind === 'stay');
  // The stop for the night, or the end of the trip on the last day.
  const last = stay ?? dayEvents.at(-1);
  const end = stay ? stay.time : option.finish;
  const endCity = stay ? stay.city : result.route.at(-1);
  // Match the sunset by its own local date, so a Nevada evening is not filed under the UTC-7 model day.
  const sunset = result.sun.find(entry => entry.city === endCity)?.days
    .map(days => days[2]).find(stamp => localDate(stamp) === localDate(end));
  return { day, date, city: endCity, final: !stay, spans, end: hours(end), endStamp: end, sunset: sunset ? hours(sunset) : null, sunsetStamp: sunset ?? null, last };
}

// Rows: one per first-night town among the listed plans, then the selected plan's later days.
export function eveningRows(result, listed, selected) {
  const axisOffset = offsetMinutes(selected.timeline[0].time);
  const rows = [];
  const towns = new Set();
  for (const option of [selected, ...listed]) {
    const town = option.stays[0].city;
    if (towns.has(town)) continue;
    towns.add(town);
    const row = dayRow(result, option, 1, axisOffset);
    if (row) rows.push({ ...row, option, selected: option === selected });
  }
  rows.sort((a, b) => listed.indexOf(a.option) - listed.indexOf(b.option));
  const later = [];
  const days = Math.max(...selected.timeline.map(event => event.day));
  for (let day = 2; day <= days; day++) {
    const row = dayRow(result, selected, day, axisOffset);
    if (row) later.push({ ...row, option: selected, selected: true });
  }
  return { rows, later, axisOffset };
}

const NS = 'http://www.w3.org/2000/svg';
const s = (tag, attributes, text) => {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
};
const hourText = hour => ((hour % 12) || 12) + (((hour % 24) + 24) % 24 < 12 ? ' AM' : ' PM');

// Draws the model. `name` maps a city id to its name; `zone` maps a stamp and city id to PST, PDT or MST.
export function eveningClock(result, listed, selected, width, name, zone) {
  const { rows, later, axisOffset } = eveningRows(result, listed, selected);
  const all = [...rows, ...later];
  const W = Math.max(280, width);
  const narrow = W < 460;
  const labelWidth = narrow ? (later.length ? 118 : 92) : 136;
  const right = narrow ? 66 : 90;
  const rowHeight = 40;
  const from = Math.floor(Math.min(...all.flatMap(row => [row.end, row.sunset ?? row.end, ...row.spans.map(span => span.from)])));
  const to = Math.ceil(Math.max(...all.flatMap(row => [row.end, row.sunset ?? row.end, ...row.spans.map(span => span.to)])) + .25);
  const x = hour => labelWidth + (hour - from) / Math.max(1, to - from) * (W - labelWidth - right);
  const gap = later.length ? 18 : 0;
  const height = all.length * rowHeight + gap + 22;
  const svg = s('svg', { viewBox: `0 0 ${W} ${height}`, class: 'ev', role: 'img' });
  const pattern = s('pattern', { id: 'ev-hatch', width: 5, height: 5, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' });
  pattern.append(s('rect', { width: 5, height: 5, class: 'ev-dark-fill' }), s('line', { x1: 0, y1: 0, x2: 0, y2: 5, class: 'ev-dark-hatch' }));
  const defs = s('defs', {});
  defs.append(pattern);
  svg.append(defs);
  const step = Math.ceil((to - from) / ((W - labelWidth - right) / 52));
  for (let hour = from; hour <= to; hour++) {
    svg.append(s('line', { x1: x(hour), x2: x(hour), y1: 0, y2: height - 20, class: 'ev-tick' }));
    if ((hour - from) % step === 0) svg.append(s('text', { x: x(hour), y: height - 6, class: 'ev-hour', 'text-anchor': 'middle' }, hourText(hour)));
  }
  const spoken = [];
  all.forEach((row, index) => {
    const extra = index >= rows.length;
    const top = index * rowHeight + (extra ? gap : 0);
    const middle = top + rowHeight / 2;
    const group = s('g', { class: 'ev-row' + (row.selected && !extra ? ' is-on' : '') });
    if (row.selected && !extra) group.append(s('rect', { x: 0, y: top + 2, width: W, height: rowHeight - 4, rx: 5, class: 'ev-sel' }));
    const label = extra ? 'Day ' + row.day + ' ' + name(row.city) : name(row.city);
    const title = s('text', { x: 6, y: middle + 5, class: 'ev-town' }, label);
    if (label.length * 7.4 > labelWidth - 10) {
      title.setAttribute('textLength', labelWidth - 10);
      title.setAttribute('lengthAdjust', 'spacingAndGlyphs');
    }
    group.append(title, s('line', { x1: x(from), x2: x(to), y1: middle, y2: middle, class: 'ev-base' }));
    for (const span of row.spans) {
      const size = { drive: 12, night: 14, unassessed: 10, stop: 7 }[span.kind];
      // Very short runs keep a visible sliver. The durations in text stay exact.
      const bar = s('rect', { x: x(span.from), y: middle - size / 2, width: Math.max(1.5, x(span.to) - x(span.from)), height: size, class: 'ev-' + span.kind });
      if (span.kind === 'night') bar.setAttribute('fill', 'url(#ev-hatch)');
      group.append(bar);
    }
    if (row.sunset !== null) group.append(s('line', { x1: x(row.sunset), x2: x(row.sunset), y1: middle - 13, y2: middle + 13, class: 'ev-sun' }));
    group.append(s('circle', { cx: x(row.end), cy: middle, r: 5, class: 'ev-stay' }),
      s('text', { x: x(row.end) + 9, y: middle + 5, class: 'ev-arr' }, clockText(row.endStamp)));
    svg.append(group);
    spoken.push(`Day ${row.day}, ${row.final ? 'finish' : 'estimated arrival'} in ${name(row.city)} ${clockText(row.endStamp)} ${zone(row.endStamp, row.city)}`
      + (row.sunsetStamp ? `, sunset there ${clockText(row.sunsetStamp)}` : ''));
  });
  svg.setAttribute('aria-label', 'Evening clock. ' + spoken.join('. ') + '.');
  const axisStamp = selected.timeline[0].time;
  const axisZone = zone(axisStamp, selected.timeline[0].city);
  const shifted = all.some(row => offsetMinutes(row.endStamp) !== axisOffset);
  const caption = `Bars use ${axisZone} time. Arrival and finish labels use each town's local time${shifted ? ', which differs for some rows' : ''}.`;
  return { svg, caption };
}

export const EVENING_KEY = [['drive', 'Daylight driving'], ['dark', 'Driving after dark'], ['unassessed', 'Not assessed'],
  ['stop', 'Visit or break'], ['sun', 'Sunset at that town'], ['stay', 'Arrival or finish']];
