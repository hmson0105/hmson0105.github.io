/*
 * 날짜·이름 판별 함정 테스트 (모델 호출 없음, 비용 0).
 *
 * 가족 비서는 '이번 주', '아빠' 같은 말을 벡터가 아니라 달력과 이름표로 푼다.
 * 그 두 갈래가 정말 맞는지, 특히 헷갈리게 만든 말에서도 맞는지 본다.
 */
import { createRequire } from 'node:module';
const require_ = createRequire(import.meta.url);
const ROOT = new URL('../', import.meta.url).pathname;
const { dateWindow, label, addDays, wdOf } = require_(ROOT + 'api/_lib.js');
const corpus = require_(ROOT + 'api/_corpus.json');

const PEOPLE = [...new Set(corpus.docs.flatMap(d => d.who || []))].filter(n => n && n !== '가족 전체');
const namesIn = q => PEOPLE.filter(p => q.includes(p));

let pass = 0, fail = 0;
const bad = [];
const ok = (group, name, cond, got) => {
  if (cond) { pass++; } else { fail++; bad.push(`[${group}] ${name}  → 받은 값: ${got}`); }
};

// 기준일을 요일별로 모두 돌려 본다 — 주 계산은 요일에 따라 깨지기 쉽다.
const WEEK = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];
//              월            화            수            목            금            토            일

const span = (t, a, b) => ({ from: addDays(t, a), to: addDays(t, b) });
const eq = (x, y) => x && y && x.from === y.from && x.to === y.to;
const show = x => (x ? `${x.from}~${x.to}` : 'null');

console.log('기준일 7개(월~일) × 각 항목\n' + '─'.repeat(60));

// ── 1. 또렷한 날짜 말 ───────────────────────────────────────
for (const t of WEEK) {
  const wd = wdOf(t);
  const mon = addDays(t, wd === 0 ? -6 : 1 - wd);
  ok('날짜', `오늘 (${t})`, eq(dateWindow('오늘 뭐 있어?', t), span(t, 0, 0)), show(dateWindow('오늘 뭐 있어?', t)));
  ok('날짜', `내일 (${t})`, eq(dateWindow('내일 일정 알려줘', t), span(t, 1, 1)), show(dateWindow('내일 일정 알려줘', t)));
  ok('날짜', `모레 (${t})`, eq(dateWindow('모레는?', t), span(t, 2, 2)), show(dateWindow('모레는?', t)));
  ok('날짜', `이번 주 (${t})`, eq(dateWindow('이번 주에 뭐 있어?', t), { from: mon, to: addDays(mon, 6) }), show(dateWindow('이번 주에 뭐 있어?', t)));
  ok('날짜', `다음 주 (${t})`, eq(dateWindow('다음 주 일정', t), { from: addDays(mon, 7), to: addDays(mon, 13) }), show(dateWindow('다음 주 일정', t)));
  ok('날짜', `주말 (${t})`, eq(dateWindow('주말에 뭐 해?', t), { from: addDays(mon, 5), to: addDays(mon, 6) }), show(dateWindow('주말에 뭐 해?', t)));
}

// ── 2. 날짜 말이 없는 질문은 범위를 잡으면 안 된다 ──────────
const T = '2026-12-08';   // 화요일
for (const q of ['제주 여행 뭐 챙겨?', '아빠 지금 뭐 해?', '치과 어디야?', '살 것 뭐 남았어?', '콩이 어린이집 어디?']) {
  ok('범위없음', q, dateWindow(q, T) === null, show(dateWindow(q, T)));
}

// ── 3. 함정: 날짜 말이 겹치거나 섞여 있는 질문 ──────────────
const traps = [
  ['내일모레 뭐 있어?',   span(T, 2, 2),                           '내일+모레가 한 낱말'],
  ['다음 주말에 뭐 해?',  { from: addDays(T, 11), to: addDays(T, 12) }, '다음 주 + 주말'],
  ['주말농장 언제 가?',   null,                                     '주말이 다른 낱말 안에'],
  ['내일채움공제 서류',   null,                                     '내일이 다른 낱말 안에'],
  ['오늘내일 하는 일',    null,                                     '날짜 말이지만 일정 질문 아님'],
];
for (const [q, want, why] of traps) {
  const got = dateWindow(q, T);
  ok('함정', `${q}  (${why})`, want === null ? got === null : eq(got, want), show(got));
}

// ── 4. 이름 찾기 ────────────────────────────────────────────
ok('이름', '색인에서 뽑은 사람 3명', PEOPLE.length === 3 && ['아빠', '엄마', '콩이'].every(n => PEOPLE.includes(n)), PEOPLE.join(','));
ok('이름', '아빠를 물으면 아빠만', String(namesIn('아빠 지금 뭐 해?')) === '아빠', namesIn('아빠 지금 뭐 해?'));
ok('이름', '엄마·콩이 둘 다', namesIn('엄마랑 콩이 일정').length === 2, namesIn('엄마랑 콩이 일정'));
ok('이름', '없는 사람은 안 잡는다(할머니)', namesIn('할머니 생신 언제?').length === 0, namesIn('할머니 생신 언제?'));
ok('이름', '없는 사람은 안 잡는다(유안이)', namesIn('유안이 일정 알려줘').length === 0, namesIn('유안이 일정 알려줘'));

