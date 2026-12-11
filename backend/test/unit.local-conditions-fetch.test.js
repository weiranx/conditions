'use strict';

const { createLocalConditionsService } = require('../src/utils/local-conditions-fetch');

const notFound = () => ({ ok: false, status: 404, json: async () => ({}), text: async () => '' });

const smokeResponse = () => ({
  ok: true,
  status: 200,
  json: async () => ({ hourly: { time: [new Date().toISOString().slice(0, 13) + ':00'], pm2_5: [4.2] } }),
});

// Every provider answers at once except the tide station list, which waits
// until the test releases it.
const stalledTides = () => {
  let release;
  const stalled = new Promise((resolve) => { release = resolve; });
  const fetchWithTimeout = jest.fn((url) => {
    if (url.includes('air-quality-api.open-meteo.com')) return Promise.resolve(smokeResponse());
    if (url.includes('tidesandcurrents')) return stalled.then(() => notFound());
    return Promise.resolve(notFound());
  });
  return { fetchWithTimeout, release: () => release() };
};

const request = (overrides = {}) => ({
  lat: 37.7749,
  lon: -122.4194,
  selectedDate: '2026-07-10',
  fetchOptions: {},
  ...overrides,
});

describe('local conditions request-path wait', () => {
  test('a source that has not answered by the wait is marked and the others are returned', async () => {
    const { fetchWithTimeout, release } = stalledTides();
    const { fetchLocalConditions } = createLocalConditionsService({ fetchWithTimeout, haversineKm: () => 0, requestTimeoutMs: 100 });

    const startedAt = Date.now();
    const partial = await fetchLocalConditions(request({ waitMs: 50 }));
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(partial.smoke).toEqual(expect.objectContaining({ available: true, currentPm25: 4.2 }));
    expect(partial.tides).toEqual({
      available: false,
      status: 'unavailable',
      pending: true,
      note: 'This source had not answered in time; it is loaded for the next report.',
    });
    expect(partial.streamflow).toEqual(expect.objectContaining({ available: false }));
    expect(partial.streamflow.pending).toBeUndefined();
    expect(partial.hasAnySignal).toBe(true);

    // The fetch carries on and the next report gets the whole answer from the cache.
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const callsBefore = fetchWithTimeout.mock.calls.length;
    const next = await fetchLocalConditions(request({ waitMs: 50 }));
    expect(fetchWithTimeout).toHaveBeenCalledTimes(callsBefore);
    expect(next.tides).toEqual({ available: false });
    expect(next.smoke).toEqual(partial.smoke);
  });

  test('a report that joins a fetch already running shows what that fetch has so far', async () => {
    const { fetchWithTimeout, release } = stalledTides();
    const { fetchLocalConditions } = createLocalConditionsService({ fetchWithTimeout, haversineKm: () => 0, requestTimeoutMs: 100 });

    const first = await fetchLocalConditions(request({ waitMs: 30 }));
    const second = await fetchLocalConditions(request({ waitMs: 30 }));
    expect(first.tides.pending).toBe(true);
    expect(second.tides.pending).toBe(true);
    expect(second.smoke.available).toBe(true);
    release();
  });

  test('a later read includes newly settled sources while others are still pending', async () => {
    let releaseWildfire;
    const wildfireGate = new Promise((resolve) => { releaseWildfire = resolve; });
    let releaseTides;
    const tideGate = new Promise((resolve) => { releaseTides = resolve; });
    const fetchWithTimeout = (url) => {
      if (url.includes('WFIGS_Interagency_Perimeters_Current')) return wildfireGate;
      if (url.includes('tidesandcurrents')) return tideGate;
      return Promise.resolve(notFound());
    };
    const { fetchLocalConditions, latestLocalConditions } = createLocalConditionsService({
      fetchWithTimeout,
      haversineKm: () => 0,
    });
    const args = request({ waitMs: 20 });
    try {
      const partial = await fetchLocalConditions(args);
      expect(partial.wildfire.pending).toBe(true);
      releaseWildfire({ ok: true, json: async () => ({ features: [] }) });
      await new Promise((resolve) => setImmediate(resolve));

      const latest = latestLocalConditions(args, partial);
      expect(latest.wildfire).toMatchObject({ available: true, incidents: [] });
      expect(latest.tides.pending).toBe(true);
      expect(partial.wildfire.pending).toBe(true);
    } finally {
      releaseWildfire(notFound());
      releaseTides(notFound());
    }
  });

  test.each([100, Infinity])('one caller aborting leaves the shared work available to another (waitMs=%s)', async (waitMs) => {
    const first = new AbortController();
    const second = new AbortController();
    let release;
    const tideGate = new Promise((resolve) => { release = resolve; });
    const fetchWithTimeout = jest.fn(async (url, { signal }) => {
      if (url.includes('stations.json?type=tidepredictions')) {
        await tideGate;
        signal.throwIfAborted();
      }
      return url.includes('air-quality-api.open-meteo.com') ? smokeResponse() : notFound();
    });
    const { fetchLocalConditions } = createLocalConditionsService({ fetchWithTimeout, haversineKm: () => 0 });
    let firstOutcome;
    fetchLocalConditions(request({ fetchOptions: { signal: first.signal }, waitMs }))
      .then((value) => { firstOutcome = value; }, (error) => { firstOutcome = error; });
    const secondReport = fetchLocalConditions(request({ fetchOptions: { signal: second.signal }, waitMs }))
      .catch((error) => error);
    await new Promise((resolve) => setImmediate(resolve));

    const reason = new Error('First client disconnected');
    first.abort(reason);
    try {
      await new Promise((resolve) => setImmediate(resolve));
      expect(firstOutcome).toBe(reason);
    } finally {
      release();
    }

    const result = await secondReport;
    expect(result.tides).toEqual({ available: false });
    expect(result.smoke).toEqual(expect.objectContaining({ available: true }));
    expect(fetchWithTimeout.mock.calls.filter(([url]) => url.includes('type=tidepredictions'))).toHaveLength(1);
    expect(await fetchLocalConditions(request())).toEqual(result);
  });

  test('a fast fetch returns the whole answer with nothing marked pending', async () => {
    const fetchWithTimeout = jest.fn(async (url) => (url.includes('air-quality-api.open-meteo.com') ? smokeResponse() : notFound()));
    const { fetchLocalConditions } = createLocalConditionsService({ fetchWithTimeout, haversineKm: () => 0, requestTimeoutMs: 100 });

    const result = await fetchLocalConditions(request());
    expect(result.smoke.available).toBe(true);
    for (const name of ['streamflow', 'smoke', 'tides', 'closures', 'weatherObservation', 'radar', 'access', 'wildfire']) {
      expect(result[name]?.pending).toBeUndefined();
    }
  });
});

