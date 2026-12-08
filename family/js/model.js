// 가족 온톨로지(데이터 모델)와 데모 데이터.
//
//  Family 1 ─ * Member            (family.memberIds, member.familyId)
//  Event  * ─ 1 Member(담당자)     (event.ownerId)
//  Event  * ─ * Member(참석자)     (event.attendeeIds)
//  Event  * ─ 0..1 Place          (event.placeId)
//  Event  * ─ 0..1 RecurrenceRule (event.recurrenceRuleId)
//  Issue  * ─ 0..1 Member / Event (issue.ownerId, issue.eventId) + 날짜(issue.date)
//  Event/Issue/Post/Guestbook * ─ 1 Source (sourceId: 직접 입력, 캘린더 가져오기, 데모 …)
//  모든 항목에 visibility: 'family'(가족 전체) | 'private'(본인만) — 나중에 권한 기능과 연결
//
// 일정(Event) = 언제·어디서 무엇을 하는지. 이슈(Issue) = 그날 기억·준비할 것.
import * as L from './lunar.js?v=1';

import { addDays, weekday, diffDays, startOfWeek, DAYCODES } from './dates.js?v=6';

export const SCHEMA_VERSION = 1;

// ───────── 들어오는 데이터 검증 ─────────
// 가져오기 링크·캘린더 파일·동기화 서버·기기 저장소에서 읽은 데이터는 화면에 쓰기 전에 clean() 을 거친다.
//  - 사람이 쓴 글(FREE_TEXT)은 그대로 두고, 화면에 넣을 때 esc() 로 처리한다.
//  - 그 밖의 값(id·날짜·시간·종류 …)에서는 HTML·속성을 깨뜨릴 수 있는 문자를 지운다.
//  - 사진은 기기에서 만든 data:image 만, 색은 #hex 만 받는다.
const FREE_TEXT = new Set(['title', 'memo', 'move', 'text', 'hint', 'name', 'displayName', 'roleLabel', 'label', 'bgm', 'destination', 'changes', 'reason', 'prize',
  'place', 'location', 'qty', 'raw', 'line', 'url', 'lastImportFile', 'externalUid', 'uid', 'email', 'summary', 'description']);
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UNSAFE = /[<>"'`&\\\u0000-\u001f\u007f]/;
const UNSAFE_G = new RegExp(UNSAFE.source, 'g');
const PHOTO_OK = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const COLOR_OK = /^#[0-9a-fA-F]{3,8}$/;
export const ID_OK = /^[A-Za-z0-9_:.@-]{1,80}$/;

/** 값을 제자리에서 정리해 돌려준다(객체·배열은 같은 참조 유지). */
export function clean(v, key = '', depth = 0) {
  if (v === null || v === undefined || typeof v === 'boolean') return v ?? null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    if (key === 'photo') return v.length <= 3e6 && PHOTO_OK.test(v) ? v : null;
    if (key === 'color') return COLOR_OK.test(v) ? v : '#FF8FB8';
    if (FREE_TEXT.has(key)) return v.length > 20000 ? v.slice(0, 20000) : v;
    const t = UNSAFE.test(v) ? v.replace(UNSAFE_G, '') : v;
    return t.length > 200 ? t.slice(0, 200) : t;
  }
  if (typeof v !== 'object' || depth > 12) return null;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) v[i] = clean(v[i], key, depth + 1);
    return v;
  }
  for (const k of Object.keys(v)) {
    if (BAD_KEYS.has(k) || UNSAFE.test(k)) { delete v[k]; continue; }
    v[k] = clean(v[k], k, depth + 1);
  }
  return v;
}
/** 목록에서 id 가 올바른 객체만 남긴다. */
export const validItems = list => (Array.isArray(list) ? list.filter(x => x && typeof x === 'object' && !Array.isArray(x) && typeof x.id === 'string' && ID_OK.test(x.id)) : []);

/**
 * 쌓이기만 하는 목록에 더해 넣는다 — 같은 id 는 하나로, 지우는 일은 없다.
 *
 * 낡은 버전을 돌리는 기기는 아직 스티커를 '가족' 한 줄 안에 담아 보낸다.
 * 그 줄을 그대로 믿고 갈아 끼우면 방금 준 스티커가 지워진다. 그래서 받으면
 * 버리지 않고 합치기만 한다. 누가 늦게 보냈든 스티커는 사라지지 않는다.
 */
export function absorb(list, incoming) {
  const out = validItems(list);
  const seen = new Set(out.map(x => x.id));
  for (const x of validItems(incoming)) if (!seen.has(x.id)) { seen.add(x.id); out.push(x); }
  return out.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
}

