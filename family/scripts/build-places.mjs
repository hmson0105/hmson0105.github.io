/*
 * 여행 지도의 좌표 사전을 만든다.  →  family/data/places-geo.json
 *
 *   cd family && node scripts/build-places.mjs
 *
 * '제주공항' 이라고 적으면 지도에 핀이 찍히게 하는 이름표 모음이다. 지오코딩
 * API 를 앱에서 부를 수는 없다 — CSP 의 connect-src 가 바깥을 막고, 풀면 가족이
 * 적은 장소 이름이 매번 외부로 나간다. 그래서 **만들 때 한 번** 받아서 저장소에
 * 넣어 두고, 앱은 그 파일만 본다.
 *
 * ■ 좌표를 지어내지 않는다
 * 셋 다 바깥에서 받은 실제 좌표다. 기억에 의존해 손으로 적으면 몇 백 미터씩
 * 틀리고, 틀린 줄도 모른다.
 *   도시   Natural Earth 10m populated_places (퍼블릭 도메인, NAME_KO 포함)
 *   공항   Natural Earth 10m airports        (퍼블릭 도메인, name_ko 포함)
 *   명소   OpenStreetMap Nominatim           (ODbL — 출처를 지도 아래에 적는다)
 *
 * ■ 명소는 손으로 고른다
 * 자동으로 긁으면 수만 개가 되고 그 대부분은 영영 안 쓴다. 가족이 실제로 적을
 * 법한 이름만 LANDMARKS 에 둔다. 사전에 없는 곳은 앱에서 지도를 눌러 집는다 —
 * 사전은 편의지 유일한 길이 아니다.
 *
 * ■ 다시 돌릴 때
 * Nominatim 은 1초에 한 번만 부른다(그쪽 이용 규칙). 한 번 받은 것은
 * scripts/_geo_src/nominatim-cache.json 에 쌓여서 다시 묻지 않는다.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC_DIR = join(HERE, '_geo_src');
const CACHE = join(SRC_DIR, 'nominatim-cache.json');
const OUT = join(HERE, '..', 'data', 'places-geo.json');

const URL_BASE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/';
// 이름만 쓰므로 사람·프로젝트를 밝히지 않는다. 가족 앱이라는 것도 적을 이유가 없다.
const UA = 'static-calendar-build/1.0';

/*
 * 어느 나라인지는 네모가 아니라 **해안선 안쪽인지**로 가린다.
 *
 * 처음엔 위경도 네모로 갈랐는데, 한반도를 감싸는 네모에 중국·북한 공항이
 * 함께 들어왔다. 더 나쁜 것은 명소 쪽이었다 — Nominatim 이 '해운대해수욕장'
 * 에 남대서양의 엉뚱한 지점을 돌려줬고, 네모 검사가 없으니 그대로 사전에
 * 실렸다. 지어낸 좌표는 아니지만 틀린 좌표이기는 마찬가지다.
 *
 * build-maps.mjs 가 만든 해안선을 그대로 재사용한다. 이미 저장소에 있고,
 * 지도에 그려지는 모양과 판정이 어긋날 일이 없다.
 */
const MAPS = join(HERE, '..', 'data', 'maps.json');
const COUNTRY_LABEL = { KOR: '한국', JPN: '일본' };

/** 고리 안에 점이 들어 있는가 (ray casting). */
function inRing(ring, x, y) {
  let on = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) on = !on;
  }
  return on;
}

/*
 * 해안선에서 이만큼 떨어진 곳까지는 그 나라로 본다 (0.08° ≈ 8km).
 *
 * 딱 안쪽만 받으면 바닷가가 전부 떨어져 나간다 — 해수욕장은 정의상 물가에
 * 있고, 우도 같은 작은 섬은 단순화할 때 지워졌고, 간사이공항은 사람이 만든
 * 섬이라 애초에 해안선에 없다. 8km 는 그런 것들을 담되, 다른 나라를 끌어오기엔
 * 턱없이 좁다(중국 허페이는 일본에서 600km 밖이다).
 */
const NEAR = 0.08;

let LAND = null;
function regionOf(lng, lat) {
  if (!LAND) {
    if (!existsSync(MAPS)) throw new Error('data/maps.json 이 없습니다. 먼저 node scripts/build-maps.mjs 를 돌려 주세요.');
    const m = JSON.parse(readFileSync(MAPS, 'utf8'));
    LAND = Object.entries(m.countries).map(([a3, c]) => ({ r: COUNTRY_LABEL[a3] || a3, bbox: c.bbox, rings: c.rings }));
  }
  for (const c of LAND) {
    if (lng < c.bbox[0] - NEAR || lng > c.bbox[2] + NEAR || lat < c.bbox[1] - NEAR || lat > c.bbox[3] + NEAR) continue;
    for (const ring of c.rings) if (inRing(ring, lng, lat)) return c.r;
  }
  // 안쪽이 아니면 해안선에 얼마나 붙어 있는지 본다.
  const sq = NEAR * NEAR;
  for (const c of LAND) {
    if (lng < c.bbox[0] - NEAR || lng > c.bbox[2] + NEAR || lat < c.bbox[1] - NEAR || lat > c.bbox[3] + NEAR) continue;
    for (const ring of c.rings) {
      for (const [x, y] of ring) {
        const dx = x - lng, dy = y - lat;
        if (dx * dx + dy * dy <= sq) return c.r;
      }
    }
  }
  return null;
}

