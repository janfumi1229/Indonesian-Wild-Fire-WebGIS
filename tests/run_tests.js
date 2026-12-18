// run_tests.js: re-runnable numerical tests for the loss assessment.
//   node tests/run_tests.js
// Uses the website's own config.js and assessment-core.js (and the vendored Turf.js), so the
// constants and code under test are exactly those deployed. Synthetic data only.
'use strict';
const path = require('path');
const SRC = path.join(__dirname, '..', 'HW6', 'image', 'src');
const CONFIG = require(path.join(SRC, 'js', 'config.js'));
const C = require(path.join(SRC, 'js', 'assessment-core.js'));
const turf = require(path.join(SRC, 'lib', 'turf.min.js'));

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log('  ok   ' + name); }
  else { failed++; console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + detail : '')); }
}
function near(a, b, rel) { return Math.abs(a - b) <= (rel || 1e-9) * Math.max(1, Math.abs(b)); }
function section(t) { console.log('\n' + t); }

// a lon/lat rectangle as polygon coordinates
function rect(w, s, e, n) { return [[[w, s], [e, s], [e, n], [w, n], [w, s]]]; }
const X = 114.6, Y = -2.2;          // somewhere in Central Kalimantan

// ---------------------------------------------------------------- constants
section('Constants (config.js)');
check('E = 16,000 IDR/USD', CONFIG.IDR_PER_USD === 16000);
check('building 8,458,200 IDR/m2', CONFIG.BUILDING_COST_IDR_PER_M2 === 8458200);
check('road 1,042,290 IDR/m2', CONFIG.ROAD_COST_IDR_PER_M2 === 1042290);
check('building USD/m2 = 528.6375', CONFIG.BUILDING_COST_IDR_PER_M2 / CONFIG.IDR_PER_USD === 528.6375);
check('road USD/m2 = 65.143125', CONFIG.ROAD_COST_IDR_PER_M2 / CONFIG.IDR_PER_USD === 65.143125);
check('10 m road = 10,422,900 IDR/m', 10 * CONFIG.ROAD_COST_IDR_PER_M2 === 10422900);
check('5 m road = 5,211,450 IDR/m', 5 * CONFIG.ROAD_COST_IDR_PER_M2 === 5211450);
check('2 m road = 2,084,580 IDR/m', 2 * CONFIG.ROAD_COST_IDR_PER_M2 === 2084580);
check('floors = 1, damage ratio = 1', CONFIG.BUILDING_FLOORS === 1 && CONFIG.DAMAGE_RATIO === 1);
check('no 5.5 m width anywhere', Object.values(CONFIG.ROAD_WIDTHS_M).indexOf(5.5) < 0 && CONFIG.DEFAULT_ROAD_WIDTH_M === 5);

// ---------------------------------------------------------------- Test 1
section('Test 1 - building, 100 m2 inside');
check('100 m2 -> 52,863.75 USD', C.economicLoss(100, 0).totalUsd === 52863.75, C.economicLoss(100, 0).totalUsd);
{
  // a building fully inside the AOI contributes its whole geodesic footprint area
  const aoi = C.prepareAoi({ type: 'Polygon', coordinates: rect(X, Y, X + 0.01, Y + 0.01) });
  const b = rect(X + 0.004, Y + 0.004, X + 0.0041, Y + 0.0041);
  const ex = C.buildingExposure([b], aoi);
  const full = turf.area(turf.polygon(b));
  check('whole building inside: area = footprint area', ex && near(ex.area, full), ex && ex.area + ' vs ' + full);
  check('whole building cost = area * 528.6375', near(C.economicLoss(ex.area, 0).totalUsd, full * 528.6375));
}

