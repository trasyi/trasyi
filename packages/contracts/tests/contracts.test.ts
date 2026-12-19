import { describe, expect, test } from 'bun:test';
import {
  convertLegacyTimetable,
  isValidDateString,
  isValidTimeString,
  lineData,
  normTime,
  patternKeyForType,
  sampleTimetable,
  timeToMinutes,
  validateTimetableFile,
} from '../src/index.ts';

describe('contracts', () => {
  test('time parsing incl. next-day prefix', () => {
    expect(timeToMinutes('17:11')).toBe(1031);
    expect(timeToMinutes('翌0:05')).toBe(1445);
    expect(normTime('翌0:05')).toBe('24:05');
    expect(normTime('7:12')).toBe('07:12');
    expect(isValidTimeString('24:05')).toBe(true);
    expect(isValidTimeString('25:99')).toBe(false);
    expect(isValidTimeString('noon')).toBe(false);
  });

  test('date validation', () => {
    expect(isValidDateString('2026-11-25')).toBe(true);
    expect(isValidDateString('2026-02-30')).toBe(false);
    expect(isValidDateString('25/11/2026')).toBe(false);
  });

  test('pattern key resolution order', () => {
    expect(patternKeyForType('特急あかぎ6号')).toBe('limited');
    expect(patternKeyForType('特別快速')).toBe('special');
    expect(patternKeyForType('快速アーバン')).toBe('urban');
    expect(patternKeyForType('普通')).toBe('local');
  });

  test('canonical dataset integrity + N02 provenance', () => {
    expect(lineData.stations.length).toBe(19);
    expect(lineData.meta.stationCoordinates.license).toBe('CC BY 4.0');
    expect(lineData.meta.stationCoordinates.attribution).toContain('国土数値情報');
    const names = new Set(lineData.stations.map((s) => s.name));
    for (const pattern of Object.values(lineData.stopPatterns)) {
      for (const name of pattern) expect(names.has(name)).toBe(true);
    }
    // ------------------------------------------------------------
    // No real timetable is bundled; only the labeled synthetic sample.
    // ------------------------------------------------------------
    expect('timetable' in lineData).toBe(false);
    expect(sampleTimetable.sample).toBe(true);
    expect(sampleTimetable.label).toContain('サンプル');
    const v = validateTimetableFile(sampleTimetable, names);
    expect(v.ok).toBe(true);
    expect(v.trains.length).toBe(sampleTimetable.trains.length);
  });

  test('timetable import validation rejects bad data', () => {
    const names = new Set(lineData.stations.map((s) => s.name));
    const bad = validateTimetableFile(
      {
        version: 1,
        trains: [
          {
            dir: 'inbound',
            dep: '7:00',
            arr: '8:00',
            stops: [
              { name: '大宮', minutes: 420 },
              { name: '存在しない駅', minutes: 480 },
            ],
          },
        ],
      },
      names,
    );
    expect(bad.ok).toBe(false);
    expect(validateTimetableFile({ version: 2, trains: [] }, names).ok).toBe(false);
    expect(validateTimetableFile(null, names).ok).toBe(false);
  });

  test('legacy timetable conversion', () => {
    const legacy = { timetable: sampleTimetable.trains.slice(0, 2) };
    const converted = convertLegacyTimetable(legacy);
    expect(converted.version).toBe(1);
    expect(converted.trains.length).toBe(2);
    expect(convertLegacyTimetable(sampleTimetable.trains.slice(0, 1)).trains.length).toBe(1);
    expect(() => convertLegacyTimetable({ nope: true })).toThrow();
  });
});
