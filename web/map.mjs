const $ = id => document.getElementById(id);
const svgNS = 'http://www.w3.org/2000/svg';
const svg = (tag, attributes, text) => {
  const node = document.createElementNS(svgNS, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (text) node.textContent = text;
  return node;
};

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
  const scale = Math.min((canvasWidth - (canvasWidth < 500 ? 104 : 280)) / (width * aspect), (canvasHeight - 130) / height);
  return ([x, y]) => [canvasWidth / 2 + (x - cx) * aspect * scale, canvasHeight * .47 - (y - cy) * scale];
}

function grid(width, height) {
  const defs = svg('defs', {});
  const pattern = svg('pattern', { id: 'map-grid', width: 40, height: 40, patternUnits: 'userSpaceOnUse' });
  pattern.append(svg('path', { d: 'M 40 0 L 0 0 0 40', fill: 'none', stroke: '#d8d6c1', 'stroke-width': 1 }));
  defs.append(pattern);
  return [defs, svg('rect', { width, height, fill: '#ede9d7' }),
    svg('rect', { width, height, fill: 'url(#map-grid)' })];
}

function labelCities(scene, cities, project, width) {
  const points = cities.map(city => project([city.lon, city.lat]));
  const occupied = points.map(([x, y]) => [x - 12, y - 12, x + 12, y + 12]);
  for (const [index, place] of cities.entries()) {
    const [x, y] = points[index];
    const dot = svg('circle', { cx: x, cy: y, r: 11, fill: '#224d3a', stroke: '#fffdf8', 'stroke-width': 2 });
    dot.append(svg('title', {}, place.name));
    scene.append(dot, svg('text', { x, y, 'dominant-baseline': 'central', 'text-anchor': 'middle',
      'font-size': 11, 'font-weight': 750, fill: '#fffdf8' }, String(index + 1)));
    const textWidth = place.name.length * 7.5;
    const center = Math.min(width - 8 - textWidth / 2, Math.max(8 + textWidth / 2, x));
    const candidates = [[center, y - 17, 'middle'], [x + 16, y + 4, 'start'],
      [center, y + 26, 'middle'], [x - 16, y + 4, 'end'], [center, y - 35, 'middle']];
    const label = candidates.find(([left, top, align]) => {
      const start = left - (align === 'middle' ? textWidth / 2 : align === 'end' ? textWidth : 0);
      const box = [start - 2, top - 12, start + textWidth + 2, top + 2];
      if (box[0] < 1 || box[2] > width - 1 || occupied.some(o => box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1])) return false;
      occupied.push(box);
      return true;
    });
    if (label) {
      const [left, top, align] = label;
      scene.append(svg('text', { x: left, y: top, 'text-anchor': align,
        'font-size': 14, 'font-weight': 700, fill: '#20312b', 'paint-order': 'stroke',
        stroke: '#ede9d7', 'stroke-width': 4 }, place.name));
    }
  }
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
  const size = () => compact.matches ? [432, 305] : [800, 380];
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
    outline.replaceChildren(...grid(width, height));
    for (const path of paths) {
      const attributes = {
        points: path.path.map(p => project(p).join(',')).join(' '),
        fill: 'none', stroke: path.detailed ? '#28563f' : '#5f6f62', 'stroke-width': 4,
        'stroke-dasharray': path.detailed ? 'none' : '8 7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round'
      };
      outline.append(svg('polyline', attributes));
    }
    for (const [group, color] of [[data.attractions, '#9a522e'], [data.hotels, '#864431']]) {
      for (const place of group) {
        const [cx, cy] = project([place.lon, place.lat]);
        const pin = svg('circle', { cx, cy, r: 5, fill: color, stroke: '#fffdf8', 'stroke-width': 2 });
        pin.append(svg('title', {}, place.name));
        outline.append(pin);
      }
    }
    labelCities(outline, data.cities, project, width);
    const legend = svg('g', { 'aria-hidden': 'true', transform: 'translate(30 ' + (height - 52) + ')' });
    legend.append(svg('line', { x1: 0, y1: 0, x2: 26, y2: 0, stroke: '#28563f', 'stroke-width': 4 }),
      svg('text', { x: 33, y: 4, fill: '#344d3e', 'font-size': 13 }, data.synthetic ? 'Detailed synthetic leg' : data.generated ? 'OSRM road geometry' : 'Archived road geometry'),
      svg('line', { x1: 0, y1: 20, x2: 26, y2: 20, stroke: '#5f6f62', 'stroke-width': 4, 'stroke-dasharray': '5 4' }),
      svg('text', { x: 33, y: 24, fill: '#344d3e', 'font-size': 13 }, 'City-to-city connector'));
    outline.append(legend);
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
      L.polyline(points, { color: '#28563f', weight: 4, className: 'routed-leg' })
        .bindPopup(popup(path.start.name + ' → ' + path.end.name, data.generated ? 'OSRM route from the dated OSM snapshot' : 'Archived OSRM route geometry')).addTo(overlay);
    }
    for (const [group, kind, color] of [[data.attractions, 'attraction', '#9a522e'], [data.hotels, 'lodging', '#7d5b1e']]) {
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
      const icon = L.divIcon({ className: 'city-pin', html: text, iconSize: [24, 24], iconAnchor: [12, 12] });
      const marker = L.marker(coords, { icon, title: city.name, riseOnHover: true })
        .bindPopup(popup(city.name, 'City reference point. Road endpoints and selected listings can differ.'));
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
  return { draw, reset: () => zoomTo(1) };
}
