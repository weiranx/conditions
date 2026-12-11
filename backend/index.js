const {
  PORT,
  IS_PRODUCTION,
  DEBUG_AVY,
  REQUEST_TIMEOUT_MS,
  AVALANCHE_MAP_LAYER_TTL_MS,
  SNOTEL_STATION_CACHE_TTL_MS,
  RATE_LIMIT_WINDOW_MS,
  RATE_LIMIT_MAX_REQUESTS,
  CORS_ALLOWLIST,
} = require('./src/server/runtime');
// Runtime configuration loads dotenv. Keep it ahead of modules that initialize
// environment-sensitive singletons (notably the logger transport).
const { createSupplementalEvidenceService } = require('./src/utils/supplemental-evidence');
const { createApp } = require('./src/server/create-app');
const { startServer: startBackendServer } = require('./src/server/start-server');
const { DEFAULT_FETCH_HEADERS, createFetchWithTimeout, createCircuitBreaker, withCircuitBreaker } = require('./src/utils/http-client');
const { normalizeWindDirection } = require('./src/utils/wind');
const {
  parseStartClock,
  buildPlannedStartIso,
  clampTravelWindowHours,
} = require('./src/utils/time');
const { createWeatherDataService } = require('./src/utils/weather-data');
const {
  createUnavailableAirQualityData,
  createUnavailableAlertsData,
  resolveNwsAlertSourceLink,
  createAlertsService,
} = require('./src/utils/alerts');
const {
  createUnavailableRainfallData,
  createPrecipitationService,
} = require('./src/utils/precipitation');
const { createUnavailableFireRiskData, buildFireRiskData } = require('./src/utils/fire-risk');
const { createUnavailableHeatRiskData, buildHeatRiskData } = require('./src/utils/heat-risk');
const { createSnowpackService } = require('./src/utils/snowpack');
const {
  parseAvalancheDetailPayloads,
  normalizeAvalancheProblemCollection,
  pickBestAvalancheDetailCandidate,
  buildUtahForecastJsonUrl,
  extractUtahAvalancheAdvisory,
} = require('./src/utils/avalanche-detail');
const { deriveTerrainCondition, deriveTrailStatus } = require('./src/utils/terrain-condition');
const { buildLayeringGearSuggestions, normalizeGearActivity } = require('./src/utils/gear-suggestions');
const { buildContingencyAssessment, isWinterTerrain } = require('./src/utils/contingency');
const { buildCampNight } = require('./src/utils/camp-night');
const { registerSearchRoutes } = require('./src/routes/search');
const { registerHealthRoutes } = require('./src/routes/health');
const { registerFeatureFlagRoutes } = require('./src/routes/feature-flags');
const { createAccountSummary, registerAccountRoutes, registerAccountUsageRoute } = require('./src/routes/account');
const { registerSavedReportRoutes } = require('./src/routes/saved-reports');
const { registerObjectiveWatchRoutes } = require('./src/routes/objective-watches');
const { registerObjectiveWatchCheckRoute } = require('./src/routes/objective-watch-checks');
const { createObjectiveWatchChecker } = require('./src/services/objective-watch-checker');
const { createObjectiveWatchScheduler } = require('./src/services/objective-watch-scheduler');
const { createAccountAccessGuard } = require('./src/auth/account-access');
const { createAIUsageLimitService } = require('./src/auth/ai-usage-limit');
const { createReportUsageLimitService } = require('./src/auth/report-usage-limit');
const { createMultiDayUsageLimitService } = require('./src/auth/multi-day-usage-limit');
const { createAccountTierService } = require('./src/auth/account-tier');
const { createEmailService } = require('./src/email/email-service');
const { registerSafetyRoute, createSafetyInvoker } = require('./src/routes/safety');
const { registerEvaluateRoute } = require('./src/routes/evaluate');
const { registerPlanComparisonRoutes } = require('./src/routes/plan-comparisons');
const { registerTripForecastRoutes } = require('./src/routes/trip-forecasts');
const { registerItineraryRoutes } = require('./src/routes/itineraries');
const { registerSavedItineraryRoutes } = require('./src/routes/saved-itineraries');
const { logReportRequest, registerReportLogsRoute } = require('./src/routes/report-logs');
const { registerRouteAnalysisRoutes } = require('./src/routes/route-analysis');
const { registerAiBriefRoute } = require('./src/routes/ai-brief');
const { registerReportChatRoute } = require('./src/routes/report-chat');
const { registerSatelliteTileRoute } = require('./src/routes/satellite-tile');
const { registerSnowVisionRoute } = require('./src/routes/snow-vision');
const { registerPlanParseRoute } = require('./src/routes/plan-parse');
const { registerTripDebriefRoute } = require('./src/routes/trip-debrief');
const { registerForecastDiscussionRoute } = require('./src/routes/forecast-discussion');
const { askAI, askAIVision, getAIFeatureAvailability, getAIStatus, initializeAISettings, isAIAvailable, isAIFeatureAvailable } = require('./src/utils/ai-client');
const { getFeatureFlags, initializeFeatureFlags } = require('./src/utils/feature-flags');
const { sanitizeReportForFeatureFlags } = require('./src/utils/report-feature-filter');
const { createCache, normalizeCoordKey } = require('./src/utils/cache');
const { createServerTiming } = require('./src/utils/server-timing');
const { runExternalDiagnostics } = require('./src/utils/external-diagnostics');
const { createAIModelCatalog } = require('./src/utils/ai-model-catalog');
const { database } = require('./src/db/database');
const { appDataStore } = require('./src/db/app-data-store');
const { logger } = require('./src/utils/logger');
const POPULAR_PEAKS = require('./peaks.json');
const { findObjectiveImage, prepareRegions } = require('./src/utils/objective-image');
const PHOTO_REGIONS = prepareRegions(require('./regions.json'));

