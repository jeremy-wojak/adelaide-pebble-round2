const {
  getAdelaideParts,
  addDaysYYYYMMDD,
  serviceDateTimeToEpochSec,
} = require("./time");

const VALID_WEEKDAYS = new Set([
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
]);

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function resolveStop(db, stopQuery) {
  const q = String(stopQuery || "").trim();
  if (!q) return null;

  let stop = db.prepare("SELECT * FROM stops WHERE stop_id = ? LIMIT 1").get(q);
  if (!stop) {
    stop = db
      .prepare(
        "SELECT * FROM stops WHERE stop_code = ? ORDER BY location_type ASC LIMIT 1"
      )
      .get(q);
  }
  if (!stop) return null;

  let childStopIds = [stop.stop_id];
  if (Number(stop.location_type) === 1) {
    const children = db
      .prepare("SELECT stop_id FROM stops WHERE parent_station = ?")
      .all(stop.stop_id);
    if (children.length > 0) {
      childStopIds = children.map((c) => c.stop_id);
    }
  }

  return {
    stop,
    queryStopIds: childStopIds,
  };
}

function getActiveServiceIds(db, yyyymmdd, weekday) {
  if (!VALID_WEEKDAYS.has(weekday)) {
    throw new Error(`Invalid weekday: ${weekday}`);
  }
  const active = new Set();

  const calRows = db
    .prepare(
      `SELECT service_id FROM calendar WHERE start_date <= ? AND end_date >= ? AND ${weekday} = 1`
    )
    .all(yyyymmdd, yyyymmdd);
  for (const r of calRows) {
    active.add(r.service_id);
  }

  const exRows = db
    .prepare("SELECT service_id, exception_type FROM calendar_dates WHERE date = ?")
    .all(yyyymmdd);
  for (const r of exRows) {
    if (Number(r.exception_type) === 1) {
      active.add(r.service_id);
    } else if (Number(r.exception_type) === 2) {
      active.delete(r.service_id);
    }
  }

  return active;
}

function normalizeRoutesFilter(routes) {
  if (!routes) return [];
  const raw = Array.isArray(routes) ? routes : String(routes).split(",");
  return raw
    .map((r) => String(r).trim().toUpperCase())
    .filter(Boolean);
}

