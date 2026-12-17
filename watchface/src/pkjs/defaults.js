var DEFAULT_CONFIG = {
  serverUrl: "",
  apiToken: "",
  geofence: {
    enabled: true,
    fallbackToTimeWhenNoGps: true,
    home: { lat: -34.9183, lon: 138.6176, radiusM: 350 },
    work: { lat: -34.8705, lon: 138.5293, radiusM: 500 },
  },
  rules: [
    {
      id: "rule-adel-work",
      label: "Adel -> Work",
      days: [1, 2, 3, 4, 5],
      startTime: "06:00",
      endTime: "09:30",
      location: "not_work",
      stopId: "16490",
      stopName: "Adelaide Railway Station",
      routes: ["OUTHA", "PTDOCK", "GRNG", "OSBORN"],
      walkMin: 15,
      sprintMin: 2,
      fastPoll: true,
    },
    {
      id: "rule-stclair-city",
      label: "St Clair -> City",
      days: [1, 2, 3, 4, 5],
      startTime: "15:00",
      endTime: "19:30",
      location: "work",
      stopId: "18683",
      stopName: "St Clair Railway Station (To City)",
      routes: ["OUTHA", "PTDOCK", "OSBORN"],
      walkMin: 7,
      sprintMin: 2,
      fastPoll: true,
    },
    {
      id: "rule-178-out",
      label: "178 Out",
      days: [2, 4],
      startTime: "00:00",
      endTime: "23:59",
      location: "home",
      stopId: "13231",
      stopName: "Stop 2 North Tce - NW side",
      routes: ["178", "178M", "178S"],
      walkMin: 4,
      sprintMin: 1,
      fastPoll: false,
    },
    {
      id: "rule-stop2-city",
      label: "Stop 2 -> City",
      days: [0, 1, 2, 3, 4, 5, 6],
      startTime: "00:00",
      endTime: "23:59",
      location: "home",
      stopId: "13214",
      stopName: "Stop 2 North Tce - SE side",
      routes: [],
      walkMin: 4,
      sprintMin: 1,
      fastPoll: false,
    },
  ],
  display: {
    theme: "dark",
    hourDotColor: "#FF5500",
    minuteDotColor: "#00FFFF",
    departureMode: "both",
    use24h: true,
    showDigitalTime: true,
    showHurry: true,
  },
  weather: {
    locationMode: "gps",
    fixedLat: -34.9285,
    fixedLon: 138.6007,
    unit: "C",
  },
  polling: {
    fastMin: 2,
    normalMin: 5,
    quietStart: "23:30",
    quietEnd: "05:30",
    tapToRefresh: true,
  },
};

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function mergeConfig(incoming) {
  var out = clone(DEFAULT_CONFIG);
  if (!incoming || typeof incoming !== "object") return out;

  if (typeof incoming.serverUrl === "string") {
    out.serverUrl = incoming.serverUrl.trim().replace(/\/+$/, "");
  }
  if (typeof incoming.apiToken === "string") {
    out.apiToken = incoming.apiToken.trim();
  }
  if (incoming.geofence && typeof incoming.geofence === "object") {
    Object.assign(out.geofence, incoming.geofence);
    if (incoming.geofence.home) {
      out.geofence.home = Object.assign({}, DEFAULT_CONFIG.geofence.home, incoming.geofence.home);
    }
    if (incoming.geofence.work) {
      out.geofence.work = Object.assign({}, DEFAULT_CONFIG.geofence.work, incoming.geofence.work);
    }
  }
  if (Array.isArray(incoming.rules) && incoming.rules.length > 0) {
    out.rules = clone(incoming.rules);
  }
  if (incoming.display && typeof incoming.display === "object") {
    Object.assign(out.display, incoming.display);
  }
  if (incoming.weather && typeof incoming.weather === "object") {
    Object.assign(out.weather, incoming.weather);
  }
  if (incoming.polling && typeof incoming.polling === "object") {
    Object.assign(out.polling, incoming.polling);
  }
  return out;
}

module.exports = {
  DEFAULT_CONFIG: DEFAULT_CONFIG,
  mergeConfig: mergeConfig,
  clone: clone,
};
