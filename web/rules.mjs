// Pure trip rules shared by the planner and, from Phase 2, the main thread.
// No I/O, no DOM, no dataset access. Changing anything here changes planner results.

export const ZONES = { Arizona: 'America/Phoenix', Nevada: 'America/Los_Angeles' };

// NOAA GML approximate sunrise and sunset for the UTC-midnight `day` (ms) at lat/lon.
// Returns [sunrise, sunset] as epoch ms. https://gml.noaa.gov/grad/solcalc/solareqns.PDF
export function solarWindow(day, lat, lon) {
  const year = new Date(day).getUTCFullYear();
  const yearStart = Date.UTC(year, 0, 1);
  const g = 2 * Math.PI * (day - yearStart) / (Date.UTC(year + 1, 0, 1) - yearStart);
  const { cos, sin, tan, acos, PI } = Math;
  const eq = 229.18 * (0.000075 + 0.001868*cos(g) - 0.032077*sin(g) - 0.014615*cos(2*g) - 0.040849*sin(2*g));
  const dec = 0.006918 - 0.399912*cos(g) + 0.070257*sin(g) - 0.006758*cos(2*g)
    + 0.000907*sin(2*g) - 0.002697*cos(3*g) + 0.00148*sin(3*g);
  const latitude = lat * PI / 180;
  const angle = acos(cos(90.833 * PI / 180) / (cos(latitude) * cos(dec)) - tan(latitude) * tan(dec)) * 180 / PI;
  const noon = 720 - 4 * lon - eq;
  return [day + (noon - 4 * angle) * 60_000, day + (noon + 4 * angle) * 60_000];
}

// Integer sort key: the score in millionths of a dollar, so float noise in the last bits cannot
// decide between equal scores. Scores stay far below Number.MAX_SAFE_INTEGER / 1e6 (about 9e9).
export const scoreKey = score => Math.round(score * 1_000_000);

// Rank order: options that meet the driving preference first, then lower score key, then option key.
export const compareOptions = (a, b) => Number(a.status !== 'meets') - Number(b.status !== 'meets')
  || scoreKey(a.score) - scoreKey(b.score) || (a.key < b.key ? -1 : Number(a.key > b.key));

// Fictional city price used by demo mode. Canonical for the page and the planner.
export const demoPrice = city => ({ 1: 80, 9: 130 }[city] ?? 100);

// Reminders about an option that may still be eligible. Separate from reasonsOf on purpose.
export const advisoriesOf = option => option.status === 'review' ? ['night_review'] : [];

// Why an option is not eligible, in a fixed order. Empty exactly when option.eligible is true.
export function reasonsOf(option) {
  const reasons = [];
  if (!option.within_budget) reasons.push('over_budget');
  if (!option.daily_ok) reasons.push('over_daily_limit');
  if (option.status === 'outside') reasons.push('after_dark');
  if (option.status === 'unverified') reasons.push('dark_unverified');
  return reasons;
}

// Linear point on a leg's [lon, lat] geometry at a run position (edge index + fraction).
export function pointAt(geometry, position) {
  if (!Number.isFinite(position) || position < 0 || position > geometry.length - 1) {
    throw new RangeError('Position must be inside the leg geometry.');
  }
  const index = Math.max(0, Math.min(Math.floor(position), geometry.length - 2));
  const fraction = position - index;
  const [a, b] = [geometry[index], geometry[index + 1]];
  return [a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction];
}
