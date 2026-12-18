# verify_reference.py: independent reference values for the real-data polygons in real_aois.json,
# computed directly from the ORIGINAL source files (Data/ and the raw GHS-POP GeoTIFFs) with
# GDAL, Shapely and pyproj (WGS84 ellipsoid geodesics). Nothing here uses the website code or
# the preprocessed tiles. Results are compared with tests/output/real_data_web.json (Node) and,
# if present, tests/output/real_data_browser.json (values read from the running website).
#
#   "C:\Program Files\QGIS 3.40.10\bin\python-qgis-ltr.bat" tests\verify_reference.py
#
# Expected differences: Turf.js measures on a sphere, the reference on the WGS84 ellipsoid,
# so areas and lengths may differ by up to about 1 % near the equator. Counts must match exactly.
import glob
import json
import os
import sys

import numpy as np
import shapely
from osgeo import gdal, ogr
from pyproj import Geod

gdal.UseExceptions()
ogr.UseExceptions()
gdal.SetConfigOption("OGR_GEOJSON_MAX_OBJ_SIZE", "0")

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..")
DATA = os.path.join(ROOT, "Data", "OSM_Kalimantan")
GHSL = glob.glob(os.path.join(ROOT, "scripts", "raw", "ghsl", "GHS_POP_E2020_*.tif"))
GEOD = Geod(ellps="WGS84")
TOL_MEASURE = 0.01            # 1 % for areas, lengths, money and population

# the website configuration (same config.js the site uses), exported by real_data_check.js
CONFIG = json.load(open(os.path.join(HERE, "output", "config.json"), encoding="utf-8"))

aois = json.load(open(os.path.join(HERE, "real_aois.json"), encoding="utf-8"))
polys = {a["name"]: shapely.Polygon(a["geometry"]["coordinates"][0]) for a in aois}
union_box = shapely.box(*shapely.union_all(list(polys.values())).bounds).buffer(0.01)


def geod_area(g):
    return abs(GEOD.geometry_area_perimeter(g)[0])


def geod_length(g):
    return GEOD.geometry_length(g)


def scan(path, keep):
    """One pass over a large source file, keeping features near the polygons."""
    ds = ogr.Open(path)
    lyr = ds.GetLayer(0)
    lyr.SetSpatialFilterRect(*union_box.bounds)
    out = []
    for ft in lyr:
        g = shapely.from_wkb(bytes(ft.GetGeometryRef().ExportToWkb()))
        if g.intersects(union_box):
            rec = keep(ft, g)
            if rec:
                out.append(rec)
    return out


print("reading buildings (original file, about 2 minutes)...", flush=True)
buildings = scan(os.path.join(DATA, "osm_building.geojson"),
                 lambda ft, g: (int(ft.GetField("osm_id")), shapely.make_valid(g) if not g.is_valid else g))
# the same duplicate rule as the preprocessing: drop a building lying >= 95 % inside a larger one
geoms = np.array([b[1] for b in buildings])
areas = shapely.area(geoms)
tree = shapely.STRtree(geoms)
ai, bi = tree.query(geoms, predicate="intersects")
m = ai != bi
ai, bi = ai[m], bi[m]
inter = shapely.area(shapely.intersection(geoms[ai], geoms[bi]))
drop = set()
for a, b, ia in zip(ai, bi, inter):
    if ia >= 0.95 * areas[a] and (areas[b] > areas[a] or (areas[b] == areas[a] and buildings[b][0] < buildings[a][0])):
        drop.add(a)
print("  %d buildings near the polygons, %d duplicates" % (len(buildings), len(drop)))

print("reading roads (original file)...", flush=True)
roads = scan(os.path.join(DATA, "osm_road.geojson"), lambda ft, g: ((ft.GetField("fclass") or "").strip().lower(), g))
print("reading facilities (original file)...", flush=True)
facilities = scan(os.path.join(DATA, "osm_pois.geojson"),
                  lambda ft, g: ((ft.GetField("fclass") or "").strip().lower(), g)
                  if (ft.GetField("fclass") or "").strip().lower() in ("hospital", "school") else None)

vrt = gdal.BuildVRT("", GHSL) if GHSL else None

