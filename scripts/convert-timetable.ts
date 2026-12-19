// ------------------------------------------------------------
// Convert a legacy timetable container into the Trasyi import format.
//
// Usage: bun run scripts/convert-timetable.ts <input.json> <output.json>
//
// Accepts the previous line-data shape ({timetable: [...]}), an import
// file ({version: 1, trains: [...]}), {trains: [...]}, or a bare array.
// The output is operator data: keep it outside the repository (it is
// gitignored by name patterns) and point TRASYI_TIMETABLE_PATH at it.
// You are responsible for your rights to the source data.
// ------------------------------------------------------------
import { readFileSync, writeFileSync } from 'node:fs';
import { convertLegacyTimetable, lineData, validateTimetableFile } from '@trasyi/contracts';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error('usage: bun run scripts/convert-timetable.ts <input.json> <output.json>');
  process.exit(2);
}
const raw: unknown = JSON.parse(readFileSync(input, 'utf8'));
const converted = convertLegacyTimetable(raw);
const names = new Set(lineData.stations.map((s) => s.name));
const result = validateTimetableFile(converted, names);
if (!result.ok) {
  console.error('converted timetable is invalid:\n' + result.errors.join('\n'));
  process.exit(1);
}
writeFileSync(output, JSON.stringify({ version: 1, trains: result.trains }, null, 1) + '\n');
console.log(`converted ${result.trains.length} trains -> ${output}`);