// ── 5. 날짜를 사람 말로 부르기 ──────────────────────────────
ok('말투', '오늘', label(T, T).endsWith('오늘'), label(T, T));
ok('말투', '내일', label(addDays(T, 1), T).endsWith('내일'), label(addDays(T, 1), T));
ok('말투', '모레', label(addDays(T, 2), T).endsWith('모레'), label(addDays(T, 2), T));
ok('말투', '어제', label(addDays(T, -1), T).endsWith('어제'), label(addDays(T, -1), T));
ok('말투', '3일 뒤', label(addDays(T, 3), T).endsWith('3일 뒤'), label(addDays(T, 3), T));
ok('말투', '요일이 맞다 (2026-12-08 = 화)', label(T, T).includes('(화)'), label(T, T));

// ── 6. 색인에 실제 가족 데이터가 섞이지 않았는가 ────────────
const text = JSON.stringify(corpus.docs.map(d => ({ ...d, vec: 0 })));
// 예시 데이터를 늘리고 색인을 다시 만들지 않으면 비서가 옛 예시로 답한다.
// 이 숫자가 틀리면 `node scripts/build-rag-index.mjs` 를 돌리고 여기도 함께 고친다.
ok('누수', '색인은 81건', corpus.docs.length === 81, corpus.docs.length);
ok('누수', '날짜 글자가 벡터 쪽에 없다', !/20\d\d-\d\d-\d\d/.test(text), '날짜 문자열 발견');
ok('누수', '실제 아이 이름(유안) 없음', !text.includes('유안'), '발견됨');
ok('누수', '이메일 주소 없음', !/@[\w.-]+\.\w+/.test(text), '발견됨');
ok('누수', '전화번호 없음', !/01[016-9]-?\d{3,4}-?\d{4}/.test(text), '발견됨');
ok('누수', '출처가 예시 데이터라고 적혀 있다', /예시|가상/.test(corpus.source), corpus.source);

// ── 7. 조사가 붙은 날짜 말은 모두 날짜다 ───────────────────
for (const j of ['은', '는', '도', '에', '까지', '부터', '만', '이', '의']) {
  ok('조사', `오늘${j}`, eq(dateWindow(`오늘${j} 뭐 있어?`, T), span(T, 0, 0)), show(dateWindow(`오늘${j} 뭐 있어?`, T)));
  ok('조사', `주말${j}`, dateWindow(`주말${j} 뭐 해?`, T) !== null, show(dateWindow(`주말${j} 뭐 해?`, T)));
}

// ── 8. 합쳐진 낱말은 모두 날짜가 아니다 ─────────────────────
for (const w of ['주말부부 생활', '금일봉 받았어', '내일신문 봤어?', '오늘날 우리는', '모레알 크기',
                 '이번달력 어디 있어', '명일동 아파트', '한주먹 거리', '다음주자 누구야']) {
  ok('합성어', w, dateWindow(w, T) === null, show(dateWindow(w, T)));
}

// ── 9. 달 범위 ──────────────────────────────────────────────
ok('달', '이번 달은 달 끝까지', eq(dateWindow('이번 달 일정', T), { from: T, to: '2026-12-31' }), show(dateWindow('이번 달 일정', T)));
ok('달', '이번 달까지도 같다', eq(dateWindow('이번 달까지 뭐 있어?', T), { from: T, to: '2026-12-31' }), show(dateWindow('이번 달까지 뭐 있어?', T)));
ok('달', '한 달은 30일', eq(dateWindow('한 달 동안 뭐 있어?', T), span(T, 0, 30)), show(dateWindow('한 달 동안 뭐 있어?', T)));
ok('달', '2월 말 처리(윤년 아님)', eq(dateWindow('이번 달 일정', '2027-02-10'), { from: '2027-02-10', to: '2027-02-28' }), show(dateWindow('이번 달 일정', '2027-02-10')));
ok('달', '2월 말 처리(윤년)', eq(dateWindow('이번 달 일정', '2028-02-10'), { from: '2028-02-10', to: '2028-02-29' }), show(dateWindow('이번 달 일정', '2028-02-10')));

// ── 10. 주말·다음 주말 경계 (요일 7개 전부) ─────────────────
for (const t of WEEK) {
  const wd = wdOf(t), mon = addDays(t, wd === 0 ? -6 : 1 - wd);
  ok('주말', `다음 주말 (${t})`, eq(dateWindow('다음 주말에 뭐 해?', t), { from: addDays(mon, 12), to: addDays(mon, 13) }), show(dateWindow('다음 주말에 뭐 해?', t)));
  ok('주말', `토·일이 맞다 (${t})`, wdOf(dateWindow('주말에 뭐 해?', t).from) === 6 && wdOf(dateWindow('주말에 뭐 해?', t).to) === 0, '요일 어긋남');
}

console.log(`\n${'─'.repeat(60)}\n${pass}개 통과 / ${fail}개 실패  (전체 ${pass + fail}개)`);
if (bad.length) { console.log('\n걸린 항목:'); bad.forEach(b => console.log('  ✗ ' + b)); }
process.exit(fail ? 1 : 0);
