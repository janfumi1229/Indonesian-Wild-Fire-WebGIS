# Kalimantan Wildfire Assessment

A static WebGIS for Kalimantan, Indonesia, with two views:

- **Historical Wildfires**: satellite hotspot detections, August to October, 2022–2026.
- **Loss Assessment**: draw a hypothetical fire perimeter and get the estimated reconstruction cost of the buildings and roads inside it, the hospitals and schools inside it, and the affected population.

Everything runs in the browser (OpenLayers, Turf.js, Web Workers). There is no backend, database or API key.

## Local testing

```sh
python scripts/serve.py
```

Open <http://127.0.0.1:8000/HW6/image/src/> (source) or <http://127.0.0.1:8000/docs/> (the build that GitHub Pages serves). Opening `index.html` directly from disk does not work, because browsers block workers and `fetch` on `file://`.

Tests:

```sh
node tests/run_tests.js                 # 86 synthetic tests, no data needed, a few seconds
node tests/real_data_check.js           # website code on the real tiles, three polygons
"C:\Program Files\QGIS 3.40.10\bin\python-qgis-ltr.bat" tests\verify_reference.py
                                        # compares against GDAL/Shapely/pyproj on the original files
```

## Project structure

```
HW6/image/src/            website source (edit here)
  index.html
  css/style.css
  js/config.js            all prices, exchange rate, road classes and widths
  js/assessment-core.js   calculations; shared by the workers and the tests
  js/assessment.worker.js buildings, roads, hospitals, schools
  js/population.worker.js population (optional, separate job)
  js/map.js history.js draw.js population.js assessment.js main.js
  lib/                    vendored libraries (see lib/LICENSES.md)
  data/                   web-ready data made by scripts/build_data.py
docs/                     generated copy for GitHub Pages (do not edit)
scripts/build_data.py     Data/ -> src/data/ (needs QGIS 3.40's Python)
scripts/build_docs.py     src/ -> docs/, with deployment checks
scripts/serve.py          local static server
scripts/prepare_data.py   older script that made landcover.*, provinces.geojson, roads.geojson
tests/
Data/                     original source datasets (never modified, not published)
```

## Calculation method

Let **P** be the polygon drawn by the user. Only what lies inside P is counted. Every included building part and road part is assumed to be completely destroyed. The damage ratio is 100 % and is applied once.

The result is a **hypothetical full-destruction reconstruction cost at fixed unit prices**. It is not an observed loss, not a probability of damage, and not an upper bound on all socioeconomic costs. Hotspot detections and layer visibility do not enter the calculation.

```
D_building_IDR = Σ_i  Area(B_i ∩ P) [m²] × 1 floor × 8,458,200 IDR/m² × 1.0
D_road_IDR     = Σ_j  Length(R_j ∩ P) [m] × W_j [m] × 1,042,290 IDR/m² × 1.0
D_USD          = (D_building_IDR + D_road_IDR) / E          E = 16,000 IDR/USD
```

Values keep full precision internally. Only the displayed total is rounded to whole dollars.

### Buildings

- Every building, including non-residential ones, uses a single-storey general residence as its proxy. Actual floors and heights are not used.
- The footprint is clipped to P (holes respected) and measured with `turf.area`. A building that only touches the boundary contributes zero.
- Price: new construction of government house types C, D and E (*Rumah Negara Tipe C D E*), 8,458,200 IDR/m² (528.6375 USD/m² at E = 16,000).
- Duplicates: during preprocessing a footprint is dropped if at least 95 % of it lies inside another, larger footprint. This removes repeated records and building parts drawn over their main building (1,282 of 3,143,119). Footprints that overlap by less than that are all kept.

### Roads

- Each road is split at every crossing with the boundary of P; only the pieces inside are measured (haversine length). Concave polygons and roads that enter and leave several times are handled.
- Price: new construction of a district HRS-WC asphalt road (*Konstruksi HRS-WC*), 1,042,290 IDR/m² (65.143125 USD/m²), used as a proxy for all motor roads. It is not a market price for wildfire repair.
- The calculation uses all motor-road classes from the original `osm_road.geojson`. The older `data/roads.geojson` holds only main roads with simplified geometry and is used only to draw the zoomed-out road layer.

| Width | `fclass` | IDR per metre | USD per metre |
|---|---|---|---|
| 10 m | motorway, trunk, primary | 10,422,900 | 651.43125 |
| 5 m | secondary, tertiary, unclassified, all `*_link` of the above | 5,211,450 | 325.715625 |
| 2 m | residential, service, living_street, track, track_grade1–5 | 2,084,580 | 130.28625 |
| excluded | footway, cycleway, steps, pedestrian, path, bridleway | | |
| 5 m default | any other class (in this extract: busway, unknown), reported in the browser console | | |

