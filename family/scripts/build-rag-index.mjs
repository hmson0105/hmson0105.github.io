/*
 * 가족 비서(RAG)가 검색할 색인을 만든다.
 *
 *     cd family && node scripts/build-rag-index.mjs
 *
 * ■ 무엇을 색인하는가
 * 앱의 **예시(가상) 데이터뿐이다** — js/model.js 의 demoState 가 만드는 것.
 * 실제 가족 일정·메모·사진·장소는 이 색인에도, OpenRouter 에도 들어가지 않는다.
 * 이건 지켜야 하는 선이라 코드로 막아 둔다(아래 예시 표시 검사).
 *
 * ■ 날짜를 벡터에 넣지 않는 이유
 * demoState 는 '오늘'을 기준으로 날짜를 만든다. 날짜 글자를 임베딩에 넣으면
 * 색인이 내일 낡는다. 그래서 의미(제목·사람·장소·메모)만 임베딩하고, 날짜는
 * offset(오늘로부터 며칠)으로 두어 질문을 받는 시점에 실제 날짜로 바꾼다.
 *
 * ■ 키
 * OPENROUTER_API_KEY 를 환경변수나 ~/.config/hmson/keys.env 에서 읽는다.
 * 저장소에 두지 않는다.
 */
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';

const EMBED_MODEL = 'openai/text-embedding-3-small';
const DIMS = 512;                       // 30여 건에는 충분하고, 파일이 작아진다
const BASE = '2026-01-05';              // 오프셋 계산용 기준일(월요일). 값 자체는 쓰이지 않는다

function apiKey() {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY.trim();
  try {
    const m = readFileSync(join(homedir(), '.config/hmson/keys.env'), 'utf8')
      .match(/^OPENROUTER_API_KEY=(.+)$/m);
    if (m) return m[1].trim();
  } catch { /* 없으면 아래에서 안내한다 */ }
  console.error('OPENROUTER_API_KEY 를 찾지 못했습니다.');
  console.error('환경변수로 주거나 ~/.config/hmson/keys.env 에 한 줄 넣어 주세요.');
  process.exit(1);
}

/*
 * 앱 모듈을 Node 로 불러온다.
 *
 * js/model.js 는 './dates.js?v=6' 처럼 버전 쿼리를 붙여 가져온다. 브라우저는
 * 그걸 캐시 무효화로 읽지만 Node 는 파일 이름의 일부로 보고 못 찾는다.
 * 그래서 임시 폴더에 쿼리를 떼고 복사해서 불러온다. 원본은 건드리지 않는다.
 */
async function loadModel() {
  const dir = mkdtempSync(join(tmpdir(), 'family-rag-'));
  for (const f of ['model.js', 'dates.js', 'lunar.js']) {
    const src = readFileSync(join('js', f), 'utf8').replace(/(\.\/[\w.-]+\.js)\?v=\d+/g, '$1');
    writeFileSync(join(dir, f), src);
  }
  return {
    M: await import('file://' + join(dir, 'model.js')),
    D: await import('file://' + join(dir, 'dates.js')),
  };
}

