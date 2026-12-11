// Integration coverage for the /api/safety response-building logic in index.js
// (success-path payload + the catch-block partialData/apiWarning fallback).
//
// Upstream HTTP calls are mocked via global.fetch — http-client.js binds
// `globalThis.fetch` once at module-load time, so the mock must be installed
// *before* requiring index.js.
//
// jest.mock here is hoisted above the requires below (standard Jest behavior),
// so index.js's `const { buildFireRiskData } = require('./src/utils/fire-risk')`
// destructures this same jest.fn reference. That lets the partialData test
// reconfigure its behavior for exactly one call via mockImplementationOnce,
// without needing to touch index.js's internals directly.
jest.mock('../src/utils/fire-risk', () => {
  const actual = jest.requireActual('../src/utils/fire-risk');
  return { ...actual, buildFireRiskData: jest.fn(actual.buildFireRiskData) };
});

// The avalanche relevance service is the real one; only its `decide` is wrapped so a test can see when the
// handler starts the decision.
jest.mock('../src/utils/avalanche-ai-relevance', () => {
  const actual = jest.requireActual('../src/utils/avalanche-ai-relevance');
  const mockDecide = jest.fn();
  return {
    ...actual,
    mockDecide,
    createAvalancheAiRelevance: (options) => {
      const service = actual.createAvalancheAiRelevance(options);
      mockDecide.mockImplementation(service.decide);
      return { ...service, decide: mockDecide };
    },
  };
});

jest.mock('../src/utils/local-conditions-fetch', () => {
  const actual = jest.requireActual('../src/utils/local-conditions-fetch');
  const mockFetchLocalConditions = jest.fn();
  return {
    ...actual,
    mockFetchLocalConditions,
    createLocalConditionsService: (options) => {
      const service = actual.createLocalConditionsService(options);
      mockFetchLocalConditions.mockImplementation(service.fetchLocalConditions);
      return { ...service, fetchLocalConditions: mockFetchLocalConditions };
    },
  };
});

const { buildOpenMeteoWeatherApiUrl } = require('../src/utils/weather-data');

const FORECAST_DATE = '2026-07-15';

const buildHourlyPeriods = (count = 36) =>
  Array.from({ length: count }, (_, i) => {
    const hour = String(i % 24).padStart(2, '0');
    const dayOffset = Math.floor(i / 24);
    const day = String(15 + dayOffset).padStart(2, '0');
    const startTime = `2026-07-${day}T${hour}:00:00-07:00`;
    const endTime = `2026-07-${day}T${hour}:59:59-07:00`;
    return {
      number: i + 1,
      startTime,
      endTime,
      isDaytime: i % 24 >= 6 && i % 24 <= 19,
      temperature: 50 + (i % 10),
      temperatureUnit: 'F',
      windSpeed: `${5 + (i % 5)} mph`,
      windDirection: ['NW', 'W', 'SW', 'S'][i % 4],
      shortForecast: 'Mostly Sunny',
      probabilityOfPrecipitation: { value: i % 3 === 0 ? 10 : 0 },
      relativeHumidity: { value: 40 + (i % 10) },
      dewpoint: { value: 5 + (i % 3), unitCode: 'wmoUnit:degC' },
      barometricPressure: { value: 101300, unitCode: 'wmoUnit:Pa' },
    };
  });

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

const notFoundResponse = () => jsonResponse(404, { error: 'not found' });

let hourlyForecastGate = null;
// Lets one test answer or hold a particular upstream; returning nothing falls through to the defaults below.
let upstreamOverride = null;