The widths are provisional assumptions of this project. They are not statutory widths. The USD columns are for checking only; the code always computes from IDR.

The graded repair prices in the original assessment document (houses 2,537,460 / 3,806,190 / 5,497,830 IDR/m² and roads 345,210 / 411,810 / 844,710 IDR/m² for light / moderate / heavy damage) are recorded here for traceability only. They are not used.

### Hospitals and schools

- Only `fclass = hospital` and `fclass = school` (or `amenity` with the same values). Clinics, universities, kindergartens and so on are excluded.
- De-duplicated by OSM element type and ID. A point inside an area of the same class would be merged into that area. Names are never used for matching.
- In this extract every hospital and school is an area (175 and 3,207). Each is located by a representative point inside the area (Shapely `point_on_surface`) and counted if that point is inside P, boundary included. The source file does not distinguish ways from relations.
- Areas nested inside another area of the same class are counted separately (7 hospital areas and 73 school areas are nested). Some may be a building mapped inside its own campus.
- Facilities have no price of their own. Their buildings are already part of the building cost.

### Population

- Product: GHS-POP R2023A, epoch 2020, 3 arc-second (about 90 m), EPSG:4326, **people per cell**. It is a modelled estimate of residential population.
- Affected population = Σ cell value × (area of cell ∩ P / area of cell), assuming uniform density within a cell. The sum is rounded to whole people. It is labelled "Affected Population" in the interface and `exposed_population` in the exports.
- **The data are cropped to Kalimantan.** Cells that do not touch the outline of the five Kalimantan provinces (widened by 0.004° ≈ 450 m, because the outline in `provinces.geojson` is simplified) are NoData, and tiles without any such cell are not published. Only the part of P inside Kalimantan counts: a polygon that crosses the Sarawak or Sabah border or the coast counts its Kalimantan side only (the partial-coverage warning already says so). A cell that straddles the border is counted whole. A polygon with no Kalimantan cell at all (Malaysia, open sea) gets no population value, not zero. The cropped data hold 16,671,928 people, close to the 2020 census total for Kalimantan.
- Invalid cell values (not NoData) or a failed tile request give no value (never zero). A valid zero is shown as 0.
- If the query fails or takes longer than 8 s, the indicator and its export fields are left out for that polygon. Set `POPULATION.enabled` to `false` in `config.js` to remove the feature entirely.
- Population has no price.

### Data coverage

The OSM data cover the Geofabrik Kalimantan extract (Indonesian Borneo). A polygon entirely outside it gets no estimate; a polygon partly outside is marked as a partial estimate. OpenStreetMap completeness varies, so unmapped buildings, roads and facilities are not counted.

## Exchange rate configuration

`IDR_PER_USD` in [`HW6/image/src/js/config.js`](HW6/image/src/js/config.js). The default 16,000 is a provisional value for display. **It is not a verified official or annual-average 2025 rate.** All USD values are recomputed from IDR when it changes. There is no live exchange-rate request.

## Road width configuration

`ROAD_WIDTHS_M`, `DEFAULT_ROAD_WIDTH_M` and `EXCLUDED_ROAD_CLASSES` in the same file. No rebuild of the data is needed, except that classes excluded as non-motorised are not exported by `build_data.py`. After changing `src/`, run `python scripts/build_docs.py`.

## Adding or replacing annual wildfire data

1. Put the detections into `Data/kalimantan_fire_2022_2026_aug_oct.geojson` (points, WGS84, fields `observed_at_utc` and `frp_mw`), or change `FIRE_FILE` in `scripts/build_data.py`. Use one file without overlapping copies of the same detections.
2. Run `"C:\Program Files\QGIS 3.40.10\bin\python-qgis-ltr.bat" scripts\build_data.py fires`. It writes one file per year and recomputes all counts in `data/fires/index.json`.
3. To show a year outside 2022–2026, add it to `FIRE_YEARS` and `YEAR_COLORS` in `config.js`. A listed year without data is shown as "Data unavailable".
4. Run `python scripts/build_docs.py`.

## Rebuilding the other data

```bat
"C:\Program Files\QGIS 3.40.10\bin\python-qgis-ltr.bat" scripts\build_data.py all
```

Inputs: the files in `Data/`, `scripts/raw/kalimantan.poly`, and for population the four GHS-POP tiles `R9_C29`, `R9_C30`, `R10_C29`, `R10_C30` unzipped into `scripts/raw/ghsl/`. Counts of removed records are written to `data/build_report.json`.

