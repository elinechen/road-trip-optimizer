// The one interface between the page and the planner Worker.
// Errors are always { kind: 'input' | 'data', message }.
export const CONTRACT = 2;

const START_FAILED = 'The planner could not start. Try reloading the geographic data.';
const WRONG_VERSION = 'The planner is out of date. Reload the page and try again.';
const BAD_REPLY = 'Trip data is temporarily unavailable.';
const failure = message => ({ kind: 'data', message });

// Generous limits: a slow network has to fetch the dataset, a slow device has to plan 56 options.
export const TIMEOUTS = { catalog: 60_000, plan: 30_000 };
const TOO_SLOW = 'The planner took too long to answer. Try again.';

const list = Array.isArray;
// Every field the page draws from has to be there before it renders anything.
const planShape = result => {
  const keys = new Set(result.options.map(option => option?.key));
  return list(result.rejected) && list(result.lights) && list(result.sun)
    && result.lights.every(light => list(light?.runs))
    && result.sun.every(entry => list(entry?.days))
    && [...result.ranked, ...result.unranked].every(key => keys.has(key))
    && result.ranked.length + result.unranked.length === result.options.length
    && result.options.every(option => list(option?.reasons) && list(option.stays) && list(option.timeline) && list(option.legs)
      && option.legs.every(leg => Boolean(result.lights[leg.light])));
};

// A reply must have the shape its request asked for before the page may render it.
const CHECKS = {
  catalog: result => list(result?.cities) && list(result.attractions) && list(result.hotels) && result.geometry ? null : BAD_REPLY,
  plan: result => !list(result?.options) ? BAD_REPLY
    : result.contract !== CONTRACT || !list(result.ranked) || !list(result.unranked) ? WRONG_VERSION
      : planShape(result) ? null : BAD_REPLY
};

export function plannerClient(createWorker = () => new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' }), timeouts = TIMEOUTS) {
  let worker;
  let requestID = 0;
  const pending = new Map();

  // Drop the Worker and fail everything it still owed. The next request starts a fresh one.
  function reset(message) {
    worker?.terminate();
    worker = undefined;
    const waiting = [...pending.values()];
    pending.clear();
    for (const request of waiting) clearTimeout(request.timer);
    for (const request of waiting) request.reject(failure(message));
  }

  function start() {
    const current = createWorker();
    current.addEventListener('message', ({ data }) => {
      if (current !== worker) return;
      const request = pending.get(data?.id);
      if (!request) return;
      pending.delete(data.id);
      clearTimeout(request.timer);
      if (data.problem) return request.reject(data.problem);
      const wrong = CHECKS[request.type](data.result);
      if (!wrong) return request.resolve(data.result);
      request.reject(failure(wrong));
      reset(wrong);
    });
    const crashed = () => { if (current === worker) reset(START_FAILED); };
    current.addEventListener('error', crashed);
    current.addEventListener('messageerror', crashed);
    return current;
  }

  function send(type, input) {
    return new Promise((resolve, reject) => {
      const id = ++requestID;
      try {
        worker ??= start();
        // A Worker that stops answering is replaced; its late replies are ignored.
        const timer = setTimeout(() => reset(TOO_SLOW), timeouts[type]);
        pending.set(id, { type, resolve, reject, timer });
        worker.postMessage({ id, type, input });
      } catch {
        clearTimeout(pending.get(id)?.timer);
        pending.delete(id);
        reject(failure(START_FAILED));
        reset(START_FAILED);
      }
    });
  }

  return { catalog: () => send('catalog'), plan: input => send('plan', input), pending: () => pending.size };
}