// Extracted modules
const { calculateSafetyScore } = require('./src/utils/safety-score');
const { calculatePleasantnessScore } = require('./src/utils/pleasantness-score');
const { parseApproachQuery, resolveApproach } = require('./src/utils/approach-elevation');
const { attachPlanEvaluation } = require('./src/utils/plan-evaluation');
const {
  createUnknownAvalancheData,
  evaluateAvalancheRelevance,
  resolveAvalancheCenterLink,
  applyDerivedOverallAvalancheDanger,
  deriveOverallDangerLevelFromElevations,
} = require('./src/utils/avalanche-orchestration');
const {
  haversineKm,
  formatIsoDateUtc,
  shiftIsoDateUtc,
  findMatchingAvalancheZone,
  createElevationService,
} = require('./src/utils/geo');
const { ForecastDateOutOfRangeError, fetchWeatherPipeline } = require('./src/utils/weather-pipeline');
const { buildAtmosphericData } = require('./src/utils/atmospheric');
const { createAtmosphericService } = require('./src/utils/atmospheric-fetch');
const { createLocalConditionsService } = require('./src/utils/local-conditions-fetch');
const { fetchAvalanchePipeline, applyAvalanchePostProcessing } = require('./src/utils/avalanche-pipeline');
const { createAvalancheAiExtraction, stripBulletinSource } = require('./src/utils/avalanche-ai-extraction');
const { createAvalancheAiRelevance } = require('./src/utils/avalanche-ai-relevance');
// Reads problems/danger/bottom line out of bulletin text the feed left unstructured.
const avalancheAiExtraction = createAvalancheAiExtraction({
  askAI,
  isFeatureAvailable: isAIFeatureAvailable,
});
// Decides whether the plan needs the avalanche check when the traveler's Use AI switch is on.
const avalancheAiRelevance = createAvalancheAiRelevance({
  askAI,
  isFeatureAvailable: isAIFeatureAvailable,
});

const avyLog = (...args) => {
  if (DEBUG_AVY) {
    logger.debug(args.length === 1 ? { msg: args[0] } : { data: args }, 'avy-debug');
  }
};

const app = createApp({
  isProduction: IS_PRODUCTION,
  corsAllowlist: CORS_ALLOWLIST,
  rateLimitWindowMs: RATE_LIMIT_WINDOW_MS,
  rateLimitMaxRequests: RATE_LIMIT_MAX_REQUESTS,
});
// Request-scoped credentials must be selected before safety and AI routes run.
// The closure is evaluated only after accountService has been initialized below.
app.use(require('./src/auth/chatgpt-access').createChatGPTMiddleware({ getAccountService: () => accountService }));

const fetchWithTimeout = createFetchWithTimeout(REQUEST_TIMEOUT_MS);
const aiModelCatalog = createAIModelCatalog({ fetchWithTimeout, getAIStatus });

// Circuit breakers for the two chronically-flaky, single-endpoint upstreams that sit on
// the critical path of every /api/safety request. Once either upstream fails repeatedly
// in a short window, fail fast instead of waiting out a doomed timeout on every request.
const noaaCircuitBreaker = createCircuitBreaker({ name: 'noaa', failureThreshold: 5, resetTimeMs: 60000 });
const avalancheOrgCircuitBreaker = createCircuitBreaker({ name: 'avalanche.org', failureThreshold: 5, resetTimeMs: 60000 });

let avalancheMapLayerCache = {
  fetchedAt: 0,
  data: null,
};
let avalancheMapLayerRefreshPromise = null;

const noaaPointsCache = createCache({ name: 'noaa-points', ttlMs: 24 * 60 * 60 * 1000, staleTtlMs: 48 * 60 * 60 * 1000, maxEntries: 200 });
const { elevationCache, fetchObjectiveElevationFt } = createElevationService({ fetchWithTimeout, requestTimeoutMs: REQUEST_TIMEOUT_MS });
const solarCache = createCache({ name: 'solar', ttlMs: 7 * 24 * 60 * 60 * 1000, staleTtlMs: 23 * 24 * 60 * 60 * 1000, maxEntries: 300 });
const noaaForecastCache = createCache({ name: 'noaa-forecast', ttlMs: 20 * 60 * 1000, staleTtlMs: 25 * 60 * 1000, maxEntries: 100 });
const avalancheForecastCache = createCache({ name: 'avalanche-forecast', ttlMs: 10 * 60 * 1000, staleTtlMs: 20 * 60 * 1000, maxEntries: 300 });

const { createUnavailableSnowpackData, fetchSnowpackData, seedSnotelStations, prewarmSnotelStations } = createSnowpackService({
  fetchWithTimeout,
  formatIsoDateUtc,
  shiftIsoDateUtc,
  haversineKm,
  stationCacheTtlMs: SNOTEL_STATION_CACHE_TTL_MS,
});

const { createUnavailableWeatherData, fetchOpenMeteoWeatherFallback, prefetchOpenMeteoWeather } = createWeatherDataService({
  fetchWithTimeout,
  requestTimeoutMs: REQUEST_TIMEOUT_MS,
});

const { fetchWeatherAlertsData, fetchAirQualityData, prefetchWeatherAlerts, prefetchAirQuality } = createAlertsService({
  fetchWithTimeout,
  airNowApiKey: process.env.AIRNOW_API_KEY || null,
});

const { fetchRecentRainfallData, prefetchRecentRainfall } = createPrecipitationService({
  fetchWithTimeout,
  requestTimeoutMs: REQUEST_TIMEOUT_MS,
});

const { fetchAtmosphericSignals, prefetchOpenMeteoAtmosphere } = createAtmosphericService({
  fetchWithTimeout,
  requestTimeoutMs: REQUEST_TIMEOUT_MS,
});

const fetchSupplementalEvidence = createSupplementalEvidenceService({ fetchWithTimeout, synopticToken: process.env.SYNOPTIC_API_TOKEN || null, pointsCache: noaaPointsCache });

const tideStationCache = createCache({ name: 'co-ops-stations', ttlMs: 7 * 24 * 60 * 60 * 1000, staleTtlMs: 30 * 24 * 60 * 60 * 1000, maxEntries: 4 });
const npsParkCache = createCache({ name: 'nps-parks', ttlMs: 7 * 24 * 60 * 60 * 1000, staleTtlMs: 30 * 24 * 60 * 60 * 1000, maxEntries: 4 });
const satelliteTileCache = createCache({ name: 'satellite-tiles', ttlMs: 12 * 60 * 60 * 1000, staleTtlMs: 24 * 60 * 60 * 1000, maxEntries: 3000 });
const { fetchLocalConditions, latestLocalConditions } = createLocalConditionsService({
  fetchWithTimeout,
  haversineKm,
  requestTimeoutMs: REQUEST_TIMEOUT_MS,
  npsApiKey: process.env.NPS_API_KEY || null,
  firmsMapKey: process.env.NASA_FIRMS_MAP_KEY || null,
  usgsApiKey: process.env.USGS_API_KEY || null,
  tideStationCache,
  npsParkCache,
});