// ---------------------------------------------------------------- Test 2
section('Test 2 - partially exposed building (30 of 100 m2)');
check('30 m2 -> 15,859.125 USD', C.economicLoss(30, 0).totalUsd === 15859.125, C.economicLoss(30, 0).totalUsd);
{
  const w = 0.0001;
  const b = rect(X, Y, X + w, Y + w);
  const aoi = C.prepareAoi({ type: 'Polygon', coordinates: rect(X - 0.01, Y - 0.01, X + 0.3 * w, Y + 0.01) });
  const ex = C.buildingExposure([b], aoi);
  const share = ex.area / turf.area(turf.polygon(b));
  check('clipped share = 0.30 (only the part inside is counted)', near(share, 0.3, 1e-7), share);
  check('partially exposed building is not counted whole', !ex.whole);
  // touching only
  const touch = C.prepareAoi({ type: 'Polygon', coordinates: rect(X - 0.01, Y - 0.01, X, Y + 0.01) });
  check('building touching the AOI boundary contributes zero', C.buildingExposure([b], touch) === null);
  const away = C.prepareAoi({ type: 'Polygon', coordinates: rect(X + 1, Y, X + 1.1, Y + 0.1) });
  check('building outside the AOI contributes zero', C.buildingExposure([b], away) === null);
  // hole: a courtyard is not floor area
  const outer = [[X, Y], [X + w, Y], [X + w, Y + w], [X, Y + w], [X, Y]];
  const hole = [[X + w / 4, Y + w / 4], [X + w / 4, Y + 3 * w / 4], [X + 3 * w / 4, Y + 3 * w / 4], [X + 3 * w / 4, Y + w / 4], [X + w / 4, Y + w / 4]];
  const inside = C.prepareAoi({ type: 'Polygon', coordinates: rect(X - 0.01, Y - 0.01, X + 0.01, Y + 0.01) });
  const exh = C.buildingExposure([[outer, hole]], inside);
  check('polygon with hole: hole excluded (75 % remains)', near(exh.area / turf.area(turf.polygon([outer])), 0.75, 1e-7));
  const cut = C.prepareAoi({ type: 'Polygon', coordinates: rect(X - 0.01, Y - 0.01, X + w / 2, Y + 0.01) });
  const exhc = C.buildingExposure([[outer, hole]], cut);
  check('polygon with hole, clipped through the hole', near(exhc.area / turf.area(turf.polygon([outer])), 0.375, 1e-7));
  // multipolygon: two parts, one inside, one outside
  const multi = [rect(X, Y, X + w, Y + w)[0], rect(X + 0.02, Y, X + 0.02 + w, Y + w)[0]].map(r => [r]);
  const exm = C.buildingExposure(multi, inside);
  check('multipolygon: only the inside part counts', near(exm.area, turf.area(turf.polygon(rect(X, Y, X + w, Y + w)))));
}