## GitHub Pages deployment

1. `python scripts/build_docs.py` (creates `docs/`, about 350 MB in about 18,000 files).
2. Create a Git repository **in this project folder** and push it to GitHub. `.gitignore` keeps out the source data, the raw downloads and the coursework folders.
3. On GitHub: Settings → Pages → Build and deployment → Deploy from a branch → `main`, folder `/docs`.
4. The site appears at `https://<user>.github.io/<repository>/`. All paths are relative, so the repository name does not matter.

## Validation

Run on 17 December 2026.

- `tests/run_tests.js`: 86 of 86 pass, including the specified cases (52,863.75, 15,859.125, 65,143.125, 32,571.5625, 13,028.625 USD; 158 people; 3 hospitals and 5 schools; $118,007; three CSV columns when population is disabled, times out, hits NoData or is unverified; valid zero; late responses).
- `tests/verify_reference.py`: three real polygons computed by the website and independently from the original files.

| Polygon | Buildings (count) | Loss, website | Loss, reference | Difference | Hospitals | Schools | Population, website = reference |
|---|---|---|---|---|---|---|---|
| Palangka Raya, 3.3 km square | 13,994 = 13,994 | $1,391,234,258 | $1,385,150,916 | 0.44 % | 5 = 5 | 38 = 38 | 31,280 |
| Banjarmasin, concave, crosses tiles | 72,762 = 72,762 | $4,552,311,276 | $4,532,350,555 | 0.44 % | 9 = 9 | 116 = 116 | 351,087 |
| Rural triangle | 33 = 33 | $27,866,774 | $27,811,603 | 0.20 % | 0 = 0 | 0 = 0 | 337 |

The remaining difference is the Earth model: Turf.js measures on a sphere, the reference on the WGS84 ellipsoid.

## Data sources actually used