ref = {}
for name, P in polys.items():
    r = {}
    # buildings: area of each footprint inside P (ellipsoidal)
    area = 0.0
    count = 0
    for k, (osm_id, g) in enumerate(buildings):
        if k in drop or not g.intersects(P):
            continue
        part = g.intersection(P)
        a = geod_area(part) if not part.is_empty else 0.0
        if a > 0:
            area += a
            count += 1
    r["building_area_m2"] = area
    r["building_count"] = count
    # roads: clipped length per class
    by_class = {}
    surface = 0.0
    for cls, g in roads:
        if cls in CONFIG["EXCLUDED_ROAD_CLASSES"] or not g.intersects(P):
            continue
        length = geod_length(g.intersection(P))
        if length <= 0:
            continue
        by_class[cls] = by_class.get(cls, 0.0) + length
        surface += length * CONFIG["ROAD_WIDTHS_M"].get(cls, CONFIG["DEFAULT_ROAD_WIDTH_M"])
    r["road_length_by_class_m"] = by_class
    r["road_surface_m2"] = surface
    r["loss_usd"] = (area * CONFIG["BUILDING_COST_IDR_PER_M2"] + surface * CONFIG["ROAD_COST_IDR_PER_M2"]) / CONFIG["IDR_PER_USD"]
    # facilities: representative point inside the area, boundary included
    for cls in ("hospital", "school"):
        r[cls + "s"] = sum(1 for c, g in facilities if c == cls and P.covers(g.point_on_surface()))
    # population: area-weighted sum of GHS-POP cells (planar share of each 3" cell)
    if vrt is not None:
        gt = vrt.GetGeoTransform()
        minx, miny, maxx, maxy = P.bounds
        c0 = int(np.floor((minx - gt[0]) / gt[1])); c1 = int(np.floor((maxx - gt[0]) / gt[1]))
        r0 = int(np.floor((maxy - gt[3]) / gt[5])); r1 = int(np.floor((miny - gt[3]) / gt[5]))
        arr = vrt.GetRasterBand(1).ReadAsArray(c0, r0, c1 - c0 + 1, r1 - r0 + 1).astype(np.float64)
        cols, rows = np.meshgrid(np.arange(c0, c1 + 1), np.arange(r0, r1 + 1))
        x0 = gt[0] + cols * gt[1]; y0 = gt[3] + rows * gt[5]
        cells = shapely.box(x0.ravel(), (y0 + gt[5]).ravel(), (x0 + gt[1]).ravel(), y0.ravel())
        share = shapely.area(shapely.intersection(cells, P)) / shapely.area(cells)
        r["population"] = float((arr.ravel() * share).sum())
    ref[name] = r
    print(name, json.dumps({k: (round(v, 3) if isinstance(v, float) else v) for k, v in r.items() if k != "road_length_by_class_m"}))

os.makedirs(os.path.join(HERE, "output"), exist_ok=True)
json.dump(ref, open(os.path.join(HERE, "output", "real_data_reference.json"), "w"), indent=1)

# ---------------------------------------------------------------- compare
failures = 0


def compare(label, web, refv, exact=False):
    global failures
    if exact:
        ok = web == refv
        diff = "" if ok else "(web %s, reference %s)" % (web, refv)
    else:
        rel = abs(web - refv) / refv if refv else abs(web)
        ok = rel <= TOL_MEASURE
        diff = "rel. diff %.4f %%" % (rel * 100)
    failures += 0 if ok else 1
    print("  %-4s %-28s web %-18s ref %-18s %s" % ("ok" if ok else "FAIL", label,
          ("%.3f" % web) if isinstance(web, float) else web, ("%.3f" % refv) if isinstance(refv, float) else refv, diff))


for src_name in ("real_data_web.json", "real_data_browser.json"):
    path = os.path.join(HERE, "output", src_name)
    if not os.path.exists(path):
        continue
    web = json.load(open(path, encoding="utf-8"))
    print("\nComparison with %s" % src_name)
    for name, r in ref.items():
        if name not in web or name.startswith("_"):
            continue
        w = web[name]
        print(name)
        if "building_area_m2" in w:
            compare("building area m2", w["building_area_m2"], r["building_area_m2"])
            compare("buildings exposed (count)", w["building_count"], r["building_count"], exact=True)
            compare("road surface m2", w["road_surface_m2"], r["road_surface_m2"])
            for cls in sorted(set(r["road_length_by_class_m"]) | set(w.get("road_length_by_class_m", {}))) if "road_length_by_class_m" in w else []:
                compare("  road length " + cls, w["road_length_by_class_m"].get(cls, 0.0), r["road_length_by_class_m"].get(cls, 0.0))
        compare("economic loss USD", w["loss_usd"], r["loss_usd"])
        compare("hospitals", w["hospitals"], r["hospitals"], exact=True)
        compare("schools", w["schools"], r["schools"], exact=True)
        if w.get("population") is not None and "population" in r:
            compare("population", w["population"], r["population"])

print("\n%s" % ("ALL COMPARISONS PASSED" if failures == 0 else "%d COMPARISONS FAILED" % failures))
sys.exit(1 if failures else 0)