// ---------------------------------------------------------------- Tests 3-5
section('Tests 3-5 - roads (100 m inside the AOI)');
function roadUsd(cls, lengthM) { return C.economicLoss(0, lengthM * C.roadWidth(cls).width).totalUsd; }
check('primary 100 m -> 65,143.125 USD', roadUsd('primary', 100) === 65143.125, roadUsd('primary', 100));
check('secondary 100 m -> 32,571.5625 USD', roadUsd('secondary', 100) === 32571.5625, roadUsd('secondary', 100));
check('service 100 m -> 13,028.625 USD', roadUsd('service', 100) === 13028.625, roadUsd('service', 100));
check('width table: motorway/trunk/primary = 10', ['motorway', 'trunk', 'primary'].every(c => C.roadWidth(c).width === 10));
check('width table: 5 m classes', ['secondary', 'tertiary', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'unclassified'].every(c => C.roadWidth(c).width === 5));
check('width table: 2 m classes', ['residential', 'service', 'living_street', 'track'].every(c => C.roadWidth(c).width === 2));
check('class names are normalised (" Primary ")', C.roadWidth(' Primary ').width === 10);
check('footway/cycleway/steps/pedestrian/path/bridleway excluded', ['footway', 'cycleway', 'steps', 'pedestrian', 'path', 'bridleway'].every(c => C.roadWidth(c).excluded));
const unk = C.roadWidth('busway');
check('unknown motor class -> default 5 m, flagged', unk.width === 5 && unk.unknown === true);
{
  const aoi = C.prepareAoi({ type: 'Polygon', coordinates: rect(X + 0.25, Y - 0.1, X + 0.75, Y + 0.1) });
  const line = [[X, Y], [X + 1, Y]];
  const cut = C.roadExposure(line, aoi);
  const expect = turf.distance([X + 0.25, Y], [X + 0.75, Y], { units: 'meters' });
  check('road crossing the AOI: only the inside length', near(cut.lengthM, expect, 1e-9), cut.lengthM + ' vs ' + expect);
  check('road fully outside: 0', C.roadExposure([[X + 2, Y], [X + 3, Y]], aoi).lengthM === 0);
  const inner = [[X + 0.3, Y], [X + 0.4, Y + 0.05], [X + 0.5, Y]];
  check('road fully inside: whole length', near(C.roadExposure(inner, aoi).lengthM, turf.length(turf.lineString(inner), { units: 'meters' })));
  // concave (U-shaped) AOI: the road enters and leaves twice
  const U = [[[X, Y], [X + 0.3, Y], [X + 0.3, Y + 0.2], [X + 0.2, Y + 0.2], [X + 0.2, Y + 0.05], [X + 0.1, Y + 0.05], [X + 0.1, Y + 0.2], [X, Y + 0.2], [X, Y]]];
  const aoiU = C.prepareAoi({ type: 'Polygon', coordinates: U });
  const lat = Y + 0.1;
  const cutU = C.roadExposure([[X - 0.1, lat], [X + 0.4, lat]], aoiU);
  const expU = turf.distance([X, lat], [X + 0.1, lat], { units: 'meters' }) + turf.distance([X + 0.2, lat], [X + 0.3, lat], { units: 'meters' });
  check('concave AOI, road enters and leaves twice', near(cutU.lengthM, expU, 1e-9) && cutU.pieces.length === 2, cutU.lengthM + ' vs ' + expU);
  // no midpoint test on the whole feature: a road whose midpoint is outside still counts its inside part
  const bent = [[X + 0.5, Y], [X + 2, Y]];
  check('road with its midpoint outside still counts the inside part', near(C.roadExposure(bent, aoi).lengthM, turf.distance([X + 0.5, Y], [X + 0.75, Y], { units: 'meters' })));
  // multipart road handled as separate parts
  const p1 = C.roadExposure([[X, Y], [X + 0.5, Y]], aoi).lengthM, p2 = C.roadExposure([[X + 0.6, Y], [X + 1, Y]], aoi).lengthM;
  check('multipart road: parts add up', near(p1 + p2, turf.distance([X + 0.25, Y], [X + 0.5, Y], { units: 'meters' }) + turf.distance([X + 0.6, Y], [X + 0.75, Y], { units: 'meters' })));
}