function getStopRoutes(db, stopQuery) {
  const resolved = resolveStop(db, stopQuery);
  if (!resolved) return null;

  const placeholders = resolved.queryStopIds.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT sr.route_id, r.route_short_name, r.route_long_name, r.route_type,
              sr.direction_id, sr.sample_headsign
       FROM stop_routes sr
       LEFT JOIN routes r ON r.route_id = sr.route_id
       WHERE sr.stop_id IN (${placeholders})
       ORDER BY COALESCE(r.route_short_name, sr.route_id) ASC, sr.direction_id ASC`
    )
    .all(...resolved.queryStopIds);

  return {
    stop: {
      stopId: resolved.stop.stop_id,
      stopCode: resolved.stop.stop_code || resolved.stop.stop_id,
      name: resolved.stop.stop_name,
      desc: resolved.stop.stop_desc,
      lat: resolved.stop.stop_lat,
      lon: resolved.stop.stop_lon,
    },
    routes: rows.map((r) => ({
      routeId: r.route_id,
      shortName: r.route_short_name || r.route_id,
      longName: r.route_long_name || "",
      routeType: Number(r.route_type ?? 3),
      directionId: Number(r.direction_id ?? 0),
      headsign: r.sample_headsign || "",
    })),
  };
}

function searchStops(db, { q = "", lat = null, lon = null, limit = 20 } = {}) {
  const trimmed = String(q || "").trim();
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 20));
  const hasCoords =
    lat !== null &&
    lon !== null &&
    Number.isFinite(Number(lat)) &&
    Number.isFinite(Number(lon));

  let rows = [];
  if (trimmed) {
    const like = `%${trimmed}%`;
    const prefix = `${trimmed}%`;
    rows = db
      .prepare(
        `SELECT s.stop_id, s.stop_code, s.stop_name, s.stop_desc, s.stop_lat, s.stop_lon, s.location_type
         FROM stops s
         WHERE s.stop_code = ?
            OR s.stop_id = ?
            OR s.stop_name LIKE ?
            OR s.stop_desc LIKE ?
            OR s.stop_code LIKE ?
         ORDER BY
           CASE
             WHEN s.stop_code = ? OR s.stop_id = ? THEN 0
             WHEN s.stop_name LIKE ? THEN 1
             ELSE 2
           END,
           s.location_type ASC,
           s.stop_name ASC
         LIMIT ?`
      )
      .all(trimmed, trimmed, like, like, prefix, trimmed, trimmed, prefix, safeLimit * 2);
  } else if (hasCoords) {
    const numLat = Number(lat);
    const numLon = Number(lon);
    // Bounding box approx +/- 0.03 deg (~3km)
    rows = db
      .prepare(
        `SELECT s.stop_id, s.stop_code, s.stop_name, s.stop_desc, s.stop_lat, s.stop_lon, s.location_type
         FROM stops s
         WHERE s.stop_lat BETWEEN ? AND ?
           AND s.stop_lon BETWEEN ? AND ?
           AND s.location_type = 0
         LIMIT 200`
      )
      .all(numLat - 0.03, numLat + 0.03, numLon - 0.03, numLon + 0.03);
  } else {
    rows = db
      .prepare(
        `SELECT s.stop_id, s.stop_code, s.stop_name, s.stop_desc, s.stop_lat, s.stop_lon, s.location_type
         FROM stops s
         WHERE s.stop_code != ''
         ORDER BY s.stop_name ASC
         LIMIT ?`
      )
      .all(safeLimit);
  }

  let mapped = rows.map((s) => {
    const distM =
      hasCoords && s.stop_lat !== null && s.stop_lon !== null
        ? Math.round(haversineMeters(Number(lat), Number(lon), s.stop_lat, s.stop_lon))
        : null;

    const routeRows = db
      .prepare(
        `SELECT DISTINCT COALESCE(r.route_short_name, sr.route_id) AS route
         FROM stop_routes sr
         LEFT JOIN routes r ON r.route_id = sr.route_id
         WHERE sr.stop_id = ?
         ORDER BY route ASC
         LIMIT 12`
      )
      .all(s.stop_id);

    return {
      stopId: s.stop_id,
      stopCode: s.stop_code || s.stop_id,
      name: s.stop_name,
      desc: s.stop_desc,
      lat: s.stop_lat,
      lon: s.stop_lon,
      locationType: Number(s.location_type || 0),
      distanceM: distM,
      routes: routeRows.map((r) => r.route),
    };
  });

  if (hasCoords && !trimmed) {
    mapped.sort((a, b) => (a.distanceM ?? 1e9) - (b.distanceM ?? 1e9));
  }

  return mapped.slice(0, safeLimit);
}

function matchAlerts({ rtAlerts, stopIdentifiers, routeSet }) {
  if (!rtAlerts || !Array.isArray(rtAlerts.alerts)) return [];
  const matched = [];
  const seenIds = new Set();

  for (const alert of rtAlerts.alerts) {
    const stopHit = alert.stops.some((s) => stopIdentifiers.has(s));
    const routeHit = alert.routes.some((r) => routeSet.has(r));
    if (stopHit || routeHit) {
      const key = alert.id || alert.header;
      if (seenIds.has(key)) continue;
      seenIds.add(key);
      matched.push({
        header: alert.header,
        description: alert.description,
        routes: alert.routes,
        stops: alert.stops,
      });
    }
  }
  return matched;
}

async function getDepartures({
  db,
  realtime,
  stopQuery,
  routes = [],
  direction = null,
  walkMin = 0,
  sprintMin = 0,
  limit = 5,
  lookaheadMin = 180,
  nowEpochSec = Math.floor(Date.now() / 1000),
}) {
  const resolved = resolveStop(db, stopQuery);
  if (!resolved) {
    const err = new Error(`Stop not found: ${stopQuery}`);
    err.statusCode = 404;
    throw err;
  }

  const routeFilters = normalizeRoutesFilter(routes);
  const safeWalkMin = Math.max(0, Math.min(120, Number(walkMin) || 0));
  const safeSprintMin = Math.max(0, Math.min(30, Number(sprintMin) || 0));
  const safeLimit = Math.max(1, Math.min(20, Number(limit) || 5));
  const safeLookaheadMin = Math.max(15, Math.min(720, Number(lookaheadMin) || 180));
  const hasDirection =
    direction !== null && direction !== undefined && String(direction).trim() !== "";
  const dirInt = hasDirection ? Number.parseInt(direction, 10) : null;

  const [rtTrips, rtAlerts] = await Promise.all([
    realtime ? realtime.getTripUpdates() : Promise.resolve(null),
    realtime ? realtime.getServiceAlerts() : Promise.resolve(null),
  ]);

  const todayParts = getAdelaideParts(nowEpochSec);
  const todayStr = todayParts.yyyymmdd;
  const localSecs =
    todayParts.hours * 3600 + todayParts.minutes * 60 + todayParts.seconds;
  const lookaheadSecs = safeLookaheadMin * 60;

  const serviceDays = [];
  // Yesterday (captures post-midnight GTFS 24:xx:xx trips when Adelaide hour is 00..05)
  if (todayParts.hours < 6) {
    const yestStr = addDaysYYYYMMDD(todayStr, -1);
    const yestMidEpoch = serviceDateTimeToEpochSec(yestStr, 12 * 3600);
    const yestWeekday = getAdelaideParts(yestMidEpoch).weekday;
    serviceDays.push({
      serviceDate: yestStr,
      weekday: yestWeekday,
      minDepSecs: 24 * 3600 + localSecs - 3600,
      maxDepSecs: 24 * 3600 + localSecs + lookaheadSecs + 1800,
    });
  }

  // Today
  serviceDays.push({
    serviceDate: todayStr,
    weekday: todayParts.weekday,
    minDepSecs: Math.max(0, localSecs - 3600),
    maxDepSecs: localSecs + lookaheadSecs + 1800,
  });

  // Tomorrow (captures early morning trips when querying late at night)
  if (localSecs + lookaheadSecs >= 86400) {
    const tomStr = addDaysYYYYMMDD(todayStr, 1);
    const tomMidEpoch = serviceDateTimeToEpochSec(tomStr, 12 * 3600);
    const tomWeekday = getAdelaideParts(tomMidEpoch).weekday;
    serviceDays.push({
      serviceDate: tomStr,
      weekday: tomWeekday,
      minDepSecs: 0,
      maxDepSecs: localSecs + lookaheadSecs - 86400 + 1800,
    });
  }

  const stopPlaceholders = resolved.queryStopIds.map(() => "?").join(",");
  let extraSql = "";
  const extraParams = [];

  if (routeFilters.length > 0) {
    const rPlaceholders = routeFilters.map(() => "?").join(",");
    extraSql += ` AND (UPPER(t.route_id) IN (${rPlaceholders}) OR UPPER(COALESCE(r.route_short_name, '')) IN (${rPlaceholders}))`;
    extraParams.push(...routeFilters, ...routeFilters);
  }
  if (hasDirection && Number.isFinite(dirInt)) {
    extraSql += " AND t.direction_id = ?";
    extraParams.push(dirInt);
  }

  const query = `
    SELECT st.trip_id, st.stop_id, st.stop_sequence, st.departure_secs,
           t.route_id, t.service_id, t.direction_id, t.trip_headsign,
           r.route_short_name, r.route_type, r.route_color
    FROM stop_times st
    JOIN trips t ON t.trip_id = st.trip_id
    LEFT JOIN routes r ON r.route_id = t.route_id
    WHERE st.stop_id IN (${stopPlaceholders})
      AND st.is_last_stop = 0
      AND st.pickup_type != 1
      AND st.departure_secs BETWEEN ? AND ?
      ${extraSql}
  `;
  const stmt = db.prepare(query);

  const candidates = [];
  const seenTripDayStop = new Set();
  const minEffectiveEpoch = nowEpochSec - 30;
  const minLeaveInSec = -(safeSprintMin * 60);
  const maxEffectiveEpoch = nowEpochSec + lookaheadSecs;

  for (const dayCfg of serviceDays) {
    const activeServices = getActiveServiceIds(
      db,
      dayCfg.serviceDate,
      dayCfg.weekday
    );
    if (activeServices.size === 0) continue;

    const rows = stmt.all(
      ...resolved.queryStopIds,
      dayCfg.minDepSecs,
      dayCfg.maxDepSecs,
      ...extraParams
    );

    for (const row of rows) {
      if (!activeServices.has(row.service_id)) continue;

      const dedupKey = `${row.trip_id}::${dayCfg.serviceDate}::${row.stop_id}`;
      if (seenTripDayStop.has(dedupKey)) continue;
      seenTripDayStop.add(dedupKey);

      const scheduledEpoch = serviceDateTimeToEpochSec(
        dayCfg.serviceDate,
        row.departure_secs
      );

      let matchedTu = null;
      if (rtTrips && rtTrips.byTripId) {
        const list = rtTrips.byTripId.get(row.trip_id);
        if (list && list.length > 0) {
          matchedTu =
            list.find((tu) => tu.startDate === dayCfg.serviceDate) ||
            list.find((tu) => !tu.startDate) ||
            null;
        }
      }

      const stu = matchedTu
        ? matchedTu.stopUpdatesByStopId.get(row.stop_id) ||
          matchedTu.stopUpdatesBySeq.get(Number(row.stop_sequence)) ||
          null
        : null;

      const isCanceled = Boolean(
        (matchedTu && matchedTu.isCanceled) || (stu && stu.isSkipped)
      );

      let effectiveEpoch = scheduledEpoch;
      let delaySec = 0;
      let isLive = false;

      if (stu && stu.predictedEpoch) {
        effectiveEpoch = stu.predictedEpoch;
        delaySec = effectiveEpoch - scheduledEpoch;
        isLive = true;
      } else if (stu && stu.explicitDelay !== null && stu.explicitDelay !== undefined) {
        effectiveEpoch = scheduledEpoch + stu.explicitDelay;
        delaySec = stu.explicitDelay;
        isLive = true;
      }

      const leaveInSec = effectiveEpoch - nowEpochSec - safeWalkMin * 60;
      if (
        effectiveEpoch < minEffectiveEpoch ||
        leaveInSec < minLeaveInSec ||
        effectiveEpoch > maxEffectiveEpoch
      ) {
        continue;
      }

      candidates.push({
        tripId: row.trip_id,
        route: row.route_short_name || row.route_id,
        routeId: row.route_id,
        routeType: Number(row.route_type ?? 3),
        headsign: row.trip_headsign || "",
        directionId: Number(row.direction_id ?? 0),
        scheduledEpoch,
        effectiveEpoch,
        delaySec,
        leaveInMin: Math.floor(leaveInSec / 60),
        isLive,
        isCanceled,
      });
    }
  }

  candidates.sort((a, b) => a.effectiveEpoch - b.effectiveEpoch);
  const departures = candidates.slice(0, safeLimit);

  // Determine relevant routes & stop IDs for active service alerts
  const alertRouteSet = new Set(routeFilters);
  if (alertRouteSet.size === 0) {
    for (const d of departures) {
      alertRouteSet.add(String(d.route).toUpperCase());
      alertRouteSet.add(String(d.routeId).toUpperCase());
    }
    if (alertRouteSet.size === 0) {
      const stopRouteRows = db
        .prepare(
          `SELECT route_id FROM stop_routes WHERE stop_id IN (${stopPlaceholders})`
        )
        .all(...resolved.queryStopIds);
      for (const sr of stopRouteRows) {
        alertRouteSet.add(String(sr.route_id).toUpperCase());
      }
    }
  }

  const stopIdSet = new Set([
    resolved.stop.stop_id,
    resolved.stop.stop_code,
    ...resolved.queryStopIds,
  ].filter(Boolean));

  const alerts = matchAlerts({
    rtAlerts,
    stopIdentifiers: stopIdSet,
    routeSet: alertRouteSet,
  });

  return {
    stop: {
      stopId: resolved.stop.stop_id,
      stopCode: resolved.stop.stop_code || resolved.stop.stop_id,
      name: resolved.stop.stop_name,
      desc: resolved.stop.stop_desc,
      lat: resolved.stop.stop_lat,
      lon: resolved.stop.stop_lon,
    },
    nowEpoch: nowEpochSec,
    walkMin: safeWalkMin,
    sprintMin: safeSprintMin,
    rtUpdatedAt: rtTrips ? rtTrips.fetchedAt : null,
    alerts,
    departures,
  };
}

module.exports = {
  resolveStop,
  getActiveServiceIds,
  getStopRoutes,
  searchStops,
  getDepartures,
  matchAlerts,
  haversineMeters,
};
