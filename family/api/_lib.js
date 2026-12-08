/*
 * api/ 안에서 같이 쓰는 날짜 도구.
 *
 * ask.js 와 items.js 가 둘 다 '오늘로부터 며칠(offset)' 을 실제 날짜로 바꾼다.
 * 양쪽에 따로 적어 두면 한쪽만 고쳐져서 같은 일정이 두 화면에 다른 날짜로
 * 나오는 날이 온다. 그래서 한 곳에 둔다.
 *
 * 파일 이름이 _ 로 시작하는 것은 일부러다 — Vercel 은 api/ 안에서 _ 로 시작하는
 * 파일을 엔드포인트로 만들지 않는다. 주소가 생기면 안 되는 도구 모음이다.
 */
const WD = ['일', '월', '화', '수', '목', '금', '토'];

/** 서울 기준 오늘(yyyy-mm-dd). 서버가 어느 지역에 있든 같은 날짜가 나온다. */
const seoulToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });

const toMs = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const addDays = (d, n) => new Date(toMs(d) + n * 864e5).toISOString().slice(0, 10);
const wdOf = d => new Date(toMs(d)).getUTCDay();
const diff = (a, b) => Math.round((toMs(b) - toMs(a)) / 864e5);

/** '12월 8일 (화) 모레' — 가까운 날은 그 말로 부른다. */
function label(date, today) {
  const n = diff(today, date);
  const base = `${+date.slice(5, 7)}월 ${+date.slice(8, 10)}일 (${WD[wdOf(date)]})`;
  if (n === 0) return base + ' 오늘';
  if (n === 1) return base + ' 내일';
  if (n === 2) return base + ' 모레';
  if (n === -1) return base + ' 어제';
  return base + (n < 0 ? ` ${-n}일 전` : ` ${n}일 뒤`);
}

/*
 * 질문에 날짜 말이 있으면 그 범위를 돌려준다.
 *
 * 유사도만으로는 '이번 주에 뭐 있어?' 가 잘 안 된다. 색인에 날짜 글자를 넣지
 * 않았으니 '이번 주' 와 비슷한 글이 있을 수 없다. 그래서 날짜 말은 벡터가
 * 아니라 달력으로 푼다 — 그게 원래 달력이 하는 일이다.
 */
/*
 * 날짜 낱말은 홀로 서 있을 때만 날짜다.
 *
 * '주말농장', '내일채움공제' 처럼 날짜 말이 다른 낱말의 일부로 들어간 질문을
 * 날짜로 읽으면, 묻지도 않은 주말 일정을 들이민다. 한국어는 이름 뒤에 조사가
 * 붙으므로, 뒤가 조사·띄어쓰기·문장부호·끝이면 홀로 선 것으로 본다. 앞도
 * 마찬가지로 다른 한글 글자가 붙어 있으면 합쳐진 낱말로 본다('오늘내일').
 */
const L = '(?<![가-힣])';   // 앞에 한글이 붙지 않았다
// 뒤는 조사거나 띄어쓰기·문장부호·끝. 여러 글자 조사(부터·까지)를 문자 클래스에
// 넣으면 '주말부부' 의 '부' 한 글자에 걸린다. 그래서 갈래로 적는다.
const R = '(?=[\\s,.?!~·]|부터|까지|[은는이가을를의도만에랑과와로며]|$)';
const word = (...alts) => new RegExp(L + '(?:' + alts.join('|') + ')' + R);

function dateWindow(q, today) {
  const wd = wdOf(today);
  const mon = addDays(today, wd === 0 ? -6 : 1 - wd);   // 주의 시작은 월요일
  const span = (from, to) => ({ from, to });

  // 합쳐진 낱말이 먼저다. '내일모레' 는 내일이 아니라 모레고,
  // '다음 주말' 은 이번 주말이 아니라 다음 주의 주말이다.
  if (/내일\s*모레|모레\s*내일/.test(q)) return span(addDays(today, 2), addDays(today, 2));
  if (/(?:다음\s*주|내주)\s*말/.test(q)) return span(addDays(mon, 12), addDays(mon, 13));

  if (word('오늘', '금일').test(q)) return span(today, today);
  if (word('내일', '명일').test(q)) return span(addDays(today, 1), addDays(today, 1));
  if (word('모레').test(q)) return span(addDays(today, 2), addDays(today, 2));
  if (word('주말').test(q)) return span(addDays(mon, 5), addDays(mon, 6));
  if (word('다음\\s*주', '내주').test(q)) return span(addDays(mon, 7), addDays(mon, 13));
  if (word('이번\\s*주', '금주').test(q)) return span(mon, addDays(mon, 6));
  // '이번 달' 은 달이 끝날 때까지다. '한 달' 은 오늘부터 30일.
  if (word('이번\\s*달', '이달').test(q)) {
    const last = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7), 0)).toISOString().slice(0, 10);
    return span(today, last);
  }
  if (word('한\\s*달', '앞으로\\s*한\\s*달').test(q)) return span(today, addDays(today, 30));
  if (word('한\\s*주').test(q)) return span(mon, addDays(mon, 6));
  return null;
}

/** 색인 한 건을 사람이 읽을 한 덩어리로. offset 이 여기서 실제 날짜가 된다. */
function describe(d, today, n = null) {
  const bits = [(n ? `[${n}] ` : '') + `${d.kind}: ${d.title}`];
  if (d.when) {
    const w = [label(addDays(today, d.when.offset), today)];
    if (d.when.time) w.push(d.when.time);
    if (d.when.span > 1) w.push(`${d.when.span}일간`);
    bits.push('   때: ' + w.join(' · '));
  }
  if (d.who?.length) bits.push('   누구: ' + d.who.join(', '));
  if (d.place) bits.push('   곳: ' + d.place);
  if (d.memo) bits.push('   메모: ' + d.memo);
  return bits.join('\n');
}

module.exports = { WD, seoulToday, addDays, wdOf, diff, label, dateWindow, describe };
