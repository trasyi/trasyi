// 📌 Validate the canonical static datasets (packages/contracts/data/line.json
// station/pattern data with N02-derived coordinates, plus the synthetic
// sample timetable) and emit the distributable copy consumed by non-TS
// clients (Android). Hub and web import the same JSON through
// @trasyi/contracts. Real timetable data is never bundled: the hub loads
// an operator-supplied file or this labeled sample.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const line = JSON.parse(readFileSync(join(root, 'packages/contracts/data/line.json'), 'utf8')) as {
  line: { id: string; name: string; routeKm: number };
  stations: Array<{ name: string; km: number; lat: number; lng: number }>;
  stopPatterns: Record<string, string[]>;
  meta: { stationCoordinates: { license: string; attribution: string } };
};
const sample = JSON.parse(
  readFileSync(join(root, 'packages/contracts/data/sample-timetable.json'), 'utf8'),
) as {
  version: number;
  sample: boolean;
  label: string;
  trains: Array<{
    dir: string;
    dep: string;
    arr: string;
    stops: Array<{ name: string; minutes: number }>;
  }>;
};

const problems: string[] = [];
if (line.stations.length < 2) problems.push('line data must contain at least 2 stations');
if (sample.trains.length === 0) problems.push('sample timetable must contain at least 1 train');
const stationNames = new Set(line.stations.map((s) => s.name));
if (stationNames.size !== line.stations.length) problems.push('duplicate station names');
for (let i = 1; i < line.stations.length; i++) {
  if (line.stations[i]!.km <= line.stations[i - 1]!.km)
    problems.push(`station km not ascending at ${line.stations[i]!.name}`);
}
if (
  line.stations.length > 0 &&
  line.stations[line.stations.length - 1]!.km !== line.line.routeKm
)
  problems.push('routeKm does not match last station km');
if (line.meta.stationCoordinates.license !== 'CC BY 4.0')
  problems.push('station coordinate license must be recorded as CC BY 4.0');
if (!line.meta.stationCoordinates.attribution)
  problems.push('station coordinate attribution missing');
for (const [key, pattern] of Object.entries(line.stopPatterns)) {
  for (const name of pattern)
    if (!stationNames.has(name)) problems.push(`pattern ${key} references unknown station ${name}`);
}
if (sample.version !== 1 || sample.sample !== true || !sample.label) {
  problems.push('sample timetable must be version 1, sample: true, with a label');
}
const seenTrains = new Set<string>();
for (const train of sample.trains) {
  const key = `${train.dir}|${train.dep}|${train.arr}`;
  if (seenTrains.has(key)) problems.push(`duplicate sample train ${key}`);
  seenTrains.add(key);
  if (train.stops.length < 2) problems.push(`sample train ${key} has fewer than 2 stops`);
  for (let i = 0; i < train.stops.length; i++) {
    const stop = train.stops[i]!;
    if (!stationNames.has(stop.name))
      problems.push(`sample train ${key} references unknown station ${stop.name}`);
    if (i > 0 && stop.minutes <= train.stops[i - 1]!.minutes)
      problems.push(`sample train ${key} stop minutes not ascending`);
  }
}

if (problems.length > 0) {
  console.error('static data validation failed:\n' + problems.join('\n'));
  process.exit(1);
}

const distributable = {
  ...line,
  timetable: sample.trains,
  timetableMeta: { sample: true, label: sample.label },
};
const outDir = join(root, 'packages/contracts/dist');
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'line-data.json'), JSON.stringify(distributable, null, 1) + '\n');
console.log(
  `line data ok: ${line.stations.length} stations, ${sample.trains.length} sample trains -> packages/contracts/dist/line-data.json`,
);