/*
 * 손으로 고른 명소.
 *
 * q 는 Nominatim 에 물을 말, n 은 사전에 담을 이름, alt 는 사람이 달리 적는 말.
 * 가족이 안 가는 곳은 넣지 않는다 — 사전이 길어질수록 엉뚱한 이름에 걸린다.
 */
const LANDMARKS = [
  // 제주
  { q: '성산일출봉', n: '성산일출봉', r: '제주' },
  { q: '한라산국립공원', n: '한라산', r: '제주' },
  { q: '협재해수욕장', n: '협재해수욕장', r: '제주', alt: ['협재'] },
  { q: '함덕해수욕장', n: '함덕해수욕장', r: '제주', alt: ['함덕'] },
  { q: '천지연폭포', n: '천지연폭포', r: '제주' },
  { q: '중문관광단지 서귀포', n: '중문관광단지', r: '제주', alt: ['중문'] },
  { q: '비자림 제주', n: '비자림', r: '제주' },
  { q: '우도 제주', n: '우도', r: '제주' },
  { q: '제주민속촌', n: '제주민속촌', r: '제주' },
  { q: '서귀포매일올레시장', n: '올레시장', r: '제주' },
  // 서울·수도권
  { q: '경복궁', n: '경복궁', r: '서울' },
  { q: 'N서울타워', n: '남산서울타워', r: '서울', alt: ['남산타워', 'N서울타워'] },
  { q: '롯데월드', n: '롯데월드', r: '서울' },
  { q: '코엑스 서울', n: '코엑스', r: '서울' },
  { q: '서울역', n: '서울역', r: '서울' },
  { q: '서울대공원 과천', n: '서울대공원', r: '경기' },
  { q: '에버랜드', n: '에버랜드', r: '경기' },
  { q: '국립중앙박물관', n: '국립중앙박물관', r: '서울' },
  // 부산·경남
  { q: '부산광역시 해운대해수욕장', n: '해운대', r: '부산' },
  { q: '광안리해수욕장', n: '광안리', r: '부산' },
  { q: '감천문화마을', n: '감천문화마을', r: '부산' },
  { q: '자갈치시장', n: '자갈치시장', r: '부산' },
  // 강원
  { q: '속초해수욕장', n: '속초해수욕장', r: '강원' },
  { q: '설악산국립공원', n: '설악산', r: '강원' },
  { q: '남이섬', n: '남이섬', r: '강원' },
  // 일본 · 간사이
  { q: '大阪城', n: '오사카성', r: '오사카' },
  { q: '道頓堀', n: '도톤보리', r: '오사카' },
  { q: 'ユニバーサル・スタジオ・ジャパン', n: '유니버설스튜디오재팬', r: '오사카', alt: ['USJ'] },
  { q: '清水寺 京都', n: '기요미즈데라', r: '교토', alt: ['청수사'] },
  { q: '伏見稲荷大社', n: '후시미이나리', r: '교토' },
  { q: '嵐山 京都', n: '아라시야마', r: '교토' },
  { q: '奈良公園', n: '나라공원', r: '나라' },
  { q: '神戸港 兵庫県 神戸市', n: '고베항', r: '고베' },
  // 일본 · 간토
  { q: '東京タワー', n: '도쿄타워', r: '도쿄' },
  { q: '東京スカイツリー', n: '도쿄스카이트리', r: '도쿄', alt: ['스카이트리'] },
  { q: '浅草寺', n: '아사쿠사', r: '도쿄', alt: ['센소지'] },
  { q: '渋谷スクランブル交差点', n: '시부야', r: '도쿄' },
  { q: 'Shinjuku Station, Tokyo', n: '신주쿠', r: '도쿄' },
  { q: '東京ディズニーランド', n: '도쿄디즈니랜드', r: '지바', alt: ['디즈니랜드'] },
  { q: '上野公園', n: '우에노공원', r: '도쿄', alt: ['우에노'] },
];

/* ── 받아 오기 ─────────────────────────────────────────────────── */

async function ne(file) {
  mkdirSync(SRC_DIR, { recursive: true });
  const path = join(SRC_DIR, file);
  if (!existsSync(path)) {
    process.stdout.write(`${file} 받는 중… `);
    const r = await fetch(URL_BASE + file);
    if (!r.ok) throw new Error(`${file} 를 받지 못했습니다 (${r.status})`);
    writeFileSync(path, Buffer.from(await r.arrayBuffer()));
    console.log('완료');
  }
  return JSON.parse(readFileSync(path, 'utf8'));
}