const buildFetchMock = () =>
  jest.fn(async (url) => {
    const u = String(url);

    if (upstreamOverride) {
      const overridden = await upstreamOverride(u);
      if (overridden) return overridden;
    }

    if (u.includes('api.weather.gov/points/')) {
      return jsonResponse(200, {
        properties: {
          forecastHourly: 'https://api.weather.gov/gridpoints/MOCK/1,1/forecast/hourly',
          forecastGridData: 'https://api.weather.gov/gridpoints/MOCK/1,1',
          timeZone: 'America/Los_Angeles',
          elevation: { value: 1200, unitCode: 'wmoUnit:m' },
        },
      });
    }

    if (u.includes('/gridpoints/MOCK/1,1/forecast/hourly')) {
      if (hourlyForecastGate) {
        await hourlyForecastGate;
      }
      return jsonResponse(200, {
        properties: {
          updateTime: new Date().toISOString(),
          periods: buildHourlyPeriods(),
        },
      });
    }

    if (u.includes('api.sunrisesunset.io')) {
      return jsonResponse(200, {
        status: 'OK',
        results: { sunrise: '6:00:00 AM', sunset: '8:30:00 PM', day_length: '14:30:00' },
      });
    }

    if (u.includes('api.avalanche.org/v2/public/products/map-layer')) {
      // Empty FeatureCollection — no zone match, avalancheData stays "no_center_coverage".
      // This is a legitimate, non-error outcome and must not trigger partialData.
      return jsonResponse(200, { type: 'FeatureCollection', features: [] });
    }

    // Every other upstream (alerts, air quality, rainfall, snowpack, atmospheric grid
    // data, local conditions, elevation fallback APIs, etc.) is intentionally left
    // unmocked here. Each of those is fetched through Promise.allSettled or its own
    // try/catch with an "unavailable" fallback, so a 404 degrades that one field
    // without throwing — exercising the per-service graceful-degradation paths.
    return notFoundResponse();
  });

