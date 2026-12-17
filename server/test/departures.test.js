const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const AdmZip = require("adm-zip");
const { transit_realtime } = require("gtfs-realtime-bindings");

const { buildDatabaseFromZip } = require("../src/gtfs-sync");
const {
  decodeTripUpdatesBuffer,
  decodeServiceAlertsBuffer,
} = require("../src/realtime");
const { getDepartures, searchStops, getStopRoutes } = require("../src/departures");
const { serviceDateTimeToEpochSec } = require("../src/time");

function buildSampleGtfsZip() {
  const zip = new AdmZip();
  zip.addFile(
    "stops.txt",
    Buffer.from(
      [
        "stop_id,stop_code,stop_name,stop_desc,stop_lat,stop_lon,location_type,parent_station",
        "6665,16490,Adelaide Railway Station,125 North Tce Adelaide,-34.921,138.597,0,",
        "101593,18683,St Clair Railway Station,40 Cheltenham Pde St Clair,-34.8705,138.5293,0,50048",
        "101594,18684,St Clair Railway Station,39 Cheltenham Pde St Clair,-34.8706,138.5294,0,50048",
        "50048,,St Clair Railway Station,,-34.8705,138.5293,1,",
        "3343,13231,Stop 2 North Tce - North West side,35 North Tce Hackney,-34.9186,138.6168,0,",
        "3326,13214,Stop 2 North Tce - South East side,40 North Tce Kent Town,-34.9179,138.6185,0,",
      ].join("\n")
    )
  );
  zip.addFile(
    "routes.txt",
    Buffer.from(
      [
        "route_id,agency_id,route_short_name,route_long_name,route_type,route_color",
        "OUTHA,2,OUTHA,Outer Harbor to City,2,007DC3",
        "GRNG,2,GRNG,Grange to City,2,007DC3",
        "PTDOCK,2,PTDOCK,Port Dock to City,2,007DC3",
        "178,5,178,Paradise to City,3,243E8C",
      ].join("\n")
    )
  );
  zip.addFile(
    "calendar.txt",
    Buffer.from(
      [
        "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date",
        "WKDAY,1,1,1,1,1,0,0,20261201,20261231",
      ].join("\n")
    )
  );
  zip.addFile(
    "calendar_dates.txt",
    Buffer.from(
      [
        "service_id,date,exception_type",
        "WKDAY,20261225,2",
      ].join("\n")
    )
  );
  zip.addFile(
    "trips.txt",
    Buffer.from(
      [
        "trip_id,route_id,service_id,direction_id,trip_headsign",
        "T_OUT_1,OUTHA,WKDAY,1,Outer Harbor",
        "T_IN_TERM,OUTHA,WKDAY,0,City",
        "T_GRNG_1,GRNG,WKDAY,1,Grange",
        "T_STCLAIR_CITY,PTDOCK,WKDAY,0,City",
        "T_STCLAIR_LATE,OUTHA,WKDAY,0,City",
        "T_178_OUT,178,WKDAY,1,Paradise",
        "T_NIGHT_178,178,WKDAY,1,Paradise",
      ].join("\n")
    )
  );
  zip.addFile(
    "stop_times.txt",
    Buffer.from(
      [
        "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type",
        // T_OUT_1 departs Adelaide Station 6665 -> St Clair 101594
        "T_OUT_1,08:20:00,08:20:00,6665,1,0",
        "T_OUT_1,08:35:00,08:35:00,101594,2,0",
        // T_IN_TERM arrives at Adelaide Station 6665 as LAST STOP (should be excluded!)
        "T_IN_TERM,08:10:00,08:10:00,101593,1,0",
        "T_IN_TERM,08:25:00,08:25:00,6665,2,0",
        // T_GRNG_1 departs Adelaide Station 6665
        "T_GRNG_1,08:30:00,08:30:00,6665,1,0",
        "T_GRNG_1,08:45:00,08:45:00,101594,2,0",
        // T_STCLAIR_CITY departs St Clair 101593 -> Adelaide 6665 (canceled in RT)
        "T_STCLAIR_CITY,17:10:00,17:10:00,101593,1,0",
        "T_STCLAIR_CITY,17:25:00,17:25:00,6665,2,0",
        // T_STCLAIR_LATE departs St Clair 101593 at 17:15 -> delayed +4m in RT
        "T_STCLAIR_LATE,17:15:00,17:15:00,101593,1,0",
        "T_STCLAIR_LATE,17:30:00,17:30:00,6665,2,0",
        // T_178_OUT departs Stop 2 NW 3343
        "T_178_OUT,19:00:00,19:00:00,3343,1,0",
        "T_178_OUT,19:20:00,19:20:00,3326,2,0",
        // Post-midnight trip 24:30:00 from Stop 2 NW 3343
        "T_NIGHT_178,24:30:00,24:30:00,3343,1,0",
        "T_NIGHT_178,24:50:00,24:50:00,3326,2,0",
      ].join("\n")
    )
  );
  return zip.toBuffer();
}