let cache = {};
if (existsSync(CACHE)) { try { cache = JSON.parse(readFileSync(CACHE, 'utf8')); } catch { cache = {}; } }

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function geocode(q) {
  if (cache[q]) return cache[q];
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&limit=1`;
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'ko' } });
  if (!r.ok) { console.warn(`  ! ${q} — ${r.status}`); return null; }
  const d = await r.json();
  const hit = d[0] ? { lat: +(+d[0].lat).toFixed(5), lng: +(+d[0].lon).toFixed(5) } : null;
  cache[q] = hit;
  writeFileSync(CACHE, JSON.stringify(cache, null, 1));
  await sleep(1100);                 // Nominatim 이용 규칙: 1초에 한 번
  return hit;
}

/* ── 만들기 ───────────────────────────────────────────────────── */

const places = [];
const seen = new Set();
const add = (n, lat, lng, k, r, alt) => {
  const key = n.replace(/\s/g, '');
  if (!n || seen.has(key)) return;
  seen.add(key);
  places.push({ n, lat: +lat.toFixed(5), lng: +lng.toFixed(5), k, r, ...(alt?.length ? { alt } : {}) });
};

// 1) 공항 — 가장 자주 적는 이름이라 먼저 넣어 도시 이름에 밀리지 않게 한다.
const air = await ne('ne_10m_airports.geojson');
for (const f of air.features) {
  const [lng, lat] = f.geometry.coordinates;
  const r = regionOf(lng, lat);
  if (!r) continue;
  const p = f.properties;
  if (p.type && /military|spaceport/i.test(p.type)) continue;
  const n = (p.name_ko || p.name || '').trim();
  if (!n) continue;
  add(n, lat, lng, 'airport', r, [p.iata_code, p.abbrev].filter(Boolean));
}
console.log(`공항 ${places.length}곳`);

// 2) 도시
const city = await ne('ne_10m_populated_places.geojson');
const nCity = places.length;
for (const f of city.features) {
  const [lng, lat] = f.geometry.coordinates;
  const r = regionOf(lng, lat);
  if (!r) continue;
  const p = f.properties;
  const n = (p.NAME_KO || p.NAME || '').trim();
  if (!n) continue;
  // '청주시' 처럼 행정 꼬리표가 붙어 오면 꼬리표 뗀 이름도 함께 찾히게 한다.
  const bare = n.replace(/(특별자치)?(시|군|구)$/, '');
  add(n, lat, lng, 'city', r, bare !== n ? [bare] : []);
}
console.log(`도시 ${places.length - nCity}곳`);

/** 적어 둔 지역 이름이 사전에 도시로 있으면 그 좌표. 없으면 null. */
const cityAt = (label) => {
  const k = String(label || '').replace(/\s/g, '');
  return places.find(p => p.k === 'city' && (p.n === k || p.n === k + '시' || p.n.replace(/(특별자치)?(시|도)$/, '') === k)) || null;
};

// 3) 명소
const nSpot = places.length;
console.log(`명소 ${LANDMARKS.length}곳 찾는 중 (처음에는 1분쯤 걸립니다)…`);
for (const L of LANDMARKS) {
  const hit = await geocode(L.q);
  if (!hit) { console.warn(`  ! 못 찾음: ${L.n}`); continue; }
  // 돌려받은 좌표가 한국·일본 땅 안인지 본다. 같은 이름이 세계 곳곳에 있어서
  // 첫 번째 결과가 엉뚱한 대륙일 수 있다. 사전에 넣기 전에 걸러야 한다.
  if (!regionOf(hit.lng, hit.lat)) {
    console.warn(`  ! 엉뚱한 좌표라 건너뜀: ${L.n} (${hit.lat}, ${hit.lng}) — 질의를 더 좁혀 주세요`);
    continue;
  }
  /*
   * 나라 안이어도 틀릴 수 있다.
   *
   * '神戸港' 이 시즈오카의 다른 항구로 잡힌 적이 있다. 나라 검사는 통과하니
   * 그대로 사전에 실렸다. 그래서 적어 둔 지역(r)이 사전에 도시로 있으면,
   * 거기서 60km 안인지까지 본다. 광역 이름(경기·강원)은 도시가 아니라
   * 이 검사를 건너뛴다 — 틀린 것을 다 잡지는 못해도, 크게 어긋난 것은 잡는다.
   */
  const near = cityAt(L.r);
  if (near) {
    const dx = (hit.lng - near.lng) * Math.cos((near.lat * Math.PI) / 180), dy = hit.lat - near.lat;
    if (Math.hypot(dx, dy) > 0.55) {
      console.warn(`  ! '${L.r}' 에서 ${(Math.hypot(dx, dy) * 111).toFixed(0)}km 떨어져 건너뜀: ${L.n} (${hit.lat}, ${hit.lng})`);
      continue;
    }
  }
  add(L.n, hit.lat, hit.lng, 'spot', L.r, L.alt);
}
console.log(`명소 ${places.length - nSpot}곳`);

places.sort((a, b) => a.n.localeCompare(b.n, 'ko'));

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({
  built: new Date().toISOString().slice(0, 10),
  sources: [
    'Natural Earth 10m airports / populated_places (public domain)',
    'OpenStreetMap Nominatim (© OpenStreetMap contributors, ODbL)',
  ],
  count: places.length,
  places,
}));
console.log(`\n${OUT} · ${places.length}곳 · ${(readFileSync(OUT).length / 1024).toFixed(0)}KB`);