export const newId = p => `${p}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/**
 * 지내는 곳 — 그 사람이 언제 어디에 묶여 있는지.
 *
 * 이건 '사실'이다. 판단이 아니다.
 *   사실 — 아빠는 월·화·수에 서울 대학원에 있다. 2027년 2월까지.
 *   판단 — 그러니 수요일 낮 병원은 엄마가 간다.
 * 둘을 섞어 '병원은 엄마 담당'이라고 적어 두면, 학기가 끝나는 순간 전부 틀린 기록이 된다.
 * 그래서 사실만 저장하고, 담당자는 쓸 때마다 다시 따진다(app.js 의 suggestOwner).
 *
 * out  — 그 지역에 없다. 못 간다.
 * tied — 있지만 그 시간엔 묶여 있다(온라인 수업 등).
 */
export const AWAY_KINDS = [
  { k: 'out', l: '그 지역에 없어요' },
  { k: 'tied', l: '있지만 그 시간엔 묶여요' },
];

/**
 * 기록과 기록을 잇는 관계.
 *
 * 가족의 기록은 따로 떨어져 있을 때보다 이어졌을 때 쓸모가 있다 —
 * 이 글은 그 여행의 하루였고, 이 준비물은 저 일정 때문이었고,
 * 올해 생일 사진은 작년 생일 사진에 이어진다.
 *
 * 표를 서른 개로 쪼개는 대신 '관계도 기록 한 줄'로 둔다. 동기화 장치가 그대로 쓰인다.
 * id 를 from·관계·to 로 못 박아서, 두 기기가 같은 연결을 동시에 만들어도 한 줄로 합쳐진다
 * (칭찬 공감 rx_<글>.<사람> 과 같은 수법).
 */
export const RELS = [
  { k: 'PART_OF', l: '여행에 묶임', rl: '이 여행의 기록' },
  { k: 'ABOUT', l: '이 일정 이야기', rl: '이 일정의 기록' },
  { k: 'FOLLOWS', l: '이어지는 이야기', rl: '여기서 이어짐' },
  { k: 'PREPARES', l: '이걸 위한 준비', rl: '준비한 것' },
  { k: 'SAME_AS', l: '같은 일', rl: '같은 일' },
];
/** 두 기기가 같은 연결을 만들어도 한 줄이 되도록, 이름을 내용으로 정한다. */
export const linkId = (from, rel, to) => `lk_${from}.${rel}.${to}`;

/**
 * 원본이 있는 곳 — '자리표'.
 *
 * 이 앱에 담기는 사진은 작게 줄인 미리보기다. 원본은 각자의 사진첩·클라우드에 그대로 있다.
 * 그래서 기록마다 '원본이 어디 있고, 어떤 단서로 찾는지'를 적어 둔다.
 * 사진 10만 장에서 찾는 일과, '속초 앨범 2026-05-04 오후'를 펴는 일은 다른 일이다.
 */
export const TRACE_WHERE = [
  { k: 'iphone', l: '아이폰 사진첩' },
  { k: 'icloud', l: 'iCloud 공유앨범' },
  { k: 'google', l: '구글포토' },
  { k: 'kakao', l: '카톡방' },
  { k: 'drive', l: '드라이브·클라우드' },
  { k: 'disk', l: '외장하드·PC' },
  { k: 'paper', l: '종이·실물' },
];

/** 글에 남기는 공감 — 한 사람이 글마다 하나만 고른다. */
export const REACTIONS = [
  { k: 'heart', e: '❤️', l: '사랑해요' },
  { k: 'up', e: '👍', l: '좋아요' },
  { k: 'check', e: '✅', l: '봤어요' },
  { k: 'cry', e: '😢', l: '속상해요' },
];

export const MOODS = [
  { k: 'happy', e: '😊', l: '좋아요' },
  { k: 'excited', e: '🤩', l: '신나요' },
  { k: 'calm', e: '😌', l: '평온해요' },
  { k: 'focused', e: '🧐', l: '집중 중' },
  { k: 'tired', e: '😪', l: '피곤해요' },
  { k: 'sad', e: '🥲', l: '울적해요' },
  { k: 'sick', e: '🤒', l: '아파요' },
];
export const ACTS = [
  { k: 'busy', l: '작업 중', e: '✏️' },
  { k: 'rest', l: '휴식 중', e: '☕' },
  { k: 'done', l: '오늘 할 일 끝!', e: '⭐' },
  { k: 'out', l: '외출 중', e: '👟' },
];
export const ISSUE_TYPES = [
  { k: 'prep', l: '준비', e: '🎒' },
  { k: 'notice', l: '전달 사항', e: '📢' },
  { k: 'caution', l: '주의 사항', e: '⚠️' },
  { k: 'memo', l: '가족 메모', e: '📝' },
];
export const PRIORITY = [
  { k: 'high', l: '중요' },
  { k: 'normal', l: '보통' },
  { k: 'low', l: '낮음' },
];
export const EVENT_STATUS = [
  { k: 'confirmed', l: '확정' },
  { k: 'tentative', l: '미정' },
  { k: 'cancelled', l: '취소됨' },
];
export const VISIBILITY = [
  { k: 'family', l: '가족 전체' },
  { k: 'private', l: '본인만' },
];
/** 칭찬 스티커로 고를 수 있는 그림 */
export const PRAISE = ['⭐', '🌟', '💖', '🍀', '🏅', '🌈', '🐤', '🍪'];

export const FREQS = [
  { k: '', l: '반복 안 함' },
  { k: 'DAILY', l: '매일' },
  { k: 'WEEKLY', l: '매주' },
  { k: 'MONTHLY', l: '매월' },
  { k: 'YEARLY', l: '매년' },
  { k: 'LUNAR_YEARLY', l: '음력 매년 (생신·기일)' },
];

// 방 꾸미기: 방 그림(Higgsfield 생성 이미지 또는 SVG 대체 그림) 주변 배경과 스티커.
export const BACKDROPS = [
  { k: 'pinkDots', l: '핑크 도트' },
  { k: 'lavStripes', l: '라벤더 줄무늬' },
  { k: 'skyClouds', l: '하늘 구름' },
  { k: 'creamHearts', l: '크림 하트' },
  { k: 'mintCheck', l: '민트 체크' },
];
export const STICKERS = [
  { k: 'star', e: '⭐', l: '별' }, { k: 'heart', e: '💖', l: '하트' }, { k: 'rainbow', e: '🌈', l: '무지개' },
  { k: 'cloud', e: '☁️', l: '구름' }, { k: 'ribbon', e: '🎀', l: '리본' }, { k: 'bear', e: '🧸', l: '곰인형' },
  { k: 'tulip', e: '🌷', l: '튤립' }, { k: 'note', e: '🎵', l: '음표' }, { k: 'sparkle', e: '✨', l: '반짝' },
  { k: 'cake', e: '🍰', l: '케이크' },
];
// 스티커 자리(방 그림 위 %, 고정 슬롯). 고른 순서대로 채운다.
export const STICKER_SLOTS = [[12, 14], [86, 12], [8, 52], [92, 48], [20, 86], [80, 88], [50, 6], [96, 74]];

export const BOARD_KINDS = [
  { k: 'buy', l: '살 것', e: '🛒' },
  { k: 'prep', l: '준비할 것', e: '🎒' },
];

export const SOURCES_BASE = [
  { id: 'src_manual', kind: 'manual', label: '직접 입력' },
  { id: 'src_demo', kind: 'demo', label: '데모(예시)' },
  // 확장 예정: { kind: 'ics-import' } (구현), { kind: 'kakao-paste' } (카톡 복사 텍스트 → 일정 후보, 미구현)
];

function baseMembers() {
  return [
    {
      id: 'm_dad', familyId: 'fam_1', role: 'dad', roleLabel: '아빠', displayName: '아빠',
      color: '#4FA3E3', floor: 4,
      space: { kind: 'school', name: '대학원 연구실' },
      avatar: 'dad',
      status: null,
      room: { backdrop: 'mintCheck', stickers: ['star', 'note'] },
      bgm: '',
    },
    {
      id: 'm_mom', familyId: 'fam_1', role: 'mom', roleLabel: '엄마', displayName: '엄마',
      color: '#9B7BE0', floor: 3,
      space: { kind: 'office', name: '엄마의 사무실' },
      avatar: 'mom',
      status: null,
      room: { backdrop: 'lavStripes', stickers: ['tulip', 'sparkle'] },
      bgm: '',
    },
    {
      id: 'm_kid', familyId: 'fam_1', role: 'kid', roleLabel: '딸', displayName: '콩이',
      color: '#FF6FA3', floor: 2,
      space: { kind: 'daycare', name: '콩이의 어린이집' },
      avatar: 'kid',
      status: null,
      room: { backdrop: 'skyClouds', stickers: ['rainbow', 'bear', 'star'] },
      bgm: '',
    },
  ];
}

function baseState() {
  const now = new Date().toISOString();
  const members = baseMembers();
  return {
    schemaVersion: SCHEMA_VERSION,
    meta: { createdAt: now, updatedAt: now, storage: 'local', demo: false },
    family: {
      id: 'fam_1', name: '우리 가족', timezone: 'Asia/Seoul',
      memberIds: members.map(m => m.id),
      lobbyRoom: { backdrop: 'pinkDots', stickers: ['heart', 'cloud'] },
      // 칭찬 스티커 판의 '설정'만 여기 둔다 — 목표 개수와 보상 이름.
      // 스티커와 받은 보상은 S.praise · S.prizes 로 따로 나갔다(아래 migrate 참고).
      rewards: { goal: 10, prize: '' },
      // 나중에 계정·초대 기능을 붙일 자리. 지금은 비어 있다.
      accounts: [], invites: [],
    },
    members,
    places: [],
    recurrenceRules: [],
    sources: SOURCES_BASE.map(s => ({ ...s })),
    events: [],
    issues: [],
    posts: [],
    guestbook: [],
    trips: [],      // 여행 계획: { id, title, startDate, endDate, destination, memberIds, plan:[{id,date,time,title,memo,place,move,lat,lng}], eventId, ... }
    activity: [],   // 가족 소식(변경 내역): { id, at, by, kind, targetId, text }
    tripComments: [], // 여행 댓글: { id, tripId, authorId, text, createdAt, visibility }
    postComments: [], // 글 댓글: { id, postId, authorId, text, createdAt, visibility }
    // 글 공감: { id:'rx_<글id>.<사람id>', postId, memberId, kind, at }
    // 한 사람이 글마다 하나만 — id 를 사람·글로 정해 두면 두 기기에서 동시에 눌러도 한 줄로 합쳐진다.
    postReactions: [],
    // 기록과 기록을 잇는 줄: { id:'lk_<from>.<관계>.<to>', from, rel, to, at, by }
    // 표를 늘리지 않고 관계를 갖는 방법이다. 자세한 건 RELS 설명 참고.
    links: [],
    // 디스코드 전용 채널에서 건너온 소식 한 줄:
    // { id:'dc_<메시지번호>', msgId, channelId, name, text, at, ackBy, ackAt, ackedAt }
    // ackBy 는 앱에서 '확인했어요'를 누른 사람, ackedAt 은 서버가 디스코드에 표시까지 마친 시각.
    relays: [],
    praise: [],  // 칭찬 스티커 한 장: { id, memberId, emoji, reason, by, at }
    prizes: [],  // 받은 보상 한 번: { id, prize, count, at }
    boardItems: [], // 살 것·준비할 것: { id, title, kind:'buy'|'prep', qty, ownerId, tripId, dueDate, done, ... }
    candidates: [], // 카톡 붙여넣기 등에서 만든 '일정 후보'(확인 전) 자리. 아직 생성 기능 없음.
    sync: {
      apple: { mode: 'manual-ics', lastImportAt: null, lastImportFile: null, lastImportCount: 0, lastExportAt: null },
    },
  };
}


/** 처음 상태로 되돌리되, 사용자가 고정(📌)한 일정과 그 반복 규칙·장소는 남긴다. */
export function emptyState(prev) {
  const S = baseState();
  if (prev) {
    const keep = (prev.events || []).filter(e => e.pinned && e.sourceId !== 'src_demo');
    S.events = keep;
    S.recurrenceRules = (prev.recurrenceRules || []).filter(r => keep.some(e => e.recurrenceRuleId === r.id));
    S.places = (prev.places || []).filter(p => keep.some(e => e.placeId === p.id));
  }
  return S;
}

/**
 * 오늘을 기준으로 데모 일정을 만든다. 모든 항목은 sourceId 'src_demo' 로 표시된다.
 *
 * ■ 전부 가상이다
 * 이름·장소·일정 어느 것도 실제 가족의 것이 아니다. 공개 저장소에 올라가는 파일이라
 * 실제 기록은 한 줄도 넣지 않는다. 실제 일정은 기기 저장소와 가족 서버에만 있다.
 *
 * ■ 왜 이만큼 많은가
 * 기능을 눈으로 보려면 데이터가 그 기능을 건드릴 만큼은 있어야 한다. 일정이 세 건이면
 * 달력이 비어 보이고, 여행이 하나면 지도가 늘 같은 자리만 비춘다. 지난 날·오늘·다음
 * 주·두 달 뒤가 고루 있어야 다가오는 일정, 반복, 여행 지도, 기록 잇기가 다 제 모습으로
 * 나온다.
 *
 * ■ 여행 계획에 좌표가 박혀 있는 이유
 * 지도는 장소 이름을 data/places-geo.json 에서 찾아 핀을 찍지만 그 파일은 늦게 읽힌다.
 * 예시 여행만은 사전이 오기 전에도 지도가 보이도록 좌표를 함께 적어 둔다. 손으로 쓴
 * 값이 아니라 scripts/build-places.mjs 가 받아 둔 값을 그대로 옮긴 것이다.
 */
export function demoState(T) {
  const S = baseState();
  S.meta.demo = true;
  const now = new Date().toISOString();
  const D = n => addDays(T, n);
  const ALL = ['m_dad', 'm_mom', 'm_kid'];

  // 장소 — 별칭(aka)을 함께 둔다. '소아과'라고만 적어도 같은 곳으로 찾아진다.
  const place = (id, name, aka = []) => (S.places.push({ id, name, aka }), id);
  const pDay = place('pl_day', '해님어린이집', ['어린이집', '해님']);
  const pSem = place('pl_sem', '대학원 세미나실', ['세미나실', '연구실']);
  const pDen = place('pl_den', '튼튼치과', ['치과']);
  const pGma = place('pl_gma', '할머니 댁', ['외가', '할머니집']);
  const pRes = place('pl_res', '동네 파스타집', ['파스타집']);
  const pLib = place('pl_lib', '구립도서관', ['도서관']);
  const pPia = place('pl_pia', '소리피아노학원', ['피아노학원', '피아노']);
  const pHos = place('pl_hos', '해맑은소아과', ['소아과', '병원']);
  const pPark = place('pl_park', '하늘공원', ['공원']);
  const pPho = place('pl_pho', '동네 사진관', ['사진관']);
  const pGym = place('pl_gym', '구민체육관 수영장', ['수영장', '체육관']);

  // 지내는 곳 — 사실만 적는다. 요일은 숫자(0=일), '묶여요'는 그 시간엔 못 움직인다는 뜻이다.
  S.members.find(m => m.id === 'm_dad').away = [
    { id: newId('aw'), kind: 'tied', days: [1, 2, 3], from: '09:00', to: '18:00',
      label: '대학원 수업·연구실', where: '서울', until: D(400) },
  ];

  const ev = (o) => S.events.push({
    id: newId('ev'), endDate: o.startDate, startTime: null, endTime: null, allDay: false, timeUnset: false,
    placeId: null, attendeeIds: [o.ownerId], memo: '', status: 'confirmed', sourceId: 'src_demo',
    externalUid: null, recurrenceRuleId: null, exDates: [], visibility: 'family',
    createdBy: o.ownerId, createdAt: now, updatedAt: now, ...o,
  }) && S.events[S.events.length - 1].id;

  const rule = (o) => (S.recurrenceRules.push({ id: newId('rr'), interval: 1, byDay: [], until: null, count: null, ...o }),
    S.recurrenceRules[S.recurrenceRules.length - 1].id);

  // ── 되풀이되는 일 ─────────────────────────────────────────────
  // 이번 주 월요일에서 시작하게 둔다. 달력을 열면 반복이 바로 보인다.
  const mon = addDays(T, -((weekday(T) + 6) % 7));
  const eSem = ev({ title: '랩 세미나', startDate: mon, startTime: '10:00', endTime: '12:00',
    ownerId: 'm_dad', placeId: pSem, memo: '발표 20분 + 질의응답',
    recurrenceRuleId: rule({ freq: 'WEEKLY', byDay: ['MO'], until: D(120) }) });
  ev({ title: '콩이 피아노 학원', startDate: addDays(mon, 2), startTime: '16:00', endTime: '16:50',
    ownerId: 'm_mom', attendeeIds: ['m_mom', 'm_kid'], placeId: pPia,
    recurrenceRuleId: rule({ freq: 'WEEKLY', byDay: ['TU', 'TH'], until: D(150) }) });
  ev({ title: '콩이 수영 강습', startDate: addDays(mon, 5), startTime: '11:00', endTime: '11:50',
    ownerId: 'm_dad', attendeeIds: ['m_dad', 'm_kid'], placeId: pGym,
    recurrenceRuleId: rule({ freq: 'WEEKLY', byDay: ['SA'], until: D(90) }) });
  ev({ title: '분리수거 내놓기', startDate: addDays(mon, 6), startTime: '20:00', endTime: '20:20',
    ownerId: 'm_dad', recurrenceRuleId: rule({ freq: 'WEEKLY', byDay: ['SU'], until: D(200) }) });

  // ── 지난 날 ──────────────────────────────────────────────────
  const ePho = ev({ title: '가족사진 촬영', startDate: D(-12), startTime: '14:00', endTime: '15:30',
    ownerId: 'm_mom', attendeeIds: ALL, placeId: pPho, memo: '옷 맞춰 입기' });
  ev({ title: '엄마 건강검진', startDate: D(-7), startTime: '08:00', endTime: '11:00',
    ownerId: 'm_mom', memo: '전날 저녁부터 금식' });
  ev({ title: '엄마 팀 워크숍', startDate: D(-2), allDay: true, ownerId: 'm_mom' });

  // ── 오늘 ────────────────────────────────────────────────────
  ev({ title: '콩이 하원 픽업', startDate: T, startTime: '18:30', endTime: '19:00',
    ownerId: 'm_mom', attendeeIds: ['m_mom', 'm_kid'], placeId: pDay });

  // ── 다가오는 일 ──────────────────────────────────────────────
  const eDen = ev({ title: '치과 진료', startDate: D(1), startTime: '15:00', endTime: '16:00',
    ownerId: 'm_mom', attendeeIds: ['m_mom', 'm_kid'], placeId: pDen, memo: '콩이 정기 검진' });
  ev({ title: '할머니 댁 방문', startDate: D(2), timeUnset: true, ownerId: 'm_dad',
    attendeeIds: ALL, placeId: pGma, status: 'tentative', memo: '시간은 토요일에 정하기' });
  ev({ title: '논문 초안 제출 마감', startDate: D(3), allDay: true, ownerId: 'm_dad' });
  ev({ title: '가족 외식', startDate: D(5), startTime: '19:00', endTime: '20:30',
    ownerId: 'm_mom', attendeeIds: ALL, placeId: pRes });
  ev({ title: '도서관 책 반납', startDate: D(6), timeUnset: true, ownerId: 'm_dad', placeId: pLib });
  const eShot = ev({ title: '콩이 예방접종', startDate: D(8), startTime: '10:30', endTime: '11:00',
    ownerId: 'm_mom', attendeeIds: ['m_mom', 'm_kid'], placeId: pHos, memo: '접종 수첩 챙기기' });
  ev({ title: '어린이집 학부모 상담', startDate: D(9), startTime: '17:00', endTime: '17:30',
    ownerId: 'm_dad', placeId: pDay });
  ev({ title: '아빠 학회 발표', startDate: D(12), endDate: D(13), allDay: true,
    ownerId: 'm_dad', memo: '부산 · 1박' });
  const eBday = ev({ title: '🎂 콩이 생일', startDate: D(16), startTime: '18:00', endTime: '20:00',
    ownerId: 'm_mom', attendeeIds: ALL, memo: '집에서 조촐하게' });
  ev({ title: '아빠 중간 심사', startDate: D(27), startTime: '14:00', endTime: '16:00',
    ownerId: 'm_dad', placeId: pSem });
  ev({ title: '가족 나들이', startDate: D(34), timeUnset: true, ownerId: 'm_dad',
    attendeeIds: ALL, placeId: pPark, status: 'tentative' });
  ev({ title: '엄마 자격증 시험', startDate: D(41), startTime: '09:00', endTime: '12:00', ownerId: 'm_mom' });

  /*
   * 어른들 생신은 음력으로 센다.
   *
   * 음력 생신은 해마다 양력 날짜가 바뀐다. 양력 날짜 하나를 적어 두면 이듬해부터
   * 어긋나고, 그걸 눈치채는 건 대개 생신 다음 날이다. 그래서 LUNAR_YEARLY 규칙으로
   * 두어 기준일의 음력 월·일을 해마다 다시 양력으로 옮긴다(아래 expand 참고).
   *
   * 기준일을 지난해에서 잡는 까닭은, 올해 생신이 아직 안 지났어도 올해분부터
   * 펼쳐지게 하려는 것이다. 다가오는 생신 하나는 늘 보이도록 오늘에서 열흘 뒤를
   * 음력으로 바꿔 쓴다 — 데모를 언제 열어도 '곧 생신'이 한 건은 있다.
   *
   * 음력을 못 쓰는 브라우저(L.available() === false)에서는 기준일 하나만 보인다.
   * 그때는 아예 넣지 않는 쪽이 낫다 — 엉뚱한 해의 날짜가 달력에 박히기 때문이다.
   */
  const bday = (title, ownerId, base, note) => {
    if (!base) return;
    ev({ title, startDate: base, allDay: true, ownerId, attendeeIds: ALL, memo: note,
      recurrenceRuleId: rule({ freq: 'LUNAR_YEARLY' }) });
  };
  const Y = +T.slice(0, 4);
  const soon = L.toLunar(D(10));
  bday('🎂 친정아버지 생신', 'm_mom', soon ? D(10) : null,
    soon ? `음력 ${soon.month}월 ${soon.day}일` : '');
  bday('🎂 아버님 생신', 'm_dad', L.solarFromLunar(Y - 1, 1, 12), '음력 1월 12일');
  bday('🎂 어머님 생신', 'm_dad', L.solarFromLunar(Y - 1, 9, 23), '음력 9월 23일');
  bday('🎂 친정어머니 생신', 'm_mom', L.solarFromLunar(Y - 1, 3, 18), '음력 3월 18일');

  // ── 그날 챙길 것 ─────────────────────────────────────────────
  const iss = (o) => S.issues.push({
    id: newId('is'), type: 'prep', ownerId: '', done: false, priority: 'normal', eventId: null,
    sourceId: 'src_demo', visibility: 'family', createdBy: 'm_mom', createdAt: now, updatedAt: now, ...o,
  });
  iss({ title: '체육복 가방에 넣기', date: T, ownerId: 'm_mom', priority: 'high' });
  iss({ title: '발표 자료 USB에 백업', date: T, ownerId: 'm_dad', eventId: eSem });
  iss({ title: '저녁 미세먼지 나쁨 · 마스크 챙기기', date: T, type: 'caution', ownerId: '' });
  iss({ title: '우유 사 오기', date: T, type: 'memo', ownerId: 'm_dad', done: true, priority: 'low' });
  iss({ title: '진료카드 챙기기', date: D(1), ownerId: 'm_mom', priority: 'high', eventId: eDen });
  iss({ title: '오전에 택배 도착 예정', date: D(1), type: 'notice', ownerId: '' });
  iss({ title: '어린이집 준비물 — 색연필', date: D(2), ownerId: 'm_mom' });
  iss({ title: '도서관 책 두 권 가방에', date: D(6), ownerId: 'm_dad' });
  iss({ title: '아기수첩·접종 기록 챙기기', date: D(8), ownerId: 'm_mom', priority: 'high', eventId: eShot });
  iss({ title: '학회 발표 슬라이드 최종 점검', date: D(11), ownerId: 'm_dad' });
  iss({ title: '생일 케이크 예약', date: D(14), ownerId: 'm_mom', priority: 'high', eventId: eBday });
  iss({ title: '여권 유효기간 확인 — 셋 다', date: D(30), ownerId: 'm_dad', priority: 'high' });
  iss({ title: '친정아버지 생신 선물 고르기', date: D(7), ownerId: 'm_mom', priority: 'high' });
  iss({ title: '생신 식당 예약 — 넷이서', date: D(8), type: 'memo', ownerId: 'm_dad' });

  const setSt = (id, st) => { S.members.find(m => m.id === id).status = { ...st, setAt: now, setBy: id, visibility: 'family', demo: true }; };
  setSt('m_dad', { text: '논문 마감 주간! 커피 수혈 중', mood: 'focused', activity: 'busy' });
  setSt('m_mom', { text: '오늘은 칼퇴가 목표예요', mood: 'happy', activity: 'rest' });
  // 콩이는 상태를 일부러 비워 두어 '상태 미설정' 표시를 보여 준다.

  /*
   * 여행 둘 — 가까운 국내 하나, 두 달 뒤 해외 하나.
   *
   * 둘을 다 두는 까닭은 지도다. 하나는 섬 안에서만 움직이고(제주), 하나는 도시를
   * 건너뛴다(오사카–교토–나라–고베). 축척이 열 배 다른 두 경우가 모두 제대로 그려지는지
   * 눈으로 볼 수 있다.
   */
  const trip = (o) => (S.trips.push({
    memo: '', visibility: 'family', sourceId: 'src_demo', createdBy: 'm_dad',
    createdAt: now, updatedAt: now, plan: [], ...o,
  }), S.trips[S.trips.length - 1]);
  const pl = (o) => ({ id: newId('tp'), time: '', memo: '', place: '', lat: null, lng: null, move: '', url: '', stay: false, ...o });

  const jS = D(20), jE = D(22);
  const tJeju = trip({ id: 'trip_demo', title: '제주 가족여행', startDate: jS, endDate: jE,
    destination: '제주', memberIds: ALL, memo: '렌터카 카시트 꼭 확인' });
  tJeju.eventId = ev({ title: '🧳 제주 가족여행', startDate: jS, endDate: jE, allDay: true,
    ownerId: 'm_dad', attendeeIds: ALL, memo: '여행 계획표에서 자세히 보기', tripId: tJeju.id });
  tJeju.plan = [
    pl({ date: jS, time: '09:30', title: '김포공항 출발', place: '김포국제공항', lat: 37.5573, lng: 126.80239 }),
    pl({ date: jS, time: '12:00', title: '제주 도착 · 렌터카', place: '제주국제공항', lat: 33.52472, lng: 126.49163, memo: '카시트 확인' }),
    pl({ date: jS, time: '15:00', title: '숙소 체크인', place: '중문관광단지', lat: 33.25238, lng: 126.41297, stay: true }),
    pl({ date: addDays(jS, 1), time: '10:00', title: '성산일출봉', place: '성산일출봉', lat: 33.45889, lng: 126.94082, memo: '유모차는 어려움' }),
    pl({ date: addDays(jS, 1), time: '14:00', title: '우도 배 타기', place: '우도', lat: 33.50726, lng: 126.955 }),
    pl({ date: addDays(jS, 1), time: '17:00', title: '바닷가 산책', place: '함덕해수욕장', lat: 33.54319, lng: 126.66988 }),
    pl({ date: jE, time: '11:00', title: '기념품 사기', place: '올레시장', lat: 33.25018, lng: 126.56357 }),
    pl({ date: jE, time: '17:00', title: '제주공항 출발', place: '제주국제공항', lat: 33.52472, lng: 126.49163 }),
  ];

  const kS = D(55), kE = D(59);
  const tKan = trip({ id: 'trip_demo2', title: '간사이 가족여행', startDate: kS, endDate: kE,
    destination: '오사카·교토', memberIds: ALL, memo: '4박 5일 · 콩이 여권 만들기부터', createdBy: 'm_mom' });
  tKan.eventId = ev({ title: '🧳 간사이 가족여행', startDate: kS, endDate: kE, allDay: true,
    ownerId: 'm_mom', attendeeIds: ALL, memo: '여행 계획표에서 자세히 보기', tripId: tKan.id });
  tKan.plan = [
    pl({ date: kS, time: '08:40', title: '인천공항 출발', place: '인천국제공항', lat: 37.44921, lng: 126.45088, memo: '세 시간 전 도착' }),
    pl({ date: kS, time: '11:30', title: '간사이공항 도착', place: '간사이 국제공항', lat: 34.43479, lng: 135.24446 }),
    pl({ date: kS, time: '14:30', title: '숙소 체크인 · 난바', place: '난바', lat: 34.66157, lng: 135.50158, stay: true }),
    pl({ date: kS, time: '17:00', title: '도톤보리 저녁', place: '도톤보리', lat: 34.66903, lng: 135.50157, move: '지하철 난바역에서 두 정거장' }),
    pl({ date: addDays(kS, 1), time: '10:00', title: '오사카성', place: '오사카성', lat: 34.68737, lng: 135.52586 }),
    pl({ date: addDays(kS, 1), time: '14:00', title: '유니버설 스튜디오', place: '유니버설스튜디오재팬', lat: 34.66564, lng: 135.43245, memo: '키 제한 확인' }),
    pl({ date: addDays(kS, 2), time: '09:30', title: '기요미즈데라', place: '기요미즈데라', lat: 34.9943, lng: 135.78444 }),
    pl({ date: addDays(kS, 2), time: '13:00', title: '아라시야마 대나무길', place: '아라시야마', lat: 35.01439, lng: 135.67746 }),
    pl({ date: addDays(kS, 2), time: '16:00', title: '후시미이나리', place: '후시미이나리', lat: 34.96752, lng: 135.77971 }),
    pl({ date: addDays(kS, 3), time: '10:00', title: '나라공원 사슴 보기', place: '나라공원', lat: 34.6829, lng: 135.8546 }),
    pl({ date: addDays(kS, 3), time: '15:00', title: '고베항 산책', place: '고베항', lat: 34.70334, lng: 135.21234 }),
    pl({ date: kE, time: '13:20', title: '간사이공항 출발', place: '간사이 국제공항', lat: 34.43479, lng: 135.24446 }),
  ];

  const tc = (tripId, authorId, text) => S.tripComments.push({ id: newId('tc'), tripId, authorId, text, createdAt: now, visibility: 'family', sourceId: 'src_demo' });
  tc(tJeju.id, 'm_mom', '성산일출봉은 오전에 가면 덜 붐빈대요!');
  tc(tJeju.id, 'm_dad', '좋아요. 렌터카는 제가 예약할게요 🚗');
  tc(tKan.id, 'm_dad', '3일차는 교토만 도는 걸로 묶었어요. 이동이 제일 줄어요.');
  tc(tKan.id, 'm_mom', '사슴 먹이는 미리 사 가지 말래요. 현장에서 파는 것만 줘야 한대요 🦌');

  // ── 살 것 · 준비할 것 ────────────────────────────────────────
  const bi = (o) => S.boardItems.push({ id: newId('bi'), kind: 'buy', qty: '', ownerId: '', tripId: null, dueDate: null, done: false, memo: '', visibility: 'family', sourceId: 'src_demo', createdBy: 'm_mom', createdAt: now, updatedAt: now, ...o });
  bi({ title: '유아용 선크림', qty: '1개', ownerId: 'm_mom', tripId: tJeju.id });
  bi({ title: '여벌 옷 3벌 챙기기', kind: 'prep', ownerId: 'm_mom', tripId: tJeju.id });
  bi({ title: '카시트 예약 확인', kind: 'prep', ownerId: 'm_dad', tripId: tJeju.id, done: true });
  bi({ title: '숙소 잔금 결제', kind: 'prep', ownerId: 'm_dad', tripId: tJeju.id, dueDate: D(18) });
  bi({ title: '콩이 여권 만들기', kind: 'prep', ownerId: 'm_dad', tripId: tKan.id, dueDate: D(35) });
  bi({ title: '해외 데이터 유심', qty: '2개', ownerId: 'm_mom', tripId: tKan.id });
  bi({ title: '유니버설 입장권 예매', kind: 'prep', ownerId: 'm_mom', tripId: tKan.id, dueDate: D(45) });
  bi({ title: '엔화 환전', kind: 'prep', ownerId: 'm_dad', tripId: tKan.id, dueDate: D(50) });
  bi({ title: '접이식 유모차 점검', kind: 'prep', ownerId: 'm_dad', tripId: tKan.id });
  bi({ title: '우유', qty: '2팩', ownerId: 'm_dad' });
  bi({ title: '기저귀 · 물티슈', qty: '각 1팩', ownerId: '' });
  bi({ title: '건전지 AA', qty: '4개', ownerId: '', done: true });

  // ── 짧은 글 · 댓글 · 공감 ────────────────────────────────────
  const po = (o) => (S.posts.push({
    id: newId('po'), photo: null, at: T, url: '', tripId: null, filed: true, trace: null,
    createdAt: now, createdBy: o.memberId, visibility: 'family', sourceId: 'src_demo', ...o,
  }), S.posts[S.posts.length - 1].id);
  const po1 = po({ memberId: 'm_dad', text: '연구실 창밖 은행잎이 노랗게 물들었어요.' });
  const po2 = po({ memberId: 'm_kid', text: '오늘 그린 그림: 우리 집 무지개 🌈' });
  const po3 = po({ memberId: 'm_mom', at: D(-12), text: '가족사진 원본은 사진관에서 USB로 받아 왔어요. 고르면 인화할게요.',
    trace: { where: 'disk', hint: '외장하드 > 가족사진 > 올해 가을', checked: T } });
  const po4 = po({ memberId: 'm_dad', at: D(-3), text: '제주 숙소 후보 두 곳을 비교했는데, 중문 쪽이 공항에서 멀어도 콩이 놀 데가 많네요.' });
  const po5 = po({ memberId: 'm_mom', at: D(-1), text: '콩이가 오늘 처음으로 혼자 신발을 신었어요 👟' });
  const pc = (postId, authorId, text) => S.postComments.push({ id: newId('pc'), postId, authorId, text, createdAt: now, visibility: 'family', sourceId: 'src_demo' });
  pc(po2, 'm_dad', '무지개 색이 정말 예쁘다! 냉장고에 붙여 둘까? 🌈');
  pc(po4, 'm_mom', '저도 중문 찬성이요. 둘째 날 동쪽은 차로 돌면 되니까요.');
  pc(po5, 'm_dad', '다 컸네 🥹');
  const rx = (postId, memberId, kind) => S.postReactions.push({ id: `rx_${postId}.${memberId}`, postId, memberId, kind, at: now, sourceId: 'src_demo' });
  rx(po2, 'm_dad', 'heart');
  rx(po2, 'm_mom', 'up');
  rx(po1, 'm_mom', 'check');
  rx(po5, 'm_dad', 'heart');
  rx(po4, 'm_mom', 'check');

  /*
   * 기록과 기록을 잇는 줄.
   *
   * 숙소 이야기는 그 여행의 기록이고, 사진 이야기는 그날 촬영의 이야기다. 이어 두면
   * 여행이나 일정을 열었을 때 그때 나눈 말이 함께 보인다.
   */
  S.links.push(
    { id: linkId(po4, 'PART_OF', tJeju.id), from: po4, rel: 'PART_OF', to: tJeju.id, at: now, by: 'm_dad', sourceId: 'src_demo' },
    { id: linkId(po3, 'ABOUT', ePho), from: po3, rel: 'ABOUT', to: ePho, at: now, by: 'm_mom', sourceId: 'src_demo' },
  );

  // ── 칭찬 스티커 ─────────────────────────────────────────────
  const pz = (emoji, reason, by, n) => S.praise.push({ id: newId('pz'), memberId: 'm_kid', emoji, reason, by, at: `${D(-n)}T09:00:00.000Z`, sourceId: 'src_demo' });
  pz('🌟', '혼자 신발 신었어요', 'm_mom', 1);
  pz('🧹', '장난감 스스로 정리했어요', 'm_dad', 2);
  pz('🥦', '브로콜리 다 먹었어요', 'm_mom', 4);
  pz('🦷', '양치 혼자 끝까지', 'm_dad', 5);
  pz('📚', '책 세 권 읽었어요', 'm_mom', 7);
  pz('🤝', '친구랑 사이좋게 놀았어요', 'm_mom', 9);
  S.prizes.push({ id: newId('pzg'), prize: '놀이터에서 30분 더 놀기', count: 10, at: `${D(-12)}T18:00:00.000Z`, sourceId: 'src_demo' });
  S.family.rewards = { goal: 10, prize: '아이스크림 사러 가기' };

  const gb = (roomOwnerId, authorId, text) => S.guestbook.push({ id: newId('gb'), roomOwnerId, authorId, text, createdAt: now, visibility: 'family', sourceId: 'src_demo' });
  gb('m_kid', 'm_dad', '콩이 오늘도 씩씩하게 화이팅!');
  gb('m_dad', 'm_mom', '발표 잘하고 와요 👏');
  gb('m_mom', 'm_dad', '시험 준비하느라 고생 많아요. 주말엔 좀 쉬어요.');
  return S;
}

/** 데모 표시가 붙은 항목만 걷어낸다. 사용자가 직접 넣은 항목은 남는다. */
export function stripDemo(S) {
  const isDemo = x => x.sourceId === 'src_demo';
  const keepEv = S.events.filter(e => !isDemo(e));
  const keepIds = new Set(keepEv.map(e => e.id));
  S.events = keepEv;
  S.issues = S.issues.filter(i => !isDemo(i)).map(i => (i.eventId && !keepIds.has(i.eventId) ? { ...i, eventId: null } : i));
  S.posts = S.posts.filter(p => !isDemo(p));
  S.trips = (S.trips || []).filter(t => !isDemo(t));
  S.boardItems = (S.boardItems || []).filter(b => !isDemo(b));
  S.tripComments = (S.tripComments || []).filter(c => !isDemo(c) && S.trips.some(t => t.id === c.tripId));
  S.postComments = (S.postComments || []).filter(c => !isDemo(c) && S.posts.some(x => x.id === c.postId));
  S.postReactions = (S.postReactions || []).filter(c => !isDemo(c) && S.posts.some(x => x.id === c.postId));
  S.guestbook = S.guestbook.filter(g => !isDemo(g));
  S.links = (S.links || []).filter(x => !isDemo(x));
  S.relays = (S.relays || []).filter(x => !isDemo(x));
  S.praise = (S.praise || []).filter(x => !isDemo(x));
  S.prizes = (S.prizes || []).filter(x => !isDemo(x));
  for (const m of S.members) if (m.status && m.status.demo) m.status = null;
  const usedRules = new Set(S.events.map(e => e.recurrenceRuleId).filter(Boolean));
  S.recurrenceRules = S.recurrenceRules.filter(r => usedRules.has(r.id));
  const usedPlaces = new Set(S.events.map(e => e.placeId).filter(Boolean));
  S.places = S.places.filter(p => usedPlaces.has(p.id));
  S.meta.demo = false;
  return S;
}

/** 이전 버전 데이터나 빠진 필드를 채운다. */
export function migrate(S) {
  clean(S);
  const base = baseState();
  for (const k of Object.keys(base)) if (S[k] === undefined) S[k] = base[k];
  S.sync.apple = { ...base.sync.apple, ...(S.sync.apple || {}) };
  for (const s of SOURCES_BASE) if (!S.sources.some(x => x.id === s.id)) S.sources.push({ ...s });
  for (const e of S.events) { e.exDates ||= []; e.attendeeIds ||= []; e.visibility ||= 'family'; }

  // 장소의 다른 이름 — '소아과'라고만 적어도 그 병원을 찾게 한다.
  for (const pl of S.places) {
    pl.aka = Array.isArray(pl.aka)
      ? [...new Set(pl.aka.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim().slice(0, 20)))].slice(0, 6)
      : [];
  }
  // 지내는 곳 — 사실만. 요일이 없으면 규칙이 아니다.
  for (const m of S.members) {
    m.away = (Array.isArray(m.away) ? m.away : []).map(a => ({
      id: typeof a.id === 'string' && ID_OK.test(a.id) ? a.id : newId('aw'),
      days: [...new Set((Array.isArray(a.days) ? a.days : []).map(Number).filter(d => d >= 0 && d <= 6))].sort(),
      kind: AWAY_KINDS.some(k => k.k === a.kind) ? a.kind : 'out',
      label: typeof a.label === 'string' ? a.label.slice(0, 20) : '',
      where: typeof a.where === 'string' ? a.where.slice(0, 20) : '',
      from: /^\d{2}:\d{2}$/.test(a.from) ? a.from : '',
      to: /^\d{2}:\d{2}$/.test(a.to) ? a.to : '',
      until: /^\d{4}-\d{2}-\d{2}$/.test(a.until) ? a.until : '',
    })).filter(a => a.days.length).slice(0, 6);
  }
  // 어린이집은 매일 가므로 데모 '어린이집 등원' 반복 일정을 지운다.
  const daycare = S.events.filter(e => e.sourceId === 'src_demo' && e.title === '어린이집 등원');
  if (daycare.length) {
    const ids = new Set(daycare.map(e => e.id));
    S.events = S.events.filter(e => !ids.has(e.id));
    S.recurrenceRules = S.recurrenceRules.filter(r => !daycare.some(e => e.recurrenceRuleId === r.id));
    S.issues.forEach(i => { if (ids.has(i.eventId)) i.eventId = null; });
  }
  // 기록(짧은 글·사진)에 '언제 있었던 일인지'와 '정리했는지'를 붙인다.
  // at 은 올린 날이 아니라 일어난 날이다 — 반년 뒤에 몰아 올려도 제자리에 꽂히라고.
  // 예전 글은 이미 제자리에 있으니 정리 끝난 것으로 둔다.
  const todayISO = new Date().toISOString().slice(0, 10);
  for (const x of S.posts) {
    if (typeof x.at !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x.at)) {
      x.at = typeof x.createdAt === 'string' && x.createdAt.length >= 10 ? x.createdAt.slice(0, 10) : todayISO;
    }
    if (typeof x.url !== 'string') x.url = '';
    // 사진은 글 안에 담지 않고 보관소에 두고, 여기엔 그 이름만 남긴다(js/photos.js).
    if (typeof x.photoId !== 'string' || !ID_OK.test(x.photoId)) x.photoId = null;
    // 자리표 — 비어 있으면 아예 두지 않는다(빈 칸도 기기마다 실어 나르는 짐이다).
    const t = x.trace && typeof x.trace === 'object' && !Array.isArray(x.trace) ? x.trace : {};
    const w = TRACE_WHERE.some(o => o.k === t.where) ? t.where : '';
    const hint = typeof t.hint === 'string' ? t.hint.slice(0, 80) : '';
    const checked = typeof t.checked === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.checked) ? t.checked : '';
    x.trace = (w || hint) ? { where: w, hint, checked } : null;
    if (x.tripId === undefined) x.tripId = null;
    if (typeof x.filed !== 'boolean') x.filed = true;
  }

  // 글 댓글·공감. 글이 지워졌으면 딸린 것도 함께 버린다(동기화가 지움으로 올려 준다).
  const postIds = new Set(S.posts.map(x => x.id));
  S.postComments = validItems(S.postComments).filter(c => postIds.has(c.postId) && typeof c.text === 'string');
  S.postReactions = validItems(S.postReactions)
    .filter(x => postIds.has(x.postId) && REACTIONS.some(r => r.k === x.kind) && typeof x.memberId === 'string');

  // 디스코드에서 건너온 소식. 원본은 디스코드에 그대로 있으니 여기서는 최근 것만 쥔다.
  S.relays = validItems(S.relays).filter(x => typeof x.text === 'string')
    .sort((a, b) => String(a.at || '').localeCompare(String(b.at || ''))).slice(-150);

  // 이어 둔 줄 — 양쪽이 다 있는 것만 남긴다. 한쪽이 지워졌으면 줄도 버린다
  // (지움은 동기화가 올려 준다). 한 해를 책으로 묶어 비우면 그 해의 줄도 함께 간다.
  const linkable = new Set([...S.posts, ...S.events, ...(S.trips || []), ...S.issues, ...S.places].map(x => x.id));
  S.links = validItems(S.links).filter(l => RELS.some(r => r.k === l.rel)
    && typeof l.from === 'string' && typeof l.to === 'string' && l.from !== l.to
    && linkable.has(l.from) && linkable.has(l.to));

  // 칭찬 스티커를 '가족' 한 줄에서 꺼내 한 장씩 따로 둔다.
  //
  // 전에는 가족 이름·로비 꾸미기·스티커가 한 줄(family:main)에 묶여 있었다.
  // 그 줄은 누가 무엇을 바꾸든 통째로 올라가니, 낡은 스티커 목록을 든 기기가
  // 한 번 올리면 방금 준 스티커가 지워졌다. 11월 15일에 실제로 그렇게 잃었다.
  // 이제 스티커 한 장이 글 한 편처럼 자기 줄을 갖는다 — 남의 줄을 건드릴 방법이 없다.
  const rw = S.family.rewards && typeof S.family.rewards === 'object' && !Array.isArray(S.family.rewards) ? S.family.rewards : {};
  S.praise = absorb(S.praise, rw.stickers);
  S.prizes = absorb(S.prizes, rw.done);
  S.family.rewards = {
    goal: Number.isFinite(+rw.goal) && +rw.goal > 0 ? Math.min(100, Math.round(+rw.goal)) : 10,
    prize: typeof rw.prize === 'string' ? rw.prize.slice(0, 60) : '',
  };
  S.schemaVersion = SCHEMA_VERSION;
  return S;
}

/**
 * 반복 규칙을 펼쳐 [from, to] 범위의 발생(occurrence) 목록을 만든다.
 * 지원: DAILY / WEEKLY(BYDAY) / MONTHLY(같은 날짜) / YEARLY, INTERVAL, UNTIL, COUNT, EXDATE.
 */
export function expand(ev, rule, from, to) {
  const span = Math.max(0, diffDays(ev.startDate, ev.endDate || ev.startDate));
  const out = [];
  if (!rule) {
    const e = addDays(ev.startDate, span);
    if (e >= from && ev.startDate <= to) out.push({ ev, date: ev.startDate, endDate: e });
    return out;
  }
  const base = ev.startDate;
  const ex = new Set(ev.exDates || []);
  // 음력 매년 — 해마다 양력 날짜가 바뀐다. 기준일의 음력 월·일을 해마다 다시 양력으로 옮긴다.
  if (rule.freq === 'LUNAR_YEARLY') {
    const lb = L.toLunar(base);
    if (!lb) {   // 음력을 못 쓰는 브라우저: 기준일 하나만 보여 준다
      const e0 = addDays(base, span);
      if (e0 >= from && base <= to) out.push({ ev, date: base, endDate: e0 });
      return out;
    }
    const limitY = rule.until && rule.until < to ? +rule.until.slice(0, 4) : +to.slice(0, 4);
    for (let y = +from.slice(0, 4) - 1; y <= limitY; y++) {
      const d = L.solarFromLunar(y, lb.month, lb.day);
      if (!d || d < base || ex.has(d)) continue;
      if (rule.until && d > rule.until) continue;
      const e = addDays(d, span);
      if (e >= from && d <= to) out.push({ ev, date: d, endDate: e });
    }
    return out;
  }
  const interval = Math.max(1, +rule.interval || 1);
  const byDay = rule.byDay && rule.byDay.length ? rule.byDay.map(c => DAYCODES.indexOf(c)).filter(i => i >= 0) : [weekday(base)];
  const limit = rule.until && rule.until < to ? rule.until : to;
  const [by, bm, bd] = base.split('-').map(Number);
  const baseWeek = startOfWeek(base);
  let count = 0;
  for (let d = base, i = 0; d <= limit && i < 5000; d = addDays(d, 1), i++) {
    let hit = false;
    const [y, m, day] = d.split('-').map(Number);
    switch (rule.freq) {
      case 'DAILY': hit = diffDays(base, d) % interval === 0; break;
      case 'WEEKLY': hit = byDay.includes(weekday(d)) && (diffDays(baseWeek, startOfWeek(d)) / 7) % interval === 0; break;
      case 'MONTHLY': hit = day === bd && ((y - by) * 12 + (m - bm)) % interval === 0; break;
      case 'YEARLY': hit = day === bd && m === bm && (y - by) % interval === 0; break;
    }
    if (!hit) continue;
    count++;
    if (rule.count && count > rule.count) break;
    if (ex.has(d)) continue;
    const e = addDays(d, span);
    if (e >= from && d <= to) out.push({ ev, date: d, endDate: e });
  }
  return out;
}
