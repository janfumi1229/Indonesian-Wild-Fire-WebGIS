# prepare_data.py: turn the large term-project data into small web-ready files.
# Run with the Python that ships with QGIS (it includes GDAL):
#   "C:\Program Files\QGIS 3.40.10\bin\python-qgis-ltr.bat" prepare_data.py <data folder> <provinces.geojson>
# Add --skip-raster to rebuild only the vector files.
import json
import os
import sys
import time

import numpy as np
from osgeo import gdal, ogr

gdal.UseExceptions()
ogr.UseExceptions()

DATA = os.path.abspath(sys.argv[1])
PROVINCES = os.path.abspath(sys.argv[2])
SKIP_RASTER = "--skip-raster" in sys.argv
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "image", "src", "data")
os.makedirs(OUT, exist_ok=True)

RASTER_RES = 250  # metres per pixel in the web raster (source is 10 m)


def log(text):
    print(time.strftime("%H:%M:%S"), text, flush=True)


# Five decimal places of a degree is about one metre, which is enough for a web map
def rounded(coords, digits=5):
    """Round nested coordinate lists to keep the GeoJSON files small."""
    if isinstance(coords[0], (int, float)):
        return [round(coords[0], digits), round(coords[1], digits)]
    return [rounded(c, digits) for c in coords]


# Turn an OGR geometry and a dictionary of attributes into one GeoJSON feature
def feature(geom, props):
    g = json.loads(geom.ExportToJson())
    g["coordinates"] = rounded(g["coordinates"])
    return {"type": "Feature", "properties": props, "geometry": g}


def save(name, features):
    path = os.path.join(OUT, name)
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"type": "FeatureCollection", "features": features}, f,
                  ensure_ascii=False, separators=(",", ":"))
    log("%s: %d features, %.1f MB" % (name, len(features), os.path.getsize(path) / 1e6))


# ---------- 1. Provinces (polygon) ----------
prov_ds = ogr.Open(PROVINCES)
provinces = []  # (name, iso, geometry)
for ft in prov_ds.GetLayer(0):
    provinces.append((ft.GetField("shapeName"), ft.GetField("shapeISO"),
                      ft.GetGeometryRef().Clone()))

# study area = the five provinces, slightly buffered so coastal features are kept
area = ogr.Geometry(ogr.wkbMultiPolygon)
for _, _, g in provinces:
    simple = g.SimplifyPreserveTopology(0.01).Buffer(0.02)
    area = simple if area.IsEmpty() else area.Union(simple)
prepared = area.CreatePreparedGeometry()

# ---------- 2. Fire hotspots (point): high-confidence detections, August to October ----------
log("reading fire hotspots")
# Remove the size limit, because the fire GeoJSON file is very large
gdal.SetConfigOption("OGR_GEOJSON_MAX_OBJ_SIZE", "0")
fire_ds = ogr.Open(os.path.join(DATA, "kalimantan_fire_2026_aug_oct.geojson"))
fire_layer = fire_ds.GetLayer(0)

# every detection as [lon, lat, high confidence], used to count fires inside a drawn polygon
every = []
for ft in fire_layer:
    g = ft.GetGeometryRef()
    every.append([round(g.GetX(), 5), round(g.GetY(), 5), 1 if ft.GetField("confidence") == "h" else 0])
with open(os.path.join(OUT, "fire_all.json"), "w", encoding="utf-8") as f:
    json.dump({"points": every}, f, separators=(",", ":"))
log("fire_all.json: %d detections" % len(every))

# the map itself shows the high-confidence detections only
fire_layer.SetAttributeFilter("confidence = 'h'")
fires = []
for ft in fire_layer:
    hhmm = "%04d" % ft.GetField("acq_time")
    fires.append(feature(ft.GetGeometryRef(), {
        "acq_date": ft.GetFieldAsString("acq_date").replace("/", "-"),
        "acq_time": hhmm[:2] + ":" + hhmm[2:] + " UTC",
        "frp": ft.GetField("frp"),
        "brightness": ft.GetField("brightness"),
        "daynight": ft.GetField("daynight"),
    }))
save("fires.geojson", fires)

log("counting hotspots per province")
fire_layer.SetAttributeFilter(None)
prov_features = []
for name, iso, geom in provinces:
    fire_layer.SetSpatialFilter(geom.SimplifyPreserveTopology(0.002))
    total = high = 0
    for ft in fire_layer:
        total += 1
        high += ft.GetField("confidence") == "h"
    prov_features.append(feature(geom.SimplifyPreserveTopology(0.003),
                                 {"name": name, "iso": iso, "hotspots": total, "high": int(high)}))
    log("  %s: %d (%d high confidence)" % (name, total, high))