test("departures merges GTFS static, GTFS-RT delays/999-seq/cancellations, terminal exclusion, walk-time, and alerts", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "am-test-"));
  const dbPath = path.join(tmpDir, "gtfs.sqlite");
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  buildDatabaseFromZip(buildSampleGtfsZip(), dbPath, "1730");
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
  t.after(() => db.close());

  // Build GTFS-RT trip_updates buffer:
  // 1) T_OUT_1 delayed by +180s using arrival.time & stop_sequence: 999 quirk
  // 2) T_STCLAIR_CITY marked CANCELED
  // 3) T_STCLAIR_LATE delayed by +240s at stop 101593
  const tOut1Sched = serviceDateTimeToEpochSec("20261217", 8 * 3600 + 20 * 60);
  const tStClairLateSched = serviceDateTimeToEpochSec("20261217", 17 * 3600 + 15 * 60);

  const feedMsg = transit_realtime.FeedMessage.create({
    header: {
      gtfsRealtimeVersion: "1.0",
      timestamp: serviceDateTimeToEpochSec("20261217", 8 * 3600),
    },
    entity: [
      {
        id: "E1",
        tripUpdate: {
          trip: { tripId: "T_OUT_1", startDate: "20261217", routeId: "OUTHA" },
          stopTimeUpdate: [
            {
              stopSequence: 999,
              stopId: "6665",
              arrival: { time: tOut1Sched + 180 },
            },
          ],
        },
      },
      {
        id: "E2",
        tripUpdate: {
          trip: {
            tripId: "T_STCLAIR_CITY",
            startDate: "20261217",
            routeId: "PTDOCK",
            scheduleRelationship: 3, // CANCELED
          },
        },
      },
      {
        id: "E3",
        tripUpdate: {
          trip: { tripId: "T_STCLAIR_LATE", startDate: "20261217", routeId: "OUTHA" },
          stopTimeUpdate: [
            {
              stopSequence: 1,
              stopId: "101593",
              arrival: { time: tStClairLateSched + 240 },
            },
          ],
        },
      },
    ],
  });
  const rtTrips = decodeTripUpdatesBuffer(
    transit_realtime.FeedMessage.encode(feedMsg).finish()
  );

  // Build GTFS-RT alerts with header.timestamp shifted +10.5h (Adelaide quirk) and HTML body
  const alertMsg = transit_realtime.FeedMessage.create({
    header: {
      gtfsRealtimeVersion: "1.0",
      timestamp: serviceDateTimeToEpochSec("20261217", 8 * 3600) + 37800,
    },
    entity: [
      {
        id: "A1",
        alert: {
          activePeriod: [{ start: 1700000000 }],
          informedEntity: [{ routeId: "OUTHA" }],
          headerText: { translation: [{ text: "Outer Harbor Line busier than usual", language: "en" }] },
          descriptionText: {
            translation: [{ text: "<p>Allow&nbsp;extra&amp;time.</p>", language: "en" }],
          },
        },
      },
    ],
  });
  const rtAlerts = decodeServiceAlertsBuffer(
    transit_realtime.FeedMessage.encode(alertMsg).finish(),
    serviceDateTimeToEpochSec("20261217", 8 * 3600)
  );

  const mockRealtime = {
    async getTripUpdates() {
      return rtTrips;
    },
    async getServiceAlerts() {
      return rtAlerts;
    },
  };

  // Query Adelaide Railway Station by stop_code 16490 at 08:05
  // T_IN_TERM (arriving 08:25 as terminal stop) MUST be excluded!
  // T_OUT_1 (08:20 + 3m = 08:23) with walkMin=15 -> leaveInMin = 3
  // T_GRNG_1 (08:30 scheduled) with walkMin=15 -> leaveInMin = 10
  const morningNow = serviceDateTimeToEpochSec("20261217", 8 * 3600 + 5 * 60);
  const res1 = await getDepartures({
    db,
    realtime: mockRealtime,
    stopQuery: "16490",
    routes: "OUTHA,PTDOCK,GRNG,OSBORN",
    walkMin: 15,
    sprintMin: 2,
    nowEpochSec: morningNow,
  });

  assert.equal(res1.stop.stopId, "6665");
  assert.equal(res1.stop.stopCode, "16490");
  assert.equal(res1.departures.length, 2);
  assert.equal(res1.departures[0].tripId, "T_OUT_1");
  assert.equal(res1.departures[0].delaySec, 180);
  assert.equal(res1.departures[0].isLive, true);
  assert.equal(res1.departures[0].leaveInMin, 3);
  assert.equal(res1.departures[1].tripId, "T_GRNG_1");
  assert.equal(res1.departures[1].isLive, false);
  assert.equal(res1.departures[1].leaveInMin, 10);

  // Alert should be included and HTML stripped
  assert.equal(res1.alerts.length, 1);
  assert.equal(res1.alerts[0].header, "Outer Harbor Line busier than usual");
  assert.equal(res1.alerts[0].description, "Allow extra&time.");

  // Check sprint margin filtering: at 08:09 (14m before 08:23), leaveInMin is -1m (within sprintMin=2)
  const resSprint = await getDepartures({
    db,
    realtime: mockRealtime,
    stopQuery: "16490",
    routes: "OUTHA",
    walkMin: 15,
    sprintMin: 2,
    nowEpochSec: serviceDateTimeToEpochSec("20261217", 8 * 3600 + 9 * 60),
  });
  assert.equal(resSprint.departures.length, 1);
  assert.equal(resSprint.departures[0].leaveInMin, -1);

  // Check St Clair Station 18683 (towards City) at 17:06 with walkMin=7
  // T_STCLAIR_CITY at 17:10 has leaveIn = -3 (< -sprint 2) -> filtered; test with sprint=5 to see isCanceled=true
  const resStClair = await getDepartures({
    db,
    realtime: mockRealtime,
    stopQuery: "18683",
    walkMin: 7,
    sprintMin: 5,
    nowEpochSec: serviceDateTimeToEpochSec("20261217", 17 * 3600 + 6 * 60),
  });
  assert.equal(resStClair.departures.length, 2);
  assert.equal(resStClair.departures[0].tripId, "T_STCLAIR_CITY");
  assert.equal(resStClair.departures[0].isCanceled, true);
  assert.equal(resStClair.departures[1].tripId, "T_STCLAIR_LATE");
  assert.equal(resStClair.departures[1].delaySec, 240);
  assert.equal(resStClair.departures[1].leaveInMin, 6); // (17:19 - 17:06) - 7 = 6

  // Check post-midnight trip 24:30:00 (Thu 2026-12-17 service date -> Fri 2026-12-18 00:30 AM)
  const postMidnightNow = serviceDateTimeToEpochSec("20261218", 0 * 3600 + 10 * 60);
  const resNight = await getDepartures({
    db,
    realtime: mockRealtime,
    stopQuery: "13231",
    routes: "178",
    walkMin: 4,
    nowEpochSec: postMidnightNow,
  });
  assert.equal(resNight.departures.length, 1);
  assert.equal(resNight.departures[0].tripId, "T_NIGHT_178");
  assert.equal(resNight.departures[0].leaveInMin, 16);

  // Verify calendar_dates exception_type=2 removes WKDAY on 2026-12-25
  const xmasMorning = serviceDateTimeToEpochSec("20261225", 8 * 3600);
  const resXmas = await getDepartures({
    db,
    realtime: mockRealtime,
    stopQuery: "16490",
    nowEpochSec: xmasMorning,
  });
  assert.equal(resXmas.departures.length, 0);

  // Verify stop search and stop routes helper
  const foundStops = searchStops(db, { q: "Stop 2 North Tce" });
  assert.equal(foundStops.length, 2);
  const stRoutes = getStopRoutes(db, "18683");
  assert.ok(stRoutes.routes.some((r) => r.routeId === "PTDOCK"));
});
