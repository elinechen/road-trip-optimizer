import { plan, InputError, DataUnavailable } from './planner.mjs';

let source;

function labelSameNames(rows) {
  const nameKey = row => row.city + '/' + row.name.trim().toLowerCase();
  const counts = new Map();
  for (const row of rows) counts.set(nameKey(row), (counts.get(nameKey(row)) ?? 0) + 1);
  return rows.map(row => ({ ...row, same_name: counts.get(nameKey(row)) > 1 }));
}

self.addEventListener('message', async ({ data: message }) => {
  const { id, type } = message;
  try {
    source ??= fetch(new URL('./data/dataset.json', import.meta.url)).then(async response => {
      if (!response.ok) throw new DataUnavailable('The geographic dataset is unavailable.');
      const data = await response.json();
      if (data.version !== 1 || !['synthetic_demo', 'private_osm_osrm', 'osm_extract'].includes(data.source)
          || ![data.cities, data.attractions, data.hotels].every(Array.isArray) || !data.routes || !data.details) {
        throw new DataUnavailable('The geographic dataset could not be loaded.');
      }
      if (data.source === 'osm_extract' && (data.data_license !== 'ODbL-1.0'
          || !/^\d{4}-\d{2}-\d{2}$/.test(data.sourceDate ?? '') || !data.snapshot)) {
        throw new DataUnavailable('The geographic snapshot is missing its source or license.');
      }
      for (const [key, detail] of Object.entries(data.details)) {
        const row = data.routes[key];
        if (row && ((detail.seconds ?? row.seconds) !== row.seconds || (detail.meters ?? row.meters) !== row.meters)) {
          throw new DataUnavailable('Route detail does not match the distance or time estimate.');
        }
      }
      return data;
    }).catch(error => {
      source = undefined;
      if (error instanceof DataUnavailable) throw error;
      throw new DataUnavailable('The geographic dataset could not be loaded.');
    });
    const data = await source;
    const result = type === 'catalog'
      ? { cities: data.cities, source: data.source, sourceDate: data.sourceDate, analyzed: Object.values(data.details).filter(route => route.edges?.length).length, attractions: labelSameNames(data.attractions), hotels: labelSameNames(data.hotels),
          geometry: Object.fromEntries(Object.entries(data.details).filter(([key]) => data.routes[key]).map(([key, route]) => [key, route.geometry])) }
      : plan(data, message.input);
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, problem: {
      kind: error instanceof InputError ? 'input' : 'data',
      message: error instanceof InputError || error instanceof DataUnavailable ? error.message : 'Trip data is temporarily unavailable.'
    } });
  }
});