const getAvalancheMapLayer = async (fetchOptions) => {
  const now = Date.now();
  if (avalancheMapLayerCache.data && now - avalancheMapLayerCache.fetchedAt < AVALANCHE_MAP_LAYER_TTL_MS) {
    return avalancheMapLayerCache.data;
  }

  // Deduplicate both cold starts and TTL-boundary refreshes. The previous
  // implementation allowed every concurrent safety request to refresh the same
  // global map layer independently.
  if (!avalancheMapLayerRefreshPromise) {
    avalancheMapLayerRefreshPromise = (async () => {
      try {
        const avyJson = await withCircuitBreaker(avalancheOrgCircuitBreaker, async () => {
          const avyRes = await fetchWithTimeout(`https://api.avalanche.org/v2/public/products/map-layer`, fetchOptions);
          if (!avyRes.ok) {
            throw new Error(`Map layer fetch failed with status ${avyRes.status}`);
          }
          const json = await avyRes.json();
          if (!json || !Array.isArray(json.features)) {
            throw new Error('Map layer response missing features array');
          }
          return json;
        });

        avalancheMapLayerCache = {
          fetchedAt: Date.now(),
          data: avyJson,
        };
        return avyJson;
      } catch (error) {
        if (avalancheMapLayerCache.data) {
          avyLog(`[Avy] map-layer refresh failed, serving cached copy: ${error.message}`);
          return avalancheMapLayerCache.data;
        }
        throw error;
      } finally {
        avalancheMapLayerRefreshPromise = null;
      }
    })();
  }

  return avalancheMapLayerRefreshPromise;
};

/**
 * Builds the unified `/api/safety` response payload. Shared by the success path and the
 * catch-block partial-data fallback so the shape only needs to be defined (and extended) once.
 * Pass `partial: { apiWarning }` to mark the payload as a degraded/fallback response.
 */
const omitAfterWindowTrend = (weatherData) => {
  if (!weatherData || typeof weatherData !== 'object' || !('afterWindowTrend' in weatherData)) return weatherData;
  const { afterWindowTrend: _afterWindowTrend, ...rest } = weatherData;
  return rest;
};

const buildSafetyResponsePayload = ({
  generatedAt,
  parsedLat,
  parsedLon,
  selectedDate,
  requestedStartClock,
  requestedActivity = null,
  selectedForecastPeriod,
  weatherData,
  forecastDateRange,
  todayDate,
  solarData,
  avalancheData,
  alertsData,
  airQualityData,
  rainfallData,
  snowpackData,
  fireRiskData,
  heatRiskData,
  atmosphereData,
  localConditionsData,
  supplementalEvidence,
  gearSuggestions,
  trailStatus,
  terrainConditionData,
  analysis,
  pleasantness,
  contingencyData = null,
  campNightData = null,
  featureFlags,
  aiOff = false,
  partial = null,
}) => {
  const stampGeneratedTime = (value) => {
    if (!value || typeof value !== 'object') {
      return value;
    }
    if (typeof value.generatedTime === 'string' && value.generatedTime.trim()) {
      return value;
    }
    return { ...value, generatedTime: generatedAt };
  };

  const payload = {
    generatedAt,
    // A report the traveler asked for without AI reports every AI feature off.
    capabilities: aiOff
      ? Object.fromEntries(['ai', ...Object.keys(getAIFeatureAvailability())].map((key) => [key, false]))
      : {
        ai: isAIAvailable(),
        ...getAIFeatureAvailability(),
      },
    featureFlags,
    location: { lat: parsedLat, lon: parsedLon },
    forecast: {
      selectedDate,
      requestedStartTime: requestedStartClock || null,
      activity: requestedActivity,
      selectedStartTime: selectedForecastPeriod?.startTime || weatherData?.forecastStartTime || null,
      selectedEndTime: selectedForecastPeriod?.endTime || weatherData?.forecastEndTime || null,
      isFuture: selectedDate > todayDate,
      availableRange: forecastDateRange,
    },
    // Post-window rows only feed the contingency assessment; keep them out of
    // responses and saved reports.
    weather: stampGeneratedTime(omitAfterWindowTrend(weatherData)),
    solar: solarData,
    avalanche: stampGeneratedTime(avalancheData),
    alerts: stampGeneratedTime(alertsData),
    airQuality: stampGeneratedTime(airQualityData),
    rainfall: stampGeneratedTime(rainfallData),
    snowpack: stampGeneratedTime(snowpackData),
    fireRisk: fireRiskData,
    heatRisk: stampGeneratedTime(heatRiskData),
    atmosphere: stampGeneratedTime(atmosphereData),
    localConditions: localConditionsData ? stampGeneratedTime(localConditionsData) : null,
    supplementalEvidence: supplementalEvidence || null,
    gear: gearSuggestions,
    trail: trailStatus,
    terrainCondition: terrainConditionData,
    safety: analysis,
    pleasantness,
    contingency: contingencyData,
    // Only itinerary stages ask for it (camp_night=1); other reports omit it.
    ...(campNightData ? { campNight: campNightData } : {}),
  };
  delete payload.activity;

  if (partial) {
    payload.partialData = true;
    payload.apiWarning = partial.apiWarning;
  }

  return sanitizeReportForFeatureFlags(payload, featureFlags || {});
};

const logEvaluationError = (error) => logger.warn({ err: error }, 'Plan evaluation failed');

// A report slower than this is logged with its Server-Timing breakdown, so a slow source shows up in the logs.
const SLOW_SAFETY_REQUEST_MS = 8000;

