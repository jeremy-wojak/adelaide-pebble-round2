function toRad(deg) {
  return (deg * Math.PI) / 180;
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  var R = 6371000;
  var dLat = toRad(lat2 - lat1);
  var dLon = toRad(lon2 - lon1);
  var a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function parseMinutes(hhmm, fallbackMin) {
  if (typeof hhmm !== "string") return fallbackMin;
  var parts = hhmm.split(":");
  if (parts.length !== 2) return fallbackMin;
  var h = parseInt(parts[0], 10);
  var m = parseInt(parts[1], 10);
  if (!isFinite(h) || !isFinite(m)) return fallbackMin;
  return h * 60 + m;
}

function isMinuteInRange(curMin, startStr, endStr) {
  var s = parseMinutes(startStr, 0);
  var e = parseMinutes(endStr, 23 * 60 + 59);
  if (s === 0 && e >= 23 * 60 + 59) return true;
  if (s <= e) {
    return curMin >= s && curMin <= e;
  }
  return curMin >= s || curMin <= e;
}

function classifyZone(pos, geofence) {
  if (!geofence || !geofence.enabled) return "unknown";
  if (!pos || typeof pos.lat !== "number" || typeof pos.lon !== "number") {
    return "unknown";
  }
  var home = geofence.home;
  if (home && typeof home.lat === "number" && typeof home.lon === "number") {
    var dHome = haversineMeters(pos.lat, pos.lon, home.lat, home.lon);
    if (dHome <= (Number(home.radiusM) || 350)) {
      return "home";
    }
  }
  var work = geofence.work;
  if (work && typeof work.lat === "number" && typeof work.lon === "number") {
    var dWork = haversineMeters(pos.lat, pos.lon, work.lat, work.lon);
    if (dWork <= (Number(work.radiusM) || 500)) {
      return "work";
    }
  }
  return "other";
}

function ruleMatchesLocation(ruleLoc, zone, geofence) {
  var loc = ruleLoc || "any";
  if (loc === "any") {
    return { ok: true, usedTimeFallback: false };
  }
  if (zone === "unknown") {
    var canFallback = !geofence || !geofence.enabled || Boolean(geofence.fallbackToTimeWhenNoGps);
    return { ok: canFallback, usedTimeFallback: true };
  }
  if (loc === "home") return { ok: zone === "home", usedTimeFallback: false };
  if (loc === "work") return { ok: zone === "work", usedTimeFallback: false };
  if (loc === "not_work") return { ok: zone !== "work", usedTimeFallback: false };
  return { ok: true, usedTimeFallback: false };
}

function computeNextBoundaryEpoch(rules, date) {
  var nowEpoch = Math.floor(date.getTime() / 1000);
  var baseMidnight = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    0,
    0,
    0,
    0
  );
  var baseMidnightEpoch = Math.floor(baseMidnight.getTime() / 1000);
  var candidateMins = [24 * 60]; // midnight day rollover

  for (var i = 0; i < rules.length; i++) {
    var r = rules[i];
    var s = parseMinutes(r.startTime, 0);
    var e = parseMinutes(r.endTime, 23 * 60 + 59);
    if (!(s === 0 && e >= 23 * 60 + 59)) {
      candidateMins.push(s);
      if (e + 1 < 24 * 60) {
        candidateMins.push(e + 1);
      }
    }
  }

  var bestEpoch = baseMidnightEpoch + 24 * 60 * 60;
  for (var j = 0; j < candidateMins.length; j++) {
    var candEpoch = baseMidnightEpoch + candidateMins[j] * 60;
    if (candEpoch > nowEpoch && candEpoch < bestEpoch) {
      bestEpoch = candEpoch;
    }
  }
  return bestEpoch;
}