fire_layer.SetSpatialFilter(None)
save("provinces.geojson", prov_features)

# ---------- 3. Main roads (line) ----------
log("filtering roads")
road_ds = ogr.Open(os.path.join(DATA, "OSM_Kalimantan", "osm_road.geojson"))
road_layer = road_ds.GetLayer(0)
road_layer.SetAttributeFilter(
    "fclass IN ('motorway','trunk','primary','secondary',"
    "'motorway_link','trunk_link','primary_link','secondary_link')")
roads = []
for ft in road_layer:
    g = ft.GetGeometryRef()
    if not prepared.Intersects(g):
        continue
    roads.append(feature(g.Simplify(0.0002), {
        "name": ft.GetField("name") or "",
        "fclass": ft.GetField("fclass"),
        "ref": ft.GetFieldAsString("ref"),
    }))
save("roads.geojson", roads)

road_ds = None

# ---------- 4. Land cover (raster) ----------
if SKIP_RASTER:
    sys.exit(0)

classes = []
with open(os.path.join(DATA, "Indonesia_lulc_2020", "colormap.txt"), encoding="utf-8") as f:
    for line in f:
        if line.strip():
            v, r, g, b, a, label = line.strip().split(",")
            classes.append({"value": int(v), "color": [int(r), int(g), int(b)], "label": label})

log("clipping and resampling land cover to %d m (this takes a while)" % RASTER_RES)
tmp = os.path.join(os.environ.get("TEMP", "."), "hw6_landcover.tif")
last = [0]


def progress(done, _msg, _data):
    if done >= last[0] + 0.1:
        last[0] = done
        log("  %d%%" % round(done * 100))
    return 1


# gdal.Warp clips to the province outlines and resamples from 10 m pixels to RASTER_RES;
# "mode" keeps the most frequent class in each new pixel, so no new class values appear
gdal.SetCacheMax(2 * 1024 ** 3)
out_ds = gdal.Warp(
    tmp, os.path.join(DATA, "Indonesia_lulc_2020", "Indonesian_Malaysian_Hybrid_Landcover_2020.tif"),
    xRes=RASTER_RES, yRes=RASTER_RES, targetAlignedPixels=True,
    resampleAlg="mode", cutlineDSName=PROVINCES, cropToCutline=True,
    srcNodata=0, dstNodata=0, multithread=True, warpMemoryLimit=1024 ** 3,
    warpOptions=["NUM_THREADS=ALL_CPUS"], creationOptions=["COMPRESS=LZW"],
    callback=progress)

values = out_ds.GetRasterBand(1).ReadAsArray()
gt = out_ds.GetGeoTransform()
height, width = values.shape

# Colour each class with the red, green and blue values from colormap.txt (4th band = opacity)
rgba = np.zeros((4, height, width), dtype=np.uint8)  # value 0 stays transparent
for c in classes:
    mask = values == c["value"]
    for band in range(3):
        rgba[band][mask] = c["color"][band]
    rgba[3][mask] = 255

mem = gdal.GetDriverByName("MEM").Create("", width, height, 4, gdal.GDT_Byte)
for band in range(4):
    mem.GetRasterBand(band + 1).WriteArray(rgba[band])
gdal.GetDriverByName("PNG").CreateCopy(os.path.join(OUT, "landcover.png"), mem, options=["ZLEVEL=9"])
aux = os.path.join(OUT, "landcover.png.aux.xml")
if os.path.exists(aux):
    os.remove(aux)

present = set(np.unique(values).tolist())
# The web page needs the extent to place the image, and the classes for the legend and popup
with open(os.path.join(OUT, "landcover.json"), "w", encoding="utf-8") as f:
    json.dump({
        "extent": [gt[0], gt[3] + gt[5] * height, gt[0] + gt[1] * width, gt[3]],  # EPSG:3857
        "size": [width, height],
        "resolution": RASTER_RES,
        "classes": [c for c in classes if c["value"] in present],
    }, f, indent=1)
out_ds = None
os.remove(tmp)
log("landcover.png: %d x %d, %.1f MB" % (width, height, os.path.getsize(os.path.join(OUT, "landcover.png")) / 1e6))
