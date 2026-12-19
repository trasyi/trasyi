import { readFileSync } from 'node:fs';
import {
  lineData,
  sampleTimetable,
  validateTimetableFile,
  type TimetableTrain,
} from '@trasyi/contracts';

export interface LoadedTimetable {
  trains: TimetableTrain[];
  // ------------------------------------------------------------
  // "user" = operator-supplied file; "sample" = bundled synthetic sample.
  // ------------------------------------------------------------
  source: 'user' | 'sample';
  label: string;
}

export const SAMPLE_TIMETABLE_LABEL = sampleTimetable.label ?? 'サンプル時刻表（架空）';

// ------------------------------------------------------------
// Load the timetable. Real timetable data is operator-supplied and never
// bundled (provenance/rights: docs/data-sources.md): when
// TRASYI_TIMETABLE_PATH points at an import-format file it is validated
// and used; a configured-but-invalid file fails loudly at startup.
// Without it, the clearly labeled synthetic sample is used.
// ------------------------------------------------------------
export function loadTimetable(path: string | undefined): LoadedTimetable {
  if (!path) {
    return { trains: sampleTimetable.trains, source: 'sample', label: SAMPLE_TIMETABLE_LABEL };
  }
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const names = new Set(lineData.stations.map((s) => s.name));
  const result = validateTimetableFile(raw, names);
  if (!result.ok) {
    throw new Error(`invalid timetable file ${path}: ${result.errors.join('; ')}`);
  }
  const label =
    typeof (raw as { label?: unknown }).label === 'string'
      ? ((raw as { label: string }).label as string)
      : 'ユーザー投入時刻表';
  return { trains: result.trains, source: 'user', label };
}
