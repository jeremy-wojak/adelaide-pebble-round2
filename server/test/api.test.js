const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const AdmZip = require("adm-zip");

const { buildDatabaseFromZip } = require("../src/gtfs-sync");
const { createApp } = require("../src/routes-api");

function createMiniZip() {
  const zip = new AdmZip();
  zip.addFile(
    "stops.txt",
    Buffer.from(
      "stop_id,stop_code,stop_name,stop_desc,stop_lat,stop_lon,location_type,parent_station\n3343,13231,Stop 2 North Tce - North West side,35 North Tce,-34.9186,138.6168,0,\n"
    )
  );
  zip.addFile(
    "routes.txt",
    Buffer.from("route_id,agency_id,route_short_name,route_long_name,route_type,route_color\n178,5,178,Paradise to City,3,243E8C\n")
  );
  zip.addFile(
    "calendar.txt",
    Buffer.from("service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nALL,1,1,1,1,1,1,1,20200101,20301231\n")
  );
  zip.addFile("calendar_dates.txt", Buffer.from("service_id,date,exception_type\n"));
  zip.addFile(
    "trips.txt",
    Buffer.from("trip_id,route_id,service_id,direction_id,trip_headsign\nT1,178,ALL,1,Paradise\n")
  );
  zip.addFile(
    "stop_times.txt",
    Buffer.from("trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type\nT1,12:00:00,12:00:00,3343,1,0\nT1,12:15:00,12:15:00,9999,2,0\n")
  );
  return zip.toBuffer();
}

test("Express API routes enforce CORS, optional API_TOKEN auth, and handle stop/health/404 responses", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "am-api-"));
  const dbPath = path.join(tmpDir, "gtfs.sqlite");
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  buildDatabaseFromZip(createMiniZip(), dbPath, "1730");
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
  t.after(() => db.close());

  const store = { db, version: "1730", syncedAt: "2026-12-16T00:00:00Z" };
  const realtime = {
    async getTripUpdates() {
      return { byTripId: new Map(), fetchedAt: 1797461700, entityCount: 0 };
    },
    async getServiceAlerts() {
      return { alerts: [], fetchedAt: 1797461700 };
    },
    getStatus() {
      return { rtAgeSec: 5, rtTripsCount: 0, alertsCount: 0 };
    },
  };

  const app = createApp({
    config: { apiToken: "secret123" },
    store,
    realtime,
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => server.close());
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  // /api/health is public even with API_TOKEN set and includes CORS header
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get("access-control-allow-origin"), "*");
  const healthJson = await healthRes.json();
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.gtfsVersion, "1730");

  // /api/stops requires token
  const unauthRes = await fetch(`${baseUrl}/api/stops?q=North`);
  assert.equal(unauthRes.status, 401);

  // Token via query string works
  const authRes = await fetch(`${baseUrl}/api/stops?q=13231&token=secret123`);
  assert.equal(authRes.status, 200);
  const stopsJson = await authRes.json();
  assert.equal(stopsJson.stops.length, 1);
  assert.equal(stopsJson.stops[0].stopCode, "13231");

  // Token via Bearer header works for routes
  const routesRes = await fetch(`${baseUrl}/api/stops/13231/routes`, {
    headers: { Authorization: "Bearer secret123" },
  });
  assert.equal(routesRes.status, 200);
  const routesJson = await routesRes.json();
  assert.equal(routesJson.routes[0].shortName, "178");

  // Unknown stop returns 404
  const missingRes = await fetch(`${baseUrl}/api/departures?stop=999999&token=secret123`);
  assert.equal(missingRes.status, 404);
});
