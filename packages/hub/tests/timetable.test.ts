import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadTimetable } from '../src/infra/timetable.ts';
import { Estimator } from '../src/domain/estimate.ts';
import { lineData } from '@trasyi/contracts';

const syntheticUserFile = {
  version: 1,
  label: 'テスト用ユーザー時刻表',
  trains: [
    {
      dir: 'inbound',
      dep: '06:00',
      arr: '07:30',
      stops: [
        { name: '大宮', minutes: 360 },
        { name: '熊谷', minutes: 405 },
        { name: '高崎', minutes: 450 },
      ],
    },
  ],
};

describe('timetable loading', () => {
  test('no path -> labeled synthetic sample', () => {
    const loaded = loadTimetable(undefined);
    expect(loaded.source).toBe('sample');
    expect(loaded.label).toContain('サンプル');
    expect(loaded.trains.length).toBeGreaterThan(0);
  });

  test('user file -> used for estimation', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trasyi-tt-'));
    const path = join(dir, 'timetable.local.json');
    writeFileSync(path, JSON.stringify(syntheticUserFile));
    const loaded = loadTimetable(path);
    expect(loaded.source).toBe('user');
    expect(loaded.trains.length).toBe(1);
    const est = new Estimator({ ...lineData, timetable: loaded.trains });
    const route = est.realTimetableRoute({
      dir: 'inbound',
      dep: '6:00',
      arr: '7:30',
      type: '普通',
    });
    expect(route).not.toBeNull();
    expect(route![0]!.name).toBe('大宮');
  });

  test('invalid user file fails loudly', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trasyi-tt-'));
    const path = join(dir, 'bad.json');
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        trains: [
          { dir: 'inbound', dep: '6:00', arr: '7:00', stops: [{ name: '大宮', minutes: 360 }] },
        ],
      }),
    );
    expect(() => loadTimetable(path)).toThrow();
  });
});
