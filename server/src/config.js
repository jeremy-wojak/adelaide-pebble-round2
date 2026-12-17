const path = require("path");

function parsePositiveInt(val, fallback) {
  const n = Number.parseInt(val, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function loadConfig(env = process.env) {
  const dataDir = env.DATA_DIR
    ? path.resolve(env.DATA_DIR)
    : path.resolve(__dirname, "..", "data");

  return {
    port: parsePositiveInt(env.PORT, 3080),
    host: env.HOST || "0.0.0.0",
    dataDir,
    dbPath: path.join(dataDir, "gtfs.sqlite"),
    apiToken: (env.API_TOKEN || "").trim(),
    gtfsVersionUrl:
      env.GTFS_VERSION_URL ||
      "https://gtfs.adelaidemetro.com.au/v1/static/latest/version.txt",
    gtfsZipUrl:
      env.GTFS_ZIP_URL ||
      "https://gtfs.adelaidemetro.com.au/v1/static/latest/google_transit.zip",
    gtfsRtTripUpdatesUrl:
      env.GTFS_RT_TRIP_UPDATES_URL ||
      "https://gtfs.adelaidemetro.com.au/v1/realtime/trip_updates",
    gtfsRtAlertsUrl:
      env.GTFS_RT_ALERTS_URL ||
      "https://gtfs.adelaidemetro.com.au/v1/realtime/service_alerts",
    gtfsCheckIntervalMs: parsePositiveInt(env.GTFS_CHECK_INTERVAL_MS, 21600000),
    rtTripTtlMs: parsePositiveInt(env.RT_TRIP_TTL_MS, 60000),
    rtAlertTtlMs: parsePositiveInt(env.RT_ALERT_TTL_MS, 300000),
    userAgent: env.USER_AGENT || "adelaide-pebble-round2-proxy/1.0",
  };
}

module.exports = { loadConfig };
