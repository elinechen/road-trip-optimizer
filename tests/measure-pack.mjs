import { readFileSync, statSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { gzipSync } from 'node:zlib';
import { plan } from '../web/planner.mjs';

const path = process.argv[2];
if (!path) throw Error('Pass a local dataset file path.');
const readStarted = performance.now();
const raw = readFileSync(path);
const parsed = JSON.parse(raw);
const parseMillis = performance.now() - readStarted;
const snapshot = (route, nights) => ({
  route, nights, mode: 'major', date: '2027-02-15', start: '14:00',
  next_start: '09:00', buffer: 0, max_drive: 0, budget: 1000, value: 25, review: .5, visits: [],
  price_source: parsed.source === 'osm_extract' ? 'manual' : 'demo', offers: route.slice(1).map(city => ({
    city, hotel: null, price: city === 1 ? 80 : city === 9 ? 130 : 100
  }))
});

function times(input, iterations) {
  const ms = [];
  let options;
  for (let i=0; i<iterations; i++) {
    const start = performance.now();
    options = plan(parsed, input).options.length;
    ms.push(performance.now()-start);
  }
  ms.sort((a,b)=>a-b);
  return { options, iterations, median_ms: ms[Math.floor(ms.length/2)], max_ms: ms.at(-1) };
}

const short = times(snapshot([7,1,9],1),5);
const maximum = times(snapshot([7,8,4,6,5,3,2,1,9],3),3);
const memory = process.memoryUsage();
console.log(JSON.stringify({ source: parsed.source, package_bytes: statSync(path).size,
  gzip_bytes: gzipSync(raw).length, read_and_parse_ms: parseMillis, default: short, nine_cities_three_nights: maximum,
  final_node_memory_bytes: { rss: memory.rss, heapUsed: memory.heapUsed },
  note: 'Local Node planner timings. Not a WAN, Safari, or physical-mobile benchmark.' },null,2));
