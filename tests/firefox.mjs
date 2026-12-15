import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { productCases } from './product-browser-cases.mjs';
const { firefox } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');

const [file, out] = process.argv.slice(2);
const root = fileURLToPath(new URL('../', import.meta.url));
const datasetBytes = await readFile(file);
const dataset = JSON.parse(datasetBytes);
await mkdir(out, { recursive: true });
const chromeTests = await readFile(join(root, 'tests/browser.mjs'), 'utf8');
const hook = chromeTests.match(/Page\.addScriptToEvaluateOnNewDocument'[^\x60]*\x60([^\x60]+)\x60/)[1];
const types = new Map([
  ['/', ['index.html', 'text/html']], ['/app.mjs', ['app.mjs', 'text/javascript']],
  ['/map.mjs', ['map.mjs', 'text/javascript']], ['/worker.mjs', ['worker.mjs', 'text/javascript']],
  ['/planner.mjs', ['planner.mjs', 'text/javascript']], ['/rules.mjs', ['rules.mjs', 'text/javascript']], ['/client.mjs', ['client.mjs', 'text/javascript']], ['/evening.mjs', ['evening.mjs', 'text/javascript']], ['/format.mjs', ['format.mjs', 'text/javascript']], ['/style.css', ['style.css', 'text/css']], ['/logo.svg', ['logo.svg', 'image/svg+xml']],
  ['/vendor/leaflet.js', ['vendor/leaflet.js', 'text/javascript']],
  ['/vendor/leaflet.css', ['vendor/leaflet.css', 'text/css']], ['/data/dataset.json', [null, 'application/json']]
]);
const headers = Object.fromEntries((await readFile(join(root, 'web/_headers'), 'utf8')).split('\n').filter(l=>l.startsWith('  ')).map(line => {
  const i = line.indexOf(':'); return [line.slice(0, i).trim(), line.slice(i+1).trim()];
}));
const tile = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN48/YZAAWIAsDpZfkJAAAAAElFTkSuQmCC', 'base64');
let mode = {};
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const entry=types.get(path);
  if(!entry) return res.writeHead(404).end();
  const [name,type]=entry;
  let bytes;
  if (path==='/data/dataset.json' && mode.file==='missing') return res.writeHead(503).end();
  if (path==='/worker.mjs' && mode.worker==='missing') return res.writeHead(503).end();
  if (path==='/data/dataset.json' && (!mode.file || mode.file==='ok')) bytes=datasetBytes;
  else if (path==='/data/dataset.json') {
    const data=structuredClone(dataset);
    if(mode.file==='missing-route') delete data.routes['7-1'];
    if(mode.file==='mismatched-detail') data.details['7-1'].seconds=data.routes['7-1'].seconds+10;
    bytes=JSON.stringify(data);
  } else bytes=await readFile(join(root,'web',name));
  res.writeHead(200,{...headers,'Content-Type':type,'Cache-Control':'no-store'}).end(bytes);
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
let browser;
try {
  browser=await firefox.launch({headless:true, firefoxUserPrefs:{
    'network.proxy.type':0, 'network.trr.mode':5, 'app.update.enabled':false,
    'network.captive-portal-service.enabled':false, 'network.connectivity-service.enabled':false,
    'network.dns.disablePrefetch':true, 'network.prefetch-next':false
  }});
  const context=await browser.newContext({ viewport:{width:1440,height:900}});
  const page=await context.newPage();
  await page.addInitScript({content:hook});
  const uncaught=[];
  const errors=[];
  const networkFailures=[];
  page.on('requestfailed', r=>networkFailures.push({type:r.resourceType(), error:r.failure()?.errorText}));
  page.on('response', r=>{if(r.status()>=400) networkFailures.push({type:r.request().resourceType(),status:r.status()});});
  page.on('pageerror', e=>uncaught.push(e.message));
  page.on('console', m=>{ if(m.type()==='error') errors.push(m.text()); });
  await context.route('**/*', (route)=>{
    const url=new URL(route.request().url());
    if(url.origin===origin) return route.continue();
    if(url.hostname==='tile.openstreetmap.org' && mode.tiles==='mock') return route.fulfill({body:tile,contentType:'image/png'});
    return route.abort();
  });
  const results={};
  async function test(name,run) {
    mode={};
    try{ results[name]={passed:true,detail:await run()}; }
    catch(e){ results[name]={passed:false,detail:e.message}; }
    console.log(name,JSON.stringify(results[name]));
  }
  async function until(expression) {
    for(let i=0;i<120;i++){
      if(await page.evaluate(expression)) return;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    throw new Error("Condition did not occur: "+expression);
  }
  async function navigate(ready=true){
    assert.equal((await page.goto(origin+'/'))?.status(),200);
    if(ready) await until("document.querySelector('#status').textContent === 'Comparison complete.'");
  }
  await productCases({dataset,test,evaluate: expression=>page.evaluate(expression),
    click:selector=>page.evaluate('document.querySelector('+JSON.stringify(selector)+').click()'),
    modeFor:fields=>Object.assign(mode,fields),dimensions:(width,height)=>page.setViewportSize({width,height}),
    navigate,until,screenshot:name=>page.screenshot({path:join(out,name+'.png')})});
  await writeFile(join(out,'browser-results.json'),JSON.stringify({browser:'Firefox/'+browser.version(),
    engine:'Playwright Firefox', source:dataset.source, results, runtimeExceptions:uncaught, consoleErrors:errors.length, networkFailures},null,2));
  if(Object.values(results).some(r=>!r.passed)||uncaught.length) process.exitCode=1;
} finally {await browser?.close(); server.close();}
