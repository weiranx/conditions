/**
 * Fetchers for the Tier B local-conditions providers. Each fetcher resolves
 * to an object with `available: boolean`; none throw out of fetchLocalConditions
 * (failures are logged and reported as unavailable).
 */

const tzLookup = require('tz-lookup');
const { logger } = require('./logger');
const { createCache, normalizeCoordDateKey } = require('./cache');
const { toFiniteOrNull } = require('./numbers');
const {
  categorizePm25,
  summarizeTides,
  filterClosureAlerts,
  buildLocalConditions,
} = require('./local-conditions');
const { createUsgsWaterService } = require('./usgs-water');
const { createEnvironmentalObservationService } = require('./environmental-observations');
const { zonedForecastIso } = require('./report-evidence');

// A report waits this long for local conditions. Whatever has not answered by
// then shows as unavailable while the fetch carries on and fills the cache, so
// one dead upstream no longer holds the report to that upstream's own timeout.
const DEFAULT_WAIT_MS = 4000;
const FETCH_CEILING_MS = 30000;
const PENDING_NOTE = 'This source had not answered in time; it is loaded for the next report.';
const DEADLINE = Symbol('deadline');

const createLocalConditionsService = ({
  fetchWithTimeout,
  haversineKm,
  requestTimeoutMs = 10000,
  npsApiKey = null,
  firmsMapKey = null,
  usgsApiKey = null,
  tideStationCache = null,
  npsParkCache = null,
} = {}) => {
  const environmentalObservations = createEnvironmentalObservationService({
    fetchWithTimeout,
    haversineKm,
    requestTimeoutMs,
    firmsMapKey,
  });
  const localConditionsCache = createCache({
    name: 'local-conditions',
    ttlMs: 5 * 60 * 1000,
    staleTtlMs: 10 * 60 * 1000,
    maxEntries: 300,
  });
  const fetchUsgs = createUsgsWaterService({ fetchWithTimeout, haversineKm, apiKey: usgsApiKey });
  const fetchStreamflow = async ({ lat, lon, fetchOptions }) => {
    const result = await fetchUsgs({ lat, lon, fetchOptions });
    if (!result.available) return result;
    const nearest = { siteId: result.siteId };

    // NWPS can add an official forecast or National Water Model guidance to the
    // same USGS identifier. A missing forecast is not a failure of the observed
    // gauge signal.
    try {
      const nwpsRes = await fetchWithTimeout(
        `https://api.water.noaa.gov/nwps/v1/gauges/${encodeURIComponent(nearest.siteId)}/stageflow`,
        fetchOptions,
        Math.max(requestTimeoutMs, 12000),
      );
      if (nwpsRes.ok) {
        const nwps = await nwpsRes.json();
        const forecast = nwps?.forecast || {};
        const rows = Array.isArray(forecast?.data)
          ? forecast.data.filter((row) => toFiniteOrNull(row?.primary) !== null || toFiniteOrNull(row?.secondary) !== null)
          : [];
        if (rows.length) {
          const primaryIsFlow = /flow|discharge/i.test(String(forecast?.primaryName || ''));
          const secondaryIsFlow = /flow|discharge/i.test(String(forecast?.secondaryName || ''));
          const flowMultiplier = /kcfs/i.test(primaryIsFlow ? forecast?.primaryUnits : forecast?.secondaryUnits) ? 1000 : 1;
          const normalizedRows = rows.map((row) => ({
            validTime: row?.validTime || null,
            stageFt: toFiniteOrNull(primaryIsFlow ? row?.secondary : row?.primary) ?? NaN,
            flowCfs: (toFiniteOrNull(primaryIsFlow ? row?.primary : secondaryIsFlow ? row?.secondary : null) ?? NaN) * flowMultiplier,
          }));
          const peak = normalizedRows.reduce((best, row) => {
            const candidate = Number.isFinite(row.flowCfs) ? row.flowCfs : Number.isFinite(row.stageFt) ? row.stageFt : -Infinity;
            const previous = best && (Number.isFinite(best.flowCfs) ? best.flowCfs : best.stageFt);
            return !best || candidate > previous ? row : best;
          }, null);
          result.forecast = {
            available: true,
            issuedTime: forecast?.issuedTime && !String(forecast.issuedTime).startsWith('0001-') ? forecast.issuedTime : null,
            peakTime: peak?.validTime || null,
            peakFlowCfs: Number.isFinite(peak?.flowCfs) ? Math.round(peak.flowCfs) : null,
            peakStageFt: Number.isFinite(peak?.stageFt) ? Math.round(peak.stageFt * 100) / 100 : null,
            pointCount: normalizedRows.length,
            source: 'NOAA National Water Prediction Service',
            note: 'Forecast applies to the selected gauge. Confirm that the gauge is on the route-crossed drainage.',
          };
          result.source = 'USGS Water Data observations + NOAA NWPS forecast';
        }
      }
    } catch (error) {
      logger.warn({ err: error, siteId: nearest.siteId }, 'NWPS stream forecast enrichment failed');
    }

    return result;
  };

  // ── Smoke / PM2.5 outlook (forward-looking) ─────────────────────────────
  const fetchSmokeOutlook = async ({ lat, lon, fetchOptions }) => {
    const url =
      `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}` +
      `&hourly=pm2_5,us_aqi&forecast_days=2&timezone=UTC`;
    const res = await fetchWithTimeout(url, fetchOptions, requestTimeoutMs);
    if (!res.ok) throw new Error(`Open-Meteo air-quality failed ${res.status}`);
    const json = await res.json();
    const times = json?.hourly?.time || [];
    const pm = json?.hourly?.pm2_5 || [];
    if (!times.length) return { available: false };

    const nowMs = Date.now();
    let startIdx = times.findIndex((t) => Date.parse(`${t}Z`) >= nowMs);
    if (startIdx < 0) startIdx = 0;

    const currentPm25 = toFiniteOrNull(pm[startIdx]);
    let peakPm25 = currentPm25;
    let peakIdx = startIdx;
    const horizon = Math.min(times.length, startIdx + 24);
    for (let i = startIdx; i < horizon; i += 1) {
      const value = toFiniteOrNull(pm[i]);
      if (value !== null && (peakPm25 === null || value > peakPm25)) {
        peakPm25 = value;
        peakIdx = i;
      }
    }
    if (currentPm25 === null && peakPm25 === null) return { available: false };

    return {
      available: true,
      currentPm25: currentPm25 !== null ? Math.round(currentPm25 * 10) / 10 : null,
      currentCategory: categorizePm25(currentPm25),
      peakPm25: peakPm25 !== null ? Math.round(peakPm25 * 10) / 10 : null,
      peakCategory: categorizePm25(peakPm25),
      peakTimeIso: times[peakIdx] ? `${times[peakIdx]}Z` : null,
      horizonHours: horizon - startIdx,
      source: 'Open-Meteo Air Quality (PM2.5 forecast)',
    };
  };

  // ── NOAA CO-OPS tides ───────────────────────────────────────────────────
  const loadTideStations = async (fetchOptions) => {
    const fetchStations = async () => {
      const res = await fetchWithTimeout(
        'https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json?type=tidepredictions',
        fetchOptions,
        requestTimeoutMs,
      );
      if (!res.ok) throw new Error(`CO-OPS station list failed ${res.status}`);
      const json = await res.json();
      return (json?.stations || [])
        .map((s) => ({ id: s?.id, name: s?.name, lat: toFiniteOrNull(s?.lat), lng: toFiniteOrNull(s?.lng) }))
        .filter((s) => s.id && s.lat !== null && s.lng !== null);
    };
    if (tideStationCache) return tideStationCache.getOrFetch('co-ops-stations', fetchStations);
    return fetchStations();
  };

  const fetchTides = async ({ lat, lon, selectedDate, fetchOptions }) => {
    const stations = await loadTideStations(fetchOptions);
    if (!stations.length) return { available: false };
    let nearest = null;
    for (const station of stations) {
      const distanceKm = haversineKm(lat, lon, station.lat, station.lng);
      if (!nearest || distanceKm < nearest.distanceKm) {
        nearest = { ...station, distanceKm };
      }
    }
    if (!nearest || nearest.distanceKm > 40) return { available: false };

    // Keep the forecast window anchored to midnight at the station, even
    // though NOAA supplies and accepts the timestamps in UTC.
    const date = new Date(selectedDate || Date.now());
    const day = (Number.isFinite(date.getTime()) ? date : new Date()).toISOString().slice(0, 10);
    const localMidnight = `${day}T00:00`;
    const stationMidnight = zonedForecastIso(localMidnight, tzLookup(nearest.lat, nearest.lng));
    const utcMidnight = new Date(stationMidnight ?? `${localMidnight}Z`).toISOString();
    const begin = utcMidnight.slice(0, 16).replace(/-/g, '').replace('T', ' ');
    const url =
      `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions` +
      `&application=BackcountryConditions&datum=MLLW&interval=hilo&units=english` +
      `&time_zone=gmt&format=json&begin_date=${encodeURIComponent(begin)}&range=48&station=${nearest.id}`;
    const res = await fetchWithTimeout(url, fetchOptions, requestTimeoutMs);
    if (!res.ok) throw new Error(`CO-OPS predictions failed ${res.status}`);
    const json = await res.json();
    const summary = summarizeTides(json?.predictions || [], Date.now());
    if (!summary.nextHigh && !summary.nextLow) return { available: false };

    return {
      available: true,
      stationName: nearest.name,
      stationId: nearest.id,
      distanceKm: Math.round(nearest.distanceKm * 10) / 10,
      nextHigh: summary.nextHigh,
      nextLow: summary.nextLow,
      direction: summary.direction,
      source: 'NOAA CO-OPS',
    };
  };

  // ── NPS road / trailhead closures ───────────────────────────────────────
  const loadNpsParks = async (fetchOptions) => {
    const fetchParks = async () => {
      const res = await fetchWithTimeout(
        `https://developer.nps.gov/api/v1/parks?limit=500&fields=&api_key=${npsApiKey}`,
        fetchOptions,
        requestTimeoutMs,
      );
      if (!res.ok) throw new Error(`NPS parks failed ${res.status}`);
      const json = await res.json();
      return (json?.data || [])
        .map((p) => ({
          parkCode: p?.parkCode,
          fullName: p?.fullName,
          lat: toFiniteOrNull(p?.latitude),
          lon: toFiniteOrNull(p?.longitude),
        }))
        .filter((p) => p.parkCode && p.lat !== null && p.lon !== null);
    };
    if (npsParkCache) return npsParkCache.getOrFetch('nps-parks', fetchParks);
    return fetchParks();
  };

  const fetchClosures = async ({ lat, lon, fetchOptions }) => {
    if (!npsApiKey) {
      return { available: false, note: 'Set NPS_API_KEY to enable national-park closures and alerts.' };
    }
    const parks = await loadNpsParks(fetchOptions);
    if (!parks.length) return { available: false };
    let nearest = null;
    try {
      const boundaryParams = new URLSearchParams({
        f: 'json',
        geometry: `${lon},${lat}`,
        geometryType: 'esriGeometryPoint',
        inSR: '4326',
        spatialRel: 'esriSpatialRelIntersects',
        outFields: 'UNIT_CODE,UNIT_NAME,PARKNAME',
        returnGeometry: 'false',
      });
      const boundaryRes = await fetchWithTimeout(
        `https://services.arcgis.com/xOi1kZaI0eWDREZv/ArcGIS/rest/services/NPS_Regional_and_Park_Boundary/FeatureServer/1/query?${boundaryParams.toString()}`,
        fetchOptions,
        requestTimeoutMs,
      );
      if (boundaryRes.ok) {
        const boundaryJson = await boundaryRes.json();
        const boundary = boundaryJson?.features?.[0]?.attributes || null;
        const unitCode = String(boundary?.UNIT_CODE || '').toLowerCase();
        if (unitCode) {
          const matchedPark = parks.find((park) => String(park.parkCode || '').toLowerCase() === unitCode);
          nearest = matchedPark
            ? { ...matchedPark, distanceKm: 0, matchedBy: 'boundary' }
            : { parkCode: unitCode, fullName: boundary?.UNIT_NAME || boundary?.PARKNAME || unitCode.toUpperCase(), distanceKm: 0, matchedBy: 'boundary' };
        }
      }
    } catch (error) {
      logger.warn({ err: error }, 'NPS boundary lookup failed; falling back to nearest park');
    }
    for (const park of parks) {
      const distanceKm = haversineKm(lat, lon, park.lat, park.lon);
      if (!nearest || (nearest.matchedBy !== 'boundary' && distanceKm < nearest.distanceKm)) {
        nearest = { ...park, distanceKm };
      }
    }
    if (!nearest || nearest.distanceKm > 80) return { available: false };

    const res = await fetchWithTimeout(
      `https://developer.nps.gov/api/v1/alerts?parkCode=${nearest.parkCode}&api_key=${npsApiKey}`,
      fetchOptions,
      requestTimeoutMs,
    );
    if (!res.ok) throw new Error(`NPS alerts failed ${res.status}`);
    const json = await res.json();
    const alerts = filterClosureAlerts(json?.data || []);

    return {
      available: true,
      parkName: nearest.fullName,
      parkCode: nearest.parkCode,
      distanceKm: Math.round(nearest.distanceKm * 10) / 10,
      alerts,
      alertCount: alerts.length,
      source: 'National Park Service',
      sourceLink: `https://www.nps.gov/${nearest.parkCode}/planyourvisit/conditions.htm`,
      matchedBy: nearest.matchedBy || 'nearest_park_reference_point',
    };
  };

  // Each source with the label its failures are logged under; closure lookups
  // have always failed quietly.
  const sources = [
    ['streamflow', 'Streamflow', (args) => fetchStreamflow(args)],
    ['smoke', 'Smoke outlook', (args) => fetchSmokeOutlook(args)],
    ['tides', 'Tides', (args) => fetchTides(args)],
    ['closures', null, (args) => fetchClosures(args)],
    ['weatherObservation', 'Weather observation', (args) => environmentalObservations.fetchWeatherObservation(args)],
    ['radar', 'Radar nowcast', (args) => environmentalObservations.fetchRadarNowcast(args)],
    ['access', 'Access status', (args) => environmentalObservations.fetchAccessStatus(args)],
    ['wildfire', 'Wildfire activity', (args) => environmentalObservations.fetchWildfireActivity(args)],
  ];

  // The sources that have answered so far for each fetch still running, so a
  // report past its wait can show those while the rest finish for the cache.
  const settledSoFar = new Map();

  const buildFromSettled = (settled) => buildLocalConditions(Object.fromEntries(sources.map(([name]) => [
    name,
    settled[name] || { available: false, status: 'unavailable', pending: true, note: PENDING_NOTE },
  ])));

  const fetchLocalConditionsUncached = async ({ lat, lon, selectedDate, fetchOptions, settled = {} }) => {
    const args = { lat, lon, selectedDate, fetchOptions };
    await Promise.all(sources.map(([name, label, fetchSource]) => Promise.resolve()
      .then(() => fetchSource(args))
      .then(
        (value) => { settled[name] = value; },
        (error) => {
          if (label) logger.warn({ err: error }, `${label} fetch failed`);
          settled[name] = { available: false };
        },
      )));

    // An expired shared fetch must not enter the cache as a complete reading.
    fetchOptions.signal.throwIfAborted();

    return buildFromSettled(settled);
  };

  const fetchLocalConditions = async ({ lat, lon, selectedDate, fetchOptions, waitMs = DEFAULT_WAIT_MS }) => {
    const signal = fetchOptions?.signal;
    signal?.throwIfAborted();
    const cacheDate = selectedDate || new Date().toISOString().slice(0, 10);
    const cacheKey = normalizeCoordDateKey(lat, lon, cacheDate);
    const startedAt = Date.now();
    const full = localConditionsCache.getOrFetch(cacheKey, () => {
      const settled = {};
      settledSoFar.set(cacheKey, settled);
      // This work is shared by all reports at this place. Each report can stop
      // waiting independently while the providers continue to fill the cache.
      const sharedOptions = { ...fetchOptions, signal: AbortSignal.timeout(FETCH_CEILING_MS) };
      return fetchLocalConditionsUncached({ lat, lon, selectedDate: cacheDate, fetchOptions: sharedOptions, settled })
        .finally(() => {
          if (settledSoFar.get(cacheKey) === settled) settledSoFar.delete(cacheKey);
        });
    });
    const waiting = [full];
    let timer;
    if (Number.isFinite(waitMs)) {
      waiting.push(new Promise((resolve) => {
        timer = setTimeout(() => resolve(DEADLINE), Math.max(0, waitMs));
        timer.unref();
      }));
    }
    let abort;
    if (signal) {
      waiting.push(new Promise((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
      }));
    }
    try {
      const first = await Promise.race(waiting);
      signal?.throwIfAborted();
      if (first !== DEADLINE) return first;
    } finally {
      clearTimeout(timer);
      if (abort) signal.removeEventListener('abort', abort);
    }

    const settled = settledSoFar.get(cacheKey) || {};
    const pending = sources.map(([name]) => name).filter((name) => !settled[name]);
    logger.info({ key: cacheKey, waitMs, pending }, 'Local conditions answered with the sources that had answered');
    full.then(
      () => logger.info({ key: cacheKey, pending, seconds: Math.round((Date.now() - startedAt) / 100) / 10 }, 'Local conditions finished for the next report'),
      () => {},
    );
    return buildFromSettled(settled);
  };

  // Other report work can outlast the initial wait. Use the provider results
  // that have arrived by scoring time without waiting again.
  const latestLocalConditions = ({ lat, lon, selectedDate }, result) => {
    if (!sources.some(([name]) => result?.[name]?.pending)) return result;
    const cacheKey = normalizeCoordDateKey(lat, lon, selectedDate);
    const cached = localConditionsCache.get(cacheKey);
    if (cached && !cached.stale) return cached.value;
    const settled = settledSoFar.get(cacheKey);
    return settled ? buildFromSettled(settled) : result;
  };

  return { fetchLocalConditions, latestLocalConditions, fetchStreamflow, fetchSmokeOutlook, fetchTides, fetchClosures };
};

module.exports = { createLocalConditionsService };
