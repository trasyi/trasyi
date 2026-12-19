// ------------------------------------------------------------
// Official information links (pure domain data).
//
// Trasyi does not fetch Yahoo!路線情報 or JR East train-information
// pages: their terms prohibit secondary/saved use of the content with
// no personal-use exception (docs/data-sources.md). The hub therefore
// reports line status as honestly "unknown" and provides plain outbound
// links to the official pages for the user to open. Delay material for
// estimation comes from manual announcements (and ODPT where enabled),
// never from scraped pages.
// ------------------------------------------------------------
import type { LineResult, OfficialLink } from '@trasyi/contracts';

export interface LineDef {
  id: string;
  name: string;
  // ------------------------------------------------------------
  // Official JR East train-information page, if the line has one.
  // ------------------------------------------------------------
  jrEastUrl: string | null;
  // --------------------------------------------------
  // Official Yahoo!路線情報 page, if the line has one.
  // --------------------------------------------------
  yahooTransitUrl: string | null;
}

const yahoo = (id: number) => `https://transit.yahoo.co.jp/diainfo/${id}/0`;
const jr = (slug: string) =>
  `https://traininfo.jreast.co.jp/train_info/line.aspx?gid=1&lineid=${slug}`;

// -----------------------------------------------------------
// JR East delay-certificate index (official page, link only).
// -----------------------------------------------------------
export const JR_DELAY_CERTIFICATE_URL = 'https://traininfo.jreast.co.jp/delay_certificate/';

export const CORE_LINES: LineDef[] = [
  { id: 'takasaki', name: '高崎線', yahooTransitUrl: yahoo(48), jrEastUrl: jr('takasakiline') },
  {
    id: 'shonan-shinjuku',
    name: '湘南新宿ライン',
    yahooTransitUrl: yahoo(25),
    jrEastUrl: jr('shonan-shinjukuline'),
  },
  {
    id: 'ueno-tokyo',
    name: '上野東京ライン',
    yahooTransitUrl: yahoo(627),
    jrEastUrl: jr('ueno-tokyoline'),
  },
];

export const PUBLIC_EXTRA_LINES: LineDef[] = [
  { id: 'utsunomiya', name: '宇都宮線', yahooTransitUrl: null, jrEastUrl: jr('utsunomiyaline') },
  {
    id: 'keihintohoku',
    name: '京浜東北線',
    yahooTransitUrl: yahoo(22),
    jrEastUrl: jr('keihin-tohokuline'),
  },
  {
    id: 'saikyo-kawagoe',
    name: '埼京線・川越線',
    yahooTransitUrl: yahoo(50),
    jrEastUrl: jr('saikyoline'),
  },
  { id: 'hachiko', name: '八高線', yahooTransitUrl: yahoo(54), jrEastUrl: jr('hachikoline') },
  { id: 'joetsu', name: '上越線', yahooTransitUrl: yahoo(164), jrEastUrl: jr('joetsuline') },
  {
    id: 'shinetsu',
    name: '信越本線',
    yahooTransitUrl: yahoo(165),
    jrEastUrl: jr('shin-etsuline_kanto'),
  },
  { id: 'ryomo', name: '両毛線', yahooTransitUrl: yahoo(168), jrEastUrl: jr('ryomoline') },
  { id: 'agatsuma', name: '吾妻線', yahooTransitUrl: yahoo(162), jrEastUrl: jr('agatsumaline') },
  { id: 'tobu-noda', name: '東武野田線', yahooTransitUrl: yahoo(81), jrEastUrl: null },
  { id: 'newshuttle', name: 'ニューシャトル', yahooTransitUrl: yahoo(161), jrEastUrl: null },
  { id: 'joshin', name: '上信電鉄線', yahooTransitUrl: yahoo(179), jrEastUrl: null },
];

export function officialLinksFor(def: LineDef): OfficialLink[] {
  const links: OfficialLink[] = [];
  if (def.jrEastUrl)
    links.push({ kind: 'jr-east', label: 'JR東日本 運行情報', url: def.jrEastUrl });
  if (def.yahooTransitUrl)
    links.push({ kind: 'yahoo-transit', label: 'Yahoo!路線情報', url: def.yahooTransitUrl });
  if (def.jrEastUrl) {
    links.push({
      kind: 'jr-delay-certificate',
      label: 'JR東日本 遅延証明書',
      url: JR_DELAY_CERTIFICATE_URL,
    });
  }
  return links;
}

// ------------------------------------------------------------
// Honest unknown result: nothing is fetched, official links are offered.
// ------------------------------------------------------------
export function unknownLine(def: LineDef): LineResult {
  return {
    id: def.id,
    name: def.name,
    ok: false,
    status: 'unknown',
    statusText: '公式情報で確認してください',
    detail: 'Trasyiは運行情報を取得しません。公式ページへのリンクから確認してください。',
    delayMinutes: null,
    officialLinks: officialLinksFor(def),
    fetchedAt: null,
  };
}
