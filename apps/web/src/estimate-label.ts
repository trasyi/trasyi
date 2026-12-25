// 🚃 推定の根拠と鮮度の表示文。時刻表どおりの推定と、車内放送・GPSに
// 基づく推定を読み分けられるようにし、古い推定を新しい情報と
// 誤認しないよう推定時刻と古さを併記する。

export interface EstimateBasis {
  source?: string | undefined;
  routeSource?: string | undefined;
  computedAt?: number | undefined;
}

const SOURCE_LABELS: Record<string, string> = {
  schedule: '時刻表に基づく推定',
  announcement: '車内放送に基づく推定',
  gps: 'GPSに基づく推定',
  blended: '車内放送とGPSに基づく推定',
  'line-fallback': '路線情報に基づく推定',
};

/** 推定根拠の表示文。未知・未指定の根拠は空文字。 */
export function estimateBasisText(estimate: EstimateBasis): string {
  const parts: string[] = [];
  const label = estimate.source ? SOURCE_LABELS[estimate.source] : undefined;
  if (label) parts.push(label);
  if (estimate.routeSource === 'pattern') {
    parts.push('停車駅は推定パターン');
  }
  return parts.join('・');
}

/** 推定時刻と古さの表示文。90秒を超えた推定は古い旨を明示する。 */
export function estimateFreshnessText(computedAt: number | undefined, nowMs: number): string {
  if (!computedAt || !Number.isFinite(computedAt)) return '';
  const time = new Date(computedAt).toLocaleTimeString('ja-JP', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: 'Asia/Tokyo',
  });
  const ageSec = Math.floor((nowMs - computedAt) / 1000);
  if (ageSec > 90) {
    const min = Math.floor(ageSec / 60);
    return `推定時刻 ${time}（${min}分前の推定・更新が止まっている可能性）`;
  }
  return `推定時刻 ${time}`;
}
