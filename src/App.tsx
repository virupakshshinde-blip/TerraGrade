import { useEffect, useMemo, useRef, useState } from 'react';
import { Grid, Pt, decodeSample, pointInPolygon, polygonMask, polygonArea, sample, stats } from './core/grid';
import { slopeSummary } from './core/plane';
import { contours, contourLevels, Segment } from './core/contours';
import { analyseDrainage, watersheds, applyEdits, EditKind, DI, DJ, fieldOutlets } from './core/drainage';
import { Band, QL_RMSE } from './core/uncertainty';
import { readDemFile, MAX_DEM_BYTES } from './core/demFile';
import { runPointCloud } from './ui/runPointCloud';
import { parseSurveyCsv, idwGrid, compareToGrid, templateFor, convexHull } from './core/survey';
import { ageWarning, LidarInfo } from './core/lidarDate';
import { loadElevation, SOURCE_LABEL, inConus, inUsOther } from './core/sources';
import { lonLatToUtm, utmToLonLat, utmZoneFor, utmEpsg } from './core/utm';
import { gridCsv, boundaryGeoJson, Summary } from './core/export';
import { zoneIds, designZones, designFromPlanes, cutFillFromSurface } from './core/zones';
import { encodeJob, decodeJob, jobUrl, volumeDrift, MAX_QR_CHARS, Job } from './core/jobLink';
import { qrMatrix, qrPath } from './core/qr';
import type { Plane } from './core/plane';
import { sectionIds } from './core/sections';
import { stakeGrid, stakesCsv } from './core/stakes';
import { averageFix, compass, findStake, shotsCsv, Fix, Shot } from './core/fieldMode';
import { FIX_LABEL, GnssFix, receiverGround } from './core/nmea';
import { connectReceiver, receiverSupport, ReceiverLink, Transport } from './core/receiver';
import { haulCost, haulEstimate, haulText as haulLine, haulFields, haulSystem, validHaulSettings, DEFAULT_HAUL, HAUL_CURRENCIES, type HaulSettings, type HaulUnits } from './core/haul';
import { fetchSoil, textureClass, suggestedRatio, Texture, TEXTURE_CLASSES } from './core/soil';
import { asciiGrid, landXml, laserSheet } from './core/machine';
import { LevelPad, useLevelPad } from './ui/LevelPad';
import { levelCsv, LevelJob, levelSurface } from './core/levelSurvey';
import { fieldLevelSurvey, isFieldLevelSurvey, parseFieldLevelSurvey } from './core/trimble';
import { optimiseSurface, OptOptions } from './core/optimise';
import { designDxf } from './core/dxf';
import { designShapefiles, rateShapefile } from './core/shp';
import { dataQuality } from './core/quality';
import { drainageReportPdf } from './ui/drainReport';
import { drainageGeoJson } from './core/drainExport';
import BandWorker from './ui/bandWorker?worker&inline';
import { units as makeUnits, UnitSystem } from './core/units';
import { listProjects, saveProject, deleteProject, ringsFromFile, SavedProject, LonLat } from './core/project';
import { OfflineField, listOfflineFields, putOfflineField, deleteOfflineField, cacheTiles, tilesForBox, boxAround, askPersistentStorage, MAX_OFFLINE_CELLS } from './core/offline';
import { cutSheetPdf } from './core/report';
import { chooseOutline, ftwOutline } from './core/fieldOutline';
import { photoOutline } from './ui/fieldPhoto';
import { farmRow, farmBounds, farmCsv, FieldSummary } from './core/farm';
import { FarmView, farmColour } from './ui/FarmView';
import { HarvestPlanner, STATE_COLOUR, stateText, useHarvest, useRouteLayer } from './ui/HarvestPlanner';
import { routeCsv } from './core/harvest';
import { contourLevees, leveesGeoJson, leveesKml, simplify, paddies } from './core/levees';
import { profile, profileStats, ProfilePoint, vertexDistances, legGrades } from './core/profile';
import { valleyDam, ringPit } from './core/pond';
import { tileLayout, tileCost, tileGeoJson, EXAMPLE_PRICE_PER_FT, parallelMain, valleyMain, SOIL_SPACING_FT, spacingQuality } from './core/tile';
import { targetedNetwork, pipeDistance, dryingTimes, TileNet, TileEdits, DRAINABLE } from './core/tileNet';
import { SAMPLE_DEM } from './data/sampleDem';
import type { Map as LMap } from 'leaflet';
import { MapView, BASEMAPS, DrawMode, Basemap, geocode, suggest, Place, TILE_COLOURS, TileTool } from './ui/MapView';
import { lidarRange, lidarAt, loadLidarAlong } from './ui/lidarLayer';
import { View3D } from './ui/View3D';
import { Layer, renderImage, Rendering, TOPSOIL_COLOR, RENDERINGS, renderingLayer, shadeArray, Sun, DEFAULT_SUN } from './ui/render';

type FieldTab = 'drainage' | 'cutfill' | 'levees' | 'pond' | 'tile' | 'flood' | 'crop' | 'water' | 'topsoil';
const TAB_NAME: Record<FieldTab, string> = { drainage: 'Drainage', cutfill: 'Cut / Fill', levees: 'Levees', pond: 'Pond', tile: 'Tile', flood: 'Flood', crop: 'Crop', water: 'Irrigate', topsoil: 'Topsoil' };
import { fieldSnapshot } from './ui/snapshot';
import { PaybackPanel } from './ui/PaybackPanel';
import { DEFAULT_PAY, payArea, payback, payText, type PaySettings } from './core/payback';
import { ProgressPanel, useProgressCheck, STATUS_COLOR } from './ui/ProgressPanel';
import { FloodPanel, useFlood } from './ui/FloodPanel';
import { HistorySection, useHistory } from './ui/FloodHistory';
import { historyCsv } from './core/floodHistory';
import { ForecastSection, useForecast } from './ui/FloodForecast';
import { FloodAlerts } from './ui/FloodAlerts';
import { floodGeoJson } from './core/flood';
import { dateList, DistrictPanel, useDistrict, useDistrictLayer } from './ui/DistrictPanel';
import { districtCsv, districtGeoJson } from './core/district';
import { JobBoxHint, JobPanel, useJobFinder, useJobLayer } from './ui/JobFinder';
import { type Job as FoundJob, jobsCsv, jobsGeoJson } from './core/jobFinder';
import { CropPanel, useCrop } from './ui/CropPanel';
import { IrrigationPanel, useIrrigation } from './ui/IrrigationPanel';
import { useWaterRun, WaterRunPanel } from './ui/WaterRun';
import { floodedMask } from './core/cropHealth';
import { flowOn as riverFlowOn } from './core/floodForecast';
import { loadText, TopsoilPanel, useTopsoil } from './ui/TopsoilPanel';
import { DEFAULT_TOPSOIL, RATE_KG_M2, rateCells, rateTotals, samplesCsv, samplesGeoJson, type TopsoilSettings } from './core/topsoil';
import type { GentleHow } from './core/gentler';
import { ClaimPanel, useClaims } from './ui/ClaimPanel';
import { progressPdf } from './ui/progressReport';
import { averageHeight } from './core/progress';
import { currentLang, dateText, LANGS, type Lang, tr } from './core/i18n';
import { loadLang } from './core/lang';
import { trx } from './ui/trx';

/** Narrow screens, and phones held sideways (wide but short): the side panel would cover the map, so tools that need
 *  the map (field mode, farm view) fold it away. Keep the queries in step with the phone rules in styles.css. */
const PHONE_QUERY = '(max-width: 820px), (max-height: 520px)';
const isPhone = () => (typeof window.matchMedia === 'function' ? window.matchMedia(PHONE_QUERY).matches : window.innerWidth <= 820);
const NO_EDGES: never[] = [];
const NO_CHECKS: never[] = [];
const NO_PTS: Pt[] = [];

interface Dataset {
  name: string;
  g: Grid;
  epsg: number;
  zone: number;
  source: 'sample' | '3dep' | 'hrdem' | 'eu' | 'global' | 'survey' | 'upload';
  lidar: LidarInfo | null;
  key: string;
}

let dsCounter = 0;
const SOURCE_NAME: Record<string, string> = { sample: 'sample lidar', '3dep': 'USGS lidar', hrdem: 'NRCan lidar', eu: 'national lidar', global: 'worldwide terrain', survey: 'a survey', upload: 'an elevation file' };
/** Survey uploads above these sizes get a message instead of freezing the tab. */
const MAX_SURVEY_BYTES = 100 * 1024 * 1024;
const MAX_SURVEY_POINTS = 2_000_000;
function sampleDataset(): { ds: Dataset; boundary: Pt[] } {
  return {
    ds: { name: SAMPLE_DEM.name, g: decodeSample(SAMPLE_DEM), epsg: SAMPLE_DEM.epsg, zone: SAMPLE_DEM.utmZone, source: 'sample', lidar: SAMPLE_DEM.lidar, key: `sample-${dsCounter++}` },
    boundary: SAMPLE_DEM.boundary,
  };
}

/** Round UTM to the millimetre so a saved field reopens with exactly the same cells. */
const mm = (p: Pt): Pt => [Math.round(p[0] * 1000) / 1000, Math.round(p[1] * 1000) / 1000];
/** A field outline to the decimetre, to tell whether it has already been downloaded. */
/** First (best) source's reason a download failed, in plain words. */
const friendlyErr = (m: string) => m.split('; ')[0]
  .replace(/Failed to fetch|NetworkError[^;]*|Load failed/i, tr('could not reach the server (offline, or blocked by this network)'))
  .replace(/HTTP 5\d\d/, (x) => tr('the server is busy ({0})', x));
const ringKey = (r: Pt[]) => r.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(';');
const fmt = (v: number) => Math.round(v).toLocaleString('en-US');
/** Contour intervals offered, in metres: tenths of a foot in US units, round centimetres in metric. */
const CONTOUR_US = [0.1, 0.2, 0.25, 0.5, 1].map((f) => +(f * 0.3048).toFixed(5));
const CONTOUR_M = [0.03, 0.05, 0.1, 0.2, 0.5];
const nearest = (list: number[], v: number) => list.reduce((b, x) => (Math.abs(x - v) < Math.abs(b - v) ? x : b), list[0]);

/** Save a file with a normal browser download. */
async function download(name: string, data: Blob | string, type = 'text/plain'): Promise<string | null> {
  const blob = typeof data === 'string' ? new Blob([data], { type }) : data;
  const url = URL.createObjectURL(blob);
  const el = document.createElement('a');
  el.href = url; el.download = name;
  document.body.appendChild(el); el.click(); el.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return null;
}

/** Edges between cells of different sections, as segments in cell-centre units. */
function zoneEdges(zone: Int8Array, w: number, h: number): Segment[] {
  const out: Segment[] = [];
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const k = j * w + i, z = zone[k];
      if (z < 0) continue;
      if (i + 1 < w && zone[k + 1] >= 0 && zone[k + 1] !== z) out.push({ level: 0, a: [i + 0.5, j - 0.5], b: [i + 0.5, j + 0.5] });
      if (j + 1 < h && zone[k + w] >= 0 && zone[k + w] !== z) out.push({ level: 0, a: [i - 0.5, j + 0.5], b: [i + 0.5, j + 0.5] });
    }
  return out;
}

function zoneCentres(zone: Int8Array, n: number, w: number) {
  const si = new Float64Array(n), sj = new Float64Array(n), c = new Float64Array(n);
  for (let k = 0; k < zone.length; k++) { const z = zone[k]; if (z < 0) continue; si[z] += k % w; sj[z] += Math.floor(k / w); c[z]++; }
  return Array.from({ length: n }, (_, z) => ({ i: si[z] / Math.max(1, c[z]), j: sj[z] / Math.max(1, c[z]), n: z + 1 }));
}

/** GPS accuracy in sensible units: cm or hundredths of a foot when it is small. */
function accText(m: number, U: { sys: string; dist: (m: number) => string }): string {
  if (!Number.isFinite(m)) return '?';
  if (U.sys === 'us') return m < 1 ? `${(m / 0.3048).toFixed(2)} ft` : U.dist(m);
  return m < 1 ? `${Math.max(1, Math.round(m * 100))} cm` : U.dist(m);
}

