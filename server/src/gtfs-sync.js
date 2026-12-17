const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const AdmZip = require("adm-zip");
const { parse } = require("csv-parse/sync");
const { gtfsTimeToSeconds } = require("./time");

function stripBom(str) {
  return str.charCodeAt(0) === 0xfeff ? str.slice(1) : str;
}

function readCsvFromZip(zip, filename) {
  const entry = zip.getEntry(filename);
  if (!entry) return [];
  const text = stripBom(entry.getData().toString("utf8"));
  if (!text.trim()) return [];
  return parse(text, {
    columns: true,
    skip_empty_lines: true,
    relax_column_count: true,
  });
}

function streamCsvLinesFromZip(zip, filename, onRow) {
  const entry = zip.getEntry(filename);
  if (!entry) return 0;
  const text = stripBom(entry.getData().toString("utf8"));
  if (!text.trim()) return 0;

  // Parse fast for Adelaide Metro's CSVs (~1M stop_times lines max)
  // Using csv-parse/sync in chunks or line-by-line where stop_times has no embedded newlines
  const lines = text.split(/\r?\n/);
  if (lines.length < 2) return 0;
  const headerLine = lines[0];
  const headers = parseCsvLine(headerLine);
  const idx = {};
  for (let i = 0; i < headers.length; i++) {
    idx[headers[i].trim()] = i;
  }

  let count = 0;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const cols = parseCsvLine(line);
    onRow(cols, idx);
    count++;
  }
  return count;
}

