const test = require("node:test");
const assert = require("node:assert/strict");
const {
  getAdelaideParts,
  addDaysYYYYMMDD,
  gtfsTimeToSeconds,
  serviceDateTimeToEpochSec,
} = require("../src/time");

test("gtfsTimeToSeconds parses standard and post-midnight >24:00 times", () => {
  assert.equal(gtfsTimeToSeconds("08:15:30"), 8 * 3600 + 15 * 60 + 30);
  assert.equal(gtfsTimeToSeconds("24:30:00"), 24 * 3600 + 30 * 60);
  assert.equal(gtfsTimeToSeconds("25:05:10"), 25 * 3600 + 5 * 60 + 10);
  assert.equal(gtfsTimeToSeconds("bad"), null);
});

test("addDaysYYYYMMDD performs calendar date arithmetic across month/year", () => {
  assert.equal(addDaysYYYYMMDD("20261231", 1), "20270101");
  assert.equal(addDaysYYYYMMDD("20260101", -1), "20251231");
  assert.equal(addDaysYYYYMMDD("20240228", 1), "20240229");
});

test("serviceDateTimeToEpochSec handles ACST (+09:30) and ACDT (+10:30)", () => {
  // July 15 2026 is ACST (+09:30) -> 08:00 Adelaide == 22:30 UTC July 14
  const acstEpoch = serviceDateTimeToEpochSec("20260715", 8 * 3600);
  const acstParts = getAdelaideParts(acstEpoch);
  assert.equal(acstParts.yyyymmdd, "20260715");
  assert.equal(acstParts.hours, 8);
  assert.equal(acstParts.minutes, 0);
  assert.equal(acstEpoch, Math.floor(Date.UTC(2026, 6, 14, 22, 30, 0) / 1000));

  // Dec 17 2026 is ACDT (+10:30) -> 08:00 Adelaide == 21:30 UTC Dec 16
  const acdtEpoch = serviceDateTimeToEpochSec("20261217", 8 * 3600);
  const acdtParts = getAdelaideParts(acdtEpoch);
  assert.equal(acdtParts.yyyymmdd, "20261217");
  assert.equal(acdtParts.hours, 8);
  assert.equal(acdtParts.minutes, 0);
  assert.equal(acdtEpoch, Math.floor(Date.UTC(2026, 11, 16, 21, 30, 0) / 1000));
});

test("serviceDateTimeToEpochSec handles DST spring-forward day (2026-10-04) via GTFS noon-12h rule", () => {
  // On 2026-10-04 Adelaide springs forward 02:00 ACST -> 03:00 ACDT.
  // Noon is in ACDT (+10:30), so service anchor is 2026-10-03 13:30 UTC.
  // 08:00 local = service anchor + 8h = 2026-10-03 21:30 UTC.
  const dstEpoch = serviceDateTimeToEpochSec("20261004", 8 * 3600);
  const parts = getAdelaideParts(dstEpoch);
  assert.equal(parts.yyyymmdd, "20261004");
  assert.equal(parts.hours, 8);
  assert.equal(parts.minutes, 0);
  assert.equal(parts.weekday, "sunday");
});

test("post-midnight GTFS 24:30:00 resolves to 00:30 AM next Adelaide morning", () => {
  const epoch = serviceDateTimeToEpochSec("20261217", 24 * 3600 + 30 * 60);
  const parts = getAdelaideParts(epoch);
  assert.equal(parts.yyyymmdd, "20261218");
  assert.equal(parts.hours, 0);
  assert.equal(parts.minutes, 30);
});
