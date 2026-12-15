import { pointAt } from './rules.mjs';

const $ = id => document.getElementById(id);
const svgNS = 'http://www.w3.org/2000/svg';
const svg = (tag, attributes, text) => {
  const node = document.createElementNS(svgNS, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (text) node.textContent = text;
  return node;
};

// Stretches of a leg's geometry that the planner models as after dark or cannot assess.
function darkStretches(path, light) {
  const points = path.path;
  return (light?.runs ?? []).filter(([state, , , from, to]) => state !== 'day' && from !== null && to <= points.length - 1)
    .map(([state, , , from, to]) => {
      const inner = points.slice(Math.floor(from) + 1, Math.ceil(to));
      return { state, points: [pointAt(points, from), ...inner, pointAt(points, to)] };
    });
}

const assets = {
  css: {
    url: './vendor/leaflet.css',
    sri: 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY='
  },
  js: {
    url: './vendor/leaflet.js',
    sri: 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo='
  }
};

function resource(type) {
  return new Promise((resolve, reject) => {
    const node = document.createElement(type === 'css' ? 'link' : 'script');
    if (type === 'css') {
      node.rel = 'stylesheet';
      node.href = assets.css.url;
    } else node.src = assets.js.url;
    node.integrity = assets[type].sri;
    node.onload = () => resolve(node);
    node.onerror = () => {
      node.remove();
      reject(new Error('Street map assets are unavailable.'));
    };
    document.head.append(node);
  });
}

function connect(cities, geometry) {
  return cities.slice(1).map((end, index) => {
    const start = cities[index];
    const path = geometry[start.id + '-' + end.id];
    return {
      start, end, detailed: Boolean(path),
      path: path ?? [[start.lon, start.lat], [end.lon, end.lat]]
    };
  });
}

function projection(points, canvasWidth, canvasHeight) {
  const xs = points.map(p => p[0]);
  const ys = points.map(p => p[1]);
  const width = Math.max(.01, Math.max(...xs) - Math.min(...xs));
  const height = Math.max(.01, Math.max(...ys) - Math.min(...ys));
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
  const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
  const aspect = Math.cos(cy * Math.PI / 180);
  const scale = Math.min((canvasWidth - (canvasWidth < 640 ? 104 : 176)) / (width * aspect), (canvasHeight - 130) / height);
  return ([x, y]) => [canvasWidth / 2 + (x - cx) * aspect * scale, canvasHeight * .47 - (y - cy) * scale];
}

// A plain sheet with a true scale: one degree of latitude is about 69 miles.
function sheet(width, height, project) {
  const perMile = Math.abs(project([0, 1])[1] - project([0, 0])[1]) / 69.05;
  const miles = [200, 100, 50, 25, 10, 5, 2, 1].find(n => n * perMile <= 140) ?? 1;
  const end = 16 + miles * perMile;
  const y = height - 18;
  return [svg('rect', { width, height, class: 'sheet' }),
    svg('path', { d: `M16 ${y - 5}V${y}H${end}V${y - 5}`, class: 'scale-bar' }),
    svg('text', { x: 16, y: y - 10, class: 'scale-text' }, miles + ' mi')];
}

const overlaps = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

function labelCities(scene, cities, project, width, height, overnight, blocked) {
  const points = cities.map(city => project([city.lon, city.lat]));
  const occupied = [...blocked, ...points.map(([x, y]) => [x - 17, y - 17, x + 17, y + 17])];
  const markers = [];
  const names = [];
  // Ends and overnight stops get the best places.
  const order = [...cities.keys()].sort((a, b) => rank(b) - rank(a));
  function rank(index) {
    return (overnight.includes(cities[index].id) ? 2 : 0) + (index === 0 || index === cities.length - 1 ? 1 : 0);
  }
  for (const index of order) {
    const place = cities[index];
    const [x, y] = points[index];
    const textWidth = place.name.length * 7.8;
    const near = [[0, -23, 'middle'], [20, 5, 'start'], [0, 32, 'middle'], [-20, 5, 'end']];
    // Farther places get a leader line back to their own marker.
    const far = [46, 70, 96].flatMap(d => [[0, -d, 'middle'], [0, d, 'middle'], [d, -d / 2, 'start'], [-d, -d / 2, 'end'], [d, d / 2, 'start'], [-d, d / 2, 'end']]);
    for (const [step, [dx, dy, align]] of [...near, ...far].entries()) {
      const left = x + dx - (align === 'middle' ? textWidth / 2 : align === 'end' ? textWidth : 0);
      const box = [left - 2, y + dy - 13, left + textWidth + 2, y + dy + 4];
      if (box[0] < 1 || box[2] > width - 1 || box[1] < 1 || box[3] > height - 1 || occupied.some(o => overlaps(box, o))) continue;
      // Without a leader, a label must sit nearer its own marker than any other.
      const center = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
      const own = Math.hypot(center[0] - x, center[1] - y);
      const leader = step >= near.length;
      if (!leader && points.some(([px, py], other) => other !== index && Math.hypot(center[0] - px, center[1] - py) < own)) continue;
      occupied.push(box);
      if (leader) names.push(svg('line', { x1: x, y1: y, x2: Math.min(box[2], Math.max(box[0], x)), y2: dy < 0 ? box[3] : box[1], class: 'leader' }));
      names.push(svg('text', { x: x + dx, y: y + dy, 'text-anchor': align, class: overnight.includes(place.id) ? 'city-label stay' : 'city-label' }, place.name));
      break;
    }
  }
  for (const [index, place] of cities.entries()) {
    const [x, y] = points[index];
    const last = index === 0 || index === cities.length - 1;
    const stay = overnight.includes(place.id);
    if (stay) markers.push(svg('circle', { cx: x, cy: y, r: 16, class: 'stay-ring' }));
    const dot = svg('circle', { cx: x, cy: y, r: 11, class: 'city-dot' + (last ? ' terminus' : '') });
    dot.append(svg('title', {}, stay ? place.name + ' (overnight stop)' : place.name));
    markers.push(dot, svg('text', { x, y, 'dominant-baseline': 'central', 'text-anchor': 'middle', class: 'city-number' + (last ? ' terminus' : '') }, String(index + 1)));
  }
  scene.append(...names, ...markers);
}

export function routeMap(inputs) {
  const outline = $('map');
  const toggle = $('liveToggle');
  let zoom = 1;
  let live;
  let overlay;
  let loading = false;
  let library;
  let fitKey = '';
  let tileWarning = false;
  let drawn = false;
  const compact = matchMedia('(max-width: 600px)');
  // One viewBox unit per CSS pixel, so labels keep their size in any column.
  const size = () => outline.clientWidth ? [outline.clientWidth, outline.clientHeight] : compact.matches ? [432, 305] : [800, 380];
  let measured = '';
  new ResizeObserver(() => {
    const now = outline.clientWidth + 'x' + outline.clientHeight;
    if (drawn && outline.clientWidth && now !== measured) requestAnimationFrame(draw);
    measured = now;
  }).observe(outline);
  compact.addEventListener('change', () => { if (drawn) draw(); });

  function zoomTo(value) {
    zoom = Math.max(1, Math.min(4, value));
    const [width, height] = size();
    const w = width / zoom;
    const h = height / zoom;
    outline.setAttribute('viewBox', [(width - w) / 2, (height - h) / 2, w, h].join(' '));
  }
  $('zoomIn').onclick = () => zoomTo(zoom * 1.25);
  $('zoomOut').onclick = () => zoomTo(zoom / 1.25);
  $('resetMap').onclick = () => zoomTo(1);

  function draw() {
    const data = inputs();
    const paths = connect(data.cities, data.geometry);
    const points = [...paths.flatMap(path => path.path), ...data.attractions.map(p => [p.lon, p.lat]),
      ...data.hotels.map(p => [p.lon, p.lat])];
    if (!points.length) return;
    drawn = true;
    const [width, height] = size();
    const project = projection(points, width, height);
    zoomTo(zoom);
    outline.replaceChildren(...sheet(width, height, project));
    for (const path of paths) {
      outline.append(svg('path', { d: 'M' + path.path.map(p => project(p).join(' ')).join('L'), fill: 'none',
        stroke: '#ffffff', 'stroke-width': 12, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
      const attributes = {
        points: path.path.map(p => project(p).join(',')).join(' '),
        fill: 'none', stroke: path.detailed ? '#146a4c' : '#66736a', 'stroke-width': 5,
        'stroke-dasharray': path.detailed ? 'none' : '8 7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round'
      };
      outline.append(svg('polyline', attributes));
    }
    for (const [index, path] of paths.entries()) {
      for (const stretch of darkStretches(path, data.lights[index])) {
        outline.append(svg('path', { d: 'M' + stretch.points.map(p => project(p).join(' ')).join('L'), fill: 'none',
          class: 'night-run ' + stretch.state }));
      }
    }
    for (const [group, color] of [[data.attractions, '#b4531f'], [data.hotels, '#4b4a9c']]) {
      for (const place of group) {
        const [cx, cy] = project([place.lon, place.lat]);
        const pin = svg('circle', { cx, cy, r: 5, fill: color, stroke: '#fffdf8', 'stroke-width': 2 });
        pin.append(svg('title', {}, place.name));
        outline.append(pin);
      }
    }
    // The zoom control covers the lower right corner, so no label may go there.
    const tools = [width - 165, height - 60, width, height];
    const scale = [0, height - 46, 170, height];
    labelCities(outline, data.cities, project, width, height, data.overnight, [tools, scale]);
    // The legend names only what is on this map.
    for (const [key, shown] of [['gap', paths.some(path => !path.detailed)], ['dark', Boolean(outline.querySelector('.night-run'))],
      ['night', data.overnight.length > 0], ['visit', data.attractions.length > 0], ['lodging', data.hotels.length > 0]]) {
      document.querySelector('.legend .key-' + key).parentElement.hidden = !shown;
    }
    $('legendRoad').textContent = data.synthetic ? 'Detailed synthetic leg' : data.generated ? 'OSRM road geometry' : 'Archived road geometry';
    const links = $('maplinks');
    links.replaceChildren(document.createTextNode('Open a city on OpenStreetMap '));
    for (const [index, city] of data.cities.entries()) {
      if (index) links.append(document.createTextNode(' · '));
      const link = document.createElement('a');
      link.href = 'https://www.openstreetmap.org/?mlat=' + city.lat + '&mlon=' + city.lon + '#map=12/' + city.lat + '/' + city.lon;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = city.name;
      links.append(link);
    }
    if (live) updateLive(data, paths);
  }

  function popup(name, description) {
    const box = document.createElement('div');
    const title = document.createElement('strong');
    const context = document.createElement('div');
    title.textContent = name;
    context.textContent = description;
    box.append(title, context);
    return box;
  }

  function liveStatus(data = inputs()) {
    if (!live) return;
    const missing = connect(data.cities, data.geometry).filter(leg => !leg.detailed).length;
    const text = ['OpenStreetMap tiles'];
    if (data.synthetic) text.push('Street geometry unavailable in the synthetic demo');
    else if (missing) text.push('Street geometry unavailable for ' + missing + (missing === 1 ? ' leg' : ' legs'));
    else text.push(data.generated ? 'OSRM road geometry' : 'Archived OSRM geometry');
    if (tileWarning) text.push('Some tiles failed. The offline outline is available.');
    const places = data.cities.map(city => live.latLngToContainerPoint([city.lat, city.lon]));
    if (places.some((a, i) => places.slice(i + 1).some(b => a.distanceTo(b) < 24))) {
      text.push('Zoom in to separate nearby stops.');
    }
    $('mapStatus').textContent = text.join(' · ');
  }

  function updateLive(data, paths) {
    const L = window.L;
    overlay.clearLayers();
    const bounds = [];
    for (const path of paths) {
      if (data.synthetic || !path.detailed) continue;
      const points = path.path.map(([lon, lat]) => [lat, lon]);
      for (const point of points) bounds.push(point);
      L.polyline(points, { color: '#1f6b4c', weight: 5, className: 'routed-leg' })
        .bindPopup(popup(path.start.name + ' → ' + path.end.name, data.generated ? 'OSRM route from the dated OSM snapshot' : 'Archived OSRM route geometry')).addTo(overlay);
    }
    for (const [index, path] of paths.entries()) {
      if (data.synthetic || !path.detailed) continue;
      for (const stretch of darkStretches(path, data.lights[index])) {
        L.polyline(stretch.points.map(([lon, lat]) => [lat, lon]), { weight: 5, className: 'night-run ' + stretch.state, interactive: false }).addTo(overlay);
      }
    }
    for (const [group, kind, color] of [[data.attractions, 'attraction', '#b4531f'], [data.hotels, 'lodging', '#4b4a9c']]) {
      for (const place of group) {
        const coords = [place.lat, place.lon];
        bounds.push(coords);
        const description = (data.synthetic ? 'Selected demo ' : 'Selected OSM listing · ') + kind;
        L.circleMarker(coords, { radius: 6, color: '#fffdf8', fillColor: color, fillOpacity: 1, className: 'route-' + kind })
          .bindPopup(popup(place.name, description)).addTo(overlay);
      }
    }
    for (const [index, city] of data.cities.entries()) {
      const coords = [city.lat, city.lon];
      bounds.push(coords);
      const text = document.createElement('span');
      text.textContent = String(index + 1);
      text.setAttribute('aria-hidden', 'true');
      const stay = data.overnight.includes(city.id);
      const last = index === 0 || index === data.cities.length - 1;
      const icon = L.divIcon({ className: 'city-pin' + (last ? ' terminus' : '') + (stay ? ' overnight' : ''), html: text, iconSize: [24, 24], iconAnchor: [12, 12] });
      const marker = L.marker(coords, { icon, title: city.name, riseOnHover: true })
        .bindPopup(popup(city.name, (stay ? 'Overnight stop in the selected plan. ' : '') + 'City reference point. Road endpoints and selected listings can differ.'));
      marker.on('add', () => marker.getElement().setAttribute('aria-label', 'Stop ' + (index + 1) + ', ' + city.name));
      marker.addTo(overlay);
    }
    const key = JSON.stringify([data.cities.map(c => c.id), data.attractions.map(p => p.id), data.hotels.map(p => p.id)]);
    if (key !== fitKey && bounds.length) {
      fitKey = key;
      // Reserve space for the Leaflet zoom buttons and map attribution.
      live.fitBounds(bounds, { paddingTopLeft: [24, 84], paddingBottomRight: [24, 32], maxZoom: 12, animate: false });
    }
    liveStatus(data);
  }

  function offline(message) {
    const current = live;
    live = overlay = undefined;
    current?.remove();
    fitKey = '';
    tileWarning = false;
    $('liveMap').hidden = true;
    $('outlineWrap').hidden = false;
    toggle.textContent = 'Show street map';
    toggle.setAttribute('aria-pressed', 'false');
    $('mapStatus').textContent = message;
  }

  async function loadLeaflet() {
    library ??= Promise.allSettled([resource('css'), resource('js')]).then(results => {
      if (!window.L || results.some(result => result.status === 'rejected')) {
        for (const item of results) if (item.status === 'fulfilled') item.value.remove();
        throw new Error('Street map assets are unavailable.');
      }
    }).catch(error => {
      library = undefined;
      throw error;
    });
    return library;
  }

  toggle.onclick = async () => {
    if (loading) return;
    if (live) {
      offline('Offline route outline');
      return;
    }
    loading = true;
    toggle.disabled = true;
    $('mapStatus').textContent = 'Loading street map…';
    try {
      await loadLeaflet();
      const L = window.L;
      $('liveMap').hidden = false;
      const map = L.map('liveMap', { scrollWheelZoom: false });
      live = map;
      overlay = L.layerGroup().addTo(map);
      draw();
      map.on('zoomend', () => liveStatus());
      map.on('resize', () => {
        fitKey = '';
        draw();
      });
      const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      });
      let failures = 0;
      tiles.on('loading', () => { failures = 0; });
      tiles.on('tileerror', () => { failures++; });
      tiles.on('load', () => {
        if (live !== map) return;
        if (failures && !$('liveMap').querySelector('.leaflet-tile-loaded')) {
          queueMicrotask(() => {
            if (live === map) offline('Street map unavailable. Showing the offline outline.');
          });
          return;
        }
        tileWarning = failures > 0;
        liveStatus();
      });
      tiles.addTo(map);
      $('outlineWrap').hidden = true;
      toggle.textContent = 'Show offline outline';
      toggle.setAttribute('aria-pressed', 'true');
      liveStatus();
      map.invalidateSize();
    } catch {
      offline('Street map unavailable. Showing the offline outline.');
    } finally {
      loading = false;
      toggle.disabled = false;
    }
  };
  // The map column changes size when the view changes.
  const resize = () => requestAnimationFrame(() => {
    live?.invalidateSize();
    if (drawn) draw();
  });
  return { draw, resize, reset: () => zoomTo(1) };
}