// ---------------------------------------------------------------- Test 6
section('Test 6 - population (area-weighted cells)');
{
  // three cells of 0.001 degree in one row; AOI covers A 100 %, B 50 %, C 30 %
  const d = 0.001, x0 = X, y0 = Y;
  const aoiGeom = { type: 'Polygon', coordinates: [[[x0, y0], [x0 + 3 * d, y0], [x0 + 3 * d, y0 + 0.3 * d], [x0 + 2 * d, y0 + 0.3 * d], [x0 + 2 * d, y0 + 0.5 * d], [x0 + d, y0 + 0.5 * d], [x0 + d, y0 + d], [x0, y0 + d], [x0, y0]]] };
  const aoi = C.prepareAoi(aoiGeom);
  const win = { west: x0, north: y0 + d, dx: d, dy: d, width: 3, height: 1, data: Float64Array.from([100, 80, 60]), nodata: -200 };
  const res = C.populationInAoi(aoi, [win], 'count');
  check('100 + 40 + 18 = 158 people', res.ok && near(res.total, 158, 1e-9), res.total);
  check('rounded display 158', C.formatCount(res.total) === '158');
  check('cell fractions 1, 0.5, 0.3', near(C.cellFraction(aoi, x0, y0, x0 + d, y0 + d), 1) && near(C.cellFraction(aoi, x0 + d, y0, x0 + 2 * d, y0 + d), 0.5) && near(C.cellFraction(aoi, x0 + 2 * d, y0, x0 + 3 * d, y0 + d), 0.3));
  const nod = C.populationInAoi(aoi, [Object.assign({}, win, { data: Float64Array.from([100, -200, 60]) })], 'count');
  check('NoData inside the AOI -> no result (not zero)', nod.ok === false && nod.reason === 'nodata');
  const nan = C.populationInAoi(aoi, [Object.assign({}, win, { data: Float64Array.from([100, NaN, 60]) })], 'count');
  check('invalid value inside the AOI -> no result', nan.ok === false);
  const zero = C.populationInAoi(aoi, [Object.assign({}, win, { data: Float64Array.from([0, 0, 0]) })], 'count');
  check('valid zero population stays 0', zero.ok === true && zero.total === 0);
  // cropped product (cells outside Kalimantan are NoData and add nothing)
  const crop = { cropped: true };
  const cropPartial = C.populationInAoi(aoi, [Object.assign({}, win, { data: Float64Array.from([100, -200, 60]) })], 'count', crop);
  check('cropped: cells outside Kalimantan are skipped (100 + 18 = 118)', cropPartial.ok && near(cropPartial.total, 118, 1e-9), JSON.stringify(cropPartial));
  const cropNone = C.populationInAoi(aoi, [Object.assign({}, win, { data: Float64Array.from([-200, -200, -200]) })], 'count', crop);
  check('cropped: polygon entirely outside Kalimantan -> no result, not zero', cropNone.ok === false && cropNone.reason === 'outside');
  const cropZero = C.populationInAoi(aoi, [Object.assign({}, win, { data: Float64Array.from([0, -200, 0]) })], 'count', crop);
  check('cropped: valid zero inside Kalimantan stays 0', cropZero.ok === true && cropZero.total === 0);
  const cropBeyond = C.populationInAoi(aoi, [Object.assign({}, win, { width: 2, data: Float64Array.from([100, 80]) })], 'count', crop);
  check('cropped: part of the polygon beyond the provided tiles counts nothing (100 + 40)', cropBeyond.ok && near(cropBeyond.total, 140, 1e-9), JSON.stringify(cropBeyond));
  const cropBad = C.populationInAoi(aoi, [Object.assign({}, win, { data: Float64Array.from([100, NaN, 60]) })], 'count', crop);
  check('cropped: an invalid value (not NoData) is still a failure', cropBad.ok === false && cropBad.reason === 'nodata');
  const half = C.populationInAoi(aoi, [Object.assign({}, win, { width: 2, data: Float64Array.from([100, 80]) })], 'count');
  check('AOI beyond the raster coverage -> no result', half.ok === false && half.reason === 'coverage');
  // density product: persons/km2 * intersected km2
  const dens = C.populationInAoi(aoi, [Object.assign({}, win, { data: Float64Array.from([1000, 1000, 1000]) })], 'density_per_km2');
  const areaKm2 = turf.area(turf.polygon(aoiGeom.coordinates)) / 1e6;
  check('density grid: 1000/km2 * AOI km2', dens.ok && near(dens.total, 1000 * areaKm2, 1e-4), dens.total + ' vs ' + 1000 * areaKm2);
}

// ---------------------------------------------------------------- Test 7
section('Test 7 - hospitals and schools');
{
  const aoi = C.prepareAoi({ type: 'Polygon', coordinates: rect(X, Y, X + 0.1, Y + 0.1) });
  const feats = [];
  let id = 1;
  function poi(cls, lon, lat, extra) {
    feats.push({ type: 'Feature', properties: Object.assign({ fclass: cls, osm_id: String(id++), osm_type: 'node' }, extra || {}), geometry: { type: 'Point', coordinates: [lon, lat] } });
  }
  for (let i = 0; i < 3; i++) poi('hospital', X + 0.01 + i * 0.01, Y + 0.05);
  for (let i = 0; i < 2; i++) poi('hospital', X + 0.5 + i * 0.01, Y + 0.05);
  for (let i = 0; i < 5; i++) poi('school', X + 0.01 + i * 0.01, Y + 0.06);
  for (let i = 0; i < 4; i++) poi('school', X - 0.5 - i * 0.01, Y + 0.06);
  const others = ['clinic', 'pharmacy', 'doctors', 'university', 'college', 'kindergarten', 'place_of_worship', 'restaurant', 'shop', 'town_hall'];
  for (let i = 0; i < 20; i++) poi(others[i % others.length], X + 0.02 + i * 0.001, Y + 0.07);
  let r = C.countFacilities(feats, aoi).counts;
  check('hospitals = 3', r.hospital === 3, r.hospital);
  check('schools = 5', r.school === 5, r.school);
  check('other POIs ignored', Object.keys(r).length === 2);
  // duplicates, boundary, names, capitalisation
  const dup = feats.slice();
  dup.push(JSON.parse(JSON.stringify(feats[0])));                         // same OSM element twice
  dup.push({ type: 'Feature', properties: { fclass: ' Hospital ', osm_id: '900', osm_type: 'node', name: 'RS A' }, geometry: { type: 'Point', coordinates: [X, Y + 0.05] } });   // on the boundary
  dup.push({ type: 'Feature', properties: { fclass: 'school', osm_id: '901', osm_type: 'node', name: 'SD 1' }, geometry: { type: 'Point', coordinates: [X + 0.05, Y + 0.05] } });
  dup.push({ type: 'Feature', properties: { fclass: 'school', osm_id: '902', osm_type: 'node', name: 'SD 1' }, geometry: { type: 'Point', coordinates: [X + 0.051, Y + 0.05] } });
  dup.push({ type: 'Feature', properties: { amenity: 'school', osm_id: '903', osm_type: 'node' }, geometry: { type: 'Point', coordinates: [X + 0.052, Y + 0.05] } });
  r = C.countFacilities(dup, aoi).counts;
  check('duplicate record counted once; boundary point included', r.hospital === 4, r.hospital);
  check('same name, different OSM id: two facilities; amenity tag supported', r.school === 8, r.school);
}