export default function App() {
  const init = useMemo(sampleDataset, []);
  const [ds, setDs] = useState<Dataset>(init.ds);
  const [boundary, setBoundary] = useState<Pt[]>([]); // open on an empty map: the user finds and draws their own field
  const [sectionLines, setSectionLines] = useState<Pt[][]>([]);
  const [strips, setStrips] = useState(1);
  const [stripAxis, setStripAxis] = useState<'ns' | 'ew'>('ns');
  const [mode, setMode] = useState<DrawMode>('none');
  const [tab, setTab] = useState<'map' | '3d'>('map');
  const [barPos, setBarPos] = useState<{ x: number; y: number } | null>(() => { try { const v = JSON.parse(localStorage.getItem('tg.toolbar.pos') ?? 'null'); return v && typeof v.x === 'number' && typeof v.y === 'number' ? { x: Math.min(v.x, window.innerWidth - 60), y: Math.min(v.y, window.innerHeight - 100) } : null; } catch { return null; } });
  const [basemap, setBasemap] = useState<Basemap>('esri');
  const [opacity, setOpacity] = useState(0.85);
  const [interval, setIntervalM] = useState(0.06096);
  const [showFlow, setShowFlow] = useState(false);
  const [unitSys, setUnitSys] = useState<UnitSystem>('us');
  const U = useMemo(() => makeUnits(unitSys), [unitSys]);
  // keep the contour interval on one of the choices the new unit system offers
  useEffect(() => { setIntervalM((v) => nearest(unitSys === 'us' ? CONTOUR_US : CONTOUR_M, v)); }, [unitSys]);
  const [ratio, setRatio] = useState(1.2);
  const [designKind, setDesignKind] = useState<'plane' | 'optimised'>('plane');
  const [optMinPct, setOptMinPct] = useState(0.1); // least fall, %
  const [optMaxPct, setOptMaxPct] = useState(2); // steepest grade, %
  const [optDetail, setOptDetail] = useState<'fine' | 'normal' | 'smooth'>('normal');
  const [optOutlet, setOptOutlet] = useState<'edge' | 'lowest'>('edge');
  const [drainBusy, setDrainBusy] = useState('');
  const [balance, setBalance] = useState<'section' | 'field'>('section');
  const [slopeMode, setSlopeMode] = useState<'best' | 'fixed'>('best');
  const [fixE, setFixE] = useState(0);
  const [fixN, setFixN] = useState(-0.1);
  const setSlopeHeading = (pct: number, hdg: number) => { const h = (hdg * Math.PI) / 180; setFixE(-pct * Math.sin(h)); setFixN(-pct * Math.cos(h)); setSlopeMode('fixed'); };
  const [rmse, setRmse] = useState(QL_RMSE[init.ds.lidar?.quality ?? 'Unknown'] ?? 0.1);
  const [corrLen, setCorrLen] = useState(30);
  const [band, setBand] = useState<Band | null>(null);
  const [bandBusy, setBandBusy] = useState(false);
  const [stakeSpacing, setStakeSpacing] = useState(100 * 0.3048); // metres
  const [showStakes, setShowStakes] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string>('');
  const [survey, setSurvey] = useState<Pt[]>([]);
  const [surveyCmp, setSurveyCmp] = useState<ReturnType<typeof compareToGrid>>(null);
  const [surveyFt, setSurveyFt] = useState(false);
  const [soil, setSoil] = useState<Texture | null>(null);
  const [soilClass, setSoilClass] = useState<string>('');
  const [soilBusy, setSoilBusy] = useState(false);
  const [currency, setCurrency] = useState(DEFAULT_HAUL.currency);
  const [perM3, setPerM3] = useState(DEFAULT_HAUL.perM3);
  const [per100m, setPer100m] = useState(DEFAULT_HAUL.per100m);
  const [m3PerHour, setM3PerHour] = useState(DEFAULT_HAUL.m3PerHour);
  const [haulUnits, setHaulUnits] = useState<HaulUnits>(DEFAULT_HAUL.units);
  const haulSettings: HaulSettings = { units: haulUnits, currency, perM3, per100m, m3PerHour };
  const [pay, setPay] = useState<PaySettings>(DEFAULT_PAY);
  const [topsoil, setTopsoil] = useState<TopsoilSettings>(DEFAULT_TOPSOIL);
  // rates come from one field's soil test: another field never inherits them
  const otherSoil = () => setTopsoil((t) => ({ ...t, rates: DEFAULT_TOPSOIL.rates, done: '' }));
  const noField = boundary.length === 0;
  useEffect(() => { if (noField) otherSoil(); }, [noField]);
  const [topsoilBusy, setTopsoilBusy] = useState(false);
  const [designBefore, setDesignBefore] = useState<{ field: string; back: () => void } | null>(null); // the design a gentler one replaced
  /** Haul units, currency and rates from a saved job. A save from before haul settings were kept has none: its rates stay as they are and the units follow the display units, as they did then. */
  const applyHaul = (h: HaulSettings | undefined) => {
    const v = validHaulSettings(h);
    if (!v) { setHaulUnits('auto'); return; }
    setHaulUnits(v.units); setCurrency(v.currency); setPerM3(v.perM3); setPer100m(v.per100m); setM3PerHour(v.m3PerHour);
  };
  const [tinStep, setTinStep] = useState(5);
  const [query, setQuery] = useState('');
  const [goto, setGoto] = useState<{ lat: number; lon: number; z: number; key: number; bbox?: [number, number, number, number]; pad?: { tl: [number, number]; br: [number, number] } } | null>(null);
  const [projects, setProjects] = useState<SavedProject[]>(() => { try { return listProjects(); } catch { return []; } });
  const [projectName, setProjectName] = useState('');
  const [offline, setOffline] = useState<OfflineField[]>([]);
  const [offlineBusy, setOfflineBusy] = useState('');
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    listOfflineFields().then(setOffline).catch(() => setOffline([]));
    const on = () => setOnline(navigator.onLine);
    window.addEventListener('online', on); window.addEventListener('offline', on);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', on); };
  }, []);
  const [farmOpen, setFarmOpen] = useState(false);
  const [farmHover, setFarmHover] = useState('');
  const [harvestOpen, setHarvestOpen] = useState(false);
  const [panel, setPanel] = useState<string>('design');
  const [leveeOn, setLeveeOn] = useState(false);
  const [leveeSrc, setLeveeSrc] = useState<'design' | 'existing'>('existing');
  const [leveeDrop, setLeveeDrop] = useState(0.25 * 0.3048);
  const [profileLine, setProfileLine] = useState<Pt[]>([]);
  const [pondType, setPondType] = useState<'valley' | 'ring'>('valley');
  const [pondLine, setPondLine] = useState<Pt[]>([]);
  const [damHeight, setDamHeight] = useState(3 * 0.3048 * 2); // m above the lowest ground on the dam line
  const [pitDig, setPitDig] = useState(1.5);
  const [damTop, setDamTop] = useState(10 * 0.3048);
  const [damSlope, setDamSlope] = useState(3);
  const [freeboard, setFreeboard] = useState(1 * 0.3048);
  const [tileMain, setTileMain] = useState<Pt[]>([]);
  const [tileSpacing, setTileSpacing] = useState(90 * 0.3048);
  const [tileDepth, setTileDepth] = useState(3 * 0.3048);
  const [tileGrade, setTileGrade] = useState(0.1); // %
  const [tileDc, setTileDc] = useState(9.5); // mm/day (3/8 in/day)
  const [tileLat, setTileLat] = useState(4); // inches
  const [tileInstall, setTileInstall] = useState(0.9); // per ft
  const [tilePrices, setTilePrices] = useState<Record<number, number>>({ ...EXAMPLE_PRICE_PER_FT });
  const [rendering, setRendering] = useState<Rendering>('elevflat');
  const [lidarOp, setLidarOp] = useState(0);
  const [sun, setSun] = useState<Sun>(DEFAULT_SUN);
  const [sunOpen, setSunOpen] = useState(false);
  const [range, setRange] = useState<[number, number] | null>(null); // colour range, metres
  const [autoFit, setAutoFit] = useState(true); // colour range follows the view until the user types a range
  const [blend, setBlend] = useState(true);
  const [satellite, setSatellite] = useState(true);
  const [lidarLayerOn, setLidarLayerOn] = useState(true);
  const [counties, setCounties] = useState(false);
  const [roads, setRoads] = useState(false);
  const [fieldTab, setFieldTab] = useState<FieldTab>('drainage');
  const [fieldOp, setFieldOp] = useState(0.7);
  const [edits, setEdits] = useState<{ kind: EditKind; pts: Pt[] }[]>([]);
  const [detail, setDetail] = useState<'coarse' | 'normal' | 'fine'>('normal');
  const [watershedOn, setWatershedOn] = useState(false);
  const [flowOn, setFlowOn] = useState(false);
  const [lang, setLang] = useState(currentLang);
  const pickLang = (l: Lang) => { loadLang(l).then(() => setLang(l), () => setMsg(tr('That language could not be loaded. Check the signal and try again.'))); };
  const [stakeOn, setStakeOn] = useState(false);
  const lp = useLevelPad();
  const gpsOn = stakeOn || lp.on;
  const [gps, setGps] = useState<{ lat: number; lon: number; acc: number } | null>(null);
  const [gpsErr, setGpsErr] = useState('');
  const fixes = useRef<Fix[]>([]);
  const heights = useRef<{ z: number; acc: number; t: number; x: number; y: number }[]>([]);
  const [target, setTarget] = useState(''); // stake id to walk to; '' = nearest
  const [shots, setShots] = useState<Shot[]>([]);
  const [follow, setFollow] = useState(true);
  // a job opened from a shared link: its planes stay pinned until the user changes the design
  const [pinned, setPinned] = useState<{ zone: number; planes: Plane[]; armed: boolean; key?: string } | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [share, setShare] = useState<{ url: string; qr: boolean[][] | null; name: string } | null>(null);
  const [smooth, setSmooth] = useState(true);
  useEffect(() => {
    fixes.current = []; heights.current = []; phoneFix.current = null;
    if (!gpsOn) { setGps(null); setGpsErr(''); return; }
    if (!navigator.geolocation) { setGpsErr(tr('This browser has no GPS access.')); return; }
    // keep the screen on while staking. The browser drops the lock whenever the app goes to the background (lock
    // button, a call, switching apps), so take it again each time the app comes back, and let it go on Stop.
    type Lock = { released: boolean; release(): Promise<void> };
    const wl = (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<Lock> } }).wakeLock;
    let lock: Lock | null = null, stopped = false;
    const takeLock = () => {
      if (!wl || document.visibilityState !== 'visible' || (lock && !lock.released)) return;
      wl.request('screen').then((l) => { if (stopped) l.release().catch(() => {}); else lock = l; }, () => { /* low battery mode etc.: optional */ });
    };
    takeLock();
    document.addEventListener('visibilitychange', takeLock);
    const id = navigator.geolocation.watchPosition(
      (p) => {
        setGpsErr('');
        const fx = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy };
        phoneFix.current = fx;
        if (rcvLiveRef.current) return; // receiver in charge; phone GPS keeps running as the fallback
        const [x, y] = lonLatToUtm(fx.lon, fx.lat, zoneRef.current);
        fixes.current = [...fixes.current.slice(-30), { x, y, acc: fx.acc, t: p.timestamp || Date.now() }];
        if (p.coords.altitude != null) heights.current = [...heights.current.slice(-30), { z: p.coords.altitude, acc: p.coords.altitudeAccuracy ?? NaN, t: p.timestamp || Date.now(), x, y }];
        setGps(fx);
      },
      (e) => setGpsErr(e.code === 1 ? tr('Location is blocked. Allow location for this site in your browser settings.') : tr('Waiting for a GPS fix…')),
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
    return () => { navigator.geolocation.clearWatch(id); stopped = true; document.removeEventListener('visibilitychange', takeLock); lock?.release().catch(() => {}); };
  }, [gpsOn]);
  const zoneRef = useRef(ds.zone); zoneRef.current = ds.zone;
  // ---- external GNSS / RTK receiver (Bluetooth or USB, NMEA) ----
  const rcvLink = useRef<ReceiverLink | null>(null);
  const phoneFix = useRef<{ lat: number; lon: number; acc: number } | null>(null);
  const [rcvName, setRcvName] = useState('');
  const [rcvFix, setRcvFix] = useState<GnssFix | null>(null);
  const rcvAt = useRef(0);
  const [rcvErr, setRcvErr] = useState('');
  const [rcvBusy, setRcvBusy] = useState(false);
  const [rcvOpen, setRcvOpen] = useState(false);
  const [baud, setBaud] = useState(() => +(localStorage.getItem('tg.rtk.baud') ?? '') || 115200);
  const [antennaH, setAntennaH] = useState(() => { const v = parseFloat(localStorage.getItem('tg.rtk.antenna') ?? ''); return Number.isFinite(v) ? v : 2; });
  useEffect(() => { localStorage.setItem('tg.rtk.antenna', String(antennaH)); }, [antennaH]);
  useEffect(() => { localStorage.setItem('tg.rtk.baud', String(baud)); }, [baud]);
  /** lidar ground − receiver ground at each spot the user matched; empty = receiver heights not used for cut/fill */
  const [htMatch, setHtMatch] = useState<number[]>([]);
  const htShift = htMatch.length ? htMatch.reduce((a, b) => a + b, 0) / htMatch.length : null;
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!rcvName) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [rcvName]);
  const rcvLive = !!rcvName && !!rcvFix && rcvFix.kind !== 'none' && now - rcvAt.current < 3000;
  const rcvLiveRef = useRef(false);
  useEffect(() => {
    if (rcvLiveRef.current !== rcvLive) {
      fixes.current = []; // don't average phone and receiver fixes together
      if (!rcvLive) setGps(phoneFix.current); // receiver went quiet: back to the phone's last fix
    }
    rcvLiveRef.current = rcvLive;
  }, [rcvLive]);
  const linkReceiver = async (t: Transport) => {
    setRcvErr(''); setRcvBusy(true);
    try {
      await rcvLink.current?.close();
      const link = await connectReceiver(t, (f) => {
        rcvAt.current = Date.now(); setNow(rcvAt.current);
        setRcvFix(f);
        if (f.kind === 'none') return;
        const [x, y] = lonLatToUtm(f.lon, f.lat, zoneRef.current);
        if (!rcvLiveRef.current) { rcvLiveRef.current = true; fixes.current = []; }
        fixes.current = [...fixes.current.slice(-30), { x, y, acc: f.acc, t: Date.now() }];
        setGps({ lat: f.lat, lon: f.lon, acc: f.acc });
        setGpsErr('');
      }, (why) => {
        rcvLink.current = null; setRcvName(''); setRcvFix(null); rcvLiveRef.current = false; fixes.current = []; setGps(phoneFix.current);
        if (why) { setRcvErr(why); setMsg(tr('{0} Back on phone GPS.', why)); }
      }, baud);
      rcvLink.current = link; setRcvName(link.name); setRcvOpen(false);
      setMsg(tr('{0} linked. Waiting for its first position…', link.name));
    } catch (e) {
      const err = e as Error;
      if (err.name !== 'NotFoundError') setRcvErr(err.message || String(e)); // NotFoundError = user closed the picker
    } finally { setRcvBusy(false); }
  };
  const unlinkReceiver = () => { void rcvLink.current?.close(); };
  useEffect(() => { if (!stakeOn) { void rcvLink.current?.close(); setHtMatch([]); } }, [stakeOn]);
  useEffect(() => () => { void rcvLink.current?.close(); }, []);
  useEffect(() => { if (stakeOn && follow && gps) mapRef.current?.panTo([gps.lat, gps.lon], { animate: true }); }, [gps, follow, stakeOn]);
  const [leveeStyle, setLeveeStyle] = useState<'curved' | 'straight'>('curved');
  const [leveeMore, setLeveeMore] = useState(false);
  const [pondMore, setPondMore] = useState(false);
  const [well, setWell] = useState<Pt | null>(null);
  const [tilePattern, setTilePattern] = useState<'parallel' | 'herringbone' | 'targeted' | 'custom'>('targeted');
  const [tileSoil, setTileSoil] = useState('Silt loam');
  const [tileMore, setTileMore] = useState(false);
  const [tileCover, setTileCover] = useState(0.62); // 0 = only the main draws, 1 = every little draw
  const [tileEdits, setTileEdits] = useState<TileEdits>({});
  const [tileHist, setTileHist] = useState<TileEdits[]>([]);
  const [tileEditing, setTileEditing] = useState(false);
  const [rainHour, setRainHour] = useState(0);
  const [rainPlay, setRainPlay] = useState(false);
  const [rainTile, setRainTile] = useState(true);
  const [contExisting, setContExisting] = useState(true);
  const [contDesign, setContDesign] = useState(true);
  const [cfMore, setCfMore] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({ map: true, tools: true, layers: true, quality: true, offline: !navigator.onLine });
  const [collapsed, setCollapsed] = useState(false);
  const [sugg, setSugg] = useState<Place[]>([]);
  const picked = useRef(''); // the place last searched or picked: don't offer suggestions for it again
  const [legendOpen, setLegendOpen] = useState(true);
  const [help, setHelp] = useState(false);
  const [news, setNews] = useState(false);
  const mapRef = useRef<LMap | null>(null);
  const { g } = ds;

  // soil belongs to a field: forget it when a different field is loaded. A profile line is kept (moved to the new UTM zone).
  const zoneWas = useRef(ds.zone);
  useEffect(() => {
    const z0 = zoneWas.current; zoneWas.current = ds.zone;
    if (z0 !== ds.zone) setProfileLine((l) => l.map(([x, y]) => mm(lonLatToUtm(...utmToLonLat(x, y, z0), ds.zone))));
    setSoil(null); setSoilClass(''); setPondLine([]); setTileMain([]); setEdits([]); setWell(null); setRange(null);
    if (ds.source !== 'survey') { setSurvey([]); setSurveyCmp(null); } // survey dots belong to the field they were compared with
  }, [ds]);

  
  const slopeShade = useMemo(() => shadeArray(g.z, g.w, g.h, g.cell, sun), [g, sun]);
  const shade = slopeShade.shade;
  const closed = boundary.length >= 3 && mode !== 'boundary';
  const rawMask = useMemo(() => (closed ? polygonMask(g, boundary) : null), [g, boundary, closed]);
  const rawCount = useMemo(() => (rawMask ? rawMask.reduce((s, v) => s + v, 0) : 0), [rawMask]);
  const area = closed ? polygonArea(boundary) : 0;
  // share of the drawn field that has elevation under it: a field drawn away from the loaded data has none
  const coverage = closed && area > 0 ? Math.min(1, (rawCount * g.cell * g.cell) / area) : 0;
  // enough of the field has elevation under it to work with; until then nothing is worked out from the wrong ground
  const fieldOk = closed && rawCount >= 10 && coverage >= 0.5;
  const mask = fieldOk ? rawMask : null;
  const maskCount = fieldOk ? rawCount : 0;
  const zs = useMemo(() => stats(g.z, mask && maskCount ? mask : undefined), [g, mask, maskCount]);
  const toLonLat = (p: Pt) => utmToLonLat(p[0], p[1], ds.zone) as Pt;
  const lo = range ? range[0] : zs.min, hi = range ? range[1] : zs.max;
  const [waterView, setWaterView] = useState<'when' | 'run'>('when'); // the two halves of the Irrigate tab

  const zoneInfo = useMemo(() => {
    if (!mask || maskCount < 10) return null;
    if (sectionLines.length) return { ...sectionIds(g, mask, sectionLines), balance };
    return { zone: zoneIds(g, mask, strips, stripAxis), n: strips, balance };
  }, [g, mask, maskCount, sectionLines, strips, stripAxis, balance]);

  const optAny = useMemo((): OptOptions | null => {
    if (!mask) return null;
    const side = Math.sqrt(maskCount * g.cell * g.cell);
    const spacing = Math.min(60, Math.max(10, side / 20)) * { fine: 0.6, normal: 1, smooth: 1.8 }[optDetail];
    return { spacing: Math.max(spacing, 3 * g.cell), minSlope: optMinPct / 100, maxSlope: Math.max(optMaxPct, optMinPct * 2) / 100, outlet: optOutlet, ratio };
  }, [mask, maskCount, g.cell, optDetail, optMinPct, optMaxPct, optOutlet, ratio]);
  const optOpts = designKind === 'optimised' ? optAny : null;
  const optRes = useMemo(() => {
    if (!optOpts || !mask || maskCount < 10) return null;
    try { return { r: optimiseSurface(g, mask, optOpts), err: '' }; } catch (e) { return { r: null, err: (e as Error).message }; }
  }, [optOpts, g, mask, maskCount]);
  const designRes = useMemo(() => {
    if (!mask || !zoneInfo) return { d: null, err: '' };
    if (designKind === 'optimised') {
      const r = optRes?.r;
      if (!r) return { d: null, err: optRes?.err ?? '' };
      const zone = new Int8Array(mask.length).map((_, k) => (mask[k] ? 0 : -1));
      return { d: { planes: [], zone, n: 1, surface: r.surface, work: r.work, maxStep: 0, perZone: [r.work] }, err: '' };
    }
    if (pinned && pinned.planes.length && pinned.zone === ds.zone && pinned.planes.length === zoneInfo.n) return { d: designFromPlanes(g, mask, zoneInfo.zone, zoneInfo.n, pinned.planes), err: '' };
    try {
      return { d: designZones(g, mask, zoneInfo.zone, zoneInfo.n, ratio, slopeMode === 'fixed' ? { sx: fixE / 100, sy: fixN / 100 } : null, 40, balance), err: '' };
    } catch (e) { return { d: null, err: (e as Error).message }; }
  }, [g, mask, zoneInfo, ratio, slopeMode, fixE, fixN, balance, designKind, optRes, pinned, ds.zone]);
  const design = designRes.d;

  const cutfill = useMemo(() => (design && mask ? cutFillFromSurface(g, mask, design.surface) : null), [g, mask, design]);
  const prog = useProgressCheck(g, mask, design?.surface ?? null, ds.key);
  const [progOpen, setProgOpen] = useState(false);
  const [progBusy, setProgBusy] = useState(false);
  const progOnMap = !!prog.result && prog.show && fieldTab === 'cutfill';
  const checkPts = useMemo(() => (progOnMap ? prog.mapPts.map((q) => ({ pt: q.pt, color: q.color,
    label: tr('Point {0}: {1}', q.id ?? '', Number.isFinite(q.remaining) ? (Math.abs(q.remaining) <= prog.tol ? tr('on grade') : tr('{0} {1} left', q.remaining > 0 ? tr('fill') : tr('cut'), U.depth(Math.abs(q.remaining)))) : tr('outside the field')) })) : NO_CHECKS),
  [progOnMap, prog.mapPts, prog.tol, U]);
  const edges = useMemo(() => (design && design.n > 1 ? zoneEdges(design.zone, g.w, g.h) : []), [design, g]);
  const centres = useMemo(() => (design && design.n > 1 ? zoneCentres(design.zone, design.n, g.w) : []), [design, g]);
  const stakeInfo = useMemo(() => (design && fieldOk ? stakeGrid(g, boundary, design.surface, design.zone, stakeSpacing) : null), [design, fieldOk, g, boundary, stakeSpacing]);
  // a paddy layout on rolling ground turns into hundreds of rings: ask for a bigger drop instead
  const leveeTooMany = (zs.max - zs.min) / leveeDrop > 400;
  const leveeSteep = (zs.max - zs.min) / leveeDrop > 60;
  const levees = useMemo(() => {
    if (!leveeOn || !mask || leveeTooMany) return [];
    const surf = leveeSrc === 'design' && design ? design.surface : g.z;
    const ls = contourLevees(g, surf, mask, leveeDrop, 60);
    return leveeStyle === 'straight' ? ls.map((l) => ({ ...l, pts: simplify(l.pts, 25) })) : ls;
  }, [leveeOn, mask, leveeSrc, design, g, leveeDrop, leveeStyle, leveeTooMany]);
  const leveeLen = levees.reduce((s, l) => s + l.length, 0);
  const paddy = useMemo(() => (leveeOn && mask && levees.length ? paddies(g, leveeSrc === 'design' && design ? design.surface : g.z, mask, leveeDrop) : null), [leveeOn, mask, levees, g, leveeSrc, design, leveeDrop]);
  // off the loaded field, read the ground from lidar map tiles: fetched along the line (even with the lidar layer off)
  // and refreshed as they arrive
  const [lidarTick, setLidarTick] = useState(0);
  const [profLoading, setProfLoading] = useState(false);
  useEffect(() => {
    if (profileLine.length < 2) return;
    const on = () => setLidarTick((t) => t + 1);
    window.addEventListener('lidar-tile', on);
    let live = true;
    setProfLoading(true);
    loadLidarAlong(profileLine.map(([x, y]) => { const [lon, lat] = utmToLonLat(x, y, ds.zone); return [lat, lon] as [number, number]; }))
      .finally(() => { if (live) { setProfLoading(false); setLidarTick((t) => t + 1); } });
    return () => { live = false; window.removeEventListener('lidar-tile', on); };
  }, [profileLine, ds.zone]);
  const [profHover, setProfHover] = useState<Pt | null>(null);
  const addingProfile = useRef(false); // "Add points" carries on from the end of the line
  const profVerts = useMemo(() => vertexDistances(profileLine), [profileLine]);
  const prof = useMemo(() => {
    if (profileLine.length < 2) return null;
    const len = profVerts[profVerts.length - 1];
    const pts = profile(g, design?.surface ?? null, profileLine, Math.max(g.cell, 1, len / 1500));
    let tiles = 0;
    for (const q of pts) if (Number.isNaN(q.ground)) { const [lon, lat] = utmToLonLat(q.x, q.y, ds.zone); q.ground = lidarAt(lat, lon); tiles++; }
    return Object.assign(pts, { fromTiles: tiles > pts.length / 2 });
  }, [g, design, profileLine, profVerts, ds.zone, lidarTick]);
  const profStats = prof ? profileStats(prof) : null;
  const pond = useMemo(() => {
    if (pondType === 'valley' && pondLine.length >= 2) {
      let low = Infinity;
      for (const [x, y] of pondLine) low = Math.min(low, sample(g, x, y));
      // lowest ground along the whole line, not only at its points
      for (let s = 1; s < pondLine.length; s++) for (let t = 0; t <= 50; t++) { const x = pondLine[s - 1][0] + (pondLine[s][0] - pondLine[s - 1][0]) * t / 50, y = pondLine[s - 1][1] + (pondLine[s][1] - pondLine[s - 1][1]) * t / 50; const z = sample(g, x, y); if (z < low) low = z; }
      if (!Number.isFinite(low)) return null;
      return { kind: 'valley' as const, crest: low + damHeight, r: valleyDam(g, pondLine, { crest: low + damHeight, topWidth: damTop, sideSlope: damSlope }, freeboard) };
    }
    if (pondType === 'ring' && pondLine.length >= 3) return { kind: 'ring' as const, r: ringPit(g, pondLine, pitDig, { topWidth: damTop, sideSlope: damSlope }, freeboard, ratio) };
    return null;
  }, [pondType, pondLine, g, damHeight, damTop, damSlope, freeboard, pitDig, ratio]);
  const pondWater = useMemo(() => {
    if (!pond) return null;
    if (pond.kind === 'valley') return pond.r.water;
    return polygonMask(g, pondLine);
  }, [pond, g, pondLine]);
  const acft = (m3: number) => (U.sys === 'us' ? tr('{0} acre-ft', (m3 / 1233.48).toFixed(1)) : `${fmt(m3)} m³`);
  const haul = useMemo(() => (design && mask ? haulEstimate(g, mask, design.surface) : null), [g, mask, design]);
  const soilName = soilClass || (soil ? textureClass(soil) : '');
  const wr = useWaterRun(g, mask, design?.surface ?? null, boundary, soilName, unitSys === 'us', fieldTab === 'water' && waterView === 'run' && tab === 'map' && ds.source !== 'global');
  const runInlet = useMemo(() => (wr.inlet.length ? [{ kind: wr.inlet.length > 1 ? 'ditch' : 'well', pts: wr.inlet }] : []), [wr.inlet]);
  const layer: Layer = wr.arrival ? 'run' : fieldTab === 'topsoil' ? 'topsoil' : fieldTab === 'flood' ? 'flood' : fieldTab === 'crop' ? 'crop' : fieldTab === 'cutfill' ? 'cutfill' : fieldTab === 'drainage' && watershedOn ? 'watershed' : fieldTab === 'drainage' ? 'ponding' : fieldTab === 'tile' ? 'wet' : renderingLayer(rendering);
  const cfRange = useMemo(() => (design ? Math.max(0.05, Math.min(0.6, Math.max(design.work.maxCut, design.work.maxFill) * 0.8)) : 0.3), [design]);
  const editCells = useMemo(() => edits.map((e) => ({ kind: e.kind, depth: e.kind === 'ditch' ? 0.6 : 0.9, pts: e.pts.map(([x, y]) => [(x - g.x0) / g.cell - 0.5, (g.yTop - y) / g.cell - 0.5] as [number, number]) })), [edits, g]);
  const zDrain = useMemo(() => (editCells.length ? applyEdits(g.z, g.w, g.h, editCells) : g.z), [g, editCells]);
  const drainage = useMemo(() => analyseDrainage(zDrain, g.w, g.h, g.cell, 0.03, mask ?? undefined), [zDrain, g, mask]);
  const fl = useFlood(g, mask, ds.zone, ds.key, drainage.depth);
  const fh = useHistory(g, mask, ds.zone, ds.key, fieldTab === 'flood');
  const [floodBusy, setFloodBusy] = useState(false);
  // the Flood tab shows this field or a whole district; the district view also opens with no field drawn
  const [districtOn, setDistrictOn] = useState(false);
  const district = useDistrict();
  const districtShown = districtOn && tab === 'map' && (!closed || fieldTab === 'flood');
  // keep an area clear of the panel: beside it on a computer, above it on a phone
  const panelPad = () => {
    const box = collapsed ? undefined : document.querySelector('.csx-panel')?.getBoundingClientRect();
    return !box ? { left: 70, bottom: 20 } : isPhone() ? { left: 60, bottom: window.innerHeight - box.top + 10 } : { left: box.right + 10, bottom: 20 };
  };
  useDistrictLayer(district, districtShown, mapRef, mode === 'none', U, panelPad);
  const districtSec = useRef<HTMLElement>(null);
  useEffect(() => { if (districtOn) districtSec.current?.scrollIntoView?.({ block: 'start' }); }, [districtOn]);
  // job finder: every field in a box, ranked by levelling need; works with or without a field open
  const jobs = useJobFinder(mode, setMode);
  useJobLayer(jobs, jobs.on && tab === 'map', mode === 'none', mapRef, U, panelPad, () => { setMode('none'); if (isPhone()) setCollapsed(false); });
  const jobsSec = useRef<HTMLElement>(null);
  useEffect(() => { if (jobs.on && !collapsed) jobsSec.current?.scrollIntoView?.({ block: 'start' }); }, [jobs.on, collapsed]);
  const toggleJobs = () => { const show = !jobs.on || collapsed; jobs.setOn(show); if (show) { setCollapsed(false); setDistrictOn(false); setTab('map'); } };
  const openFound = (j: FoundJob) => { jobs.setOn(false); void useRing(j.ring, tr('Field {0}', j.id)); };
  function backToField() {
    setDistrictOn(false);
    if (!district.villages.length || !boundary.length) return;
    const ll = boundary.map(toLonLat), lon = ll.map((q) => q[0]), lat = ll.map((q) => q[1]);
    const bbox: [number, number, number, number] = [Math.min(...lat), Math.max(...lat), Math.min(...lon), Math.max(...lon)];
    setGoto({ lat: lat[0], lon: lon[0], z: 15, bbox, key: Date.now() });
  }
  const floodSeen = useMemo(() => (fl.result && fl.floodRow ? { mask: floodedMask(fl.result.cls), date: fl.floodRow.scene.date } : null), [fl.result, fl.floodRow]);
  const cr = useCrop(g, mask, ds.zone, ds.key, { pond: drainage.depth, cutfill, flood: floodSeen });
  const ts = useTopsoil(g, mask, cutfill, topsoil, fieldTab === 'topsoil', cr);
  const sheds = useMemo(() => (watershedOn ? watersheds(drainage.dir, g.w, g.h, mask) : null), [watershedOn, drainage, g, mask]);
  const outlets = useMemo(() => (mask ? fieldOutlets(drainage, mask, g.w, g.h, g.cell) : []), [drainage, mask, g]);
  const flowStats = useMemo(() => {
    if (!mask) return null;
    let wet = 0, vol = 0;
    for (let k = 0; k < mask.length; k++) if (mask[k] && drainage.depth[k] > 0.03) { wet++; vol += drainage.depth[k] * g.cell * g.cell; }
    return { outlets: outlets.length, wet: wet * g.cell * g.cell, vol };
  }, [drainage, mask, g, outlets]);
  // tile: targeted = one network up the draws to one outlet; custom = that plus the user's edits
  const tileMinArea = area * 10 ** (-0.6 - 1.8 * tileCover); // coverage slider: 25% of the field down to 0.4%
  const tile = useMemo((): TileNet | null => {
    if (!fieldOk || !mask || fieldTab !== 'tile') return null;
    const spec = { spacing: tileSpacing, depth: tileDepth, minGrade: tileGrade / 100, dcMmDay: tileDc, n: 0.015, lateralMm: tileLat * 25.4 };
    if (tilePattern === 'targeted' || tilePattern === 'custom')
      return targetedNetwork(g, mask, drainage.dir, drainage.accum, spec, tileMinArea, tilePattern === 'custom' ? tileEdits : {});
    const main = tilePattern === 'parallel' ? parallelMain(g, boundary) : valleyMain(g, mask, drainage.dir, drainage.accum, DI, DJ);
    if (main.length < 2) return null;
    const lay = tileLayout(g, boundary, main, { ...spec, angle: tilePattern === 'herringbone' ? 45 : 90 });
    if (!lay) return null;
    const deep = 6.5 * 0.3048, tot = lay.runs.reduce((a, r) => a + r.length, 0);
    return { ...lay, deepLimit: deep, deepShare: tot ? lay.runs.filter((r) => r.maxCover > deep).reduce((a, r) => a + r.length, 0) / tot : 0, loose: 0, lines: lay.runs.filter((r) => r.kind === 'lateral').length, arrows: [] };
  }, [fieldOk, mask, fieldTab, g, boundary, tileSpacing, tileDepth, tileGrade, tileDc, tileLat, tilePattern, drainage, tileMinArea, tileEdits]);
  const drying = useMemo(() => (tile && mask ? dryingTimes(pipeDistance(g, mask, tile.runs, tileSpacing * 2), tileSoil, tileDc, tileSpacing) : null), [tile, mask, g, tileSpacing, tileSoil, tileDc]);
  const noTileDry = useMemo(() => (drying ? drying.t.map((v) => (Number.isNaN(v) ? v : drying.noTileHours)) : null), [drying]);
  const rainMax = drying ? Math.ceil(drying.noTileHours / 24) * 24 : 24;
  useEffect(() => {
    if (!rainPlay) return;
    const t = setInterval(() => setRainHour((h) => { if (h >= rainMax) { setRainPlay(false); return rainMax; } return Math.min(rainMax, h + rainMax / 160); }), 60);
    return () => clearInterval(t);
  }, [rainPlay, rainMax]);
  const hrs = (h: number) => (h < 48 ? tr('{0} h', Math.round(h)) : tr('{0} days', (h / 24).toFixed(1)));
  const tileMoney = useMemo(() => (tile ? tileCost(tile, tilePrices, tileInstall) : null), [tile, tilePrices, tileInstall]);
  // the layout is only worked out while the Tile tab is open; its price is kept for the payback calculator until the field changes
  const fieldRing = `${ds.key}|${ringKey(boundary)}`;
  const [tileKept, setTileKept] = useState<{ total: number; ring: string } | null>(null);
  useEffect(() => { if (tileMoney) setTileKept({ total: tileMoney.total, ring: fieldRing }); }, [tileMoney, fieldRing]);
  const payCosts = { grading: haul ? haulCost(haul, haulSettings).total : null, tile: tileMoney?.total ?? (tileKept?.ring === fieldRing ? tileKept.total : null) };
  const paid = payback(pay, area, { grading: payCosts.grading ?? 0, tile: payCosts.tile ?? 0 });
  const tileTotalLen = tile ? [...tile.lengthBySize.values()].reduce((a, b) => a + b, 0) : 0;
  const bigPonds = drainage.ponds.filter((p) => p.area >= 100);
  const pondVol = drainage.ponds.reduce((s, p) => s + p.volume, 0);

  // like the original, existing contours are drawn even on rolling ground; only past ~200 lines do they turn into a smear
  const tooDense = (zs.max - zs.min) / interval > 200;
  const segs = useMemo(() => {
    const m = mask && maskCount ? mask : undefined;
    if (layer === 'cutfill' && cutfill) return contExisting && !tooDense ? contours(g.z, g.w, g.h, contourLevels(zs.min, zs.max, interval), m) : [];
    if (rendering === 'contour2' || rendering === 'contour5') return contours(g.z, g.w, g.h, contourLevels(zs.min, zs.max, (rendering === 'contour2' ? 2 : 5) * 0.3048), m);
    return [];
  }, [layer, cutfill, g, mask, maskCount, zs.min, zs.max, interval, rendering, contExisting, tooDense]);
  const segsDesign = useMemo(() => (layer === 'cutfill' && design && contDesign ? contours(design.surface, g.w, g.h, contourLevels(zs.min, zs.max, interval), mask ?? undefined) : []), [layer, design, contDesign, g, zs.min, zs.max, interval, mask]);

  // error band, recomputed (debounced, in a worker) when the design inputs change
  useEffect(() => {
    setBand(null);
    if (!mask || !zoneInfo) return;
    setBandBusy(true);
    let wk: Worker | null = null;
    const t = setTimeout(() => {
      wk = new BandWorker();
      wk.onmessage = (e: MessageEvent<{ band?: Band; error?: string }>) => { setBand(e.data.band ?? null); setBandBusy(false); wk?.terminate(); };
      wk.onerror = () => { setBand(null); setBandBusy(false); wk?.terminate(); };
      wk.postMessage({
        g, mask, ratio, optimise: optOpts,
        opt: { rmse, corrLen, runs: optOpts ? 12 : 24, fixedSlopes: slopeMode === 'fixed' ? { sx: fixE / 100, sy: fixN / 100 } : null, zones: zoneInfo },
      });
    }, 600);
    return () => { clearTimeout(t); wk?.terminate(); setBandBusy(false); };
  }, [g, mask, zoneInfo, ratio, rmse, corrLen, slopeMode, fixE, fixN, optOpts]);

  const warn = ds.source === 'survey' || ds.source === 'upload' ? null
    : ds.source === 'global' ? { years: NaN, level: 'very-old' as const, message: tr('Worldwide terrain, not lidar (mostly 30 m, heights good to a few metres). Fine for a first look; do not price earthwork from it. Import a survey.') }
    : ds.source === 'eu' ? { years: NaN, level: 'old' as const, message: tr('{0}. Flight dates vary by area and are not read here; check the national portal for the survey year before trusting volumes.', ds.lidar?.project ?? tr('National lidar')) }
    : ds.source === 'hrdem' ? { years: NaN, level: 'old' as const, message: tr('NRCan HRDEM 1 m lidar. Flight dates vary by project and are not read here; check the CanElevation index before trusting volumes.') }
    : ageWarning(ds.lidar);
  const centre: Pt | null = closed ? [boundary.reduce((s, p) => s + p[0], 0) / boundary.length, boundary.reduce((s, p) => s + p[1], 0) / boundary.length] : null;
  const centreLL = centre ? toLonLat(centre) : null;
  const ir = useIrrigation(closed && fieldOk && centreLL ? [centreLL[0], centreLL[1]] : null, (lon, lat) => pointInPolygon(lon, lat, boundary.map(toLonLat)), ds.key, fieldTab === 'water');
  const ff = useForecast(centreLL ? [centreLL[0], centreLL[1]] : null, ds.key);
  const cs = useClaims(projectName, fieldOk ? boundary.map(toLonLat) : null);
  const [claimBusy, setClaimBusy] = useState(false);
  // the satellite dates and map belong to a claim only while its own field is the one open
  const claimHere = !!cs.claim && !!centreLL && fieldOk && pointInPolygon(centreLL[0], centreLL[1], cs.claim.boundary);
  const satDates = useMemo(() => fl.rows.flood.filter((q) => q.state === 'ok').map((q) => ({ date: q.scene.date, clear: q.clear ?? 0, water: q.water ?? 0 })), [fl.rows.flood]);
  const lidarText = ds.source === 'survey' ? tr('Survey points (no lidar)') : ds.source === 'upload' ? tr('Your own elevation file') : ds.lidar ? `${ds.lidar.project}, ${ds.lidar.quality}${ds.lidar.collectEnd ? tr(', flown {0} to {1}', ds.lidar.collectStart, ds.lidar.collectEnd) : ''}` : 'Unknown';
  const money = (v: number) => `${currency}${fmt(v)}`;
  const haulSys = haulSystem(haulUnits, unitSys);
  const haulText = haul ? haulLine(haul, haulSettings, unitSys) : '';
  const soilText = soilName ? tr('{0}{1}; suggested ratio {2}', tr(soilName), soil && !soilClass ? tr(' (SoilGrids 0-30 cm: clay {0}%, sand {1}%, silt {2}%)', soil.clay.toFixed(0), soil.sand.toFixed(0), soil.silt.toFixed(0)) : '', suggestedRatio(soilName).toFixed(2)) : '';

  const summary: Summary | null = design ? {
    fieldName: ds.name, epsg: ds.epsg, area, ratio, planes: design.planes, maxStep: design.maxStep, work: design.work, band,
    lidar: lidarText, ponds: drainage.ponds.length, pondVolume: pondVol, soil: soilText || null, haul: haulText || null,
  } : null;

  const fieldInfo = (x: number, y: number) => {
    if (!design || !mask) return '';
    const z = sample(g, x, y), dz = sample({ ...g, z: design.surface }, x, y);
    if (Number.isNaN(z) || Number.isNaN(dz)) return '';
    const d = z - dz;
    return tr('{0} {1} (design {2})', d > 0 ? tr('Cut') : tr('Fill'), U.depth(Math.abs(d)), U.sys === 'us' ? (dz / 0.3048).toFixed(2) : dz.toFixed(2));
  };
  const readout = (x: number, y: number) => {
    const z = sample(g, x, y);
    if (Number.isNaN(z)) return '';
    let s = tr('Ground {0}', U.elev(z));
    if (design && mask) {
      const dz = sample({ ...g, z: design.surface }, x, y);
      if (!Number.isNaN(dz)) { const d = z - dz; s += tr(' · design {0} · {1} {2}', U.elev(dz), d > 0 ? tr('cut') : tr('fill'), U.depth(Math.abs(d))); }
    }
    return s;
  };

  // the loader works from the latest shapes, even if the user moves a corner while the lidar downloads
  const bRef = useRef(boundary); bRef.current = boundary;
  const sRef = useRef(sectionLines); sRef.current = sectionLines;
  const dsRef = useRef(ds); dsRef.current = ds;
  const loadingRef = useRef(false);
  const tried = useRef(new Set<string>());
  const [loadFail, setLoadFail] = useState<{ key: string; err: string } | null>(null);
  const [loadNote, setLoadNote] = useState('');
  const [fallback, setFallback] = useState(''); // why lidar was not used, when a coarser source was
  const pendingName = useRef('');

  /** Download elevation for the field as drawn and make it the current dataset. `only` limits the sources tried. */
  async function loadLive(name?: string, only?: ('3dep' | 'hrdem' | 'eu' | 'global')[]): Promise<boolean> {
    const ring0 = bRef.current, zone0 = dsRef.current.zone;
    if (ring0.length < 3 || loadingRef.current) return false;
    const key = ringKey(ring0);
    tried.current.add(key);
    loadingRef.current = true;
    setBusy(true); setLoadFail(null); setLoadNote(tr('Downloading lidar…'));
    try {
      const ll = ring0.map(([x, y]) => utmToLonLat(x, y, zone0));
      const lon = ll.reduce((s, p) => s + p[0], 0) / ll.length, lat = ll.reduce((s, p) => s + p[1], 0) / ll.length;
      const zone = utmZoneFor(lon), epsg = utmEpsg(zone, lat >= 0);
      const utm = ll.map(([x, y]) => lonLatToUtm(x, y, zone));
      const xs = utm.map((p) => p[0]), ys = utm.map((p) => p[1]);
      const m = 30;
      const x0 = Math.floor(Math.min(...xs) - m), x1 = Math.ceil(Math.max(...xs) + m), y0 = Math.floor(Math.min(...ys) - m), y1 = Math.ceil(Math.max(...ys) + m);
      const cells1 = (x1 - x0) * (y1 - y0);
      const cell = cells1 <= 400_000 ? 1 : cells1 <= 1_600_000 ? 2 : cells1 <= 3_600_000 ? 3 : Math.ceil(Math.sqrt(cells1 / 1_000_000)); // big areas: coarser cells, about 1 M of them
      const got = await loadElevation(lon, lat, x0, y0, x1, y1, zone, epsg, cell,
        (s) => setLoadNote(tr('Downloading {0}…', tr(SOURCE_LABEL[s]))),
        (s, d, t) => t > 1 && setLoadNote(tr('Downloading {0}… {1} of {2} pieces', tr(SOURCE_LABEL[s]), d, t)), only);
      const grid = got.grid, lidar = got.info;
      // keep the user's latest outline, moved into the new UTM zone if it changed
      const conv = (p: Pt): Pt => (zone === zone0 ? p : mm(lonLatToUtm(...utmToLonLat(p[0], p[1], zone0), zone)));
      const b = bRef.current.length >= 3 ? bRef.current.map(conv) : utm.map(mm);
      tried.current.add(ringKey(b));
      setDs({ name: name || tr('Field at {0}, {1}', lat.toFixed(4), lon.toFixed(4)), g: grid, epsg, zone, source: got.source, lidar, key: `live-${dsCounter++}` });
      setBoundary(b);
      setSectionLines(sRef.current.map((l) => l.map(conv)));
      setRmse(QL_RMSE[lidar?.quality ?? 'Unknown'] ?? 0.15);
      setSurvey([]); setSurveyCmp(null);
      setFallback(got.skipped.length ? got.skipped.join('; ') : '');
      if (got.source === 'global') setMsg(tr('This is worldwide terrain, not lidar: heights are good to a few metres, so use it to look at the field, not to price the dirt. Import a survey for real numbers.'));
      return true;
    } catch (e) {
      setLoadFail({ key, err: (e as Error).message });
      return false;
    } finally {
      loadingRef.current = false;
      setBusy(false); setLoadNote('');
    }
  }

  // a closed outline that the loaded elevation does not cover gets its own download, however it was closed
  // (Done, double-click, switching tools, moving a corner, an imported file), once per shape
  const bKey = closed ? ringKey(boundary) : '';
  const needLoad = closed && ds.source !== 'survey' && ds.source !== 'upload' && coverage < 0.9;
  useEffect(() => {
    if (!needLoad || busy || loadingRef.current || tried.current.has(bKey)) return;
    loadLive(pendingName.current || undefined).then(() => { pendingName.current = ''; });
  }, [needLoad, bKey, busy]);
  const retryLoad = (only?: ('3dep' | 'hrdem' | 'eu' | 'global')[]) => { tried.current.delete(bKey); loadLive(pendingName.current || undefined, only); };

  function finishBoundary() {
    setMode('none');
    if (boundary.length < 3) return;
    setSectionLines([]);
  }

  async function useRing(ring: LonLat[], name?: string) {
    const lon = ring[0][0];
    const z = utmZoneFor(lon);
    const inSample = (() => {
      if (z !== SAMPLE_DEM.utmZone) return false;
      const s = sampleDataset();
      return ring.every(([x, y]) => { const [e, n] = lonLatToUtm(x, y, z); return !Number.isNaN(sample(s.ds.g, e, n)); });
    })();
    setSectionLines([]);
    setMode('none');
    if (inSample) {
      const s = sampleDataset();
      setDs({ ...s.ds, name: name || s.ds.name });
      setBoundary(ring.map(([x, y]) => mm(lonLatToUtm(x, y, SAMPLE_DEM.utmZone))));
      setMsg(tr('{0} loaded on the built-in sample lidar.', name || tr('Field')));
      return true;
    }
    // show the outline straight away (in the current zone's coordinates) and download under it
    const b = ring.map(([x, y]) => mm(lonLatToUtm(x, y, ds.zone)));
    bRef.current = b;
    setBoundary(b);
    pendingName.current = name ?? '';
    const ok = await loadLive(name);
    pendingName.current = '';
    return ok;
  }

  // one-tap outline: tap a field and its edge is filled in
  const snapJob = useRef<AbortController | null>(null);
  const [snapBusy, setSnapBusy] = useState(false);
  const [mapNote, setMapNote] = useState('');
  useEffect(() => { if (mode !== 'boundary') setMapNote(''); if (mode !== 'snap') { snapJob.current?.abort(); setSnapBusy(false); } }, [mode]);
  function startSnap() {
    setBoundary([]); setSectionLines([]); setMsg(''); setMode('snap');
    if (isPhone()) setCollapsed(true);
  }
  const stopSnap = () => setMode('none');
  async function onSnap(lon: number, lat: number) {
    const job = new AbortController();
    snapJob.current?.abort(); snapJob.current = job;
    setSnapBusy(true); setMapNote('');
    try {
      let failed = false;
      const ftw = await ftwOutline(lon, lat).catch(() => { failed = true; return null; });
      const got = await chooseOutline(ftw, () => photoOutline(lon, lat, job.signal).catch(() => { failed = true; return null; }));
      if (job.signal.aborted) return;
      if (!got) {
        setMapNote(failed ? tr('Could not load the field outlines. Check the signal and tap again, or draw the field by hand.') : tr('No clear field edge found there. Tap nearer the middle of the field, or draw it by hand.'));
        return;
      }
      if (got.sure) {
        setMsg(tr('Field outline from satellite pictures (Fields of The World), score {0} of 100. Check it against the picture.', Math.round(got.score!)));
        await useRing(got.ring);
        return;
      }
      setBoundary(got.ring.map(([x, y]) => mm(lonLatToUtm(x, y, dsRef.current.zone))));
      setMapNote(got.from === 'photo' ? tr('Traced from the picture: a guess. Drag the corners to fit, then press Done.') : tr('Low score ({0} of 100): this outline may be wrong. Drag the corners to fit, then press Done.', Math.round(got.score!)));
      setMode('boundary');
      // close in on it, so the corners are far enough apart to drag
      const lons = got.ring.map((q) => q[0]), lats = got.ring.map((q) => q[1]);
      const pad = isPhone() ? { tl: [70, 130] as [number, number], br: [60, 60] as [number, number] } : { tl: [collapsed ? 90 : 390, 70] as [number, number], br: [80, 70] as [number, number] };
      setGoto({ lat, lon, z: 17, bbox: [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)], pad, key: Date.now() });
    } finally { if (snapJob.current === job) setSnapBusy(false); }
  }

  async function onBoundaryFile(f: File) {
    try {
      const rings = await ringsFromFile(f);
      if (!rings.length) { setMsg(tr('No polygon found in that file.')); return; }
      otherSoil();
      const ring = rings.sort((a, b) => b.length - a.length)[0];
      const ok = await useRing(ring, f.name.replace(/\.[^.]+$/, ''));
      if (ok && rings.length > 1) setMsg(tr('That file has {0} polygons; using the one with the most corners.', rings.length));
    } catch (e) { setMsg(tr('Could not read {0} ({1}).', f.name, (e as Error).message)); }
  }

  useEffect(() => {
    const q = query.trim();
    if (q.length < 3 || /^-?\d/.test(q) || q === picked.current) { setSugg([]); return; }
    const t = setTimeout(() => { suggest(q).then((r) => { if (picked.current !== q) setSugg(r); }).catch(() => setSugg([])); }, 350);
    return () => clearTimeout(t);
  }, [query]);
  async function onSearch() {
    setSugg([]);
    picked.current = query.trim();
    if (!query.trim()) return;
    try {
      const r = await geocode(query);
      if (r) setGoto({ lat: r.lat, lon: r.lon, z: r.zoom, bbox: r.bbox, key: Date.now() });
      else setMsg(tr('No place found for that search. Try a town and state, or type lat, lon.'));
    } catch (e) { setMsg(tr('Search failed ({0}). Type lat, lon instead.', (e as Error).message)); }
  }

  function currentProject(name: string): SavedProject {
    // results go with the save so the farm view can compare fields without downloading elevation again
    const summary: FieldSummary | undefined = fieldOk && design ? {
      cut: design.work.cut, fill: design.work.fill, maxCut: design.work.maxCut, maxFill: design.work.maxFill,
      relief: Number.isFinite(zs.max - zs.min) ? zs.max - zs.min : 0, outlets: flowStats?.outlets ?? 0, wet: flowStats?.wet ?? 0, elevation: lidarText,
    } : undefined;
    return {
      name, savedAt: new Date().toISOString(), source: ds.source === 'sample' ? 'sample' : 'live',
      boundary: boundary.map(toLonLat) as LonLat[], sections: sectionLines.map((l) => l.map(toLonLat) as LonLat[]),
      ratio, balance, slopeMode, fixE, fixN, units: unitSys, stakeSpacing, summary, haul: haulSettings, pay, topsoil, plan: { kind: designKind, strips, stripAxis },
    };
  }
  function saveCurrent(name: string) {
    try { setProjects(saveProject(currentProject(name))); setProjectName(name); setMsg(tr('Saved {0} in this browser.', name)); } catch { setMsg(tr('This browser blocked saving.')); }
  }

  /** Save the open field for use with no signal: settings, elevation grid, and map imagery over the field. */
  async function saveOffline(name: string) {
    if (!closed || offlineBusy) return;
    if (g.w * g.h > MAX_OFFLINE_CELLS) { setMsg(tr('This field\'s elevation is too big to keep offline ({0} cells, limit {1}). Draw a smaller field.', fmt(g.w * g.h), fmt(MAX_OFFLINE_CELLS))); return; }
    const pr = currentProject(name);
    const zone = ds.zone;
    setOfflineBusy(tr('Saving the plan…'));
    try {
      setProjects(saveProject(pr));
      let tiles: string[] = [], maxZoom = 0, bytes = g.z.byteLength, failed = 0;
      if (basemap !== 'none') {
        const b = BASEMAPS[basemap];
        const t = tilesForBox(boxAround(pr.boundary, 150), b.url, 12, b.maxNative);
        maxZoom = t.maxZoom;
        const got = await cacheTiles(t.urls, (d, n) => setOfflineBusy(tr('Saving map imagery… {0} of {1}', d, n)));
        tiles = t.urls; bytes += got.bytes; failed = got.failed;
      }
      const f: OfflineField = {
        name, savedAt: pr.savedAt, project: pr,
        ds: { name: ds.name, epsg: ds.epsg, zone, source: ds.source, lidar: ds.lidar },
        grid: { ...g, z: new Float32Array(g.z) }, boundary: boundary.map(mm), sections: sectionLines.map((l) => l.map(mm)),
        tiles, maxZoom, bytes,
      };
      await putOfflineField(f);
      setOffline(await listOfflineFields());
      const kept = await askPersistentStorage();
      setMsg(tr('{0} is saved for offline use{1}.{2}{3}', name, tiles.length ? tr(' with {0} imagery tiles (zoom up to {1})', fmt(tiles.length - failed), maxZoom) : '', failed ? tr(' {0} imagery tiles did not download; save again with signal to fill them in.', fmt(failed)) : '', kept ? '' : tr(' The browser may clear it if the phone runs short of space; installing TerraGrade to the home screen makes that less likely.')));
    } catch (e) {
      setMsg(tr('Could not save {0} for offline use ({1}).', name, (e as Error).message));
    } finally { setOfflineBusy(''); }
  }

  function openPlan(pr: SavedProject) {
    setTopsoil(pr.topsoil ?? DEFAULT_TOPSOIL); setDesignBefore(null);
    if (pr.plan) { setDesignKind(pr.plan.kind); setStrips(pr.plan.strips); setStripAxis(pr.plan.stripAxis); }
  }

  /** Open a field saved for offline use, with no download. */
  function openOffline(f: OfflineField) {
    const pr = f.project;
    setRatio(pr.ratio); setBalance(pr.balance); setSlopeMode(pr.slopeMode); setFixE(pr.fixE); setFixN(pr.fixN); setUnitSys(pr.units); setStakeSpacing(pr.stakeSpacing); applyHaul(pr.haul); if (pr.pay) setPay(pr.pay); openPlan(pr);
    setProjectName(f.name);
    setMode('none');
    const b = f.boundary.map(mm);
    tried.current.add(ringKey(b));
    bRef.current = b;
    setDs({ name: f.ds.name, g: f.grid, epsg: f.ds.epsg, zone: f.ds.zone, source: f.ds.source as Dataset['source'], lidar: (f.ds.lidar as LidarInfo | null) ?? null, key: `offline-${dsCounter++}` });
    setBoundary(b);
    setSectionLines(f.sections.map((l) => l.map(mm)));
    setRmse(QL_RMSE[(f.ds.lidar as LidarInfo | null)?.quality ?? 'Unknown'] ?? 0.15);
    setSurvey([]); setSurveyCmp(null); setLoadFail(null);
    setMsg(tr('Opened {0} from the copy saved on this device.', f.name));
  }

  async function removeOffline(name: string) {
    try { await deleteOfflineField(name); setOffline(await listOfflineFields()); } catch (e) { setMsg(tr('Could not remove {0} ({1}).', name, (e as Error).message)); }
  }

  async function openProject(pr: SavedProject) {
    // a copy saved for offline use opens with no download, as long as it is the same outline
    const off = offline.find((f) => f.name === pr.name && JSON.stringify(f.project.boundary) === JSON.stringify(pr.boundary));
    if (off) { openOffline({ ...off, project: { ...off.project, ...pr } }); return; }
    setRatio(pr.ratio); setBalance(pr.balance); setSlopeMode(pr.slopeMode); setFixE(pr.fixE); setFixN(pr.fixN); setUnitSys(pr.units); setStakeSpacing(pr.stakeSpacing); applyHaul(pr.haul); if (pr.pay) setPay(pr.pay); openPlan(pr);
    setProjectName(pr.name);
    const ok = await useRing(pr.boundary, pr.name);
    if (ok) {
      const z = utmZoneFor(pr.boundary[0][0]);
      setSectionLines(pr.sections.map((l) => l.map(([x, y]) => mm(lonLatToUtm(x, y, z)))));
      setMsg(tr('Opened {0}.', pr.name));
    }
  }

  // ---- shareable job links
  const designKey = `${ds.key}|${ringKey(boundary)}|${JSON.stringify(sectionLines)}|${ratio}|${balance}|${slopeMode}|${fixE}|${fixN}|${strips}|${stripAxis}|${designKind}`;
  useEffect(() => {
    if (!pinned) return;
    if (pinned.armed && !pinned.key) { if (fieldOk) setPinned({ ...pinned, key: designKey }); return; }
    if (pinned.key && pinned.key !== designKey) { setPinned(null); setJob(null); setMsg(tr('The design was changed, so it no longer matches the shared job.')); }
  }, [pinned, designKey, fieldOk]);

  function currentJob(): Job {
    const name = projectName.trim() || ds.name;
    return {
      ...currentProject(name), design: designKind, strips, stripAxis,
      ...(designKind === 'optimised' ? { opt: { minPct: optMinPct, maxPct: optMaxPct, detail: optDetail, outlet: optOutlet } } : {}),
      ...(design && designKind === 'plane' && design.planes.length ? { pin: { zone: ds.zone, planes: design.planes } } : {}),
      ...(design ? { check: { cut: design.work.cut, fill: design.work.fill, source: ds.source } } : {}),
    };
  }

  async function shareJob() {
    if (!design || !fieldOk) return;
    try {
      const j = currentJob();
      const url = jobUrl(await encodeJob(j));
      setShare({ url, name: j.name, qr: url.length <= MAX_QR_CHARS ? qrMatrix(url) : null });
    } catch (e) { setMsg(tr('Could not make the link ({0}).', (e as Error).message)); }
  }

  async function openJob(j: Job) {
    setStakeOn(false); setPinned(null); otherSoil();
    setRatio(j.ratio); setBalance(j.balance); setSlopeMode(j.slopeMode); setFixE(j.fixE); setFixN(j.fixN); setUnitSys(j.units); setStakeSpacing(j.stakeSpacing); applyHaul(j.haul);
    setDesignKind(j.design); setStrips(j.strips); setStripAxis(j.stripAxis);
    if (j.opt) { setOptMinPct(j.opt.minPct); setOptMaxPct(j.opt.maxPct); setOptDetail(j.opt.detail); setOptOutlet(j.opt.outlet); }
    setProjectName(j.name); setJob(j); setFieldTab('cutfill');
    setGoto({ lat: j.boundary.reduce((a, p) => a + p[1], 0) / j.boundary.length, lon: j.boundary.reduce((a, p) => a + p[0], 0) / j.boundary.length, z: 16, key: Date.now() });
    // keep it on this phone too, so it is in Projects after the link is gone
    try { setProjects(saveProject({ ...j, plan: { kind: j.design, strips: j.strips, stripAxis: j.stripAxis }, savedAt: j.savedAt || new Date().toISOString() })); } catch { /* storage blocked: the link still works */ }
    setMsg(tr('Opening the shared job {0}…', j.name));
    const ok = await useRing(j.boundary, j.name);
    if (!ok) { setMsg(tr('Could not load ground heights for {0}. Check the signal and open the link again.', j.name)); return; }
    const z = utmZoneFor(j.boundary[0][0]);
    setSectionLines(j.sections.map((l) => l.map(([x, y]) => mm(lonLatToUtm(x, y, z)))));
    setPinned({ zone: j.pin?.zone ?? ds.zone, planes: j.pin?.planes ?? [], armed: true });
    if (isPhone()) setCollapsed(true);
    setStakeOn(true);
    setMsg(tr('Opened {0} in field mode.', j.name));
  }

  // a job link opens on load, and again if another one is pasted into this tab
  const openJobRef = useRef(openJob); openJobRef.current = openJob;
  useEffect(() => {
    const read = () => decodeJob(location.hash).then((j) => {
      if (j instanceof Error) setMsg(tr('Could not open the job link: {0}.', j.message));
      else if (j) openJobRef.current(j);
    });
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  const drift = job && design ? volumeDrift(job.check, design.work.cut, design.work.fill) : 0;

  async function onDemFile(f: File) {
    try {
      if (f.size > MAX_DEM_BYTES) { setMsg(tr('Could not read that file: it is over {0} GB; clip it to the field first.', MAX_DEM_BYTES / 1073741824)); return; }
      setMsg(tr('Reading {0}…', f.name));
      const cloud = /\.la[sz]$/i.test(f.name);
      const r = cloud
        ? await runPointCloud(await f.arrayBuffer(), (p) => setMsg(tr('Reading {0}… {1}%', f.name, Math.round(p * 100))))
        : await readDemFile(await f.arrayBuffer());
      const xy: Pt[] = [];
      const st = Math.max(1, Math.floor(Math.sqrt((r.g.w * r.g.h) / 40000)));
      for (let j = 0; j < r.g.h; j += st) for (let i = 0; i < r.g.w; i += st)
        if (!Number.isNaN(r.g.z[j * r.g.w + i])) xy.push([r.g.x0 + (i + 0.5) * r.g.cell, r.g.yTop - (j + 0.5) * r.g.cell]);
      if (xy.length < 10) { setMsg(tr('That file has no usable heights.')); return; }
      tried.current.clear();
      setDs({ name: f.name.replace(/\.[^.]+$/, ''), g: r.g, epsg: r.epsg, zone: r.zone, source: 'upload', lidar: null, key: `upload-${dsCounter++}` });
      setBoundary(convexHull(xy));
      setSectionLines([]);
      // a 30 m satellite DEM (CartoDEM, Copernicus, SRTM) is good to metres, a drone DEM to centimetres
      const sat = r.g.cell >= 10;
      setRmse(sat ? 2 : r.g.cell > 2 ? 0.3 : 0.05);
      setIntervalM(sat ? 0.3048 : r.g.cell > 2 ? 0.1524 : 0.06096); // lines closer than the data's error are noise
      setMsg(tr('Loaded your {0}: {1}.{2} The field outline is the file\'s edge; draw a new one inside it if you like.', cloud ? tr('point cloud') : tr('elevation file'), r.note, sat ? tr(' Cells this coarse mean a satellite DEM, good to about ±2 m: fine for a first look, not for pricing dirt.') : ''));
    } catch (e) {
      setMsg(tr('Could not read that file: {0}', (e as Error).message));
    }
  }

  async function onSurveyFile(f: File, useAsSurface: boolean) {
    try { await readSurveyFile(f, useAsSurface); } catch (e) { setMsg(tr('Could not read {0} ({1}).', f.name, (e as Error).message)); }
  }

  async function readSurveyFile(f: File, useAsSurface: boolean) {
    if (f.size > MAX_SURVEY_BYTES) { setMsg(tr('That file is {0} MB; survey files over {1} MB are not read.', (f.size / 1048576).toFixed(0), MAX_SURVEY_BYTES / 1048576)); return; }
    const text = await f.text();
    // Trimble Field Level survey (local true-north metres from a lat/long benchmark): read as lon/lat, always metres
    const parsed = isFieldLevelSurvey(text)
      ? { points: parseFieldLevelSurvey(text).points.map((p) => ({ x: p.lon, y: p.lat, z: p.z })), geographic: true, skipped: 0 }
      : parseSurveyCsv(text, surveyFt ? 0.3048 : 1);
    if (parsed.points.length < 3) { setMsg(tr('No x,y,z rows found in that file.')); return; }
    if (parsed.points.length > MAX_SURVEY_POINTS) { setMsg(tr('That file has {0} points; TerraGrade reads up to {1}. Thin it first.', fmt(parsed.points.length), fmt(MAX_SURVEY_POINTS))); return; }
    let zone = ds.zone;
    let pts = parsed.points;
    if (parsed.geographic) {
      zone = useAsSurface ? utmZoneFor(pts[0].x) : ds.zone;
      pts = pts.map((p) => { const [x, y] = lonLatToUtm(p.x, p.y, zone); return { x, y, z: p.z }; });
    } else if (surveyFt) {
      pts = pts.map((p) => ({ x: p.x * 0.3048, y: p.y * 0.3048, z: p.z }));
    }
    const xy = pts.map((p) => [p.x, p.y] as Pt);
    if (useAsSurface) {
      const hull = convexHull(xy);
      const spacing = Math.sqrt(polygonArea(hull) / pts.length);
      const cell = Math.max(1, Math.min(5, Math.round(spacing / 3)));
      const t = templateFor(xy, cell, 5);
      const grid = idwGrid(pts, t, Math.max(spacing * 2.5, cell * 3));
      setDs({ name: tr('Survey: {0}', f.name), g: grid, epsg: parsed.geographic ? utmEpsg(zone) : ds.epsg, zone, source: 'survey', lidar: null, key: `survey-${dsCounter++}` });
      setBoundary(hull);
      setSectionLines([]);
      setRmse(QL_RMSE.Survey);
      setSurvey(xy);
      setSurveyCmp(null);
      setMsg(tr('Built a {0} m surface from {1} survey points{2}.', cell, pts.length, parsed.skipped ? tr(' ({0} rows skipped)', parsed.skipped) : ''));
    } else {
      setSurvey(xy);
      const cmp = compareToGrid(pts, g);
      setSurveyCmp(cmp);
      setMsg(cmp ? tr('Compared {0} survey points with the lidar.', cmp.n) : tr('None of the survey points fall on this elevation grid. Check the coordinate system (UTM metres or lat/lon).'));
    }
  }

  function openLevelPad() {
    setStakeOn(false); setFarmOpen(false);
    if (isPhone()) setCollapsed(true);
    lp.setOn(true);
  }
  function openLevelJob(j: LevelJob) {
    lp.setPick(''); lp.setJob(j);
    // put the survey's own outline on the map, in whatever UTM zone the map is using
    const ring = j.zone === ds.zone ? j.boundary : j.boundary.map(([x, y]) => mm(lonLatToUtm(...utmToLonLat(x, y, j.zone), ds.zone)));
    setSectionLines([]); setMode('none'); setBoundary(ring);
    const [lon, lat] = utmToLonLat(...(j.boundary.reduce(([a, b], [x, y]) => [a + x / j.boundary.length, b + y / j.boundary.length], [0, 0]) as Pt), j.zone);
    setGoto({ lat, lon, z: 18, key: Date.now() });
  }
  function buildLevelGround() {
    const j = lp.job; if (!j) return;
    try {
      const grid = levelSurface(lp.got, j.boundary, j.spacing);
      setDs({ name: tr('Level survey: {0}', j.name), g: grid, epsg: utmEpsg(j.zone), zone: j.zone, source: 'survey', lidar: null, key: `survey-${dsCounter++}` });
      setBoundary(j.boundary); setSectionLines([]); setMode('none'); setPinned(null); otherSoil();
      setRmse(QL_RMSE.Survey); setSurvey(lp.got.map((p) => [p.x, p.y] as Pt)); setSurveyCmp(null);
      if (!projectName) setProjectName(j.name);
      lp.setOn(false); setFieldTab('cutfill'); setCollapsed(false);
      const missed = lp.pts.length - lp.got.length;
      setMsg(tr('Built the ground from {0} level readings.{1} Heights are measured from your benchmark.', lp.got.length, missed === 1 ? tr(' 1 point was not read: ground far from any reading is left out.') : missed ? tr(' {0} points were not read: ground far from any reading is left out.', missed) : ''));
    } catch (e) { setMsg(tr('Could not build the ground: {0}.', (e as Error).message)); }
  }

  async function loadSoil(): Promise<string | null> {
    if (!centreLL) return null;
    setSoilBusy(true);
    try {
      const t = await fetchSoil(centreLL[0], centreLL[1]);
      setSoil(t); setSoilClass('');
      setMsg(tr('SoilGrids topsoil at the field centre: {0}.', tr(textureClass(t))));
      return textureClass(t);
    } catch (e) {
      setMsg(tr('Could not load SoilGrids ({0}). Pick the soil texture by hand instead.', (e as Error).message));
      return null;
    } finally { setSoilBusy(false); }
  }

  // notes clear themselves: problems stay up longer than plain news
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(''), /^(Could not|No |None |Search failed|Location not|This browser)/.test(msg) ? 30000 : currentLang() === 'en' ? 12000 : 20000);
    return () => clearTimeout(t);
  }, [msg]);

  async function save(name: string, data: Blob | string, type?: string) { const e = await download(name, data, type); if (e) setMsg(e); }

  async function exportPdf() {
    if (!design || !stakeInfo || !mask || !cutfill) return;
    const img = renderImage({ g, layer: 'cutfill', shade, mask, zmin: zs.min, zmax: zs.max, cutfill, cfRange, depth: drainage.depth });
    const png = fieldSnapshot({ g, img, boundary, edges, stakes: stakeInfo.stakes, units: U, sectionLabels: centres });
    const notes: [string, string][] = [[tr('Lidar'), lidarText]];
    if (soilText) notes.push([tr('Soil'), soilText]);
    if (haulText) notes.push([tr('Haul'), haulText]);
    if (pond) notes.push([tr('Pond'), pond.kind === 'valley' ? tr('Valley dam {0} long holds {1} at {2}{3}; {4} {5} of fill', U.dist(pond.r.damLength), acft(pond.r.storage), U.elev(pond.r.level), pond.r.spillsAroundEnd ? tr(' (spills round the end first)') : '', U.vol(pond.r.damFill), U.volUnit) : tr('Ring reservoir holds {0}; {1} {2} dug', acft(pond.r.storage), U.vol(pond.r.dug), U.volUnit)]);
    if (leveeOn && levees.length) notes.push([tr('Rice levees'), tr('{0} levees at {1} drop, {2} in all', levees.length, U.depth(leveeDrop), U.dist(leveeLen))]);
    if (tile && tileMoney) notes.push([tr('Tile drainage'), tr('{0} of pipe ({1}), about {2}; {3} invert {4}, peak {5}', U.dist(tileTotalLen), [...tile.lengthBySize].sort((a, b) => a[0] - b[0]).map(([sz, m]) => `${sz}" ${U.dist(m)}`).join(', '), money(tileMoney.total), tile.outlets && tile.outlets.length > 1 ? tr('{0} outlets, the biggest', tile.outlets.length) : tr('outlet'), U.elev(tile.outletInvert), U.sys === 'us' ? tr('{0} cfs', (tile.peakFlow * 35.3147).toFixed(2)) : `${(tile.peakFlow * 1000).toFixed(1)} L/s`)]);
    const pays = payText(pay, paid, currency);
    if (pays) notes.push([tr('Payback'), pays]);
    notes.push([tr('Ponding today'), tr('{0} low spots deeper than 3 cm, {1} {2} of storage before they spill', drainage.ponds.length, U.vol(pondVol), U.volUnit)]);
    const blob = await cutSheetPdf({
      fieldName: projectName || ds.name, location: centreLL ? `${centreLL[1].toFixed(5)}, ${centreLL[0].toFixed(5)}` : '', epsg: ds.epsg, units: U, ratio, balance,
      work: design.work, area, band, sections: design.planes.map((p, k) => ({ plane: p, work: design.perZone[k] })), maxStep: design.maxStep,
      stakes: stakeInfo.stakes, stakeRows: stakeInfo.rows, stakeCols: stakeInfo.cols, stakeSpacing, mapPng: png, notes,
      jobQr: await encodeJob(currentJob()).then((h) => { const u = jobUrl(h); return u.length <= MAX_QR_CHARS ? qrMatrix(u) : null; }).catch(() => null),
    });
    await save(`${fileBase}-cut-sheet.pdf`, blob, 'application/pdf');
  }

  async function exportProgressPdf() {
    const r = prog.result;
    if (!r || !mask || !design) return;
    setProgBusy(true);
    try {
      const img = renderImage({ g, layer: 'cutfill', shade, mask, zmin: zs.min, zmax: zs.max, cutfill: r.remaining, cfRange, depth: drainage.depth });
      const jpg = fieldSnapshot({ g, img, boundary, edges, stakes: [], units: U, sectionLabels: [], dots: r.points.map((p) => ({ x: p.x, y: p.y, color: STATUS_COLOR[p.status] })) });
      const s = r.stats;
      const zAccs = prog.set?.pts.map((p) => p.zAcc).filter((v): v is number => Number.isFinite(v)).sort((a, b) => a - b) ?? [];
      const zMed = zAccs.length ? zAccs[Math.floor(zAccs.length / 2)] : NaN;
      const blob = await progressPdf({
        fieldName: projectName || ds.name, location: centreLL ? `${centreLL[1].toFixed(5)}, ${centreLL[0].toFixed(5)}` : '', epsg: ds.epsg, units: U,
        designLabel: designKind === 'optimised' ? tr('Optimised surface') : design.n > 1 ? tr('{0} sections, each its own plane', design.n) : tr('Plane, {0}% toward {1}°', fallNow.pct.toFixed(3), fallNow.hdg.toFixed(1)),
        source: lidarText, result: r,
        datumNote: prog.datum === 'auto' ? (prog.auto ? tr('Shifted {0} to match the lidar at {1} untouched point{2}.', U.depth(prog.auto.offset, true), prog.auto.n, prog.auto.n > 1 ? 's' : '') : tr('Asked to match the lidar, but no untouched points were found: used as measured.'))
          : prog.datum === 'manual' ? tr('Shifted {0} by hand.', U.depth(prog.manual, true)) : tr('Used as measured ({0}).', prog.set?.label ?? ''),
        heightNote: prog.set?.phone && Number.isFinite(zMed) && zMed > 0.1 ? tr('GPS heights are only good to about ±{0}; use an RTK receiver or a survey to judge grade.', U.depth(zMed)) : s.coverage < 0.6 ? tr('Only {0}% of the field is near a measured point.', Math.round(s.coverage * 100)) : null,
        mapJpg: jpg,
      });
      await save(`${fileBase}-progress.pdf`, blob, 'application/pdf');
    } catch (e) { setMsg(tr('Could not make the progress report ({0}).', (e as Error).message)); }
    finally { setProgBusy(false); }
  }

  const sl = design && design.n === 1 && design.planes.length ? slopeSummary(design.planes[0]) : null;
  const fileBase = (projectName || ds.name || 'terragrade').replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 40) || 'terragrade';
  function exportDxf() {
    if (!design || !mask) return;
    const step = Math.max(1, Math.round(Math.max(tinStep, 5 / g.cell)));
    const r = designDxf(g, design.surface, mask, boundary, step, interval);
    save(`${fileBase}-design.dxf`, r.dxf, 'application/dxf');
    setMsg(tr('DXF: {0} surface faces, {1} contours at {2}, and the field boundary. UTM metres, EPSG:{3}.', fmt(r.faces), fmt(r.contours), U.depth(interval), ds.epsg));
  }
  function exportShp() {
    if (!design || !mask) return;
    try {
      const step = Math.max(1, Math.round(Math.max(tinStep, 5 / g.cell)));
      const r = designShapefiles(g, design.surface, mask, boundary, step, ds.epsg, fileBase);
      save(`${fileBase}-shapefiles.zip`, new Blob([r.zip as BlobPart], { type: 'application/zip' }));
      setMsg(tr('Shapefiles: {0} design points (existing, design and cut in metres) and the boundary, zipped.', fmt(r.points)));
    } catch (e) { setMsg(tr('Could not write the shapefiles ({0}).', (e as Error).message)); }
  }
  function exportFieldLevel(surface: Float32Array, kind: 'design' | 'existing') {
    if (!mask) return;
    try {
      const step = Math.max(1, Math.round(Math.max(tinStep, 5 / g.cell)));
      const north = !(ds.epsg > 32700 && ds.epsg <= 32760);
      const r = fieldLevelSurvey(g, surface, mask, boundary, step, (x, y) => utmToLonLat(x, y, ds.zone, north) as Pt);
      save(`${fileBase}-${kind}-fieldlevel.txt`, r.text);
      const b = r.benchmark;
      setMsg(tr('Field Level {0}: {1} points, {2} on the boundary. Master benchmark at {3}, {4}, {5}.', kind === 'design' ? tr('design') : tr('existing ground'), fmt(r.points), fmt(r.boundaryPoints), b.lat.toFixed(7), b.lon.toFixed(7), U.elev(b.z)));
    } catch (e) { setMsg(tr('Could not write the Field Level file ({0}).', (e as Error).message)); }
  }
  async function exportFloodReport() {
    if (!fl.result || !fl.stats || !fl.floodRow || !mask) return;
    setFloodBusy(true);
    try {
      const { floodReportPdf } = await import('./ui/floodReport');
      const blob = await floodReportPdf({
        g, mask, result: fl.result, stats: fl.stats, flood: fl.floodRow.scene, dry: fl.dryRow?.scene ?? null, rise: fl.rise, ai: fl.used === 'ai',
        fieldName: projectName || ds.name, location: centreLL ? `${centreLL[1].toFixed(5)}, ${centreLL[0].toFixed(5)}` : '', units: U,
      });
      await save(`${fileBase}-flood-${fl.floodRow.scene.date}.pdf`, blob, 'application/pdf');
    } catch (e) { setMsg(tr('Could not make the flood report ({0}).', (e as Error).message)); }
    setFloodBusy(false);
  }
  async function exportClaim() {
    const c = cs.claim;
    if (!c) return;
    setClaimBusy(true);
    try {
      const { claimReportPdf } = await import('./ui/claimReport');
      const h = ff.data?.hist, lv = ff.data?.levels, flow = claimHere && h && c.since ? riverFlowOn(h, c.since.slice(0, 10)) : NaN;
      const blob = await claimReportPdf({
        claim: c, now: new Date(), units: U, sat: claimHere ? satDates : [], radar: fl.sensor === 'radar', ai: fl.used === 'ai',
        map: claimHere && mask ? { g, mask, zone: ds.zone, flood: fl.result && fl.stats && fl.floodRow ? { result: fl.result, stats: fl.stats, scene: fl.floodRow.scene } : null } : null,
        river: lv && Number.isFinite(flow) ? { flow, q2: lv.q2, q5: lv.q5, q20: lv.q20 } : null,
      });
      await save(`${c.field.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 40) || 'field'}-claim-pack.pdf`, blob, 'application/pdf');
    } catch (e) { setMsg(tr('Could not make the claim pack ({0}).', (e as Error).message)); }
    setClaimBusy(false);
  }
  function exportFloodGeoJson() {
    if (!fl.result || !fl.floodRow || !mask) return;
    const meta = { flood_picture: fl.floodRow.scene.id, flood_date: fl.floodRow.scene.date, dry_picture: fl.dryRow?.scene.id ?? '', rise_m: fl.rise, water_test: fl.sensor === 'radar' ? 'VV and VH backscatter' : fl.used === 'ai' ? 'Prithvi-EO-2.0 Sen1Floods11' : 'MNDWI', source: fl.sensor === 'radar' ? 'Copernicus Sentinel-1 RTC (Microsoft Planetary Computer)' : 'Copernicus Sentinel-2 L2A' };
    save(`${fileBase}-flood-${fl.floodRow.scene.date}.geojson`, floodGeoJson(g, mask, fl.result, toLonLat, meta), 'application/geo+json');
  }
  function exportCropCsv() {
    if (!cr.row) return;
    const share = (v: number) => (Number.isNaN(v) ? '' : v.toFixed(2));
    save(`${fileBase}-weak-patches-${cr.row.scene.date}.csv`, ['patch,lat,lon,area_m2,ndvi,very_weak_share,low_spot_share,planned_cut_share,weak_dates,clear_dates',
      ...cr.patches.map((p, k) => { const [lon, lat] = toLonLat(p.at); return [k + 1, lat.toFixed(6), lon.toFixed(6), Math.round(p.area), p.median.toFixed(2), p.poorShare.toFixed(2), share(p.low), share(p.cut), p.weakOn, p.seenOn].join(','); })].join('\n'), 'text/csv');
  }
  /** Put a gentler design from the Topsoil tab in place of this one, and keep the way back. */
  function useGentler(h: GentleHow) {
    const was = { designKind, slopeMode, fixE, fixN, strips, stripAxis, sectionLines, balance, pinned };
    setDesignBefore((b) => (b?.field === fieldRing ? b : { field: fieldRing, back: () => {
      setDesignKind(was.designKind); setSlopeMode(was.slopeMode); setFixE(was.fixE); setFixN(was.fixN); setStrips(was.strips); setStripAxis(was.stripAxis);
      setSectionLines(was.sectionLines); setBalance(was.balance); setPinned(was.pinned);
    } }));
    if (h.kind === 'optimised') { setDesignKind('optimised'); return; }
    setDesignKind('plane'); setSectionLines([]);
    if (h.kind === 'tilt') { setStrips(1); setSlopeMode('fixed'); setFixE(+(h.sx * 100).toFixed(3)); setFixN(+(h.sy * 100).toFixed(3)); }
    else { setStrips(h.n); setStripAxis(h.axis); setSlopeMode('best'); setBalance('section'); }
  }
  async function exportTopsoilPdf() {
    if (!ts.cls || !ts.stats || !mask) return;
    setTopsoilBusy(true);
    try {
      const img = renderImage({ g, layer: 'topsoil', shade, mask, zmin: zs.min, zmax: zs.max, cutfill, cfRange, depth: null, topsoil: ts.cls });
      const dots = ts.samples.flatMap((q) => q.cores.map(([x, y], n) => ({ x, y, n, color: n ? `rgb(${TOPSOIL_COLOR[q.cls].map((v) => v * 0.55).join(',')})` : '#14161a', label: q.id }))).sort((a, b) => b.n - a.n);
      const { topsoilPdf } = await import('./ui/topsoilReport');
      await save(`${fileBase}-topsoil.pdf`, await topsoilPdf({
        g, cls: ts.cls, stats: ts.stats, samples: ts.samples, s: topsoil, units: U, toLonLat, source: lidarText,
        fieldName: projectName || ds.name, location: centreLL ? `${centreLL[1].toFixed(5)}, ${centreLL[0].toFixed(5)}` : '',
        mapJpg: fieldSnapshot({ g, img, boundary, edges, stakes: [], units: U, sectionLabels: [], dots }),
      }), 'application/pdf');
    } catch (e) { setMsg(tr('Could not make the topsoil plan ({0}).', (e as Error).message)); }
    setTopsoilBusy(false);
  }
  function exportRates() {
    if (!ts.cls) return;
    const unit = unitSys === 'us' ? 'ton-per-ac' : 't-per-ha', k = RATE_KG_M2[unitSys];
    const z = rateCells(g, ts.cls, topsoil.rates, topsoil.width).map((c) => ({ ring: c.ring.map(toLonLat), rate: c.rate / k }));
    save(`${fileBase}-spread-${unit}.zip`, new Blob([rateShapefile(z, `spread-${unit}`) as BlobPart], { type: 'application/zip' }));
    setMsg(tr('Spreader file: {0} blocks, {1} in all. The rate is in the RATE column, in {2}.', fmt(z.length), loadText(rateTotals(g, ts.cls, topsoil.rates).kg, U), unitSys === 'us' ? tr('ton/ac') : 't/ha'));
  }
  const districtFile = () => `flood-${(district.name || 'district').replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 40)}-${district.res?.ranges.flood.join('_to_') ?? ''}`;
  async function exportDistrictPdf() {
    const r = district.res;
    if (!r) return;
    setFloodBusy(true);
    try {
      const { districtReportPdf } = await import('./ui/districtReport');
      await save(`${districtFile()}.pdf`, await districtReportPdf(r, district.villages, district.name, U), 'application/pdf');
    } catch (e) { setMsg(tr('Could not make the district report ({0}).', (e as Error).message)); }
    setFloodBusy(false);
  }
  function exportDistrictGeoJson() {
    const r = district.res;
    if (!r) return;
    const meta = { district: district.name, state: r.stateName, flood_from: r.ranges.flood[0], flood_to: r.ranges.flood[1], flood_pictures: dateList(r.run.flood), dry_pictures: dateList(r.run.dry), pixel_m: r.g.res, source: 'Copernicus Sentinel-2 L2A', outlines: r.outlines };
    save(`${districtFile()}.geojson`, districtGeoJson(r.rows, district.villages, meta), 'application/geo+json');
  }
  const districtPanel = (
    <DistrictPanel d={district} U={U} online={online} busyPdf={floodBusy} onPdf={exportDistrictPdf} onGeoJson={exportDistrictGeoJson}
      onCsv={() => district.res && save(`${districtFile()}.csv`, districtCsv(district.res.rows), 'text/csv')} />
  );
  async function exportDrainReport() {
    if (!design || !mask) return;
    setDrainBusy(tr('Starting…'));
    try {
      const label = designKind === 'optimised' && optRes?.r
        ? tr('optimised surface, least fall {0}%, steepest {1}%', optRes.r.flattestPct.toFixed(2), optRes.r.steepestPct.toFixed(2))
        : design.n > 1 ? tr('{0} planes', design.n) : tr('plane, {0}% toward {1}°', fallNow.pct.toFixed(3), fallNow.hdg.toFixed(0));
      const blob = await drainageReportPdf({
        g, mask, design: design.surface, fieldName: projectName || ds.name, location: centreLL ? `${centreLL[1].toFixed(5)}, ${centreLL[0].toFixed(5)}` : '',
        designLabel: tr('{0}, cut:fill {1}', label, ratio.toFixed(2)), units: U, rainInH: 2, stormMin: 60, afterMin: 60, soil: 'C',
        onProgress: (t, p) => setDrainBusy(`${t} ${Math.round(p * 100)}%`),
      });
      await save(`${fileBase}-drainage-before-after.pdf`, blob, 'application/pdf');
    } catch (e) { setMsg(tr('Could not make the drainage report ({0}).', (e as Error).message)); }
    setDrainBusy('');
  }
  const quality = useMemo(() => {
    if (!fieldOk || !mask || !maskCount || busy) return null;
    let gaps = 0;
    for (let k = 0; k < mask.length; k++) if (mask[k] && Number.isNaN(g.z[k])) gaps++;
    const ll = centreLL;
    return dataQuality({
      source: ds.source, lidar: ds.lidar, inUs: !!ll && (inConus(ll[0], ll[1]) || inUsOther(ll[0], ll[1])), cell: g.cell,
      gapShare: gaps / maskCount, rmse, band: band ? { cutP05: band.cutP05, cutP95: band.cutP95, cutMean: band.cutMean } : null,
      fmtDepth: (m) => U.depth(m), fmtVol: (v) => U.vol(v), volUnit: U.volUnit,
    });
  }, [fieldOk, mask, maskCount, busy, g, ds.source, ds.lidar, centreLL?.[0], centreLL?.[1], rmse, band, U]);
  const bandText = band ? `${U.vol(band.cutP05)}–${U.vol(band.cutP95)}` : bandBusy ? tr('working…') : '—';
  // farm view: every saved field on the map and in one table
  const farmRows = useMemo(() => projects.map(farmRow), [projects]);
  const farmMap = useMemo(() => (farmOpen ? farmRows.map((r) => ({
    name: r.name, ring: r.ring, colour: farmColour(r.cutPerHa), hi: r.name === farmHover,
    label: `${U.area(r.area)} ${U.areaUnit}${r.summary ? tr(' · cut {0} {1}', U.vol(r.summary.cut), U.volUnit) : ''}`,
  })) : undefined), [farmOpen, farmRows, farmHover, U]);
  // harvest planner: the same fields, coloured by what the satellite saw and numbered in driving order
  const harvest = useHarvest(farmRows, projects, harvestOpen);
  useRouteLayer(harvest, harvestOpen && tab === 'map', mapRef);
  const harvestMap = useMemo(() => (harvestOpen ? harvest.list.map((r) => ({
    name: r.row.name, ring: r.row.ring, hi: r.row.name === farmHover, colour: r.b && !r.b.done ? STATE_COLOUR[r.look.state] : '#6b777c',
    label: r.b?.done ? tr('done') : r.b ? `${r.order ? `${r.order} · ` : ''}${stateText(r.look.state)}` : tr('not booked'),
  })) : undefined), [harvestOpen, harvest.list, farmHover]);
  // keep the fields clear of the side panel and the farm table when fitting the map to them
  const farmPad = () => {
    const phone = window.innerWidth <= 820;
    return { tl: [phone || collapsed ? 70 : 390, 20] as [number, number], br: [!phone && fieldOk && legendOpen ? 320 : 60, Math.round(window.innerHeight * (phone ? 0.6 : 0.48)) + 50] as [number, number] };
  };
  function fitFarm() {
    const b = farmBounds(farmRows);
    if (b) setGoto({ lat: (b[0] + b[1]) / 2, lon: (b[2] + b[3]) / 2, z: 14, bbox: b, pad: farmPad(), key: Date.now() });
  }
  function zoomFarm(name: string) {
    const r = farmRows.find((q) => q.name === name), b = r && farmBounds([r]);
    if (b) setGoto({ lat: (b[0] + b[1]) / 2, lon: (b[2] + b[3]) / 2, z: 16, bbox: b, pad: farmPad(), key: Date.now() });
  }
  const P = (id: string, title: string, body: React.ReactNode, sub?: string) => (
    <section className={`panel ${panel === id ? 'open' : ''}`}>
      <button className="panel-head" aria-expanded={panel === id} onClick={() => setPanel(panel === id ? '' : id)}>
        <span>{title}</span>{sub && <em>{sub}</em>}
      </button>
      {panel === id && <div className="panel-body">{body}</div>}
    </section>
  );

  const payPanel = P('payback', tr('Payback'), <PaybackPanel s={pay} set={setPay} area={area} grading={payCosts.grading} tile={payCosts.tile} currency={currency} />, tr('will it pay for itself?'));

  const sec = (id: string, title: string, body: React.ReactNode, extra?: React.ReactNode) => (
    <section className="sec">
      <button className="sec-head" aria-expanded={!!open[id]} onClick={() => setOpen({ ...open, [id]: !open[id] })}>
        <span>{title}</span>{extra}<i className={open[id] ? 'chev up' : 'chev'} />
      </button>
      {open[id] && <div className="sec-body">{body}</div>}
    </section>
  );
  const ft = (m: number) => (U.sys === 'us' ? m / 0.3048 : m);
  const fromU = (v: number) => (U.sys === 'us' ? v * 0.3048 : v);
  const unitLbl = U.sys === 'us' ? 'ft' : 'm';
  const fitToView = () => {
    const m = mapRef.current;
    const r = m && lidarOp > 0 && lidarLayerOn ? lidarRange(m.getBounds(), Math.min(16, Math.round(m.getZoom()))) : null;
    setRange(r ?? (fieldOk ? [zs.min, zs.max] : [225 * 0.3048, 250 * 0.3048]));
  };
  // keep the map scale in the bottom-right stack, above Imperial/Metric, so the two never overlap
  useEffect(() => {
    const t = setInterval(() => {
      const sc = document.querySelector('.leaflet-control-scale'), st = document.querySelector('.br-stack');
      if (sc && st) { if (sc.parentElement !== st) st.prepend(sc); clearInterval(t); }
    }, 200);
    return () => clearInterval(t);
  }, []);
  const fitRef = useRef(fitToView); fitRef.current = fitToView;
  useEffect(() => {
    if (!autoFit) return;
    let t = 0;
    const go = () => { clearTimeout(t); t = window.setTimeout(() => fitRef.current(), 250); };
    go();
    const m = mapRef.current;
    m?.on('moveend', go);
    window.addEventListener('lidar-tile', go);
    return () => { clearTimeout(t); m?.off('moveend', go); window.removeEventListener('lidar-tile', go); };
  }, [autoFit, lidarOp > 0, lidarLayerOn, ds, mapRef.current]);
  const fieldAcres = U.area(area);
  const cutPerArea = design && area ? design.work.cut / (U.sys === 'us' ? area / 4046.8564 : area / 1e4) : 0;
  const fallNow = sl ? { pct: sl.fallPct, hdg: ((sl.fallDir % 360) + 360) % 360 } : { pct: Math.hypot(fixE, fixN), hdg: ((Math.atan2(-fixE, -fixN) * 180) / Math.PI + 360) % 360 };
  // several best-fit planes have several slopes: don't show one made-up slope for all of them
  const multiBest = !!design && design.n > 1 && slopeMode === 'best';
  // big arrows down each design plane, as on a printed grading plan
  const fallArrows = useMemo(() => {
    if (!design || !mask || fieldTab !== 'cutfill' || !design.planes.length) return [];
    const cellPt = (i: number, j: number): Pt => [g.x0 + (i + 0.5) * g.cell, g.yTop - (j + 0.5) * g.cell];
    let si = 0, sj = 0, c = 0;
    if (design.n === 1) for (let k = 0; k < mask.length; k++) if (mask[k]) { si += k % g.w; sj += Math.floor(k / g.w); c++; }
    const spots = design.n === 1 ? [{ i: si / c, j: sj / c, n: 1 }] : centres;
    return spots.map((q) => { const s2 = slopeSummary(design.planes[q.n - 1]); return { pt: cellPt(q.i, q.j), hdg: s2.fallDir, label: `${s2.fallPct.toFixed(2)}%` }; });
  }, [design, mask, fieldTab, g, centres]);
  const goTab = (t: FieldTab) => { setFieldTab(t); if (t === 'levees') setLeveeOn(true); setMode('none'); };
  const tileSizes = tile ? [...tile.lengthBySize].sort((a, b) => a[0] - b[0]) : [];
  const flownText = ds.lidar?.collectEnd ? `${dateText(new Date(ds.lidar.collectStart + 'T00:00:00'), { month: 'short', year: 'numeric' })} – ${dateText(new Date(ds.lidar.collectEnd + 'T00:00:00'), { month: 'short', year: 'numeric' })}` : '';

  return (
    <div className={`app csx ${stakeOn || lp.on ? 'staking' : ''} ${collapsed ? 'collapsed' : ''} ${tab === 'map' && (mode === 'profile' || profileLine.length > 0) ? 'with-prof' : ''}`}>
      {tab === 'map' && (
        <div className="stage">
          <MapView
            g={g} zone={ds.zone} layer={layer} shade={shade} mask={mask} zmin={lo} zmax={hi} cutfill={progOnMap ? prog.result!.remaining : cutfill} cfRange={cfRange} depth={drainage.depth}
            checkPts={lp.on ? lp.mapPts : fieldTab === 'topsoil' ? ts.dots : checkPts} topsoil={fieldTab === 'topsoil' ? ts.cls : null} onCheckPt={lp.on ? lp.setPick : undefined}
            slope={slopeShade.slope} basins={sheds?.basin ?? null}
            segs={segs} segsDesign={segsDesign} flowArea={detail === 'coarse' ? 20000 : detail === 'fine' ? 1500 : 6000} drainage={drainage} fallArrows={fallArrows} showFlow={closed && fieldTab === 'drainage'} flowAnim={closed && fieldTab === 'drainage' && flowOn} outlets={closed && fieldTab === 'drainage' && !watershedOn ? outlets.map((o) => ({ pt: [g.x0 + (o.i + 0.5) * g.cell, g.yTop - (o.j + 0.5) * g.cell] as Pt, label: `${U.area(o.area)} ${U.areaUnit}` })) : []} boundary={boundary} sectionLines={fieldTab === 'cutfill' ? sectionLines : []} sectionEdges={fieldTab === 'cutfill' ? edges : NO_EDGES}
            stakes={stakeInfo?.stakes ?? []} stakeSpacing={stakeSpacing} showStakes={showStakes && fieldTab === 'cutfill' && !progOnMap} surveyPts={survey} units={U} mode={mode}
            levees={fieldTab === 'levees' ? levees : []} pondLine={fieldTab === 'pond' ? pondLine : []} pondRing={pondType === 'ring'} pondWater={fieldTab === 'pond' ? pondWater : null} onPondLine={(l) => { setPondLine(l); setMode('none'); }}
            tileMain={[]} tileRuns={tile?.runs ?? []} tileOutlets={tile ? tile.outlets?.map((o) => o.pt) ?? [tile.outlet] : []} onTileMain={() => setMode('none')}
            tileArrows={tile?.arrows ?? []} tileNoTile={fieldTab === 'tile' && tilePattern === 'custom' ? tileEdits.noTile ?? [] : []}
            gps={gps}
            runT={wr.arrival} runSec={wr.sec}
            crop={fieldTab === 'crop' ? cr.values : null} cropCls={fieldTab === 'crop' && cr.view === 'weak' ? cr.cls : null}
            flood={fieldTab === 'flood' ? fl.result?.cls ?? null : null} floodDepth={fieldTab === 'flood' ? fl.result?.depth ?? null : null}
            dryT={fieldTab === 'tile' && drying ? (rainTile ? drying.t : noTileDry) : null} wetHour={rainHour}
            tileEditing={fieldTab === 'tile' && tileEditing} onTileTool={setMode} tileUndoable={tileHist.length > 0}
            onTileUndo={() => { setTileEdits(tileHist[tileHist.length - 1] ?? {}); setTileHist((h) => h.slice(0, -1)); }}
            onTileDone={() => { setTileEditing(false); setMode('none'); }}
            onTileEdit={(t: TileTool, pts: Pt[]) => {
              setTileHist((h) => [...h, tileEdits]);
              setTileEdits((e) => t === 'tmain' || t === 'tlat' ? { ...e, extra: [...(e.extra ?? []), { kind: t === 'tmain' ? 'main' : 'lateral', pts }] }
                : t === 'tnot' ? { ...e, noTile: [...(e.noTile ?? []), pts] } : t === 'tout' ? { ...e, outletAt: pts[0] } : { ...e, erase: [...(e.erase ?? []), pts[0]] });
            }}
            profileLine={profileLine} onProfileLine={(l) => { setProfileLine((o) => (o.length >= 2 && addingProfile.current ? [...o, ...l.slice(1)] : l)); addingProfile.current = false; setMode('none'); }} profileHover={profHover} profileAppend={addingProfile.current}
            onBoundary={setBoundary} onSnap={onSnap} snapBusy={snapBusy} mapNote={mapNote} onSectionLines={setSectionLines} readout={readout} fieldInfo={fieldInfo} fitKey={ds.key} basemap={basemap} opacity={fieldOp}
            ponds={bigPonds.slice(0, 8)} goto={goto}
            lidarOpacity={lidarLayerOn ? lidarOp : 0} lidarStyle={{ mode: rendering, low: lo, high: hi, sun }} blend={blend && fieldTab !== 'topsoil'} satellite={satellite} counties={counties} roads={roads}
            onFinishBoundary={finishBoundary} onCancelBoundary={() => { setBoundary([]); setMode('none'); }}
            onEditLine={(kind, pts) => { if (kind === 'inlet') { wr.setTap(pts[0]); setCollapsed(false); } else if (kind === 'well') setWell(pts[0]); else setEdits((e) => [...e, { kind, pts }]); setMode('none'); }}
            edits={fieldTab === 'drainage' ? edits : runInlet} well={fieldTab === 'levees' ? well : null} onMap={(m) => { mapRef.current = m; }}
            farm={harvestMap ?? farmMap} onFarmPick={zoomFarm} onFarmHover={setFarmHover}
          />

          {mode === 'box' && <JobBoxHint onCancel={() => { setMode('none'); if (isPhone()) setCollapsed(false); }} />}

          <nav className={`lbar ${barPos ? 'moved' : ''}`} aria-label={tr('Toolbar')} style={barPos ? { left: barPos.x, top: barPos.y } : undefined}>
            <button className="lbar-grip" title={tr('Drag to move the toolbar (double-click to put it back)')} aria-label={tr('Move toolbar')}
              onDoubleClick={() => { setBarPos(null); localStorage.removeItem('tg.toolbar.pos'); }}
              onPointerDown={(e) => {
                const nav = (e.currentTarget.parentElement as HTMLElement); const r = nav.getBoundingClientRect();
                const dx = e.clientX - r.left, dy = e.clientY - r.top; e.currentTarget.setPointerCapture(e.pointerId);
                const move = (ev: PointerEvent) => {
                  const x = Math.max(0, Math.min(window.innerWidth - r.width, ev.clientX - dx));
                  const y = Math.max(0, Math.min(window.innerHeight - r.height, ev.clientY - dy));
                  setBarPos({ x, y });
                };
                const up = (ev: PointerEvent) => {
                  window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
                  const x = Math.max(0, Math.min(window.innerWidth - r.width, ev.clientX - dx));
                  const y = Math.max(0, Math.min(window.innerHeight - r.height, ev.clientY - dy));
                  localStorage.setItem('tg.toolbar.pos', JSON.stringify({ x, y }));
                };
                window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
              }}>⠿</button>
            <button className={!collapsed ? 'on' : ''} title={collapsed ? tr('Show panel') : tr('Hide panel')} aria-label={collapsed ? tr('Show panel') : tr('Hide panel')} onClick={() => setCollapsed(!collapsed)}>☰</button>
            <i />
            <button className={mode === 'snap' ? 'on' : ''} title={tr('Find field outline: tap a field')} aria-label={tr('Find field outline')} onClick={() => (mode === 'snap' ? stopSnap() : startSnap())}>⌖</button>
            <button className={mode === 'boundary' ? 'on' : ''} title={tr('Draw field area')} aria-label={tr('Draw field area')} onClick={() => { setCollapsed(false); setBoundary([]); setSectionLines([]); setMode('boundary'); setMsg(''); }}>⬚</button>
            <button className={mode === 'profile' ? 'on' : ''} title={tr('Draw elevation profile')} aria-label={tr('Draw elevation profile')} onClick={() => { addingProfile.current = false; setProfileLine([]); setMode(mode === 'profile' ? 'none' : 'profile'); }}>⟋</button>
            <button className={farmOpen ? 'on' : ''} title={tr('Farm view: all saved fields')} aria-label={tr('Farm view')} aria-pressed={farmOpen} onClick={() => { if (!farmOpen) { if (isPhone()) setCollapsed(true); fitFarm(); } setHarvestOpen(false); setFarmOpen(!farmOpen); }}>⊞</button>
            <button className={harvestOpen ? 'on' : ''} title={tr('Harvest planner: which booked fields are bare, and the route')} aria-label={tr('Harvest planner')} aria-pressed={harvestOpen} onClick={() => { if (!harvestOpen) { if (isPhone()) setCollapsed(true); fitFarm(); } setFarmOpen(false); setHarvestOpen(!harvestOpen); }}>⚑</button>
            <button className={jobs.on ? 'on' : ''} title={tr('Job finder: fields worth levelling in an area')} aria-label={tr('Job finder')} aria-pressed={jobs.on} onClick={toggleJobs}>⌕</button>
            <i />
            {([['cutfill', '◩', 'Cut / fill'], ['drainage', '≋', 'Drainage'], ['levees', '⌇', 'Levees'], ['pond', '◍', 'Pond'], ['tile', '▦', 'Tile'], ['flood', '≈', 'Flood'], ['crop', '❦', 'Crop health'], ['water', '⛆', 'Irrigation'], ['topsoil', '▤', 'Topsoil']] as const).map(([t, ic, name]) => (
              t === 'flood' && !closed
                // no field yet: the Flood button opens the district view, which needs none
                ? <button key={t} className={districtOn ? 'on' : ''} title={tr('Flood: whole district')} aria-label={tr(name)} onClick={() => { setDistrictOn(!districtOn || collapsed); setCollapsed(false); }}>{ic}</button>
                : <button key={t} disabled={!closed} className={closed && fieldTab === t ? 'on' : ''} title={closed ? tr(name) : tr('{0} (draw a field first)', tr(name))} aria-label={tr(name)} onClick={() => { goTab(t); setCollapsed(false); }}>{ic}</button>
            ))}
            <i />
            <button disabled={!fieldOk} title={tr('View in 3D')} aria-label={tr('View in 3D')} onClick={() => setTab('3d')}>⬡</button>
            <button disabled={!fieldOk} className={legendOpen ? 'on' : ''} title={tr('Legend')} aria-label={tr('Legend')} onClick={() => setLegendOpen(!legendOpen)}>◧</button>
          </nav>
          <aside className={`csx-panel ${collapsed ? 'hide' : ''}`} aria-label={tr('Controls')}>
            <div className="csx-head">
              <span className="logo" aria-hidden>TG</span><b>TerraGrade</b><span className="muted small">{tr('field grading')}</span>
              <select className="lang" aria-label="Language / भाषा / ਭਾਸ਼ਾ" value={lang} onChange={(e) => pickLang(e.target.value as Lang)}>{LANGS.map((l) => <option key={l.id} value={l.id} lang={l.id}>{l.name}</option>)}</select>
              <button className="icon sq" aria-label={tr('Collapse panel')} onClick={() => setCollapsed(true)}>‹</button>
            </div>
            <div className="csx-scroll">
              {sec('map', tr('Map'), (
                <>
                  <div className="lbl">{tr('Go to')}</div>
                  <div className="goto">
                    <div className="goto-in">
                      <input aria-label={tr('Go to')} maxLength={200} placeholder={tr('Town, county, address, or lat, long')} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && onSearch()} />
                      {query && <button className="icon x" aria-label={tr('Clear')} onClick={() => { setQuery(''); setSugg([]); }}>×</button>}
                    </div>
                    <button onClick={onSearch}>{tr('Go')}</button>
                    {sugg.length > 0 && (
                      <ul className="sugg">{sugg.map((q) => <li key={q.name}><button onClick={() => { picked.current = q.name.split(',')[0]; setQuery(q.name.split(',')[0]); setSugg([]); setGoto({ lat: q.lat, lon: q.lon, z: q.zoom, bbox: q.bbox, key: Date.now() }); }}>{q.name}</button></li>)}</ul>
                    )}
                  </div>
                  <div className="lbl">{tr('Rendering')}</div>
                  <select className="full" value={rendering} onChange={(e) => setRendering(e.target.value as Rendering)}>
                    {RENDERINGS.map(([v, t]) => <option key={v} value={v}>{tr(t)}</option>)}
                  </select>
                  <div className="lbl row-sb"><span>{tr('Lidar')}</span><span className="mono">{lidarOp > 0 ? `${Math.round(lidarOp * 100)}%` : tr('off')}</span></div>
                  <input className="full" type="range" min={0} max={1} step={0.02} value={lidarOp} onChange={(e) => setLidarOp(+e.target.value)} />
                  <button className="sub-head" aria-expanded={sunOpen} onClick={() => setSunOpen(!sunOpen)}><span>{tr('Relief & shadows')}</span><i className={sunOpen ? 'chev up' : 'chev r'} /></button>
                  {sunOpen && (
                    <div className="sun">
                      <div className="row-sb small"><span>{tr('Sun direction')}</span><span className="mono">{sun.azimuth}°</span></div>
                      <input className="full" type="range" min={0} max={359} value={sun.azimuth} onChange={(e) => setSun({ ...sun, azimuth: +e.target.value })} />
                      <div className="row-sb small"><span>{tr('Sun height')}</span><span className="mono">{sun.altitude}°</span></div>
                      <input className="full" type="range" min={5} max={85} value={sun.altitude} onChange={(e) => setSun({ ...sun, altitude: +e.target.value })} />
                      <div className="row-sb small"><span>{tr('Exaggeration')}</span><span className="mono">×{sun.exaggerate}</span></div>
                      <input className="full" type="range" min={1} max={30} value={sun.exaggerate} onChange={(e) => setSun({ ...sun, exaggerate: +e.target.value })} />
                    </div>
                  )}
                  <div className="lbl">{tr('Color range, {0}', unitLbl)}</div>
                  <div className="range-row">
                    <label className="stack"><span>{tr('Low')}</span><input type="number" step={U.sys === 'us' ? 1 : 0.5} value={+ft(lo).toFixed(1)} onChange={(e) => { setAutoFit(false); setRange([fromU(+e.target.value), hi]); }} /></label>
                    <label className="stack"><span>{tr('High')}</span><input type="number" step={U.sys === 'us' ? 1 : 0.5} value={+ft(hi).toFixed(1)} onChange={(e) => { setAutoFit(false); setRange([lo, fromU(+e.target.value)]); }} /></label>
                    <button className={autoFit ? 'on' : ''} title={tr('Fit the colours to what is on screen, and keep fitting as you move')} onClick={() => { setAutoFit(true); fitToView(); }}>{tr('Fit to view')}</button>
                  </div>
                  <div className="ramp-bar" />
                  <div className="row-sb small mono muted"><span>{ft(lo).toFixed(0)}</span><span>{ft(hi).toFixed(0)}</span></div>
                </>
              ))}

              {sec('tools', tr('Tools'), (
                <div className="tools">
                  <button className={mode === 'profile' ? 'on-out' : ''} onClick={() => { addingProfile.current = false; setProfileLine([]); setMode(mode === 'profile' ? 'none' : 'profile'); }}>{trx('{0} Draw elevation profile', <span className="ti">⟋</span>)}</button>
                  <button className={mode === 'snap' ? 'on-out' : ''} onClick={() => (mode === 'snap' ? stopSnap() : startSnap())}>{trx('{0} Find field outline', <span className="ti">⌖</span>)}</button>
                  <button className={mode === 'boundary' ? 'on-out' : ''} onClick={() => { setBoundary([]); setSectionLines([]); setMode('boundary'); setMsg(''); }}>{trx('{0} Draw field area', <span className="ti">⬚</span>)}</button>
                  <label className="tool-file">{trx('{0} Import boundary{1}', <span className="ti">⇪</span>, <input type="file" accept=".kml,.geojson,.json,.zip" onChange={(e) => e.target.files?.[0] && onBoundaryFile(e.target.files[0])} />)}</label>
                  <label className="tool-file" title={tr('Drone or lidar point cloud (LAS, LAZ) or a GeoTIFF DEM from a drone, survey or Bhuvan CartoDEM')}>{trx('{0} Load elevation file{1}', <span className="ti">▦</span>, <input type="file" accept=".tif,.tiff,.las,.laz" aria-label={tr('Load elevation file')} onChange={(e) => e.target.files?.[0] && onDemFile(e.target.files[0])} />)}</label>
                  <button className={jobs.on ? 'on-out' : ''} onClick={toggleJobs}>{trx('{0} Find fields to level', <span className="ti">⌕</span>)}</button>
                  <button onClick={openLevelPad} title={tr('Measure the field with an auto level or laser and a staff, and type the readings in')}>{trx('{0} Level survey', <span className="ti">⊥</span>)}</button>
                  {!closed && mode !== 'boundary' && <button onClick={() => { const s = sampleDataset(); setDs(s.ds); setBoundary(s.boundary); setSectionLines([]); setMode('none'); }}>{trx('{0} Load sample field', <span className="ti">◫</span>)}</button>}
                </div>
              ))}

              {sec('offline', tr('Offline in the field'), (
                <div className="stack-v offline">
                  {!online && <p className="small warn-text">{tr('No signal. Fields saved below open and work fully; new fields and live lidar wait for signal.')}</p>}
                  {online && <p className="muted small">{tr('Save the open field while you have signal and it works with none: elevation, design, stakes and field mode, with map imagery over the field. Add TerraGrade to the phone\'s home screen (browser menu) so it opens without the browser.')}</p>}
                  <button className="primary" disabled={!fieldOk || !!offlineBusy || busy || ds.source === 'sample' || !online} title={ds.source === 'sample' ? tr('The sample field is built in and already works offline') : !fieldOk ? tr('Draw or open a field first') : ''} onClick={() => saveOffline(projectName.trim() || ds.name)}>{offlineBusy || tr('⬇ Save {0} for offline', projectName.trim() || tr('this field'))}</button>
                  {offline.length > 0 ? (
                    <ul className="projects">{offline.map((f) => (
                      <li key={f.name}><button className="link" onClick={() => openOffline(f)}>{f.name}</button> <span className="muted small">{tr('{0} MB · {1}', (f.bytes / 1048576).toFixed(1), dateText(new Date(f.savedAt), { day: 'numeric', month: 'short', year: 'numeric' }))}</span> <button className="link danger" onClick={() => removeOffline(f.name)}>{tr('Remove')}</button></li>
                    ))}</ul>
                  ) : <p className="muted small">{tr('No fields saved on this device yet.')}</p>}
                </div>
              ), offline.length ? <em className="sec-n">{offline.length}</em> : null)}

              {jobs.on && (
                <section ref={jobsSec} className="sec field">
                  <div className="sec-head static"><span>{tr('Job finder')}</span><button className="icon" aria-label={tr('Close the job finder')} onClick={() => jobs.setOn(false)}>×</button></div>
                  <div className="sec-body"><JobPanel s={{ ...jobs, draw: () => { jobs.draw(); if (isPhone()) setCollapsed(true); } }} U={U} online={online} onOpen={openFound}
                    onCsv={() => save('fields-to-level.csv', jobsCsv(jobs.list, U), 'text/csv')} onGeoJson={() => save('fields-to-level.geojson', jobsGeoJson(jobs.list), 'application/geo+json')} /></div>
                </section>
              )}

              {!closed && !busy && districtOn && (
                <section ref={districtSec} className="sec field">
                  <div className="sec-head static"><span>{tr('District flood')}</span><button className="icon" aria-label={tr('Close district flood')} onClick={() => setDistrictOn(false)}>×</button></div>
                  <div className="sec-body">{districtPanel}</div>
                </section>
              )}

              {/* a claim already started must open with no field on the map: the phone may have dropped the page, with no signal to load the field again */}
              {!fieldOk && !busy && !districtOn && cs.claims.length > 0 && (
                <section className="sec field"><div className="sec-body"><ClaimPanel cs={cs} canStart={false} sat={[]} busy={claimBusy} onPdf={exportClaim} /></div></section>
              )}

              {(closed || busy) && (
                <section className="sec field">
                  <div className="sec-head static"><span>{tr('Field')}</span><button className="info" title={tr('Area, elevation range and relief of the field you drew')} aria-label={tr('About the field')}>i</button></div>
                  {busy ? (
                    <div className="sec-body"><div className="progress"><i /></div><p className="small muted">{loadNote || tr('Downloading lidar…')}</p></div>
                  ) : !fieldOk ? (
                    <div className="sec-body load-fail">
                      <div className="field-big"><b className="mono">{fieldAcres}</b> <span>{U.areaUnit}</span></div>
                      <p className="small" title={loadFail?.err}><b>{tr('No elevation for this field yet.')}</b> {loadFail ? <>{tr('The download failed: {0}.', friendlyErr(loadFail.err))}</> : tr('It is outside the elevation loaded so far.')}</p>
                      <button className="blue big" onClick={() => retryLoad()}>{tr('↻ Download lidar again')}</button>
                      {centreLL && (inConus(centreLL[0], centreLL[1]) || inUsOther(centreLL[0], centreLL[1])) && <button onClick={() => retryLoad(['global'])}>{tr('Use worldwide terrain instead (not lidar)')}</button>}
                      <p className="small muted">{tr('Nothing is worked out until the field has its own ground heights, so no numbers here come from another place.')}</p>
                    </div>
                  ) : (
                    <div className="sec-body">
                      <div className="field-big"><b className="mono">{fieldAcres}</b> <span>{U.areaUnit}</span> <em>{tr('{0} to {1}', U.elev(zs.min).replace(/ (ft|m)$/, ''), U.elev(zs.max))}</em></div>
                      <div className="muted small">{tr('{0} relief', U.depth(zs.max - zs.min))}</div>
                      {coverage < 0.97 && <p className="small warn-text">{tr('{0}% of the field has no elevation data (water, or outside the lidar); that part is left out.', Math.round((1 - coverage) * 100))}</p>}
                      {ds.source === 'global' && fallback && <p className="small warn-text">{trx('USGS lidar was not used ({0}), so this is worldwide terrain. {1}', friendlyErr(loadFail ? loadFail.err : fallback), <button className="link" onClick={() => retryLoad(['3dep'])}>{tr('Try lidar again')}</button>)}</p>}
                      <div className="tabs5" role="tablist">
                        {(['drainage', 'cutfill', 'levees', 'pond', 'tile', 'flood', 'crop', 'water', 'topsoil'] as FieldTab[]).map((t) => (
                          <button key={t} role="tab" aria-selected={fieldTab === t} className={fieldTab === t ? 'on' : ''} onClick={() => goTab(t)}>{tr(TAB_NAME[t])}</button>
                        ))}
                      </div>

                      {fieldTab === 'flood' && (
                        <div className="seg dv-seg" role="group" aria-label={tr('Flood view')}>
                          <button className={!districtOn ? 'on' : ''} aria-pressed={!districtOn} onClick={backToField}>{tr('This field')}</button>
                          <button className={districtOn ? 'on' : ''} aria-pressed={districtOn} onClick={() => setDistrictOn(true)}>{tr('Whole district')}</button>
                        </div>
                      )}
                      {fieldTab === 'flood' && districtOn && districtPanel}
                      {fieldTab === 'flood' && !districtOn && <><FloodPanel fl={fl} U={U} busyPdf={floodBusy} onPdf={exportFloodReport} onGeoJson={exportFloodGeoJson} />
                        <ForecastSection ff={ff} floodDate={fl.floodRow?.scene.date ?? null} pond={drainage.depth} mask={mask} canLoad={!!centreLL} />
                        <HistorySection fh={fh} onShow={fl.show} shown={fl.floodRow?.scene.id ?? ''} onCsv={(s) => save(`${fileBase}-flood-history.csv`, historyCsv(s), 'text/csv')} />
                        <FloodAlerts projects={projects} />
                        <ClaimPanel cs={cs} canStart={fieldOk} sat={claimHere ? satDates : []} busy={claimBusy} onPdf={exportClaim} /></>}

                      {fieldTab === 'crop' && <CropPanel cr={cr} U={U} onCsv={exportCropCsv} onFloodTab={() => goTab('flood')}
                        onGo={(p) => { const [lon, lat] = toLonLat(p); if (isPhone()) setCollapsed(true); setGoto({ lat, lon, z: 18, key: Date.now() }); }} />}

                      {fieldTab === 'water' && (
                        <div className="seg dv-seg" role="group" aria-label={tr('Irrigation view')}>
                          <button className={waterView === 'when' ? 'on' : ''} aria-pressed={waterView === 'when'} onClick={() => { setWaterView('when'); setMode('none'); }}>{tr('When to water')}</button>
                          <button className={waterView === 'run' ? 'on' : ''} aria-pressed={waterView === 'run'} onClick={() => setWaterView('run')}>{tr('Water run test')}</button>
                        </div>
                      )}
                      {fieldTab === 'water' && waterView === 'run' && <WaterRunPanel wr={wr} U={U} rough={ds.source === 'global'} picking={mode === 'inlet'} onSurvey={openLevelPad}
                        onPick={() => { if (isPhone() && mode !== 'inlet') setCollapsed(true); setMode(mode === 'inlet' ? 'none' : 'inlet'); }}
                        onPay={(h) => setPay((p) => ({ ...p, waterHours: +((h * payArea(p.yieldUnit)) / area).toFixed(1) }))} />}
                      {fieldTab === 'water' && waterView === 'when' && <IrrigationPanel ir={ir} U={U} area={area} soilGuess={soilName} soilBusy={soilBusy} onSoil={loadSoil} />}

                      {fieldTab === 'topsoil' && <TopsoilPanel ts={ts} s={topsoil} set={setTopsoil} U={U} g={g} mask={mask} design={design} ratio={ratio}
                        optimised={designKind !== 'optimised' && optAny && mask ? () => optimiseSurface(g, mask, optAny) : undefined}
                        onUse={useGentler} onBack={designBefore?.field === fieldRing ? () => { designBefore.back(); setDesignBefore(null); } : null}
                        onGo={(p) => { const [lon, lat] = toLonLat(p); if (isPhone()) setCollapsed(true); setGoto({ lat, lon, z: 18, key: Date.now() }); }}
                        onCropTab={() => goTab('crop')} busyCrop={cr.reading} busyPdf={topsoilBusy} onPdf={exportTopsoilPdf} onRates={exportRates}
                        onSamples={(k) => (k === 'csv' ? save(`${fileBase}-soil-samples.csv`, samplesCsv(ts.samples, toLonLat), 'text/csv') : save(`${fileBase}-soil-samples.geojson`, samplesGeoJson(ts.samples, toLonLat), 'application/geo+json'))} />}

                      {fieldTab === 'drainage' && (
                        <div className="tabbody">
                          <p className="small muted">{flowStats ? tr('{0} outlet{1} · water stands on {2} {3} ({4} {5})', flowStats.outlets, flowStats.outlets === 1 ? '' : 's', U.area(flowStats.wet), U.areaUnit, U.vol(flowStats.vol), U.volUnit) : ''}</p>
                          <button className="blue big" aria-pressed={flowOn} onClick={() => setFlowOn(!flowOn)}>≋ {flowOn ? tr('Stop flow') : tr('Flow')}</button>
                          <div className="row-sb"><span className="small">{tr('Detail')}</span>
                            <select value={detail} onChange={(e) => setDetail(e.target.value as 'coarse' | 'normal' | 'fine')}><option value="coarse">{tr('Coarse')}</option><option value="normal">{tr('Normal')}</option><option value="fine">{tr('Fine')}</option></select>
                            <button className="info" title={tr('How finely flow lines are traced: Fine shows small channels too')}>i</button></div>
                          <div className="row-sb"><span className="small">{tr('Watersheds')}</span>
                            <div className="seg2"><button className={!watershedOn ? 'on' : ''} onClick={() => setWatershedOn(false)}>{tr('Off')}</button><button className={watershedOn ? 'on' : ''} onClick={() => setWatershedOn(true)}>{tr('On')}</button></div>
                            <button className="info" title={tr('Colours the field by which outlet each part drains to')}>i</button></div>
                          {watershedOn && sheds && <p className="small muted">{tr('{0} watersheds drain out of the field.', sheds.count)}</p>}
                          <div className="add4">
                            {([['ditch', tr('Ditch')], ['dam', tr('Dam')], ['culvert', tr('Culvert')], ['drain', tr('Drain')]] as const).map(([k, label]) => <button key={k} className={mode === k ? 'on' : ''} onClick={() => setMode(mode === k ? 'none' : k)}>+ {label}</button>)}
                          </div>
                          {edits.length > 0 && <div className="row-sb small"><span>{tr('{0} change{1} to the ground', edits.length, edits.length > 1 ? 's' : '')}</span><span><button className="link" onClick={() => setEdits((e) => e.slice(0, -1))}>{tr('Undo')}</button> · <button className="link" onClick={() => setEdits([])}>{tr('Clear')}</button></span></div>}
                          {bigPonds.length > 0 && <ol className="ponds small">{bigPonds.slice(0, 5).map((q, n) => <li key={q.id}>{tr('P{0}: {1} {2}, up to {3}', n + 1, U.area(q.area), U.areaUnit, U.depth(q.maxDepth))}</li>)}</ol>}
                          <div className="row2">
                            <button className="blue" onClick={() => setTab('3d')}>⬡ {tr('View in 3D')}</button>
                            <button onClick={() => mask && save(`${fileBase}-drainage.geojson`, drainageGeoJson(g, drainage, mask, outlets, Math.max(4, (detail === 'coarse' ? 20000 : detail === 'fine' ? 1500 : 6000) / (g.cell * g.cell)), toLonLat, U.sys === 'us'), 'application/geo+json')}>{tr('Export drainage')}</button>
                          </div>
                          <button className="green" disabled={!design || !!drainBusy} title={design ? tr('Rain on the existing ground and on the design, compared in a PDF') : tr('Set up a design in Cut / Fill first')} onClick={exportDrainReport}>{drainBusy ? tr('Working…') : tr('⇩ Before / after report (PDF)')}</button>
                          {drainBusy && <p className="small muted">{drainBusy}</p>}
                          {!drainBusy && design && <p className="small muted">{tr('2 in/h for an hour on {0} vs today\'s ground.', designKind === 'optimised' ? tr('the optimised surface') : tr('the plane design'))}</p>}
                        </div>
                      )}

                      {fieldTab === 'cutfill' && (
                        <div className="tabbody">
                          <button className={stakeOn ? 'primary wide' : 'wide'} onClick={() => { if (!stakeOn && isPhone()) setCollapsed(true); setStakeOn(!stakeOn); }}>{stakeOn ? tr('■ Stop stake-out') : tr('📍 Stake out with GPS')}</button>
                          <button className="wide" disabled={!design} title={tr('A link that opens this design in field mode on the operator\'s phone')} onClick={shareJob}>🔗 {tr('Share job link')}</button>
                          <div className="seg2 wide" role="radiogroup" aria-label={tr('Design type')}>
                            <button className={designKind === 'plane' ? 'on' : ''} onClick={() => setDesignKind('plane')}>{tr('Plane')}</button>
                            <button className={designKind === 'optimised' ? 'on' : ''} onClick={() => setDesignKind('optimised')}>{tr('Optimised')}</button>
                          </div>
                          <div className="cf2">
                            <div><span>{tr('Cut')}</span><b className="cut mono">{design ? U.vol(design.work.cut) : '—'}</b><em>{U.volUnit}</em></div>
                            <div><span>{tr('Fill')}</span><b className="fill mono">{design ? U.vol(design.work.fill) : '—'}</b><em>{U.volUnit}</em></div>
                          </div>
                          <table className="kv"><tbody>
                            <tr><th>{tr('Area')}</th><td className="mono">{fieldAcres} {U.areaUnit}</td></tr>
                            <tr><th>{tr('Cut per {0}', U.sys === 'us' ? tr('acre') : 'ha')}</th><td className="mono">{U.vol(cutPerArea)} {U.volUnit}/{U.sys === 'us' ? 'ac' : 'ha'}</td></tr>
                            <tr><th>{tr('Cut : fill')}</th><td className="mono">{ratio.toFixed(2)}</td></tr>
                            <tr><th>{tr('Max cut / fill')}</th><td className="mono">{design ? `${ft(design.work.maxCut).toFixed(2)} / ${ft(design.work.maxFill).toFixed(2)} ${unitLbl}` : '—'}</td></tr>
                            <tr><th>{tr('Error band (cut)')}</th><td className="mono">{bandText}</td></tr>
                          </tbody></table>
                          <button className="blue big" onClick={() => setTab('3d')}>⬡ {tr('View in 3D')}</button>
                          {designKind === 'plane' ? (<>
                          <div className="row">
                            <button className={`green grow ${slopeMode === 'best' ? '' : 'dim'}`} onClick={() => setSlopeMode('best')}>{tr('Best fit')}</button>
                            {slopeMode === 'fixed' && <button className="icon sq" title={tr('Back to best fit')} onClick={() => setSlopeMode('best')}>↶</button>}
                          </div>
                          <div className="range-row">
                            <label className="stack"><span>{tr('Slope %')}</span><input type="number" step={0.01} placeholder={multiBest ? tr('per section') : ''} value={multiBest ? '' : +fallNow.pct.toFixed(3)} onChange={(e) => setSlopeHeading(+e.target.value, fallNow.hdg)} /></label>
                            <label className="stack"><span>{tr('Heading °')}</span><input type="number" step={1} placeholder={multiBest ? tr('per section') : ''} value={multiBest ? '' : +fallNow.hdg.toFixed(1)} onChange={(e) => setSlopeHeading(fallNow.pct, +e.target.value)} /></label>
                          </div>
                          </>) : (<>
                          <div className="range-row">
                            <label className="stack"><span>{tr('Least fall %')}</span><input type="number" step={0.01} min={0} max={1} value={optMinPct} onChange={(e) => setOptMinPct(Math.min(1, Math.max(0, +e.target.value || 0)))} /></label>
                            <label className="stack"><span>{tr('Steepest %')}</span><input type="number" step={0.1} min={0.1} max={10} value={optMaxPct} onChange={(e) => setOptMaxPct(Math.min(10, Math.max(0.1, +e.target.value || 2)))} /></label>
                          </div>
                          <div className="row-sb"><span className="small">{tr('Smoothness')}</span>
                            <select value={optDetail} onChange={(e) => setOptDetail(e.target.value as 'fine' | 'normal' | 'smooth')}><option value="fine">{tr('Follows the ground')}</option><option value="normal">{tr('Normal')}</option><option value="smooth">{tr('Smooth')}</option></select>
                            <button className="info" title={tr('How closely the design bends with the ground. Smoother is easier to build but moves more dirt.')}>i</button></div>
                          <div className="row-sb"><span className="small">{tr('Drains to')}</span>
                            <select value={optOutlet} onChange={(e) => setOptOutlet(e.target.value as 'edge' | 'lowest')}><option value="edge">{tr('Any field edge')}</option><option value="lowest">{tr('One outlet (lowest edge)')}</option></select>
                            <button className="info" title={tr('Where water may leave. One outlet makes the whole field run to its lowest edge point, which usually needs more fill.')}>i</button></div>
                          {optRes?.r && <p className="small muted">{tr('Custom surface from {0} control points every {1}. Steepest {2}%, least fall {3}%. Every spot drains{4}.', optRes.r.nodes, U.dist(optRes.r.spacing), optRes.r.steepestPct.toFixed(2), optRes.r.flattestPct.toFixed(2), optRes.r.outlet ? tr(' to one outlet') : tr(' to the field edge'))}</p>}
                          </>)}
                          <div className="row-sb"><span className="small">{tr('Cut : fill ratio')}</span><input type="number" step={0.05} min={0.5} max={3} value={ratio} onChange={(e) => setRatio(Math.min(3, Math.max(0.5, +e.target.value || 1)))} /></div>
                          <div className="row-sb"><span className="small">{tr('Contours')}</span>
                            <select value={interval} onChange={(e) => setIntervalM(+e.target.value)}>
                              {(U.sys === 'us' ? CONTOUR_US : CONTOUR_M).map((v) => <option key={v} value={v}>{U.sys === 'us' ? `${(v / 0.3048).toFixed(2)} ft` : `${Math.round(v * 100)} cm`}</option>)}
                            </select></div>
                          <div className="row-sb small"><label><input type="checkbox" checked={contExisting} onChange={(e) => setContExisting(e.target.checked)} />{tr(' Existing')}</label><label><input type="checkbox" checked={contDesign} onChange={(e) => setContDesign(e.target.checked)} />{tr(' Design')}</label></div>
                          {contExisting && tooDense && <p className="small muted">{tr('Existing contours are too dense at {0}. Try a larger interval.', U.depth(interval))}</p>}
                          <div className="row-sb"><span className="small">{tr('For the grader')}</span>
                            <span className="row wrap end">
                              <button disabled={!design} onClick={() => { if (design) { const r = landXml(g, design.surface, tinStep, ds.epsg); save(`${fileBase}-design.xml`, r.xml, 'application/xml'); setMsg(tr('LandXML: {0} points, {1} triangles.', fmt(r.points), fmt(r.faces))); } }}>LandXML</button>
                              <button disabled={!design} onClick={exportDxf}>DXF</button>
                              <button disabled={!design} onClick={exportShp}>SHP</button>
                              <button disabled={!design || !mask} title={tr('Trimble Field Level survey file of the design, for WM-Form, Farm Works Surface or OptiSurface to turn into a .gps')} onClick={() => design && exportFieldLevel(design.surface, 'design')}>Trimble</button>
                            </span></div>
                          {designRes.err && <p className="small warn">{designRes.err}</p>}
                          <button className="more" aria-expanded={progOpen} onClick={() => setProgOpen(!progOpen)}>{progOpen ? '▾' : '▸'}{tr(' Progress check (after work)')}{prog.result ? tr(' · {0}% done', Number.isFinite(prog.result.stats.pctAll) ? Math.round(prog.result.stats.pctAll * 100) : '—') : ''}</button>
                          {progOpen && design && <ProgressPanel pc={prog} shots={shots} U={U} zone={ds.zone} epsg={ds.epsg} fileBase={fileBase} busy={progBusy}
                            onMsg={setMsg} onSave={(n, d, t) => save(n, d, t)} onPdf={exportProgressPdf} toLonLat={(x, y) => utmToLonLat(x, y, ds.zone) as [number, number]} />}
                          {payPanel}
                          <button className="more" onClick={() => setCfMore(!cfMore)}>{cfMore ? '▾' : '▸'}{tr(' More options')}</button>
                          {cfMore && <div className="extras">          {P('sections', tr('Sections'), (
            <div className="stack-v">
              <p className="small">{tr('Draw lines across the field to split it. Each section gets its own plane.')}</p>
              <button className={mode === 'sections' ? 'on-out' : ''} disabled={designKind !== 'plane'} onClick={() => setMode(mode === 'sections' ? 'none' : 'sections')}>{mode === 'sections' ? tr('Stop drawing') : tr('✎ Draw a split line')}</button>
              {designKind !== 'plane' && <p className="small muted">{tr('Sections are for plane designs. The optimised surface already bends to the ground.')}</p>}
              <div className="row" role="radiogroup" aria-label={tr('Balance')}>
                <label><input type="radio" checked={balance === 'section'} onChange={() => setBalance('section')} />{tr(' Balance each section')}</label>
                <label><input type="radio" checked={balance === 'field'} onChange={() => setBalance('field')} />{tr(' Balance whole field')}</label>
              </div>
              {sectionLines.length > 0
                ? <div className="row wrap"><span className="small">{tr('{0} split line{1}, {2} sections.', sectionLines.length, sectionLines.length > 1 ? 's' : '', design?.n ?? 0)}</span><button onClick={() => setSectionLines([])}>{tr('Clear lines')}</button></div>
                : (
                  <div className="row wrap">
                    <label>{tr('Or quick strips ')}<select value={strips} onChange={(e) => setStrips(+e.target.value)}>{[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
                    {strips > 1 && <select aria-label={tr('Strip direction')} value={stripAxis} onChange={(e) => setStripAxis(e.target.value as 'ns' | 'ew')}><option value="ns">{tr('north to south')}</option><option value="ew">{tr('west to east')}</option></select>}
                  </div>
                )}
              {design && design.n > 1 && <p className="small">{trx('Largest step between sections: {0}. Sections meet at a step unless you balance the whole field and pick lines along natural breaks.', <b>{U.depth(design.maxStep)}</b>)}</p>}
            </div>
          ), design && design.n > 1 ? tr('{0} sections', design.n) : tr('one plane'))}
          {P('stakes', tr('Cut sheet stakes'), (
            <div className="stack-v">
              <label>{tr('Stake spacing ')}<input type="number" min={U.sys === 'us' ? 25 : 5} step={U.sys === 'us' ? 25 : 5} value={Math.round(U.sys === 'us' ? stakeSpacing / 0.3048 : stakeSpacing)} onChange={(e) => setStakeSpacing(Math.max(5, U.toMetres(+e.target.value || 100)))} /> {U.distUnit}</label>
              <p className="small">{stakeInfo ? tr('{0} stakes, rows A, B, C… from north and columns from west. Zoom in to read the values on the map.', stakeInfo.stakes.length) : tr('Draw a field first.')}</p>
              <div className="row wrap">
                <button className="primary" disabled={!stakeInfo} onClick={exportPdf}>{tr('⇩ Cut sheet (PDF)')}</button>
                <button disabled={!stakeInfo} onClick={() => stakeInfo && save(`${fileBase}-stakes.csv`, stakesCsv(stakeInfo.stakes, (x, y) => utmToLonLat(x, y, ds.zone) as [number, number], ds.epsg, U.sys === 'us' ? 'ft' : 'cm'), 'text/csv')}>{tr('Stakes CSV')}</button>
              </div>
            </div>
          ), stakeInfo ? tr('{0} stakes', stakeInfo.stakes.length) : '')}
          {P('error', tr('Error band'), (
            <div className="stack-v">
              <label>{tr('Vertical error (RMSE, cm) ')}<input type="number" min={1} max={50} value={Math.round(rmse * 100)} onChange={(e) => setRmse(Math.max(0.01, +e.target.value / 100))} /></label>
              <label>{tr('Error patch size (m) ')}<input type="number" min={5} max={200} value={corrLen} onChange={(e) => setCorrLen(+e.target.value)} /></label>
              <p className="muted small">{tr('{0} runs add lidar-like error (mostly in patches, some random), refit and rebalance, and report the 5th to 95th percentile of cut. The default comes from the lidar quality level.', optOpts ? 12 : 24)}</p>
            </div>
          ))}
          {P('soilhaul', tr('Soil and haul cost'), (
            <div className="stack-v">
              <button disabled={!fieldOk || soilBusy} onClick={loadSoil}>{soilBusy ? tr('Loading…') : tr('Look up topsoil (SoilGrids, worldwide)')}</button>
              {soil && <p className="small">{tr('0-30 cm: clay {0}%, sand {1}%, silt {2}% ({3}). 250 m map, so check on the ground.', soil.clay.toFixed(0), soil.sand.toFixed(0), soil.silt.toFixed(0), textureClass(soil))}</p>}
              <label>{tr('Texture ')}<select value={soilName} onChange={(e) => setSoilClass(e.target.value)}>
                <option value="">—</option>
                {TEXTURE_CLASSES.map((c) => <option key={c} value={c}>{tr(c)}</option>)}
              </select></label>
              {soilName && <p className="small">{trx('Suggested cut/fill ratio for {0}: {1}. {2}', tr(soilName).toLowerCase(), <b>{suggestedRatio(soilName).toFixed(2)}</b>, <button className="link" onClick={() => setRatio(suggestedRatio(soilName))}>{tr('Use it')}</button>)}</p>}
              <hr />
              <div className="row wrap">
                <label>{tr('Currency ')}<select value={currency} onChange={(e) => setCurrency(e.target.value)}>{HAUL_CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></label>
                <label>{tr('Units ')}<select value={haulUnits} onChange={(e) => setHaulUnits(e.target.value as HaulUnits)}>
                  <option value="auto">{tr('Same as map ({0})', unitSys === 'us' ? tr('imperial') : tr('metric'))}</option>
                  <option value="us">{tr('Imperial (yd³, ft)')}</option>
                  <option value="metric">{tr('Metric (m³, m)')}</option>
                </select></label>
                {haulFields(haulSys).map((f) => (
                  <label key={f.key}>{f.label} <input type="number" min={f.min} step={f.step} value={f.show(haulSettings[f.key])} onChange={(e) => { const v = f.store(+e.target.value); (f.key === 'perM3' ? setPerM3 : f.key === 'per100m' ? setPer100m : setM3PerHour)(v); }} /></label>
                ))}
              </div>
              {haulText && <p className="small">{haulText}.</p>}
              <p className="muted small">{tr('Rates are examples; enter your contractor\'s. Haul distance matches each {0} block of cut to the nearest fill.', haulSys === 'us' ? '66 ft' : '20 m')}</p>
            </div>
          ))}
          {P('survey', tr('Survey points'), (
            <div className="stack-v">
              <p className="muted small">{tr('CSV with x,y,z or easting,northing,elevation (UTM metres), or lat,lon,elev. A point-id column is fine.')}</p>
              <label><input type="checkbox" checked={surveyFt} onChange={(e) => setSurveyFt(e.target.checked)} />{tr(' Values are in US feet')}</label>
              <label className="file">{tr('Compare with lidar ')}<input type="file" accept=".csv,.txt" onChange={(e) => e.target.files?.[0] && onSurveyFile(e.target.files[0], false)} /></label>
              <label className="file">{tr('Use as the surface ')}<input type="file" accept=".csv,.txt" onChange={(e) => e.target.files?.[0] && onSurveyFile(e.target.files[0], true)} /></label>
              <p className="muted small"><b>{tr('Your own elevation file.')}</b>{tr(' A drone or lidar point cloud (LAS or LAZ: ground-classified points are used when present), or a GeoTIFF DEM from a drone, survey or Bhuvan CartoDEM in WGS84 lat/lon or UTM.')}</p>
              <label className="file">{tr('Load elevation file (LAS, LAZ, GeoTIFF) ')}<input type="file" accept=".tif,.tiff,.las,.laz" onChange={(e) => e.target.files?.[0] && onDemFile(e.target.files[0])} /></label>
              <button onClick={() => {
                const s = sampleDataset(); let seed = 7; const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.06;
                const rows = ['id,easting,northing,elevation'];
                let id = 1;
                for (let x = 769130; x < 769820; x += 60) for (let y = 3954600; y < 3955330; y += 60) { const z = sample(s.ds.g, x, y) - 0.04 + r(); rows.push(`${id++},${x},${y},${z.toFixed(3)}`); }
                const f = new File([rows.join('\n')], 'sample-survey.csv');
                if (ds.source === 'sample') onSurveyFile(f, false);
                else setMsg(tr('The sample survey only fits the sample field. Load the sample field first.'));
              }}>{tr('Try a sample survey')}</button>
              {surveyCmp && <p className="small">{trx('Lidar minus survey at {0} points: bias {1}, RMSE {2}. {3}', surveyCmp.n, U.depth(surveyCmp.bias, true), U.depth(surveyCmp.rmse), <button className="link" onClick={() => setRmse(Math.max(0.01, surveyCmp.sd))}>{tr('Use {0} as the error', U.depth(surveyCmp.sd))}</button>)}</p>}
            </div>
          ))}
          {P('export', tr('Export'), (
            <div className="stack-v">
              <div className="row wrap">
                <button className="primary" disabled={!stakeInfo} onClick={exportPdf}>{tr('⇩ Cut sheet (PDF)')}</button>
                <button disabled={!mask} onClick={() => mask && save(`${fileBase}-cutfill.csv`, gridCsv(g, mask, design?.surface ?? null, ds.epsg), 'text/csv')}>{tr('Cell CSV')}</button>
                <button disabled={!closed} onClick={() => save(`${fileBase}-field.geojson`, boundaryGeoJson(boundary, toLonLat, summary), 'application/geo+json')}>GeoJSON</button>
              </div>
              <p className="small"><b>{tr('For grading machines')}</b></p>
              <label>{tr('LandXML point spacing (cells) ')}<input type="number" min={1} max={50} value={tinStep} onChange={(e) => setTinStep(Math.max(1, +e.target.value))} /></label>
              <div className="row wrap">
                <button disabled={!design} onClick={() => { if (design) { const r = landXml(g, design.surface, tinStep, ds.epsg); save(`${fileBase}-design.xml`, r.xml, 'application/xml'); setMsg(tr('LandXML: {0} points, {1} triangles.', fmt(r.points), fmt(r.faces))); } }}>{tr('Design surface (LandXML)')}</button>
                <button disabled={!design} onClick={() => design && save(`${fileBase}-design.asc`, asciiGrid(g, design.surface))}>{tr('Design grid (.asc)')}</button>
                <button disabled={!cutfill} onClick={() => cutfill && save(`${fileBase}-cutfill.asc`, asciiGrid(g, cutfill.map((v) => -v)))}>{tr('Cut/fill grid (.asc)')}</button>
                <button disabled={!design || !design.planes.length} title={design && !design.planes.length ? tr('An optimised surface is not a plane: use LandXML or DXF') : ''} onClick={() => design && save(`${fileBase}-laser-setup.txt`, laserSheet(design.planes, ds.epsg, projectName || ds.name, U.sys === 'us'))}>{tr('Laser setup sheet')}</button>
                <button disabled={!design} onClick={exportDxf}>{tr('Design DXF')}</button>
                <button disabled={!design} onClick={exportShp}>{tr('Shapefiles (.zip)')}</button>
              </div>
              <p className="small"><b>{tr('For Trimble Field Level')}</b></p>
              <div className="row wrap">
                <button disabled={!design || !mask} onClick={() => design && exportFieldLevel(design.surface, 'design')}>{tr('Design (Field Level .txt)')}</button>
                <button disabled={!mask} onClick={() => exportFieldLevel(g.z, 'existing')}>{tr('Existing ground (Field Level .txt)')}</button>
              </div>
              <p className="muted small">{tr('These use the survey file layout Trimble Field Level displays write (master benchmark, boundary, points in a true-north frame). WM-Form, Farm Works Surface and OptiSurface read it and write the display\'s .gps design file, which is a closed format TerraGrade cannot write itself. Put the master benchmark at the spot named in the export message and rebench to it on the display.')}</p>
              <p className="muted small">{tr('LandXML loads into Trimble, Topcon, Leica and most CAD tools (set the project to EPSG:{0}). Grids are positive for cut.', ds.epsg)}</p>
            </div>
          ))}
          {P('projects', tr('Projects'), (
            <div className="stack-v">
              <div className="row">
                <input aria-label={tr('Project name')} maxLength={100} placeholder={tr('Project name')} value={projectName} onChange={(e) => setProjectName(e.target.value)} />
                <button className="primary" disabled={!closed || !projectName.trim()} onClick={() => saveCurrent(projectName.trim())}>{tr('Save')}</button>
              </div>
              {projects.length ? (
                <ul className="projects">{projects.map((pr) => (
                  <li key={pr.name}><button className="link" onClick={() => openProject(pr)}>{pr.name}</button> <span className="muted small">{new Date(pr.savedAt).toLocaleDateString()}</span> <button className="link danger" onClick={() => setProjects(deleteProject(pr.name))}>{tr('Delete')}</button></li>
                ))}</ul>
              ) : <p className="muted small">{tr('Saved projects stay in this browser. Elevation reloads when you open one.')}</p>}
              <button disabled={!design || !fieldOk} title={tr('A link that opens this design in field mode on the operator\'s phone')} onClick={shareJob}>{tr('🔗 Share job link with an operator')}</button>
            </div>
          ), projects.length ? tr('{0} saved', projects.length) : '')}
          <p className="credits">{tr('Elevation: USGS 3DEP, NRCan HRDEM, AWS Terrain Tiles. Imagery: Esri or USGS. Field outlines: Fields of The World (CC BY 4.0). Soil: ISRIC SoilGrids (CC BY 4.0). Search: OpenStreetMap. Planning estimates only; check with a survey before moving dirt.')}</p>
</div>}
                        </div>
                      )}

                      {fieldTab === 'levees' && (
                        <div className="tabbody">
                          <div className="seg2 wide"><button className={leveeStyle === 'curved' ? 'on' : ''} onClick={() => setLeveeStyle('curved')}>{tr('Curved')}</button><button className={leveeStyle === 'straight' ? 'on' : ''} onClick={() => setLeveeStyle('straight')}>{tr('Straight')}</button></div>
                          <div className="row-sb small"><span>{tr('Drop between levees')}</span><span className="mono">{U.sys === 'us' ? `${(leveeDrop / 0.3048).toFixed(2)} ft` : `${Math.round(leveeDrop * 100)} cm`}</span></div>
                          <input className="full" type="range" min={0.03} max={0.6096} step={0.00762} value={leveeDrop} onChange={(e) => setLeveeDrop(+e.target.value)} />
                          {leveeTooMany ? <p className="small muted">{tr('This field falls {0}, which is too much for levees {1} apart. Raise the drop between levees.', U.depth(zs.max - zs.min), U.depth(leveeDrop))}</p>
                            : levees.length ? (<>
                              <div className="big-line"><b className="mono">{levees.length}</b>{trx(' levees {0} total', <b className="mono">{longDist(leveeLen, U)}</b>)}</div>
                              {paddy && <div className="big-line sm"><b className="mono">{paddy.count}</b>{tr(' paddies · {0} {1} avg', U.area(paddy.avgArea), U.areaUnit)}</div>}
                              {leveeSteep && <p className="small warn-text">{tr('This field falls {0}: that many levees is a lot of dirt work. Rice paddies suit flatter ground.', U.depth(zs.max - zs.min))}</p>}
                            </>) : <p className="small muted">{tr('Laying out levees…')}</p>}
                          <button className={`green big ${mode === 'well' ? 'on-out' : ''}`} onClick={() => setMode(mode === 'well' ? 'none' : 'well')}>{mode === 'well' ? tr('Tap the map where the well is') : well ? tr('✎ Move the well') : tr('✎ Mark the well')}</button>
                          {well && <p className="small muted">{(() => { const z = sample(g, well[0], well[1]); return Number.isNaN(z) ? tr('Well marked off the loaded ground.') : tr('Well marked at {0}{1}', U.elev(z), z < (zs.min + zs.max) / 2 ? tr('. That is in the lower half of the field, so the paddies above it need water piped uphill.') : tr('. Water runs from it down through the paddies.')); })()}</p>}
                          <button className="more" onClick={() => setLeveeMore(!leveeMore)}>{leveeMore ? '▾' : '▸'}{tr(' More options')}</button>
                          {leveeMore && (
                            <div className="stack-v">
                              <label>{tr('Along ')}<select value={leveeSrc} onChange={(e) => setLeveeSrc(e.target.value as 'design' | 'existing')}><option value="existing">{tr('existing ground')}</option><option value="design" disabled={!design}>{tr('graded surface')}</option></select></label>
                              <button disabled={!levees.length} onClick={() => save(`${fileBase}-levees.kml`, leveesKml(levees, toLonLat), 'application/vnd.google-earth.kml+xml')}>{tr('Levees KML')}</button>
                            </div>
                          )}
                          <div className="row">
                            <button className="blue grow" onClick={() => setTab('3d')}>⬡ {tr('View in 3D')}</button>
                            <button className="grow" disabled={!levees.length} onClick={() => save(`${fileBase}-levees.geojson`, leveesGeoJson(levees, toLonLat, U.sys === 'us' ? 'ft' : 'm'), 'application/geo+json')}>{tr('Export levees')}</button>
                          </div>
                        </div>
                      )}

                      {fieldTab === 'pond' && (
                        <div className="tabbody">
                          <div className="seg2 wide"><button className={pondType === 'ring' ? 'on' : ''} onClick={() => { setPondType('ring'); setPondLine([]); }}>{tr('Ring dam')}</button><button className={pondType === 'valley' ? 'on' : ''} onClick={() => { setPondType('valley'); setPondLine([]); }}>{tr('Valley dam')}</button></div>
                          <button className="green big" onClick={() => { setPondLine([]); setMode(mode === 'pond' ? 'none' : 'pond'); }}>{mode === 'pond' ? tr('Cancel') : pondType === 'valley' ? tr('Draw the dam') : tr('Draw the ring')}</button>
                          <p className="small muted center">{tr('Estimate only. Dams and big reservoirs need engineering and often a state permit.')}</p>
              <button className="more" onClick={() => setPondMore(!pondMore)}>{pondMore ? '▾' : '▸'}{tr(' More options')}</button>
              {pondMore && <div className="row wrap">
                {pondType === 'valley'
                  ? <label>{tr('Dam height ')}<input type="number" min={0.5} step={0.5} value={+(U.sys === 'us' ? damHeight / 0.3048 : damHeight).toFixed(1)} onChange={(e) => setDamHeight(U.toMetres(+e.target.value || 1))} /> {U.distUnit}</label>
                  : <label>{tr('Dig depth ')}<input type="number" min={0.3} step={0.5} value={+(U.sys === 'us' ? pitDig / 0.3048 : pitDig).toFixed(1)} onChange={(e) => setPitDig(U.toMetres(+e.target.value || 1))} /> {U.distUnit}</label>}
                <label>{tr('Top width ')}<input type="number" min={1} step={1} value={+(U.sys === 'us' ? damTop / 0.3048 : damTop).toFixed(1)} onChange={(e) => setDamTop(U.toMetres(+e.target.value || 3))} /> {U.distUnit}</label>
                <label>{tr('Side slope ')}<input type="number" min={1} max={6} step={0.5} value={damSlope} onChange={(e) => setDamSlope(+e.target.value || 3)} /> : 1</label>
                <label>{tr('Freeboard ')}<input type="number" min={0} step={0.5} value={+(U.sys === 'us' ? freeboard / 0.3048 : freeboard).toFixed(1)} onChange={(e) => setFreeboard(U.toMetres(+e.target.value))} /> {U.distUnit}</label>
              </div>}
              {pond?.kind === 'valley' && (Number.isNaN(pond.r.level) ? <p className="small warn">{tr('No water would stand against this dam. Draw it across a draw, from bank to bank.')}</p> : (
                <table className="mini"><tbody>
                  <tr><th>{tr('Holds')}</th><td><b>{acft(pond.r.storage)}</b>{tr(' over {0} {1}, up to {2} deep', U.area(pond.r.area), U.areaUnit, U.depth(pond.r.maxDepth))}</td></tr>
                  <tr><th>{tr('Water level')}</th><td>{U.elev(pond.r.level)} {pond.r.spillsAroundEnd ? <b className="warn">{tr('· spills round the end of the dam before the crest; lengthen the dam')}</b> : pond.r.reachesGridEdge ? <span className="warn">{tr('· the pool runs past the loaded area, so it may be bigger')}</span> : tr('· crest {0} less freeboard', U.elev(pond.crest))}</td></tr>
                  <tr><th>{tr('Dam')}</th><td>{tr('{0} long, up to {1} high, {2} {3} of fill', U.dist(pond.r.damLength), U.depth(pond.r.maxHeight), U.vol(pond.r.damFill), U.volUnit)}</td></tr>
                </tbody></table>))}
              {pond?.kind === 'ring' && (
                <table className="mini"><tbody>
                  <tr><th>{tr('Holds')}</th><td><b>{acft(pond.r.storage)}</b>{tr(' over {0} {1}', U.area(pond.r.area), U.areaUnit)}</td></tr>
                  <tr><th>{tr('Floor / bank top')}</th><td>{tr('{0} / {1} (water to {2})', U.elev(pond.r.floor), U.elev(pond.r.crest), U.elev(pond.r.level))}</td></tr>
                  <tr><th>{tr('Earthwork')}</th><td>{tr('{0} {1} dug, {2} {3} in a {4} bank (spoil ÷ {5} for packing)', U.vol(pond.r.dug), U.volUnit, U.vol(pond.r.bank), U.volUnit, U.dist(pond.r.perimeter), ratio.toFixed(2))}</td></tr>
                </tbody></table>
              )}
              
                          {pondLine.length > 0 && <button className="danger-out" onClick={() => setPondLine([])}>{pondType === 'ring' ? tr('Clear reservoir') : tr('Clear dam')}</button>}
                        </div>
                      )}

                      {fieldTab === 'tile' && (
                        <div className="tabbody">
                          <div className="seg4">
                            {([['parallel', tr('Parallel')], ['herringbone', tr('Herringbone')], ['targeted', tr('Targeted')], ['custom', tr('Custom')]] as const).map(([t, label]) => <button key={t} className={tilePattern === t ? 'on' : ''} onClick={() => { setTilePattern(t); if (t !== 'custom') { setTileEditing(false); setMode('none'); } }}>{label}</button>)}
                          </div>
                          <button className={tileEditing ? 'on-out' : ''} onClick={() => { if (tileEditing) { setTileEditing(false); setMode('none'); } else { setTilePattern('custom'); setTileEditing(true); setMode('none'); } }}>✎ {tileEditing ? tr('Done editing') : tr('Edit this layout')}</button>
                          <div className="row-sb"><span className="small">{tr('Soil')}</span>
                            <select className="grow" value={tileSoil} onChange={(e) => { setTileSoil(e.target.value); setTileSpacing((SOIL_SPACING_FT[e.target.value] ?? 90) * 0.3048); }}>
                              {Object.keys(SOIL_SPACING_FT).map((k) => <option key={k} value={k}>{tr(k)}</option>)}
                            </select></div>
                          <div className="row-sb small"><span>{tr('Spacing')}</span><span className="mono">{U.dist(tileSpacing)} · {tr(spacingQuality(tileSpacing / 0.3048, tileSoil))}</span></div>
                          <input className="full" type="range" min={20 * 0.3048} max={200 * 0.3048} step={5 * 0.3048} value={tileSpacing} onChange={(e) => setTileSpacing(+e.target.value)} />
                          {(tilePattern === 'targeted' || tilePattern === 'custom') && <>
                            <div className="row-sb small"><span>{tr('Coverage')}</span><span className="mono">{tileCover < 0.25 ? tr('Main draws') : tileCover < 0.5 ? tr('More draws') : tileCover < 0.8 ? tr('Most draws') : tr('Every draw')}</span></div>
                            <input className="full" type="range" min={0} max={1} step={0.02} value={tileCover} onChange={(e) => setTileCover(+e.target.value)} aria-label={tr('Coverage: how many draws get tile')} />
                          </>}
                          {tile && tileMoney ? (
                            <>
                              <div className="big-line"><b className="mono">{longDist(tileTotalLen, U)}</b>{trx(' of tile {0} {1}', <b className="mono">{tile.lines}</b>, tilePattern === 'parallel' || tilePattern === 'herringbone' ? tr('laterals') : tr('lines'))}</div>
                              <div className="big-line sm"><b className="mono">{money(tileMoney.total)}</b> · {currency}{fmt(tileMoney.total / Math.max(1e-9, U.sys === 'us' ? area / 4046.8564 : area / 1e4))}/{U.areaUnit} <button className="info" title={tr('Pipe at the example prices per size, plus {0}{1}/ft to install. Change them under More options.', currency, tileInstall.toFixed(2))}>i</button></div>
                              <div className="sizes">{tileSizes.map(([sz, m]) => <span key={sz}><i style={{ background: TILE_COLOURS[sz] ?? '#fff' }} />{sz}" {longDist(m, U)}</span>)}</div>
                              {tile.deepShare > 0.005 && <div className="warn-row"><i />{tr('{0}% deeper than {1}', Math.round(tile.deepShare * 100), U.sys === 'us' ? '6.5 ft' : '2 m')}</div>}
                              {tile.loose > 0 && <div className="warn-row"><i />{tr('Mains that touch no outlet or other main: {0}', tile.loose)}</div>}
                              {drying && (
                                <div className="rain-box">
                                  <div className="row-sb">
                                    <button className="play" aria-label={rainPlay ? tr('Pause') : tr('Play')} onClick={() => { if (rainHour >= rainMax) setRainHour(0); setRainPlay(!rainPlay); }}>{rainPlay ? '❚❚' : '▶'}</button>
                                    <div className="grow">
                                      <div className="row-sb small"><span>{tr('After a big rain')}</span><span className="mono">{hrs(rainHour)}</span></div>
                                      <input className="full" type="range" min={0} max={rainMax} step={1} value={rainHour} onChange={(e) => { setRainPlay(false); setRainHour(+e.target.value); }} aria-label={tr('Hours after the rain')} />
                                    </div>
                                  </div>
                                  <div className="seg2 wide"><button className={rainTile ? 'on' : ''} onClick={() => setRainTile(true)}>{tr('With tile')}</button><button className={!rainTile ? 'on' : ''} onClick={() => setRainTile(false)}>{tr('Without')}</button></div>
                                  <p className="small">{trx('Tiled ground dries in {0} · {1} with no tile · tile covers {2}% ', <b>{hrs(drying.tiledHours)}</b>, <b>{hrs(drying.noTileHours)}</b>, Math.round(drying.cover * 100))}<button className="info" title={tr('Time for the water table to drop a foot below the surface. {0} gives up about {1}% of its volume as it drains; with no tile only evaporation and seepage take it (about 1/8 in a day), with tile the pipe also takes your drainage coefficient, out to half the spacing either side.', tr(tileSoil), Math.round((DRAINABLE[tileSoil] ?? 0.07) * 100))}>i</button></p>
                                </div>
                              )}
                            </>
                          ) : <p className="small muted">{tilePattern === 'custom' ? tr('Press Edit this layout and draw a main, or pick Targeted.') : tr('No draw here drains enough of the field for tile. Move Coverage right.')}</p>}
                          {payPanel}
                          <button className="more" onClick={() => setTileMore(!tileMore)}>{tileMore ? '▾' : '▸'}{tr(' More options')}</button>
                          {tileMore && (
                            <div className="stack-v">
                              <label>{tr('Depth ')}<input type="number" min={1} step={0.5} value={+ft(tileDepth).toFixed(1)} onChange={(e) => setTileDepth(fromU(Math.max(0.3, +e.target.value || 3)))} /> {unitLbl}</label>
                              <label>{tr('Min grade ')}<input type="number" min={0.05} step={0.05} value={tileGrade} onChange={(e) => setTileGrade(Math.max(0.02, +e.target.value || 0.1))} /> %</label>
                              <label>{tr('Drainage coefficient ')}<select value={tileDc} onChange={(e) => setTileDc(+e.target.value)}>{[[6.4, tr('1/4 in/day')], [9.5, tr('3/8 in/day')], [12.7, tr('1/2 in/day')], [19, tr('3/4 in/day')], [25.4, tr('1 in/day')]].map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
                              <label>{tr('Laterals ')}<select value={tileLat} onChange={(e) => setTileLat(+e.target.value)}>{[3, 4, 5, 6].map((v) => <option key={v} value={v}>{v}"</option>)}</select></label>
                              <label>{tr('Install {0}', currency)}<input type="number" min={0} step={0.1} value={tileInstall} onChange={(e) => setTileInstall(Math.max(0, +e.target.value))} />/ft</label>
                              {tile && <p className="small muted">{tr('Outlet flow {0}, invert {1} below ground.', U.sys === 'us' ? tr('{0} cfs', (tile.peakFlow * 35.3147).toFixed(2)) : `${(tile.peakFlow * 1000).toFixed(1)} L/s`, U.depth(Math.max(0, sample(g, tile.outlet[0], tile.outlet[1]) - tile.outletInvert)))}</p>}
                            </div>
                          )}
                          <div className="row2">
                            <button className="blue" onClick={() => setTab('3d')}>⬡ {tr('View in 3D')}</button>
                            <button disabled={!tile} onClick={() => tile && save(`${fileBase}-tile.geojson`, tileGeoJson(tile, toLonLat), 'application/geo+json')}>{tr('Export tile')}</button>
                          </div>
                          <p className="small muted">{tr('An idea to talk over with a drainage contractor, not a design to install from. Soil and spacing are general rules of thumb.')}</p>
                        </div>
                      )}
                      <button className="danger-out" onClick={() => { setBoundary([]); setSectionLines([]); setMode('none'); setSurvey([]); setSurveyCmp(null); setMsg(''); }}>{tr('Clear area')}</button>
                    </div>
                  )}
                </section>
              )}

              {quality && sec('quality', tr('Data quality'), (
                <div className="dq-body">
                  <ul className="dq-list">
                    {quality.items.map((it) => (
                      <li key={it.label} className={it.level}>
                        <i aria-hidden="true" />
                        <div><span className="small muted">{it.label}</span><b className="small">{it.value}</b>{it.note && <em className="small">{it.note}</em>}</div>
                      </li>
                    ))}
                  </ul>
                  {!band && bandBusy && <p className="small muted">{tr('Working out the yardage error…')}</p>}
                  <p className="small">{quality.advice}</p>
                </div>
              ), <b className={`dq-badge ${quality.rating.toLowerCase()}`}>{tr(quality.rating)}</b>)}

              {sec('layers', tr('Layers'), (
                <div className="checks">
                  <label><input type="checkbox" checked={blend} onChange={(e) => setBlend(e.target.checked)} />{tr(' Blend into imagery')}</label>
                  <label><input type="checkbox" checked={satellite} onChange={(e) => setSatellite(e.target.checked)} />{tr(' Satellite imagery')}</label>
                  <label><input type="checkbox" checked={lidarLayerOn} onChange={(e) => { setLidarLayerOn(e.target.checked); if (e.target.checked && lidarOp === 0) setLidarOp(0.7); }} />{tr(' Lidar layer')}</label>
                  <label><input type="checkbox" checked={counties} onChange={(e) => setCounties(e.target.checked)} />{tr(' County lines')}</label>
                  <label><input type="checkbox" checked={roads} onChange={(e) => setRoads(e.target.checked)} />{tr(' Roads & labels')}</label>
                </div>
              ))}
              <div className="csx-foot">
                <button className="link-plain" onClick={() => setHelp(!help)}>{tr('Help & data sources ')}<span className="info">i</span></button>
                <button className="ver" aria-expanded={news} onClick={() => setNews(!news)}>{tr('v5.1 · What\'s new')}</button>
              </div>
              {news && (
                <ul className="small muted help news">
                  <li><b>{tr('Big fields load.')}</b>{tr(' Lidar comes down in pieces with progress and retries; if it fails you are told why and can try again.')}</li>
                  <li><b>{tr('Elevation profile.')}</b>{tr(' Distance, fall, grade per leg and a design line along the bottom of the map.')}</li>
                  <li><b>{tr('Drainage.')}</b>{tr(' Outlets with acres drained, standing water, animated flow and a drainage export.')}</li>
                  <li><b>{tr('Tile.')}</b>{tr(' Targeted network to one outlet, hand edits, sizes, cost and a drying-after-rain playback.')}</li>
                  <li><b>3D.</b>{tr(' Imagery on the ground, soil sides, sensible height stretch and video recording.')}</li>
                </ul>
              )}
              {help && <p className="small muted help">{tr('Elevation: USGS 3DEP lidar (US), NRCan HRDEM (Canada), AWS Terrain Tiles elsewhere. Imagery: Esri World Imagery. County lines: US Census TIGERweb. Search: OpenStreetMap Nominatim. Soil: ISRIC SoilGrids. Planning estimates only; check with a survey before moving dirt. Click the map to pin a height, right-click to clear pins.')}</p>}
              {msg && <div className="note-msg" role="status">{msg} <button className="link" onClick={() => setMsg('')}>{tr('OK')}</button></div>}
            </div>
          </aside>

          {farmOpen && (
            <FarmView rows={farmRows} U={U} current={projects.some((q) => q.name === projectName) ? projectName : ''} hover={farmHover} onHover={setFarmHover}
              onZoom={zoomFarm} onFitAll={fitFarm} onClose={() => setFarmOpen(false)}
              onOpen={(n) => { const pr = projects.find((q) => q.name === n); if (pr) openProject(pr); }}
              onDelete={(n) => setProjects(deleteProject(n))}
              onCsv={() => save('farm-fields.csv', farmCsv(farmRows, U), 'text/csv')}
              onSave={closed ? saveCurrent : null} defaultName={projectName || tr('Field {0}', projects.length + 1)} />
          )}
          {harvestOpen && (
            <HarvestPlanner h={harvest} U={U} online={online} hover={farmHover} onHover={setFarmHover} onZoom={zoomFarm} onFitAll={fitFarm} onClose={() => setHarvestOpen(false)}
              onCsv={() => harvest.route && save('harvest-plan.csv', routeCsv(harvest.route, farmRows), 'text/csv')}
              mapCentre={() => { const c = mapRef.current?.getCenter(); return c ? [c.lng, c.lat] : null; }}
              onSave={closed ? saveCurrent : null} defaultName={projectName || tr('Field {0}', projects.length + 1)} />
          )}
          {fieldOk && legendOpen && !districtShown && <LegendCard cropWeak={cr.view === 'weak' && !!cr.cls} layer={layer} rendering={rendering} lo={lo} hi={hi} cfRange={cfRange} U={U} design={design} progress={progOnMap ? prog.result!.stats : null} ratio={ratio} fall={fallNow} interval={interval} sheds={sheds?.count ?? 0} onClose={() => setLegendOpen(false)} custom={designKind === 'optimised' && optRes?.r ? tr('optimised, least fall {0}%', optRes.r.flattestPct.toFixed(2)) : multiBest && design ? tr('{0} sections, each its own plane', design.n) : undefined} />}
          {fieldOk && !legendOpen && <button className="legend-open" onClick={() => setLegendOpen(true)}>{tr('Legend ‹')}</button>}
          {!fieldOk && lidarOp > 0 && lidarLayerOn && <LegendCard layer="elevation" rendering={rendering} lo={lo} hi={hi} cfRange={cfRange} U={U} design={null} ratio={ratio} fall={fallNow} interval={interval} sheds={0} onClose={() => setLidarOp(0)} />}

          {closed && (
            <div className="op-pill">
              <span>{layer === 'cutfill' ? tr('Cut / fill') : tr('Elevation')}</span>
              <input type="range" min={0} max={1} step={0.02} value={fieldOp} onChange={(e) => setFieldOp(+e.target.value)} />
              <b className="mono">{Math.round(fieldOp * 100)}%</b>
            </div>
          )}
          {lp.on && <LevelPad lp={lp} boundary={closed ? boundary : NO_PTS} zone={ds.zone} U={U} defaultName={projectName.trim() || ''}
            gps={gps && lp.job ? (() => { const av = averageFix(fixes.current); const [x, y] = av && lp.job.zone === ds.zone ? [av.x, av.y] : lonLatToUtm(gps.lon, gps.lat, lp.job.zone); return { x, y, acc: av?.acc ?? gps.acc }; })() : null} gpsNote={gpsErr}
            onOpenJob={openLevelJob} onSurface={buildLevelGround} onClose={() => lp.setOn(false)}
            onCsv={() => lp.job && save(`${lp.job.name.replace(/[^\w-]+/g, '-') || 'level-survey'}.csv`, levelCsv(lp.job, lp.pts, (x, y) => utmToLonLat(x, y, lp.job!.zone) as [number, number]), 'text/csv')} />}
          {stakeOn && (() => {
            let body: React.ReactNode;
            if (!gps) body = <div className="so-msg">{gpsErr || tr('Waiting for a GPS fix…')}</div>;
            else {
              const raw = lonLatToUtm(gps.lon, gps.lat, ds.zone);
              const av = smooth ? averageFix(fixes.current) : null;
              const [x, y] = av ? [av.x, av.y] : raw;
              const acc = av ? av.acc : gps.acc;
              const lidarZ = sample(g, x, y);
              const rf = rcvLive ? rcvFix! : null;
              const rtk = !!rf && (rf.kind === 'rtk-fixed' || rf.kind === 'rtk-float');
              const rcvZ = rf && Number.isFinite(rf.alt) ? receiverGround(rf, antennaH) : NaN;
              const useRcvZ = rtk && htShift != null && Number.isFinite(rcvZ);
              const ground = useRcvZ && !Number.isNaN(lidarZ) ? rcvZ + htShift! : lidarZ;
              const des = design ? sample({ ...g, z: design.surface }, x, y) : NaN;
              const inField = closed && pointInPolygon(x, y, boundary);
              const d = ground - des;
              const tgt = stakeInfo ? findStake(stakeInfo.stakes, x, y, target || undefined) : null;
              const record = () => {
                const [lon, lat] = utmToLonLat(x, y, ds.zone);
                const near = stakeInfo ? findStake(stakeInfo.stakes, x, y) : null;
                // receiver: its own ground height under the pole (antenna removed, not lidar-matched; the progress check finds its own datum shift)
                const hz = rf && Number.isFinite(rcvZ) ? { z: rcvZ, acc: rf.vacc } : averageHeight(heights.current);
                setShots((l) => [...l, {
                  n: l.length + 1, t: Date.now(), lat, lon, x, y, acc, ground, design: des, stake: near && near.dist < stakeSpacing / 2 ? near.stake.id : undefined,
                  z: hz?.z, zAcc: hz?.acc,
                  fix: rf ? rf.kind : 'phone', rcvGround: rf && Number.isFinite(rcvZ) ? rcvZ + (htShift ?? 0) : undefined, antenna: rf ? antennaH : undefined, lidar: lidarZ,
                }]);
              };
              const matchHere = () => {
                setHtMatch((l) => [...l, lidarZ - rcvZ]);
                setMsg(htMatch.length ? tr('Height matched at {0} spots. Cut/fill now uses the receiver\'s heights.', htMatch.length + 1) : tr('Receiver heights matched to the lidar here. Cut/fill now uses the receiver. Match a few more spots across the field to average out lidar error.'));
              };
              const spread = htMatch.length > 1 ? Math.max(...htMatch) - Math.min(...htMatch) : 0;
              body = <>
                {!inField || Number.isNaN(ground)
                  ? <div className="so-msg">{tr('You are outside the field{0}', centre ? tr(' · {0} from its centre', U.dist(Math.hypot(x - centre[0], y - centre[1]))) : '')}</div>
                  : <>
                      {Number.isNaN(des) ? <div className="so-big">{U.elev(ground)}</div>
                        : Math.abs(d) < 0.015 ? <div className="so-big ongrade">{tr('ON GRADE')}</div>
                        : <div className={`so-big ${d >= 0 ? 'cut' : 'fill'}`}>{d >= 0 ? tr('CUT') : tr('FILL')} {U.depth(Math.abs(d))}</div>}
                      <div className="so-row"><span>{useRcvZ ? tr('Ground (receiver)') : tr('Ground')} <b>{U.elev(ground)}</b></span>{!Number.isNaN(des) && <span>{trx('Design {0}', <b>{U.elev(des)}</b>)}</span>}</div>
                      {rtk && Number.isFinite(rcvZ) && (
                        <div className="so-ht">
                          {useRcvZ
                            ? <span>{tr('Heights from receiver, matched at {0} spot{1}{2} · lidar here {3}', htMatch.length, htMatch.length > 1 ? 's' : '', htMatch.length > 1 ? tr(' (spread {0})', accText(spread, U)) : '', U.elev(lidarZ))}</span>
                            : <span>{tr('Cut/fill uses lidar (±10 cm or so). Match the receiver to it on flat, untouched ground to grade from the receiver.')}</span>}
                          <span className="row">
                            <button disabled={rf!.kind !== 'rtk-fixed'} title={rf!.kind !== 'rtk-fixed' ? tr('Wait for RTK fixed') : tr('Use this spot to tie receiver heights to the lidar')} onClick={matchHere}>{useRcvZ ? tr('Match here too') : tr('Match heights here')}</button>
                            {useRcvZ && <button className="link" onClick={() => setHtMatch([])}>{tr('Use lidar')}</button>}
                          </span>
                        </div>
                      )}
                    </>}
                {tgt && (
                  <div className="so-nav">
                    <span className="so-arrow" style={{ transform: `rotate(${tgt.bearing}deg)` }} aria-hidden>↑</span>
                    <span>{tgt.dist < Math.max(1, acc) ? <b>{tr('At stake {0}', tgt.stake.id)}</b> : <>{trx('Stake {0} {1} {2}', <b>{tgt.stake.id}</b>, U.dist(tgt.dist), tr(compass(tgt.bearing)))}</>}
                      <small> · {tgt.stake.cut >= 0 ? tr('cut') : tr('fill')} {U.depth(Math.abs(tgt.stake.cut))}</small></span>
                    <select value={target} onChange={(e) => setTarget(e.target.value)} aria-label={tr('Stake to walk to')}>
                      <option value="">{tr('Auto')}</option>
                      {stakeInfo!.stakes.map((s) => <option key={s.id} value={s.id}>{s.id}</option>)}
                    </select>
                  </div>
                )}
                <div className="so-btns">
                  <button className="primary" onClick={record}>{tr('Record point')}</button>
                  <button disabled={!shots.length} onClick={() => save(`${fileBase}-field-points.csv`, shotsCsv(shots, ds.epsg), 'text/csv')}>{tr('Save {0} CSV', shots.length || '')}</button>
                </div>
              </>;
            }
            return (
              <div className="stakeout field-mode" role="status" aria-live="polite">
                {job && (
                  <div className="so-job">
                    <span>{trx('Job {0}{1}{2}', <b>{job.name}</b>, job.savedAt ? tr(' · shared {0}', dateText(new Date(job.savedAt), { day: 'numeric', month: 'short', year: 'numeric' })) : '', pinned?.planes.length ? tr(' · designer\'s grades') : '')}</span>
                    {drift > 0.05 && <small className="warn-text">{tr('This phone\'s ground heights give {0} {1} of cut; the designer had {2} ({3}% apart{4}). Check a few stakes before you trust it.', U.vol(design!.work.cut), U.volUnit, U.vol(job.check!.cut), Math.round(drift * 100), job.check!.source !== ds.source ? tr(', {0} there, {1} here', tr(SOURCE_NAME[job.check!.source] ?? job.check!.source), tr(SOURCE_NAME[ds.source])) : '')}</small>}
                  </div>
                )}
                {body}
                <div className="so-foot">
                  <span>{gps ? <>
                    {rcvLive && rcvFix ? <b className={`fixq fix-${rcvFix.kind}`}>{tr(FIX_LABEL[rcvFix.kind])}</b> : <b className={`fixq ${gps.acc <= 0.1 ? 'fix-rtk-fixed' : 'fix-phone'}`}>{rcvName ? tr('Phone GPS (receiver silent)') : gps.acc <= 0.1 ? tr('External GPS') : tr('Phone GPS')}</b>}
                    {` ±${accText(rcvLive && rcvFix ? rcvFix.acc : gps.acc, U)}`}
                    {rcvLive && rcvFix ? tr(' · {0} sats{1}', rcvFix.sats, Number.isFinite(rcvFix.age) ? tr(' · corr {0} s', rcvFix.age.toFixed(0)) : '') : ''}
                    {smooth && fixes.current.length > 1 ? tr(' · averaged') : ''}
                    {!rcvLive && gps.acc > 5 ? tr(' · find spots, not set grade') : ''}
                    {rcvLive && rcvFix && rcvFix.kind === 'rtk-float' ? tr(' · float: not grade-ready yet') : ''}
                    {rcvLive && rcvFix && rcvFix.kind !== 'rtk-fixed' && rcvFix.kind !== 'rtk-float' ? tr(' · no RTK corrections') : ''}
                    {!rcvLive ? (heights.current.length ? tr(' · height ±{0}', accText(averageHeight(heights.current)?.acc ?? NaN, U)) : tr(' · no height')) : ''}
                  </> : ''}</span>
                  <span className="row">
                    <label>{trx('{0} Average', <input type="checkbox" checked={smooth} onChange={(e) => setSmooth(e.target.checked)} />)}</label>
                    <label>{trx('{0} Follow', <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />)}</label>
                    <button className="link" onClick={() => setRcvOpen((v) => !v)} aria-expanded={rcvOpen}>{rcvName ? tr('Receiver ▾') : tr('RTK receiver ▸')}</button>
                    <button className="link" onClick={() => setStakeOn(false)}>{tr('Stop')}</button>
                  </span>
                </div>
                {rcvOpen && (() => {
                  const sup = receiverSupport();
                  const toM = (v: number) => (U.sys === 'us' ? v * 0.3048 : v);
                  const fromM = (m: number) => (U.sys === 'us' ? m / 0.3048 : m);
                  return (
                    <div className="rcv-panel">
                      {rcvName ? (
                        <div className="row-sb">
                          <span><b>{rcvName}</b>{rcvFix ? <> · {tr(FIX_LABEL[rcvFix.kind])}{rcvFix.kind !== 'none' && tr(' ±{0} · {1} sats{2}', accText(rcvFix.acc, U), rcvFix.sats, rcvFix.fromGst ? '' : tr(' (est.)'))}</> : tr(' · no data yet')}</span>
                          <button onClick={unlinkReceiver}>{tr('Disconnect')}</button>
                        </div>
                      ) : (
                        <>
                          <div className="row2">
                            <button className="primary" disabled={rcvBusy || !sup.serial} onClick={() => linkReceiver('serial')} title={tr('Emlid Reach and most receivers: pair it in the phone\'s Bluetooth settings first. Also USB on a laptop.')}>{tr('Bluetooth / USB')}</button>
                            <button disabled={rcvBusy || !sup.ble} onClick={() => linkReceiver('ble')} title={tr('Receivers with a Bluetooth LE serial bridge (e.g. ArduSimple BT/BLE)')}>{tr('Bluetooth LE')}</button>
                          </div>
                          {!sup.serial && !sup.ble && <p className="small warn-text">{tr('This browser can\'t talk to a receiver directly (Safari and iPhone can\'t). Use Chrome on Android or a laptop, or let the receiver\'s app feed the phone\'s location (Android mock location); it then shows here as External GPS.')}</p>}
                          <label className="small">{tr('USB baud')}{' '}<select value={baud} onChange={(e) => setBaud(+e.target.value)}>{[9600, 38400, 57600, 115200, 230400, 460800].map((b) => <option key={b} value={b}>{b}</option>)}</select></label>
                        </>
                      )}
                      <label className="small">{trx('Antenna height (ground to antenna phase centre) {0} {1}', <input type="number" step={U.sys === 'us' ? 0.01 : 0.001} min={0} max={10} value={+fromM(antennaH).toFixed(3)} onChange={(e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v) && v >= 0) setAntennaH(toM(v)); }} />, U.sys === 'us' ? 'ft' : 'm')}</label>
                      {rcvErr && <p className="small warn-text">{rcvErr}</p>}
                      <p className="small muted">{tr('The receiver needs its own RTK corrections (base station, NTRIP in its app, or LoRa). Set it to send NMEA GGA (and GST for real accuracy figures) at 1–10 Hz. If it drops, field mode goes back to phone GPS.')}</p>
                    </div>
                  );
                })()}
              </div>
            );
          })()}
          {share && (
            <div className="share-dlg" role="dialog" aria-modal="true" aria-label={tr('Share job link')} onClick={(e) => { if (e.target === e.currentTarget) setShare(null); }}>
              <div className="share-box">
                <div className="row-sb"><b>{tr('Share {0}', share.name)}</b><button className="icon" aria-label={tr('Close')} onClick={() => setShare(null)}>✕</button></div>
                <p className="small muted">{tr('The operator opens this on their phone and lands in field mode on this design: the outline, sections, grades and stake grid. Ground heights download on the phone, so it needs signal the first time.')}</p>
                {share.qr ? (
                  <svg className="share-qr" viewBox={`-4 -4 ${share.qr.length + 8} ${share.qr.length + 8}`} role="img" aria-label={tr('QR code of the job link')} shapeRendering="crispEdges">
                    <rect x={-4} y={-4} width={share.qr.length + 8} height={share.qr.length + 8} fill="#fff" />
                    <path d={qrPath(share.qr)} fill="#000" />
                  </svg>
                ) : <p className="small warn-text">{tr('This field\'s outline is too detailed for a QR code ({0} characters). Send the link instead.', share.url.length.toLocaleString())}</p>}
                <input className="share-url" readOnly value={share.url} aria-label={tr('Job link')} onFocus={(e) => e.currentTarget.select()} />
                <div className="row2">
                  <button className="primary" onClick={() => navigator.clipboard?.writeText(share.url).then(() => setMsg(tr('Job link copied.')), () => setMsg(tr('This browser blocked copying. Select the link and copy it by hand.')))}>{tr('Copy link')}</button>
                  {typeof navigator.share === 'function' && <button onClick={() => navigator.share({ title: tr('TerraGrade job: {0}', share.name), url: share.url }).catch(() => {})}>{tr('Send…')}</button>}
                </div>
                <p className="small muted">{tr('The job sits after the # in the link, which browsers do not send to any server. Anyone with the link can open the field, so send it only to your crew.')}</p>
              </div>
            </div>
          )}
          <div className="br-stack">
            {fieldOk && design && !stakeOn && !lp.on && <button className="primary field-go" onClick={() => { if (isPhone()) setCollapsed(true); setStakeOn(true); }}>{tr('📍 Field mode')}</button>}
            {!online && <div className="flown warn-pill" title={offline.length ? tr('Saved fields open from the Projects panel. New fields and live lidar need signal.') : tr('No fields are saved for offline use. Save one from the Projects panel when you have signal.')}>{tr('Offline{0}', offline.length ? tr(' · {0} saved field{1}', offline.length, offline.length > 1 ? 's' : '') : '')}</div>}
            <div className="unit-tog"><button className={unitSys === 'us' ? 'on' : ''} onClick={() => setUnitSys('us')}>{tr('Imperial')}</button><button className={unitSys === 'metric' ? 'on' : ''} onClick={() => setUnitSys('metric')}>{tr('Metric')}</button></div>
            {fieldOk && !busy && flownText && <div className="flown">{trx('Lidar flown {0} · {1}', <b>{flownText}</b>, ds.lidar?.quality)}</div>}
            {warn && warn.level !== 'ok' && <div className="flown warn-pill" title={warn.message}>{Number.isFinite(warn.years) ? tr('{0} years old', warn.years.toFixed(1)) : ds.source === 'global' ? tr('Not lidar') : tr('Date unknown')}</div>}
          </div>

          {(mode === 'profile' || profileLine.length > 0) && (
            <div className="profile-strip">
              <div className="prof-bar">
                {prof && profStats ? (
                  <span className="prof-stats">
                    <span><i>{tr('Length')}</i> {longDist(profStats.length, U)}</span>
                    <span><i>{tr('Start')}</i> {U.elev(profStats.start)}</span>
                    <span><i>{tr('End')}</i> {U.elev(profStats.end)}</span>
                    <span><i>{tr('Fall')}</i> {U.depth(Math.abs(profStats.start - profStats.end)).replace(/ (ft|cm)$/, '')} {U.depthUnit} ({profStats.grade >= 0 ? '+' : ''}{profStats.grade.toFixed(3)}%)</span>
                    <span><i>{tr('Low / high')}</i> {U.elev(profStats.min).replace(/ (ft|m)$/, '')} / {U.elev(profStats.max)}</span>
                    <span className="muted">{prof.fromTiles ? tr('from loaded map tiles (zoom in for finer detail)') : tr('from the field\'s elevation ({0} m)', g.cell)}</span>
                  </span>
                ) : (
                  <span className="small muted">{profileLine.length >= 2 ? (profLoading ? tr('Reading lidar along the line…') : tr('No lidar along this line here (outside 3DEP coverage, or the server did not answer).')) : mode === 'profile' ? tr('Tap to place point {0} · double-click to finish', profileLine.length + 1) : ''}</span>
                )}
                <span className="row">
                  <button disabled={profileLine.length < 2} onClick={() => { addingProfile.current = true; setMode('profile'); }}>{tr('Add points')}</button>
                  <button disabled={!prof || !profStats} onClick={() => prof && save(`${fileBase}-profile.csv`, ['distance_m,easting_m,northing_m,ground_m,design_m,cut_fill_m', ...prof.map((q) => [q.d.toFixed(2), q.x.toFixed(2), q.y.toFixed(2), Number.isNaN(q.ground) ? '' : q.ground.toFixed(3), Number.isNaN(q.design) ? '' : q.design.toFixed(3), Number.isNaN(q.design) || Number.isNaN(q.ground) ? '' : (q.ground - q.design).toFixed(3)].join(','))].join('\n'), 'text/csv')}>{tr('Save CSV')}</button>
                  <button onClick={() => { setProfileLine([]); setProfHover(null); setMode('none'); }}>{tr('Close')}</button>
                </span>
              </div>
              {prof && profStats && <ProfileChart p={prof} U={U} verts={profVerts} grades={legGrades(prof, profVerts)} onHover={(q) => setProfHover(q ? [q.x, q.y] : null)} />}
            </div>
          )}
        </div>
      )}
      {tab === '3d' && <div className="stage"><View3D g={g} zone={ds.zone} fileBase={fileBase} mask={mask} design={design?.surface ?? null} cutfill={cutfill} units={U} onBack={() => setTab('map')} start={fieldTab === 'cutfill' && design ? 'design' : 'existing'} /></div>}
    </div>
  );
}

function LegendCard({ layer, rendering, lo, hi, cfRange, U, design, ratio, fall, interval, sheds, onClose, custom, progress, cropWeak }: {
  layer: Layer; rendering: Rendering; lo: number; hi: number; cfRange: number; U: ReturnType<typeof makeUnits>; progress?: { remCut: number; remFill: number } | null;
  design: { work: { cut: number; fill: number } } | null; ratio: number; fall: { pct: number; hdg: number }; interval: number; sheds: number; onClose: () => void; custom?: string; cropWeak?: boolean;
}) {
  const f = (m: number) => (U.sys === 'us' ? (m / 0.3048).toFixed(1) : m.toFixed(2));
  const unit = U.sys === 'us' ? 'ft' : 'm';
  let body: React.ReactNode;
  if (layer === 'cutfill' && progress) {
    body = (<>
      <b className="mono">{tr('Left: cut {0} · fill {1} {2}', U.vol(progress.remCut), U.vol(progress.remFill), U.volUnit)}</b>
      <div className="ramp-bar cf" />
      <div className="row-sb mono small"><span>{tr('Fill {0} {1}', f(cfRange), unit)}</span><span>0</span><span>{tr('Cut {0} {1}', f(cfRange), unit)}</span></div>
      <div className="small lg-keys"><i className="dot" style={{ background: STATUS_COLOR.ongrade }} />{trx(' on grade {0} cut left {1} fill left {2} past grade', <i className="dot" style={{ background: STATUS_COLOR.cut }} />, <i className="dot" style={{ background: STATUS_COLOR.fill }} />, <i className="dot" style={{ background: STATUS_COLOR.overcut }} />)}</div>
      <div className="small">{tr('Gray: not near a measured point')}</div>
    </>);
  } else if (layer === 'cutfill' && design) {
    body = (<>
      <b className="mono">{tr('Cut {0} · Fill {1} {2}', U.vol(design.work.cut), U.vol(design.work.fill), U.volUnit)}</b>
      <div className="ramp-bar cf" />
      <div className="row-sb mono small"><span>{tr('Fill {0} {1}', f(cfRange), unit)}</span><span>0</span><span>{tr('Cut {0} {1}', f(cfRange), unit)}</span></div>
      <div className="small">{tr('{0} · ratio {1}', custom ?? tr('{0}% toward {1}°', fall.pct.toFixed(3), fall.hdg.toFixed(1)), ratio.toFixed(2))}</div>
      <div className="small">{trx('Contours {0}: {1} existing {2} design', U.sys === 'us' ? `${(interval / 0.3048).toFixed(2)} ft` : `${Math.round(interval * 100)} cm`, <i className="ln w" />, <i className="ln o" />)}</div>
    </>);
  } else if (layer === 'flood') {
    body = (<><b className="mono">{tr('Flood map')}</b><div className="small lg-keys"><i className="fsq" style={{ background: 'rgb(40,120,235)' }} /> {tr('flood (darker = deeper)')}</div><div className="small lg-keys"><i className="fsq" style={{ background: 'rgb(16,44,120)' }} /> {tr('river or pond')} <i className="fsq" style={{ background: 'rgb(245,165,40)' }} /> {tr('would flood')} <i className="fsq" style={{ background: 'rgb(214,216,220)' }} /> {tr('cloud')}</div></>);
  } else if (layer === 'crop') {
    body = cropWeak ? (<><b className="mono">{tr('Crop, next to the best part')}</b><div className="small lg-keys"><i className="fsq" style={{ background: 'rgb(8,110,62)' }} />{trx(' good {0} weak {1} very weak {2} hidden', <i className="fsq" style={{ background: 'rgb(245,165,40)' }} />, <i className="fsq" style={{ background: 'rgb(208,59,59)' }} />, <i className="fsq" style={{ background: 'rgb(200,202,206)' }} />)}</div></>)
      : (<><b className="mono">{tr('Greenness (NDVI)')}</b><div className="ramp-bar green" /><div className="row-sb mono small"><span>{tr('0.1 bare')}</span><span>{tr('0.85 dense')}</span></div></>);
  } else if (layer === 'topsoil') {
    const sq = (c: number) => <i className="fsq" style={{ background: `rgb(${TOPSOIL_COLOR[c].join(',')})` }} />;
    body = (<><b className="mono">{tr('Topsoil cut off')}</b><div className="small lg-keys">{sq(4)}{trx(' all {0} half or more {1} a little {2} none', sq(3), sq(2), sq(1))}</div></>);
  } else if (layer === 'run') {
    body = (<><b className="mono">{tr('Water run test')}</b><div className="small lg-keys"><i className="fsq" style={{ background: 'rgb(40,120,235)' }} /> {tr('watered')} <i className="fsq" style={{ background: 'rgb(226,220,206)' }} /> {tr('water still to come')}</div><div className="small lg-keys"><i className="fsq" style={{ background: 'rgb(235,130,45)' }} /> {tr('stays dry')}</div></>);
  } else if (layer === 'watershed') {
    body = (<><b className="mono">{tr('Watersheds')}</b><div className="small">{tr('{0} areas, each coloured by the outlet it drains to', sheds)}</div></>);
  } else if (layer === 'ponding') {
    body = (<><b className="mono">{tr('Elevation, {0}', unit)}</b><div className="ramp-bar" /><div className="row-sb mono small"><span>{f(lo)}</span><span>{f(hi)}</span></div><div className="small lg-keys"><i className="ln w" />{trx(' drainage {0} standing water {1} outlet', <i className="sq-w" />, <i className="sq-o" />)}</div></>);
  } else if (rendering === 'slope') {
    body = (<><b className="mono">{tr('Slope, %')}</b><div className="ramp-bar" /><div className="row-sb mono small"><span>0</span><span>6+</span></div></>);
  } else if (rendering === 'relief') {
    body = (<><b className="mono">{tr('Shaded relief')}</b><div className="ramp-bar gray" /></>);
  } else {
    body = (<><b className="mono">{tr('Elevation, {0}', unit)}</b><div className="ramp-bar" /><div className="row-sb mono small"><span>{f(lo)}</span><span>{f(hi)}</span></div></>);
  }
  return <div className="legend-card"><button className="icon lc-x" aria-label={tr('Hide legend')} onClick={onClose}>›</button>{body}</div>;
}

/** A long distance: miles (or km) past half a mile, else feet (or metres). */
function longDist(m: number, U: ReturnType<typeof makeUnits>) {
  if (U.sys === 'us') return m >= 804.672 ? `${(m / 1609.344).toFixed(2)} mi` : U.dist(m);
  return m >= 1000 ? `${(m / 1000).toFixed(2)} km` : U.dist(m);
}
/** A round step that gives about `n` ticks over `span`. */
function niceStep(span: number, n: number) {
  const raw = span / n, p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p;
}

function ProfileChart({ p, U, verts, grades, onHover }: { p: ProfilePoint[]; U: ReturnType<typeof makeUnits>; verts: number[]; grades: number[]; onHover?: (q: ProfilePoint | null) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(900);
  const [hov, setHov] = useState<ProfilePoint | null>(null);
  useEffect(() => {
    const el = host.current; if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(300, el.clientWidth)));
    ro.observe(el); return () => ro.disconnect();
  }, []);
  const H = 128, L = 44, R = 14, T = 26, B = 20;
  const v = p.filter((q) => !Number.isNaN(q.ground));
  if (v.length < 2) return null;
  const us = U.sys === 'us', toU = (m: number) => (us ? m / 0.3048 : m);
  let lo = Infinity, hi = -Infinity;
  for (const q of v) { lo = Math.min(lo, q.ground, Number.isNaN(q.design) ? q.ground : q.design); hi = Math.max(hi, q.ground, Number.isNaN(q.design) ? q.ground : q.design); }
  const pad = Math.max(0.05, (hi - lo) * 0.08); lo -= pad; hi += pad;
  const dMax = verts[verts.length - 1] || v[v.length - 1].d;
  const x = (d: number) => L + ((W - L - R) * d) / dMax, y = (z: number) => T + ((H - T - B) * (hi - z)) / (hi - lo);
  // ground as a filled area, broken where there is no reading
  let gPath = '', area = '', run: ProfilePoint[] = [];
  const flush = () => {
    if (run.length > 1) {
      const line = run.map((q, k) => `${k ? 'L' : 'M'}${x(q.d).toFixed(1)},${y(q.ground).toFixed(1)}`).join('');
      gPath += line; area += `${line}L${x(run[run.length - 1].d).toFixed(1)},${H - B}L${x(run[0].d).toFixed(1)},${H - B}Z`;
    }
    run = [];
  };
  for (const q of p) { if (Number.isNaN(q.ground)) flush(); else run.push(q); }
  flush();
  let dPath = '', pen = false;
  for (const q of p) { if (Number.isNaN(q.design)) { pen = false; continue; } dPath += `${pen ? 'L' : 'M'}${x(q.d).toFixed(1)},${y(q.design).toFixed(1)}`; pen = true; }
  const ys = niceStep(toU(hi) - toU(lo), 3), yt: number[] = [];
  for (let t = Math.ceil(toU(lo) / ys) * ys; t <= toU(hi); t += ys) yt.push(t);
  const miles = us ? dMax >= 804.672 : dMax >= 1000, du = us ? (miles ? 1609.344 : 0.3048) : miles ? 1000 : 1;
  const xs = niceStep(dMax / du, Math.max(4, Math.min(16, Math.floor(W / 80)))), xt: number[] = [];
  for (let t = 0; t <= dMax / du + 1e-9; t += xs) xt.push(t);
  const xLabel = (t: number, k: number) => (miles ? `${t.toFixed(xs < 1 ? 1 : 0)}${k === 0 ? (us ? ' mi' : ' km') : ''}` : `${Math.round(t).toLocaleString('en-US')}${k === 0 ? (us ? ' ft' : ' m') : ''}`);
  const move = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), d = ((e.clientX - r.left - L) / (W - L - R)) * dMax;
    let best: ProfilePoint | null = null;
    for (const q of v) if (!best || Math.abs(q.d - d) < Math.abs(best.d - d)) best = q;
    setHov(best); onHover?.(best);
  };
  return (
    <div ref={host} className="prof-host">
      <svg className="profile-chart" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={tr('Elevation profile along the line')} onMouseMove={move} onMouseLeave={() => { setHov(null); onHover?.(null); }}>
        {yt.map((t) => <g key={t}><line x1={L} x2={W - R} y1={y(us ? t * 0.3048 : t)} y2={y(us ? t * 0.3048 : t)} stroke="currentColor" opacity={0.08} /><text x={L - 6} y={y(us ? t * 0.3048 : t) + 4} fontSize={10} textAnchor="end" fill="currentColor" opacity={0.6}>{+t.toFixed(2)}</text></g>)}
        {xt.map((t, k) => <text key={t} x={x(t * du)} y={H - 5} fontSize={10} textAnchor={k === 0 ? 'start' : 'middle'} fill="currentColor" opacity={0.6}>{xLabel(t, k)}</text>)}
        <path d={area} fill="#4f9a6e" fillOpacity={0.32} />
        <path d={gPath} fill="none" stroke="#8fd1a6" strokeWidth={1.6} />
        {dPath && <path d={dPath} fill="none" stroke="#f08a3c" strokeWidth={1.6} strokeDasharray="5 4" />}
        {dPath && <text x={W - R} y={T - 4} fontSize={10} textAnchor="end" fill="#f08a3c">{tr('- - design')}</text>}
        {verts.map((d, k) => (
          <g key={k}>
            <line x1={x(d)} x2={x(d)} y1={T - 6} y2={H - B} stroke="currentColor" opacity={0.35} strokeDasharray="3 3" />
            <circle cx={x(d)} cy={T - 14} r={7} fill="#f2f4f3" />
            <text x={x(d)} y={T - 10.5} fontSize={9} fontWeight={700} textAnchor="middle" fill="#141817">{k + 1}</text>
          </g>
        ))}
        {grades.map((gr, k) => Number.isFinite(gr) && x(verts[k + 1]) - x(verts[k]) > 46 && <text key={`g${k}`} x={(x(verts[k]) + x(verts[k + 1])) / 2} y={T - 10.5} fontSize={10} textAnchor="middle" fill="currentColor" opacity={0.75}>{gr >= 0 ? '+' : ''}{gr.toFixed(2)}%</text>)}
        {hov && (
          <g pointerEvents="none">
            <line x1={x(hov.d)} x2={x(hov.d)} y1={T} y2={H - B} stroke="#fff" opacity={0.6} />
            <circle cx={x(hov.d)} cy={y(hov.ground)} r={3.5} fill="#fff" />
            <text x={Math.min(W - R - 4, Math.max(L + 4, x(hov.d) + 8))} y={T + 12} fontSize={11} textAnchor={x(hov.d) > W - 190 ? 'end' : 'start'} fill="#fff">{longDist(hov.d, U)} · {U.elev(hov.ground)}{Number.isNaN(hov.design) ? '' : tr(' · design {0}', U.elev(hov.design))}</text>
          </g>
        )}
      </svg>
    </div>
  );
}
