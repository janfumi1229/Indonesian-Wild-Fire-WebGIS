// population.worker.js: exposed population for one AOI from the GHS-POP GeoTIFF tiles.
// Runs separately from the cost analysis, so costs and facility counts never wait for it.
// Message in:  { type: 'population', runId, aoi (GeoJSON Polygon, EPSG:4326), dataBase }
// Message out: { type: 'population', runId, result: { ok: true, total, cells } | { ok: false, reason } }
// Only the GeoTIFF tiles that intersect the AOI are requested; each request times out after
// APP_CONFIG.POPULATION.requestTimeoutMs. Any failure means "no population for this AOI".
// The data are cropped to Kalimantan (see data/population/index.json, "crop").
/* global importScripts, AssessmentCore, APP_CONFIG, GeoTIFF */
importScripts('../lib/turf.min.js', '../lib/geotiff.min.js', 'config.js', 'assessment-core.js');

var indexPromise = null;
var windowCache = {};       // tile file -> Promise<window>

function fetchWithTimeout(url, asJson) {
  var ctrl = new AbortController();
  var timer = setTimeout(function () { ctrl.abort(); }, APP_CONFIG.POPULATION.requestTimeoutMs);
  return fetch(url, { signal: ctrl.signal }).then(function (r) {
    if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
    return asJson ? r.json() : r.arrayBuffer();
  }).finally(function () { clearTimeout(timer); });
}

// One GeoTIFF tile as a raster window; georeferencing is read from the file itself
function loadWindow(url, expected) {
  if (!windowCache[url]) {
    windowCache[url] = fetchWithTimeout(url, false).then(function (buf) {
      return GeoTIFF.fromArrayBuffer(buf);
    }).then(function (tiff) {
      return tiff.getImage();
    }).then(function (image) {
      var origin = image.getOrigin(), res = image.getResolution();
      // the file must match the catalogue entry (same grid, same size)
      if (image.getWidth() !== expected.width || image.getHeight() !== expected.height ||
          Math.abs(origin[0] - expected.bbox[0]) > 1e-9 || Math.abs(origin[1] - expected.bbox[3]) > 1e-9) {
        throw new Error('tile georeferencing does not match index: ' + url);
      }
      var nodata = image.getGDALNoData();
      return image.readRasters({ interleave: true }).then(function (data) {
        return { west: origin[0], north: origin[1], dx: res[0], dy: -res[1],
                 width: image.getWidth(), height: image.getHeight(), data: data, nodata: nodata };
      });
    }).catch(function (err) {
      delete windowCache[url];
      throw err;
    });
  }
  return windowCache[url];
}

function boxesOverlap(a, b) { return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]; }

async function run(msg) {
  var D = APP_CONFIG.DATA;
  function url(rel) { return new URL(rel, msg.dataBase).href; }
  if (!indexPromise) {
    indexPromise = fetchWithTimeout(url(D.populationIndex), true).catch(function (e) { indexPromise = null; throw e; });
  }
  var index = await indexPromise;
  if (index.units !== 'count' && index.units !== 'density_per_km2') return { ok: false, reason: 'units' };
  var aoi = AssessmentCore.prepareAoi(msg.aoi);
  var b = aoi.bbox;
  // The product is cropped to Kalimantan: tiles without any Kalimantan cell do not exist, and
  // NoData cells lie outside Kalimantan. Only the part of the polygon inside Kalimantan counts.
  var needed = index.tiles.filter(function (t) { return boxesOverlap(t.bbox, b); });
  if (!needed.length) return { ok: false, reason: 'outside' };
  var windows = await Promise.all(needed.map(function (t) {
    return loadWindow(url(D.populationDir + t.file), t);
  }));
  return AssessmentCore.populationInAoi(aoi, windows, index.units, { cropped: !!index.crop });
}

onmessage = function (e) {
  var msg = e.data;
  if (msg.type !== 'population') return;
  run(msg).then(function (result) {
    postMessage({ type: 'population', runId: msg.runId, result: result });
  }).catch(function (err) {
    console.error('[population] failed', err);
    postMessage({ type: 'population', runId: msg.runId, result: { ok: false, reason: 'request' } });
  });
};