const main = async () => {
  const { M, D } = await loadModel();
  const S = M.demoState(BASE);

  const name = id => S.members.find(m => m.id === id)?.displayName || '';
  const names = ids => (ids || []).map(name).filter(Boolean);
  const placeOf = id => S.places.find(p => p.id === id)?.name || '';
  const off = date => D.diffDays(BASE, date);

  /** 한 건을 색인 항목으로. text 에는 날짜를 넣지 않는다. */
  const doc = (kind, title, { who = [], place = '', memo = '', when = null, extra = '' } = {}) => ({
    kind, title, who, place, memo, when,
    text: [kind, title, who.join(' '), place, memo, extra].filter(Boolean).join(' · '),
  });

  const docs = [];

  for (const e of S.events) {
    if (e.tripId) continue;                      // 여행은 아래에서 따로 다룬다
    docs.push(doc('일정', e.title, {
      who: names(e.attendeeIds),
      place: placeOf(e.placeId),
      memo: e.memo,
      when: {
        offset: off(e.startDate),
        time: e.allDay ? '하루 종일' : e.timeUnset ? '시간 미정'
          : [e.startTime, e.endTime].filter(Boolean).join('~'),
      },
      extra: e.status === 'tentative' ? '아직 확정 아님' : '',
    }));
  }

  const ISS = { prep: '준비할 일', caution: '주의', memo: '메모', notice: '알림' };
  for (const i of S.issues) {
    docs.push(doc(ISS[i.type] || '할 일', i.title, {
      who: i.ownerId ? [name(i.ownerId)] : ['가족 전체'],
      when: { offset: off(i.date) },
      extra: [i.done ? '이미 끝남' : '아직 안 함', i.priority === 'high' ? '중요' : '']
        .filter(Boolean).join(' · '),
    }));
  }

  for (const t of S.trips) {
    docs.push(doc('여행', t.title, {
      who: names(t.memberIds),
      place: t.destination,
      memo: t.memo,
      when: { offset: off(t.startDate), span: D.diffDays(t.startDate, t.endDate) + 1 },
    }));
    for (const p of t.plan || []) {
      docs.push(doc('여행 일정', p.title, {
        place: t.destination, memo: p.memo,
        when: { offset: off(p.date), time: p.time || '시간 미정' },
        extra: t.title,
      }));
    }
    for (const c of S.tripComments.filter(c => c.tripId === t.id)) {
      docs.push(doc('여행 이야기', c.text, { who: [name(c.authorId)], extra: t.title }));
    }
  }

  for (const b of S.boardItems) {
    const trip = S.trips.find(t => t.id === b.tripId);
    docs.push(doc(b.kind === 'buy' ? '살 것' : '챙길 것', b.title, {
      who: b.ownerId ? [name(b.ownerId)] : ['가족 전체'],
      memo: b.qty,
      extra: [trip ? trip.title + ' 준비물' : '', b.done ? '이미 준비됨' : '아직']
        .filter(Boolean).join(' · '),
    }));
  }

  for (const m of S.members) {
    if (m.status?.text) {
      docs.push(doc('지금 상태', m.status.text, { who: [m.displayName], extra: m.space?.name || '' }));
    }
    if (m.space?.name) docs.push(doc('지내는 곳', m.space.name, { who: [m.displayName] }));
  }

  /*
   * 예시 데이터인지 다시 본다.
   *
   * demoState 만 읽으므로 실제 데이터가 섞일 길은 없다. 그래도 나중에 누가 이
   * 스크립트를 실제 상태로 돌리면 가족 정보가 조용히 공개 파일로 나간다.
   * 그 사고는 한 번이면 되돌릴 수 없으므로 여기서 멈추게 해 둔다.
   */
  if (!S.meta?.demo) {
    console.error('예시 데이터가 아닙니다 (meta.demo 가 꺼져 있음). 색인을 만들지 않습니다.');
    process.exit(1);
  }
  const real = [...S.events, ...S.issues, ...S.boardItems]
    .filter(x => x.sourceId && x.sourceId !== 'src_demo');
  if (real.length) {
    console.error(`예시가 아닌 항목 ${real.length}건이 섞여 있습니다. 색인을 만들지 않습니다.`);
    process.exit(1);
  }

  console.log(`색인할 항목 ${docs.length}건`);
  const kinds = {};
  for (const d of docs) kinds[d.kind] = (kinds[d.kind] || 0) + 1;
  for (const [k, n] of Object.entries(kinds).sort((a, b) => b[1] - a[1])) console.log(`  ${k} ${n}건`);

  console.log(`\n${EMBED_MODEL} 에 ${docs.length}건을 한 번에 보냅니다...`);
  const res = await fetch('https://openrouter.ai/api/v1/embeddings', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + apiKey(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: EMBED_MODEL, input: docs.map(d => d.text), dimensions: DIMS }),
  });
  if (!res.ok) {
    console.error('임베딩 실패:', res.status, (await res.text()).slice(0, 400));
    process.exit(1);
  }
  const body = await res.json();
  const vecs = (body.data || []).sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map(x => x.embedding);
  if (vecs.length !== docs.length) {
    console.error(`받은 벡터 ${vecs.length}개 != 보낸 글 ${docs.length}개`);
    process.exit(1);
  }

  // 길이를 1로 맞춰 둔다. 그러면 질문 시점에 내적만으로 코사인 유사도가 나온다.
  const unit = v => { const n = Math.hypot(...v) || 1; return v.map(x => +(x / n).toFixed(6)); };

  const out = {
    built_at: new Date().toISOString(),
    embed_model: EMBED_MODEL,
    dims: vecs[0].length,
    base_note: '날짜는 offset(오늘로부터 며칠)으로만 둔다. 실제 날짜는 질문 시점에 만든다.',
    source: '앱의 예시(가상) 데이터 — js/model.js 의 demoState',
    docs: docs.map((d, i) => ({ ...d, vec: unit(vecs[i]) })),
  };
  /*
   * JSON 그대로 쓴다. 함수가 require('./_corpus.json') 으로 가져가고,
   * Vercel 번들러는 require 를 가장 확실하게 추적한다 — 배포에서만 색인이
   * 빠지는 일이 없다.
   */
  writeFileSync('api/_corpus.json', JSON.stringify(out));

  const kb = (JSON.stringify(out).length / 1024).toFixed(0);
  const used = body.usage?.prompt_tokens ?? body.usage?.total_tokens ?? 0;
  console.log(`\napi/_corpus.json 에 썼습니다 · ${out.docs.length}건 · ${out.dims}차원 · ${kb} KB`);
  console.log(`토큰 ${used}개 사용 (약 $${(Number(used) * 2e-8).toFixed(6)})`);
};

main().catch(e => { console.error(e); process.exit(1); });
