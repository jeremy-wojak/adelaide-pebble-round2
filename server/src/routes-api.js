const express = require("express");
const path = require("path");
const fs = require("fs");
const {
  getDepartures,
  searchStops,
  getStopRoutes,
  resolveStop,
  matchAlerts,
} = require("./departures");

function createApp({ config, store, realtime, publicDir }) {
  const app = express();
  const resolvedPublicDir = publicDir || path.resolve(__dirname, "..", "public");

  // Permissive CORS for Pebble app settings webview (origin null / data URI / hosted)
  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    if (req.method === "OPTIONS") {
      return res.status(204).end();
    }
    return next();
  });

  app.get("/api/health", (req, res) => {
    const rt = realtime ? realtime.getStatus() : {};
    const ready = Boolean(store && store.db);
    res.status(ready ? 200 : 503).json({
      ok: ready,
      gtfsVersion: store ? store.version : null,
      gtfsSyncedAt: store ? store.syncedAt : null,
      rtAgeSec: rt.rtAgeSec ?? null,
      rtTripsCount: rt.rtTripsCount ?? 0,
      rtError: rt.rtError ?? null,
      alertsCount: rt.alertsCount ?? 0,
    });
  });

  // Optional token check for all other /api/* endpoints
  app.use("/api", (req, res, next) => {
    if (!config.apiToken) return next();
    const queryToken = req.query.token ? String(req.query.token).trim() : "";
    const authHeader = req.headers.authorization || "";
    const bearerToken = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : "";
    if (queryToken === config.apiToken || bearerToken === config.apiToken) {
      return next();
    }
    return res.status(401).json({ error: "Unauthorized" });
  });

  function ensureDb(res) {
    if (!store || !store.db) {
      res.status(503).json({ error: "GTFS database is still syncing, try again shortly." });
      return null;
    }
    return store.db;
  }

  app.get("/api/departures", async (req, res) => {
    const db = ensureDb(res);
    if (!db) return;

    const stop = req.query.stop;
    if (!stop) {
      return res.status(400).json({ error: "Missing required query param: stop" });
    }

    try {
      const result = await getDepartures({
        db,
        realtime,
        stopQuery: stop,
        routes: req.query.routes,
        direction: req.query.direction,
        walkMin: req.query.walkMin,
        sprintMin: req.query.sprintMin,
        limit: req.query.limit,
        lookaheadMin: req.query.lookaheadMin,
      });
      res.setHeader("Cache-Control", "no-store");
      return res.json(result);
    } catch (err) {
      if (err.statusCode === 404) {
        return res.status(404).json({ error: err.message });
      }
      console.error("Error in /api/departures:", err);
      return res.status(500).json({ error: "Internal server error" });
    }
  });

  app.get("/api/stops", (req, res) => {
    const db = ensureDb(res);
    if (!db) return;

    try {
      const stops = searchStops(db, {
        q: req.query.q || "",
        lat: req.query.lat ?? null,
        lon: req.query.lon ?? null,
        limit: req.query.limit || 20,
      });
      return res.json({ stops });
    } catch (err) {
      console.error("Error in /api/stops:", err);
      return res.status(500).json({ error: "Internal server error" });
    }
  });

  app.get("/api/stops/:stopIdOrCode/routes", (req, res) => {
    const db = ensureDb(res);
    if (!db) return;

    try {
      const result = getStopRoutes(db, req.params.stopIdOrCode);
      if (!result) {
        return res.status(404).json({ error: "Stop not found" });
      }
      return res.json(result);
    } catch (err) {
      console.error("Error in /api/stops/:id/routes:", err);
      return res.status(500).json({ error: "Internal server error" });
    }
  });

  app.get("/api/alerts", async (req, res) => {
    const db = ensureDb(res);
    if (!db) return;

    try {
      const rtAlerts = realtime ? await realtime.getServiceAlerts() : null;
      const stopIdentifiers = new Set();
      if (req.query.stop) {
        const resolved = resolveStop(db, req.query.stop);
        if (resolved) {
          stopIdentifiers.add(resolved.stop.stop_id);
          if (resolved.stop.stop_code) stopIdentifiers.add(resolved.stop.stop_code);
          for (const id of resolved.queryStopIds) stopIdentifiers.add(id);
        } else {
          stopIdentifiers.add(String(req.query.stop).trim());
        }
      }
      const routeList = req.query.routes
        ? String(req.query.routes)
            .split(",")
            .map((r) => r.trim().toUpperCase())
            .filter(Boolean)
        : [];
      const routeSet = new Set(routeList);

      const alerts =
        stopIdentifiers.size === 0 && routeSet.size === 0
          ? (rtAlerts?.alerts || [])
          : matchAlerts({ rtAlerts, stopIdentifiers, routeSet });

      return res.json({ alerts });
    } catch (err) {
      console.error("Error in /api/alerts:", err);
      return res.status(500).json({ error: "Internal server error" });
    }
  });

  app.get("/config", (req, res) => {
    const configPath = path.join(resolvedPublicDir, "config.html");
    if (!fs.existsSync(configPath)) {
      return res.status(404).send("Config UI not built yet");
    }
    return res.sendFile(configPath);
  });

  return app;
}

module.exports = { createApp };
