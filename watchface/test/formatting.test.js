const test = require("node:test");
const assert = require("node:assert/strict");
const { DEFAULT_CONFIG } = require("../src/pkjs/defaults");
const { packTransitPayload, packDisplayPrefs } = require("../src/pkjs/rules");

test("packTransitPayload produces compact <550B JSON matching renderer.js schema", () => {
  const sampleApi = {
    alerts: [{ header: "Outer Harbor busier than usual" }],
    departures: Array.from({ length: 8 }, (_, idx) => ({
      route: idx % 2 === 0 ? "OUTHA" : "PTDOCK",
      routeType: 2,
      effectiveEpoch: 1797462000 + idx * 600,
      delaySec: idx * 60,
      isLive: idx < 3,
      isCanceled: idx === 2,
    })),
  };

  const rule = DEFAULT_CONFIG.rules[1];
  const packed = packTransitPayload(sampleApi, rule, "gps", 1797470400);
  assert.ok(Buffer.byteLength(packed, "utf8") <= 550, `Expected <=550B, got ${packed.length}`);

  const obj = JSON.parse(packed);
  assert.equal(obj.rule, "St Clair -> City");
  assert.equal(obj.walkMin, 7);
  assert.equal(obj.sprintMin, 2);
  assert.equal(obj.fastPoll, true);
  assert.equal(obj.src, "gps");
  assert.equal(obj.hasAlert, true);
  assert.equal(obj.nextBoundary, 1797470400);
  assert.ok(obj.deps.length >= 4 && obj.deps.length <= 6);
  assert.deepEqual(obj.deps[0], {
    r: "OUTHA",
    t: 2,
    e: 1797462000,
    d: 0,
    l: 1,
    c: 0,
  });
  assert.equal(obj.deps[2].c, 1);
});

test("packDisplayPrefs exports expected display and polling keys", () => {
  const prefs = JSON.parse(packDisplayPrefs(DEFAULT_CONFIG));
  assert.equal(prefs.theme, "dark");
  assert.equal(prefs.hourDotColor, "#FF5500");
  assert.equal(prefs.minuteDotColor, "#00FFFF");
  assert.equal(prefs.departureMode, "both");
  assert.equal(prefs.use24h, true);
  assert.equal(prefs.showDigitalTime, true);
  assert.equal(prefs.showHurry, true);
  assert.equal(prefs.fastMin, 2);
  assert.equal(prefs.normalMin, 5);
  assert.equal(prefs.tapToRefresh, true);
});
