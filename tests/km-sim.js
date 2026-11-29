#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO_ROOT = path.resolve(__dirname, '..');
const USERSCRIPT_PATH = path.join(REPO_ROOT, 'smartbase-quickfill.user.js');
const JAVA_SERVICE_PATH = path.join(
  REPO_ROOT,
  'android-app',
  'app',
  'src',
  'il',
  'smartbase',
  'quickfill',
  'TripForegroundService.java'
);

// ---------------------------------------------------------------------------
// 1. Load production haversineMeters + processTripLocationFix from userscript
// ---------------------------------------------------------------------------
function loadTripKmEngine() {
  const src = fs.readFileSync(USERSCRIPT_PATH, 'utf8');
  const startMarker = '  const TRIP_MAX_ACCURACY_METERS =';
  const endMarker = '  function loadBrowserTrip()';
  const startIdx = src.indexOf(startMarker);
  const endIdx = src.indexOf(endMarker, startIdx);
  assert(startIdx !== -1 && endIdx !== -1, 'Could not locate trip km engine in smartbase-quickfill.user.js');

  const snippet = src.slice(startIdx, endIdx);
  const sandbox = { Date, Math, Number };
  vm.runInNewContext(
    `${snippet}\nthis.exports = { haversineMeters, processTripLocationFix, TRIP_MAX_ACCURACY_METERS, TRIP_MIN_STATIONARY_METERS, TRIP_LOW_SPEED_THRESHOLD_MPS, TRIP_LOW_SPEED_STANDSTILL_FIXES };`,
    sandbox
  );
  return sandbox.exports;
}

// ---------------------------------------------------------------------------
// 2. Helpers: deterministic PRNG, geodesic offset, GPX builder & parser
// ---------------------------------------------------------------------------
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function offsetLatLng(lat, lng, northMeters, eastMeters) {
  const R = 6371000;
  const dLat = (northMeters / R) * (180 / Math.PI);
  const dLng = (eastMeters / (R * Math.cos((lat * Math.PI) / 180))) * (180 / Math.PI);
  return { lat: lat + dLat, lng: lng + dLng };
}

function buildCurvedGpxTrack(totalMeters, segmentMeters, intervalSec) {
  const startLat = 32.0853;
  const startLng = 34.7818;
  const startTimeMs = Date.UTC(2026, 10, 29, 8, 0, 0);
  const steps = Math.round(totalMeters / segmentMeters);

  let curLat = startLat;
  let curLng = startLng;
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="km-sim">',
    '  <trk><name>10km Simulated Route</name><trkseg>'
  ];

  for (let i = 0; i <= steps; i++) {
    const tIso = new Date(startTimeMs + i * intervalSec * 1000).toISOString();
    lines.push(`    <trkpt lat="${curLat.toFixed(7)}" lon="${curLng.toFixed(7)}"><time>${tIso}</time></trkpt>`);
    if (i < steps) {
      // Gentle S-curve bearing between 15 deg and 75 deg
      const headingRad = ((45 + 30 * Math.sin((i / steps) * Math.PI * 2)) * Math.PI) / 180;
      const north = Math.cos(headingRad) * segmentMeters;
      const east = Math.sin(headingRad) * segmentMeters;
      const next = offsetLatLng(curLat, curLng, north, east);
      curLat = next.lat;
      curLng = next.lng;
    }
  }

  lines.push('  </trkseg></trk>', '</gpx>');
  return lines.join('\n');
}

