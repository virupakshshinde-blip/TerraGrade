# TerraGrade — field grading planner


A web app for planning farm field levelling and drainage, on a full-screen satellite map. Draw or import a
field and it loads lidar elevation by itself (USGS 3DEP in the US, NRCan HRDEM in Canada, a 30 m model
elsewhere). It designs best-fit grading planes per section with cut and fill balanced, an error band from
lidar accuracy, and a stake-by-stake cut sheet PDF. It also covers ponding and flow lines, a shallow-water
rain model in 3D with before/after, rice levees, profiles, pond and tile drainage design, soil, haul cost
and machine-control export. Built in React + TypeScript (Vite). Clean-room: only public data and published
methods.

## Try it

Live site: https://virupakshshinde-blip.github.io/TerraGrade/ (deployed from `main` by GitHub Actions on every push).

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests for the maths (vitest)
npm run build      # static site in dist/ (host on GitHub Pages, Netlify, anywhere)
npm run build:single   # one self-contained HTML file in dist-single/
```

Node 20+ is fine. No accounts, keys or paid services.

Optional: the terrain proxy in `proxy/` (a free Cloudflare Worker) adds England, Denmark and Copernicus GLO-30,
and retries any terrain service that refuses the browser. See [proxy/README.md](proxy/README.md). Build with
`VITE_TERRAIN_PROXY=https://<your proxy>` to use it.

## What it does

