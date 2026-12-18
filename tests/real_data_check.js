// real_data_check.js: run the website's assessment code (AssessmentCore.runAssessment, the same
// function the Web Worker uses) on the deployed data tiles for a few real polygons, and write
// the results to tests/output/real_data_web.json. tests/verify_reference.py then compares them
// with an independent GDAL/Shapely computation from the original source files.
//   node tests/real_data_check.js
'use strict';
const fs = require('fs');
const path = require('path');
const SRC = path.join(__dirname, '..', 'HW6', 'image', 'src');
const CONFIG = require(path.join(SRC, 'js', 'config.js'));
const C = require(path.join(SRC, 'js', 'assessment-core.js'));
const AOIS = require('./real_aois.json');

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(SRC, rel.replace(/^\.\//, '')), 'utf8'));
}
const io = {
  json: name => Promise.resolve(readJson(CONFIG.DATA[name])),
  tile: (kind, key, index) => {
    const dir = kind === 'buildings' ? CONFIG.DATA.buildingDir : CONFIG.DATA.roadDir;
    const json = readJson(dir + key + '.json');
    return Promise.resolve(kind === 'buildings' ? C.decodeBuildingTile(json, index) : C.decodeRoadTile(json, index));
  },
  stale: () => false
};

(async function () {
  const out = {};
  for (const aoi of AOIS) {
    const t0 = Date.now();
    const r = await C.runAssessment(aoi.geometry, io, { highlightLimit: 0 });
    out[aoi.name] = {
      coverage: r.coverage,
      building_area_m2: r.economic.buildingAreaM2,
      building_count: r.economic.buildingCount,
      road_length_by_class_m: r.economic.roadLengthByClass,
      road_surface_m2: r.economic.roadSurfaceM2,
      loss_usd: r.economic.totalUsd,
      hospitals: r.facilities.counts.hospital,
      schools: r.facilities.counts.school,
      ms: Date.now() - t0
    };
    console.log(aoi.name, JSON.stringify(out[aoi.name]));
  }
  fs.mkdirSync(path.join(__dirname, 'output'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'output', 'real_data_web.json'), JSON.stringify(out, null, 1));
  // the configuration, for verify_reference.py (QGIS Python cannot run config.js itself)
  fs.writeFileSync(path.join(__dirname, 'output', 'config.json'), JSON.stringify(CONFIG, null, 1));
})().catch(e => { console.error(e); process.exit(1); });