function parseGpxTrackpoints(gpxXml) {
  const pts = [];
  const re = /<trkpt\s+lat="([^"]+)"\s+lon="([^"]+)"[^>]*>\s*<time>([^<]+)<\/time>\s*<\/trkpt>/g;
  let m;
  while ((m = re.exec(gpxXml)) !== null) {
    pts.push({
      latitude: parseFloat(m[1]),
      longitude: parseFloat(m[2]),
      timestamp: Date.parse(m[3])
    });
  }
  return pts;
}

function createFreshTrip() {
  return {
    active: true,
    startTimeMs: Date.UTC(2026, 10, 29, 8, 0, 0),
    lastMoveMs: Date.UTC(2026, 10, 29, 8, 0, 0),
    totalMeters: 0,
    startOdo: 100000,
    lastLat: null,
    lastLng: null,
    lastFixTimeMs: null,
    lowSpeedStreak: 0,
    fixesReceived: 0,
    fixesRejectedAccuracy: 0,
    fixesRejectedStationary: 0,
    metersAdded: 0,
    idleAlertShown: false
  };
}

// ---------------------------------------------------------------------------
// 3. Run all verification tests
// ---------------------------------------------------------------------------
const engine = loadTripKmEngine();
const { haversineMeters, processTripLocationFix } = engine;
let passed = 0;

function runTest(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

// Test 1: Acceptance check (a) - 15 minutes stationary indoors adds 0.0 km
runTest('Acceptance (a): 15 min stationary indoors adds 0.0 km', () => {
  const rand = mulberry32(42);
  const bt = createFreshTrip();
  const baseLat = 32.0853;
  const baseLng = 34.7818;
  const t0 = bt.startTimeMs;

  // 180 fixes at 5s interval = 15 minutes
  for (let i = 0; i < 180; i++) {
    const isPoorIndoor = rand() < 0.45;
    const accuracy = isPoorIndoor ? 21 + rand() * 19 : 12 + rand() * 8; // 21-40m or 12-20m
    // Realistic indoor drift: small jitter initially, up to 18m wander after standstill sets in
    const maxJitter = i < 3 ? 8 : 18;
    const angle = rand() * Math.PI * 2;
    const radius = rand() * maxJitter;
    const pos = offsetLatLng(baseLat, baseLng, Math.cos(angle) * radius, Math.sin(angle) * radius);
    const speed = rand() * 0.45; // < 0.5 m/s while stationary

    processTripLocationFix(bt, {
      latitude: pos.lat,
      longitude: pos.lng,
      accuracy,
      speed,
      timestamp: t0 + i * 5000
    });
  }

  assert.strictEqual(bt.totalMeters, 0, `Expected 0m indoors, got ${bt.totalMeters}m`);
  assert.strictEqual(bt.metersAdded, 0, `Expected 0 metersAdded indoors, got ${bt.metersAdded}`);
  assert.strictEqual(bt.fixesReceived, 180, `Expected 180 fixesReceived, got ${bt.fixesReceived}`);
  assert(bt.fixesRejectedAccuracy > 0, 'Expected some poor-accuracy fixes to be rejected');
  assert(bt.fixesRejectedStationary > 0, 'Expected stationary fixes to be rejected');
  console.log(
    `   counters: received=${bt.fixesReceived}, rejAcc=${bt.fixesRejectedAccuracy}, rejStat=${bt.fixesRejectedStationary}, metersAdded=${bt.metersAdded}`
  );
});

// Test 2: Acceptance check (b) - 10.0 km GPX replay totals 9.8..10.2 km
runTest('Acceptance (b): 10.0 km GPX replay totals between 9.8 and 10.2 km', () => {
  const gpx = buildCurvedGpxTrack(10000, 100, 5); // 100 segments of 100m @ 5s (72 km/h)
  const pts = parseGpxTrackpoints(gpx);
  assert.strictEqual(pts.length, 101, 'Expected 101 trackpoints');

  // Verify ground-truth haversine length of generated GPX track
  let trueMeters = 0;
  for (let i = 1; i < pts.length; i++) {
    trueMeters += haversineMeters(pts[i - 1].latitude, pts[i - 1].longitude, pts[i].latitude, pts[i].longitude);
  }
  assert(Math.abs(trueMeters - 10000) < 5, `Ground truth GPX length should be ~10000m, got ${trueMeters.toFixed(2)}m`);

  // 2a: Standard GPX replay (no accuracy radius reported)
  const btGpx = createFreshTrip();
  for (const p of pts) {
    processTripLocationFix(btGpx, {
      latitude: p.latitude,
      longitude: p.longitude,
      accuracy: null,
      speed: 20,
      timestamp: p.timestamp
    });
  }
  const kmGpx = btGpx.totalMeters / 1000;
  assert(kmGpx >= 9.8 && kmGpx <= 10.2, `Expected GPX replay in [9.8, 10.2] km, got ${kmGpx.toFixed(3)} km`);
  assert.strictEqual(btGpx.fixesReceived, 101);
  assert.strictEqual(btGpx.fixesRejectedAccuracy, 0);
  assert.strictEqual(btGpx.fixesRejectedStationary, 0);
  assert(Math.abs(btGpx.metersAdded - btGpx.totalMeters) < 1e-6);

  // 2b: High-precision GPS replay (1.5m accuracy radius)
  const btHiAcc = createFreshTrip();
  for (const p of pts) {
    processTripLocationFix(btHiAcc, {
      latitude: p.latitude,
      longitude: p.longitude,
      accuracy: 1.5,
      speed: 20,
      timestamp: p.timestamp
    });
  }
  const kmHiAcc = btHiAcc.totalMeters / 1000;
  assert(kmHiAcc >= 9.8 && kmHiAcc <= 10.2, `Expected 1.5m-acc replay in [9.8, 10.2] km, got ${kmHiAcc.toFixed(3)} km`);

  // Informational diagnostic for typical 5m smartphone GPS accuracy under literal dist-accuracy formula
  const bt5m = createFreshTrip();
  for (const p of pts) {
    processTripLocationFix(bt5m, {
      latitude: p.latitude,
      longitude: p.longitude,
      accuracy: 5.0,
      speed: 20,
      timestamp: p.timestamp
    });
  }
  console.log(
    `   true=${(trueMeters / 1000).toFixed(3)} km | GPX(no-acc)=${kmGpx.toFixed(3)} km | acc=1.5m=${kmHiAcc.toFixed(3)} km | info acc=5m=${(bt5m.totalMeters / 1000).toFixed(3)} km`
  );
});

// Test 3: Filtering rules & accuracy subtraction formula
runTest('Filtering: accuracy > 20m, stationary floor max(12, acc), and max(0, dist - acc)', () => {
  const bt = createFreshTrip();
  const t0 = bt.startTimeMs;
  const p0 = { lat: 32.0853, lng: 34.7818 };

  // Fix 1: initial anchor (acc=10m)
  processTripLocationFix(bt, { latitude: p0.lat, longitude: p0.lng, accuracy: 10, speed: 5, timestamp: t0 });
  assert.strictEqual(bt.fixesReceived, 1);

  // Fix 2: accuracy 20.1m -> rejected by accuracy
  const pBad = offsetLatLng(p0.lat, p0.lng, 100, 0);
  processTripLocationFix(bt, { latitude: pBad.lat, longitude: pBad.lng, accuracy: 20.1, speed: 10, timestamp: t0 + 5000 });
  assert.strictEqual(bt.fixesRejectedAccuracy, 1);
  assert.strictEqual(bt.totalMeters, 0);

  // Fix 3: accuracy 15m, moved 14m (< max(12, 15) = 15m) -> rejected as stationary
  const pSmall = offsetLatLng(p0.lat, p0.lng, 14, 0);
  processTripLocationFix(bt, { latitude: pSmall.lat, longitude: pSmall.lng, accuracy: 15, speed: 3, timestamp: t0 + 10000 });
  assert.strictEqual(bt.fixesRejectedStationary, 1);
  assert.strictEqual(bt.totalMeters, 0);

  // Fix 4: accuracy 20m (boundary accepted), moved 50m -> adds 50 - 20 = 30m
  const pMove = offsetLatLng(p0.lat, p0.lng, 50, 0);
  const added = processTripLocationFix(bt, { latitude: pMove.lat, longitude: pMove.lng, accuracy: 20, speed: 10, timestamp: t0 + 15000 });
  assert(Math.abs(added - 30) < 0.2, `Expected ~30m added (50 - 20), got ${added}`);
  assert(Math.abs(bt.metersAdded - added) < 1e-6);
  assert.strictEqual(bt.fixesReceived, 4);
  assert.strictEqual(bt.fixesRejectedAccuracy, 1);
  assert.strictEqual(bt.fixesRejectedStationary, 1);
});

// Test 4: Standstill plausibility guard (3 consecutive fixes with speed < 0.5 m/s)
runTest('Plausibility guard: speed < 0.5 m/s for 3 consecutive fixes adds 0, resumes on movement', () => {
  const bt = createFreshTrip();
  const t0 = bt.startTimeMs;
  const p0 = { lat: 32.0853, lng: 34.7818 };

  // Anchor
  processTripLocationFix(bt, { latitude: p0.lat, longitude: p0.lng, accuracy: 5, speed: 0.2, timestamp: t0 });
  // 2nd low-speed fix (small jitter < 12m)
  const p1 = offsetLatLng(p0.lat, p0.lng, 4, 0);
  processTripLocationFix(bt, { latitude: p1.lat, longitude: p1.lng, accuracy: 5, speed: 0.1, timestamp: t0 + 5000 });
  // 3rd consecutive low-speed fix EVEN WITH 35m GPS drift -> must add 0
  const pDrift = offsetLatLng(p0.lat, p0.lng, 35, 0);
  const addedOn3rd = processTripLocationFix(bt, { latitude: pDrift.lat, longitude: pDrift.lng, accuracy: 5, speed: 0.49, timestamp: t0 + 10000 });
  assert.strictEqual(addedOn3rd, 0, '3rd consecutive low-speed fix must add 0');
  assert.strictEqual(bt.totalMeters, 0);
  assert.strictEqual(bt.lowSpeedStreak, 3);

  // 4th low-speed fix with 50m drift -> still 0
  const pDrift2 = offsetLatLng(p0.lat, p0.lng, 50, 0);
  const addedOn4th = processTripLocationFix(bt, { latitude: pDrift2.lat, longitude: pDrift2.lng, accuracy: 5, speed: 0.0, timestamp: t0 + 15000 });
  assert.strictEqual(addedOn4th, 0);
  assert.strictEqual(bt.totalMeters, 0);

  // Vehicle starts moving: speed >= 0.5 m/s resets streak and adds segment from p0
  const pDrive = offsetLatLng(p0.lat, p0.lng, 80, 0);
  const addedDrive = processTripLocationFix(bt, { latitude: pDrive.lat, longitude: pDrive.lng, accuracy: 5, speed: 8.0, timestamp: t0 + 25000 });
  assert.strictEqual(bt.lowSpeedStreak, 0);
  assert(Math.abs(addedDrive - 75) < 0.3, `Expected ~75m (80 - 5), got ${addedDrive}`);
});

// Test 5: Teleport spike rejection & legacy localStorage backward compatibility
runTest('Teleport spike rejection and legacy localStorage state compatibility', () => {
  // Legacy object saved before Task 2 (missing debug counters, lowSpeedStreak, lastFixTimeMs)
  const legacyBt = {
    active: true,
    startTimeMs: Date.UTC(2026, 10, 29, 8, 0, 0),
    lastMoveMs: Date.UTC(2026, 10, 29, 8, 0, 0),
    totalMeters: 500,
    lastLat: 32.0853,
    lastLng: 34.7818
  };

  // Normal 100m move with 5m accuracy -> adds ~95m without NaN
  const p1 = offsetLatLng(legacyBt.lastLat, legacyBt.lastLng, 100, 0);
  const added = processTripLocationFix(legacyBt, {
    latitude: p1.lat,
    longitude: p1.lng,
    accuracy: 5,
    speed: 15,
    timestamp: legacyBt.startTimeMs + 5000
  });
  assert(Number.isFinite(added) && Math.abs(added - 95) < 0.3);
  assert(Math.abs(legacyBt.totalMeters - (500 + added)) < 1e-6);
  assert.strictEqual(legacyBt.fixesReceived, 1);

  // 2000m teleport spike -> rejected
  const pSpike = offsetLatLng(legacyBt.lastLat, legacyBt.lastLng, 2000, 0);
  const addedSpike = processTripLocationFix(legacyBt, {
    latitude: pSpike.lat,
    longitude: pSpike.lng,
    accuracy: 5,
    speed: 20,
    timestamp: legacyBt.startTimeMs + 10000
  });
  assert.strictEqual(addedSpike, 0);

  // >55 m/s speed spike (300m in 3s = 100 m/s) -> rejected
  const pFast = offsetLatLng(legacyBt.lastLat, legacyBt.lastLng, 300, 0);
  const addedFast = processTripLocationFix(legacyBt, {
    latitude: pFast.lat,
    longitude: pFast.lng,
    accuracy: 5,
    speed: 20,
    timestamp: legacyBt.startTimeMs + 8000
  });
  assert.strictEqual(addedFast, 0);
});

// Test 6: Parity check against TripForegroundService.java
runTest('Java parity: TripForegroundService.java uses GPS-only and identical filtering/debug fields', () => {
  const javaSrc = fs.readFileSync(JAVA_SERVICE_PATH, 'utf8');
  assert(!javaSrc.includes('NETWORK_PROVIDER'), 'TripForegroundService.java must not register NETWORK_PROVIDER');
  assert(javaSrc.includes('LocationManager.GPS_PROVIDER'), 'TripForegroundService.java must register GPS_PROVIDER');
  assert(javaSrc.includes('MAX_ACCURACY_METERS = 20f'), 'Java MAX_ACCURACY_METERS must be 20f');
  assert(javaSrc.includes('MIN_STATIONARY_METERS = 12f'), 'Java MIN_STATIONARY_METERS must be 12f');
  assert(javaSrc.includes('LOW_SPEED_THRESHOLD_MPS = 0.5f'), 'Java LOW_SPEED_THRESHOLD_MPS must be 0.5f');
  assert(javaSrc.includes('LOW_SPEED_STANDSTILL_FIXES = 3'), 'Java LOW_SPEED_STANDSTILL_FIXES must be 3');
  assert(javaSrc.includes('Math.max(0f, rawDist - accuracy)'), 'Java must subtract accuracy and floor at 0');
  assert(javaSrc.includes('Math.max(MIN_STATIONARY_METERS, accuracy)'), 'Java stationary floor must be max(12, accuracy)');
  for (const field of ['fixesReceived', 'fixesRejectedAccuracy', 'fixesRejectedStationary', 'metersAdded']) {
    assert(javaSrc.includes(`obj.put("${field}"`), `getTripStateJson() must expose ${field}`);
  }
});

console.log(`\nAll ${passed} tests passed.`);
