/*
 * 시키는 말 한 줄 → 일정 초안.
 *
 *   "2/26 10시 치과 예약 추가"            → 일정
 *   "일본여행 일정 중 26일 0시 공항 도착 추가해줘" → 그 여행 계획표 한 줄
 *   "우유 사오기 할 일로 넣어 줘"           → 할 일
 *
 * ■ 여기서 끝나면 아무것도 바깥으로 나가지 않는다
 * 규칙으로 풀리는 문장은 네트워크를 쓰지 않는다. 가족 이름도, 여행 이름도,
 * 일정도 이 기기를 떠나지 않는다. 규칙이 막힌 문장만 api/parse 로 보내고,
 * 그때도 보내는 것은 **문장 하나와 오늘 날짜뿐**이다. 누가 가족인지, 어떤
 * 여행이 있는지는 보내지 않는다 — 그건 돌아온 낱말을 이 파일이 제 목록과
 * 맞춘다(resolve).
 *
 * ■ 날짜·시간 규칙을 kakao.js 에서 가져다 쓰는 이유
 * 같은 말을 두 군데서 다르게 읽으면, 같은 문장이 화면마다 다른 날짜가 된다.
 * 붙여넣기와 비서가 '내일 3시'를 다르게 읽을 이유가 없다.
 *
 * ■ 이 파일은 저장하지 않는다
 * 초안을 만들 뿐이다. 실제로 적는 일은 사람이 확인 단추를 누른 뒤 app.js 가
 * 한다. 모델에게 쓰기를 맡기지 않는다는 뜻이다 — 틀린 초안은 눈에 보이지만,
 * 몰래 적힌 일정은 보이지 않는다.
 */
import { addDays, diffDays } from './dates.js?v=6';
import { findDate, findTime, findPlace, findOwner } from './kakao.js?v=5';

/* ── 무엇을 시키는 말인가 ──────────────────────────────────────── */

// 적으라는 말. 끝에 붙는 '해 줘'·'주세요'는 선택이다.
const ADD = /(추가|등록|저장|넣어|넣자|넣기|잡아|잡자|만들어|적어|올려|넣어줘)/;
// 물어보는 말. 같은 문장에 둘 다 있으면 묻는 쪽으로 본다 —
// '내일 뭐 있는지 알려 줘'를 일정 추가로 읽으면 묻지도 않은 일정이 생긴다.
const ASK = /(알려|보여|찾아|궁금|뭐\s*(있|해|야)|무슨|무엇|언제|어디|누가|누구|몇\s*시|있어|있나|있는지|할까|될까|\?|？)/;
// 할 일(이슈)로 볼 말. 시각이 없을 때만 쓴다 — 시각이 있으면 일정이다.
const TODO = /(할\s*일|투두|해야\s*할|준비물|챙기|잊지|사\s*(오|와|야)|사다)/;

/** 'add' = 적으라는 말, 'ask' = 묻는 말. */
export function intent(text) {
  const t = String(text || '');
  if (!ADD.test(t)) return 'ask';
  if (ASK.test(t)) return 'ask';
  return 'add';
}

/* ── 여행 찾기 ─────────────────────────────────────────────────── */

/**
 * 문장 안에서 여행 이름을 찾는다.
 *
 * 여행 제목은 '🧳 제주 가족여행' 처럼 꾸밈이 붙어 있다. 사람은 '제주여행'
 * 이라고만 적으므로, 꾸밈을 떼어 낸 알맹이로 맞춘다. 맞은 뒤에는 뒤에 붙은
 * 한글까지 한 낱말로 보아('일본'+'여행') 제목에서 통째로 지운다.
 */
export function findTrip(text, trips) {
  const t = String(text || '');
  for (const trip of trips || []) {
    for (const n of [trip.title, trip.destination]) {
      const core = String(n || '').replace(/[\s🧳]/g, '').replace(/가족여행$|여행$/, '');
      if (core.length < 2) continue;
      const i = t.indexOf(core);
      if (i < 0) continue;
      let j = i + core.length;
      while (j < t.length && /[가-힣]/.test(t[j])) j++;
      // 띄어 쓴 '간사이 가족여행'도 한 이름이다. 붙여 쓴 '간사이여행'은 위 줄이 이미 먹었다.
      const tail = t.slice(j).match(/^\s*(가족여행|여행)/);
      if (tail) j += tail[0].length;
      return { trip, raw: t.slice(i, j) };
    }
  }
  return null;
}

/**
 * 여행 기간 안에서 '26일' 이 며칟날인지 고른다.
 *
 * 그냥 '26일'만 적으면 날짜 규칙은 이번 달이나 다음 달로 본다. 여행 이야기
 * 중이면 그 여행 기간 안의 26일이 맞다 — 2월 여행에 12월 26일을 넣어 두면
 * 사람은 자기가 잘못 적은 줄 안다.
 */