// ---------------------------------------------------------------- Test 8
section('Test 8 - complete assessment and the result shown / exported');
{
  const money = C.economicLoss(100, 100 * C.roadWidth('primary').width);
  check('loss = 52,863.75 + 65,143.125 = 118,006.875 USD', money.totalUsd === 118006.875, money.totalUsd);
  check('display "$118,007"', C.formatUsd(money.totalUsd) === '$118,007', C.formatUsd(money.totalUsd));
  const base = { economicLossUsd: money.totalUsd, hospitals: 3, schools: 5 };
  const withPop = Object.assign({ population: { ok: true, total: 158 } }, base);
  check('enabled: four CSV columns', C.toCsv(withPop) === 'economic_loss_usd,exposed_population,hospital_count,school_count\r\n118007,158,3,5\r\n', JSON.stringify(C.toCsv(withPop)));
  check('enabled: display "158"', C.formatCount(158) === '158');
  const cases = {
    'population disabled': Object.assign({ population: null }, base),
    'timeout': Object.assign({ population: { ok: false, reason: 'timeout' } }, base),
    'NoData': Object.assign({ population: { ok: false, reason: 'nodata' } }, base),
    'unverified source': Object.assign({ population: { ok: false, reason: 'unverified' } }, base)
  };
  Object.keys(cases).forEach(k => {
    const csv = C.toCsv(cases[k]);
    check(k + ': exactly $118,007, 3, 5 and three CSV columns',
      csv === 'economic_loss_usd,hospital_count,school_count\r\n118007,3,5\r\n' && C.formatUsd(cases[k].economicLossUsd) === '$118,007', JSON.stringify(csv));
  });
  const zeroPop = Object.assign({ population: { ok: true, total: 0 } }, base);
  check('valid zero population is kept (0, not blank)', C.toCsv(zeroPop) === 'economic_loss_usd,exposed_population,hospital_count,school_count\r\n118007,0,3,5\r\n');
  // late response after redraw / clear
  const gate = C.createRunGate();
  const first = gate.next();
  const second = gate.next();
  check('late response of the first polygon is ignored after redraw', !gate.isCurrent(first) && gate.isCurrent(second));
  gate.cancel();
  check('response arriving after Clear is ignored', !gate.isCurrent(second));
}

