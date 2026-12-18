# build_data.py: offline preprocessing for the Kalimantan Wildfire Assessment website.
#
# The original datasets in Data/ are far too large for a browser (buildings 1.2 GB,
# roads 466 MB). This script reads them once and writes compact, tiled, web-ready files
# into HW6/image/src/data/. The source files are only read, never modified.
#
# Run with the Python that ships with QGIS (it includes GDAL, NumPy and Shapely):
#   "C:\Program Files\QGIS 3.40.10\bin\python-qgis-ltr.bat" scripts\build_data.py all
# Steps can be run one at a time:
#   fires facilities coverage buildings roads population all
#
# Output summary (all coordinates EPSG:4326 unless stated):
#   data/fires/index.json, data/fires/fires_YYYY.json   hotspot detections per year
#   data/facilities.geojson                             hospitals and schools (points)
#   data/coverage.geojson                               OSM extract boundary (Geofabrik)
#   data/buildings/index.json, data/buildings/X_Y.json  building footprints, 0.05 degree tiles
#   data/roads/index.json, data/roads/X_Y.json          motor roads, split at tile edges
#   data/population/...                                 GHS-POP E2020 GeoTIFF tiles cropped to Kalimantan + preview
#   data/build_report.json                              counts of everything removed or changed
import datetime
import glob
import json
import math
import os
import sys
import time
from collections import defaultdict

import numpy as np
import shapely
from osgeo import gdal, ogr

gdal.UseExceptions()
ogr.UseExceptions()
gdal.SetConfigOption("OGR_GEOJSON_MAX_OBJ_SIZE", "0")   # the GeoJSON files are very large

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
DATA = os.path.join(ROOT, "Data")
OUT = os.path.join(ROOT, "HW6", "image", "src", "data")
RAW = os.path.join(ROOT, "scripts", "raw")          # small downloaded inputs (coverage, population)

FIRE_FILE = os.path.join(DATA, "kalimantan_fire_2022_2026_aug_oct.geojson")
POI_FILE = os.path.join(DATA, "OSM_Kalimantan", "osm_pois.geojson")
BUILDING_FILE = os.path.join(DATA, "OSM_Kalimantan", "osm_building.geojson")
ROAD_FILE = os.path.join(DATA, "OSM_Kalimantan", "osm_road.geojson")
COVERAGE_POLY = os.path.join(RAW, "kalimantan.poly")     # https://download.geofabrik.de/asia/indonesia/kalimantan.poly
GHSL_DIR = os.path.join(RAW, "ghsl")                     # GHS_POP_E2020_GLOBE_R2023A_4326_3ss_V1_0_R*_C*.tif

# Coordinates are stored as integers of 1e-7 degree, which is the native precision of OSM.
SCALE = 10_000_000
TILE = 500_000            # tile size in 1e-7 degree = 0.05 degree (about 5.5 km)

# Non-motorised OSM road classes: never part of the road damage estimate, so not exported.
NON_MOTORISED = {"footway", "cycleway", "steps", "pedestrian", "path", "bridleway"}

# A building that lies at least this share inside another (larger) building is treated as a
# duplicate record or a building part drawn over its main building, and is removed.
DUPLICATE_SHARE = 0.95

report = {}
if os.path.exists(os.path.join(OUT, "build_report.json")):
    with open(os.path.join(OUT, "build_report.json"), encoding="utf-8") as f:
        report = json.load(f)


def log(text):
    print(time.strftime("%H:%M:%S"), text, flush=True)


def write_json(path, obj, pretty=False):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        if pretty:
            json.dump(obj, f, ensure_ascii=False, indent=1)
        else:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))


def save_report():
    report["generated_utc"] = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    write_json(os.path.join(OUT, "build_report.json"), report, pretty=True)


def clear_dir(path, pattern):
    os.makedirs(path, exist_ok=True)
    for f in glob.glob(os.path.join(path, pattern)):
        os.remove(f)


