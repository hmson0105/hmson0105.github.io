/*
 * 장소 이름 → 좌표.
 *
 * 저장소 안의 사전 하나를 읽는다. 바깥으로 나가는 요청은 없다.
 *   data/places-geo.json  공항·도시·명소 155곳  (scripts/build-places.mjs)
 *
 * ■ 왜 앱에서 지오코딩을 부르지 않나
 * CSP 의 connect-src 가 바깥을 막는다. 풀면 가족이 적은 장소 이름이 적을
 * 때마다 외부 서비스로 나간다 — '○○산부인과', '△△심리상담' 같은 것도
 * 그대로 나간다. 사전을 미리 만들어 두는 쪽이 그보다 훨씬 낫다.
 *
 * ■ 사전에 없으면
 * 비워 둔다. 좌표 칸은 사람이 구글 지도에서 복사해 붙일 수 있다. 비슷한
 * 이름으로 아무 데나 찍어 주는 것보다 낫다 — 틀린 핀은 맞는 핀처럼 보인다.
 *
 * ■ 늦게 읽는다
 * 15KB 다. 여행 화면을 열기 전에는 쓸 일이 없으므로, 처음 쓸 때 한 번만
 * 받아 둔다. 첫 화면이 그만큼 가벼워진다.
 */

/** 띄어쓰기·가운뎃점을 지우고 견준다. '제주 공항' 과 '제주공항' 은 같은 말이다. */
const norm = s => String(s || '').toLowerCase().replace(/[\s·.,'"()\-–~]/g, '');

let placesP = null;
let index = null;   // 정규화한 이름 → 장소

const get = async (path) => {
  const r = await fetch(path, { cache: 'force-cache' });
  if (!r.ok) throw new Error(`${path} ${r.status}`);
  return r.json();
};

export function loadPlaces() {
  placesP ||= get('data/places-geo.json').then(d => {
    index = new Map();
    for (const p of d.places || []) {
      for (const name of [p.n, ...(p.alt || [])]) {
        const k = norm(name);
        // 먼저 등록된 것이 이긴다. 공항을 도시보다 앞서 넣어 두었기 때문에
        // '제주' 는 도시, '제주국제공항' 은 공항으로 각각 걸린다.
        if (k && !index.has(k)) index.set(k, p);
      }
    }
    return d;
  }).catch(() => ({ places: [] }));
  return placesP;
}


/**
 * 이름으로 좌표를 찾는다. 못 찾으면 null — 억지로 맞추지 않는다.
 *
 * 세 단계로만 본다. 더 느슨하게 하면 '○○초등학교' 가 엉뚱한 도시에 걸린다.
 *   1) 똑같은 이름            '성산일출봉'
 *   2) 꼬리표를 뗀 이름        '제주국제공항' ← '제주국제공항 3층'
 *   3) 사전 이름이 통째로 들어간 말  '우도 등대' ← '우도'
 */
export function lookup(name) {
  if (!index) return null;
  const q = norm(name);
  if (!q) return null;

  const exact = index.get(q);
  if (exact) return { ...exact, how: 'exact' };

  // 2) 앞에서부터 가장 긴 사전 이름과 맞는지
  for (let len = q.length; len >= 2; len--) {
    const hit = index.get(q.slice(0, len));
    if (hit) return { ...hit, how: 'prefix' };
  }

  // 3) 사전 이름이 말 안에 통째로 들어 있는지. 가장 긴 것이 이긴다 —
  //    '제주국제공항' 이 '제주' 보다 구체적이다.
  let best = null;
  for (const [k, p] of index) {
    if (k.length >= 2 && q.includes(k) && (!best || k.length > best.k.length)) best = { k, p };
  }
  return best ? { ...best.p, how: 'contains' } : null;
}

/** 사전에 담긴 이름 목록 — 입력 칸의 자동완성(datalist)에 쓴다. */
export function names(limit = 400) {
  if (!index) return [];
  const out = [];
  const seen = new Set();
  for (const p of index.values()) {
    if (seen.has(p.n)) continue;
    seen.add(p.n);
    out.push(p.n);
    if (out.length >= limit) break;
  }
  return out.sort((a, b) => a.localeCompare(b, 'ko'));
}
