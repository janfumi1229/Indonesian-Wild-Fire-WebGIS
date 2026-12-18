// population.js: the optional population query, separate from the cost analysis.
// When APP_CONFIG.POPULATION.enabled is false this module does nothing: no worker, no request,
// no interface element. Otherwise each assessment starts one cancellable job tied to its run id:
// a result is delivered only if it belongs to the current polygon and arrives before the deadline.
/* global APP_CONFIG, App */
(function () {
  'use strict';
  var CFG = APP_CONFIG.POPULATION;
  var worker = null;
  var current = null;          // { runId, deadline, timer, callback }

  function dropWorker() {
    if (worker) worker.terminate();
    worker = null;
  }

  function finish(result) {
    var job = current;
    if (!job) return;
    clearTimeout(job.timer);
    current = null;
    job.callback(result);
  }

  function getWorker() {
    if (!worker) {
      worker = new Worker('./js/population.worker.js');
      worker.onmessage = function (e) {
        var msg = e.data;
        // late or stale responses (after Clear or a newer polygon) are ignored
        if (!current || msg.runId !== current.runId) return;
        // browsers may delay timers (background tabs), so the deadline is checked here as well
        finish(Date.now() >= current.deadline ? { ok: false, reason: 'timeout' } : msg.result);
      };
      worker.onerror = function (err) {
        console.error('[population] worker error', err.message || err);
        dropWorker();
        finish({ ok: false, reason: 'worker' });
      };
    }
    return worker;
  }

  App.population = {
    enabled: !!CFG.enabled,
    // aoi: GeoJSON Polygon geometry in EPSG:4326
    start: function (runId, aoi, callback) {
      if (!CFG.enabled) return;
      this.cancel();
      current = { runId: runId, callback: callback, deadline: Date.now() + CFG.jobTimeoutMs };
      current.timer = setTimeout(function () {
        console.warn('[population] timed out; population omitted for this polygon');
        dropWorker();
        finish({ ok: false, reason: 'timeout' });
      }, CFG.jobTimeoutMs);
      getWorker().postMessage({ type: 'population', runId: runId, aoi: aoi,
        dataBase: new URL('./', document.baseURI).href });
    },
    // Clear or a new polygon: forget the job and stop the work that is still running
    cancel: function () {
      if (!current) return;
      clearTimeout(current.timer);
      current = null;
      dropWorker();
    }
  };
})();