const safetyHandler = async (req, res) => {
  const startedAt = Date.now();
  // Where the time goes, for the Server-Timing header: each source is marked when it finishes.
  const timing = createServerTiming();
  const sendTiming = () => {
    if (typeof res.setHeader === 'function' && !res.headersSent) res.setHeader('Server-Timing', timing.header());
  };
  const { lat, lon, date, start, travel_window_hours: travelWindowHoursRaw, travelWindowHours, name, activity } = req.query;
  const logName = typeof name === 'string' ? name.trim() || null : null;
  const logIp = req.ip || null;
  const logUserAgent = req.headers['user-agent'] || null;
  const baseLogFields = { ip: logIp, userAgent: logUserAgent, name: logName };
  const writeReportLog = async (entry) => {
    if (req.internal?.suppressReportLog !== true) {
      try {
        await logReportRequest(entry);
      } catch (error) {
        logger.error({ err: error }, 'Report activity could not be persisted');
      }
    }
  };

  if (!lat || !lon) {
    await writeReportLog({ statusCode: 400, lat: lat || null, lon: lon || null, date: date || null, durationMs: Date.now() - startedAt, ...baseLogFields });
    return res.status(400).json({ error: 'Latitude and longitude are required' });
  }

  const parsedLat = Number(lat);
  const parsedLon = Number(lon);
  if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLon) || parsedLat < -90 || parsedLat > 90 || parsedLon < -180 || parsedLon > 180) {
    await writeReportLog({ statusCode: 400, lat: parsedLat, lon: parsedLon, date: date || null, durationMs: Date.now() - startedAt, ...baseLogFields });
    return res.status(400).json({ error: 'Latitude/longitude must be valid decimal coordinates.' });
  }

  const requestedDate = typeof date === 'string' ? date.trim() : '';
  if (requestedDate && !/^\d{4}-\d{2}-\d{2}$/.test(requestedDate)) {
    await writeReportLog({ statusCode: 400, lat: parsedLat, lon: parsedLon, date: requestedDate, durationMs: Date.now() - startedAt, ...baseLogFields });
    return res.status(400).json({ error: 'Invalid date format. Use YYYY-MM-DD.' });
  }
  const requestedStartClock = parseStartClock(typeof start === 'string' ? start : '');
  const requestedTravelWindowHours = clampTravelWindowHours(
    typeof travelWindowHoursRaw === 'string' ? travelWindowHoursRaw : typeof travelWindowHours === 'string' ? travelWindowHours : null,
    12,
  );
  // Optional: the planned activity tailors gear, hazard weights and avalanche
  // relevance (see src/utils/activity-profiles.js); general backcountry otherwise.
  const requestedActivity = normalizeGearActivity(typeof activity === 'string' ? activity : null);
  // Optional: where the party starts, so comfort scores the approach hours there.
  const approachRequest = parseApproachQuery(req.query);
  // Optional: the day ends at camp, so describe the night that follows.
  const campNightRequested = req.query.camp_night === '1' || req.query.camp_night === 'true';
  // Optional: the traveler turned AI off for this report, so nothing in it is written or read by AI.
  const aiOff = ['off', '0', 'false'].includes(String(req.query.ai ?? '').trim().toLowerCase());

  // Pre-initialize everything to avoid "access before initialization" errors
  let avalancheData = createUnknownAvalancheData("no_center_coverage");
  let gearSuggestions = [];
  let weatherData = createUnavailableWeatherData({ lat: parsedLat, lon: parsedLon, forecastDate: requestedDate || null });
  let trailStatus = "Unknown";
  let terrainConditionData = deriveTerrainCondition(weatherData);
  let selectedForecastDate = requestedDate || null;
  let selectedForecastPeriod = null;
  let forecastDateRange = { start: null, end: null };
  let gridDataUrl = null;
  let solarData = { sunrise: 'N/A', sunset: 'N/A', dayLength: 'N/A' };
  let alertsData = createUnavailableAlertsData("unavailable");
  let airQualityData = createUnavailableAirQualityData("unavailable");
  let rainfallData = createUnavailableRainfallData("unavailable");
  let snowpackData = createUnavailableSnowpackData("unavailable");
  let fireRiskData = createUnavailableFireRiskData("unavailable");
  let heatRiskData = createUnavailableHeatRiskData("unavailable");

  const fetchOptions = { headers: DEFAULT_FETCH_HEADERS, signal: req.safetySignal };
  try {
    const avyMapLayerPromise = getAvalancheMapLayer(fetchOptions);
    // Avalanche detail does not depend on weather. Start it immediately so its
    // API/scraper work overlaps the weather pipeline, and cache the pre-date-
    // processed result so route/scenario fan-out reuses one forecast lookup.
    const avalanchePipelinePromise = avalancheForecastCache
      .getOrFetch(normalizeCoordKey(parsedLat, parsedLon), () => fetchAvalanchePipeline({
        avyMapLayerPromise,
        parsedLat,
        parsedLon,
        fetchOptions,
        fetchWithTimeout,
        avyLog,
      }))
      .then((value) => (aiOff ? stripBulletinSource(value) : avalancheAiExtraction.apply(value)))
      .then(
        (value) => ({ status: 'fulfilled', value }),
        (reason) => ({ status: 'rejected', reason }),
      );
    timing.track('avalanche', avalanchePipelinePromise);

    // A normal report request always includes a date. Snowpack and local
    // conditions only need coordinates plus that date, so start them beside
    // weather and avalanche instead of waiting for the weather pipeline to
    // finish. Settling immediately also prevents a fast rejection from
    // becoming unhandled while the critical weather path is still running.
    const prefetchedSnowpackPromise = requestedDate
      ? fetchSnowpackData(parsedLat, parsedLon, requestedDate, fetchOptions).then(
          (value) => ({ status: 'fulfilled', value }),
          (reason) => ({ status: 'rejected', reason }),
        )
      : null;
    const prefetchedLocalConditionsPromise = requestedDate
      ? fetchLocalConditions({
          lat: parsedLat,
          lon: parsedLon,
          selectedDate: requestedDate,
          fetchOptions,
        }).then(
          (value) => ({ status: 'fulfilled', value }),
          (reason) => ({ status: 'rejected', reason }),
        )
      : null;
    if (prefetchedSnowpackPromise) timing.track('snowpack', prefetchedSnowpackPromise);
    if (prefetchedLocalConditionsPromise) timing.track('localConditions', prefetchedLocalConditionsPromise);
    // The atmospheric, alerts, air quality and rainfall steps wait for weather to
    // know the planned start, but the payloads they read need only coordinates.
    // Their own calls later join these requests or find them cached.
    prefetchOpenMeteoAtmosphere({ lat: parsedLat, lon: parsedLon, fetchOptions });
    prefetchWeatherAlerts({ lat: parsedLat, lon: parsedLon, fetchOptions });
    prefetchAirQuality({ lat: parsedLat, lon: parsedLon, fetchOptions });
    prefetchRecentRainfall({ lat: parsedLat, lon: parsedLon, fetchOptions });
    try {
      const weatherResult = await fetchWeatherPipeline({
        parsedLat,
        parsedLon,
        requestedDate,
        requestedStartClock,
        requestedTravelWindowHours,
        fetchOptions,
        noaaPointsCache,
        noaaForecastCache,
        solarCache,
        fetchWithTimeout,
        fetchObjectiveElevationFt,
        fetchOpenMeteoWeatherFallback,
        prefetchOpenMeteoWeather,
        createUnavailableWeatherData,
        noaaCircuitBreaker,
      });
      timing.mark('weather');
      weatherData = weatherResult.weatherData;
      solarData = weatherResult.solarData;
      terrainConditionData = weatherResult.terrainConditionData;
      trailStatus = weatherResult.trailStatus;
      selectedForecastDate = weatherResult.selectedForecastDate;
      selectedForecastPeriod = weatherResult.selectedForecastPeriod;
      forecastDateRange = weatherResult.forecastDateRange;
      gridDataUrl = weatherResult.gridDataUrl || null;
    } catch (dateRangeErr) {
      if (dateRangeErr instanceof ForecastDateOutOfRangeError) {
        await writeReportLog({ statusCode: 400, lat: parsedLat, lon: parsedLon, date: requestedDate, durationMs: Date.now() - startedAt, ...baseLogFields });
        return res.status(400).json({
          error: 'Requested forecast date is outside NOAA forecast range',
          details: `Choose a date between ${dateRangeErr.forecastDateRange.start} and ${dateRangeErr.forecastDateRange.end}.`,
          availableRange: dateRangeErr.forecastDateRange,
        });
      }
      throw dateRangeErr;
    }

    if (!selectedForecastDate) selectedForecastDate = requestedDate || new Date().toISOString().slice(0, 10);
    if (!solarData) solarData = { sunrise: 'N/A', sunset: 'N/A', dayLength: 'N/A' };
    if (!forecastDateRange) forecastDateRange = { start: null, end: null };

    const airQualityTargetTime =
      selectedForecastPeriod?.startTime ||
      (selectedForecastDate ? `${selectedForecastDate}T12:00:00Z` : new Date().toISOString());
    const alertTargetTimeIso = buildPlannedStartIso({
      selectedDate: selectedForecastDate || requestedDate || '',
      startClock: requestedStartClock,
      referenceIso: weatherData?.forecastStartTime || selectedForecastPeriod?.startTime || weatherData?.issuedTime || null,
    });

    const settle = (name, promise) => timing.track(name, Promise.resolve(promise).then(
      (value) => ({ status: 'fulfilled', value }),
      (reason) => ({ status: 'rejected', reason }),
    ));
    const scoreFeatures = getFeatureFlags();
    const supplementalPromise = settle('supplemental', fetchSupplementalEvidence({ lat: parsedLat, lon: parsedLon, selectedDate: selectedForecastDate, targetTimeIso: alertTargetTimeIso || airQualityTargetTime, elevationFt: weatherData?.elevation, featureFlags: scoreFeatures, fetchOptions }));
    const alertsPromise = settle('alerts', fetchWeatherAlertsData(parsedLat, parsedLon, fetchOptions, alertTargetTimeIso));
    const airQualityPromise = settle('airQuality', fetchAirQualityData(parsedLat, parsedLon, airQualityTargetTime, fetchOptions));
    const rainfallPromise = settle('rainfall', fetchRecentRainfallData(parsedLat, parsedLon, alertTargetTimeIso || airQualityTargetTime, requestedTravelWindowHours, fetchOptions));
    const snowpackPromise = prefetchedSnowpackPromise
      || settle('snowpack', fetchSnowpackData(parsedLat, parsedLon, selectedForecastDate, fetchOptions));
    const atmospherePromise = settle('atmosphere', fetchAtmosphericSignals({
      lat: parsedLat,
      lon: parsedLon,
      selectedDate: selectedForecastDate,
      startClock: requestedStartClock,
      gridDataUrl,
      targetTimeIso: alertTargetTimeIso || airQualityTargetTime,
      fetchOptions,
    }));
    const localConditionsArgs = {
      lat: parsedLat,
      lon: parsedLon,
      selectedDate: requestedDate || selectedForecastDate,
      fetchOptions,
    };
    const localConditionsPromise = prefetchedLocalConditionsPromise
      || settle('localConditions', fetchLocalConditions(localConditionsArgs));

    // 3. Avalanche Pipeline: Map Layer → Detail APIs → Scraper Fallback
    const avalancheResult = await avalanchePipelinePromise;
    if (avalancheResult.status === 'rejected') {
      throw avalancheResult.reason;
    }
    avalancheData = avalancheResult.value;

    // Post-processing: derived danger, expiry checks, staleness warnings
    avalancheData = applyAvalanchePostProcessing({ avalancheData, alertTargetTimeIso });

    // The avalanche relevance decision (an AI call when Use AI is on) reads only
    // weather, the avalanche forecast, snowpack and rainfall. It starts once
    // those are in, while alerts, air quality and the other sources still load.
    const [rainfallResult, snowpackResult] = await Promise.all([rainfallPromise, snowpackPromise]);

    if (rainfallResult.status === 'fulfilled') {
      rainfallData = rainfallResult.value;
    } else {
      logger.warn({ err: rainfallResult.reason }, 'Rainfall fetch failed');
      rainfallData = createUnavailableRainfallData("unavailable");
    }

    if (snowpackResult.status === 'fulfilled') {
      snowpackData = snowpackResult.value;
    } else {
      logger.warn({ err: snowpackResult.reason }, 'Snowpack fetch failed');
      snowpackData = createUnavailableSnowpackData("unavailable");
    }

    const relevanceInputs = {
      lat: parsedLat,
      selectedDate: selectedForecastDate,
      weatherData,
      avalancheData,
      snowpackData,
      rainfallData,
      activity: requestedActivity,
    };
    const avalancheRelevancePromise = avalancheAiRelevance.decide({
      ...relevanceInputs,
      lon: parsedLon,
      name: logName,
      startClock: requestedStartClock,
      travelWindowHours: requestedTravelWindowHours,
      rules: evaluateAvalancheRelevance(relevanceInputs),
      aiOff,
    });
    timing.track('avalancheRelevance', avalancheRelevancePromise);
    // A throw before the await below leaves the decision unawaited; this handler keeps a rejection from going
    // unhandled meanwhile. The await still sees it.
    avalancheRelevancePromise.catch(() => {});

    const [supplementalResult, alertsResult, airQualityResult, atmosphericResult, localConditionsResult] = await Promise.all([
      supplementalPromise,
      alertsPromise,
      airQualityPromise,
      atmospherePromise,
      localConditionsPromise,
    ]);

    if (alertsResult.status === 'fulfilled') {
      alertsData = alertsResult.value;
    } else {
      logger.warn({ err: alertsResult.reason }, 'Alerts fetch failed');
      alertsData = createUnavailableAlertsData("unavailable");
    }

    if (airQualityResult.status === 'fulfilled') {
      airQualityData = airQualityResult.value;
    } else {
      logger.warn({ err: airQualityResult.reason }, 'AirQuality fetch failed');
      airQualityData = createUnavailableAirQualityData("unavailable");
    }

    let atmosphericSignals = {};
    if (atmosphericResult.status === 'fulfilled') {
      atmosphericSignals = atmosphericResult.value || {};
    } else {
      logger.warn({ err: atmosphericResult.reason }, 'Atmospheric fetch failed');
    }
    const atmosphereData = buildAtmosphericData({
      weatherData,
      fetched: atmosphericSignals,
    });

    terrainConditionData = deriveTerrainCondition(weatherData, snowpackData, rainfallData, {
      solarData,
      selectedStartClock: requestedStartClock,
      selectedTravelWindowHours: requestedTravelWindowHours,
    });
    trailStatus = terrainConditionData.label;

    heatRiskData = buildHeatRiskData({ weatherData });

    const avalancheRelevance = await avalancheRelevancePromise;
    avalancheData = {
      ...avalancheData,
      relevant: avalancheRelevance.relevant,
      relevanceReason: avalancheRelevance.reason,
      ...(avalancheRelevance.check ? { relevanceCheck: avalancheRelevance.check } : {}),
    };

    let localConditionsData = null;
    if (localConditionsResult.status === 'fulfilled') {
      localConditionsData = latestLocalConditions(localConditionsArgs, localConditionsResult.value);
    } else {
      logger.warn({ err: localConditionsResult.reason }, 'Local conditions fetch failed');
    }
    fireRiskData = buildFireRiskData({
      weatherData,
      alertsData,
      airQualityData,
      localConditionsData,
    });

    const contingencyData = buildContingencyAssessment({
      weatherData,
      selectedStartTime: alertTargetTimeIso,
      selectedTravelWindowHours: requestedTravelWindowHours,
      winterTerrain: isWinterTerrain({ avalancheData, snowpackData }),
      solarData,
    });

    const campNightData = campNightRequested
      ? buildCampNight({
          weatherData,
          selectedStartTime: alertTargetTimeIso,
          selectedTravelWindowHours: requestedTravelWindowHours,
          solarData,
        })
      : null;

    gearSuggestions = buildLayeringGearSuggestions({
      weatherData,
      trailStatus,
      avalancheData,
      airQualityData,
      alertsData,
      rainfallData,
      snowpackData,
      fireRiskData,
      heatRiskData,
      selectedTravelWindowHours: requestedTravelWindowHours,
      scoreFeatures,
      contingencyData,
      solarData,
      selectedStartTime: alertTargetTimeIso,
      activity: requestedActivity,
    });

    const analysis = calculateSafetyScore({
      weatherData,
      avalancheData,
      alertsData,
      airQualityData,
      fireRiskData,
      heatRiskData,
      rainfallData,
      snowpackData,
      terrainConditionData,
      localConditionsData,
      selectedDate: selectedForecastDate,
      solarData,
      selectedStartClock: requestedStartClock,
      selectedStartTime: alertTargetTimeIso,
      selectedTravelWindowHours: requestedTravelWindowHours,
      scoreFeatures,
      contingencyData,
      activity: requestedActivity,
    });
    const pleasantness = calculatePleasantnessScore({
      weatherData,
      airQualityData,
      selectedStartTime: alertTargetTimeIso,
      selectedTravelWindowHours: requestedTravelWindowHours,
      scoreFeatures,
      approach: resolveApproach({ approachRequest, weatherData, solarData }),
      activity: requestedActivity,
    });
    const todayDate = new Date().toISOString().slice(0, 10);
    const responseGeneratedAt = new Date().toISOString();

    const responsePayload = attachPlanEvaluation(buildSafetyResponsePayload({
      generatedAt: responseGeneratedAt,
      parsedLat,
      parsedLon,
      selectedDate: selectedForecastDate,
      requestedStartClock,
      requestedActivity,
      selectedForecastPeriod,
      weatherData,
      forecastDateRange,
      todayDate,
      solarData,
      avalancheData,
      alertsData,
      airQualityData,
      rainfallData,
      snowpackData,
      fireRiskData,
      heatRiskData,
      atmosphereData,
      localConditionsData,
      supplementalEvidence: supplementalResult.status === 'fulfilled' ? supplementalResult.value : null,
      gearSuggestions,
      trailStatus,
      terrainConditionData,
      analysis,
      pleasantness,
      contingencyData,
      campNightData,
      featureFlags: scoreFeatures,
      aiOff,
    }), req.query, { onError: logEvaluationError });
    timing.mark('evaluation');
    if (req.safetySignal?.aborted || res.headersSent) {
      return;
    }
    await writeReportLog({ statusCode: 200, lat: parsedLat, lon: parsedLon, date: selectedForecastDate, startTime: requestedStartClock || null, safetyScore: analysis.score, partialData: false, durationMs: Date.now() - startedAt, ...baseLogFields });
    const objectiveImage = findObjectiveImage(POPULAR_PEAKS, PHOTO_REGIONS, parsedLat, parsedLon);
    sendTiming();
    if (Date.now() - startedAt >= SLOW_SAFETY_REQUEST_MS) {
      logger.warn({ serverTiming: timing.header() }, 'Slow safety request');
    }
    res.json(objectiveImage ? { ...responsePayload, objectiveImage } : responsePayload);
  } catch (error) {
    if (req.safetySignal?.aborted || res.headersSent) {
      return;
    }
    logger.error({ err: error }, 'API error');

    const todayDate = new Date().toISOString().slice(0, 10);
    const fallbackSelectedDate = selectedForecastDate || requestedDate || todayDate;

    const safeWeatherData =
      weatherData && typeof weatherData === 'object'
        ? weatherData
        : createUnavailableWeatherData({ lat: parsedLat, lon: parsedLon, forecastDate: fallbackSelectedDate });
    const safeAvalancheData =
      avalancheData && typeof avalancheData === 'object'
        ? avalancheData
        : createUnknownAvalancheData("temporarily_unavailable");
    const safeAlertsData =
      alertsData && typeof alertsData === 'object'
        ? alertsData
        : createUnavailableAlertsData("unavailable");
    const safeAirQualityData =
      airQualityData && typeof airQualityData === 'object'
        ? airQualityData
        : createUnavailableAirQualityData("unavailable");
    const safeRainfallData =
      rainfallData && typeof rainfallData === 'object'
        ? rainfallData
        : createUnavailableRainfallData("unavailable");
    const safeSnowpackData =
      snowpackData && typeof snowpackData === 'object'
        ? snowpackData
        : createUnavailableSnowpackData("unavailable");
    const safeFireRiskData =
      fireRiskData && typeof fireRiskData === 'object'
        ? fireRiskData
        : createUnavailableFireRiskData("unavailable");
    const safeHeatRiskData =
      heatRiskData && typeof heatRiskData === 'object'
        ? heatRiskData
        : createUnavailableHeatRiskData("unavailable");
    const safeTerrainCondition = deriveTerrainCondition(safeWeatherData, safeSnowpackData, safeRainfallData, {
      solarData,
      selectedStartClock: requestedStartClock,
      selectedTravelWindowHours: requestedTravelWindowHours,
    });
    const safeTrailStatus = safeTerrainCondition?.label || trailStatus || "⚠️ Data Partially Unavailable";

    const scoreFeatures = getFeatureFlags();
    const fallbackStartTime = buildPlannedStartIso({ selectedDate: fallbackSelectedDate, startClock: requestedStartClock, referenceIso: safeWeatherData?.forecastStartTime });
    const safeContingencyData = buildContingencyAssessment({
      weatherData: safeWeatherData,
      selectedStartTime: fallbackStartTime,
      selectedTravelWindowHours: requestedTravelWindowHours,
      winterTerrain: isWinterTerrain({ avalancheData: safeAvalancheData, snowpackData: safeSnowpackData }),
      solarData,
    });
    const analysis = calculateSafetyScore({
      weatherData: safeWeatherData,
      avalancheData: safeAvalancheData,
      alertsData: safeAlertsData,
      airQualityData: safeAirQualityData,
      fireRiskData: safeFireRiskData,
      heatRiskData: safeHeatRiskData,
      rainfallData: safeRainfallData,
      snowpackData: safeSnowpackData,
      terrainConditionData: safeTerrainCondition,
      selectedDate: fallbackSelectedDate,
      solarData,
      selectedStartClock: requestedStartClock,
      selectedStartTime: fallbackStartTime,
      selectedTravelWindowHours: requestedTravelWindowHours,
      scoreFeatures,
      contingencyData: safeContingencyData,
      activity: requestedActivity,
    });
    const pleasantness = calculatePleasantnessScore({
      weatherData: safeWeatherData,
      airQualityData: safeAirQualityData,
      selectedStartTime: buildPlannedStartIso({
        selectedDate: fallbackSelectedDate,
        startClock: requestedStartClock,
        referenceIso: safeWeatherData?.forecastStartTime,
      }),
      selectedTravelWindowHours: requestedTravelWindowHours,
      scoreFeatures,
      approach: resolveApproach({ approachRequest, weatherData: safeWeatherData, solarData }),
      activity: requestedActivity,
    });
    const safeGearSuggestions = buildLayeringGearSuggestions({
      weatherData: safeWeatherData,
      trailStatus: safeTrailStatus,
      avalancheData: safeAvalancheData,
      airQualityData: safeAirQualityData,
      alertsData: safeAlertsData,
      rainfallData: safeRainfallData,
      snowpackData: safeSnowpackData,
      fireRiskData: safeFireRiskData,
      heatRiskData: safeHeatRiskData,
      selectedTravelWindowHours: requestedTravelWindowHours,
      scoreFeatures,
      contingencyData: safeContingencyData,
      solarData,
      selectedStartTime: fallbackStartTime,
      activity: requestedActivity,
    });

    const fallbackGeneratedAt = new Date().toISOString();

    const fallbackResponsePayload = attachPlanEvaluation(buildSafetyResponsePayload({
      generatedAt: fallbackGeneratedAt,
      parsedLat,
      parsedLon,
      selectedDate: fallbackSelectedDate,
      requestedStartClock,
      requestedActivity,
      selectedForecastPeriod,
      weatherData: safeWeatherData,
      forecastDateRange,
      todayDate,
      solarData,
      avalancheData: safeAvalancheData,
      alertsData: safeAlertsData,
      airQualityData: safeAirQualityData,
      rainfallData: safeRainfallData,
      snowpackData: safeSnowpackData,
      fireRiskData: safeFireRiskData,
      heatRiskData: safeHeatRiskData,
      atmosphereData: buildAtmosphericData({ weatherData: safeWeatherData, fetched: {} }),
      localConditionsData: null,
      gearSuggestions: safeGearSuggestions,
      trailStatus: safeTrailStatus,
      terrainConditionData: safeTerrainCondition,
      analysis,
      pleasantness,
      contingencyData: safeContingencyData,
      campNightData: campNightRequested
        ? buildCampNight({
            weatherData: safeWeatherData,
            selectedStartTime: fallbackStartTime,
            selectedTravelWindowHours: requestedTravelWindowHours,
            solarData,
          })
        : null,
      featureFlags: scoreFeatures,
      aiOff,
      partial: { apiWarning: error?.message || 'One or more upstream data providers failed during this request.' },
    }), req.query, { onError: logEvaluationError });
    await writeReportLog({ statusCode: 200, lat: parsedLat, lon: parsedLon, date: fallbackSelectedDate, startTime: requestedStartClock || null, safetyScore: analysis.score, partialData: true, durationMs: Date.now() - startedAt, ...baseLogFields });
    sendTiming();
    res.status(200).json(fallbackResponsePayload);
  }
};

