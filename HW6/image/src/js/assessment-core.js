// assessment-core.js: pure calculation functions for the loss assessment.
// No DOM, no map: the same file runs in the assessment Web Worker, the population Web Worker
// and the Node test suite. Coordinates are EPSG:4326 [longitude, latitude] throughout.
//
// Model (see README): inside the user polygon P every building footprint part and every motor
// road part is assumed completely destroyed (damage ratio 100 %, applied once).
//   building loss IDR = sum(Area(Bi ∩ P) m2 * floors(1) * 8,458,200 IDR/m2)
//   road loss IDR     = sum(Length(Rj ∩ P) m * width(fclass) m * 1,042,290 IDR/m2)
//   loss USD          = (building loss IDR + road loss IDR) / IDR_PER_USD
// Geometric measures use Turf.js: turf.area (spherical, m2) and turf.distance (haversine, m).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./config.js'), require('../lib/turf.min.js'));
  } else {
    root.AssessmentCore = factory(root.APP_CONFIG, root.turf);
  }
})(typeof self !== 'undefined' ? self : this, function (CONFIG, turf) {
  'use strict';

  // ================================================================ money
  // Economic loss from measured quantities. Full precision is kept; nothing is rounded here.
  function economicLoss(buildingAreaM2, roadSurfaceM2, cfg) {
    cfg = cfg || CONFIG;
    var buildingIdr = buildingAreaM2 * cfg.BUILDING_FLOORS * cfg.BUILDING_COST_IDR_PER_M2 * cfg.DAMAGE_RATIO;
    var roadIdr = roadSurfaceM2 * cfg.ROAD_COST_IDR_PER_M2 * cfg.DAMAGE_RATIO;
    return {
      buildingIdr: buildingIdr,
      roadIdr: roadIdr,
      totalIdr: buildingIdr + roadIdr,
      totalUsd: (buildingIdr + roadIdr) / cfg.IDR_PER_USD
    };
  }

  // Display format: whole US dollars, e.g. "$118,007"
  var usdFormat = new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 0
  });
  function formatUsd(value) { return usdFormat.format(value); }
  function formatCount(value) { return Math.round(value).toLocaleString('en-US'); }

  // ================================================================ road classes
  function normalizeClass(value) {
    return String(value == null ? '' : value).trim().toLowerCase();
  }

  // Width of a road class: { width } for motor roads, { excluded: true } for non-motorised ones.
  // Unknown motor classes get the default width and unknown: true (the caller reports them).
  function roadWidth(fclass, cfg) {
    cfg = cfg || CONFIG;
    var cls = normalizeClass(fclass);
    if (cfg.EXCLUDED_ROAD_CLASSES.indexOf(cls) >= 0) return { cls: cls, excluded: true, width: 0 };
    if (Object.prototype.hasOwnProperty.call(cfg.ROAD_WIDTHS_M, cls)) {
      return { cls: cls, width: cfg.ROAD_WIDTHS_M[cls] };
    }
    return { cls: cls, width: cfg.DEFAULT_ROAD_WIDTH_M, unknown: true };
  }

  // ================================================================ tiles
  // Tiles store integer coordinates of 1e-7 degree: the first vertex of a ring relative to the
  // tile origin, then differences (see scripts/build_data.py).
  function decodeRing(flat, ox, oy, scale) {
    var out = new Array(flat.length / 2);
    var x = ox, y = oy;
    for (var i = 0, k = 0; i < flat.length; i += 2, k++) {
      x += flat[i];
      y += flat[i + 1];
      out[k] = [x / scale, y / scale];
    }
    return out;
  }

  function tileOrigin(json, index) {
    var unit = Math.round(index.tile_deg * index.scale);
    return [json.x * unit, json.y * unit];
  }

  // -> [{ id, coordinates: MultiPolygon coordinates }]
  function decodeBuildingTile(json, index) {
    var o = tileOrigin(json, index);
    return json.b.map(function (rec) {
      var polys = [];
      for (var p = 1; p < rec.length; p++) {
        polys.push(rec[p].map(function (ring) { return decodeRing(ring, o[0], o[1], index.scale); }));
      }
      return { id: rec[0], coordinates: polys };
    });
  }

  // -> [{ fclass, osmId, name, coordinates: LineString coordinates }]
  function decodeRoadTile(json, index) {
    var o = tileOrigin(json, index);
    return json.r.map(function (rec) {
      return {
        fclass: json.c[rec[0]], osmId: rec[1], name: json.n[rec[2]],
        coordinates: decodeRing(rec[3], o[0], o[1], index.scale)
      };
    });
  }

  // Keys of the tiles whose cells intersect a bbox [w, s, e, n] (degrees)
  function tileKeysForBbox(bbox, tileDeg) {
    var keys = [];
    var x0 = Math.floor(bbox[0] / tileDeg), x1 = Math.floor(bbox[2] / tileDeg);
    var y0 = Math.floor(bbox[1] / tileDeg), y1 = Math.floor(bbox[3] / tileDeg);
    for (var x = x0; x <= x1; x++) {
      for (var y = y0; y <= y1; y++) keys.push(x + '_' + y);
    }
    return keys;
  }

  // ================================================================ the AOI polygon
  function bboxOfCoords(coords) {
    var b = [Infinity, Infinity, -Infinity, -Infinity];
    for (var i = 0; i < coords.length; i++) {
      var c = coords[i];
      if (c[0] < b[0]) b[0] = c[0];
      if (c[1] < b[1]) b[1] = c[1];
      if (c[0] > b[2]) b[2] = c[0];
      if (c[1] > b[3]) b[3] = c[1];
    }
    return b;
  }
  function boxesOverlap(a, b) {
    return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
  }

  // A valid AOI is a single, non-self-intersecting polygon with positive area.
  function validateAoi(feature) {
    var geom = feature.type === 'Feature' ? feature.geometry : feature;
    if (!geom || geom.type !== 'Polygon') return { valid: false, reason: 'not a polygon' };
    var ring = geom.coordinates[0];
    if (!ring || ring.length < 4) return { valid: false, reason: 'too few vertices' };
    var f = turf.polygon(geom.coordinates);
    if (turf.kinks(f).features.length > 0) return { valid: false, reason: 'self-intersecting' };
    if (!(turf.area(f) > 0)) return { valid: false, reason: 'zero area' };
    return { valid: true };
  }

  // Prepare the AOI: Turf feature, bbox, and a grid index of its edges so that features far from
  // the boundary can be classified with one point-in-polygon test.
  function prepareAoi(geometry) {
    var geom = geometry.type === 'Feature' ? geometry.geometry : geometry;
    var feature = turf.polygon(geom.coordinates);
    var edges = [];
    geom.coordinates.forEach(function (ring) {
      for (var i = 0; i < ring.length - 1; i++) {
        var a = ring[i], b = ring[i + 1];
        if (a[0] === b[0] && a[1] === b[1]) continue;
        edges.push({ a: a, b: b, box: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])] });
      }
    });
    var bbox = bboxOfCoords(geom.coordinates[0]);
    var n = Math.max(1, Math.min(128, Math.ceil(Math.sqrt(edges.length) * 2)));
    var cw = (bbox[2] - bbox[0]) / n || 1e-12, ch = (bbox[3] - bbox[1]) / n || 1e-12;
    var cells = new Array(n * n);
    edges.forEach(function (e, idx) {
      var cx0 = cellIndex(e.box[0] - bbox[0], cw, n), cx1 = cellIndex(e.box[2] - bbox[0], cw, n);
      var cy0 = cellIndex(e.box[1] - bbox[1], ch, n), cy1 = cellIndex(e.box[3] - bbox[1], ch, n);
      for (var cx = cx0; cx <= cx1; cx++) {
        for (var cy = cy0; cy <= cy1; cy++) {
          var k = cy * n + cx;
          (cells[k] || (cells[k] = [])).push(idx);
        }
      }
    });
    return {
      feature: feature, rings: geom.coordinates, bbox: bbox, edges: edges,
      grid: { n: n, cw: cw, ch: ch, cells: cells }, stamp: new Int32Array(edges.length), query: 0
    };
  }

  // grid cell of an offset from the AOI bbox corner, clamped to 0..n-1 at both ends
  function cellIndex(offset, size, n) {
    return Math.max(0, Math.min(n - 1, Math.floor(offset / size)));
  }

  // AOI edges whose bounding box overlaps the given box
  function edgesNear(aoi, box) {
    var out = [];
    if (!boxesOverlap(box, aoi.bbox)) return out;
    var g = aoi.grid, b = aoi.bbox;
    var cx0 = cellIndex(box[0] - b[0], g.cw, g.n), cx1 = cellIndex(box[2] - b[0], g.cw, g.n);
    var cy0 = cellIndex(box[1] - b[1], g.ch, g.n), cy1 = cellIndex(box[3] - b[1], g.ch, g.n);
    var q = ++aoi.query;
    for (var cx = cx0; cx <= cx1; cx++) {
      for (var cy = cy0; cy <= cy1; cy++) {
        var list = g.cells[cy * g.n + cx];
        if (!list) continue;
        for (var i = 0; i < list.length; i++) {
          var idx = list[i];
          if (aoi.stamp[idx] === q) continue;
          aoi.stamp[idx] = q;
          if (boxesOverlap(aoi.edges[idx].box, box)) out.push(idx);
        }
      }
    }
    return out;
  }

  // Point in AOI, boundary included
  function insideAoi(aoi, point) {
    if (point[0] < aoi.bbox[0] || point[0] > aoi.bbox[2] || point[1] < aoi.bbox[1] || point[1] > aoi.bbox[3]) return false;
    return turf.booleanPointInPolygon(point, aoi.feature);
  }

  // ================================================================ buildings
  // Exposed footprint area of one building (MultiPolygon coordinates) in m2, and the exposed
  // geometry for the map. Returns null when nothing (or only a boundary line) lies inside.
  function buildingExposure(coordinates, aoi) {
    var box = [Infinity, Infinity, -Infinity, -Infinity];
    coordinates.forEach(function (poly) {
      var b = bboxOfCoords(poly[0]);
      box[0] = Math.min(box[0], b[0]); box[1] = Math.min(box[1], b[1]);
      box[2] = Math.max(box[2], b[2]); box[3] = Math.max(box[3], b[3]);
    });
    if (!boxesOverlap(box, aoi.bbox)) return null;
    var building = coordinates.length === 1 ? turf.polygon(coordinates[0]) : turf.multiPolygon(coordinates);
    if (edgesNear(aoi, box).length === 0) {
      // no AOI edge comes near: the building is entirely inside or entirely outside
      if (!insideAoi(aoi, coordinates[0][0][0])) return null;
      return { area: turf.area(building), geometry: building.geometry, whole: true };
    }
    // exact clip of the footprint (holes included) to the AOI
    var part = turf.intersect(turf.featureCollection([building, aoi.feature]));
    if (!part) return null;
    var area = turf.area(part);
    if (!(area > 0)) return null;           // touches the boundary only
    return { area: area, geometry: part.geometry, whole: false };
  }

  // ================================================================ roads
  function cross(ax, ay, bx, by) { return ax * by - ay * bx; }

  // Parameters t (0..1) where segment a-b meets the AOI boundary, including collinear overlaps
  function crossingParams(a, b, aoi, edgeIdx) {
    var ts = [0, 1];
    var rx = b[0] - a[0], ry = b[1] - a[1];
    var rr = rx * rx + ry * ry;
    for (var i = 0; i < edgeIdx.length; i++) {
      var e = aoi.edges[edgeIdx[i]];
      var c = e.a, d = e.b;
      var sx = d[0] - c[0], sy = d[1] - c[1];
      var qx = c[0] - a[0], qy = c[1] - a[1];
      var denom = cross(rx, ry, sx, sy);
      if (denom !== 0) {
        var t = cross(qx, qy, sx, sy) / denom;
        var u = cross(qx, qy, rx, ry) / denom;
        if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
      } else if (cross(qx, qy, rx, ry) === 0 && rr > 0) {
        // collinear: add the edge end points that fall on the segment
        var t0 = (qx * rx + qy * ry) / rr;
        var t1 = ((d[0] - a[0]) * rx + (d[1] - a[1]) * ry) / rr;
        if (t0 > 0 && t0 < 1) ts.push(t0);
        if (t1 > 0 && t1 < 1) ts.push(t1);
      }
    }
    ts.sort(function (x, y) { return x - y; });
    return ts;
  }

  // Clip a LineString (coordinates) to the AOI. The line is split at every boundary crossing;
  // each resulting sub-segment is kept if its midpoint is inside (boundary included).
  // Returns { lengthM, pieces: [LineString coordinates] }.
  function roadExposure(coords, aoi) {
    var length = 0, pieces = [], current = null;
    function addPiece(p, q) {
      length += turf.distance(p, q, { units: 'meters' });
      if (current && current[current.length - 1][0] === p[0] && current[current.length - 1][1] === p[1]) {
        current.push(q);
      } else {
        current = [p, q];
        pieces.push(current);
      }
    }
    for (var i = 0; i < coords.length - 1; i++) {
      var a = coords[i], b = coords[i + 1];
      if (a[0] === b[0] && a[1] === b[1]) continue;
      var box = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
      if (!boxesOverlap(box, aoi.bbox)) { current = null; continue; }
      var near = edgesNear(aoi, box);
      if (near.length === 0) {
        if (insideAoi(aoi, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])) addPiece(a, b);
        else current = null;
        continue;
      }
      var ts = crossingParams(a, b, aoi, near);
      var prev = a;
      for (var k = 0; k < ts.length - 1; k++) {
        var t0 = ts[k], t1 = ts[k + 1];
        if (t1 - t0 <= 1e-12) continue;
        var p = k === 0 ? a : [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0];
        var q = k === ts.length - 2 ? b : [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1];
        var tm = (t0 + t1) / 2;
        if (insideAoi(aoi, [a[0] + (b[0] - a[0]) * tm, a[1] + (b[1] - a[1]) * tm])) {
          addPiece(k === 0 ? prev : p, q);
        } else {
          current = null;
        }
      }
    }
    return { lengthM: length, pieces: pieces };
  }

  // ================================================================ facilities
  // Unique hospitals and schools inside the AOI (boundary included).
  // features: GeoJSON Features with fclass (or amenity), osm_id, osm_type.
  function countFacilities(features, aoi, cfg) {
    cfg = cfg || CONFIG;
    var counts = {}, seen = {}, inside = [];
    cfg.FACILITY_CLASSES.forEach(function (c) { counts[c] = 0; });
    features.forEach(function (f) {
      var p = f.properties || {};
      var cls = normalizeClass(p.fclass != null && p.fclass !== '' ? p.fclass : p.amenity);
      if (!Object.prototype.hasOwnProperty.call(counts, cls)) return;
      var g = f.geometry;
      if (!g) return;
      var pt = g.type === 'Point' ? g.coordinates : turf.pointOnFeature(f).geometry.coordinates;
      if (!insideAoi(aoi, pt)) return;
      // identity: class + OSM element type + OSM id (names are never used)
      var id = p.osm_id != null ? String(p.osm_id) : (f.id != null ? String(f.id) : null);
      var key = id == null ? null : cls + '|' + (p.osm_type || '') + '|' + id;
      if (key !== null) {
        if (seen[key]) return;
        seen[key] = true;
      }
      counts[cls]++;
      inside.push(key || cls + '|' + pt.join(','));
    });
    return { counts: counts, keys: inside };
  }

  // ================================================================ population
  // Area of a polygon (rings, planar coordinates) clipped to an axis-aligned rectangle.
  // Sutherland-Hodgman clipping is exact for any simple polygon against a convex window
  // (degenerate edges along the window do not change the area).
  // The result is relative to the corner (x0, y0): working near the origin avoids the loss of
  // precision of the shoelace formula on large coordinates (about 114 degrees here).
  function clipRingToRect(ring, x0, y0, x1, y1) {
    var pts = new Array(ring.length - 1);
    for (var i = 0; i < ring.length - 1; i++) pts[i] = [ring[i][0] - x0, ring[i][1] - y0];
    x1 -= x0; y1 -= y0; x0 = 0; y0 = 0;
    function clip(points, inside, intersect) {
      var out = [];
      for (var i = 0; i < points.length; i++) {
        var cur = points[i], prev = points[(i + points.length - 1) % points.length];
        var cin = inside(cur), pin = inside(prev);
        if (cin) {
          if (!pin) out.push(intersect(prev, cur));
          out.push(cur);
        } else if (pin) {
          out.push(intersect(prev, cur));
        }
      }
      return out;
    }
    function atX(x) { return function (p, q) { var t = (x - p[0]) / (q[0] - p[0]); return [x, p[1] + t * (q[1] - p[1])]; }; }
    function atY(y) { return function (p, q) { var t = (y - p[1]) / (q[1] - p[1]); return [p[0] + t * (q[0] - p[0]), y]; }; }
    pts = clip(pts, function (p) { return p[0] >= x0; }, atX(x0));
    if (pts.length) pts = clip(pts, function (p) { return p[0] <= x1; }, atX(x1));
    if (pts.length) pts = clip(pts, function (p) { return p[1] >= y0; }, atY(y0));
    if (pts.length) pts = clip(pts, function (p) { return p[1] <= y1; }, atY(y1));
    return pts;
  }
  function planarArea(points) {
    var s = 0;
    for (var i = 0; i < points.length; i++) {
      var p = points[i], q = points[(i + 1) % points.length];
      s += p[0] * q[1] - q[0] * p[1];
    }
    return Math.abs(s) / 2;
  }
  // Share (0..1) of the rectangle covered by the AOI
  function cellFraction(aoi, x0, y0, x1, y1) {
    var box = [x0, y0, x1, y1];
    if (!boxesOverlap(box, aoi.bbox)) return 0;
    var cellArea = (x1 - x0) * (y1 - y0);
    if (edgesNear(aoi, box).length === 0) {
      return insideAoi(aoi, [(x0 + x1) / 2, (y0 + y1) / 2]) ? 1 : 0;
    }
    var area = planarArea(clipRingToRect(aoi.rings[0], x0, y0, x1, y1));
    for (var h = 1; h < aoi.rings.length; h++) area -= planarArea(clipRingToRect(aoi.rings[h], x0, y0, x1, y1));
    return Math.max(0, Math.min(1, area / cellArea));
  }

  // Area-weighted zonal sum over raster windows.
  // window: { west, north, dx, dy (degrees, positive), width, height, data (row-major), nodata }
  // units: 'count' -> sum(value * fraction); 'density_per_km2' -> sum(value * fraction * cell km2)
  // options.cropped: the product was deliberately cropped to the study area; cells equal to NoData
  //   are outside it and add nothing, and parts of the AOI without any window are outside too.
  //   Only if no cell of the study area is touched at all is there no result.
  //   Without this option NoData, invalid values or incomplete raster coverage give no result.
  // Returns { ok: true, total, cells } or { ok: false, reason } (nodata, coverage, outside).
  function populationInAoi(aoi, windows, units, options) {
    units = units || 'count';
    var cropped = !!(options && options.cropped);
    var total = 0, cells = 0;
    var b = aoi.bbox;
    if (!cropped) {
      // coverage: every part of the AOI bbox must be inside some window
      var covered = windows.some(function (w) {
        return w.west <= b[0] && w.west + w.width * w.dx >= b[2] && w.north - w.height * w.dy <= b[1] && w.north >= b[3];
      });
      if (!covered && !windowsCoverBox(windows, b)) return { ok: false, reason: 'coverage' };
    }
    for (var wi = 0; wi < windows.length; wi++) {
      var w = windows[wi];
      var c0 = Math.max(0, Math.floor((b[0] - w.west) / w.dx));
      var c1 = Math.min(w.width - 1, Math.floor((b[2] - w.west) / w.dx));
      var r0 = Math.max(0, Math.floor((w.north - b[3]) / w.dy));
      var r1 = Math.min(w.height - 1, Math.floor((w.north - b[1]) / w.dy));
      for (var r = r0; r <= r1; r++) {
        var yTop = w.north - r * w.dy, yBot = yTop - w.dy;
        for (var c = c0; c <= c1; c++) {
          var xL = w.west + c * w.dx, xR = xL + w.dx;
          var frac = cellFraction(aoi, xL, yBot, xR, yTop);
          if (frac <= 0) continue;
          var v = w.data[r * w.width + c];
          if (cropped && w.nodata != null && v === w.nodata) continue;     // outside the study area
          if ((w.nodata != null && v === w.nodata) || typeof v !== 'number' || !isFinite(v) || v < 0) {
            return { ok: false, reason: 'nodata' };
          }
          if (units === 'density_per_km2') {
            var km2 = turf.area(turf.bboxPolygon([xL, yBot, xR, yTop])) / 1e6;
            total += v * frac * km2;
          } else {
            total += v * frac;
          }
          cells++;
        }
      }
    }
    if (cropped && cells === 0) return { ok: false, reason: 'outside' };
    return { ok: true, total: total, cells: cells };
  }
  // Fallback coverage test when several windows together cover the box: sample a fine lattice
  function windowsCoverBox(windows, b) {
    var steps = 20;
    for (var i = 0; i <= steps; i++) {
      for (var j = 0; j <= steps; j++) {
        var x = b[0] + (b[2] - b[0]) * i / steps, y = b[1] + (b[3] - b[1]) * j / steps;
        var ok = windows.some(function (w) {
          return x >= w.west && x <= w.west + w.width * w.dx && y <= w.north && y >= w.north - w.height * w.dy;
        });
        if (!ok) return false;
      }
    }
    return true;
  }

  // ================================================================ full assessment
  // Share of the AOI inside the OSM data coverage: 'full', 'partial' or 'none'
  function coverageStatus(aoiFeature, coverage) {
    var cov = coverage.features[0];
    var outside = turf.difference(turf.featureCollection([aoiFeature, cov]));
    if (!outside || !(turf.area(outside) > 0.01)) return 'full';
    var inside = turf.intersect(turf.featureCollection([aoiFeature, cov]));
    return inside && turf.area(inside) > 0 ? 'partial' : 'none';
  }

  // Buildings, roads and facilities for one AOI. Used by the Web Worker (fetch) and by the
  // Node tests (files on disk) through the same io object:
  //   io.json(name)              -> Promise<json>  name: 'coverage' | 'facilities' | 'buildingIndex' | 'roadIndex'
  //   io.tile(kind, key, index)  -> Promise<decoded tile>  kind: 'buildings' | 'roads'
  //   io.stale()                 -> true when a newer assessment has started (stop early)
  //   io.progress(info)          -> optional progress callback
  //   io.log(level, ...)         -> optional logging
  // Returns null when stopped early.
  async function runAssessment(aoiGeometry, io, options) {
    options = options || {};
    var limit = options.highlightLimit == null ? Infinity : options.highlightLimit;
    var log = io.log || function () {};
    var aoi = prepareAoi(aoiGeometry);
    var result = {
      coverage: 'full',
      economic: { available: true, partial: false, buildingAreaM2: 0, buildingCount: 0, roadLengthM: 0,
        roadSurfaceM2: 0, roadLengthByClass: {}, unknownClasses: {}, failedFeatures: 0, failedTiles: 0 },
      facilities: { available: true, counts: null },
      highlights: { buildings: [], roads: [], truncated: false }
    };
    var hl = result.highlights;

    try {
      result.coverage = coverageStatus(aoi.feature, await io.json('coverage'));
    } catch (err) {
      log('error', '[assessment] coverage file', err);
      result.coverage = 'unknown';
    }
    if (io.stale()) return null;
    if (result.coverage === 'none') {
      result.economic.available = false;
      result.facilities.available = false;
      return result;
    }

    try {
      var fc = countFacilities((await io.json('facilities')).features, aoi);
      result.facilities.counts = fc.counts;
      result.facilities.keys = fc.keys;
    } catch (err) {
      log('error', '[assessment] facility data', err);
      result.facilities.available = false;
    }
    if (io.stale()) return null;

    var bIndex = null, rIndex = null;
    try { bIndex = await io.json('buildingIndex'); } catch (err) { log('error', '[assessment] building index', err); }
    try { rIndex = await io.json('roadIndex'); } catch (err) { log('error', '[assessment] road index', err); }
    if (io.stale()) return null;
    // a required dataset is missing: no economic estimate at all
    if (!bIndex || !rIndex) result.economic.available = false;

    var e = result.economic;
    if (bIndex) {
      var seenIds = {};
      var bKeys = tileKeysForBbox(aoi.bbox, bIndex.tile_deg).filter(function (k) { return bIndex.tiles[k]; });
      for (var i = 0; i < bKeys.length; i++) {
        var tile;
        try {
          tile = await io.tile('buildings', bKeys[i], bIndex);
        } catch (err) {
          log('error', '[assessment] building tile ' + bKeys[i], err);
          e.failedTiles++;
          continue;
        }
        if (io.stale()) return null;
        for (var j = 0; j < tile.length; j++) {
          var b = tile[j];
          if (b.id && seenIds[b.id]) continue;          // stored in several tiles: count once
          var ex;
          try {
            ex = buildingExposure(b.coordinates, aoi);
          } catch (err) {
            e.failedFeatures++;
            log('warn', '[assessment] building geometry could not be clipped', err);
            continue;
          }
          if (b.id) seenIds[b.id] = true;
          if (!ex) continue;
          e.buildingAreaM2 += ex.area;
          e.buildingCount++;
          if (hl.buildings.length < limit) hl.buildings.push(ex.geometry); else hl.truncated = true;
        }
        if (io.progress) io.progress({ stage: 'buildings', done: i + 1, total: bKeys.length });
      }
    }

    if (rIndex) {
      var rKeys = tileKeysForBbox(aoi.bbox, rIndex.tile_deg).filter(function (k) { return rIndex.tiles[k]; });
      for (var t = 0; t < rKeys.length; t++) {
        var roads;
        try {
          roads = await io.tile('roads', rKeys[t], rIndex);
        } catch (err) {
          log('error', '[assessment] road tile ' + rKeys[t], err);
          e.failedTiles++;
          continue;
        }
        if (io.stale()) return null;
        for (var r = 0; r < roads.length; r++) {
          var road = roads[r];
          var w = roadWidth(road.fclass);
          if (w.excluded) continue;
          var cut = roadExposure(road.coordinates, aoi);
          if (!(cut.lengthM > 0)) continue;
          if (w.unknown) e.unknownClasses[w.cls] = (e.unknownClasses[w.cls] || 0) + 1;
          e.roadLengthM += cut.lengthM;
          e.roadSurfaceM2 += cut.lengthM * w.width;
          e.roadLengthByClass[w.cls] = (e.roadLengthByClass[w.cls] || 0) + cut.lengthM;
          for (var p = 0; p < cut.pieces.length; p++) {
            if (hl.roads.length < limit) hl.roads.push(cut.pieces[p]); else hl.truncated = true;
          }
        }
        if (io.progress) io.progress({ stage: 'roads', done: t + 1, total: rKeys.length });
      }
    }

    var money = economicLoss(e.buildingAreaM2, e.roadSurfaceM2);
    e.buildingIdr = money.buildingIdr;
    e.roadIdr = money.roadIdr;
    e.totalIdr = money.totalIdr;
    e.totalUsd = money.totalUsd;
    e.partial = result.coverage !== 'full' || e.failedTiles > 0 || e.failedFeatures > 0;
    return result;
  }

  // ================================================================ run tokens
  // Each new polygon (or Clear) starts a new run; results of older runs are ignored.
  function createRunGate() {
    var current = 0;
    return {
      next: function () { return ++current; },
      cancel: function () { current++; },
      isCurrent: function (id) { return id === current; }
    };
  }

  // ================================================================ results and export
  // The values shown and exported. population is included only when verified for this AOI.
  function summaryRow(result) {
    var row = { economic_loss_usd: Math.round(result.economicLossUsd) };
    if (result.population && result.population.ok) row.exposed_population = Math.round(result.population.total);
    row.hospital_count = result.hospitals;
    row.school_count = result.schools;
    return row;
  }
  function toCsv(result) {
    var row = summaryRow(result);
    var cols = Object.keys(row);
    return cols.join(',') + '\r\n' + cols.map(function (c) { return String(row[c]); }).join(',') + '\r\n';
  }

  return {
    economicLoss: economicLoss,
    formatUsd: formatUsd,
    formatCount: formatCount,
    normalizeClass: normalizeClass,
    roadWidth: roadWidth,
    decodeRing: decodeRing,
    decodeBuildingTile: decodeBuildingTile,
    decodeRoadTile: decodeRoadTile,
    tileKeysForBbox: tileKeysForBbox,
    validateAoi: validateAoi,
    prepareAoi: prepareAoi,
    insideAoi: insideAoi,
    buildingExposure: buildingExposure,
    roadExposure: roadExposure,
    countFacilities: countFacilities,
    cellFraction: cellFraction,
    populationInAoi: populationInAoi,
    coverageStatus: coverageStatus,
    runAssessment: runAssessment,
    createRunGate: createRunGate,
    summaryRow: summaryRow,
    toCsv: toCsv
  };
});
