var defaults = require("./defaults");
var rules = require("./rules");
var configHtmlTemplate = require("./config-html");

var STORAGE_KEY_CONFIG = "am_config_v1";
var STORAGE_KEY_WEATHER = "am_weather_v1";
var STORAGE_KEY_WEATHER_TS = "am_weather_ts_v1";

var config = loadConfig();
var sendQueue = [];
var sending = false;
var lastGpsPos = null;
var lastGpsTs = 0;

function loadConfig() {
  try {
    var raw = localStorage.getItem(STORAGE_KEY_CONFIG);
    if (raw) {
      return defaults.mergeConfig(JSON.parse(raw));
    }
  } catch (e) {
    console.log("PKJS loadConfig error: " + e);
  }
  return defaults.clone(defaults.DEFAULT_CONFIG);
}

function saveConfig(cfg) {
  config = defaults.mergeConfig(cfg);
  try {
    localStorage.setItem(STORAGE_KEY_CONFIG, JSON.stringify(config));
  } catch (e) {
    console.log("PKJS saveConfig error: " + e);
  }
}

function queueAppMessage(payload) {
  sendQueue.push(payload);
  flushQueue();
}

function flushQueue() {
  if (sending || sendQueue.length === 0) return;
  sending = true;
  var msg = sendQueue.shift();
  Pebble.sendAppMessage(
    msg,
    function () {
      sending = false;
      flushQueue();
    },
    function (err) {
      console.log("AppMessage send failed: " + JSON.stringify(err));
      sending = false;
      flushQueue();
    }
  );
}

function httpGetJson(url, token, cb) {
  var xhr = new XMLHttpRequest();
  xhr.open("GET", url, true);
  xhr.timeout = 8000;
  if (token) {
    xhr.setRequestHeader("Authorization", "Bearer " + token);
  }
  xhr.onload = function () {
    if (xhr.status >= 200 && xhr.status < 300) {
      try {
        cb(null, JSON.parse(xhr.responseText));
      } catch (e) {
        cb(new Error("Invalid JSON from server"));
      }
    } else {
      cb(new Error("HTTP " + xhr.status));
    }
  };
  xhr.onerror = function () {
    cb(new Error("Network error"));
  };
  xhr.ontimeout = function () {
    cb(new Error("Request timeout"));
  };
  xhr.send();
}

function getPhoneLocation(cb) {
  var needGps =
    (config.geofence && config.geofence.enabled) ||
    (config.weather && config.weather.locationMode === "gps");

  if (!needGps || typeof navigator === "undefined" || !navigator.geolocation) {
    return cb(lastGpsPos);
  }

  var nowMs = Date.now();
  if (lastGpsPos && nowMs - lastGpsTs < 120000) {
    return cb(lastGpsPos);
  }

  var settled = false;
  var guard = setTimeout(function () {
    if (!settled) {
      settled = true;
      cb(lastGpsPos);
    }
  }, 5500);

  try {
    navigator.geolocation.getCurrentPosition(
      function (pos) {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        lastGpsPos = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
        };
        lastGpsTs = Date.now();
        cb(lastGpsPos);
      },
      function () {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        cb(lastGpsPos);
      },
      { enableHighAccuracy: false, timeout: 5000, maximumAge: 180000 }
    );
  } catch (e) {
    if (!settled) {
      settled = true;
      clearTimeout(guard);
      cb(lastGpsPos);
    }
  }
}

function maybeFetchWeather(pos, force, cb) {
  var nowMs = Date.now();
  var cachedRaw = localStorage.getItem(STORAGE_KEY_WEATHER);
  var cachedTs = Number(localStorage.getItem(STORAGE_KEY_WEATHER_TS) || 0);
  var unit = (config.weather && config.weather.unit) || "C";

  if (!force && cachedRaw && nowMs - cachedTs < 30 * 60 * 1000) {
    try {
      var parsedCached = JSON.parse(cachedRaw);
      if (parsedCached.u === unit) {
        return cb(null, null);
      }
    } catch (e) {
      // ignore
    }
  }

  var lat = -34.9285;
  var lon = 138.6007;
  var mode = (config.weather && config.weather.locationMode) || "gps";
  if (mode === "gps" && pos) {
    lat = pos.lat;
    lon = pos.lon;
  } else if (mode === "home" && config.geofence && config.geofence.home) {
    lat = Number(config.geofence.home.lat) || lat;
    lon = Number(config.geofence.home.lon) || lon;
  } else if (config.weather) {
    lat = Number(config.weather.fixedLat) || lat;
    lon = Number(config.weather.fixedLon) || lon;
  }

  var url =
    "https://api.open-meteo.com/v1/forecast?latitude=" +
    encodeURIComponent(String(lat)) +
    "&longitude=" +
    encodeURIComponent(String(lon)) +
    "&current=temperature_2m,weather_code" +
    "&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max" +
    "&timezone=auto&forecast_days=1" +
    (unit === "F" ? "&temperature_unit=fahrenheit" : "");

  httpGetJson(url, "", function (err, data) {
    if (err || !data || data.error || !data.current) {
      return cb(err || new Error((data && data.reason) || "Weather unavailable"), null);
    }
    var daily = data.daily || {};
    var compact = {
      t: Number(data.current.temperature_2m),
      c: Number(data.current.weather_code || 0),
      lo: Array.isArray(daily.temperature_2m_min) ? Number(daily.temperature_2m_min[0]) : null,
      hi: Array.isArray(daily.temperature_2m_max) ? Number(daily.temperature_2m_max[0]) : null,
      pop: Array.isArray(daily.precipitation_probability_max)
        ? Number(daily.precipitation_probability_max[0] || 0)
        : 0,
      u: unit,
    };
    var json = JSON.stringify(compact);
    try {
      localStorage.setItem(STORAGE_KEY_WEATHER, json);
      localStorage.setItem(STORAGE_KEY_WEATHER_TS, String(Date.now()));
    } catch (e) {
      // ignore
    }
    cb(null, json);
  });
}