const SAFETY_HANDLER_TIMEOUT_MS = 30000;

const safetyHandlerWithTimeout = async (req, res) => {
  const ac = new AbortController();
  req.safetySignal = ac.signal;
  const abortForDisconnectedClient = () => {
    if (!ac.signal.aborted) {
      ac.abort(new Error('Client disconnected'));
    }
  };
  if (typeof req.once === 'function') {
    req.once('aborted', abortForDisconnectedClient);
  }
  const abortForClosedResponse = () => {
    if (res.writableEnded !== true) {
      abortForDisconnectedClient();
    }
  };
  if (typeof res.once === 'function') {
    res.once('close', abortForClosedResponse);
  }
  const timeout = setTimeout(() => {
    if (!res.headersSent) {
      logger.warn({ lat: req.query.lat, lon: req.query.lon, timeoutMs: SAFETY_HANDLER_TIMEOUT_MS }, 'Safety request timed out');
      res.status(504).json({
        error: 'Request timed out. One or more upstream providers did not respond in time.',
        partialData: true,
      });
    }
    if (!ac.signal.aborted) {
      ac.abort(new Error(`Safety request timed out after ${SAFETY_HANDLER_TIMEOUT_MS}ms`));
    }
  }, SAFETY_HANDLER_TIMEOUT_MS);
  try {
    await safetyHandler(req, res);
  } finally {
    clearTimeout(timeout);
    if (typeof req.removeListener === 'function') {
      req.removeListener('aborted', abortForDisconnectedClient);
    }
    if (typeof res.removeListener === 'function') {
      res.removeListener('close', abortForClosedResponse);
    }
  }
};

