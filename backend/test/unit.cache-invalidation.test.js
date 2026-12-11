'use strict';

const { createCache } = require('../src/utils/cache');

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe.each([
  ['clear()', (cache) => cache.clear()],
  ['delete(key)', (cache) => cache.delete('weather')],
])('invalidating in-flight cache entries with %s', (_method, invalidate) => {
  test('a request started before invalidation cannot refill the cache', async () => {
    const cache = createCache({ name: 'clear-pending', ttlMs: 60000 });
    const old = deferred();
    const waiting = cache.getOrFetch('weather', () => old.promise);
    invalidate(cache);
    old.resolve('old forecast');

    await expect(waiting).resolves.toBe('old forecast');
    expect(cache.has('weather')).toBe(false);
  });

  test.each(['resolve', 'reject'])('an old request that %ss cannot remove the replacement request', async (finish) => {
    const cache = createCache({ name: 'clear-replacement', ttlMs: 60000 });
    const old = deferred();
    const fresh = deferred();
    const oldRequest = cache.getOrFetch('weather', () => old.promise).catch(() => null);
    invalidate(cache);
    const fetchFresh = jest.fn(() => fresh.promise);
    const replacement = cache.getOrFetch('weather', fetchFresh);
    replacement.catch(() => {});
    old[finish](finish === 'resolve' ? 'old forecast' : new Error('old request failed'));
    await oldRequest;

    const joined = cache.getOrFetch('weather', fetchFresh);
    await flush();
    expect(fetchFresh).toHaveBeenCalledTimes(1);
    fresh.resolve('fresh forecast');
    await expect(replacement).resolves.toBe('fresh forecast');
    await expect(joined).resolves.toBe('fresh forecast');
    expect(cache.get('weather').value).toBe('fresh forecast');
  });

  test.each(['foreground', 'background'])('a late %s fetch cannot overwrite a replacement value', async (mode) => {
    jest.useFakeTimers({ now: 1000, doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const cache = createCache({ name: 'clear-late', ttlMs: 1000, staleTtlMs: 5000 });
      const old = deferred();
      if (mode === 'background') {
        cache.set('weather', 'stale forecast');
        jest.setSystemTime(2500);
      }
      const waiting = cache.getOrFetch('weather', () => old.promise);
      await flush();
      invalidate(cache);
      const fetchFresh = jest.fn(async () => 'fresh forecast');
      try {
        const replacement = cache.getOrFetch('weather', fetchFresh);
        await flush();
        expect(fetchFresh).toHaveBeenCalledTimes(1);
        await replacement;
      } finally {
        old.resolve('old forecast');
        await waiting;
        await flush();
      }

      expect(cache.get('weather').value).toBe('fresh forecast');
    } finally {
      jest.useRealTimers();
    }
  });
});

test('deleting one key leaves other in-flight keys intact', async () => {
  const cache = createCache({ name: 'delete-one-key', ttlMs: 60000 });
  const water = deferred();
  const fetchWater = jest.fn(() => water.promise);
  const pendingWater = cache.getOrFetch('water', fetchWater);
  cache.set('weather', 'old forecast');

  expect(cache.delete('weather')).toBe(true);
  const joinedWater = cache.getOrFetch('water', fetchWater);
  water.resolve('water conditions');

  await expect(pendingWater).resolves.toBe('water conditions');
  await expect(joinedWater).resolves.toBe('water conditions');
  expect(fetchWater).toHaveBeenCalledTimes(1);
  expect(cache.has('weather')).toBe(false);
});
