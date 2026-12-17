const ADELAIDE_TZ = "Australia/Adelaide";

const adelaideFormatter = new Intl.DateTimeFormat("en-AU", {
  timeZone: ADELAIDE_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  weekday: "long",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
  hourCycle: "h23",
});

function getAdelaideParts(epochSec) {
  const date = new Date(epochSec * 1000);
  const parts = adelaideFormatter.formatToParts(date);
  const map = {};
  for (const part of parts) {
    if (part.type !== "literal") {
      map[part.type] = part.value;
    }
  }
  const year = Number.parseInt(map.year, 10);
  const month = Number.parseInt(map.month, 10);
  const day = Number.parseInt(map.day, 10);
  const hours = Number.parseInt(map.hour, 10) % 24;
  const minutes = Number.parseInt(map.minute, 10);
  const seconds = Number.parseInt(map.second, 10);
  const weekday = String(map.weekday || "").toLowerCase();
  const yyyymmdd = `${String(year).padStart(4, "0")}${String(month).padStart(2, "0")}${String(day).padStart(2, "0")}`;

  return {
    year,
    month,
    day,
    yyyymmdd,
    weekday,
    hours,
    minutes,
    seconds,
  };
}

function addDaysYYYYMMDD(yyyymmdd, deltaDays) {
  const year = Number.parseInt(yyyymmdd.slice(0, 4), 10);
  const month = Number.parseInt(yyyymmdd.slice(4, 6), 10);
  const day = Number.parseInt(yyyymmdd.slice(6, 8), 10);
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays, 12, 0, 0));
  const y = String(dt.getUTCFullYear()).padStart(4, "0");
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

function gtfsTimeToSeconds(hms) {
  if (!hms || typeof hms !== "string") return null;
  const trimmed = hms.trim();
  const parts = trimmed.split(":");
  if (parts.length !== 3) return null;
  const h = Number.parseInt(parts[0], 10);
  const m = Number.parseInt(parts[1], 10);
  const s = Number.parseInt(parts[2], 10);
  if (!Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s)) {
    return null;
  }
  return h * 3600 + m * 60 + s;
}

function serviceDateTimeToEpochSec(yyyymmdd, secondsSinceMidnight) {
  const year = Number.parseInt(yyyymmdd.slice(0, 4), 10);
  const month = Number.parseInt(yyyymmdd.slice(4, 6), 10);
  const day = Number.parseInt(yyyymmdd.slice(6, 8), 10);

  // Start with approximate UTC epoch for 12:00 Adelaide (approx UTC+10)
  let guessSec = Math.floor(Date.UTC(year, month - 1, day, 12, 0, 0) / 1000) - 10 * 3600;
  const targetUtcAsWall = Math.floor(Date.UTC(year, month - 1, day, 12, 0, 0) / 1000);

  for (let i = 0; i < 3; i++) {
    const p = getAdelaideParts(guessSec);
    const curWall = Math.floor(
      Date.UTC(p.year, p.month - 1, p.day, p.hours, p.minutes, p.seconds) / 1000
    );
    const diff = targetUtcAsWall - curWall;
    if (diff === 0) break;
    guessSec += diff;
  }

  // GTFS service day midnight = local 12:00:00 minus 12 hours
  const serviceAnchorSec = guessSec - 12 * 3600;
  return serviceAnchorSec + secondsSinceMidnight;
}

module.exports = {
  ADELAIDE_TZ,
  getAdelaideParts,
  addDaysYYYYMMDD,
  gtfsTimeToSeconds,
  serviceDateTimeToEpochSec,
};