registerSafetyRoute({ app, safetyHandler: safetyHandlerWithTimeout });
registerEvaluateRoute({ app });
const invokeSafetyHandler = createSafetyInvoker({ safetyHandler: safetyHandlerWithTimeout });
registerPlanComparisonRoutes({ app, invokeSafetyHandler });

registerSearchRoutes({
  app,
  fetchWithTimeout,
  defaultFetchHeaders: DEFAULT_FETCH_HEADERS,
  peaks: POPULAR_PEAKS,
  fetchElevationFt: (lat, lon) => fetchObjectiveElevationFt(lat, lon, { headers: DEFAULT_FETCH_HEADERS }),
  solarCache,
  photoRegions: PHOTO_REGIONS,
});
registerFeatureFlagRoutes(app);
const accountTierService = createAccountTierService({ database });
const aiUsageLimitService = createAIUsageLimitService({ database, settingsStore: appDataStore });
const reportUsageLimitService = createReportUsageLimitService({ database, settingsStore: appDataStore });
const multiDayUsageLimitService = createMultiDayUsageLimitService({ database });
const emailService = createEmailService();
const accountService = registerAccountRoutes({
  app,
  database,
  isProduction: IS_PRODUCTION,
  tierService: accountTierService,
  usageService: aiUsageLimitService,
  reportUsageService: reportUsageLimitService,
  multiDayUsageService: multiDayUsageLimitService,
  emailService,
});
require('./src/routes/chatgpt').registerChatGPTRoutes({
  app, accountService,
  allowedOrigins: [...new Set([
    ...CORS_ALLOWLIST,
    ...(process.env.APP_BASE_URL ? [new URL(process.env.APP_BASE_URL).origin] : []),
    ...(!IS_PRODUCTION ? ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:3001', 'http://127.0.0.1:3001'] : []),
  ])],
});
require('./src/routes/mcp-oauth').registerMcpOAuthRoutes({ app, database, accountService });
registerAccountUsageRoute({
  app,
  accountService,
  describeAccount: createAccountSummary({
    database,
    tierService: accountTierService,
    usageService: aiUsageLimitService,
    reportUsageService: reportUsageLimitService,
    multiDayUsageService: multiDayUsageLimitService,
  }),
});
registerTripForecastRoutes({
  app,
  accountService,
  tierService: accountTierService,
  usageService: multiDayUsageLimitService,
  invokeSafetyHandler,
  isProduction: IS_PRODUCTION,
});
registerItineraryRoutes({
  app,
  accountService,
  tierService: accountTierService,
  usageService: multiDayUsageLimitService,
  invokeSafetyHandler,
  fetchElevationFt: (lat, lon) => fetchObjectiveElevationFt(lat, lon, { headers: DEFAULT_FETCH_HEADERS }),
  isProduction: IS_PRODUCTION,
});
registerSavedItineraryRoutes({ app, database, accountService });
registerSavedReportRoutes({
  app,
  database,
  accountService,
  tierService: accountTierService,
  reportUsageService: reportUsageLimitService,
  emailService,
});
const objectiveWatchScheduler = createObjectiveWatchScheduler({ database });
const objectiveWatchChecker = createObjectiveWatchChecker({
  database,
  invokeSafetyHandler,
  emailService,
  log: logger,
  getCheckIntervalMinutes: objectiveWatchScheduler.getCheckIntervalMinutes,
  askAI,
  isAIFeatureAvailable,
});
registerObjectiveWatchRoutes({
  app,
  database,
  accountService,
  tierService: accountTierService,
  checker: objectiveWatchChecker,
  scheduler: objectiveWatchScheduler,
});
const objectiveWatchCheckController = registerObjectiveWatchCheckRoute({
  app,
  checker: objectiveWatchChecker,
  scheduler: objectiveWatchScheduler,
  log: logger,
});
const ensureAccountAccess = createAccountAccessGuard({
  service: accountService,
  tierService: accountTierService,
  usageService: aiUsageLimitService,
});
const observableCaches = [
  noaaPointsCache,
  elevationCache,
  solarCache,
  noaaForecastCache,
  avalancheForecastCache,
  satelliteTileCache,
];
registerHealthRoutes(app, {
  caches: observableCaches,
  ai: getAIStatus,
  database,
});
registerReportLogsRoute(app, {
  accountService,
  emailService,
  usageService: aiUsageLimitService,
  reportUsageService: reportUsageLimitService,
  caches: observableCaches,
  runDiagnostics: () => runExternalDiagnostics({ fetchWithTimeout }),
  loadModelCatalog: (options) => aiModelCatalog.load(options),
  objectiveWatchScheduler,
  objectiveWatchCheckController,
});
registerRouteAnalysisRoutes({
  app,
  askAI,
  invokeSafetyHandler,
  fetchWithTimeout,
  fetchHeaders: DEFAULT_FETCH_HEADERS,
  ensureAccountAccess,
  fetchElevationFt: (lat, lon) => fetchObjectiveElevationFt(lat, lon, { headers: DEFAULT_FETCH_HEADERS }),
});
registerAiBriefRoute({ app, askAI, askAIVision, fetchWithTimeout, tileCache: satelliteTileCache, ensureAccountAccess });
registerReportChatRoute({ app, ensureAccountAccess });
registerSatelliteTileRoute({ app, fetchWithTimeout, tileCache: satelliteTileCache });
registerSnowVisionRoute({ app, fetchWithTimeout, askAIVision, ensureAccountAccess });
registerPlanParseRoute({ app, askAI, ensureAccountAccess });
registerTripDebriefRoute({ app, askAI, ensureAccountAccess });
registerForecastDiscussionRoute({ app, askAI, ensureAccountAccess });

const startServer = async () => {
  await database.connect();
  await appDataStore.initialize();
  await aiUsageLimitService.initializeSettings();
  await reportUsageLimitService.initializeSettings();
  await initializeFeatureFlags();
  await initializeAISettings();
  // The first reports after a restart use bundled station data while the live catalog and the
  // weather bulletin download, instead of each waiting for a transfer of ten seconds or more.
  seedSnotelStations();
  const server = startBackendServer({ app, port: PORT, onShutdown: () => database.close() });
  void prewarmSnotelStations({ headers: DEFAULT_FETCH_HEADERS });
  if (getFeatureFlags().weatherContextDetails !== false) {
    fetchSupplementalEvidence.prewarm({ fetchOptions: { headers: DEFAULT_FETCH_HEADERS } })
      .catch((error) => logger.warn({ err: error }, 'Weather bulletin prewarm failed'));
  }
  return server;
};

if (require.main === module) {
  startServer().catch(async (error) => {
    logger.fatal({ err: error }, 'Backend startup failed');
    await database.close().catch(() => {});
    process.exit(1);
  });
}

module.exports = {
  app,
  startServer,
  normalizeWindDirection,
  parseStartClock,
  buildPlannedStartIso,
  buildLayeringGearSuggestions,
  buildFireRiskData,
  buildHeatRiskData,
  calculateSafetyScore,
  calculatePleasantnessScore,
  findMatchingAvalancheZone,
  resolveAvalancheCenterLink,
  resolveNwsAlertSourceLink,
  evaluateAvalancheRelevance,
  deriveTerrainCondition,
  deriveTrailStatus,
  deriveOverallDangerLevelFromElevations,
  applyDerivedOverallAvalancheDanger,
  parseAvalancheDetailPayloads,
  pickBestAvalancheDetailCandidate,
  normalizeAvalancheProblemCollection,
  buildUtahForecastJsonUrl,
  extractUtahAvalancheAdvisory,
};