function selectActiveRule(config, date, zone) {
  var rules = (config && Array.isArray(config.rules) && config.rules) || [];
  var geofence = (config && config.geofence) || {};
  var day = date.getDay();
  var curMin = date.getHours() * 60 + date.getMinutes();
  var nextBoundaryEpoch = computeNextBoundaryEpoch(rules, date);

  for (var i = 0; i < rules.length; i++) {
    var r = rules[i];
    var days = Array.isArray(r.days) ? r.days : [];
    if (days.length > 0 && days.indexOf(day) === -1) continue;
    if (!isMinuteInRange(curMin, r.startTime, r.endTime)) continue;

    var locRes = ruleMatchesLocation(r.location, zone, geofence);
    if (!locRes.ok) continue;

    var matchSource =
      zone !== "unknown" && !locRes.usedTimeFallback ? "gps" : "time";
    return {
      rule: r,
      matchSource: matchSource,
      nextBoundaryEpoch: nextBoundaryEpoch,
    };
  }

  var fallbackRule = rules[rules.length - 1] || null;
  for (var k = 0; k < rules.length; k++) {
    if (!rules[k].location || rules[k].location === "any") {
      fallbackRule = rules[k];
      break;
    }
  }

  return {
    rule: fallbackRule,
    matchSource: "fallback",
    nextBoundaryEpoch: nextBoundaryEpoch,
  };
}

function isQuietHours(config, date) {
  var polling = (config && config.polling) || {};
  var start = parseMinutes(polling.quietStart, 23 * 60 + 30);
  var end = parseMinutes(polling.quietEnd, 5 * 60 + 30);
  if (start === end) return false;
  var cur = date.getHours() * 60 + date.getMinutes();
  if (start < end) {
    return cur >= start && cur < end;
  }
  return cur >= start || cur < end;
}

function packTransitPayload(apiResponse, rule, matchSource, nextBoundaryEpoch) {
  var rawDeps = (apiResponse && Array.isArray(apiResponse.departures))
    ? apiResponse.departures
    : [];
  var deps = [];
  for (var i = 0; i < rawDeps.length && i < 6; i++) {
    var d = rawDeps[i];
    deps.push({
      r: String(d.route || ""),
      t: Number(d.routeType != null ? d.routeType : 3),
      e: Number(d.effectiveEpoch || 0),
      d: Number(d.delaySec || 0),
      l: d.isLive ? 1 : 0,
      c: d.isCanceled ? 1 : 0,
    });
  }

  var payload = {
    rule: String((rule && rule.label) || "Transit").slice(0, 22),
    walkMin: Number((rule && rule.walkMin) || 0),
    sprintMin: Number((rule && rule.sprintMin) || 0),
    fastPoll: Boolean(rule && rule.fastPoll),
    src: matchSource || "time",
    fetchedAt: Math.floor(Date.now() / 1000),
    nextBoundary: Number(nextBoundaryEpoch || 0),
    hasAlert: Boolean(
      apiResponse && Array.isArray(apiResponse.alerts) && apiResponse.alerts.length > 0
    ),
    deps: deps,
  };

  var json = JSON.stringify(payload);
  while (json.length > 540 && payload.deps.length > 1) {
    payload.deps.pop();
    json = JSON.stringify(payload);
  }
  return json;
}

function packDisplayPrefs(config) {
  var d = (config && config.display) || {};
  var p = (config && config.polling) || {};
  return JSON.stringify({
    theme: d.theme === "light" ? "light" : "dark",
    hourDotColor: d.hourDotColor || "#FF5500",
    minuteDotColor: d.minuteDotColor || "#00FFFF",
    departureMode: d.departureMode || "both",
    use24h: d.use24h !== false,
    showDigitalTime: d.showDigitalTime !== false,
    showHurry: d.showHurry !== false,
    fastMin: Number(p.fastMin || 2),
    normalMin: Number(p.normalMin || 5),
    quietStart: p.quietStart || "23:30",
    quietEnd: p.quietEnd || "05:30",
    tapToRefresh: p.tapToRefresh !== false,
  });
}

module.exports = {
  haversineMeters: haversineMeters,
  classifyZone: classifyZone,
  selectActiveRule: selectActiveRule,
  isQuietHours: isQuietHours,
  packTransitPayload: packTransitPayload,
  packDisplayPrefs: packDisplayPrefs,
};
