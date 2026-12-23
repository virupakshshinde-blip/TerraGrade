// Data-quality summary: how far to trust the elevation behind a design, in one place.
import { ageWarning, LidarInfo } from './lidarDate';
import { QL_RMSE } from './uncertainty';
import { tr } from './i18n';

export type Level = 'ok' | 'warn' | 'bad';
export interface QualityItem { label: string; value: string; level: Level; note?: string }
export interface Quality { rating: 'Good' | 'Fair' | 'Poor'; items: QualityItem[]; advice: string }

export interface QualityInput {
  source: 'sample' | '3dep' | 'hrdem' | 'eu' | 'global' | 'survey' | 'upload';
  lidar: LidarInfo | null;
  inUs: boolean; // field centre inside 3DEP coverage
  cell: number; // m
  gapShare: number; // share of field cells with no elevation, 0..1
  rmse: number; // vertical error used for the band, m
  band: { cutP05: number; cutP95: number; cutMean: number } | null;
  fmtDepth: (m: number) => string; // "0.33 ft"
  fmtVol: (m3: number) => string;
  volUnit: string;
  today?: Date;
}

export function dataQuality(q: QualityInput): Quality {
  const items: QualityItem[] = [];
  const src = {
    sample: tr('USGS 3DEP lidar (built-in sample)'), '3dep': tr('USGS 3DEP lidar'), hrdem: tr('NRCan HRDEM lidar (Canada)'), eu: tr('National lidar'), upload: tr('Your own elevation file'),
    global: tr('Worldwide terrain, not lidar'), survey: tr('Your survey points'),
  }[q.source];
  const fellBack = q.source === 'global' && q.inUs;
  items.push({
    label: tr('Source'), value: src, level: q.source === 'global' ? 'bad' : 'ok',
    note: fellBack ? tr('The USGS lidar server did not answer, so TerraGrade used rough terrain instead. Draw the field again later to get lidar.')
      : q.source === 'global' ? tr('No public lidar here. Heights are good to a few metres: fine to look at, not to price dirt. Load a drone or survey DEM (Survey points panel) for real numbers.') : undefined,
  });

  if (q.source === '3dep' || q.source === 'sample') {
    const age = ageWarning(q.lidar, q.today);
    items.push({
      label: tr('Flown'), value: q.lidar?.collectEnd ? tr('{0} to {1} ({2} yr old)', q.lidar.collectStart, q.lidar.collectEnd, age.years.toFixed(1)) : tr('unknown'),
      level: age.level === 'ok' ? 'ok' : age.level === 'old' ? 'warn' : 'bad', note: age.level === 'ok' ? undefined : age.message,
    });
    const ql = q.lidar?.quality ?? 'Unknown';
    const r = QL_RMSE[ql] ?? QL_RMSE.Unknown;
    items.push({ label: tr('Accuracy class'), value: tr('{0} · about ±{1} vertical', ql, q.fmtDepth(r)), level: ql === 'QL 0' || ql === 'QL 1' ? 'ok' : ql === 'QL 2' ? 'ok' : 'warn',
      note: ql === 'Unknown' || ql === 'QL 3' ? tr('Lower-grade lidar: small cuts and fills are within its error.') : undefined });
  } else if (q.source === 'hrdem' || q.source === 'eu') {
    items.push({ label: tr('Flown'), value: tr('varies by project (not read here)'), level: 'warn', note: q.source === 'eu' ? tr('Check the national mapping portal for the flight year.') : tr('Check the CanElevation index for the flight year.') });
  } else if (q.source === 'upload') {
    items.push({ label: tr('Accuracy class'), value: q.cell >= 10 ? tr('satellite DEM · about ±{0}', q.fmtDepth(q.rmse)) : tr('about ±{0} (set from the cell size)', q.fmtDepth(q.rmse)), level: q.cell >= 10 ? 'bad' : 'ok', note: tr('A drone DEM with ground control is usually about ±5 cm; a satellite DEM is metres.') });
  } else if (q.source === 'survey') {
    items.push({ label: tr('Accuracy class'), value: tr('survey · ±{0}', q.fmtDepth(q.rmse)), level: 'ok' });
  }

  items.push({ label: tr('Grid'), value: tr('{0} m cells', +q.cell.toFixed(2)), level: q.cell <= 3 ? 'ok' : q.cell <= 10 ? 'warn' : 'bad',
    note: q.cell > 3 ? tr('Coarse cells smooth out small rises and dips; volumes are less exact.') : undefined });

  const gap = q.gapShare * 100;
  items.push({ label: tr('Gaps'), value: gap < 0.05 ? tr('none') : tr('{0}% of the field has no height', gap.toFixed(1)), level: gap < 2 ? 'ok' : gap < 10 ? 'warn' : 'bad',
    note: gap >= 2 ? tr('Water, buildings or missing tiles. Volumes skip those cells.') : undefined });

  if (q.band && q.band.cutMean > 0) {
    const half = (q.band.cutP95 - q.band.cutP05) / 2, pct = (half / q.band.cutMean) * 100;
    items.push({ label: tr('Yardage error'), value: tr('cut ±{0}% ({1}–{2} {3})', pct.toFixed(0), q.fmtVol(q.band.cutP05), q.fmtVol(q.band.cutP95), q.volUnit),
      level: pct <= 10 ? 'ok' : pct <= 25 ? 'warn' : 'bad', note: tr('90% range from {0} of height error.', q.fmtDepth(q.rmse)) });
  }

  const bad = items.some((i) => i.level === 'bad'), warn = items.some((i) => i.level === 'warn');
  const rating = bad ? 'Poor' : warn ? 'Fair' : 'Good';
  const advice = rating === 'Good' ? tr('Good enough to plan and price this job. Check a few spots with a survey before grading.')
    : rating === 'Fair' ? tr('Usable for planning. Spot-check with a survey before you quote the job.')
    : tr('Treat the numbers as a rough look only. Import a survey before planning dirt work.');
  return { rating, items, advice };
}
