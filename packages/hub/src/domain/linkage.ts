// ------------------------------------------------------------
// Linkage domain rules (pure): which ATLAS/A.A.S event kinds are kept, SSE
// frame parsing, event merging, and ODPT normalization.
//
// License boundary, enforced structurally by the hub: ODPT data is shown
// only inside authenticated surfaces and never forwarded; ATLAS-derived
// events are never redistributed — sync carries counts/kinds only.
// ------------------------------------------------------------

export const LINK_KINDS = [
  'quake',
  'eew',
  'tsunami',
  'warning',
  'weather-info',
  'typhoon',
  'flood',
  'sediment',
  'evacuation',
] as const;

export function isLinkedKind(kind: string): boolean {
  return (LINK_KINDS as readonly string[]).includes(kind);
}

export const ATLAS_CAP = 200;
export const ATLAS_MAX_AGE_MS = 30 * 24 * 3600 * 1000;

export interface AtlasEvent {
  kind: string;
  id: string;
  updatedAt?: string;
  [key: string]: unknown;
}

export function parseSseBuffer(buffer: string): {
  frames: Array<{ event: string; data: string }>;
  rest: string;
} {
  const frames: Array<{ event: string; data: string }> = [];
  let rest = buffer.replace(/\r\n/g, '\n');
  let idx: number;
  while ((idx = rest.indexOf('\n\n')) >= 0) {
    const block = rest.slice(0, idx);
    rest = rest.slice(idx + 2);
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length > 0) frames.push({ event, data: dataLines.join('\n') });
  }
  return { frames, rest };
}

function eventTime(ev: AtlasEvent): number {
  const t = Date.parse(ev.updatedAt ?? '');
  return Number.isFinite(t) ? t : 0;
}

// ------------------------------------------------------------
// Merge incoming events: dedupe by id, keep linked kinds, cap + age out.
// ------------------------------------------------------------
export function mergeEvents(
  existing: AtlasEvent[],
  incoming: AtlasEvent[],
  nowMs: number,
): AtlasEvent[] {
  const byId = new Map<string, AtlasEvent>();
  for (const ev of [...existing, ...incoming]) {
    if (!ev || typeof ev.id !== 'string' || !isLinkedKind(ev.kind)) continue;
    byId.set(ev.id, ev);
  }
  return [...byId.values()]
    .filter((ev) => eventTime(ev) === 0 || nowMs - eventTime(ev) <= ATLAS_MAX_AGE_MS)
    .sort((a, b) => eventTime(b) - eventTime(a))
    .slice(0, ATLAS_CAP);
}

// ---------------------------------------------------------
// ODPT normalization (Tokyo Metro / Toei train information)
// ---------------------------------------------------------

export const ODPT_OPERATORS = [
  { id: 'odpt.Operator:TokyoMetro', name: '東京メトロ' },
  { id: 'odpt.Operator:Toei', name: '都営交通' },
];

export const RAILWAY_NAMES: Record<string, string> = {
  'TokyoMetro.Ginza': '銀座線',
  'TokyoMetro.Marunouchi': '丸ノ内線',
  'TokyoMetro.Hibiya': '日比谷線',
  'TokyoMetro.Tozai': '東西線',
  'TokyoMetro.Chiyoda': '千代田線',
  'TokyoMetro.Yurakucho': '有楽町線',
  'TokyoMetro.Hanzomon': '半蔵門線',
  'TokyoMetro.Namboku': '南北線',
  'TokyoMetro.Fukutoshin': '副都心線',
  'Toei.Asakusa': '浅草線',
  'Toei.Mita': '三田線',
  'Toei.Shinjuku': '新宿線',
  'Toei.Oedo': '大江戸線',
  'Toei.Arakawa': '東京さくらトラム（都電荒川線）',
  'Toei.NipporiToneri': '日暮里・舎人ライナー',
};

export function classifyOdpt(text: string | null | undefined): string {
  if (!text) return 'other';
  if (text.includes('見合わせ') || text.includes('運休')) return 'suspended';
  if (text.includes('遅延') || text.includes('遅れ') || text.includes('乱れ')) return 'delay';
  if (text.includes('平常')) return 'normal';
  return 'other';
}

export interface OdptEntry {
  operator: string;
  operatorName: string;
  railway: string;
  railwayName: string;
  status: string;
  statusText: string;
  text: string;
  textEn: string | null;
  timeOfOrigin: string | null;
  date: string | null;
}

function textParts(raw: unknown): { ja: string; en: string | null } {
  if (typeof raw === 'string') return { ja: raw, en: null };
  if (raw && typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    return { ja: typeof o.ja === 'string' ? o.ja : '', en: typeof o.en === 'string' ? o.en : null };
  }
  return { ja: '', en: null };
}

export function normalizeOdptEntry(raw: unknown): OdptEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r['@type'] !== 'odpt:TrainInformation') return null;
  const railway = r['odpt:railway'];
  if (typeof railway !== 'string' || !railway) return null;
  const operator = typeof r['odpt:operator'] === 'string' ? r['odpt:operator'] : '';
  const statusField =
    typeof r['odpt:trainInformationStatus'] === 'string' ? r['odpt:trainInformationStatus'] : '';
  const text = textParts(r['odpt:trainInformationText']);
  let status = statusField ? classifyOdpt(statusField) : 'other';
  if (status === 'other') status = classifyOdpt(text.ja);
  const suffix = railway.replace(/^odpt\.Railway:/, '');
  return {
    operator,
    operatorName: ODPT_OPERATORS.find((o) => o.id === operator)?.name ?? operator,
    railway,
    railwayName: RAILWAY_NAMES[suffix] ?? suffix,
    status,
    statusText: statusField,
    text: text.ja,
    textEn: text.en,
    timeOfOrigin: typeof r['odpt:timeOfOrigin'] === 'string' ? r['odpt:timeOfOrigin'] : null,
    date: typeof r['dc:date'] === 'string' ? r['dc:date'] : null,
  };
}

export function normalizeOdptResponse(json: unknown): OdptEntry[] {
  if (!Array.isArray(json)) return [];
  const out: OdptEntry[] = [];
  for (const raw of json) {
    const entry = normalizeOdptEntry(raw);
    if (entry) out.push(entry);
  }
  return out;
}

export interface OdptSnapshot {
  ok: boolean;
  fetchedAt: string;
  lines: OdptEntry[];
}
