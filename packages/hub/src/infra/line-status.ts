import type { TrainInfoResult } from '@trasyi/contracts';
import type { LineDelayMaterial } from '../domain/estimate.ts';
import {
  CORE_LINES,
  PUBLIC_EXTRA_LINES,
  unknownLine,
  type LineDef,
} from '../domain/line-status.ts';

// ------------------------------------------------------------
// Line-status surface without scraping: every line honestly reports
// "unknown" plus outbound official links. No network traffic, no memo,
// no persisted snapshots of third-party content.
// ------------------------------------------------------------
export class LineStatusService {
  private build(defs: LineDef[]): TrainInfoResult {
    const lines = defs.map(unknownLine);
    const head = lines.find((l) => l.id === 'takasaki') ?? lines[0]!;
    return {
      ok: false,
      status: head.status,
      statusText: head.statusText,
      detail: head.detail,
      lines,
      fetchedAt: null,
    };
  }

  async getTrainInfo(): Promise<TrainInfoResult> {
    return this.build(CORE_LINES);
  }

  async getPublicTrainInfo(): Promise<TrainInfoResult> {
    return this.build([...CORE_LINES, ...PUBLIC_EXTRA_LINES]);
  }

  // ------------------------------------------------------------
  // Snapshot for sync/share payloads: unknown status + official links.
  // ------------------------------------------------------------
  snapshot() {
    return {
      lines: CORE_LINES.map((def) => {
        const line = unknownLine(def);
        return {
          lineId: line.id,
          status: line.status,
          statusText: line.statusText,
          detail: line.detail,
          delayMinutes: line.delayMinutes,
          officialLinks: line.officialLinks,
        };
      }),
      fetchedAt: null,
      source: null,
    };
  }

  // ------------------------------------------------------------
  // Estimator material: none. Line-wide delay fallback no longer has a
  // scraped source; manual announcements (and ODPT, where it covers a
  // line) are the delay inputs.
  // ------------------------------------------------------------
  takasakiLine(): LineDelayMaterial | null {
    return null;
  }
}