| Data | Product and date | Licence / attribution | Processing |
|---|---|---|---|
| Hotspot detections | `kalimantan_fire_2022_2026_aug_oct.geojson` (file dated 9 Dec 2026), 433,240 detections, 1 Aug–31 Oct of each year, from [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov/). The file records time, position and FRP only; satellite, product version and confidence are not included | NASA open data; credit NASA FIRMS | Split by year, no sampling, no detections removed |
| Buildings, roads, hospitals, schools | OpenStreetMap extract in Geofabrik layer format (files dated 2 Dec 2026; the OSM snapshot date is not recorded in the files) | [ODbL 1.0, © OpenStreetMap contributors](https://www.openstreetmap.org/copyright) | Tiled at 0.05°, coordinates at 10⁻⁷°, duplicates as described above |
| OSM coverage boundary | [Geofabrik `kalimantan.poly`](https://download.geofabrik.de/asia/indonesia/kalimantan/kalimantan.poly), retrieved 17 Dec 2026 | Geofabrik / OpenStreetMap | Converted to GeoJSON |
| Population | [GHS-POP R2023A, E2020, 4326, 3ss, V1-0](https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/GHS_POP_GLOBE_R2023A/GHS_POP_E2020_GLOBE_R2023A_4326_3ss/V1-0/), retrieved 17 Dec 2026. Schiavina, M., Freire, S., Carioli, A. & MacManus, K. (2023). European Commission, Joint Research Centre. [doi:10.2905/2FF68A52-5B5B-4A22-8F40-C41DA8332CFE](https://doi.org/10.2905/2FF68A52-5B5B-4A22-8F40-C41DA8332CFE) | CC BY 4.0, © European Union | Cropped to Kalimantan, cut into 1° GeoTIFF tiles on the original grid, no resampling; a coloured preview is made for display only |
| Provincial boundaries | [geoBoundaries](https://www.geoboundaries.org/) Indonesia ADM1, five Kalimantan provinces | See geoBoundaries for the layer's licence | Simplified by `prepare_data.py`; display only |
| Land cover 2020 | Indonesian-Malaysian Hybrid Land Cover 2020 (10 m GeoTIFF supplied with the course project) | Licence not recorded with the supplied file; check before wider redistribution | Resampled to 250 m (mode), coloured PNG; display only |
| Basemaps (loaded at runtime) | [OpenStreetMap tiles](https://operations.osmfoundation.org/policies/tiles/); [Sentinel-2 cloudless 2016](https://s2maps.eu) | © OpenStreetMap contributors; Sentinel-2 cloudless by EOX IT Services GmbH, CC BY 4.0 (contains modified Copernicus Sentinel data 2016) | The "Light" basemap is the OSM tiles with a CSS filter |

### How the population source was chosen and tested (17 Dec 2026)

1. WorldPop's catalogue API (`https://hub.worldpop.org/rest/data/pop/...`) responded and lists Indonesian 100 m products.
2. WorldPop's data host (`https://data.worldpop.org/...`, including a Range request for `idn_pop_2020_CN_100m_R2025A_v1.tif`) and statistics API (`https://api.worldpop.org/v1/services/stats`) reset every connection from the development network (curl and Node), and browser requests failed. They could not be verified, so they are not used.
3. The JRC GHSL open-data server served the official GHS-POP tiles over HTTPS. They are CC BY 4.0, so they were downloaded at build time and are served as small same-origin tiles. The site makes no runtime request to any population service.
4. End-to-end in Chrome, with the site under a sub-path: the three polygons above returned 31,279.878, 351,087.457 and 336.854 people, equal to the GDAL computation on the original JRC GeoTIFFs. They were unchanged after cropping to Kalimantan; a polygon crossing the Sarawak border counted only its Kalimantan side (2,107 people) and a polygon around Kuching returned no population. A failing tile request and `enabled: false` were both tested and removed the indicator without affecting the other results.

Testing was on a local static server. The published GitHub Pages URL has not been tested.

## References

Method and price sources:

- Project assessment document, *Wildfire_economic_loss_accessment.pdf*, pp. 1–4, 6–7.
- Government of South Kalimantan. *Peraturan Gubernur No. 020/2024, Analisis Standar Belanja* (FY2025), PDF pp. 45, 63, 65. Full reconstruction prices: p. 63 *Rumah Negara Tipe C D E*, p. 65 *Konstruksi HRS-WC*. <https://peraturan.bpk.go.id/Download/371363/PG%20Th%202024%20No%20020.pdf>
- BNPB (2017). *Peraturan No. 5 Tahun 2017 tentang Penyusunan Rencana Rehabilitasi dan Rekonstruksi Pascabencana*, annex p. 18. Background on post-disaster assessment. <https://eproposalrr.bnpb.go.id/manual/panduan_peraturan-bnpb-nomor-05-tahun-2017-lampiran-juklak-jitupasna_1655440785.pdf#page=31>
- U.S. Fire Administration. *NFIRSGram: Calculating fire loss on NFIRS forms.* Replacement-cost concept. <https://www.usfa.fema.gov/nfirs/coding-help/calculating-fireloss/>
- PUPR (2024). *Permen PUPR No. 13/2024*, Article 9. Background on road specifications; it does not support the three provisional widths used here. <https://peraturan.bpk.go.id/Download/374625/2024pmpupr13.pdf>
- World Bank (2016). *The Cost of Fire: An Economic Analysis of Indonesia's 2015 Fire Crisis.* A precedent for cross-sector valuation in Indonesia. <https://thedocs.worldbank.org/en/doc/643781465442350600-0070022016/render/Indonesiaforestfirenotes.pdf>
- Wang, D. et al. (2021). Economic footprint of California wildfires in 2018. *Nature Sustainability* 4, 252–260. <https://doi.org/10.1038/s41893-020-00646-7>

Context for interpreting the results:

- Field, R. D. et al. (2016). Indonesian fire activity and smoke pollution in 2015 show persistent nonlinear sensitivity to El Niño-induced drought. *PNAS* 113, 9204–9209. <https://doi.org/10.1073/pnas.1524888113>
- Steenvoorden et al. (2019). The potential importance of unburned islands as refugia for the persistence of wildlife species in fire-prone ecosystems. *Ecology and Evolution* 9, 8800–8812. <https://doi.org/10.1002/ece3.5432> (areas inside a fire perimeter can remain unburned)
- Kramer et al. (2018). Where wildfires destroy buildings in the US relative to the wildland–urban interface and national fire outreach programs. *International Journal of Wildland Fire* 27, 329–336. <https://doi.org/10.1071/WF17135> (exposure is not the same as destruction)

## Future Work: land valuation

Not implemented in this version. Land is not valued, not part of the total and not shown in the results.

The intended research framework is

```
D_assessed = D_building + D_road + D_land
```

This sum of mutually exclusive items is a choice made by this project. It is not an original formula of Wang et al., Kiely et al. or BNPB. Wang et al. use capital, health and indirect losses; the World Bank study is a precedent for adding sectors in Indonesia. Land NPV and reconstruction cost must be reported in separate columns, and may only be summed after double counting is removed and the price years are harmonised.

Unit values from Kiely et al. (2021), Methods. They are **net present values in 2015 USD**, not annual rents.

```
D_land_2015USD = Σ_k [ burned area of exclusive class k (m²) / 10,000 × USD/ha of class k ]
```

| Land class | USD/ha | USD/m² | Upstream references |
|---|---:|---:|---|
| Natural forest (excluding climate regulation services) | 4,079 | 0.4079 | 103 |
| Oil palm plantation | 8,885 | 0.8885 | 104–110 |
| Rubber plantation | 1,662 | 0.1662 | 105, 106 |
| Rice and maize | 827 | 0.0827 | 105 |
| Logging concession | 7,713 | 0.7713 | 105, 107, 108 |
| Acacia pulpwood plantation | 1,206 | 0.1206 | 105 |

Notes for that work:

- If P is used in place of an observed burned area, the all-burned assumption must be stated.
- *Industrial palm oil* and *Smallholder palm oil* in the current land-cover layer could share the oil-palm proxy. *Trees* cannot separate natural forest, rubber and forestry land, and *Crops* is not the same as rice and maize; both need better classes or an explicitly stated proxy.
- Water, grass, flooded vegetation, scrub, bare ground, clouds and unclassified land are not valued. Their area should be reported as unvalued, which is different from being worth zero.
- Built-up land, roads and building footprints must be excluded to avoid valuing them twice.
- To restate in 2025 USD: `V_2025 = V_2015 × CPI_US_2025 / CPI_US_2015`, using annual averages of the same [BLS CPI-U series](https://www.bls.gov/regions/mid-atlantic/data/ConsumerPriceIndexAnnualandSemiAnnual_Table.htm). Values already in USD are not divided by E. Before adding them to the engineering costs, verify the 2025 annual-average exchange rate, for example from [World Bank WDI PA.NUS.FCRF](https://data.worldbank.org/indicator/PA.NUS.FCRF?locations=ID).

Source of the six unit values:

- Kiely, L., Spracklen, D. V., Arnold, S. R., Papargyropoulou, E., Conibear, L., Wiedinmyer, C., Knote, C. & Adrianto, H. A. (2021). Assessing costs of Indonesian fires and the benefits of restoring peatland. *Nature Communications* 12, 7044. <https://doi.org/10.1038/s41467-021-27353-x> (full text: <https://pmc.ncbi.nlm.nih.gov/articles/PMC8639972/>)

Upstream studies cited by Kiely et al. (numbering is theirs). The compiled values should not be attributed to any single one of them.

- 103. de Groot, R. et al. Global estimates of the value of ecosystems and their services in monetary units. *Ecosyst. Serv.* 1, 50–61 (2012). <https://doi.org/10.1016/j.ecoser.2012.07.005>
- 104. Butler, R. A., Koh, L. P. & Ghazoul, J. REDD in the red: palm oil could undermine carbon payment schemes. *Conserv. Lett.* 2, 67–73 (2009). <https://doi.org/10.1111/j.1755-263X.2009.00047.x>
- 105. Sofiyuddin, M., Rahmanulloh, A. & Suyanto, S. Assessment of profitability of land use systems in Tanjung Jabung Barat District, Jambi Province, Indonesia. *Open J. Forest.* 02, 252–256 (2012). <https://doi.org/10.4236/ojf.2012.24031>
- 106. Sofiyuddin, M., Suyanto, S., Kadir, S. & Dewi, S. Sustainable land preparation for farmer-managed lowland agriculture in Indonesia. *Forest Policy Econ.* 130, 102534 (2021). <https://doi.org/10.1016/j.forpol.2021.102534>
- 107. Ruslandi, Venter, O. & Putz, F. E. Overestimating conservation costs in Southeast Asia. *Front. Ecol. Environ.* 9, 542–544 (2011). <https://doi.org/10.1890/11.wb.030>
- 108. Fisher, B., Edwards, D. P., Giam, X. & Wilcove, D. S. The high costs of conserving Southeast Asia's lowland rainforests. *Front. Ecol. Environ.* 9, 329–334 (2011). <https://doi.org/10.1890/100079>
- 109. Svatonová, T., Herák, D. & Kabutey, A. Financial profitability and sensitivity analysis of palm oil plantation in Indonesia. *Acta Univ. Agric. Silvic. Mendelianae Brun.* 63, 1365–1373 (2015). <https://doi.org/10.11118/actaun201563041365>
- 110. Noormahayu, M. N., Khalid, A. R. & Elsadig, M. A. Financial assessment of oil palm cultivation on peatland in Selangor Malaysia. *Mires and Peat* 5, 1–18 (2009). <https://doi.org/10.19189/001c.128336>
