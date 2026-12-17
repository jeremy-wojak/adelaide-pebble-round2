import Message from "pebble/message";
import Battery from "embedded:sensor/Battery";
import Accelerometer from "embedded:sensor/Accelerometer";
import { createRenderer } from "./renderer";

const DEFAULT_PREFS = {
  theme: "dark",
  hourDotColor: "#FF5500",
  minuteDotColor: "#00FFFF",
  departureMode: "both",
  use24h: true,
  showDigitalTime: true,
  showHurry: true,
  fastMin: 2,
  normalMin: 5,
  quietStart: "23:30",
  quietEnd: "05:30",
  tapToRefresh: true,
};

function readStoredJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      return { ...fallback, ...JSON.parse(raw) };
    }
  } catch (e) {
    console.log("Failed to read localStorage key " + key);
  }
  return fallback ? { ...fallback } : null;
}

function writeStoredJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    console.log("Failed to write localStorage key " + key);
  }
}

function parseMinutesHHMM(hhmm, fallbackMin) {
  if (typeof hhmm !== "string") return fallbackMin;
  const parts = hhmm.split(":");
  if (parts.length !== 2) return fallbackMin;
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return fallbackMin;
  return h * 60 + m;
}

function isQuietTime(now, prefs) {
  const cur = now.getHours() * 60 + now.getMinutes();
  const start = parseMinutesHHMM(prefs.quietStart, 23 * 60 + 30);
  const end = parseMinutesHHMM(prefs.quietEnd, 5 * 60 + 30);
  if (start === end) return false;
  if (start < end) {
    return cur >= start && cur < end;
  }
  return cur >= start || cur < end;
}

const state = {
  now: new Date(),
  prefs: readStoredJson("prefs", DEFAULT_PREFS),
  transit: readStoredJson("transit", null),
  weather: readStoredJson("weather", null),
  statusMsg: "",
  batteryPercent: 100,
  connected: Boolean(watch.connected && watch.connected.pebblekit),
};

const renderer = createRenderer();

let canSendMessage = false;
let pendingRefreshMode = 0; // 0 = none, 1 = normal, 2 = force
let lastPollReqEpoch = 0;
let lastTapEpoch = 0;
let accel = null;

function redraw() {
  renderer.draw(state);
}

function requestRefresh(mode) {
  if (mode > pendingRefreshMode) pendingRefreshMode = mode;
  if (!canSendMessage || !watch.connected.pebblekit) return;
  const sendMode = pendingRefreshMode;
  if (sendMode === 0) return;
  pendingRefreshMode = 0;
  lastPollReqEpoch = Math.floor(Date.now() / 1000);
  try {
    message.write(new Map([["CMD_REFRESH", sendMode]]));
  } catch (e) {
    console.log("AppMessage write error: " + e.message);
    pendingRefreshMode = sendMode;
  }
}

function configureTapSensor() {
  if (state.prefs.tapToRefresh !== false) {
    if (!accel) {
      try {
        accel = new Accelerometer({
          onTap() {
            const nowSec = Math.floor(Date.now() / 1000);
            if (nowSec - lastTapEpoch < 10) return;
            lastTapEpoch = nowSec;
            requestRefresh(2);
          },
        });
      } catch (e) {
        console.log("Accelerometer init skipped: " + e.message);
      }
    }
  } else if (accel) {
    try {
      accel.close();
    } catch (e) {
      // ignore
    }
    accel = null;
  }
}

const battery = new Battery({
  onSample() {
    state.batteryPercent = this.sample().percent;
    redraw();
  },
});
state.batteryPercent = battery.sample().percent;

const message = new Message({
  keys: ["CMD_REFRESH", "TRANSIT_JSON", "WEATHER_JSON", "DISPLAY_PREFS", "STATUS_MSG"],
  onWritable() {
    canSendMessage = true;
    const nowSec = Math.floor(Date.now() / 1000);
    const pollMin = (state.transit && state.transit.fastPoll)
      ? (state.prefs.fastMin || 2)
      : (state.prefs.normalMin || 5);
    const stale = !state.transit || !state.transit.fetchedAt ||
      (nowSec - state.transit.fetchedAt >= Math.max(60, pollMin * 60));
    if (pendingRefreshMode > 0) {
      requestRefresh(pendingRefreshMode);
    } else if (stale || !state.weather) {
      requestRefresh(1);
    }
  },
  onSuspend() {
    canSendMessage = false;
  },
  onReadable() {
    const msg = this.read();
    let changed = false;

    const rawPrefs = msg.get("DISPLAY_PREFS");
    if (typeof rawPrefs === "string") {
      try {
        state.prefs = { ...DEFAULT_PREFS, ...JSON.parse(rawPrefs) };
        writeStoredJson("prefs", state.prefs);
        configureTapSensor();
        changed = true;
      } catch (e) {
        console.log("Bad DISPLAY_PREFS JSON");
      }
    }

    const rawTransit = msg.get("TRANSIT_JSON");
    if (typeof rawTransit === "string") {
      try {
        state.transit = JSON.parse(rawTransit);
        state.statusMsg = "";
        writeStoredJson("transit", state.transit);
        changed = true;
      } catch (e) {
        console.log("Bad TRANSIT_JSON");
      }
    }

    const rawWeather = msg.get("WEATHER_JSON");
    if (typeof rawWeather === "string") {
      try {
        state.weather = JSON.parse(rawWeather);
        writeStoredJson("weather", state.weather);
        changed = true;
      } catch (e) {
        console.log("Bad WEATHER_JSON");
      }
    }

    const status = msg.get("STATUS_MSG");
    if (typeof status === "string") {
      state.statusMsg = status;
      changed = true;
    }

    if (changed) {
      redraw();
    }
  },
});

watch.addEventListener("connected", () => {
  state.connected = Boolean(watch.connected.pebblekit);
  if (state.connected) {
    requestRefresh(1);
  }
  redraw();
});

watch.addEventListener("resize", () => {
  redraw();
});

watch.addEventListener("minutechange", (event) => {
  const now = event.date;
  state.now = now;
  redraw();

  if (!watch.connected.pebblekit) return;
  const nowSec = Math.floor(now.getTime() / 1000);
  const boundaryHit =
    state.transit &&
    typeof state.transit.nextBoundary === "number" &&
    nowSec >= state.transit.nextBoundary;

  if (boundaryHit) {
    requestRefresh(2);
    return;
  }

  if (isQuietTime(now, state.prefs)) return;

  const pollMin = (state.transit && state.transit.fastPoll)
    ? (state.prefs.fastMin || 2)
    : (state.prefs.normalMin || 5);
  const pollSec = Math.max(60, pollMin * 60);

  if (nowSec - lastPollReqEpoch >= pollSec) {
    requestRefresh(1);
  }
});

configureTapSensor();
redraw();
