import { describe, expect, test } from 'bun:test';
import {
  CORE_LINES,
  JR_DELAY_CERTIFICATE_URL,
  officialLinksFor,
  unknownLine,
} from '../src/domain/line-status.ts';
import { LineStatusService } from '../src/infra/line-status.ts';

describe('official links (no scraping)', () => {
  test('core lines link to JR East, Yahoo transit, and delay certificate', () => {
    for (const def of CORE_LINES) {
      const links = officialLinksFor(def);
      expect(links.map((l) => l.kind)).toEqual([
        'jr-east',
        'yahoo-transit',
        'jr-delay-certificate',
      ]);
      expect(links[2]!.url).toBe(JR_DELAY_CERTIFICATE_URL);
      for (const link of links) expect(link.url.startsWith('https://')).toBe(true);
    }
  });

  test('unknown line is honest: unknown status, no delay, links present', () => {
    const line = unknownLine(CORE_LINES[0]!);
    expect(line.ok).toBe(false);
    expect(line.status).toBe('unknown');
    expect(line.delayMinutes).toBeNull();
    expect(line.fetchedAt).toBeNull();
    expect(line.officialLinks.length).toBe(3);
  });

  test('service returns unknown + links for core and public sets', async () => {
    const svc = new LineStatusService();
    const info = await svc.getTrainInfo();
    expect(info.ok).toBe(false);
    expect(info.status).toBe('unknown');
    expect(info.lines.length).toBe(3);
    expect(info.fetchedAt).toBeNull();
    const pub = await svc.getPublicTrainInfo();
    expect(pub.lines.length).toBe(14);
    for (const line of pub.lines) {
      expect(line.status).toBe('unknown');
      expect(line.officialLinks.length).toBeGreaterThan(0);
    }
    const snap = svc.snapshot();
    expect(snap.lines[0]!.status).toBe('unknown');
    expect(snap.lines[0]!.officialLinks.length).toBe(3);
    // --------------------------------------------
    // No scraped delay material for the estimator.
    // --------------------------------------------
    expect(svc.takasakiLine()).toBeNull();
  });
});
