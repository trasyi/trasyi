// ------------------------------------------------------------
// API client. Auth is the httpOnly cookie set by the hub; no token is
// ever stored in localStorage/sessionStorage.
// ------------------------------------------------------------
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-Trasyi-Client': 'web',
      ...(init.headers ?? {}),
    },
  });
  const body = (await res.json().catch(() => ({}))) as T & {
    ok?: boolean;
    error?: { message?: string };
  };
  if (!res.ok) throw new Error(body.error?.message ?? `request failed: ${res.status}`);
  return body;
}

export interface OfficialLink {
  kind: string;
  label: string;
  url: string;
}

export interface LineSnapshot {
  lines: Array<{
    lineId: string;
    status: string;
    statusText?: string;
    detail: string | null;
    officialLinks?: OfficialLink[];
  }>;
  fetchedAt: string | null;
  source: string | null;
}

export interface EstimateView {
  gpsOnly?: boolean;
  stale?: boolean;
  delayMinutes?: number;
  estimatedArrival?: string;
  nextStation?: string | null;
  phase?: string;
  position?: {
    km: number;
    next: string | null;
    atStation: string | null;
    progressPct: number;
  } | null;
  stops?: Array<{ name: string; eta: string; passed: boolean; next: boolean; dest: boolean }>;
  computedAt?: number;
}

export interface SyncView {
  ok: boolean;
  cursor: number;
  serverTime: number;
  unchanged?: boolean;
  riding?: {
    date: string;
    dir: string;
    dep: string;
    arr: string;
    trainType: string;
    gpsOnly: boolean;
  } | null;
  estimate?: EstimateView | null;
  line?: LineSnapshot;
}

export interface ShareView {
  ok: boolean;
  serverTime: number;
  riding: SyncView['riding'];
  estimate: EstimateView | null;
  line: LineSnapshot;
}

export interface PublicInfo {
  ok: boolean;
  statusText: string;
  detail: string;
  lines: Array<{
    id: string;
    name: string;
    ok: boolean;
    status: string;
    statusText: string;
    detail: string;
    officialLinks: OfficialLink[];
  }>;
  fetchedAt: string | null;
}

export interface TimetableInfo {
  source: 'sample' | 'user';
  sample: boolean;
  label: string;
  trains: Array<{ dir: string; dep: string; arr: string; type: string; stopCount: number }>;
}

export interface OdptInfo {
  enabled: boolean;
  snapshot: {
    fetchedAt: string;
    lines: Array<{
      operatorName: string;
      railwayName: string;
      statusText: string;
      text: string;
      date: string | null;
    }>;
  } | null;
  attribution: { provider: string; notice: string; contactEmail: string | null; caveat: string };
}