// ---------------------------------------------------------------- population controller
section('Population controller - the real population.js with a fake worker and clock');
{
  const fs = require('fs'), vm = require('vm');
  const code = fs.readFileSync(path.join(SRC, 'js', 'population.js'), 'utf8');
  function load(enabled) {
    const env = { now: 1000, workers: [], timers: [] };
    class FakeWorker {
      constructor() { this.terminated = false; this.sent = []; env.workers.push(this); }
      postMessage(m) { this.sent.push(m); }
      terminate() { this.terminated = true; }
      reply(runId, result) { this.onmessage({ data: { runId, result } }); }
    }
    const ctx = {
      APP_CONFIG: { POPULATION: { enabled, jobTimeoutMs: 8000 } }, App: {}, Worker: FakeWorker, URL,
      document: { baseURI: 'http://example.test/site/' }, console: { warn() {}, error() {} },
      Date: { now: () => env.now },
      setTimeout: (fn) => env.timers.push(fn), clearTimeout: () => {}
    };
    vm.runInNewContext(code, ctx);
    env.pop = ctx.App.population;
    return env;
  }
  let got = [];
  let env = load(false);
  env.pop.start(1, {}, r => got.push(r));
  check('disabled: no worker is created, no request is sent', env.workers.length === 0 && got.length === 0);
  env = load(true); got = [];
  env.pop.start(1, {}, r => got.push(r));
  env.workers[0].reply(1, { ok: true, total: 158 });
  check('in-time answer is delivered', got.length === 1 && got[0].total === 158);
  env = load(true); got = [];
  env.pop.start(1, {}, r => got.push(r));
  env.timers[0]();
  check('timer fires at 8 s: omitted with reason timeout, worker stopped', got.length === 1 && got[0].reason === 'timeout' && env.workers[0].terminated);
  env = load(true); got = [];
  env.pop.start(1, {}, r => got.push(r));
  env.now += 8001;
  env.workers[0].reply(1, { ok: true, total: 158 });
  check('timer delayed by the browser: an answer after 8 s is still rejected', got.length === 1 && got[0].ok === false && got[0].reason === 'timeout');
  env = load(true); got = [];
  env.pop.start(1, {}, r => got.push(['first', r]));
  const old = env.workers[0];
  env.pop.start(2, {}, r => got.push(['second', r]));
  old.reply(1, { ok: true, total: 999 });
  check('redraw: the late answer for the first polygon is ignored', got.length === 0 && old.terminated);
  env.workers[1].reply(2, { ok: true, total: 0 });
  check('redraw: the second polygon receives its own valid zero', got.length === 1 && got[0][0] === 'second' && got[0][1].ok && got[0][1].total === 0);
  env = load(true); got = [];
  env.pop.start(1, {}, r => got.push(r));
  env.pop.cancel();
  env.workers[0].reply(1, { ok: true, total: 5 });
  check('Clear: an answer arriving afterwards is ignored', got.length === 0);
  env = load(true); got = [];
  env.pop.start(1, {}, r => got.push(r));
  env.workers[0].onerror({ message: 'boom' });
  check('worker failure: omitted', got.length === 1 && got[0].ok === false);
}

