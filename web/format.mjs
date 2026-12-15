// Display formatting and result wording. Pure: no DOM, no planner.
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
export const usd = cents => currency.format(cents / 100);

export const duration = seconds => {
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? minutes + ' min' : Math.floor(minutes / 60) + ' hr ' + minutes % 60 + ' min';
};

const dayFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
// Format the planner's local timestamp as written. No time zone conversion happens here.
export const dayText = text => dayFormat.format(Date.parse(text.slice(0, 10) + 'T00:00:00Z'));
export const clockText = text => {
  const hour = Number(text.slice(11, 13));
  return (hour % 12 || 12) + ':' + text.slice(14, 16) + (hour < 12 ? ' AM' : ' PM');
};

// Why an option is not eligible (codes from rules.reasonsOf). limitHours is the limit that was compared.
export function rejectionText(code, option, limitHours) {
  if (code === 'over_budget') return 'Over budget';
  if (code === 'over_daily_limit') {
    const excess = Math.max(...Object.values(option.daily_drives)) - limitHours * 3600;
    return 'Exceeds the daily driving limit by ' + (excess < 60 ? Math.max(.1, excess).toFixed(1) + ' sec' : duration(excess));
  }
  if (code === 'after_dark') return 'The model estimates driving after dark';
  return 'Daylight is uncertain with the available route data';
}

// Reminders that do not make an option ineligible (codes from rules.advisoriesOf).
export const ADVISORY_TEXT = { night_review: 'Review the modeled night driving' };

export const recommendationText = option => option.status === 'meets'
  ? 'Ranked first: it meets your driving preference and has the lowest decision score among eligible plans that do.'
  : 'Ranked first: no eligible plan fully meets your driving preference, and this one has the lowest decision score.';

// Zone abbreviation for a planner stamp: Arizona keeps MST, Nevada follows Pacific time.
export const zoneText = (stamp, state) => state === 'Arizona' ? 'MST' : stamp.endsWith('-07:00') ? 'PDT' : 'PST';

// Modeled night driving for a whole plan, from the planner's per-leg bounds. Sub-minute stays visible.
export function nightText(option) {
  if (option.legs.some(leg => leg.night_bounds === null)) return 'Night driving not fully assessed';
  const [low, high] = [0, 1].map(side => option.legs.reduce((total, leg) => total + leg.night_bounds[side], 0));
  if (high <= 1e-5) return 'No modeled driving after dark';
  if (high < 60) return 'Under 1 min of modeled driving after dark';
  const [a, b] = [Math.round(low / 60), Math.round(high / 60)];
  return (a === b ? a : a + '\u2013' + b) + ' min of modeled driving after dark';
}
