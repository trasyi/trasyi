import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { lineData } from '@trasyi/contracts';
import {
  api,
  type EstimateView,
  type OfficialLink,
  type PublicInfo,
  type ShareView,
  type SyncView,
  type OdptInfo,
  type TimetableInfo,
} from './api.ts';
import { estimateBasisText, estimateFreshnessText } from './estimate-label.ts';
import './styles.css';

function usePolling<T>(
  fn: () => Promise<T>,
  ms: number,
): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    fn()
      .then((v) => {
        setData(v);
        setError(null);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    // 📌 初回マウント時のみ実行するため依存配列は空にする
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    reload();
    const timer = setInterval(reload, ms);
    return () => clearInterval(timer);
  }, [reload, ms]);
  return { data, error, reload };
}

function EstimateCard({ estimate }: { estimate: EstimateView | null | undefined }) {
  if (!estimate) return <p className="muted">乗車情報はありません。</p>;
  if (estimate.gpsOnly) {
    return (
      <div>
        <p>GPS共有中{estimate.stale ? '（位置が古くなっています）' : ''}</p>
        {estimateFreshnessText(estimate.computedAt, Date.now()) && (
          <p className="muted">{estimateFreshnessText(estimate.computedAt, Date.now())}</p>
        )}
        {estimate.position && (
          <p>
            現在位置: {estimate.position.km.toFixed(1)} km 地点
            {estimate.position.atStation
              ? `（${estimate.position.atStation}付近）`
              : estimate.position.next
                ? `、次は${estimate.position.next}`
                : ''}
          </p>
        )}
      </div>
    );
  }
  return (
    <div>
      <p className="big">
        {estimate.delayMinutes && estimate.delayMinutes > 0
          ? `${estimate.delayMinutes}分遅れ`
          : '定刻'}
        {estimate.estimatedArrival ? ` ・ 到着見込み ${estimate.estimatedArrival}` : ''}
      </p>
      {estimate.nextStation && <p>次の停車駅: {estimate.nextStation}</p>}
      {(estimateBasisText(estimate) || estimateFreshnessText(estimate.computedAt, Date.now())) && (
        <p className="muted">
          {[estimateBasisText(estimate), estimateFreshnessText(estimate.computedAt, Date.now())]
            .filter(Boolean)
            .join(' ・ ')}
        </p>
      )}
      {estimate.position && (
        <div className="progress" aria-label={`進捗 ${estimate.position.progressPct}%`}>
          <div style={{ width: `${Math.min(100, Math.max(0, estimate.position.progressPct))}%` }} />
        </div>
      )}
      {estimate.stops && (
        <ol className="stops">
          {estimate.stops.map((s) => (
            <li key={s.name} className={s.passed ? 'passed' : s.next ? 'next' : ''}>
              <span>{s.name}</span>
              <span>{s.eta}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function OfficialLinks({ links }: { links?: OfficialLink[] | undefined }) {
  if (!links || links.length === 0) return null;
  return (
    <p className="official-links">
      {links.map((l) => (
        <a key={l.kind + l.url} href={l.url} target="_blank" rel="noreferrer noopener">
          {l.label}
        </a>
      ))}
    </p>
  );
}

function PublicPage() {
  const { data, error } = usePolling(() => api<PublicInfo>('/api/v3/public-train-info'), 60_000);
  return (
    <main>
      <h1>Trasyi</h1>
      <p className="muted">{lineData.line.name}の運行情報</p>
      {error && <p className="error">{error}</p>}
      {data && (
        <section className="card">
          <p className="big">{data.statusText}</p>
          {data.detail && <p>{data.detail}</p>}
          <ul className="lines">
            {data.lines.map((l) => (
              <li key={l.id}>
                <span>{l.name}</span>
                <span>
                  {l.statusText}
                  <OfficialLinks links={l.officialLinks} />
                </span>
              </li>
            ))}
          </ul>
          <p className="muted">
            Trasyiは運行情報を取得しません。最新の運行状況は各公式ページで確認してください。 駅座標:
            「国土数値情報（鉄道データ）」（国土交通省）をもとに作成（CC BY 4.0）
          </p>
        </section>
      )}
      <p>
        <a href="/app">本人ダッシュボード</a>
      </p>
    </main>
  );
}

interface Device {
  id: string;
  name: string;
  kind: string;
  createdAt: number;
  revokedAt: number | null;
}
interface ShareLink {
  id: string;
  label: string | null;
  expiresAt: number;
  revokedAt: number | null;
}

function Dashboard() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [links, setLinks] = useState<ShareLink[]>([]);
  const [sharingEnabled, setSharingEnabled] = useState(false);
  const [newLink, setNewLink] = useState<string | null>(null);
  const [form, setForm] = useState({
    date: new Date().toISOString().slice(0, 10),
    dir: 'inbound',
    dep: '',
    arr: '',
    type: '普通',
  });
  const [currentPassword, setCurrentPassword] = useState('');
  const [nextPassword, setNextPassword] = useState('');

  const sync = usePolling(async () => {
    try {
      const v = await api<SyncView>('/api/v3/sync');
      setAuthed(true);
      return v;
    } catch {
      setAuthed(false);
      throw new Error('ログインが必要です');
    }
  }, 30_000);

  const loadAdmin = useCallback(async () => {
    const d = await api<{ devices: Device[] }>('/api/v3/auth/devices');
    setDevices(d.devices);
    const s = await api<{ sharingEnabled: boolean; links: ShareLink[] }>('/api/v3/share-links');
    setSharingEnabled(s.sharingEnabled);
    setLinks(s.links);
  }, []);

  useEffect(() => {
    if (authed) void loadAdmin().catch(() => undefined);
  }, [authed, loadAdmin]);

  const [timetable, setTimetable] = useState<TimetableInfo | null>(null);
  const [odpt, setOdpt] = useState<OdptInfo | null>(null);
  useEffect(() => {
    if (authed) {
      api<TimetableInfo>('/api/v3/timetable')
        .then(setTimetable)
        .catch(() => undefined);
      api<OdptInfo>('/api/v3/linkage/odpt')
        .then(setOdpt)
        .catch(() => undefined);
    }
  }, [authed]);

  if (authed === false) {
    return (
      <main>
        <h1>Trasyi ダッシュボード</h1>
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            api('/api/v3/auth/web-session', {
              method: 'POST',
              body: JSON.stringify({ password, deviceName: 'web' }),
            })
              .then(() => {
                setPassword('');
                sync.reload();
              })
              .catch((err: unknown) =>
                setMessage(err instanceof Error ? err.message : String(err)),
              );
          }}
        >
          <label>
            パスワード
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
            />
          </label>
          <button type="submit">ログイン</button>
          {message && <p className="error">{message}</p>}
        </form>
      </main>
    );
  }

  return (
    <main>
      <h1>Trasyi ダッシュボード</h1>
      {message && <p className="notice">{message}</p>}
      <section className="card">
        <h2>乗車状態</h2>
        {sync.data?.riding ? (
          <p>
            {sync.data.riding.date} {sync.data.riding.trainType} {sync.data.riding.dep} →{' '}
            {sync.data.riding.arr}
          </p>
        ) : (
          <p className="muted">未設定</p>
        )}
        <EstimateCard estimate={sync.data?.estimate} />
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            api('/api/v3/riding', { method: 'POST', body: JSON.stringify(form) })
              .then(() => sync.reload())
              .catch((err: unknown) =>
                setMessage(err instanceof Error ? err.message : String(err)),
              );
          }}
        >
          <input
            type="date"
            value={form.date}
            onChange={(e) => setForm({ ...form, date: e.target.value })}
            required
          />
          <select value={form.dir} onChange={(e) => setForm({ ...form, dir: e.target.value })}>
            <option value="inbound">下り（高崎方面）</option>
            <option value="outbound">上り（大宮方面）</option>
          </select>
          <input
            placeholder="発 17:11"
            value={form.dep}
            onChange={(e) => setForm({ ...form, dep: e.target.value })}
            required
          />
          <input
            placeholder="着 18:33"
            value={form.arr}
            onChange={(e) => setForm({ ...form, arr: e.target.value })}
            required
          />
          <input
            placeholder="種別"
            value={form.type}
            onChange={(e) => setForm({ ...form, type: e.target.value })}
            required
          />
          <button type="submit">乗車を設定</button>
          <button
            type="button"
            onClick={() =>
              void api('/api/v3/riding', { method: 'DELETE' }).then(() => sync.reload())
            }
          >
            終了
          </button>
        </form>
      </section>

      <section className="card">
        <h2>運行情報（公式リンク）</h2>
        <p className="muted">
          Trasyiは運行情報を取得しません。状態は不明として扱い、遅れは車内アナウンス記録とGPSから推定します。
        </p>
        <ul className="lines">
          {(sync.data?.line?.lines ?? []).map((l) => (
            <li key={l.lineId}>
              <span>{l.lineId}</span>
              <span>
                {l.statusText ?? '公式情報で確認してください'}
                <OfficialLinks links={l.officialLinks} />
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <h2>時刻表</h2>
        {timetable ? (
          <p>
            {timetable.sample ? (
              <strong>
                {timetable.label}（{timetable.trains.length}本）
              </strong>
            ) : (
              <>
                {timetable.label}（{timetable.trains.length}本）
              </>
            )}
          </p>
        ) : (
          <p className="muted">読み込み中…</p>
        )}
        <p className="muted">
          駅座標: 「国土数値情報（鉄道データ）」（国土交通省）をもとに作成（CC BY 4.0）
        </p>
      </section>

      <section className="card">
        <h2>ODPT運行情報</h2>
        {odpt?.enabled ? (
          <>
            <ul className="lines">
              {(odpt.snapshot?.lines ?? []).map((l, i) => (
                <li key={i}>
                  <span>
                    {l.operatorName} {l.railwayName}
                  </span>
                  <span>
                    {l.statusText || l.text}
                    {l.date && (
                      <small>（データ生成: {new Date(l.date).toLocaleString('ja-JP')}）</small>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            {odpt.snapshot && (
              <p className="muted">
                取得: {new Date(odpt.snapshot.fetchedAt).toLocaleString('ja-JP')}
              </p>
            )}
          </>
        ) : (
          <p className="muted">ODPT連携は無効です（運用者のopt-in＋自身のトークンが必要です）。</p>
        )}
        {odpt && (
          <>
            <p className="muted">{odpt.attribution.notice}</p>
            <p className="muted">{odpt.attribution.caveat}</p>
            <p className="muted">
              お問い合わせ:{' '}
              {odpt.attribution.contactEmail ?? 'ハブ運用者へ（TRASYI_CONTACT_EMAIL未設定）'}
            </p>
          </>
        )}
      </section>

      <section className="card">
        <h2>共有リンク</h2>
        {!sharingEnabled && <p className="muted">共有は無効です（TRASYI_SHARING_ENABLED）。</p>}
        {sharingEnabled && (
          <>
            <button
              type="button"
              onClick={() =>
                void api<{ path: string }>('/api/v3/share-link', {
                  method: 'POST',
                  body: JSON.stringify({ days: 30 }),
                }).then((r) => {
                  setNewLink(`${location.origin}${r.path}`);
                  void loadAdmin();
                })
              }
            >
              30日有効のリンクを発行
            </button>
            {newLink && <p className="mono">{newLink}</p>}
            <ul className="lines">
              {links.map((l) => (
                <li key={l.id}>
                  <span>
                    {l.label ?? l.id}（〜{new Date(l.expiresAt).toLocaleDateString('ja-JP')}）
                    {l.revokedAt ? ' 失効済み' : ''}
                  </span>
                  {!l.revokedAt && (
                    <button
                      type="button"
                      onClick={() =>
                        void api(`/api/v3/share-links/${l.id}`, { method: 'DELETE' }).then(() =>
                          loadAdmin(),
                        )
                      }
                    >
                      失効
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="card">
        <h2>デバイス</h2>
        <ul className="lines">
          {devices.map((d) => (
            <li key={d.id}>
              <span>
                {d.name}（{d.kind}）{d.revokedAt ? ' 失効済み' : ''}
              </span>
              {!d.revokedAt && (
                <button
                  type="button"
                  onClick={() =>
                    void api(`/api/v3/auth/devices/${d.id}`, { method: 'DELETE' }).then(() =>
                      loadAdmin(),
                    )
                  }
                >
                  失効
                </button>
              )}
            </li>
          ))}
        </ul>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            api('/api/v3/auth/password', {
              method: 'POST',
              body: JSON.stringify({ currentPassword, newPassword: nextPassword }),
            })
              .then(() => setMessage('パスワードを変更しました。全セッションが失効しました。'))
              .catch((err: unknown) =>
                setMessage(err instanceof Error ? err.message : String(err)),
              );
          }}
        >
          <input
            type="password"
            placeholder="現在のパスワード"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
          />
          <input
            type="password"
            placeholder="新しいパスワード（8文字以上）"
            value={nextPassword}
            onChange={(e) => setNextPassword(e.target.value)}
          />
          <button type="submit">パスワード変更</button>
        </form>
        <button
          type="button"
          onClick={() =>
            void api('/api/v3/auth/logout', { method: 'POST', body: '{}' }).then(() =>
              location.reload(),
            )
          }
        >
          ログアウト
        </button>
      </section>
    </main>
  );
}

function SharePage({ token }: { token: string }) {
  const { data, error } = usePolling(() => api<ShareView>(`/api/v3/share/${token}`), 30_000);
  return (
    <main>
      <h1>Trasyi 共有ビュー</h1>
      {error && <p className="error">共有リンクが無効か、期限切れです。</p>}
      {data && (
        <section className="card">
          {data.riding ? (
            <p>
              {data.riding.trainType} {data.riding.dep} → {data.riding.arr}
            </p>
          ) : (
            <p className="muted">現在乗車していません。</p>
          )}
          <EstimateCard estimate={data.estimate} />
          <OfficialLinks links={data.line?.lines?.[0]?.officialLinks} />
        </section>
      )}
    </main>
  );
}

function App() {
  const path = location.pathname;
  if (path === '/app') return <Dashboard />;
  if (path.startsWith('/s/')) return <SharePage token={path.slice(3)} />;
  return <PublicPage />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