function fetchTransitAndWeather(options) {
  var opts = options || {};
  var force = Boolean(opts.force);
  var includePrefs = Boolean(opts.includePrefs);
  var now = new Date();

  if (!force && rules.isQuietHours(config, now)) {
    if (includePrefs) {
      queueAppMessage({ DISPLAY_PREFS: rules.packDisplayPrefs(config) });
    }
    return;
  }

  getPhoneLocation(function (pos) {
    var zone = rules.classifyZone(pos, config.geofence);
    var selection = rules.selectActiveRule(config, now, zone);
    var rule = selection.rule;

    if (includePrefs) {
      queueAppMessage({ DISPLAY_PREFS: rules.packDisplayPrefs(config) });
    }

    maybeFetchWeather(pos, force, function (_wErr, weatherJson) {
      if (weatherJson) {
        queueAppMessage({ WEATHER_JSON: weatherJson });
      }
    });

    var base = String(config.serverUrl || "").trim().replace(/\/+$/, "");
    if (!base) {
      queueAppMessage({ STATUS_MSG: "Set server URL in settings" });
      return;
    }
    if (!rule || !rule.stopId) {
      queueAppMessage({ STATUS_MSG: "No transit rule stop" });
      return;
    }

    var routesParam =
      Array.isArray(rule.routes) && rule.routes.length > 0
        ? "&routes=" + encodeURIComponent(rule.routes.join(","))
        : "";
    var tokenParam = config.apiToken
      ? "&token=" + encodeURIComponent(config.apiToken)
      : "";
    var url =
      base +
      "/api/departures?stop=" +
      encodeURIComponent(String(rule.stopId)) +
      routesParam +
      "&walkMin=" +
      encodeURIComponent(String(rule.walkMin || 0)) +
      "&sprintMin=" +
      encodeURIComponent(String(rule.sprintMin || 0)) +
      "&limit=6" +
      tokenParam;

    httpGetJson(url, config.apiToken, function (err, data) {
      if (err || !data) {
        queueAppMessage({
          STATUS_MSG: err ? ("Proxy: " + err.message).slice(0, 32) : "Proxy error",
        });
        return;
      }
      var transitJson = rules.packTransitPayload(
        data,
        rule,
        selection.matchSource,
        selection.nextBoundaryEpoch
      );
      queueAppMessage({ TRANSIT_JSON: transitJson });
    });
  });
}

Pebble.addEventListener("ready", function () {
  var cachedWeather = localStorage.getItem(STORAGE_KEY_WEATHER);
  if (cachedWeather) {
    queueAppMessage({
      DISPLAY_PREFS: rules.packDisplayPrefs(config),
      WEATHER_JSON: cachedWeather,
    });
    fetchTransitAndWeather({ force: false, includePrefs: false });
  } else {
    fetchTransitAndWeather({ force: false, includePrefs: true });
  }
});

Pebble.addEventListener("appmessage", function (e) {
  var payload = (e && e.payload) || {};
  var cmd = payload.CMD_REFRESH;
  if (cmd !== undefined) {
    fetchTransitAndWeather({ force: Number(cmd) >= 2, includePrefs: false });
  }
});

Pebble.addEventListener("showConfiguration", function () {
  var safeJson = JSON.stringify(config).replace(/<\//g, "<\\/");
  var injection = "<script>window.__INITIAL_CONFIG__=" + safeJson + ";</script></head>";
  var html = configHtmlTemplate.replace("</head>", injection);
  var dataUri = "data:text/html;charset=utf-8," + encodeURIComponent(html);
  try {
    Pebble.openURL(dataUri);
  } catch (err) {
    var base = String(config.serverUrl || "").trim().replace(/\/+$/, "");
    if (base) {
      Pebble.openURL(base + "/config#" + encodeURIComponent(JSON.stringify(config)));
    }
  }
});

Pebble.addEventListener("webviewclosed", function (e) {
  if (!e || !e.response || e.response === "CANCELLED") return;
  try {
    var decoded = decodeURIComponent(e.response);
    var parsed = JSON.parse(decoded);
    saveConfig(parsed);
    fetchTransitAndWeather({ force: true, includePrefs: true });
  } catch (err) {
    console.log("webviewclosed parse error: " + err);
  }
});
