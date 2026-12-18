// config.js: every model constant in one place.
// Shared by the web page, the Web Workers and the Node test suite (tests/run_tests.js),
// so the numbers used in the tests are exactly the numbers used on the website.
// All monetary constants are stored in IDR; US dollar values are always derived from them.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.APP_CONFIG = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  return {
    // ---------- currency ----------
    // Provisional model assumption for display only. NOT a verified official or annual-average
    // 2025 exchange rate. Change it here; every USD value is recomputed from the IDR values.
    IDR_PER_USD: 16000,

    // ---------- reconstruction costs (South Kalimantan, Pergub No. 020/2024, ASB FY2025) ----------
    // Building: government house types C, D, E, new construction (PDF p. 63), used as a proxy
    // for all buildings. Floors are fixed at 1; the damage ratio is fixed at 100 %.
    BUILDING_COST_IDR_PER_M2: 8458200,
    BUILDING_FLOORS: 1,
    // Road: district HRS-WC asphalt road, new construction (PDF p. 65), used for all motor roads.
    ROAD_COST_IDR_PER_M2: 1042290,
    DAMAGE_RATIO: 1.0,

    // ---------- road widths (provisional project assumption, not statutory widths) ----------
    // fclass values are the Geofabrik/OSM classes found in data/roads.
    ROAD_WIDTHS_M: {
      motorway: 10, trunk: 10, primary: 10,
      secondary: 5, tertiary: 5, motorway_link: 5, trunk_link: 5, primary_link: 5,
      secondary_link: 5, tertiary_link: 5, unclassified: 5,
      residential: 2, service: 2, living_street: 2, track: 2,
      // Geofabrik splits highway=track by tracktype; they are still tracks
      track_grade1: 2, track_grade2: 2, track_grade3: 2, track_grade4: 2, track_grade5: 2
    },
    // Width used for motor-road classes not listed above (reported in the developer console)
    DEFAULT_ROAD_WIDTH_M: 5,
    // Non-motorised classes: never part of the road estimate
    EXCLUDED_ROAD_CLASSES: ['footway', 'cycleway', 'steps', 'pedestrian', 'path', 'bridleway'],

    // ---------- critical facilities ----------
    FACILITY_CLASSES: ['hospital', 'school'],

    // ---------- population ----------
    // Enabled only after the end-to-end test in tests/ and README passed for the local
    // GHS-POP tiles. Set to false to remove every population element from the site.
    POPULATION: {
      enabled: true,
      requestTimeoutMs: 8000,     // per tile request
      jobTimeoutMs: 8000           // whole population job, after which it is omitted
    },

    // ---------- data files (relative to the page) ----------
    DATA: {
      fireIndex: './data/fires/index.json',
      fireDir: './data/fires/',
      buildingIndex: './data/buildings/index.json',
      buildingDir: './data/buildings/',
      roadIndex: './data/roads/index.json',
      roadDir: './data/roads/',
      facilities: './data/facilities.geojson',
      coverage: './data/coverage.geojson',
      provinces: './data/provinces.geojson',
      roadOverview: './data/roads.geojson',
      landcoverMeta: './data/landcover.json',
      landcoverImage: './data/landcover.png',
      populationIndex: './data/population/index.json',
      populationDir: './data/population/'
    },

    // ---------- historical wildfires ----------
    FIRE_YEARS: [2022, 2023, 2024, 2025, 2026],
    FIRE_MONTHS: [8, 9, 10],
    // map colours per year (also used by the monthly chart)
    YEAR_COLORS: {
      2022: '#6a3d9a', 2023: '#1f78b4', 2024: '#c51b7d', 2025: '#f59e0b', 2026: '#d7301f'
    },

    // ---------- map ----------
    MAP_CENTER_LONLAT: [114.0, -0.3],
    MAP_ZOOM: 6.4,
    // buildings and the full road network are drawn only when zoomed in this far
    BUILDING_MIN_ZOOM: 14,
    ROAD_DETAIL_MIN_ZOOM: 12,
    // at most this many exposed building/road pieces are drawn as highlights
    // (drawing only; the calculation always uses every feature)
    HIGHLIGHT_LIMIT: 150000
  };
});
