// assessment.worker.js: runs the building, road and facility analysis off the main thread,
// so drawing a large polygon never freezes the page.
// Message in:  { type: 'assess', runId, aoi (GeoJSON Polygon, EPSG:4326), dataBase, highlightLimit }
//              { type: 'cancel', runId }
// Message out: { type: 'progress' | 'result' | 'error', runId, ... } (only for the latest runId)
// The analysis itself is AssessmentCore.runAssessment (shared with the Node tests).
// Tiles stay cached between assessments; a newer runId stops an older job between tiles.
/* global importScripts, AssessmentCore, APP_CONFIG */
importScripts('../lib/turf.min.js', 'config.js', 'assessment-core.js');

var latestRun = 0;
var jsonCache = {};          // url -> Promise<json>
var tileCache = {};          // url -> decoded tile
var tileOrder = [];          // least recently used tile urls
var MAX_TILES = 400;

function fetchJson(url) {
  if (!jsonCache[url]) {
    jsonCache[url] = fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
      return r.json();
    }).catch(function (err) {
      delete jsonCache[url];               // allow a retry later
      throw err;
    });
  }
  return jsonCache[url];
}

function loadTile(url, decode, index) {
  if (tileCache[url]) {
    tileOrder.splice(tileOrder.indexOf(url), 1);
    tileOrder.push(url);
    return Promise.resolve(tileCache[url]);
  }
  return fetch(url).then(function (r) {
    if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
    return r.json();
  }).then(function (json) {
    var tile = decode(json, index);
    tileCache[url] = tile;
    tileOrder.push(url);
    while (tileOrder.length > MAX_TILES) delete tileCache[tileOrder.shift()];
    return tile;
  });
}

onmessage = function (e) {
  var msg = e.data;
  if (msg.type === 'cancel') { latestRun = msg.runId; return; }
  if (msg.type !== 'assess') return;
  var runId = msg.runId;
  latestRun = runId;
  var D = APP_CONFIG.DATA;
  function url(rel) { return new URL(rel, msg.dataBase).href; }

  var io = {
    json: function (name) { return fetchJson(url(D[name])); },
    tile: function (kind, key, index) {
      return kind === 'buildings'
        ? loadTile(url(D.buildingDir + key + '.json'), AssessmentCore.decodeBuildingTile, index)
        : loadTile(url(D.roadDir + key + '.json'), AssessmentCore.decodeRoadTile, index);
    },
    stale: function () { return runId !== latestRun; },
    progress: function (info) { postMessage({ type: 'progress', runId: runId, info: info }); },
    log: function (level) { console[level].apply(console, Array.prototype.slice.call(arguments, 1)); }
  };

  AssessmentCore.runAssessment(msg.aoi, io, { highlightLimit: msg.highlightLimit }).then(function (result) {
    if (result && runId === latestRun) postMessage({ type: 'result', runId: runId, result: result });
  }).catch(function (err) {
    console.error('[assessment] failed', err);
    if (runId === latestRun) postMessage({ type: 'error', runId: runId, message: String(err && err.message || err) });
  });
};