function dayInTrip(text, trip) {
  const m = String(text).match(/(?<![\d월])(\d{1,2})\s*일(?!\s*(?:동안|간|째|차))/);
  if (!m) return null;
  const d = +m[1];
  const n = Math.min(60, Math.max(0, diffDays(trip.startDate, trip.endDate)));
  for (let k = 0; k <= n; k++) {
    const date = addDays(trip.startDate, k);
    if (+date.slice(8, 10) === d) return date;
  }
  return null;
}

/**
 * '2일차' 는 그 여행의 둘째 날이다.
 *
 * 계획표가 1일차·2일차로 적혀 있어서 사람도 그렇게 말한다. 날짜 규칙에 맡기면
 * '2일' 만 보고 이번 달 2일로 읽는다 — 1월 31일에 떠나는 여행에 1월 2일이 들어가고,
 * 사람은 자기가 잘못 적은 줄 안다. 기간 밖이면(7일 여행의 '9일차') 비워 두고
 * 넘긴다. 억지로 맞춘 날짜보다 못 읽었다고 말하는 쪽이 낫다.
 */
function nthDayOfTrip(text, trip) {
  const m = String(text).match(/(\d{1,2})\s*일\s*(?:차|째)/);
  if (!m) return null;
  const k = +m[1] - 1;
  const n = Math.min(60, Math.max(0, diffDays(trip.startDate, trip.endDate)));
  // 기간 밖이면 날짜는 비우고 말만 걷어낸다 — '2일차'를 '2일'로 읽어 엉뚱한 날에
  // 꽂는 것보다, 못 읽었다고 말하고 사람이 고치게 하는 쪽이 낫다.
  return { date: k >= 0 && k <= n ? addDays(trip.startDate, k) : null, raw: m[0] };
}

/* ── 제목 뽑기 ─────────────────────────────────────────────────── */

/** 날짜·시간·여행 이름과 '추가해 줘' 같은 심부름말을 걷어낸 나머지. */
function titleOf(text, strip) {
  let t = String(text || '');
  for (const r of strip) if (r) t = t.split(r).join(' ');
  t = t
    .replace(/(일정|스케줄|캘린더|달력|할\s*일|투두)\s*(에|에다|으로|로|을|를|은|는)?/g, ' ')
    .replace(/(추가|등록|저장)\s*(해\s*줘|해\s*주세요|해\s*주라|해|하자|할래|좀)?/g, ' ')
    .replace(/(넣어|넣자|넣기|잡아|잡자|만들어|적어|올려)\s*(줘|주세요|주라|놔|둬|둬요|두자)?/g, ' ')
    .replace(/(가운데|중에서|중에|중)\s/g, ' ')
    .replace(/[~\-–]|부터|까지/g, ' ')
    .replace(/\s+/g, ' ').trim()
    .replace(/^[,.\s·에의]+|[,.\s·]+$/g, '')
    .trim();
  return t.slice(0, 50);
}

/* ── 초안 만들기 ───────────────────────────────────────────────── */

/**
 * 한 줄 → 초안. 못 알아들은 자리는 비워 두고 `missing` 에 적는다.
 *
 * @param {string} text  사람이 적은 한 줄
 * @param {{today:string, members:Array, viewer:string, trips:Array}} ctx
 * @returns {object|null}
 */
