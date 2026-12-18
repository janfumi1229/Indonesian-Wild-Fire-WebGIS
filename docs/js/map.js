// map.js: the single shared OpenLayers map, basemaps, reference and assessment layers,
// the floating layer control (one visibility state per tab), popups and the coordinate display.
// Display projection: EPSG:3857. Data files and Turf.js: EPSG:4326.
/* global ol, $, APP_CONFIG, AssessmentCore */
var App = window.App || (window.App = {});

(function () {
  'use strict';
  var CFG = APP_CONFIG;
  var D = CFG.DATA;
  var TO_MAP = { dataProjection: 'EPSG:4326', featureProjection: 'EPSG:3857' };
  var geojson = new ol.format.GeoJSON();
  App.TO_MAP = TO_MAP;
  App.geojson = geojson;

  // ---------------------------------------------------------------- view and map
  var view = new ol.View({
    center: ol.proj.fromLonLat(CFG.MAP_CENTER_LONLAT),
    zoom: CFG.MAP_ZOOM,
    minZoom: 4,
    maxZoom: 19
  });

  // "Reset map extent" button
  // (OpenLayers 10 controls are ES classes, so the control is a class extension)
  class ResetControl extends ol.control.Control {
    constructor() {
      var button = document.createElement('button');
      button.type = 'button';
      button.title = 'Reset map extent';
      button.setAttribute('aria-label', 'Reset map extent');
      button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11 12 4l9 7"/><path d="M5 10v10h14V10"/></svg>';
      var el = document.createElement('div');
      el.className = 'ol-reset ol-unselectable ol-control';
      el.appendChild(button);
      super({ element: el });
      button.addEventListener('click', function () {
        view.animate({ center: ol.proj.fromLonLat(CFG.MAP_CENTER_LONLAT), zoom: CFG.MAP_ZOOM, duration: 300 });
      });
    }
  }

  var map = new ol.Map({
    target: 'map',
    view: view,
    // double-click finishes a polygon, so it must not zoom
    interactions: ol.interaction.defaults.defaults({ doubleClickZoom: false }),
    controls: [
      new ol.control.Zoom(),
      new ResetControl(),
      new ol.control.ScaleLine({ units: 'metric' }),
      new ol.control.Attribution({ collapsible: false })
    ]
  });
  App.map = map;
  App.view = view;

  // ---------------------------------------------------------------- basemaps (no API keys)
  var basemaps = {
    // OpenStreetMap tiles with a CSS filter (see .basemap-light in style.css), as in HW6
    light: {
      title: 'Light',
      layer: new ol.layer.Tile({ className: 'basemap-light', source: new ol.source.OSM({ crossOrigin: 'anonymous' }) })
    },
    osm: {
      title: 'OpenStreetMap',
      layer: new ol.layer.Tile({ source: new ol.source.OSM({ crossOrigin: 'anonymous' }) })
    },
    satellite: {
      title: 'Satellite (Sentinel-2 cloudless 2016)',
      layer: new ol.layer.Tile({
        source: new ol.source.XYZ({
          url: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg',
          attributions: '<a href="https://s2maps.eu" target="_blank">Sentinel-2 cloudless - https://s2maps.eu</a> by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016)',
          maxZoom: 15, crossOrigin: 'anonymous'
        })
      })
    }
  };
  var currentBasemap = 'light';
  Object.keys(basemaps).forEach(function (k) {
    basemaps[k].layer.setZIndex(0);
    basemaps[k].layer.setVisible(k === currentBasemap);
    map.addLayer(basemaps[k].layer);
  });

  // ---------------------------------------------------------------- styles
  var provinceStyle = new ol.style.Style({
    stroke: new ol.style.Stroke({ color: '#5b4a7a', width: 1.6, lineDash: [6, 4] })
  });
  var buildingStyle = new ol.style.Style({
    fill: new ol.style.Fill({ color: 'rgba(205, 207, 203, 0.85)' }),
    stroke: new ol.style.Stroke({ color: '#a9aca8', width: 0.6 })
  });
  var roadStyles = {};
  function roadStyle(feature) {
    var w = AssessmentCore.roadWidth(feature.get('fclass')).width;
    var px = w >= 10 ? 2.6 : (w >= 5 ? 1.7 : 1);
    return roadStyles[px] || (roadStyles[px] = new ol.style.Style({
      stroke: new ol.style.Stroke({ color: '#8d9190', width: px })
    }));
  }

  // facility symbols (SVG drawn here, outline style)
  function svgIcon(body, color) {
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22">' +
      '<rect x="1" y="1" width="20" height="20" rx="4" fill="' + color + '" stroke="#fff" stroke-width="1.5"/>' + body + '</svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }
  var FACILITY_SYMBOLS = {
    hospital: { color: '#b3261e', src: svgIcon('<path d="M11 5.5v11M5.5 11h11" stroke="#fff" stroke-width="2.8" stroke-linecap="round"/>', '#b3261e') },
    school: { color: '#2e5f8a', src: svgIcon('<path d="M3.5 9.3 11 6l7.5 3.3L11 12.6z" fill="#fff"/><path d="M6.6 10.8v3.1c0 .9 2 1.9 4.4 1.9s4.4-1 4.4-1.9v-3.1" fill="none" stroke="#fff" stroke-width="1.5"/>', '#2e5f8a') }
  };
  App.FACILITY_SYMBOLS = FACILITY_SYMBOLS;
  var facilityStyleCache = {};
  function facilityStyle(feature, resolution) {
    var cls = feature.get('fclass');
    var exposed = !!feature.get('exposed');
    var zoom = view.getZoomForResolution(resolution);
    var scale = zoom < 11 ? 0.7 : 0.9;
    var key = cls + exposed + scale;
    if (!facilityStyleCache[key]) {
      var styles = [];
      if (exposed) {
        styles.push(new ol.style.Style({
          image: new ol.style.Circle({ radius: 15 * scale + 3, fill: new ol.style.Fill({ color: 'rgba(217, 72, 15, 0.25)' }),
            stroke: new ol.style.Stroke({ color: '#d9480f', width: 2.5 }) }),
          zIndex: 1
        }));
      }
      styles.push(new ol.style.Style({
        image: new ol.style.Icon({ src: FACILITY_SYMBOLS[cls].src, scale: exposed ? scale * 1.2 : scale }),
        zIndex: exposed ? 2 : 0
      }));
      facilityStyleCache[key] = styles;
    }
    return facilityStyleCache[key];
  }

  // ---------------------------------------------------------------- tiled vector sources
  // Buildings and the full road network come in 0.05-degree tiles (scripts/build_data.py).
  // The map loads only the tiles in view, and only when zoomed in (layer minZoom).
  function tiledSource(indexUrl, dir, decode, toFeature) {
    var index = null, loaded = {}, count = 0;
    var source = new ol.source.Vector({
      strategy: ol.loadingstrategy.bbox,
      loader: function (extent, resolution, projection, success, failure) {
        var ready = index ? Promise.resolve(index) : $.getJSON(indexUrl).then(function (j) { index = j; return j; });
        Promise.resolve(ready).then(function (idx) {
          var bbox = ol.proj.transformExtent(extent, 'EPSG:3857', 'EPSG:4326');
          var keys = AssessmentCore.tileKeysForBbox(bbox, idx.tile_deg).filter(function (k) { return idx.tiles[k] && !loaded[k]; });
          if (keys.length > 80) { success([]); return; }        // guard; layers are zoom-gated anyway
          if (count > 600) { source.clear(true); loaded = {}; count = 0; }   // keep memory bounded
          return Promise.all(keys.map(function (k) {
            loaded[k] = true;
            return $.getJSON(dir + k + '.json').then(function (json) {
              var feats = decode(json, idx).map(toFeature);
              source.addFeatures(feats);
              count++;
            }, function () { delete loaded[k]; console.error('[map] tile failed', dir + k); });
          })).then(function () { success([]); });
        }).catch(function (err) { console.error('[map] tile index', err); failure(); });
      }
    });
    return source;
  }
  var buildingSource = tiledSource(D.buildingIndex, D.buildingDir, AssessmentCore.decodeBuildingTile, function (b) {
    return new ol.Feature({ geometry: new ol.geom.MultiPolygon(b.coordinates).transform('EPSG:4326', 'EPSG:3857') });
  });
  var roadDetailSource = tiledSource(D.roadIndex, D.roadDir, AssessmentCore.decodeRoadTile, function (r) {
    return new ol.Feature({
      geometry: new ol.geom.LineString(r.coordinates).transform('EPSG:4326', 'EPSG:3857'),
      fclass: r.fclass, name: r.name
    });
  });

  // ---------------------------------------------------------------- layers
  function tag(layer, kind, z) { layer.set('kind', kind); layer.setZIndex(z); map.addLayer(layer); return layer; }
  var L = {
    landcover: tag(new ol.layer.Image({ opacity: 0.6, visible: false }), 'landcover', 10),
    population: tag(new ol.layer.Image({ opacity: 0.7, visible: false }), 'population', 11),
    provinces: tag(new ol.layer.Vector({
      source: new ol.source.Vector({ url: D.provinces, format: geojson }), style: provinceStyle, visible: false
    }), 'province', 20),
    buildings: tag(new ol.layer.Vector({
      source: buildingSource, style: buildingStyle, minZoom: CFG.BUILDING_MIN_ZOOM, visible: false
    }), 'building', 30),
    roadsOverview: tag(new ol.layer.VectorImage({
      source: new ol.source.Vector({ url: D.roadOverview, format: geojson }), style: roadStyle,
      maxZoom: CFG.ROAD_DETAIL_MIN_ZOOM, visible: false
    }), 'road', 31),
    roadsDetail: tag(new ol.layer.Vector({
      source: roadDetailSource, style: roadStyle, minZoom: CFG.ROAD_DETAIL_MIN_ZOOM, visible: false
    }), 'road', 32),
    facilities: tag(new ol.layer.Vector({
      source: new ol.source.Vector({ url: D.facilities, format: geojson }),
      style: facilityStyle, visible: false, minZoom: 8
    }), 'facility', 70)
  };
  App.layers = L;

  // Hospitals and schools share one source; each logical layer filters by class
  var facilityVisible = { hospital: true, school: true };
  L.facilities.setStyle(function (f, r) { return facilityVisible[f.get('fclass')] ? facilityStyle(f, r) : null; });

  // ---------------------------------------------------------------- logical layers per tab
  // Each tab keeps its own visibility. Layer visibility never affects any calculation.
  var defs = {
    buildings: { title: 'Buildings', swatch: 'poly', color: '#cdcfcb', tabs: ['assessment'] },
    roads: { title: { history: 'Road network', assessment: 'Roads' }, swatch: 'line', color: '#8d9190', tabs: ['history', 'assessment'],
      group: { history: 'reference', assessment: 'assessment' } },
    hospitals: { title: 'Hospitals', swatch: 'icon', cls: 'hospital', tabs: ['assessment'] },
    schools: { title: 'Schools', swatch: 'icon', cls: 'school', tabs: ['assessment'] },
    provinces: { title: 'Provincial boundaries', swatch: 'outline', tabs: ['history', 'assessment'] },
    landcover: { title: 'Land cover 2020', swatch: 'poly', color: 'linear-gradient(90deg,#31a354 0 33%,#fec44f 33% 66%,#014636 66%)', tabs: ['history', 'assessment'], opacity: L.landcover },
    population: { title: 'Population distribution', swatch: 'poly', color: 'linear-gradient(90deg,#ffeda0,#fd8d3c,#bd0026)', tabs: ['history', 'assessment'], opacity: L.population, available: false }
  };
  var state = {
    history: { roads: false, provinces: true, landcover: false, population: false },
    assessment: { buildings: true, roads: true, hospitals: true, schools: true, provinces: true, landcover: false, population: false }
  };
  var activeTab = 'history';
  App.layerDefs = defs;

  function applyVisibility() {
    var s = state[activeTab];
    L.provinces.setVisible(!!s.provinces);
    L.landcover.setVisible(!!s.landcover);
    L.population.setVisible(!!s.population && defs.population.available);
    L.roadsOverview.setVisible(!!s.roads);
    L.roadsDetail.setVisible(!!s.roads);
    L.buildings.setVisible(activeTab === 'assessment' && !!s.buildings);
    facilityVisible.hospital = !!s.hospitals;
    facilityVisible.school = !!s.schools;
    L.facilities.setVisible(activeTab === 'assessment' && (!!s.hospitals || !!s.schools));
    L.facilities.changed();
    updateZoomHint();
  }

  function swatchFor(key, def) {
    if (def.swatch === 'icon') {
      var sym = FACILITY_SYMBOLS[def.cls];
      return $('<img alt="" width="16" height="16">').attr('src', sym.src);
    }
    var $s = $('<span class="layer-swatch"></span>').addClass('swatch-' + def.swatch);
    if (def.color) $s.css('background', def.color);
    return $s;
  }

  function renderLayerControl() {
    var $assess = $('#assessment-layer-list').empty();
    var $ref = $('#reference-layer-list').empty();
    Object.keys(defs).forEach(function (key) {
      var def = defs[key];
      if (def.tabs.indexOf(activeTab) < 0) return;
      if (def.available === false) return;       // e.g. population without a working layer
      var title = typeof def.title === 'string' ? def.title : def.title[activeTab];
      var group = def.group ? def.group[activeTab] : (key === 'buildings' || key === 'hospitals' || key === 'schools' ? 'assessment' : 'reference');
      var $input = $('<input type="checkbox">').prop('checked', !!state[activeTab][key]);
      var $item = $('<div class="layer-item"></div>');
      var $row = $('<label class="layer-row"></label>').append($input, swatchFor(key, def), $('<span></span>').text(title));
      $item.append($row);
      var $extra = null;
      if (def.opacity || key === 'landcover' || key === 'population') {
        $extra = $('<div class="layer-extra"></div>');
        if (def.opacity) {
          var $range = $('<input type="range" min="0" max="1" step="0.05">').val(def.opacity.getOpacity())
            .attr('aria-label', title + ' opacity')
            .on('input', function () { def.opacity.setOpacity(Number(this.value)); });
          $extra.append($('<label class="opacity"></label>').append('Opacity', $range));
        }
        if (App.legends[key]) $extra.append(App.legends[key]());
        $extra.toggle(!!state[activeTab][key]);
        $item.append($extra);
      }
      $input.on('change', function () {
        state[activeTab][key] = this.checked;
        if ($extra) $extra.toggle(this.checked);
        applyVisibility();
        App.closePopup();
      });
      (group === 'assessment' ? $assess : $ref).append($item);
    });
    $('#assessment-layer-group').toggle(activeTab === 'assessment');
  }

  App.legends = {};
  App.setLayerTab = function (tab) {
    activeTab = tab;
    renderLayerControl();
    applyVisibility();
  };
  App.refreshLayerControl = renderLayerControl;

  // ---------------------------------------------------------------- basemap control
  function renderBasemaps() {
    var $list = $('#basemap-list').empty();
    Object.keys(basemaps).forEach(function (k) {
      var $input = $('<input type="radio" name="basemap">').val(k).prop('checked', k === currentBasemap);
      $input.on('change', function () {
        currentBasemap = k;
        Object.keys(basemaps).forEach(function (j) { basemaps[j].layer.setVisible(j === k); });
      });
      $list.append($('<div class="layer-item"></div>').append(
        $('<label class="layer-row"></label>').append($input, $('<span></span>').text(basemaps[k].title))));
    });
  }
  renderBasemaps();
  $('#layer-toggle').on('click', function () {
    var $c = $('#layer-control').toggleClass('collapsed');
    $(this).attr('aria-expanded', String(!$c.hasClass('collapsed')));
  });

  // ---------------------------------------------------------------- land cover (reference only)
  // Reused from HW6: a colour PNG placed with ImageStatic at the extent stored in landcover.json.
  // It is never used in any calculation.
  var landcover = null;
  function legendList(items) {
    var $ul = $('<ul class="legend"></ul>');
    items.forEach(function (it) {
      $ul.append($('<li></li>').append($('<span class="sw"></span>').css('background', it.color), document.createTextNode(it.label)));
    });
    return $ul;
  }
  function loadLandcover() {
    $.getJSON(D.landcoverMeta).done(function (meta) {
      L.landcover.setSource(new ol.source.ImageStatic({
        url: D.landcoverImage,
        imageExtent: meta.extent,
        projection: 'EPSG:3857',
        interpolate: false,
        attributions: 'Land cover: Indonesian-Malaysian hybrid land cover 2020'
      }));
      var seen = {};
      var items = meta.classes.filter(function (c) {
        if (seen[c.label]) return false;
        return (seen[c.label] = true);
      }).map(function (c) { return { color: 'rgb(' + c.color.join(',') + ')', label: c.label }; });
      App.legends.landcover = function () { return legendList(items); };
      // keep the pixels, so a click can report the class
      var image = new Image();
      image.onload = function () {
        var canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        meta.context = canvas.getContext('2d', { willReadFrequently: true });
        meta.context.drawImage(image, 0, 0);
        landcover = meta;
      };
      image.src = D.landcoverImage;
      renderLayerControl();
    }).fail(function () {
      console.error('[map] land cover metadata not found');
      defs.landcover.available = false;
      renderLayerControl();
    });
  }
  function landcoverAt(coordinate) {
    if (!landcover) return null;
    var e = landcover.extent;
    var col = Math.floor((coordinate[0] - e[0]) / (e[2] - e[0]) * landcover.size[0]);
    var row = Math.floor((e[3] - coordinate[1]) / (e[3] - e[1]) * landcover.size[1]);
    if (col < 0 || row < 0 || col >= landcover.size[0] || row >= landcover.size[1]) return null;
    var p = landcover.context.getImageData(col, row, 1, 1).data;
    if (p[3] === 0) return null;
    var best = null, bestDiff = Infinity;
    landcover.classes.forEach(function (c) {
      var diff = Math.abs(c.color[0] - p[0]) + Math.abs(c.color[1] - p[1]) + Math.abs(c.color[2] - p[2]);
      if (diff < bestDiff) { best = c; bestDiff = diff; }
    });
    return best.label;
  }

  // ---------------------------------------------------------------- population display (optional)
  // A preview image (people per ~1 km block) made from the same GHS-POP tiles. Display only:
  // the population number is always computed from the numeric GeoTIFF tiles.
  function loadPopulationLayer() {
    if (!CFG.POPULATION.enabled) return;
    $.getJSON(D.populationIndex).done(function (idx) {
      var pv = idx.preview;
      var img = new Image();
      img.onload = function () {
        L.population.setSource(new ol.source.ImageStatic({
          url: D.populationDir + pv.file,
          imageExtent: pv.extent,
          projection: 'EPSG:4326',
          interpolate: false,
          attributions: 'Population: GHS-POP R2023A (epoch 2020), &copy; European Union, CC BY 4.0'
        }));
        App.legends.population = function () {
          var items = pv.breaks.map(function (b, i) {
            var next = pv.breaks[i + 1];
            return { color: pv.colors[i], label: next ? b.toLocaleString('en-US') + '–' + next.toLocaleString('en-US') : '≥ ' + b.toLocaleString('en-US') };
          });
          return $('<div></div>').append(legendList(items), '<p class="legend-caption">People per ~1 km cell (GHS-POP 2020)</p>');
        };
        defs.population.available = true;
        renderLayerControl();
      };
      img.onerror = function () { console.error('[map] population preview image failed'); };
      img.src = D.populationDir + pv.file;
    }).fail(function () { console.error('[map] population index not available'); });
  }

  // ---------------------------------------------------------------- zoom hint
  function updateZoomHint() {
    var s = state[activeTab];
    var z = view.getZoom();
    var msg = '';
    if (activeTab === 'assessment' && s.buildings && z < CFG.BUILDING_MIN_ZOOM) msg = 'Zoom in to view building footprints';
    $('#zoom-hint').text(msg).prop('hidden', !msg);
  }
  view.on('change:resolution', updateZoomHint);

  // ---------------------------------------------------------------- popup
  var popupEl = document.getElementById('popup');
  var popup = new ol.Overlay({
    element: popupEl,
    positioning: 'bottom-center',
    offset: [0, -12],
    autoPan: { animation: { duration: 150 } }
  });
  map.addOverlay(popup);

  // rows: [[label, value]]; rows with empty values are skipped (never "undefined")
  App.showPopup = function (coordinate, title, rows, cls) {
    var $table = $('<table></table>');
    rows.forEach(function (r) {
      if (r[1] === undefined || r[1] === null || r[1] === '') return;
      $table.append($('<tr></tr>').append($('<td></td>').text(r[0]), $('<td></td>').text(r[1])));
    });
    $('#popup-content').empty().append($('<h5></h5>').text(title), $table);
    $(popupEl).removeClass('fire').addClass(cls || '').prop('hidden', false);
    popup.setPosition(coordinate);
  };
  App.closePopup = function () { popup.setPosition(undefined); };
  $('#popup-close').on('click', App.closePopup);

  // Feature describers by layer kind; history.js adds 'fire'
  App.describers = {
    province: function (f) { return { title: f.get('name'), rows: [['Province code', f.get('iso')]] }; },
    road: function (f) {
      return { title: f.get('name') || 'Unnamed road', rows: [['Road class', String(f.get('fclass') || '').replace(/_/g, ' ')]] };
    },
    facility: function (f) {
      var type = f.get('fclass') === 'hospital' ? 'Hospital' : 'School';
      return { title: f.get('name') || type, rows: [['Facility type', type]] };
    }
  };

  // Click on the map: the top-most described feature, plus the land cover class if visible
  App.identify = function (evt) {
    var found = null;
    map.forEachFeatureAtPixel(evt.pixel, function (feature, layer) {
      if (!layer) return false;
      var kind = layer.get('kind');
      var describe = App.describers[kind];
      if (!describe) return false;
      if (kind === 'facility' && !facilityVisible[feature.get('fclass')]) return false;
      found = describe(feature);
      if (found) found.cls = kind === 'fire' ? 'fire' : '';
      return !!found;
    }, { hitTolerance: 4 });
    var cover = L.landcover.getVisible() ? landcoverAt(evt.coordinate) : null;
    if (!found && !cover) { App.closePopup(); return; }
    if (!found) found = { title: 'Land cover 2020', rows: [] };
    if (cover) found.rows.push(['Land cover', cover]);
    App.showPopup(evt.coordinate, found.title, found.rows, found.cls);
  };

  // ---------------------------------------------------------------- coordinates
  map.on('pointermove', function (evt) {
    var ll = ol.proj.toLonLat(evt.coordinate);
    $('#coords').text(Math.abs(ll[1]).toFixed(4) + '° ' + (ll[1] >= 0 ? 'N' : 'S') + ', ' +
      Math.abs(ll[0]).toFixed(4) + '° ' + (ll[0] >= 0 ? 'E' : 'W'));
  });
  $('#coords').text('Move the pointer over the map');

  loadLandcover();
  loadPopulationLayer();
  App.setLayerTab('history');
})();
