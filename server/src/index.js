const { loadConfig } = require("./config");
const { GtfsStore } = require("./gtfs-sync");
const { RealtimeManager } = require("./realtime");
const { createApp } = require("./routes-api");

async function main() {
  const config = loadConfig();
  const store = new GtfsStore(config);
  const realtime = new RealtimeManager(config);

  const hadExisting = store.openExistingIfPresent();
  if (hadExisting) {
    console.log(
      `Loaded existing GTFS SQLite (version=${store.version}, syncedAt=${store.syncedAt})`
    );
  } else {
    console.log("No local GTFS SQLite found; syncing Adelaide Metro static GTFS...");
    try {
      const res = await store.syncIfNeeded({ force: true });
      console.log(`Initial GTFS sync complete (version=${res.version})`);
    } catch (err) {
      console.error("Initial GTFS sync failed:", err.message);
    }
  }

  // Background check if already loaded, and periodic 6h checks
  if (hadExisting) {
    store
      .syncIfNeeded()
      .then((res) => {
        if (res.updated) {
          console.log(`Updated GTFS SQLite to version ${res.version}`);
        }
      })
      .catch((err) => console.error("Background GTFS check failed:", err.message));
  }

  const syncTimer = setInterval(() => {
    store
      .syncIfNeeded()
      .then((res) => {
        if (res.updated) {
          console.log(`Updated GTFS SQLite to version ${res.version}`);
        }
      })
      .catch((err) => console.error("Periodic GTFS sync failed:", err.message));
  }, config.gtfsCheckIntervalMs);
  syncTimer.unref();

  // Warm realtime feeds asynchronously
  Promise.allSettled([realtime.getTripUpdates(), realtime.getServiceAlerts()]).catch(
    () => {}
  );

  const app = createApp({ config, store, realtime });
  const server = app.listen(config.port, config.host, () => {
    console.log(
      `Adelaide Metro Pebble Proxy listening on http://${config.host}:${config.port}`
    );
  });

  function shutdown() {
    clearInterval(syncTimer);
    server.close(() => {
      store.close();
      process.exit(0);
    });
  }

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("Fatal startup error:", err);
  process.exit(1);
});
