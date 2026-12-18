// assessment.js: Tab 2, hypothetical wildfire impact assessment.
// A finished polygon starts the assessment automatically:
//   - buildings, roads, hospitals and schools in assessment.worker.js (shown as soon as ready)
//   - population (optional) in a separate, cancellable job (population.js)
// Historical hotspot data is never sent to either worker. Layer visibility plays no part.
/* global ol, $, APP_CONFIG, AssessmentCore, App */
(function () {
  'use strict';
  var CFG = APP_CONFIG;
  var gate = AssessmentCore.createRunGate();
  var worker = new Worker('./js/assessment.worker.js');
  var dataBase = new URL('./', document.baseURI).href;
  var run = null;            // { runId, aoi, economic, facilities, population }
  var active = false;

  // ---------------------------------------------------------------- highlight layers
  var hlBuildings = new ol.layer.VectorImage({
    source: new ol.source.Vector(),
    style: new ol.style.Style({
      fill: new ol.style.Fill({ color: 'rgba(240, 140, 0, 0.85)' }),
      stroke: new ol.style.Stroke({ color: '#c2410c', width: 0.8 })
    }),
    visible: false
  });
  var hlRoads = new ol.layer.VectorImage({
    source: new ol.source.Vector(),
    style: new ol.style.Style({ stroke: new ol.style.Stroke({ color: '#8b1a1a', width: 3 }) }),
    visible: false
  });
  hlBuildings.setZIndex(40);
  hlRoads.setZIndex(41);
  App.map.addLayer(hlBuildings);
  App.map.addLayer(hlRoads);

  function clearHighlights() {
    hlBuildings.getSource().clear();
    hlRoads.getSource().clear();
    App.layers.facilities.getSource().getFeatures().forEach(function (f) { f.unset('exposed', true); });
    App.layers.facilities.changed();
  }

  function showHighlights(result) {
    var fmt = App.geojson;
    hlBuildings.getSource().addFeatures(result.highlights.buildings.map(function (g) {
      return new ol.Feature(fmt.readGeometry(g, App.TO_MAP));
    }));
    hlRoads.getSource().addFeatures(result.highlights.roads.map(function (coords) {
      return new ol.Feature(new ol.geom.LineString(coords).transform('EPSG:4326', 'EPSG:3857'));
    }));
    if (result.highlights.truncated) console.info('[assessment] highlight drawing limited to ' + CFG.HIGHLIGHT_LIMIT + ' pieces (calculation used every feature)');
    var keys = {};
    (result.facilities.keys || []).forEach(function (k) { keys[k] = true; });
    App.layers.facilities.getSource().getFeatures().forEach(function (f) {
      var k = f.get('fclass') + '|' + (f.get('osm_type') || '') + '|' + f.get('osm_id');
      f.set('exposed', !!keys[k], true);
    });
    App.layers.facilities.changed();
  }

  // ---------------------------------------------------------------- panel states
  function warn(text) { $('#assess-warning').text(text || '').prop('hidden', !text); }

  function showStart() {
    $('#assess-start').prop('hidden', false);
    $('#assess-loading, #assess-results').prop('hidden', true);
  }
  function showLoading() {
    $('#assess-start, #assess-results').prop('hidden', true);
    $('#assess-loading').prop('hidden', false);
  }

  function setValue($el, text, isState) {
    $el.text(text).toggleClass('text-state', !!isState);
  }

  function renderResults() {
    var r = run;
    var e = r.economic, f = r.facilities;
    $('#assess-start, #assess-loading').prop('hidden', true);
    $('#assess-results').prop('hidden', false);

    // economic loss (USD only)
    if (!e.available) {
      setValue($('#value-loss'), 'Incomplete data', true);
      $('#loss-flag').prop('hidden', true);
    } else {
      setValue($('#value-loss'), AssessmentCore.formatUsd(e.totalUsd), false);
      $('#loss-flag').text('Partial estimate').prop('hidden', !e.partial);
    }

    // population: shown only when verified for this polygon; otherwise absent
    var pop = r.population;
    if (App.population.enabled && pop && pop.ok) {
      $('#value-population').text(AssessmentCore.formatCount(pop.total) + ' people');
      $('#metric-population').prop('hidden', false);
    } else {
      $('#value-population').text('');
      $('#metric-population').prop('hidden', true);
    }

    // hospitals and schools
    if (!f.available) {
      setValue($('#value-hospitals'), 'Data unavailable', true);
      setValue($('#value-schools'), 'Data unavailable', true);
    } else {
      setValue($('#value-hospitals'), AssessmentCore.formatCount(f.counts.hospital), false);
      setValue($('#value-schools'), AssessmentCore.formatCount(f.counts.school), false);
    }

    $('#btn-export, #btn-export-geojson').prop('disabled', !(e.available && f.available));
  }

  // ---------------------------------------------------------------- run an assessment
  App.onPerimeter = function (feature) {
    var geom = App.geojson.writeGeometryObject(feature.getGeometry(), App.TO_MAP);
    var check = AssessmentCore.validateAoi(geom);
    clearHighlights();
    if (!check.valid) {
      console.warn('[assessment] invalid polygon:', check.reason);
      gate.cancel();
      App.population.cancel();
      run = null;
      App.draw.clear();
      showStart();
      warn(check.reason === 'self-intersecting'
        ? 'The polygon crosses itself. Please draw it again.'
        : 'The polygon is not valid. Please draw it again.');
      return;
    }
    warn('');
    var runId = gate.next();
    run = { runId: runId, aoi: geom, startedAt: new Date(), economic: null, facilities: null, population: null };
    showLoading();
    worker.postMessage({ type: 'assess', runId: runId, aoi: geom, dataBase: dataBase, highlightLimit: CFG.HIGHLIGHT_LIMIT });
    if (App.population.enabled) {
      App.population.start(runId, geom, function (result) {
        if (!run || !gate.isCurrent(runId)) return;            // stale
        if (!result.ok) console.warn('[population] omitted for this polygon:', result.reason);
        run.population = result;
        if (run.economic) renderResults();
      });
    }
  };

  worker.onmessage = function (evt) {
    var msg = evt.data;
    if (!run || !gate.isCurrent(msg.runId)) return;              // late result of an older polygon
    if (msg.type === 'error') {
      console.error('[assessment] worker error:', msg.message);
      run.economic = { available: false };
      run.facilities = { available: false };
      renderResults();
      return;
    }
    if (msg.type !== 'result') return;
    var res = msg.result;
    run.economic = res.economic;
    run.facilities = res.facilities;
    run.coverage = res.coverage;
    var unknown = Object.keys(res.economic.unknownClasses || {});
    if (unknown.length) console.info('[assessment] road classes without a configured width (default ' + CFG.DEFAULT_ROAD_WIDTH_M + ' m):', res.economic.unknownClasses);
    if (res.economic.failedTiles || res.economic.failedFeatures) {
      console.warn('[assessment] partial: failed tiles ' + res.economic.failedTiles + ', failed geometries ' + res.economic.failedFeatures);
    }
    if (res.coverage === 'none') warn('The polygon is outside the data coverage.');
    else if (res.coverage === 'partial') warn('Part of the polygon is outside the data coverage. Results cover the covered part only.');
    else if (res.coverage === 'unknown') warn('Data coverage could not be checked.');
    showHighlights(res);
    renderResults();
  };
  worker.onerror = function (err) { console.error('[assessment] worker failed to start', err.message || err); };

  // ---------------------------------------------------------------- clear
  function clearAll() {
    gate.cancel();
    worker.postMessage({ type: 'cancel', runId: -1 });
    App.population.cancel();
    run = null;
    App.draw.clear();
    clearHighlights();
    warn('');
    showStart();
    App.closePopup();
  }

  // ---------------------------------------------------------------- export
  function download(name, text, type) {
    var blob = new Blob([text], { type: type + ';charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }
  function exportRow() {
    return {
      economicLossUsd: run.economic.totalUsd,
      population: App.population.enabled ? run.population : null,
      hospitals: run.facilities.counts.hospital,
      schools: run.facilities.counts.school
    };
  }
  $('#btn-export').on('click', function () {
    if (!run || !run.economic || !run.economic.available) return;
    download('wildfire_assessment.csv', AssessmentCore.toCsv(exportRow()), 'text/csv');
  });
  $('#btn-export-geojson').on('click', function () {
    if (!run || !run.economic || !run.economic.available) return;
    var row = AssessmentCore.summaryRow(exportRow());
    var props = {
      assessment_timestamp_utc: run.startedAt.toISOString(),
      economic_loss_usd: row.economic_loss_usd,
      economic_loss_usd_unrounded: run.economic.totalUsd,
      economic_loss_partial: !!run.economic.partial,
      data_coverage: run.coverage
    };
    if (row.exposed_population !== undefined) {
      props.exposed_population = row.exposed_population;
      props.population_source = 'GHS-POP R2023A epoch 2020 (people per cell), area-weighted';
    }
    props.hospital_count = row.hospital_count;
    props.school_count = row.school_count;
    props.assumptions = {
      idr_per_usd: CFG.IDR_PER_USD + ' (provisional, not a verified official rate)',
      building_cost_idr_per_m2: CFG.BUILDING_COST_IDR_PER_M2,
      building_floors: CFG.BUILDING_FLOORS,
      road_cost_idr_per_m2: CFG.ROAD_COST_IDR_PER_M2,
      damage_ratio: CFG.DAMAGE_RATIO,
      road_widths_m: CFG.ROAD_WIDTHS_M,
      default_road_width_m: CFG.DEFAULT_ROAD_WIDTH_M
    };
    var fc = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: props, geometry: run.aoi }] };
    download('wildfire_assessment.geojson', JSON.stringify(fc, null, 1), 'application/geo+json');
  });

  // ---------------------------------------------------------------- buttons
  $('#btn-draw').on('click', function () { warn(''); App.draw.start(); });
  $('#btn-draw-again').on('click', function () { App.draw.start(); });
  $('#btn-clear, #btn-clear-results, #btn-clear-loading').on('click', clearAll);

  App.assessment = {
    setActive: function (on) {
      active = on;
      hlBuildings.setVisible(on);
      hlRoads.setVisible(on);
      App.draw.setVisible(on);
      if (!on) App.draw.cancel();
    },
    // used by the browser end-to-end check: run the same path as a drawn polygon
    runForGeometry: function (lonLatRing) {
      var poly = new ol.geom.Polygon([lonLatRing]).transform('EPSG:4326', 'EPSG:3857');
      var feature = new ol.Feature(poly);
      App.draw.source.clear();
      App.draw.source.addFeature(feature);
      App.onPerimeter(feature);
    },
    current: function () { return run; }
  };
})();
