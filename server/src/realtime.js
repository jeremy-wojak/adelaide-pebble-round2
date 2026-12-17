const { transit_realtime } = require("gtfs-realtime-bindings");

const TRIP_SR_CANCELED =
  transit_realtime.TripDescriptor?.ScheduleRelationship?.CANCELED ?? 3;
const STOP_SR_SKIPPED =
  transit_realtime.TripUpdate?.StopTimeUpdate?.ScheduleRelationship?.SKIPPED ?? 1;

function decodeHtmlEntities(str) {
  return str
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function stripHtml(str) {
  if (!str) return "";
  return decodeHtmlEntities(String(str).replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function pickTranslation(translatedString) {
  if (!translatedString || !Array.isArray(translatedString.translation)) {
    return "";
  }
  const en = translatedString.translation.find(
    (t) => !t.language || t.language.toLowerCase().startsWith("en")
  );
  const chosen = en || translatedString.translation[0];
  return chosen && chosen.text ? String(chosen.text) : "";
}

function decodeTripUpdatesBuffer(buffer) {
  const feed = transit_realtime.FeedMessage.decode(new Uint8Array(buffer));
  const byTripId = new Map();

  for (const entity of feed.entity || []) {
    const tu = entity.tripUpdate;
    if (!tu || !tu.trip || !tu.trip.tripId) continue;

    const tripId = String(tu.trip.tripId).trim();
    const startDate = tu.trip.startDate ? String(tu.trip.startDate).trim() : "";
    const scheduleRelationship = Number(tu.trip.scheduleRelationship || 0);
    const routeId = tu.trip.routeId ? String(tu.trip.routeId).trim() : "";
    const directionId =
      tu.trip.directionId !== undefined && tu.trip.directionId !== null
        ? Number(tu.trip.directionId)
        : null;

    const stopUpdatesByStopId = new Map();
    const stopUpdatesBySeq = new Map();

    for (const stu of tu.stopTimeUpdate || []) {
      const stopId = stu.stopId ? String(stu.stopId).trim() : "";
      const stopSequence =
        stu.stopSequence !== undefined && stu.stopSequence !== null
          ? Number(stu.stopSequence)
          : null;

      const depTime = stu.departure && stu.departure.time ? Number(stu.departure.time) : 0;
      const arrTime = stu.arrival && stu.arrival.time ? Number(stu.arrival.time) : 0;
      const predictedEpoch = depTime || arrTime || null;

      const depDelay =
        stu.departure && stu.departure.delay !== undefined && stu.departure.delay !== null
          ? Number(stu.departure.delay)
          : null;
      const arrDelay =
        stu.arrival && stu.arrival.delay !== undefined && stu.arrival.delay !== null
          ? Number(stu.arrival.delay)
          : null;
      const explicitDelay = depDelay !== null ? depDelay : arrDelay;

      const sr = Number(stu.scheduleRelationship || 0);
      const parsedStu = {
        stopId,
        stopSequence,
        predictedEpoch,
        explicitDelay,
        scheduleRelationship: sr,
        isSkipped: sr === STOP_SR_SKIPPED,
      };

      if (stopId) {
        stopUpdatesByStopId.set(stopId, parsedStu);
      }
      if (stopSequence !== null) {
        stopUpdatesBySeq.set(stopSequence, parsedStu);
      }
    }

    const parsedTrip = {
      tripId,
      startDate,
      scheduleRelationship,
      isCanceled: scheduleRelationship === TRIP_SR_CANCELED,
      routeId,
      directionId,
      timestamp: tu.timestamp ? Number(tu.timestamp) : null,
      stopUpdatesByStopId,
      stopUpdatesBySeq,
    };

    const list = byTripId.get(tripId);
    if (list) {
      list.push(parsedTrip);
    } else {
      byTripId.set(tripId, [parsedTrip]);
    }
  }

  return {
    feedTimestamp: feed.header && feed.header.timestamp ? Number(feed.header.timestamp) : null,
    fetchedAt: Math.floor(Date.now() / 1000),
    entityCount: (feed.entity || []).length,
    byTripId,
  };
}

function decodeServiceAlertsBuffer(buffer, nowEpochSec = Math.floor(Date.now() / 1000)) {
  const feed = transit_realtime.FeedMessage.decode(new Uint8Array(buffer));
  const alerts = [];

  for (const entity of feed.entity || []) {
    const alert = entity.alert;
    if (!alert) continue;

    // Check activePeriod if provided; do NOT reject based on header.timestamp
    // because Adelaide Metro writes header.timestamp in local Adelaide time as UTC.
    const periods = alert.activePeriod || [];
    if (periods.length > 0) {
      const anyActive = periods.some((p) => {
        const start = p.start ? Number(p.start) : 0;
        const end = p.end ? Number(p.end) : 0;
        if (start && nowEpochSec < start - 300) return false;
        if (end && nowEpochSec > end + 300) return false;
        return true;
      });
      if (!anyActive) continue;
    }

    const routes = new Set();
    const stops = new Set();
    for (const ie of alert.informedEntity || []) {
      if (ie.routeId) routes.add(String(ie.routeId).trim().toUpperCase());
      if (ie.stopId) stops.add(String(ie.stopId).trim());
    }

    const header = stripHtml(pickTranslation(alert.headerText));
    const description = stripHtml(pickTranslation(alert.descriptionText));
    const url = pickTranslation(alert.url);
    if (!header && !description) continue;

    alerts.push({
      id: String(entity.id || ""),
      header: header || description.slice(0, 100),
      description,
      url,
      effect: Number(alert.effect || 0),
      routes: Array.from(routes),
      stops: Array.from(stops),
    });
  }

  return {
    feedTimestamp: feed.header && feed.header.timestamp ? Number(feed.header.timestamp) : null,
    fetchedAt: Math.floor(Date.now() / 1000),
    alerts,
  };
}

class RealtimeManager {
  constructor(config, fetchImpl = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.tripsState = {
      data: null,
      fetchedAtMs: 0,
      pauseUntilMs: 0,
      backoffMs: 60000,
      inFlight: null,
      lastError: null,
    };
    this.alertsState = {
      data: null,
      fetchedAtMs: 0,
      pauseUntilMs: 0,
      backoffMs: 60000,
      inFlight: null,
      lastError: null,
    };
  }

  async _fetchWithCache(state, url, ttlMs, decodeFn) {
    const nowMs = Date.now();
    if (state.data && nowMs - state.fetchedAtMs < ttlMs) {
      return state.data;
    }
    if (nowMs < state.pauseUntilMs) {
      return state.data;
    }
    if (state.inFlight) {
      return state.inFlight;
    }

    state.inFlight = (async () => {
      try {
        const res = await this.fetchImpl(url, {
          headers: { "User-Agent": this.config.userAgent },
        });
        if (!res.ok) {
          const retryAfter = res.headers?.get?.("retry-after");
          const retrySec = retryAfter ? Number.parseInt(retryAfter, 10) : 0;
          const waitMs =
            Number.isFinite(retrySec) && retrySec > 0
              ? retrySec * 1000
              : state.backoffMs;
          state.pauseUntilMs = Date.now() + waitMs;
          state.backoffMs = Math.min(state.backoffMs * 2, 15 * 60 * 1000);
          state.lastError = `HTTP ${res.status}`;
          return state.data;
        }

        const buf = await res.arrayBuffer();
        const decoded = decodeFn(buf);
        state.data = decoded;
        state.fetchedAtMs = Date.now();
        state.pauseUntilMs = 0;
        state.backoffMs = 60000;
        state.lastError = null;
        return state.data;
      } catch (err) {
        state.pauseUntilMs = Date.now() + state.backoffMs;
        state.backoffMs = Math.min(state.backoffMs * 2, 15 * 60 * 1000);
        state.lastError = err.message || String(err);
        return state.data;
      } finally {
        state.inFlight = null;
      }
    })();

    return state.inFlight;
  }

  async getTripUpdates() {
    return this._fetchWithCache(
      this.tripsState,
      this.config.gtfsRtTripUpdatesUrl,
      this.config.rtTripTtlMs,
      (buf) => decodeTripUpdatesBuffer(buf)
    );
  }

  async getServiceAlerts() {
    return this._fetchWithCache(
      this.alertsState,
      this.config.gtfsRtAlertsUrl,
      this.config.rtAlertTtlMs,
      (buf) => decodeServiceAlertsBuffer(buf)
    );
  }

  getStatus() {
    const nowSec = Math.floor(Date.now() / 1000);
    const trips = this.tripsState.data;
    const alerts = this.alertsState.data;
    return {
      rtAgeSec: trips ? Math.max(0, nowSec - trips.fetchedAt) : null,
      rtTripsCount: trips ? trips.entityCount : 0,
      rtError: this.tripsState.lastError,
      alertsCount: alerts ? alerts.alerts.length : 0,
      alertsError: this.alertsState.lastError,
    };
  }
}

module.exports = {
  RealtimeManager,
  decodeTripUpdatesBuffer,
  decodeServiceAlertsBuffer,
  stripHtml,
  TRIP_SR_CANCELED,
  STOP_SR_SKIPPED,
};
