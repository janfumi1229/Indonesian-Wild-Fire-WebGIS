// history.js: Tab 1, historical hotspot detections (August-October, 2022-2026).
// One WebGL point layer per year, loaded the first time it is switched on.
// The counts and charts come from data/fires/index.json, which scripts/build_data.py computes
// from the detection file; each year file is checked against it when it loads.
// Nothing in this file is used by the loss assessment.
/* global ol, $, Chart, APP_CONFIG, App */
(function () {
  'use strict';
  var CFG = APP_CONFIG;
  var years = {};          // year -> { info, layer, loaded, loading, visible }
  var index = null;
  var tabActive = true;
  var charts = {};

  function fmt(n) { return n.toLocaleString('en-US'); }

  // ---------------------------------------------------------------- layers
  function makeLayer(year) {
    var layer = new ol.layer.WebGLPoints({
      source: new ol.source.Vector(),
      style: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 1.8, 8, 2.6, 11, 4, 14, 6],
        'circle-fill-color': CFG.YEAR_COLORS[year],
        'circle-opacity': 0.85,
        'circle-stroke-color': 'rgba(255, 255, 255, 0.75)',
        'circle-stroke-width': 0.6
      },
      visible: false
    });
    layer.set('kind', 'fire');
    layer.setZIndex(60 + (year - 2020));
    App.map.addLayer(layer);
    return layer;
  }

  function loadYear(year) {
    var y = years[year];
    if (y.loaded || y.loading) return y.loading;
    setRowState(year, 'loading');
    y.loading = $.getJSON(CFG.DATA.fireDir + y.info.file).then(function (data) {
      var feats = new Array(data.count);
      for (var i = 0; i < data.count; i++) {
        var f = new ol.Feature(new ol.geom.Point(ol.proj.fromLonLat([data.lon[i], data.lat[i]])));
        f.set('t', data.t[i]);
        f.set('frp', data.frp[i]);
        f.set('lon', data.lon[i]);
        f.set('lat', data.lat[i]);
        feats[i] = f;
      }
      y.layer.getSource().addFeatures(feats);
      y.loaded = true;
      // the loaded file must agree with the index used by the charts
      if (data.count !== y.info.count || data.lon.length !== data.count) {
        console.warn('[history] count mismatch for ' + year + ': index ' + y.info.count + ', file ' + data.count);
        y.info.count = data.count;
        updateCharts();
      }
      setRowState(year, 'ready');
      applyVisibility();
    }, function () {
      console.error('[history] could not load ' + y.info.file);
      y.failed = true;
      y.loading = null;
      setRowState(year, 'unavailable');
    });
    return y.loading;
  }

  function applyVisibility() {
    Object.keys(years).forEach(function (yr) {
      var y = years[yr];
      if (y.layer) y.layer.setVisible(tabActive && y.visible && y.loaded);
    });
  }

  function setVisible(year, on) {
    var y = years[year];
    if (!y || !y.info || y.failed) return;
    y.visible = on;
    $('#year-' + year).prop('checked', on);
    if (on && !y.loaded) loadYear(year);
    applyVisibility();
    App.closePopup();
  }

  // ---------------------------------------------------------------- sidebar list
  function setRowState(year, s) {
    var $count = $('#year-row-' + year + ' .year-count');
    var y = years[year];
    if (s === 'loading') $count.html('<span class="loading-mini">Loading...</span>');
    else if (s === 'unavailable') {
      $('#year-row-' + year).addClass('unavailable').find('input').prop({ disabled: true, checked: false });
      $count.text('Data unavailable');
    } else $count.text(fmt(y.info.count));
  }

  function buildList() {
    var $list = $('#year-list').empty();
    CFG.FIRE_YEARS.forEach(function (year) {
      var info = index && index.years[String(year)];
      years[year] = { info: info, layer: info ? makeLayer(year) : null, visible: false };
      var $input = $('<input type="checkbox">').attr('id', 'year-' + year).prop('disabled', !info);
      var $row = $('<label class="year-row"></label>').attr('id', 'year-row-' + year).append(
        $input,
        $('<span class="year-dot"></span>').css('background', CFG.YEAR_COLORS[year]),
        $('<span class="year-label"></span>').text(year),
        $('<span class="year-count"></span>').text(info ? fmt(info.count) : 'Data unavailable'));
      if (!info) $row.addClass('unavailable');
      $input.on('change', function () { setVisible(year, this.checked); });
      $list.append($('<li></li>').append($row));
    });
  }

  // ---------------------------------------------------------------- charts
  function availableYears() {
    return CFG.FIRE_YEARS.filter(function (y) { return years[y] && years[y].info; });
  }
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  Chart.defaults.font.size = 11;
  Chart.defaults.color = '#646d70';

  function buildCharts() {
    var labels = CFG.FIRE_YEARS.map(String);
    var counts = CFG.FIRE_YEARS.map(function (y) { return years[y].info ? years[y].info.count : null; });
    charts.annual = new Chart(document.getElementById('chart-annual'), {
      type: 'bar',
      data: { labels: labels, datasets: [{ label: 'Hotspot detections', data: counts, backgroundColor: '#e8590c',
        hoverBackgroundColor: '#c2410c', borderRadius: 3, maxBarThickness: 28 }] },
      options: {
        maintainAspectRatio: false,
        animation: false,
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: { label: function (c) { return c.raw === null ? 'Data unavailable' : fmt(c.raw) + ' detections'; } } }
        },
        scales: {
          x: { grid: { display: false } },
          y: { beginAtZero: true, title: { display: true, text: 'Hotspot detections' },
               grid: { color: '#eceeed' }, ticks: { callback: function (v) { return v >= 1000 ? (v / 1000) + 'k' : v; } } }
        }
      }
    });
  }
  function updateCharts() {
    if (!charts.annual) return;
    charts.annual.data.datasets[0].data = CFG.FIRE_YEARS.map(function (y) { return years[y].info ? years[y].info.count : null; });
    charts.annual.update();
  }

  // ---------------------------------------------------------------- popup
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  App.describers.fire = function (f) {
    var d = new Date(f.get('t') * 60000);
    return {
      title: 'Hotspot detection',
      rows: [
        ['Observation date', d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate())],
        ['Observation time', pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ' UTC'],
        ['Latitude', f.get('lat').toFixed(5)],
        ['Longitude', f.get('lon').toFixed(5)],
        ['Fire radiative power', typeof f.get('frp') === 'number' ? f.get('frp').toFixed(2) + ' MW' : null]
      ]
    };
  };

  // ---------------------------------------------------------------- public
  App.history = {
    setActive: function (on) { tabActive = on; applyVisibility(); }
  };

  $('#fires-show-all').on('click', function () { availableYears().forEach(function (y) { setVisible(y, true); }); });
  $('#fires-hide-all').on('click', function () { availableYears().forEach(function (y) { setVisible(y, false); }); });

  $.getJSON(CFG.DATA.fireIndex).done(function (idx) {
    index = idx;
    buildList();
    buildCharts();
    var avail = availableYears();
    if (avail.length) setVisible(avail[avail.length - 1], true);     // latest year by default
  }).fail(function () {
    console.error('[history] fire index not found');
    buildList();
    buildCharts();
  });
})();