describe('/api/safety response payload (mocked upstreams)', () => {
  let app;
  let request;
  let originalFetch;
  let fetchMock;

  beforeAll(() => {
    originalFetch = global.fetch;
    fetchMock = buildFetchMock();
    global.fetch = fetchMock;

    request = require('supertest');
    ({ app } = require('../index'));
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  test('GET /api/safety overlaps dated secondary sources with the weather request', async () => {
    const openMeteoWeatherUrl = buildOpenMeteoWeatherApiUrl('api.open-meteo.com', 46.88, -121.7269);
    let releaseHourlyForecast;
    hourlyForecastGate = new Promise((resolve) => {
      releaseHourlyForecast = resolve;
    });

    const responsePromise = Promise.resolve(
      request(app)
        .get(`/api/safety?lat=46.8800&lon=-121.7269&date=${FORECAST_DATE}&start=08:00`),
    );

    try {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const urls = fetchMock.mock.calls.map(([url]) => String(url));
        const startedAllPrefetches =
          urls.some((url) => url.includes('/gridpoints/MOCK/1,1/forecast/hourly'))
          && urls.some((url) => url.includes('api.sunrisesunset.io'))
          && urls.some((url) => url.includes('api.waterdata.usgs.gov/ogcapi/v1/collections/latest-continuous/'))
          && urls.some((url) => url.includes('/awdbRestApi/services/v1/stations'))
          && urls.includes(openMeteoWeatherUrl)
          && urls.some((url) => url.includes('hourly=uv_index%2Cfreezing_level_height'));
        if (startedAllPrefetches) break;
        await new Promise((resolve) => setImmediate(resolve));
      }

      const urlsBeforeWeatherResolved = fetchMock.mock.calls.map(([url]) => String(url));
      expect(urlsBeforeWeatherResolved).toEqual(expect.arrayContaining([
        expect.stringContaining('api.sunrisesunset.io'),
        expect.stringContaining('api.waterdata.usgs.gov/ogcapi/v1/collections/latest-continuous/'),
        expect.stringContaining('/awdbRestApi/services/v1/stations'),
        openMeteoWeatherUrl,
        expect.stringContaining('hourly=uv_index%2Cfreezing_level_height'),
      ]));
    } finally {
      hourlyForecastGate = null;
      releaseHourlyForecast();
    }

    const res = await responsePromise;
    expect(res.status).toBe(200);
  }, 20000);

  test('GET /api/safety starts the avalanche relevance decision before air quality has answered', async () => {
    const { mockDecide } = require('../src/utils/avalanche-ai-relevance');
    let releaseAirQuality;
    const airQualityGate = new Promise((resolve) => {
      releaseAirQuality = resolve;
    });
    upstreamOverride = async (url) => {
      if (url.includes('air-quality-api.open-meteo.com')) {
        await airQualityGate;
        return notFoundResponse();
      }
      if (url.includes('past_days=3')) {
        return jsonResponse(200, {
          timezone: 'UTC',
          hourly: { time: ['2026-07-15T00:00', '2026-07-15T01:00'], precipitation: [0, 0], rain: [0, 0], snowfall: [0, 0] },
        });
      }
      return null;
    };
    const decisionsBefore = mockDecide.mock.calls.length;

    const responsePromise = Promise.resolve(
      request(app).get(`/api/safety?lat=47.1000&lon=-121.5000&date=${FORECAST_DATE}&start=08:00`),
    );
    try {
      for (let attempt = 0; attempt < 400 && mockDecide.mock.calls.length === decisionsBefore; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      // Air quality is still held, yet the decision has its inputs and is under way.
      expect(mockDecide.mock.calls.length).toBe(decisionsBefore + 1);
      expect(mockDecide.mock.calls.at(-1)[0]).toMatchObject({ lat: 47.1, lon: -121.5, selectedDate: FORECAST_DATE });
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('air-quality-api.open-meteo.com'))).toBe(true);
    } finally {
      upstreamOverride = null;
      releaseAirQuality();
    }

    const res = await responsePromise;
    expect(res.status).toBe(200);
    expect(res.body.avalanche).toHaveProperty('relevant');
    const timing = Object.fromEntries(res.headers['server-timing'].split(', ').map((entry) => {
      const [name, duration] = entry.split(';dur=');
      return [name, Number(duration)];
    }));
    expect(timing.avalancheRelevance).toBeLessThan(timing.airQuality);
  }, 20000);

  test('GET /api/safety scores a wildfire that arrives after the local-conditions deadline', async () => {
    const { mockDecide } = require('../src/utils/avalanche-ai-relevance');
    const { mockFetchLocalConditions } = require('../src/utils/local-conditions-fetch');
    const fetchLocalConditions = mockFetchLocalConditions.getMockImplementation();
    let markSnapshot;
    const snapshotReady = new Promise((resolve) => { markSnapshot = resolve; });
    let releaseWildfire;
    const wildfireGate = new Promise((resolve) => { releaseWildfire = resolve; });
    let releaseRelevance;
    const relevanceGate = new Promise((resolve) => { releaseRelevance = resolve; });
    const location = { lat: 47.32, lon: -121.43, selectedDate: FORECAST_DATE };

    mockDecide.mockImplementationOnce(() => relevanceGate);
    mockFetchLocalConditions.mockImplementationOnce(async (args) => {
      const snapshot = await fetchLocalConditions({ ...args, waitMs: 30 });
      markSnapshot(snapshot);
      return snapshot;
    });
    upstreamOverride = async (url) => {
      if (!url.includes('WFIGS_Interagency_Perimeters_Current')) return null;
      await wildfireGate;
      return jsonResponse(200, { features: [{ attributes: {
        attr_IncidentName: 'Test Wildfire',
        attr_InitialLatitude: location.lat,
        attr_InitialLongitude: location.lon,
        attr_PercentContained: 0,
      } }] });
    };

    const responsePromise = Promise.resolve(request(app)
      .get(`/api/safety?lat=${location.lat}&lon=${location.lon}&date=${FORECAST_DATE}&start=08:00`));
    try {
      const snapshot = await Promise.race([snapshotReady, responsePromise.then(() => null)]);
      expect(snapshot?.wildfire.pending).toBe(true);

      releaseWildfire();
      const completed = await fetchLocalConditions({ ...location, waitMs: Infinity });
      expect(completed.wildfire.incidents).toHaveLength(1);
    } finally {
      releaseWildfire();
      releaseRelevance({ relevant: false, reason: 'No avalanche bulletin in this fixture.' });
      upstreamOverride = null;
    }

    const res = await responsePromise;
    expect(res.status).toBe(200);
    expect(res.body.localConditions.wildfire).toMatchObject({ incidents: [{ name: 'Test Wildfire' }] });
    expect(res.body.fireRisk).toMatchObject({ level: 4, label: 'Extreme', primaryDriver: 'fire' });
  }, 20000);

  test('GET /api/safety with ai=off reports every AI capability off', async () => {
    const res = await request(app)
      .get(`/api/safety?lat=46.8800&lon=-121.7269&date=${FORECAST_DATE}&start=08:00&ai=off`);

    expect(res.status).toBe(200);
    expect(res.body.capabilities.ai).toBe(false);
    expect(Object.keys(res.body.capabilities).length).toBeGreaterThan(1);
    expect(Object.values(res.body.capabilities).every((value) => value === false)).toBe(true);
  });

  test('GET /api/safety returns 200 with the expected top-level shape when upstreams succeed', async () => {
    const res = await request(app)
      .get(`/api/safety?lat=46.8800&lon=-121.7269&date=${FORECAST_DATE}&start=08:00`);

    expect(res.status).toBe(200);
    expect(res.body.partialData).toBeUndefined();
    expect(res.body.apiWarning).toBeUndefined();
    expect(res.body.supplementalEvidence).toMatchObject({
      synoptic: { available: false, kind: 'observation' },
      nbm: { available: false, kind: 'probabilistic_forecast' },
      discussion: { available: false, kind: 'regional_context' },
      hrrrSmoke: { available: false, kind: 'modeled_forecast' },
    });

    expect(typeof res.body.generatedAt).toBe('string');
    expect(typeof res.body.capabilities.ai).toBe('boolean');
    expect(res.body.featureFlags).toMatchObject({
      avalancheDetails: expect.any(Boolean),
      airQualityDetails: expect.any(Boolean),
      fireRiskDetails: expect.any(Boolean),
      heatRiskDetails: expect.any(Boolean),
      snowpackDetails: expect.any(Boolean),
    });
    expect(res.body.location).toEqual({ lat: 46.88, lon: -121.7269 });
    expect(res.body.forecast).toMatchObject({ selectedDate: FORECAST_DATE, requestedStartTime: '08:00' });
    expect(res.body.weather).toMatchObject({
      dataSource: 'noaa',
      dailyTempHighF: 59,
      dailyTempLowF: 50,
    });
    expect(typeof res.body.weather.generatedTime).toBe('string');
    // Post-window rows feed the late-return scenarios but stay out of the payload.
    expect(res.body.weather.afterWindowTrend).toBeUndefined();
    expect(res.body.contingency).toMatchObject({
      status: 'ok',
      delayBuffer: expect.objectContaining({ hours: expect.any(Number) }),
      overnight: expect.objectContaining({ status: expect.any(String) }),
    });
    expect(res.body.avalanche).toBeTruthy();
    expect(res.body.alerts).toBeTruthy();
    expect(res.body.airQuality).toBeTruthy();
    expect(res.body.rainfall).toBeTruthy();
    expect(res.body.snowpack).toBeTruthy();
    expect(res.body.fireRisk).toBeTruthy();
    expect(res.body.heatRisk).toBeTruthy();
    expect(res.body.atmosphere).toBeTruthy();
    expect(Array.isArray(res.body.gear)).toBe(true);
    expect(typeof res.body.trail).toBe('string');
    expect(res.body.terrainCondition).toBeTruthy();
    expect(res.body.safety).toBeTruthy();
    expect(typeof res.body.safety.score).toBe('number');
    expect(res.body.pleasantness).toMatchObject({
      scoreVersion: '1.6.0',
      coverage: { requestedHours: expect.any(Number), completeHours: expect.any(Number) },
      confidenceReasons: expect.any(Array),
      weightedScore: expect.any(Number),
      adjustments: expect.any(Array),
      label: expect.any(String),
      summary: expect.any(String),
      disclaimer: expect.stringMatching(/does not change the safety score/i),
    });
    expect(typeof res.body.pleasantness.score).toBe('number');
    expect(res.body.pleasantness.score).toBeGreaterThanOrEqual(0);
    expect(res.body.pleasantness.score).toBeLessThanOrEqual(100);
    expect(Array.isArray(res.body.pleasantness.factors)).toBe(true);
    // The plan evaluation: decision and hour checks for the requested plan.
    expect(res.body.evaluation).toMatchObject({
      version: 1,
      params: { date: FORECAST_DATE, start: '08:00' },
      plan: { start: '08:00', travelWindowHours: 12, limits: { maxWindGustMph: 25 } },
      decision: { level: expect.stringMatching(/^(GO|CAUTION|NO-GO)$/), checks: expect.any(Array) },
    });
    expect(res.body.evaluation.travelWindow.planned.rows).toHaveLength(12);
    expect(res.body.evaluation.pleasantness.score).toBe(res.body.pleasantness.score);
  }, 20000);

  test('GET /api/safety says where the time went in a Server-Timing header', async () => {
    const res = await request(app)
      .get(`/api/safety?lat=46.8800&lon=-121.7269&date=${FORECAST_DATE}&start=08:00`);

    expect(res.status).toBe(200);
    const timing = Object.fromEntries(res.headers['server-timing'].split(', ').map((entry) => {
      const [name, duration] = entry.split(';dur=');
      return [name, Number(duration)];
    }));
    expect(Object.keys(timing)).toEqual(expect.arrayContaining([
      'weather', 'avalanche', 'supplemental', 'alerts', 'airQuality', 'rainfall',
      'snowpack', 'atmosphere', 'localConditions', 'evaluation', 'total',
    ]));
    for (const duration of Object.values(timing)) {
      expect(duration).toBeGreaterThanOrEqual(0);
    }
    // Everything is measured from the start of the request, so no source can outlast it.
    for (const [name, duration] of Object.entries(timing)) {
      expect(duration).toBeLessThanOrEqual(timing.total);
      expect(name).toMatch(/^[A-Za-z]+$/);
    }
  }, 20000);

  test('GET /api/safety evaluates the plan against the requested limits and units', async () => {
    const res = await request(app)
      .get(`/api/safety?lat=46.8800&lon=-121.7269&date=${FORECAST_DATE}&start=08:00&max_gust_mph=12&wind_unit=kph`);
    expect(res.status).toBe(200);
    expect(res.body.evaluation.plan.limits.maxWindGustMph).toBe(12);
    const gust = res.body.evaluation.decision.checks.find((check) => check.key === 'wind-gust');
    expect(gust.label).toBe('Wind gusts are at or below 19 km/h');
  }, 20000);

  test('GET /api/safety uses the documented 12-hour travel window when none is requested', async () => {
    const res = await request(app)
      .get(`/api/safety?lat=46.8800&lon=-121.7269&date=${FORECAST_DATE}&start=08:00`);
    expect(res.status).toBe(200);
    expect(res.body.weather.trend).toHaveLength(12);
    expect(res.body.pleasantness.coverage.requestedHours).toBe(12);

    const blank = await request(app)
      .get(`/api/safety?lat=46.8800&lon=-121.7269&date=${FORECAST_DATE}&start=08:00&travel_window_hours=`);
    expect(blank.body.weather.trend).toHaveLength(12);

    const explicit = await request(app)
      .get(`/api/safety?lat=46.8800&lon=-121.7269&date=${FORECAST_DATE}&start=08:00&travel_window_hours=4`);
    expect(explicit.body.weather.trend).toHaveLength(4);
  }, 20000);

  test('GET /api/safety preserves requested minutes separately from the provider period', async () => {
    const res = await request(app)
      .get(`/api/safety?lat=46.8800&lon=-121.7269&date=${FORECAST_DATE}&start=13:30`);
    expect(res.status).toBe(200);
    expect(res.body.forecast.requestedStartTime).toBe('13:30');
    expect(res.body.forecast.selectedStartTime).toBe(`${FORECAST_DATE}T13:00:00-07:00`);
  }, 20000);

  test('GET /api/safety returns 200 with partialData:true and an apiWarning when a pipeline step throws', async () => {
    // Force a synchronous throw inside the success-path-only computation of fire risk data
    // (only reachable before `gearSuggestions`/`fireRiskData` are reassigned in the try
    // block), simulating an unexpected upstream/application failure that the outer
    // catch-block fallback in index.js must absorb.
    const { buildFireRiskData } = require('../src/utils/fire-risk');
    buildFireRiskData.mockImplementationOnce(() => {
      throw new Error('Simulated fire-risk computation failure');
    });

    const res = await request(app)
      .get(`/api/safety?lat=46.8800&lon=-121.7269&date=${FORECAST_DATE}&start=08:00`);

    expect(res.status).toBe(200);
    expect(res.body.partialData).toBe(true);
    expect(res.body.forecast.requestedStartTime).toBe('08:00');
    expect(typeof res.body.apiWarning).toBe('string');
    expect(res.body.apiWarning.length).toBeGreaterThan(0);
    expect(typeof res.body.capabilities.ai).toBe('boolean');
    expect(res.body.featureFlags).toMatchObject({ avalancheDetails: expect.any(Boolean) });
    expect(res.body.safety).toBeTruthy();
    expect(typeof res.body.safety.score).toBe('number');
    expect(res.body.pleasantness).toBeTruthy();
    expect(typeof res.body.pleasantness.score).toBe('number');
    expect(res.body.evaluation.decision.level).toMatch(/^(GO|CAUTION|NO-GO)$/);
    // The degraded response says where the time went as well.
    expect(res.headers['server-timing']).toMatch(/(^|, )total;dur=\d/);
  }, 20000);
});