test('the NOAA request and upcoming tide timestamps both use UTC', async () => {
  jest.useFakeTimers({ now: new Date('2026-07-10T16:00:00Z') });
  try {
    const fetchWithTimeout = jest.fn(async (url) => ({
      ok: true,
      json: async () => url.includes('stations.json')
        ? { stations: [{ id: '9414290', name: 'San Francisco', lat: 37.8, lng: -122.4 }] }
        : { predictions: [
          { t: '2026-07-10 11:00', v: '1', type: 'L' },
          { t: '2026-07-10 17:00', v: '5', type: 'H' },
          { t: '2026-07-10 23:00', v: '2', type: 'L' },
        ] },
    }));
    const { fetchTides } = createLocalConditionsService({ fetchWithTimeout, haversineKm: () => 0 });

    const result = await fetchTides(request());

    const predictionUrl = new URL(fetchWithTimeout.mock.calls[1][0]);
    expect(predictionUrl.searchParams.get('time_zone')).toBe('gmt');
    expect(predictionUrl.searchParams.get('begin_date')).toBe('20260710 07:00');
    expect(result).toMatchObject({
      available: true,
      direction: 'rising',
      nextHigh: { timeIso: '2026-07-10T17:00:00.000Z' },
      nextLow: { timeIso: '2026-07-10T23:00:00.000Z' },
    });
  } finally {
    jest.useRealTimers();
  }
});