export function draft(text, ctx) {
  const t = String(text || '').trim();
  if (!t) return null;
  const { today, members = [], viewer = '', trips = [] } = ctx || {};

  const tr = findTrip(t, trips);
  const d = findDate(t, today);
  const tm = findTime(t);

  // 여행 이야기면 날짜를 그 여행 기간 안에서 다시 고른다(위 dayInTrip 설명 참조).
  let date = d?.date || null;
  let guessed = !!d?.guessed;
  let nth = null;
  if (tr) {
    nth = nthDayOfTrip(t, tr.trip);
    const inTrip = dayInTrip(t, tr.trip);
    if (nth) { date = nth.date; guessed = false; }
    else if (inTrip) { date = inTrip; guessed = false; }
    else if (!date) { date = tr.trip.startDate; guessed = true; }
  }

  // '2일차'를 날짜 규칙의 '2일'보다 먼저 걷어낸다. 뒤에 걷으면 '차' 한 글자가 제목에 남는다.
  const strip = [nth?.raw, d?.raw, tm?.start?.raw, tm?.end?.raw, tr?.raw];

  /*
   * 장소는 날짜·시간을 걷어낸 글에서 찾는다.
   *
   * '…에서' 앞 두 낱말을 장소로 보는 규칙이라, 날짜·시간이 그대로 있으면
   * '저녁 7시 튼튼치과에서' 의 장소가 '7시 튼튼치과' 가 된다. 그 이름으로
   * 장소가 하나 새로 생기고, 다음에 같은 곳을 적으면 또 하나 생긴다.
   */
  const bare = strip.reduce((acc, r) => (r ? acc.split(r).join(' ') : acc), t);
  const place = findPlace(bare);
  const title = titleOf(t, [...strip, place && `${place}에서`, place]);

  const timed = !!tm?.start;
  const kind = !timed && TODO.test(t) ? 'todo' : 'event';

  /*
   * 날짜를 안 적은 할 일은 오늘로 본다.
   *
   * '우유 사오기 할 일로 넣어 줘' 에 날짜를 물으러 서버까지 다녀오는 것은
   * 과하다 — 돈이 들고 느리고, 문장이 기기를 떠난다. 오늘로 놓고 '확인해
   * 주세요' 를 붙이면, 틀렸을 때 사람이 카드에서 바로 본다.
   */
  if (!date && kind === 'todo') { date = today; guessed = true; }

  const missing = [];
  if (!title) missing.push('title');
  if (!date) missing.push('date');

  return {
    kind,                                   // 'event' | 'todo'
    title: title || '',
    date,
    startTime: tm?.start?.time || null,
    endTime: tm?.end?.time || null,
    place: place || '',
    ownerId: findOwner(t, members, viewer) || viewer,
    tripId: tr ? tr.trip.id : null,
    tripTitle: tr ? tr.trip.title : '',
    memo: '',
    // 알아서 메운 자리. 화면에서 '확인해 주세요' 표시를 붙이는 데 쓴다.
    guessedDate: guessed,
    guessedTime: !!tm?.start?.guessed,
    missing,
    source: 'rules',
    raw: t,
  };
}

/**
 * 서버가 돌려준 낱말을 이 기기의 목록과 맞춘다.
 *
 * 서버는 가족이 누구인지, 어떤 여행이 있는지 모른다. 그래서 '엄마', '일본여행'
 * 같은 **낱말**만 돌려주고, 그 낱말이 누구이고 어느 여행인지는 여기서 정한다.
 * 가족 명단이 바깥으로 나가지 않게 하는 값이다.
 */
export function resolve(raw, ctx) {
  const { today, members = [], viewer = '', trips = [] } = ctx || {};
  const pick = v => (typeof v === 'string' && v.trim() ? v.trim() : null);

  const tr = raw.trip ? findTrip(String(raw.trip), trips) : null;
  let date = /^\d{4}-\d{2}-\d{2}$/.test(raw.date || '') ? raw.date : null;
  if (!date && tr) date = tr.trip.startDate;

  const who = pick(raw.who);
  const owner = who ? findOwner(who, members, viewer) : null;

  const time = /^\d{2}:\d{2}$/.test(raw.time || '') ? raw.time : null;
  const kind = raw.action === 'todo' || (!time && TODO.test(String(raw.title || ''))) ? 'todo' : 'event';

  const title = String(pick(raw.title) || '').slice(0, 50);
  const missing = [];
  if (!title) missing.push('title');
  if (!date) missing.push('date');

  return {
    kind,
    title,
    /*
     * 못 읽은 날짜를 오늘로 메우지 않는다.
     *
     * '크리스마스 즈음' 처럼 두루뭉술한 말은 모델도 날짜를 못 박는다. 그때
     * 오늘을 적어 두면 카드에는 날짜가 보이는데 등록 단추는 꺼져 있어, 사람이
     * 무엇이 잘못됐는지 알 수 없다. 못 읽었으면 못 읽었다고 보여 주고
     * '고쳐서 등록' 으로 넘긴다.
     *
     * 규칙 쪽(draft)은 다르다 — 거기서 날짜가 없다는 것은 날짜 말이 아예
     * 없었다는 뜻이라, 할 일이면 오늘로 두는 편이 맞다.
     */
    date,
    startTime: time,
    endTime: /^\d{2}:\d{2}$/.test(raw.endTime || '') ? raw.endTime : null,
    place: String(pick(raw.place) || '').slice(0, 40),
    ownerId: owner || viewer,
    tripId: tr ? tr.trip.id : null,
    tripTitle: tr ? tr.trip.title : '',
    memo: String(pick(raw.memo) || '').slice(0, 80),
    // 여행 시작일로 메운 경우에만 '확인해 주세요'. 아예 못 읽었을 때는
    // 날짜 칸 자체가 '못 알아들었어요' 라서 표를 또 붙일 자리가 없다.
    guessedDate: !!date && !/^\d{4}-\d{2}-\d{2}$/.test(raw.date || ''),
    guessedTime: false,
    missing,
    source: 'model',
    raw: String(raw.raw || ''),
  };
}