function parseCsvLine(line) {
  // Fast path if no quotes present
  if (line.indexOf('"') === -1) {
    return line.split(",");
  }
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function buildDatabaseFromZip(zipBuffer, tmpDbPath, version) {
  if (fs.existsSync(tmpDbPath)) {
    fs.unlinkSync(tmpDbPath);
  }
  const zip = new AdmZip(zipBuffer);
  const db = new DatabaseSync(tmpDbPath);

  db.exec(`
    PRAGMA journal_mode = OFF;
    PRAGMA synchronous = OFF;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -65536;

    CREATE TABLE meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );

    CREATE TABLE stops (
      stop_id TEXT PRIMARY KEY,
      stop_code TEXT,
      stop_name TEXT,
      stop_desc TEXT,
      stop_lat REAL,
      stop_lon REAL,
      location_type INTEGER,
      parent_station TEXT
    );

    CREATE TABLE routes (
      route_id TEXT PRIMARY KEY,
      route_short_name TEXT,
      route_long_name TEXT,
      route_type INTEGER,
      route_color TEXT
    );

    CREATE TABLE calendar (
      service_id TEXT PRIMARY KEY,
      monday INTEGER,
      tuesday INTEGER,
      wednesday INTEGER,
      thursday INTEGER,
      friday INTEGER,
      saturday INTEGER,
      sunday INTEGER,
      start_date TEXT,
      end_date TEXT
    );

    CREATE TABLE calendar_dates (
      service_id TEXT,
      date TEXT,
      exception_type INTEGER
    );

    CREATE TABLE trips (
      trip_id TEXT PRIMARY KEY,
      route_id TEXT,
      service_id TEXT,
      direction_id INTEGER,
      trip_headsign TEXT
    );

    CREATE TABLE stop_times (
      trip_id TEXT,
      stop_id TEXT,
      stop_sequence INTEGER,
      departure_secs INTEGER,
      pickup_type INTEGER,
      is_last_stop INTEGER DEFAULT 0
    );

    CREATE TABLE stop_routes (
      stop_id TEXT,
      route_id TEXT,
      direction_id INTEGER,
      sample_headsign TEXT,
      PRIMARY KEY (stop_id, route_id, direction_id)
    );
  `);

  db.exec("BEGIN");
  try {
    const stopsRows = readCsvFromZip(zip, "stops.txt");
    const insertStop = db.prepare(
      `INSERT OR REPLACE INTO stops (stop_id, stop_code, stop_name, stop_desc, stop_lat, stop_lon, location_type, parent_station)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of stopsRows) {
      insertStop.run(
        (r.stop_id || "").trim(),
        (r.stop_code || "").trim(),
        (r.stop_name || "").trim(),
        (r.stop_desc || "").trim(),
        r.stop_lat ? Number.parseFloat(r.stop_lat) : null,
        r.stop_lon ? Number.parseFloat(r.stop_lon) : null,
        r.location_type ? Number.parseInt(r.location_type, 10) : 0,
        (r.parent_station || "").trim()
      );
    }

    const routesRows = readCsvFromZip(zip, "routes.txt");
    const insertRoute = db.prepare(
      `INSERT OR REPLACE INTO routes (route_id, route_short_name, route_long_name, route_type, route_color)
       VALUES (?, ?, ?, ?, ?)`
    );
    for (const r of routesRows) {
      insertRoute.run(
        (r.route_id || "").trim(),
        (r.route_short_name || "").trim(),
        (r.route_long_name || "").trim(),
        r.route_type ? Number.parseInt(r.route_type, 10) : 3,
        (r.route_color || "").trim()
      );
    }

    const calRows = readCsvFromZip(zip, "calendar.txt");
    const insertCal = db.prepare(
      `INSERT OR REPLACE INTO calendar (service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of calRows) {
      insertCal.run(
        (r.service_id || "").trim(),
        Number.parseInt(r.monday || "0", 10),
        Number.parseInt(r.tuesday || "0", 10),
        Number.parseInt(r.wednesday || "0", 10),
        Number.parseInt(r.thursday || "0", 10),
        Number.parseInt(r.friday || "0", 10),
        Number.parseInt(r.saturday || "0", 10),
        Number.parseInt(r.sunday || "0", 10),
        (r.start_date || "").trim(),
        (r.end_date || "").trim()
      );
    }

    const calDateRows = readCsvFromZip(zip, "calendar_dates.txt");
    const insertCalDate = db.prepare(
      `INSERT INTO calendar_dates (service_id, date, exception_type) VALUES (?, ?, ?)`
    );
    for (const r of calDateRows) {
      insertCalDate.run(
        (r.service_id || "").trim(),
        (r.date || "").trim(),
        Number.parseInt(r.exception_type || "0", 10)
      );
    }

    const insertTrip = db.prepare(
      `INSERT OR REPLACE INTO trips (trip_id, route_id, service_id, direction_id, trip_headsign)
       VALUES (?, ?, ?, ?, ?)`
    );
    streamCsvLinesFromZip(zip, "trips.txt", (cols, idx) => {
      const tripId = (cols[idx.trip_id] || "").trim();
      if (!tripId) return;
      insertTrip.run(
        tripId,
        (cols[idx.route_id] || "").trim(),
        (cols[idx.service_id] || "").trim(),
        cols[idx.direction_id] !== undefined && cols[idx.direction_id] !== ""
          ? Number.parseInt(cols[idx.direction_id], 10)
          : 0,
        (cols[idx.trip_headsign] || "").trim()
      );
    });

    // Track max stop_sequence per trip_id so we mark terminal stops as is_last_stop = 1
    const maxSeqByTrip = new Map();
    const insertStopTime = db.prepare(
      `INSERT INTO stop_times (trip_id, stop_id, stop_sequence, departure_secs, pickup_type, is_last_stop)
       VALUES (?, ?, ?, ?, ?, 0)`
    );
    streamCsvLinesFromZip(zip, "stop_times.txt", (cols, idx) => {
      const tripId = (cols[idx.trip_id] || "").trim();
      const stopId = (cols[idx.stop_id] || "").trim();
      if (!tripId || !stopId) return;
      const seq = Number.parseInt(cols[idx.stop_sequence] || "0", 10);
      const depStr = cols[idx.departure_time] || cols[idx.arrival_time] || "";
      const depSecs = gtfsTimeToSeconds(depStr);
      if (depSecs === null) return;
      const pickupType =
        idx.pickup_type !== undefined && cols[idx.pickup_type] !== ""
          ? Number.parseInt(cols[idx.pickup_type], 10)
          : 0;

      const prevMax = maxSeqByTrip.get(tripId);
      if (prevMax === undefined || seq > prevMax) {
        maxSeqByTrip.set(tripId, seq);
      }
      insertStopTime.run(tripId, stopId, seq, depSecs, pickupType);
    });

    // Build temp table of max_seq per trip to mark is_last_stop = 1 efficiently
    db.exec(`CREATE TEMP TABLE trip_max_seq (trip_id TEXT PRIMARY KEY, max_seq INTEGER);`);
    const insertMaxSeq = db.prepare(`INSERT INTO trip_max_seq (trip_id, max_seq) VALUES (?, ?)`);
    for (const [tripId, maxSeq] of maxSeqByTrip.entries()) {
      insertMaxSeq.run(tripId, maxSeq);
    }

    db.exec(`
      CREATE INDEX idx_stop_times_trip ON stop_times(trip_id);
      UPDATE stop_times
      SET is_last_stop = 1
      WHERE EXISTS (
        SELECT 1 FROM trip_max_seq m
        WHERE m.trip_id = stop_times.trip_id
          AND m.max_seq = stop_times.stop_sequence
      );
      DROP TABLE trip_max_seq;
    `);

    db.exec(`
      CREATE INDEX idx_stops_code ON stops(stop_code);
      CREATE INDEX idx_stops_name ON stops(stop_name);
      CREATE INDEX idx_cal_dates_date ON calendar_dates(date);
      CREATE INDEX idx_trips_service ON trips(service_id);
      CREATE INDEX idx_trips_route ON trips(route_id);
      CREATE INDEX idx_stop_times_stop_dep ON stop_times(stop_id, departure_secs);
    `);

    // Precompute stop_routes summary (excluding terminal arrivals and pickup_type = 1)
    db.exec(`
      INSERT OR IGNORE INTO stop_routes (stop_id, route_id, direction_id, sample_headsign)
      SELECT st.stop_id, t.route_id, t.direction_id, MAX(t.trip_headsign)
      FROM stop_times st
      JOIN trips t ON t.trip_id = st.trip_id
      WHERE st.is_last_stop = 0 AND st.pickup_type != 1
      GROUP BY st.stop_id, t.route_id, t.direction_id;
    `);

    const insertMeta = db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)`);
    insertMeta.run("version", String(version));
    insertMeta.run("synced_at", new Date().toISOString());

    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    db.close();
    throw err;
  }

  db.close();
}

class GtfsStore {
  constructor(config) {
    this.config = config;
    this.db = null;
    this.version = null;
    this.syncedAt = null;
    this._syncPromise = null;
  }

  openExistingIfPresent() {
    if (fs.existsSync(this.config.dbPath)) {
      this._openReadHandle();
      return true;
    }
    return false;
  }

  _openReadHandle() {
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // ignore
      }
      this.db = null;
    }
    const db = new DatabaseSync(this.config.dbPath, { open: true, readOnly: true });
    const rows = db.prepare("SELECT key, value FROM meta").all();
    const meta = {};
    for (const r of rows) meta[r.key] = r.value;
    this.db = db;
    this.version = meta.version || null;
    this.syncedAt = meta.synced_at || null;
  }

  async syncIfNeeded({ force = false } = {}) {
    if (this._syncPromise) return this._syncPromise;
    this._syncPromise = this._doSync({ force }).finally(() => {
      this._syncPromise = null;
    });
    return this._syncPromise;
  }

  async _doSync({ force }) {
    fs.mkdirSync(this.config.dataDir, { recursive: true });

    const verRes = await fetch(this.config.gtfsVersionUrl, {
      headers: { "User-Agent": this.config.userAgent },
    });
    if (!verRes.ok) {
      throw new Error(`GTFS version check failed: HTTP ${verRes.status}`);
    }
    const remoteVersion = (await verRes.text()).trim();
    if (!force && this.db && this.version && this.version === remoteVersion) {
      return { updated: false, version: this.version };
    }

    const zipRes = await fetch(this.config.gtfsZipUrl, {
      headers: { "User-Agent": this.config.userAgent },
    });
    if (!zipRes.ok) {
      throw new Error(`GTFS zip download failed: HTTP ${zipRes.status}`);
    }
    const zipBuffer = Buffer.from(await zipRes.arrayBuffer());
    const tmpPath = `${this.config.dbPath}.tmp`;

    buildDatabaseFromZip(zipBuffer, tmpPath, remoteVersion);

    if (this.db) {
      try {
        this.db.close();
      } catch {
        // ignore
      }
      this.db = null;
    }
    fs.renameSync(tmpPath, this.config.dbPath);
    this._openReadHandle();
    return { updated: true, version: this.version };
  }

  close() {
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // ignore
      }
      this.db = null;
    }
  }
}

module.exports = {
  GtfsStore,
  buildDatabaseFromZip,
  parseCsvLine,
};