// ---------------------------------------------------------------- full pipeline on synthetic tiles
section('Pipeline - runAssessment on synthetic tiles (same code as the Web Worker)');
(async function () {
  const scale = 1e7, tileDeg = 0.05, unit = 500000;
  function enc(coords, tx, ty) {
    const ints = coords.map(c => [Math.round(c[0] * scale), Math.round(c[1] * scale)]);
    const out = [];
    ints.forEach((p, i) => {
      if (i === 0) out.push(p[0] - tx * unit, p[1] - ty * unit);
      else out.push(p[0] - ints[i - 1][0], p[1] - ints[i - 1][1]);
    });
    return out;
  }
  const x = 114.61, y = -2.21;                    // inside tile 2292_-45
  const tx = Math.floor(x / tileDeg), ty = Math.floor(y / tileDeg);
  const key = tx + '_' + ty;
  const bRing = rect(x, y, x + 0.0001, y + 0.0001)[0];
  const road = [[x - 0.001, y + 0.0005], [x + 0.002, y + 0.0005]];
  const aoiGeom = { type: 'Polygon', coordinates: rect(x - 0.0005, y - 0.0005, x + 0.0015, y + 0.0015) };
  const buildingTile = { x: tx, y: ty, b: [[0, [enc(bRing, tx, ty)]]] };
  const roadTile = { x: tx, y: ty, c: ['primary', 'footway'], n: [''], r: [[0, 1, 0, enc(road, tx, ty)], [1, 2, 0, enc(road, tx, ty)]] };
  const index = { tile_deg: tileDeg, scale: scale, tiles: { [key]: 1 } };
  const files = {
    coverage: { type: 'FeatureCollection', features: [turf.polygon(rect(110, -5, 119, 4))] },
    facilities: { type: 'FeatureCollection', features: [
      { type: 'Feature', properties: { fclass: 'hospital', osm_id: '1', osm_type: 'way_or_relation' }, geometry: { type: 'Point', coordinates: [x + 0.0003, y + 0.0003] } },
      { type: 'Feature', properties: { fclass: 'school', osm_id: '2', osm_type: 'way_or_relation' }, geometry: { type: 'Point', coordinates: [x + 0.0004, y + 0.0003] } },
      { type: 'Feature', properties: { fclass: 'clinic', osm_id: '3', osm_type: 'node' }, geometry: { type: 'Point', coordinates: [x + 0.0005, y + 0.0003] } }] },
    buildingIndex: index, roadIndex: index
  };
  function io(overrides) {
    return Object.assign({
      json: name => Promise.resolve(files[name]),
      tile: (kind, k, idx) => Promise.resolve(kind === 'buildings' ? C.decodeBuildingTile(buildingTile, idx) : C.decodeRoadTile(roadTile, idx)),
      stale: () => false
    }, overrides || {});
  }
  const res = await C.runAssessment(aoiGeom, io());
  const expArea = turf.area(turf.polygon([bRing]));
  const expLen = turf.distance([x - 0.0005, y + 0.0005], [x + 0.0015, y + 0.0005], { units: 'meters' });
  check('decoded tile building area', near(res.economic.buildingAreaM2, expArea, 1e-6), res.economic.buildingAreaM2 + ' vs ' + expArea);
  check('primary road clipped, footway ignored', near(res.economic.roadLengthM, expLen, 1e-6) && near(res.economic.roadSurfaceM2, expLen * 10, 1e-6), res.economic.roadLengthM + ' vs ' + expLen);
  check('USD = (area*8,458,200 + len*10*1,042,290) / 16,000', near(res.economic.totalUsd, (expArea * 8458200 + expLen * 10 * 1042290) / 16000, 1e-9));
  check('facilities 1 hospital, 1 school', res.facilities.counts.hospital === 1 && res.facilities.counts.school === 1);
  check('complete coverage, not partial', res.coverage === 'full' && res.economic.partial === false);
  // historical fires play no part: the io has no fire data at all, and the pipeline never asks for it
  const asked = [];
  await C.runAssessment(aoiGeom, io({ json: n => { asked.push(n); return Promise.resolve(files[n]); } }));
  check('pipeline reads no wildfire data', asked.every(n => !/fire/i.test(n)), asked.join(','));
  // missing road dataset -> no economic estimate (never a silent zero)
  const noRoads = await C.runAssessment(aoiGeom, io({ json: n => n === 'roadIndex' ? Promise.reject(new Error('404')) : Promise.resolve(files[n]) }));
  check('missing road data -> economic estimate unavailable', noRoads.economic.available === false);
  const failTile = await C.runAssessment(aoiGeom, io({ tile: (k, kk, idx) => k === 'roads' ? Promise.reject(new Error('timeout')) : Promise.resolve(C.decodeBuildingTile(buildingTile, idx)) }));
  check('failed tile -> partial estimate flag', failTile.economic.partial === true && failTile.economic.failedTiles === 1);
  const noPoi = await C.runAssessment(aoiGeom, io({ json: n => n === 'facilities' ? Promise.reject(new Error('404')) : Promise.resolve(files[n]) }));
  check('missing POI data -> facilities unavailable (not zero)', noPoi.facilities.available === false && noPoi.facilities.counts === null);
  const outside = await C.runAssessment({ type: 'Polygon', coordinates: rect(100, 10, 100.1, 10.1) }, io());
  check('AOI outside coverage -> no values', outside.coverage === 'none' && !outside.economic.available && !outside.facilities.available);
  const half = await C.runAssessment({ type: 'Polygon', coordinates: rect(118.9, 0, 119.1, 0.1) }, io());
  check('AOI partly outside coverage -> partial', half.coverage === 'partial' && half.economic.partial === true);
  let n = 0;
  const stopped = await C.runAssessment(aoiGeom, io({ stale: () => ++n > 1 }));
  check('a newer polygon stops the old run (no result)', stopped === null);
  const bad = C.validateAoi({ type: 'Polygon', coordinates: [[[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]]] });
  check('self-intersecting polygon rejected', bad.valid === false);

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(err => { console.error(err); process.exit(1); });
