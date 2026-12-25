import { describe, expect, test } from 'bun:test';
import { estimateBasisText, estimateFreshnessText } from '../src/estimate-label.ts';

describe('estimateBasisText', () => {
  test('labels each estimate source in Japanese', () => {
    expect(estimateBasisText({ source: 'schedule' })).toBe('時刻表に基づく推定');
    expect(estimateBasisText({ source: 'announcement' })).toBe('車内放送に基づく推定');
    expect(estimateBasisText({ source: 'gps' })).toBe('GPSに基づく推定');
    expect(estimateBasisText({ source: 'blended' })).toBe('車内放送とGPSに基づく推定');
    expect(estimateBasisText({ source: 'line-fallback' })).toBe('路線情報に基づく推定');
  });

  test('pattern routes and unknown sources are explicit', () => {
    expect(estimateBasisText({ source: 'schedule', routeSource: 'pattern' })).toBe(
      '時刻表に基づく推定・停車駅は推定パターン',
    );
    expect(estimateBasisText({ source: 'mystery' })).toBe('');
    expect(estimateBasisText({})).toBe('');
  });
});

describe('estimateFreshnessText', () => {
  const computedAt = Date.parse('2026-12-25T06:00:00+09:00');

  test('fresh estimates show only the computed time', () => {
    expect(estimateFreshnessText(computedAt, computedAt + 30_000)).toBe('推定時刻 06:00:00');
    expect(estimateFreshnessText(undefined, computedAt)).toBe('');
  });

  test('stale estimates warn about their age', () => {
    expect(estimateFreshnessText(computedAt, computedAt + 91_000)).toContain('1分前の推定');
    expect(estimateFreshnessText(computedAt, computedAt + 10 * 60_000)).toContain('10分前の推定');
  });
});