# ---------------------------------------------------------------- fires
def build_fires():
    """Split the combined 2022-2026 detection file into one compact file per year."""
    log("fires: reading " + os.path.basename(FIRE_FILE))
    ds = ogr.Open(FIRE_FILE)
    lyr = ds.GetLayer(0)
    years = defaultdict(list)
    epoch = datetime.datetime(1970, 1, 1)
    for ft in lyr:
        g = ft.GetGeometryRef()
        stamp = ft.GetFieldAsString("observed_at_utc")            # "2022/08/02 05:58:00"
        t = datetime.datetime.strptime(stamp[:16], "%Y/%m/%d %H:%M")
        minutes = int((t - epoch).total_seconds() // 60)
        # longitude and latitude keep the 5 decimals of the source file
        years[t.year].append((minutes, round(g.GetX(), 5), round(g.GetY(), 5), ft.GetField("frp_mw")))
    ds = None

    clear_dir(os.path.join(OUT, "fires"), "*.json")
    index = {"source_file": "Data/" + os.path.basename(FIRE_FILE),
             "fields": {"lon": "longitude (EPSG:4326)", "lat": "latitude (EPSG:4326)",
                        "frp": "fire radiative power, MW (source field frp_mw)",
                        "t": "observation time, minutes since 1970-01-01 00:00 UTC (source field observed_at_utc)"},
             "years": {}}
    for year in sorted(years):
        rows = sorted(years[year])
        monthly = defaultdict(int)
        for r in rows:
            monthly[(epoch + datetime.timedelta(minutes=r[0])).month] += 1
        name = "fires_%d.json" % year
        write_json(os.path.join(OUT, "fires", name), {
            "year": year, "count": len(rows),
            "t": [r[0] for r in rows], "lon": [r[1] for r in rows],
            "lat": [r[2] for r in rows], "frp": [r[3] for r in rows]})
        index["years"][str(year)] = {"file": name, "count": len(rows),
                                     "monthly": {str(m): monthly[m] for m in sorted(monthly)}}
        log("  %d: %d detections %s" % (year, len(rows), dict(monthly)))
    write_json(os.path.join(OUT, "fires", "index.json"), index, pretty=True)
    report["fires"] = {y: v["count"] for y, v in index["years"].items()}


# ---------------------------------------------------------------- coverage
def read_poly(path):
    """Read an Osmosis .poly file into a shapely (Multi)Polygon."""
    rings, current, holes = [], None, []
    with open(path, encoding="utf-8") as f:
        lines = [l.strip() for l in f if l.strip()]
    for line in lines[1:]:
        if line == "END":
            if current is not None:
                (holes if current[0] else rings).append(current[1])
                current = None
            continue
        if current is None:
            current = (line.startswith("!"), [])
            continue
        x, y = line.split()
        current[1].append((float(x), float(y)))
    polys = [shapely.Polygon(r) for r in rings]
    geom = shapely.union_all(polys)
    for h in holes:
        geom = geom.difference(shapely.Polygon(h))
    return geom


def build_coverage():
    geom = read_poly(COVERAGE_POLY)
    write_json(os.path.join(OUT, "coverage.geojson"), {
        "type": "FeatureCollection",
        "features": [{"type": "Feature",
                      "properties": {"name": "OSM extract boundary (Geofabrik Kalimantan)",
                                     "source": "https://download.geofabrik.de/asia/indonesia/kalimantan.poly"},
                      "geometry": json.loads(shapely.to_geojson(geom))}]})
    report["coverage_bounds"] = list(geom.bounds)
    log("coverage: bounds %s" % (geom.bounds,))
    return geom


# ---------------------------------------------------------------- facilities
def build_facilities():
    """Hospitals and schools only. Polygons are reduced to a point that lies inside them."""
    ds = ogr.Open(POI_FILE)
    lyr = ds.GetLayer(0)
    seen = {}
    stats = defaultdict(int)
    points, areas = [], []
    for ft in lyr:
        cls = (ft.GetField("fclass") or "").strip().lower()
        if cls not in ("hospital", "school"):
            continue
        geom = shapely.from_wkb(bytes(ft.GetGeometryRef().ExportToWkb()))
        kind = "node" if geom.geom_type in ("Point", "MultiPoint") else "way_or_relation"
        key = (cls, kind, str(ft.GetField("osm_id")))
        if key in seen:                       # same OSM element listed twice
            stats["duplicate_id_removed"] += 1
            continue
        seen[key] = True
        if not geom.is_valid:
            geom = shapely.make_valid(geom)
            stats["invalid_repaired"] += 1
        rec = {"osm_id": str(ft.GetField("osm_id")), "osm_type": kind, "fclass": cls,
               "name": (ft.GetField("name") or "").strip(), "geom": geom}
        (points if kind == "node" else areas).append(rec)
    ds = None

    # A point of the same class that lies inside a facility polygon is the same facility
    # mapped twice (as node and as area): keep the area. Names are not used for matching.
    kept_points = []
    for p in points:
        if any(a["fclass"] == p["fclass"] and a["geom"].covers(p["geom"]) for a in areas):
            stats["point_inside_same_class_area_removed"] += 1
        else:
            kept_points.append(p)

    features = []
    for rec in areas + kept_points:
        g = rec["geom"]
        if rec["osm_type"] == "node":
            pt, rule = g if g.geom_type == "Point" else g.geoms[0], "osm_point"
        else:
            pt, rule = g.point_on_surface(), "point_on_surface_of_area"
        props = {"osm_id": rec["osm_id"], "osm_type": rec["osm_type"], "fclass": rec["fclass"],
                 "location_rule": rule}
        if rec["name"]:
            props["name"] = rec["name"]
        features.append({"type": "Feature", "properties": props,
                         "geometry": {"type": "Point", "coordinates": [round(pt.x, 7), round(pt.y, 7)]}})
        stats[rec["fclass"] + "_" + rec["osm_type"]] += 1
    write_json(os.path.join(OUT, "facilities.geojson"), {"type": "FeatureCollection", "features": features})
    report["facilities"] = dict(stats)
    log("facilities: %s" % dict(stats))


# ---------------------------------------------------------------- tile helpers
def to_int(coords):
    """float degrees -> int 1e-7 degrees (OSM precision)."""
    return np.rint(np.asarray(coords, dtype=np.float64)[:, :2] * SCALE).astype(np.int64)


def encode_ring(ints, ox, oy):
    """Flat list: first vertex relative to the tile origin, then differences."""
    d = np.empty_like(ints)
    d[0] = ints[0] - (ox, oy)
    d[1:] = ints[1:] - ints[:-1]
    return d.ravel().tolist()


def tile_of(x, y):
    return int(x // TILE), int(y // TILE)


# ---------------------------------------------------------------- buildings
def polygon_parts(geom):
    if geom.geom_type == "Polygon":
        return [geom]
    if geom.geom_type == "MultiPolygon":
        return list(geom.geoms)
    if geom.geom_type == "GeometryCollection":
        out = []
        for g in geom.geoms:
            out.extend(polygon_parts(g))
        return out
    return []


def build_buildings():
    """Validate, de-duplicate and tile the building footprints."""
    log("buildings: pass 1, reading and tiling (about 3.1 million features)")
    ds = ogr.Open(BUILDING_FILE)
    lyr = ds.GetLayer(0)
    tiles = defaultdict(list)       # (tx, ty) -> list of record indices
    records = []                    # (osm_id, wkb of the integer-snapped geometry, multi_tile)
    stats = defaultdict(int)
    for n, ft in enumerate(lyr):
        if n % 500000 == 0:
            log("  %d" % n)
        geom = shapely.from_wkb(bytes(ft.GetGeometryRef().ExportToWkb()))
        # snap to the 1e-7 degree OSM grid first, so the stored geometry is exactly what is analysed
        geom = shapely.set_precision(geom, 1e-7, mode="pointwise")
        if not geom.is_valid:
            geom = shapely.make_valid(geom)
            stats["invalid_repaired"] += 1
        parts = [p for p in polygon_parts(geom) if p.area > 0]
        if not parts:
            stats["empty_or_zero_area_removed"] += 1
            continue
        geom = parts[0] if len(parts) == 1 else shapely.MultiPolygon(parts)
        minx, miny, maxx, maxy = geom.bounds
        x0, y0 = tile_of(round(minx * SCALE), round(miny * SCALE))
        x1, y1 = tile_of(round(maxx * SCALE), round(maxy * SCALE))
        idx = len(records)
        records.append((int(ft.GetField("osm_id")), shapely.to_wkb(geom), (x0, y0) != (x1, y1)))
        for tx in range(x0, x1 + 1):
            for ty in range(y0, y1 + 1):
                tiles[(tx, ty)].append(idx)
    ds = None
    stats["source_features"] = n + 1
    log("  %d records in %d tiles" % (len(records), len(tiles)))

    # pass 2: find duplicates. A record is dropped if it lies >= DUPLICATE_SHARE inside another
    # record that is larger (or equal in area with a smaller osm_id). The rule depends only on the
    # two records, so a building shared by two tiles gets the same decision in both tiles.
    log("buildings: pass 2, duplicate and overlap check")
    dropped = set()
    for k, (key, idxs) in enumerate(tiles.items()):
        if len(idxs) < 2:
            continue
        geoms = shapely.from_wkb([records[i][1] for i in idxs])
        areas = shapely.area(geoms)
        tree = shapely.STRtree(geoms)
        a_idx, b_idx = tree.query(geoms, predicate="intersects")
        mask = a_idx != b_idx
        a_idx, b_idx = a_idx[mask], b_idx[mask]
        if len(a_idx) == 0:
            continue
        inter = shapely.area(shapely.intersection(geoms[a_idx], geoms[b_idx]))
        for a, b, ia in zip(a_idx, b_idx, inter):
            if ia < DUPLICATE_SHARE * areas[a]:
                continue
            ra, rb = idxs[a], idxs[b]
            larger_b = areas[b] > areas[a] or (areas[b] == areas[a] and records[rb][0] < records[ra][0]) \
                or (areas[b] == areas[a] and records[rb][0] == records[ra][0] and rb < ra)
            if larger_b:
                dropped.add(ra)
    stats["duplicate_or_overlaid_removed"] = len(dropped)
    log("  removed %d duplicate / overlaid records" % len(dropped))

    log("buildings: pass 3, writing tiles")
    out_dir = os.path.join(OUT, "buildings")
    clear_dir(out_dir, "*.json")
    index = {}
    kept_total = 0
    for (tx, ty), idxs in tiles.items():
        ox, oy = tx * TILE, ty * TILE
        out = []
        for i in idxs:
            if i in dropped:
                continue
            osm_id, wkb, multi = records[i]
            geom = shapely.from_wkb(wkb)
            polys = []
            for p in polygon_parts(geom):
                rings = [p.exterior] + list(p.interiors)
                polys.append([encode_ring(to_int(r.coords), ox, oy) for r in rings])
            # osm_id is kept only for buildings stored in more than one tile (needed to count them once)
            out.append([osm_id if multi else 0] + polys)
        if out:
            write_json(os.path.join(out_dir, "%d_%d.json" % (tx, ty)), {"x": tx, "y": ty, "b": out})
            index["%d_%d" % (tx, ty)] = len(out)
            kept_total += len(out)
    stats["kept_records"] = len(records) - len(dropped)
    write_json(os.path.join(out_dir, "index.json"), {
        "tile_deg": TILE / SCALE, "scale": SCALE,
        "encoding": "each building: [osm_id or 0, polygon, ...]; polygon: [ring, ...]; ring: flat integer list "
                    "x0,y0,dx1,dy1,... in 1e-7 degree, first vertex relative to the tile origin (x*tile_deg, y*tile_deg)",
        "tiles": index}, pretty=False)
    report["buildings"] = dict(stats)
    log("buildings: %s" % dict(stats))


# ---------------------------------------------------------------- roads
def split_line(ints):
    """Split a polyline (int coords) at every tile edge. Each piece is given to the tile that
    contains the midpoint of its segments, so no piece is counted twice."""
    pieces = []                          # (tile, [points...])
    cur_tile, cur = None, []
    for i in range(len(ints) - 1):
        x0, y0 = int(ints[i][0]), int(ints[i][1])
        x1, y1 = int(ints[i + 1][0]), int(ints[i + 1][1])
        # parameters where the segment crosses a vertical or horizontal tile edge
        ts = {0.0, 1.0}
        for a0, a1 in ((x0, x1), (y0, y1)):
            if a0 == a1:
                continue
            lo, hi = sorted((a0, a1))
            k = lo // TILE + 1
            while k * TILE < hi:
                ts.add((k * TILE - a0) / (a1 - a0))
                k += 1
        ts = sorted(ts)
        pts = [(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t) for t in ts]
        pts = [(int(round(px)), int(round(py))) for px, py in pts]
        for j in range(len(pts) - 1):
            mx = (pts[j][0] + pts[j + 1][0]) / 2
            my = (pts[j][1] + pts[j + 1][1]) / 2
            tile = (int(mx // TILE), int(my // TILE))
            if tile != cur_tile:
                if len(cur) > 1:
                    pieces.append((cur_tile, cur))
                cur_tile, cur = tile, [pts[j]]
            if pts[j + 1] != cur[-1]:
                cur.append(pts[j + 1])
    if len(cur) > 1:
        pieces.append((cur_tile, cur))
    return pieces


def build_roads():
    log("roads: reading and splitting at tile edges")
    ds = ogr.Open(ROAD_FILE)
    lyr = ds.GetLayer(0)
    tiles = defaultdict(list)
    stats = defaultdict(int)
    classes = defaultdict(int)
    for n, ft in enumerate(lyr):
        if n % 100000 == 0:
            log("  %d" % n)
        cls = (ft.GetField("fclass") or "").strip().lower()
        if cls in NON_MOTORISED:
            stats["non_motorised_excluded"] += 1
            continue
        g = ft.GetGeometryRef()
        lines = [g] if g.GetGeometryName() == "LINESTRING" else [g.GetGeometryRef(i) for i in range(g.GetGeometryCount())]
        for line in lines:
            pts = line.GetPoints()
            if not pts or len(pts) < 2:
                stats["empty_removed"] += 1
                continue
            ints = to_int(pts)
            for tile, piece in split_line(ints):
                tiles[tile].append((cls, int(ft.GetField("osm_id")), (ft.GetField("name") or "").strip(),
                                    np.array(piece, dtype=np.int64)))
        classes[cls] += 1
    ds = None
    stats["source_features"] = n + 1

    out_dir = os.path.join(OUT, "roads")
    clear_dir(out_dir, "*.json")
    index = {}
    for (tx, ty), items in tiles.items():
        ox, oy = tx * TILE, ty * TILE
        ctab, ntab, out = [], [], []
        cpos, npos = {}, {}
        for cls, osm_id, name, pts in items:
            if cls not in cpos:
                cpos[cls] = len(ctab); ctab.append(cls)
            if name not in npos:
                npos[name] = len(ntab); ntab.append(name)
            out.append([cpos[cls], osm_id, npos[name], encode_ring(pts, ox, oy)])
        write_json(os.path.join(out_dir, "%d_%d.json" % (tx, ty)), {"x": tx, "y": ty, "c": ctab, "n": ntab, "r": out})
        index["%d_%d" % (tx, ty)] = len(out)
        stats["pieces"] += len(out)
    write_json(os.path.join(out_dir, "index.json"), {
        "tile_deg": TILE / SCALE, "scale": SCALE,
        "encoding": "each road piece: [class index into c, osm_id, name index into n, flat integer coordinates "
                    "as for buildings]; pieces are split at tile edges",
        "tiles": index})
    report["roads"] = dict(stats)
    report["road_classes_exported"] = dict(sorted(classes.items(), key=lambda kv: -kv[1]))
    log("roads: %s" % dict(stats))


# ---------------------------------------------------------------- population
POP_TILE_PX = 1200          # 1200 pixels of 3 arc-seconds = 1 degree
POP_NODATA = -200.0         # marks cells outside Kalimantan (the same NoData value GHSL uses)
POP_MASK_BUFFER = 0.004     # degrees (~450 m): the province outlines in provinces.geojson are
                            # simplified by up to 0.003 degrees, so coastal cells must not be lost


def kalimantan_mask():
    """Union of the five Kalimantan provinces, widened slightly (see POP_MASK_BUFFER)."""
    ds = ogr.Open(os.path.join(OUT, "provinces.geojson"))
    geoms = [shapely.from_wkb(bytes(ft.GetGeometryRef().ExportToWkb())) for ft in ds.GetLayer(0)]
    return shapely.union_all(geoms).buffer(POP_MASK_BUFFER)


def build_population():
    """Cut GHS-POP E2020 (people per cell, 3 arc-second, EPSG:4326) into 1-degree GeoTIFF tiles
    on the original pixel grid (no resampling), cropped to Kalimantan: every cell that does not
    touch the province outlines is set to NoData, and tiles with no cell left are not written.
    Also writes a small preview image for the map (display only)."""
    srcs = sorted(glob.glob(os.path.join(GHSL_DIR, "GHS_POP_E2020_GLOBE_R2023A_4326_3ss_V1_0_R*_C*.tif")))
    if not srcs:
        log("population: no GHSL tiles in %s, skipped" % GHSL_DIR)
        return
    mask = kalimantan_mask()
    mask_ds = ogr.GetDriverByName("Memory").CreateDataSource("mask")
    mask_layer = mask_ds.CreateLayer("mask", geom_type=ogr.wkbMultiPolygon)
    mask_feature = ogr.Feature(mask_layer.GetLayerDefn())
    mask_feature.SetGeometry(ogr.CreateGeometryFromWkb(shapely.to_wkb(mask)))
    mask_layer.CreateFeature(mask_feature)

    vrt = gdal.BuildVRT(os.path.join(RAW, "ghsl_mosaic.vrt"), srcs)
    gt = vrt.GetGeoTransform()
    band = vrt.GetRasterBand(1)
    if band.GetNoDataValue() is not None:
        raise SystemExit("population: the source now declares a NoData value; check how it is used")
    minx, miny, maxx, maxy = mask.bounds
    # pixel window of the mask bounds, snapped outwards to whole 1-degree tiles of the source grid
    c0 = int(math.floor((minx - gt[0]) / gt[1]))
    c1 = int(math.ceil((maxx - gt[0]) / gt[1]))
    r0 = int(math.floor((maxy - gt[3]) / gt[5]))
    r1 = int(math.ceil((miny - gt[3]) / gt[5]))
    c0 -= c0 % POP_TILE_PX; r0 -= r0 % POP_TILE_PX
    out_dir = os.path.join(OUT, "population")
    clear_dir(out_dir, "*.tif")
    tiles = []
    total, kept_cells, masked_cells = 0.0, 0, 0
    preview_rows = []
    driver = gdal.GetDriverByName("GTiff")
    for r in range(r0, r1, POP_TILE_PX):
        prow = []
        for c in range(c0, c1, POP_TILE_PX):
            w = min(POP_TILE_PX, vrt.RasterXSize - c)
            h = min(POP_TILE_PX, vrt.RasterYSize - r)
            arr = band.ReadAsArray(c, r, w, h).astype(np.float64)
            if not np.all(np.isfinite(arr)) or arr.min() < 0:
                raise SystemExit("population: non-finite or negative values in the source")
            west, north = gt[0] + c * gt[1], gt[3] + r * gt[5]
            # cells touching the Kalimantan outline (burn with ALL_TOUCHED)
            m = gdal.GetDriverByName("MEM").Create("", w, h, 1, gdal.GDT_Byte)
            m.SetGeoTransform((west, gt[1], 0, north, 0, gt[5]))
            gdal.RasterizeLayer(m, [1], mask_layer, burn_values=[1], options=["ALL_TOUCHED=TRUE"])
            inside = m.GetRasterBand(1).ReadAsArray() == 1
            n_in = int(inside.sum())
            kept_cells += n_in
            masked_cells += w * h - n_in
            if n_in == 0:                                   # nothing of Kalimantan here: no file
                prow.append(np.zeros((h // 10, w // 10)))
                continue
            arr[~inside] = POP_NODATA
            name = "pop_r%d_c%d.tif" % (r // POP_TILE_PX, c // POP_TILE_PX)
            ds = driver.Create(os.path.join(out_dir, name), w, h, 1, gdal.GDT_Float64,
                               options=["COMPRESS=DEFLATE", "PREDICTOR=3", "TILED=YES",
                                        "BLOCKXSIZE=256", "BLOCKYSIZE=256"])
            ds.SetGeoTransform((west, gt[1], 0, north, 0, gt[5]))
            ds.SetProjection(vrt.GetProjection())
            ds.GetRasterBand(1).SetNoDataValue(POP_NODATA)
            ds.GetRasterBand(1).WriteArray(arr)
            ds = None
            tiles.append({"file": name, "col0": c - c0, "row0": r - r0, "width": w, "height": h,
                          "bbox": [west, north + h * gt[5], west + w * gt[1], north]})
            valid = np.where(inside, arr, 0.0)
            total += float(valid.sum())
            # preview: people per 10 x 10 block (about 1 km)
            prow.append(valid.reshape(h // 10, 10, w // 10, 10).sum(axis=(1, 3)))
        preview_rows.append(np.hstack(prow))
    preview = np.vstack(preview_rows)
    west, north = gt[0] + c0 * gt[1], gt[3] + r0 * gt[5]
    width_px = preview.shape[1] * 10
    height_px = preview.shape[0] * 10
    extent = [west, north + height_px * gt[5], west + width_px * gt[1], north]

    # colour ramp for the preview image only (never used for any calculation)
    ramp = [(255, 255, 204), (255, 237, 160), (254, 217, 118), (254, 178, 76),
            (253, 141, 60), (240, 59, 32), (189, 0, 38)]
    breaks = [1, 5, 25, 100, 250, 1000, 5000]       # people per ~1 km block
    rgba = np.zeros((4,) + preview.shape, dtype=np.uint8)
    for i, b in enumerate(breaks):
        sel = preview >= b
        for k in range(3):
            rgba[k][sel] = ramp[i][k]
        rgba[3][sel] = 220
    mem = gdal.GetDriverByName("MEM").Create("", preview.shape[1], preview.shape[0], 4, gdal.GDT_Byte)
    for k in range(4):
        mem.GetRasterBand(k + 1).WriteArray(rgba[k])
    gdal.GetDriverByName("PNG").CreateCopy(os.path.join(out_dir, "population_preview.png"), mem, options=["ZLEVEL=9"])
    aux = os.path.join(out_dir, "population_preview.png.aux.xml")
    if os.path.exists(aux):
        os.remove(aux)

    write_json(os.path.join(out_dir, "index.json"), {
        "product": "GHS-POP R2023A, epoch 2020, 3 arc-second, EPSG:4326 (GHS_POP_E2020_GLOBE_R2023A_4326_3ss_V1_0)",
        "doi": "10.2905/2FF68A52-5B5B-4A22-8F40-C41DA8332CFE",
        "source_url": "https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/GHS_POP_GLOBE_R2023A/GHS_POP_E2020_GLOBE_R2023A_4326_3ss/V1-0/tiles/",
        "source_tiles": [os.path.basename(s) for s in srcs],
        "licence": "CC BY 4.0, (c) European Union",
        "year": 2020, "units": "count", "unit_label": "residential population per grid cell",
        "crs": "EPSG:4326", "pixel_deg": [gt[1], -gt[5]], "nodata": POP_NODATA,
        "crop": "cells that do not touch the Kalimantan province outlines (widened by %s degree) are NoData; "
                "tiles without any such cell are not provided" % POP_MASK_BUFFER,
        "origin": [west, north], "width": width_px, "height": height_px, "extent": extent,
        "tile_px": POP_TILE_PX, "tiles": tiles,
        "preview": {"file": "population_preview.png", "extent": extent, "block_px": 10,
                    "breaks": breaks, "colors": ["rgb(%d,%d,%d)" % c for c in ramp]},
        "sum_of_cells": total, "cells_kept": kept_cells, "cells_cropped": masked_cells}, pretty=True)
    report["population"] = {"tiles": len(tiles), "extent": extent, "sum_of_cells": total,
                            "cells_kept": kept_cells, "cells_cropped": masked_cells}
    log("population: %d tiles, extent %s, people inside Kalimantan %.0f, cells kept %d, cropped %d"
        % (len(tiles), extent, total, kept_cells, masked_cells))


if __name__ == "__main__":
    steps = sys.argv[1:] or ["all"]
    every = "all" in steps
    coverage = None
    if every or "coverage" in steps:
        coverage = build_coverage()
    if every or "fires" in steps:
        build_fires()
    if every or "facilities" in steps:
        build_facilities()
    if every or "population" in steps:
        build_population()
    if every or "roads" in steps:
        build_roads()
    if every or "buildings" in steps:
        build_buildings()
    save_report()
    log("done")