| Feature | How |
|---|---|
| Map workspace | Leaflet map with Esri World Imagery (or USGS imagery, or none). The analysis (cut/fill, elevation, ponding, relief) is drawn on the imagery, reprojected tile by tile from the UTM grid. Hover for ground, design and cut/fill at any point. Place search (OpenStreetMap Nominatim or lat, lon) and GPS |
| Field | **One-tap outline:** press ⌖ and tap a field. The edge comes from [Fields of The World](https://fieldsofthe.world/) 2025 when its score there is 50 or more. Below that (most of India) the field is traced on the Esri air photo around the tap, opened with its corners ready to drag, and marked as a guess. Or draw the boundary on the map (drag corners, right-click to delete), import KML, GeoJSON or a zipped shapefile, or load the bundled sample (real USGS 3DEP 1 m lidar near Osceola, Arkansas). Fields off the current grid load elevation for that area: USGS 3DEP 1 m lidar (US), NRCan HRDEM 1 m lidar mosaic (Canada, read straight from the cloud-optimised GeoTIFFs), or AWS Terrain Tiles (about 30 m, worldwide, flagged as not good enough for yardage) |
| All measuring in UTM | Areas, slopes and volumes are computed in UTM metres (`src/core/utm.ts`), never in Web Mercator |
| Lidar date warning | Flight dates and quality level from the USGS 3DEP Elevation Index; warnings past 3 and 7 years |
| Design | Least-squares plane per section, then bisection on height so cut = ratio × fill (default 1.20). Optional fixed grades |
| Sections | Draw split lines across the field (they run on to the edge); each section gets its own plane. Balance each section on its own or the whole field together. Quick equal strips too. Largest step between sections is reported |
| Cut sheet | Stake grid at your spacing (100 ft default), rows A, B, C from north and columns from west, cut/fill shown on the map when zoomed in. PDF: summary page with KPIs and field map, section table (area, cut, fill, grades, reference height, max cut/fill), and the stake-by-stake C/F grid. Stake CSV with UTM and lat/lon |
| Units | US (ft, yd³, ac) or metric (cm, m³, ha), everywhere including the PDF |
| Projects | Save and reopen fields (boundary, sections, settings) in the browser |
| Level survey | For fields with no lidar. Tools > Level survey lays a grid of points along the field's longest side; walk it with an auto level, dumpy level or rotating laser and type each staff reading (metres, mm or feet). Heights come from the height-of-instrument method, with moves of the level, a closing check on the benchmark (allowance 5 mm × √positions, shared out only when inside it), and a warning for readings that stand out from their neighbours. Every reading is saved on the phone as it is typed and works with no signal. **Use as ground** builds the surface for cut/fill and everything else; CSV has the heights and the full level book |
| Shareable job links | Cut / Fill > Share job link (or Projects) makes a link and QR code that opens the design straight in field mode on an operator's phone. The job (outline, sections, settings and the designer's planes) is packed after the `#`, so no server sees it; the phone pins the designer's grades and warns if its own lidar gives different volumes. The cut sheet PDF prints the same QR code. Opened jobs are also saved to the phone's Projects |
| RTK GPS receiver | In field mode, Receiver ▸ links an RTK rover (Emlid Reach, ArduSimple, u-blox, Unicore and others) over paired Bluetooth or USB (Web Serial) or a Bluetooth LE serial bridge, and reads its NMEA (GGA + GST). The card shows the fix (RTK fixed / float / DGPS / GPS), accuracy, satellites and correction age, and takes the antenna height. "Match heights here" ties the receiver's heights to the lidar at one or more spots, after which cut/fill comes from the receiver. Recorded points keep the fix type, receiver height and antenna height. If the receiver goes quiet for 3 s, field mode falls back to phone GPS. Needs Chrome or Edge (Android or desktop); on iPhone, a receiver that feeds the phone's location still works as "External GPS". Corrections (NTRIP, base, LoRa) are set up in the receiver's own app |
| Error band on yardage | Monte Carlo: 24 runs add lidar-like error (RMSE from the quality level; 80% in correlated patches, 20% random), refit every section and rebalance, report the 5th to 95th percentile of cut |
| Drone and lidar point clouds | Tools > Load elevation file takes LAS 1.0-1.4 or LAZ (decompressed in the browser with laz-perf WebAssembly, in a worker). Ground-classified points (class 2) are averaged per cell; files with no ground class use the lowest of about 9 points per cell with low spikes removed. Noise (classes 7, 18) and withheld points are dropped. Cell size follows the point density, sparse ground is coarsened, small gaps filled. Coordinate system from GeoKeys or WKT: WGS84 or NAD83 UTM used as is, anything proj4 can read (state plane in US feet, web mercator, lat/lon) reprojected to UTM (`src/core/pointCloud.ts`) |
| Survey CSV import | `x,y,z`, `easting,northing,elevation` or `lat,lon,elev`, optional point id, metres or US feet. Compare with lidar (bias, RMSE) or build the surface from the points (IDW) |
| Drainage | Priority-flood depression filling (Barnes et al. 2014), D8 flow directions, flow accumulation, ponding spots ranked by storage |
| 3D + rain | three.js terrain (existing or graded). Local-inertial shallow-water model (Bates et al. 2010, Manning n 0.035) in a Web Worker, soil groups A-D infiltration, storm length, playback, outlet hydrograph, and a before/after grading comparison |
| Rice levees | Contour levees at a set drop on existing ground or the design surface (smoothed, ditch banks skipped), GeoJSON and KML |
| Profile | Draw a line A-B for a ground/design profile with grades, CSV |
| Pond | Valley dam across a draw (pool found by flooding the lidar, warns if it spills round the end) or a dug ring reservoir with balanced bank; storage in acre-ft and earthwork |
| Tile drainage | Draw a main; laterals at your spacing to the field edge, inverts at set depth but never flatter than the minimum grade, main sized with Manning's equation for the drainage coefficient, length by size, cost from an editable price list, GeoJSON |
| Flood | **Camera or radar:** a switch picks the satellite. Radar is Sentinel-1 RTC (10 m) from Microsoft Planetary Computer, read straight from the web page with a free token and no login; it sees through monsoon cloud. Radar water = both channels dark after 5×5 smoothing (VV < -14 dB and VH < -19 dB), and the dry picture is taken from the same orbit as the flood picture. The rest works the same for both. **Camera:** Sentinel-2 water maps for the field (free, no login, read straight from the AWS open data copy). Every picture in your dates is read over the field and shown as seen / cloud / water; the clearest flood and dry pictures are picked for you. Water = MNDWI above 0 (the picture's own water class is not used: over wetlands it marks dry fields as water). If the optional [flood AI server](flood-ai/README.md) is set up, camera pictures can be read by IBM and NASA's Prithvi flood model instead (far fewer false alarms; both picked pictures are read the same way, and the panel shows how much the two tests disagree). Water on both dates is a river or pond, water only on the flood date is the flood. The water level of each flooded patch is the median ground height along its edge, which gives depth, and ground that would go under if the water rose further. Compared with the Drainage tab's low spots. Flood report PDF and GeoJSON. **Coming days:** river flow forecast for the biggest river within about 5 km (GloFAS via Open-Meteo, 30 days, 50 runs) rated against that river's own 2-, 5- and 20-year floods (Gumbel fit of yearly peaks since 1984), the chance of passing each, the flow on the satellite flood date for comparison, and 16 days of rain on the field with IMD heavy / very heavy / extremely heavy days **Flood history:** every Sentinel-2 picture since 2017 on one timeline, a row per year. A picture counts when at least half the field was seen; bright near infrared (B8A at 0.2 or more) means fog, thin cloud or crop, not water; water in 70% or more of them is a river or pond and is left out; a flood is water on at least 10% of the rest (adjustable). Gives years flooded, number of floods, and each flood's length as a range (first to last flooded picture, up to the dry pictures either side). Water that returns in the same weeks most years, such as rice planting, is pointed out and can be left out. The first read takes several minutes, then is kept in the browser. Tap a date to map it; CSV of all dates. **Daily alerts:** a GitHub Actions job reads the same forecast every morning for the saved fields you pick and sends an email or WhatsApp message when a river is forecast to pass its 2-year flood ([setup](docs/flood-alerts.md)) |
| District flood | Flood tab > Whole district (or the Flood button with no field drawn). Flooded area of every village in an Indian district. Village outlines: Esri India's 2024 layer for all states (asked live, one district at a time), DataMeet census 2001 outlines for six states as a backup, or your own GeoJSON / zipped shapefile. Finds every Sentinel-2 tile under the district, takes the clearest pictures until each part has about four looks (three for the dry dates), and reads their 40, 80 or 160 m copies, about 100 MB for a district. Water is MNDWI above 0 and near infrared below 0.2, which rules out fog and thin cloud. Water in any flood picture is flood, unless it is also water in half or more of the dry pictures. Map by water or by flooded share, village and sub-district lists, PDF, CSV and GeoJSON |
| Soil | Topsoil texture from ISRIC SoilGrids 2.0 (worldwide) or picked by hand; suggested cut/fill ratio |
| Haul and cost | Block-matched haul distance, cost from your rates, machine hours |
| Payback | On the Cut / Fill and Tile tabs. The job's own grading and tile cost (or a quote), less any subsidy, against extra yield, crop price, pumping saved and upkeep. Gives the yearly gain, payback time with and without interest, net present value, a year-by-year line, the smallest share of your yield gain that still breaks even, and the result with half the gain. Two examples fill in published gains (laser-levelled rice and wheat in north-west India; tiled corn and soybean in the US Midwest); yields and prices are always the user's. Saved with the field, printed on the cut sheet, left out of shared job links |
| Machine export | LandXML 1.2 TIN, ESRI ASCII grids (design, cut/fill), laser setup sheet per section, and Trimble Field Level survey files (design or existing ground: master benchmark with lat/long, boundary, points in a local true-north frame) that WM-Form, Farm Works Surface and OptiSurface turn into a display .gps file. Field Level survey files from the display also load as a survey |
| Crop health | Greenness (NDVI) from the same free Sentinel-2 pictures, at 10 m. A season line of every clear date, a map of weak (under 80% of the field's own best quarter that day) and very weak (under 60%) ground, and a list of patches to walk: size, on how many dates each was weak, and whether it sits in a Drainage tab low spot or a planned cut. With a flood picture chosen in the Flood tab, it follows the flooded ground against the rest and says when it caught up; nothing is called behind before 28 days, and dates after the rest has ripened are left out. The outer 10 m of the field is ignored. Patches export as CSV |
| Topsoil rescue map | Topsoil tab. Colours the field by how much of the topsoil the design cuts off (none, a little, half or more, all), from a topsoil depth you type. Looks for a design that leaves less ground bare: the plane tilted within limits, two to four strips, or the optimised surface, each with its bare area and cut, and a way back. Says how much topsoil to strip and spread back instead. For afterwards: soil sampling spots that never mix ground with different cuts (12 to a bag, CSV and GeoJSON), your own manure rates turned into a load and a shapefile with a RATE column, a printed plan with room for the lab's answers, and a check on Crop tab pictures of whether the cut ground is as green as the rest. Never suggests a dose |
| Irrigation planner | When the field needs water next ("Water in about 3 days"), how much, and what changes if the forecast rain does not come. A daily water balance of the root zone (FAO 56, single crop coefficient) from the crop, sowing date, soil, noted waterings, and Open-Meteo's rain and reference crop water demand for the past 92 days and the next 16. Paddy has a standing water balance with Punjab Agricultural University's rules: standing water for two weeks, then water two days after it has soaked in. Wheat's first watering is asked for 3 to 4 weeks after sowing. The crop and waterings stay on the device. Crop and soil figures are book averages, not measured in the field |
| Water run test | Irrigate > Water run test. Let water in along one side (or at one spot), give the flow, and watch it cross today's ground and the levelled ground: pump hours, water used, evenness, ground that stays dry, and when to shut the pump off so the water already on the field finishes the job. Big fields are watered strip after strip, with the number of strips suggested from the flow. A 2D shallow-water run (local inertial, as the rain view) on cells of 3 m or more, one fixed soak-in rate (from the soil group, or worked out from one timed watering), closed or open low end (`src/core/waterRun.ts`). The saving can go into the payback sum. Not offered on worldwide 30 m heights. Furrows, cracks and leftover roughness after levelling are not modelled, so the comparison is firmer than the hours |
| Flood claim pack (India) | At the bottom of the Flood tab, for PMFBY crop insurance. A 72-hour countdown from when the water came in, a photo list that follows the scheme's paddy flooding procedure (crop under water, whole field, depth, landmark, and the official letter when a dam or bund caused it), and a check that each photo has a place and time and was taken at the field. One PDF holds the details, the satellite dates and flood map, river flow if the forecast was loaded, and the photos with where their place and time came from. Works in any script. Everything stays on the device, and it does not ask for Aadhaar or bank numbers. The farmer still reports in the official Crop Insurance App |
| Languages | English, Hindi, Punjabi and Marathi, picked at the top of the panel and kept on the device. Covers every tab, message and PDF. Data exports (CSV, GeoJSON, LandXML), unit signs, state, district and village names, and the daily flood alert stay in English. Texts are in `src/lang/`, bundled, so they work offline. |
| Export | Cut sheet PDF, stake CSV, cell CSV, GeoJSON boundary with volumes |

## Layout

```
src/core/      maths, no UI: grid, plane, zones, sections, stakes, units, report, project, uncertainty, contours, drainage, flow, levees, profile, pond, tile, flood, district, radar, floodAi, irrigation, floodForecast, floodHistory, floodAlert, cropHealth, topsoil, gentler, claim, survey, levelSurvey, utm, lidarDate, threedep, sources, soil, haul, payback, machine, export
src/ui/        MapView (map workspace, overlay tiles, drawing), View3D, flowWorker, render, snapshot (PDF map)
src/lang/      Hindi, Punjabi and Marathi texts, keyed by the English sentence
src/data/      bundled sample DEM
flood-ai/      optional Python server that runs the Prithvi flood model
scripts/       flood-alerts.ts, the daily flood check run by GitHub Actions
tests/         vitest unit tests
```

## Limits (on purpose, small project)

- Sections are separate planes, so steps between them are possible (useful for terraced fields; check the step figure otherwise).
- Live lidar covers the US and Canada. European national lidar services are not wired in yet; Europe uses the worldwide terrain model for now. HRDEM flight dates are not read.
- Brand machine formats (for example Trimble .gps or Topcon .tp3) are closed. For Trimble, export the Field Level survey file and convert it to .gps in WM-Form, Farm Works Surface or OptiSurface; for others, load the LandXML into the maker's office software.
- Soil comes from a 250 m global map and the shrink ratios are rules of thumb. Haul rates are examples; enter your own.
- The rain model runs on a grid of at most 240 cells on the long side, so small ditches are smoothed out.
- Tile layouts use today's ground and one main; prices are examples.
- A level survey is only as good as its grid: humps and hollows between points are not seen. Phone GPS only helps find the area of a point; tape the distances. Heights are relative to the benchmark height you type.
- Camera flood maps (Sentinel-2, 20 m) can't see through cloud, which is common in the monsoon; use radar then. Radar (Sentinel-1) reads smooth dry soil and flooded rice paddies as water, and misses water roughened by wind or hidden under standing crops and trees (at Moonak in July 2023 it found 43-71% of the ground the camera called clearly wet, and read under 3% of dry ground as water). The AI (Prithvi, 10 m) reads camera pictures only, needs its own small server and, like the simple test, can miss shallow water and water under crops.
- The district flood view counts standing water in paddy fields (it warns for dates in the June to late July planting weeks, and starts from August), and ponds that dry out by spring, as flood, and misses water under crops or trees. The backup 2001 outlines have districts made later inside their old district.
- One-tap outlines are a start, not a survey. On test pictures of six Indian places the photo trace gave an outline for 120 of 216 taps on an even grid (about three in four over tidy farmland, one in five to one in two over scrub and row crops), sometimes two or three fields together. The Esri picture can be several years old. Drag the corners before using the area.
- Flood history only knows days with a clear picture. Short floods, and floods under long monsoon cloud, can be missed, so the counts are a minimum. It cannot tell rice planting water from a flood.
- Crop greenness shows where a crop is weak, not why. It cannot tell a recovered crop from one sown again or from weeds, and the 80% / 60% / 28-day limits are rules of thumb, not calibrated against yields.
- The claim pack follows section 8 of the scheme's committee report on paddy inundation. State notifications and the final guidelines can differ, and paddy flooding is covered only where the state has notified it. Photos and details are the user's own and are not verified.
- The topsoil map takes one topsoil depth for the whole field, and a 15 cm (6 in) start value is only a guess: dig to check. It shows where to test, not what is missing. The spreader file has not been tried in a real spreader display.
- Payback rests on the yield gain you type. It is the same every year, tax is left out, and the published examples come from other farms: the rice and wheat figures from a survey in Punjab and Haryana (Aryal and others, 2015), corn from an Illinois Extension case study, soybean from North Dakota State.
- Flood forecasts use a 5 km river model: small streams, canals and dam releases are not in it. Open-Meteo is free for non-commercial use. A guide, not an official warning (CWC and IMD issue those).
- The Hindi, Punjabi and Marathi texts have not been checked by a native speaker yet.
- Live elevation and imagery need internet. Inside sandboxed embeds (like the hosted demo) network calls and downloads can be blocked; the sample field, survey import and Copy GeoJSON still work.
- Planning estimates only. Check with a survey before moving dirt.

## Data credits

Elevation: U.S. Geological Survey 3D Elevation Program (public domain); Natural Resources Canada HRDEM (Open Government Licence - Canada); AWS Terrain Tiles / Mapzen (see their attribution list).
Flood and crop maps: contains modified Copernicus Sentinel-2 data, processed to L2A by ESA, served by Element 84 on the AWS Registry of Open Data, and modified Copernicus Sentinel-1 data, terrain corrected and served by Microsoft Planetary Computer. Village outlines: Esri India, Indo ArcGIS Living Atlas; backup [DataMeet Indian Village Boundaries](https://github.com/datameet/indian_village_boundaries), ODbL. River forecasts: GloFAS, Copernicus Emergency Management Service, via Open-Meteo (CC BY 4.0). Rain forecasts: Open-Meteo.
Imagery: Esri World Imagery (Esri, Maxar, Earthstar Geographics) or USGS The National Map (public domain).
Field outlines: [Fields of The World](https://fieldsofthe.world/) 2025, via Source Cooperative (CC BY 4.0); joined across map tiles and simplified.
Place search: OpenStreetMap Nominatim.
Soil: ISRIC SoilGrids 2.0 (CC BY 4.0).
