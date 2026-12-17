const test = require("node:test");
const assert = require("node:assert/strict");
const { DEFAULT_CONFIG, clone } = require("../src/pkjs/defaults");
const {
  haversineMeters,
  classifyZone,
  selectActiveRule,
  isQuietHours,
} = require("../src/pkjs/rules");

// Build a local Date (year, month 1-12, day, hour, minute)
function localDate(y, m, d, hr, min) {
  return new Date(y, m - 1, d, hr, min, 0, 0);
}

test("classifyZone distinguishes home, work, other, and unknown", () => {
  const geo = DEFAULT_CONFIG.geofence;
  assert.equal(classifyZone({ lat: -34.9183, lon: 138.6176 }, geo), "home");
  assert.equal(classifyZone({ lat: -34.8705, lon: 138.5293 }, geo), "work");
  assert.equal(classifyZone({ lat: -34.95, lon: 138.65 }, geo), "other");
  assert.equal(classifyZone(null, geo), "unknown");
  assert.equal(classifyZone({ lat: -34.9183, lon: 138.6176 }, { enabled: false }), "unknown");
  assert.ok(haversineMeters(-34.9183, 138.6176, -34.8705, 138.5293) > 8000);
});

test("Rule 1: Weekday morning at home selects Adelaide Station (16490) incl. GRNG", () => {
  // Thu Dec 17 2026 07:45
  const res = selectActiveRule(DEFAULT_CONFIG, localDate(2026, 12, 17, 7, 45), "home");
  assert.equal(res.matchSource, "gps");
  assert.equal(res.rule.stopId, "16490");
  assert.deepEqual(res.rule.routes, ["OUTHA", "PTDOCK", "GRNG", "OSBORN"]);
  assert.equal(res.rule.walkMin, 15);
  // Next boundary should be 09:31 (end of 06:00-09:30 window)
  const boundaryDate = new Date(res.nextBoundaryEpoch * 1000);
  assert.equal(boundaryDate.getHours(), 9);
  assert.equal(boundaryDate.getMinutes(), 31);
});

test("Rule 2: Weekday afternoon at work selects St Clair -> City (18683)", () => {
  // Fri Dec 18 2026 17:10
  const res = selectActiveRule(DEFAULT_CONFIG, localDate(2026, 12, 18, 17, 10), "work");
  assert.equal(res.matchSource, "gps");
  assert.equal(res.rule.stopId, "18683");
  assert.deepEqual(res.rule.routes, ["OUTHA", "PTDOCK", "OSBORN"]);
  assert.equal(res.rule.walkMin, 7);
});

test("Rule 3: Tue/Thu at home (outside morning commute) selects 178 Out at Stop 2 NW (13231)", () => {
  // Thu Dec 17 2026 18:30
  const resThu = selectActiveRule(DEFAULT_CONFIG, localDate(2026, 12, 17, 18, 30), "home");
  assert.equal(resThu.matchSource, "gps");
  assert.equal(resThu.rule.stopId, "13231");
  assert.deepEqual(resThu.rule.routes, ["178", "178M", "178S"]);

  // Tue Dec 15 2026 11:00
  const resTue = selectActiveRule(DEFAULT_CONFIG, localDate(2026, 12, 15, 11, 0), "home");
  assert.equal(resTue.rule.stopId, "13231");
});

test("Rule 4: Other times at home (Mon/Wed/Fri/Weekend) select Stop 2 -> City (13214)", () => {
  // Wed Dec 16 2026 18:30
  const resWed = selectActiveRule(DEFAULT_CONFIG, localDate(2026, 12, 16, 18, 30), "home");
  assert.equal(resWed.matchSource, "gps");
  assert.equal(resWed.rule.stopId, "13214");
  assert.deepEqual(resWed.rule.routes, []);

  // Sat Dec 19 2026 08:00 (Rule 1 is Mon-Fri only -> falls through to Rule 4)
  const resSat = selectActiveRule(DEFAULT_CONFIG, localDate(2026, 12, 19, 8, 0), "home");
  assert.equal(resSat.rule.stopId, "13214");
});

test("GPS unavailable falls back to time-only matching cleanly", () => {
  // Fri 17:15 with GPS unknown -> matches Rule 2 (St Clair -> City) via time fallback
  const resAfternoon = selectActiveRule(DEFAULT_CONFIG, localDate(2026, 12, 18, 17, 15), "unknown");
  assert.equal(resAfternoon.matchSource, "time");
  assert.equal(resAfternoon.rule.stopId, "18683");

  // Tue 20:00 with GPS unknown -> matches Rule 3 (178 Out) via time fallback
  const resTueNight = selectActiveRule(DEFAULT_CONFIG, localDate(2026, 12, 15, 20, 0), "unknown");
  assert.equal(resTueNight.matchSource, "time");
  assert.equal(resTueNight.rule.stopId, "13231");
});

test("When GPS is at 'other' outside morning window, falls back cleanly", () => {
  const resOther = selectActiveRule(DEFAULT_CONFIG, localDate(2026, 12, 16, 17, 15), "other");
  assert.equal(resOther.matchSource, "fallback");
  assert.equal(resOther.rule.stopId, "13214");
});

test("isQuietHours handles overnight quiet window 23:30 - 05:30", () => {
  assert.equal(isQuietHours(DEFAULT_CONFIG, localDate(2026, 12, 16, 23, 45)), true);
  assert.equal(isQuietHours(DEFAULT_CONFIG, localDate(2026, 12, 17, 4, 15)), true);
  assert.equal(isQuietHours(DEFAULT_CONFIG, localDate(2026, 12, 17, 6, 0)), false);
  const cfg = clone(DEFAULT_CONFIG);
  cfg.polling.quietStart = "00:00";
  cfg.polling.quietEnd = "00:00";
  assert.equal(isQuietHours(cfg, localDate(2026, 12, 17, 2, 0)), false);
});
