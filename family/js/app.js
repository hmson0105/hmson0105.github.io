// 우리집 미니월드 — 가족 캘린더 + 층별 미니룸
import * as D from './dates.js?v=6';
import * as M from './model.js?v=20';
import * as PH from './photos.js?v=1';
import * as L from './lunar.js?v=1';
import { load, save, loadPref, savePref, storageAvailable, STORAGE_MODE, loadGuest, saveGuest, clearGuest } from './store.js?v=7';
import { buildICS, parseICS, downloadText } from './ics.js?v=7';
import { ASSETS, SPOTS, HEIGHTS, fallbackRoomSVG, avatarFigure, dadSVG, housePlanSVG, PLAN_SPOTS, WALL_SPOTS } from './scene.js?v=17';
import { createSync, syncConfigured } from './sync.js?v=27';
import { parseKakao } from './kakao.js?v=5';
import * as N from './notify.js?v=2';
import { APP_URL, PUSH_PUBLIC_KEY } from './config.js?v=12';
import * as TM from './tripmap.js?v=5';
import { renderAsk, configureAsk } from './ask.js?v=5';
import * as GEO from './geo.js?v=1';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const wait = ms => new Promise(r => setTimeout(r, ms));
// 글 속의 http(s) 주소를 눌러서 열 수 있게 바꾼다.
// esc() 로 먼저 전부 막은 뒤에 쓰므로, 여기서 만드는 <a> 말고는 태그가 살아날 수 없다.
// http·https 만 링크로 만든다(javascript: 같은 건 그냥 글자로 남는다).
/** href 에 넣어도 되는 주소만 통과시킨다. http(s) 가 아니면 아예 버린다. */
const safeUrl = u => (typeof u === 'string' && /^https?:\/\//i.test(u.trim()) ? esc(u.trim()) : '');
const LINK_RE = /\bhttps?:\/\/[^\s<>"'`]+/g;
function linkify(str) {
  return esc(str).replace(LINK_RE, u => {
    const tail = (u.match(/(?:&gt;|&quot;|&#39;|[.,!?)\]}]+)$/) || [''])[0];
    const href = u.slice(0, u.length - tail.length);
    if (!/^https?:\/\//i.test(href)) return u;
    let show = href.replace(/^https?:\/\//i, '').replace(/\/$/, '');
    if (show.length > 38) show = show.slice(0, 36) + '…';
    return `<a class="ln" href="${href}" target="_blank" rel="noopener noreferrer">${show}</a>${tail}`;
  });
}
const STALE_MS = 12 * 3600e3; // 상태가 12시간 넘게 갱신되지 않으면 '확인 중'
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const mobileMQ = matchMedia('(max-width: 760px)');

// ───────────────────────── 상태 ─────────────────────────
const canStore = storageAvailable();
let S, bootNote = null, firstRun = false;
{
  const r = load();
  if (r.data) S = M.migrate(r.data);
  else {
    S = M.demoState(D.today());
    firstRun = true;
    if (r.error) bootNote = `${r.error} 예시 데이터로 다시 시작했어요.`;
  }
}
const ui = {
  view: 'world',
  // 앱을 열면 늘 '집 전체'. 마지막으로 보던 층은 기억하지 않는다 —
  // 열었을 때 온 가족이 한눈에 보이는 게 이 앱의 첫 화면이다.
  floor: 0,
  viewer: loadPref('viewer') || 'm_mom',
  cal: { mode: 'month', cursor: D.today(), selected: D.today(), filter: new Set(S.members.map(m => m.id)) },
  saveError: canStore ? null : '이 브라우저에서는 저장할 수 없어요(개인정보 보호 모드 등). 새로고침하면 입력한 내용이 사라져요.',
  plan: { tripId: null, filter: 'all', day: '', dayFor: null, edit: null },
  admin: { accounts: null, accountsErr: null, picked: new Set() },
  elevating: false,
  celebrate: null,
  lastMinute: '',
  openComments: new Set(),   // 댓글 쓰는 칸을 펼쳐 둔 글
  openRx: new Set(),         // 공감 고르는 칸을 펼쳐 둔 글(문자형에서만)
  kid: loadPref('kid') === '1',   // 아이 화면을 띄워 둔 기기인가(데스크탑에 켜 두는 용)
  postsShown: 12,            // 집 전체 화면에서 한 번에 보여 줄 글 수
  talkSeen: loadPref('talkSeen') || '',   // 대화 화면을 마지막으로 본 시각(이 기기 기준)
};
if (![0, 1, 2, 3, 4].includes(ui.floor)) ui.floor = 1; // 0 = 집 전체(1~4층 한 화면)
if (!S.members.some(m => m.id === ui.viewer)) ui.viewer = S.members[0].id;

/*
 * 게스트 잠금.
 *
 * 가족 데이터는 이 기기에도 복사돼 있다. 로그인이 풀린 뒤에도 그게 그대로 보이면
 * 이 기기를 잠깐 빌려 쓰는 사람에게 우리 일정이 다 보인다. 그래서 로그인 흔적이
 * 없으면 받아 둔 내용은 건드리지 않고 그대로 둔 채, 화면에는 예시만 띄운다.
 * 다시 로그인하면 (onStatus) 그대로 돌려준다.
 *
 * 저장된 로그인 세션은 Supabase 가 localStorage 에 두므로 그 자리를 그냥 보면 된다.
 * 네트워크가 끊겨 있어도 세션은 남아 있으니, 비행기 모드에서 잠기는 일은 없다.
 */
let locked = null;
const hasStoredSession = () => {
  try { return Object.keys(localStorage).some(k => /^sb-.+-auth-token$/.test(k)); } catch { return false; }
};
/** 예시가 아닌, 우리가 실제로 넣은 내용이 이 기기에 있는가 */
// 여행 일정만 넣어 둔 기기도 로그아웃 상태에서는 가려야 하므로 여행·여행 이야기·살 것도 함께 본다
const isReal = x => x.sourceId !== 'src_demo';
const hasRealData = (x = S) => x.events.some(isReal) || x.issues.some(isReal)
  || (x.trips || []).some(isReal) || (x.tripComments || []).some(isReal) || (x.boardItems || []).some(isReal);
/** 화면에 남아 있는 여행 흔적(그려 둔 지도, 고르던 날짜·여행, 고치던 칸)을 버린다 */
function forgetTripView() {
  TM.dropTripMap();
  ui.plan = { tripId: null, filter: 'all', day: '', dayFor: null, edit: null };
}
if (!hasStoredSession() && syncConfigured() && hasRealData()) {
  locked = S;
  S = guestState();
  if (!S.members.some(m => m.id === ui.viewer)) ui.viewer = S.members[0].id;
}
/** 다시 로그인했을 때 받아 둔 내용을 돌려준다 */
function unlock() {
  if (!locked) return false;
  S = locked; locked = null;
  clearGuest();                  // 가족이 돌아왔으니 예시를 만져 둔 것은 버린다
  if (!S.members.some(m => m.id === ui.viewer)) ui.viewer = S.members[0].id;
  return true;
}

/**
 * 로그인이 아니라는 게 나중에(부팅 뒤에) 밝혀졌을 때도 잠근다.
 * 저장된 토큰이 남아 있지만 만료된 기기가 여기에 해당한다.
 */
function lockNow() {
  if (locked) return false;
  if (!syncConfigured() || !hasRealData()) return false;
  locked = S;
  forgetTripView();
  S = guestState();
  if (!S.members.some(m => m.id === ui.viewer)) ui.viewer = S.members[0].id;
  return true;
}

/** 로그아웃 — 이 기기에 내려받아 둔 가족 데이터를 지우고 예시만 남긴다 */
function wipeLocal() {
  clearInterval(notifyTimer);
  locked = null;                 // 보관해 둔 것도 함께 버린다
  clearGuest();
  forgetTripView();
  S = M.demoState(D.today());
  if (!S.members.some(m => m.id === ui.viewer)) { ui.viewer = S.members[0].id; savePref('viewer', ui.viewer); }
  ui.push = null; ui.admin = { accounts: null, accountsErr: null, picked: new Set() };
  try { localStorage.removeItem('family-home:family'); } catch { /* 지워져 있으면 그만 */ }
  // fromRemote 로 저장해야 이 예시 데이터가 서버로 거꾸로 올라가지 않는다
  fromRemote = true; try { persist(); } finally { fromRemote = false; }
}

/** 로그인이 풀린 화면이 쓰는 예시 상태 — 같은 날 안에서 만져 둔 것이 있으면 그걸 잇는다 */
function guestState() {
  const saved = loadGuest(D.today());
  return saved ? M.migrate(saved) : M.demoState(D.today());
}

function persist() {
  S.meta.updatedAt = new Date().toISOString();
  /*
   * 잠긴 동안에는 예시가 진짜 데이터를 덮지 않게 자리를 바꿔 저장한다.
   * 여기서 false 를 돌려주면 부르는 쪽들이 '저장 실패'로 읽고 방금 바꾼 것을
   * 되돌려 놓는다 — 로그아웃 화면에서 상태나 지내는 곳을 바꿔도 적용되지
   * 않던 이유다. 예시를 만지는 것은 실패가 아니므로 저장한 대로 알린다.
   */
  if (locked) { const ok = saveGuest(D.today(), S); renderBanner(); return ok; }
  if (!canStore) { renderBanner(); return false; }
  const r = save(S);
  ui.saveError = r.ok ? null : r.error;
  renderBanner();
  if (!r.ok) toast(`저장하지 못했어요 · ${r.error}`, 'err');
  if (!fromRemote) sync?.changed();
  return r.ok;
}
// 지금 기기가 어떤 빌드를 돌리고 있는지 — 캐시된 옛 버전인지 바로 알 수 있게 화면에 띄운다
const APP_VER = (import.meta.url.match(/[?&]v=(\d+)/) || [, '?'])[1];
let fromRemote = false;
const connected = () => !!(ui.sync && ui.sync.family);
const sync = createSync({
  getState: () => S,
  onRemote() {
    movePhotosOut();
    fromRemote = true;
    try { persist(); } finally { fromRemote = false; }
    if (!$('#dlg').open && !ui.elevating) renderAll(); else renderHeader();
  },
  onPeer(row) { peerNotify(row); },
  onStatus(st) {
    const firstConnect = st.family && !connected();
    // 로그인 여부가 확정되는 자리. 사람이 확인되면 풀고, 로그아웃이면 그때 잠근다.
    if (st.user) unlock();
    else if (st.state === 'signed-out' && lockNow()) { ui.sync = st; renderAll(); return; }
    ui.sync = st;
    if (st.membership && ui.viewer !== st.membership.member_id) { ui.viewer = st.membership.member_id; savePref('viewer', ui.viewer); }
    if (firstConnect) {
      movePhotosOut();   // 예전 글이 품고 있던 사진을 보관소로 옮긴다(연결됐을 때만)
      const hasDemo = S.events.some(e => e.sourceId === 'src_demo') || S.issues.some(i => i.sourceId === 'src_demo');
      if (hasDemo) { M.stripDemo(S); fromRemote = true; try { persist(); } finally { fromRemote = false; } }
      renderAll();
      registerPush();
    } else { renderHeader(); if (ui.view === 'sync' && !$('#dlg').open) renderSync(); if (ui.view === 'admin' && !$('#dlg').open) renderAdmin(); }
  },
});

// ───────────────────────── 조회 ─────────────────────────
const member = id => S.members.find(m => m.id === id);
const memberName = id => member(id)?.displayName || '가족 모두';
const memberOnFloor = n => S.members.find(m => m.floor === n);
const place = id => S.places.find(p => p.id === id);
const rule = id => (id ? S.recurrenceRules.find(r => r.id === id) : null);
const source = id => S.sources.find(s => s.id === id);
const viewerName = () => memberName(ui.viewer);

/** '본인만' 항목은 해당 구성원이 '지금 보는 사람'일 때만 보인다(계정 기능 전 임시 규칙). */
function canSee(x) {
  if (!x || x.visibility !== 'private') return true;
  return [x.ownerId, x.createdBy, x.memberId, x.roomOwnerId, x.authorId].includes(ui.viewer);
}
const involves = (ev, ids) => ids.has(ev.ownerId) || (ev.attendeeIds || []).some(i => ids.has(i));
const rank = ev => (ev.allDay ? 0 : ev.timeUnset || !ev.startTime ? 1 : 2);
const cmpInst = (a, b) => a.date.localeCompare(b.date) || rank(a.ev) - rank(b.ev) || (a.ev.startTime || '').localeCompare(b.ev.startTime || '') || a.ev.title.localeCompare(b.ev.title);

function instances(from, to, ids = null) {
  const out = [];
  for (const ev of S.events) {
    if (!canSee(ev)) continue;
    if (ids && !involves(ev, ids)) continue;
    out.push(...M.expand(ev, rule(ev.recurrenceRuleId), from, to));
  }
  return out.sort(cmpInst);
}
const onDate = (list, d) => list.filter(i => i.date <= d && i.endDate >= d);
const prioRank = { high: 0, normal: 1, low: 2 };
function issuesOn(d, ownerId = null) {
  return S.issues
    .filter(i => i.date === d && canSee(i) && (ownerId == null || i.ownerId === ownerId))
    .sort((a, b) => (a.done - b.done) || prioRank[a.priority] - prioRank[b.priority]);
}

function timeLabel(ev) {
  if (ev.allDay) return '하루 종일';
  if (ev.timeUnset || !ev.startTime) return '시간 미정';
  return ev.endTime ? `${ev.startTime}–${ev.endTime}` : ev.startTime;
}

function isNow(i, now) {
  const s = `${i.date}T${i.ev.startTime}`;
  let e;
  if (i.ev.endTime) e = `${i.endDate}T${i.ev.endTime}`;
  else { const x = D.addMinutes(i.date, i.ev.startTime, 60); e = `${x.date}T${x.time}`; }
  const n = `${now.date}T${now.time}`;
  return s <= n && n < e;
}
function liveInstance(m) {
  const now = D.seoul();
  return onDate(instances(D.addDays(now.date, -1), now.date, new Set([m.id])), now.date)
    .find(i => i.ev.status !== 'cancelled' && !i.ev.allDay && !i.ev.timeUnset && i.ev.startTime && isNow(i, now));
}

/**
 * 아바타 동작은 저장된 데이터에서만 정한다. 데이터가 없거나 오래되면 멈춘다.
 *
 * 일정과 직접 적은 상태가 겹치면 **나중에 적힌 쪽**이 먼저다. 달력은 '그럴
 * 예정'이라고 미리 적어 둔 것이고, 일정이 시작된 뒤에 고른 상태는 '지금은 실제로
 * 이렇다'는 말이기 때문이다. 일정이 시작되기 전에 적어 둔 상태는 낡은 소리라서
 * 그때는 일정을 보여 준다.
 *
 * 일정을 늘 앞세우면 일정 시간에 '휴식 중'을 골라도 캐릭터가 꿈쩍하지 않는다.
 * 저장은 됐는데 화면이 그대로여서, 무엇이 잘못됐는지 알 방법이 없었다.
 */
function avatarState(m) {
  const live = liveInstance(m);
  const st = m.status && canSee({ ...m.status, ownerId: m.id }) ? m.status : null;
  const setMs = st?.setAt ? new Date(st.setAt).getTime() : null;
  const fresh = setMs != null && Date.now() - setMs <= STALE_MS;
  const beatsEvent = live && fresh && setMs >= D.wallToUTC(live.date, live.ev.startTime, D.TZ);
  if (live && !beatsEvent) return { act: 'event', label: `일정 중 · ${live.ev.title}`, basis: '캘린더 일정 시간 기준', status: m.status };
  if (!st) return { act: 'unset', label: '상태 미설정', basis: '아직 설정한 상태가 없어요' };
  if (!fresh) {
    return { act: 'stale', label: '확인 중', basis: `마지막 설정 ${D.relTime(st.setAt)} · 지금도 그런지 알 수 없어요`, status: st, stale: true };
  }
  const a = M.ACTS.find(x => x.k === st.activity);
  const during = live ? ` · 일정 '${live.ev.title}' 중에 적었어요` : '';
  return { act: a ? a.k : 'still', label: a ? a.l : '상태 메시지', basis: `${memberName(st.setBy)} 설정 · ${D.relTime(st.setAt)}${during}`, status: st };
}

// ───────────────────────── 공통 조각 ─────────────────────────
function face(m, cls = '') {
  if (!m) return '<span class="face face-all">👪</span>';
  const src = ASSETS.avatars[m.avatar];
  return src
    ? `<img class="face ${cls}" src="${src}" alt="" style="--c:${m.color}">`
    : `<span class="face face-svg ${cls}" style="--c:${m.color}">${dadSVG()}</span>`;
}
function pchip(id, extra = '') {
  const m = member(id);
  if (!m) return `<span class="pchip pchip-all">👪 가족 모두</span>`;
  return `<button type="button" class="pchip" style="--c:${m.color}" data-action="go-floor" data-floor="${m.floor}" title="${m.floor}층 ${esc(m.space.name)}로 이동">${face(m)}<span>${esc(m.displayName)}</span>${extra}</button>`;
}
function srcTag(x) {
  const s = source(x.sourceId);
  if (!s || s.kind === 'manual') return '';
  if (s.kind === 'demo') return '<span class="tag tag-demo">예시</span>';
  if (s.kind === 'ics-import') return `<span class="tag tag-src" title="${esc(s.label)}">캘린더 가져옴</span>`;
  return `<span class="tag tag-src">${esc(s.label)}</span>`;
}
function statusTag(ev) {
  if (ev.status === 'cancelled') return '<span class="tag tag-cancel">취소됨</span>';
  if (ev.status === 'tentative') return '<span class="tag tag-tent">미정</span>';
  return '';
}
function evRow(inst, { showDate = false } = {}) {
  const ev = inst.ev;
  const owner = member(ev.ownerId);
  const others = (ev.attendeeIds || []).filter(id => id !== ev.ownerId);
  const pl = place(ev.placeId);
  const rr = rule(ev.recurrenceRuleId);
  return `<li class="ev-row${ev.status === 'cancelled' ? ' is-cancel' : ''}" style="--c:${owner?.color || '#FF8FB8'}">
    <button type="button" class="ev-main" data-action="open-event" data-id="${ev.id}" data-date="${inst.date}">
      <span class="ev-time">${showDate ? `<em>${D.fmtDate(inst.date)}</em>` : ''}${timeLabel(ev)}</span>
      <span class="ev-title">${esc(ev.title)}${rr ? ' <span class="rr" title="반복 일정">🔁</span>' : ''}${ev.visibility === 'private' ? ' <span class="rr" title="본인만">🔒</span>' : ''}${ev.pinned ? ' <span class="rr" title="고정 일정">📌</span>' : ''}</span>
      <span class="ev-sub">${pl ? `<span>📍 ${esc(pl.name)}</span>` : ''}${statusTag(ev)}${srcTag(ev)}</span>
    </button>
    <div class="ev-people">${pchip(ev.ownerId, '<i class="own">담당</i>')}${others.map(id => pchip(id)).join('')}</div>
  </li>`;
}
function issueRow(is, { showDate = false } = {}) {
  const t = M.ISSUE_TYPES.find(x => x.k === is.type) || M.ISSUE_TYPES[0];
  const ev = is.eventId && S.events.find(e => e.id === is.eventId);
  return `<li class="is-row${is.done ? ' is-done' : ''} pr-${is.priority}">
    <label class="chk" title="${is.done ? '완료 취소' : '완료로 표시'}"><input type="checkbox" data-change="toggle-issue" data-id="${is.id}" ${is.done ? 'checked' : ''}><span aria-hidden="true"></span><b class="sr">${esc(is.title)} 완료</b></label>
    <button type="button" class="is-main" data-action="open-issue" data-id="${is.id}">
      <span class="is-type">${t.e} ${t.l}${showDate ? ` · ${D.fmtDate(is.date)}` : ''}</span>
      <span class="is-title">${esc(is.title)}</span>
    </button>
    <div class="is-meta">${is.priority === 'high' ? '<span class="tag tag-high">중요</span>' : ''}${srcTag(is)}${pchip(is.ownerId)}${ev && canSee(ev) ? `<button type="button" class="link-ev" data-action="open-event" data-id="${ev.id}" data-date="${is.date}">🔗 ${esc(ev.title)}</button>` : ''}</div>
  </li>`;
}
const empty = (icon, text, btn = '') => `<div class="empty"><span class="empty-ico">${icon}</span><p>${text}</p>${btn}</div>`;

// ───────────────────────── 머리말·배너 ─────────────────────────
function greeting(h) {
  if (h >= 5 && h < 11) return ['좋은 아침이에요', '☀️'];
  if (h >= 11 && h < 17) return ['즐거운 오후예요', '🌤️'];
  if (h >= 17 && h < 22) return ['편안한 저녁이에요', '🌙'];
  return ['포근한 밤이에요', '⭐'];
}
function renderHeader() {
  const now = D.seoul();
  $('#topDate').innerHTML = `${D.fmtDate(now.date, { year: true, wd: false, long: false })} <b>${D.WD[D.weekday(now.date)]}요일</b> <span class="clock">${now.time}</span>`;
  const sel = $('#viewerSel');
  sel.innerHTML = S.members.map(m => `<option value="${m.id}" ${m.id === ui.viewer ? 'selected' : ''}>${esc(m.roleLabel === m.displayName ? m.roleLabel : `${m.roleLabel} · ${m.displayName}`)}</option>`).join('');
  sel.disabled = connected();
  sel.title = connected() ? '로그인한 가족 구성원으로 고정돼요' : '로그인이 아니라 보기 전환이에요';
  const st = ui.sync || {};
  const label = {
    connected: `가족 동기화 · ${st.pending ? '올리는 중…' : st.realtime ? '실시간 연결됨' : '연결됨'}`,
    connecting: '가족 동기화 · 연결 중…', error: `가족 동기화 · ${st.error || '문제가 있어요'}`,
    'no-family': '가족 동기화 · 가족 연결 필요', 'signed-out': '가족 동기화 · 로그인 필요', off: '이 기기에만 저장',
  }[st.state || 'off'];
  // 관리자 화면은 가족 계정 관리용이라, 로그인하지 않은 사람에게는 탭 자체를 감춘다
  const onlyMember = !connected();
  $$('[data-action=view][data-view=admin]').forEach(b => { b.hidden = onlyMember; });
  if (onlyMember && ui.view === 'admin') setView('sync');
  const dot = st.state === 'connected' ? 'dot-on' : st.state === 'error' ? 'dot-err' : '';
  $('#syncPill').innerHTML = `<span class="dot ${dot}"></span>${esc(label)}${st.state === 'connected' && st.lastSyncAt ? ` · ${D.relTime(st.lastSyncAt)}` : ''}`;
}
function renderBanner() {
  const b = [];
  if (ui.saveError) b.push(`<div class="banner banner-err" role="alert"><b>저장 실패</b> ${esc(ui.saveError)}</div>`);
  if (bootNote) b.push(`<div class="banner banner-warn">${esc(bootNote)}</div>`);
  if (locked) b.push(`<div class="banner banner-warn"><span>🔒 <b>로그인이 풀려 있어요.</b> 가족 일정·사진은 이 화면에 띄우지 않고 그대로 보관 중이에요. 다시 로그인하면 돌아와요.</span><span class="btn-row" style="margin:0"><button type="button" class="btn-p btn-sm" data-action="view" data-view="sync">로그인하기</button><button type="button" class="btn-g" data-action="local-wipe">이 기기에서 아주 지우기</button></span></div>`);
  const hasDemo = S.events.some(e => e.sourceId === 'src_demo') || S.issues.some(i => i.sourceId === 'src_demo');
  if (hasDemo && !locked) b.push(`<div class="banner banner-demo"><span>🧸 지금 보이는 일정·이슈 중 <b>예시</b> 표시가 붙은 것은 데모 데이터예요. 다른 기기의 일정은 <b>연동 › 다른 기기로 옮기기</b> 링크로 가져올 수 있어요.</span><button type="button" class="btn-s" data-action="strip-demo">예시 지우고 시작하기</button></div>`);
  if (APP_URL && !location.href.startsWith(APP_URL) && !/localhost|127\.0\.0\.1/.test(location.hostname)) b.push(`<div class="banner banner-warn"><span>🏡 우리집 미니월드가 <b>새 주소</b>로 이사했어요. 이 기기에 저장된 일정을 그대로 가지고 갈 수 있어요.</span><button type="button" class="btn-p btn-sm" data-action="move-home">내 데이터와 함께 새 주소로 가기</button></div>`);
  if (connected() && N.permission() === 'default' && loadPref('notifyAsk') !== 'off')
    b.push(`<div class="banner banner-warn"><span>🔔 이 기기는 아직 <b>알림이 꺼져</b> 있어요. 켜면 다가오는 일정과 가족이 올린 소식을 알려 드려요.</span><span class="btn-row" style="margin:0"><button type="button" class="btn-p btn-sm" data-action="notify-ask">알림 켜기</button><button type="button" class="btn-g" data-action="notify-later">나중에</button></span></div>`);
  if (hasUndo()) b.push(`<div class="banner banner-warn"><span>↩️ 예시를 지웠어요. 잘못 눌렀다면 되돌릴 수 있어요.</span><span class="btn-row" style="margin:0"><button type="button" class="btn-s" data-action="undo-strip">되돌리기</button><button type="button" class="btn-g" data-action="drop-undo">괜찮아요</button></span></div>`);
  $('#banner').innerHTML = b.join('');
  // 로그인이 풀린 기기에서는 눌러도 못 적으니 아예 감춘다
  const fab = $('#fabWrap'); if (fab) fab.hidden = !!locked;
}

// ───────────────────────── 미니월드(층) ─────────────────────────
function floorInfo(n) {
  if (n === 1) return { name: '가족 로비', who: '모두 함께' };
  const m = memberOnFloor(n);
  return { name: m.space.name, who: m.roleLabel === m.displayName ? m.roleLabel : `${m.roleLabel} ${m.displayName}`, m };
}
function renderDir() {
  const t = D.today();
  const today = instances(t, t).filter(i => i.ev.status !== 'cancelled');
  const allBtn = `<li><button type="button" class="floor-btn fl-all${ui.floor === 0 ? ' on' : ''}" data-action="go-floor" data-floor="0" ${ui.floor === 0 ? 'aria-current="page"' : ''} style="--c:#9B87D4">
      <b class="fl-n">🏠</b>
      <span class="fl-t"><span class="fl-name">집 전체</span><small>1~4층 한눈에 · 오늘 ${today.length}건</small></span>
      <span class="fl-face"><span class="face face-all">🏠</span></span>
    </button></li>`;
  $('#floorList').innerHTML = allBtn + [4, 3, 2, 1].map(n => {
    const f = floorInfo(n);
    const cnt = n === 1 ? today.length : today.filter(i => involves(i.ev, new Set([f.m.id]))).length;
    return `<li><button type="button" class="floor-btn${n === ui.floor ? ' on' : ''}" data-action="go-floor" data-floor="${n}" ${n === ui.floor ? 'aria-current="page"' : ''} style="--c:${f.m?.color || '#FF8FB8'}">
      <b class="fl-n">${n}F</b>
      <span class="fl-t"><span class="fl-name">${esc(f.name)}</span><small>${esc(f.who)} · 오늘 ${cnt}건</small></span>
      <span class="fl-face">${f.m ? face(f.m) : '<span class="face face-all">🏠</span>'}</span>
    </button></li>`;
  }).join('');
  if (ui.floor >= 1) { $('#car').style.setProperty('--i', String(4 - ui.floor)); $('#car').textContent = `${ui.floor}F`; }
  else $('#car').textContent = '🏠';
}

/**
 * 네 방을 한 도면에 담은 등각 평면도.
 * 주중 저녁 6시부터 다음 날 아침 9시까지는 온 가족이 1층 가족 로비에 모인다.
 * 캐릭터를 누르면 그 사람의 방으로 들어간다.
 */
const isWeekday = d => { const w = D.weekday(d); return w >= 1 && w <= 5; };
/** 지금이 '가족이 로비에 모이는' 시간인가 */
/**
 * 온 가족이 1층 가족 로비에 모여 있을 시간인가.
 *  - 주말(토·일)은 하루 종일. 다들 집에 있는 날이니 각자 방에 세워 둘 이유가 없다.
 *  - 주중은 저녁 6시부터, 그리고 그 저녁에서 이어진 다음 날 아침 9시까지.
 * 그래서 '각자 자기 방'인 때는 주중 낮(9~18시)뿐이다.
 */
function lobbyHours() {
  const now = D.seoul();
  if (!isWeekday(now.date)) return true;
  return now.hour >= 18 || now.hour < 9;
}
/** 지금 모여 있는 이유 — 평면도 아래 한 줄에 쓴다 */
function gatherWhy() {
  const now = D.seoul();
  if (!isWeekday(now.date)) return '🏡 주말엔 온 가족이 가족 로비에 모여요';
  return now.hour >= 18 ? '🌙 저녁엔 가족이 로비에 모여요' : '🌅 아침엔 아직 가족이 로비에 있어요';
}
/** 로비에 셋이 함께 설 때의 자리(평면도 % 기준) */
// 셋이 겹치지 않게 대각선으로 비스듬히 세운다
const LOBBY_LINE = [[-9, -2], [0, 2.5], [9, 7]];
// gathered: 로비에 다 모였을 때 — 상태 말풍선 대신 머리 위에 빨간 하트만
function planAvatarHTML(m, { x, y, h, gathered = false }) {
  const st = avatarState(m);
  const mood = st.status && !st.stale && M.MOODS.find(k => k.k === st.status.mood);
  const say = `${mood ? mood.e + ' ' : ''}${st.status?.text && !st.stale ? st.status.text : st.label}`;
  return `<button type="button" class="pv-av act-${st.act}" style="left:${x}%;top:${y}%;--h:${h}%;--c:${m.color}"
    data-action="go-floor" data-floor="${m.floor}" aria-label="${esc(`${m.displayName}, ${st.label}. ${m.floor}층 ${m.space.name}으로 들어가기`)}">
    <span class="av-fig">${avatarFigure(m, st.act)}</span>${gathered ? '' : fxHTML(st.act, false)}
    ${gathered ? '<span class="pv-heart" aria-hidden="true">❤️</span>'
      : `<span class="pv-say"><b>${esc(m.displayName)}</b><small>${esc(say)}</small></span>`}
  </button>`;
}
function renderHouse() {
  const t = D.today();
  const today = instances(t, t).filter(i => i.ev.status !== 'cancelled');
  const gather = lobbyHours();
  const over = [4, 3, 2, 1].map(n => {
    const f = floorInfo(n);
    const lobby = n === 1;
    const [sx, sy] = PLAN_SPOTS[n];
    const col = f.m?.color || '#FF8FB8';
    const cnt = lobby ? today.length : today.filter(i => involves(i.ev, new Set([f.m.id]))).length;
    let who = '';
    if (gather && lobby) {
      // 온 가족이 로비에 — 셋을 나란히 세운다
      who = S.members.map((m, i) => {
        const [dx, dy] = LOBBY_LINE[i] || [0, 0];
        return planAvatarHTML(m, { x: sx + dx, y: sy + dy, h: m.role === 'kid' ? 15 : 17.5, gathered: true });
      }).join('');
    } else if (!gather && !lobby) {
      who = planAvatarHTML(f.m, { x: sx, y: sy, h: f.m.role === 'kid' ? 18 : 21 });
    }
    const [wx, wy] = WALL_SPOTS[n];
    return `${who}<button type="button" class="pv-wall" style="left:${wx}%;top:${wy}%;--c:${col}"
      data-action="go-floor" data-floor="${n}" aria-label="${esc(`${n}층 ${f.name}로 들어가기. 오늘 ${cnt}건`)}"><b>${n}F</b> ${esc(f.name)}</button>`;
  }).join('');
  $('#stageFrame').className = `stage-frame bd-${S.family.lobbyRoom.backdrop}`;
  $('#sceneWrap').innerHTML = `<div class="planv">
    <div class="planv-art">${ASSETS.housePlan ? `<img class="plan-svg" src="${ASSETS.housePlan}" alt="우리집 평면도">` : housePlanSVG()}${over}</div>
    <p class="planv-cap">${gather ? `${gatherWhy()} · ` : ''}캐릭터나 방 이름을 누르면 그 방으로 들어가요</p>
  </div>`;
  $('#elevInd').textContent = '🏠';
}

function fxHTML(act, cele) {
  const fx = {
    rest: '<span class="fx fx-rest" aria-hidden="true"><i class="cup">☕</i><i class="z">z</i><i class="z z2">z</i></span>',
    busy: '<span class="fx fx-busy" aria-hidden="true"><i>✏️</i></span>',
    event: '<span class="fx fx-event" aria-hidden="true"><i>📅</i></span>',
    done: '<span class="fx fx-done" aria-hidden="true"><i>⭐</i><i>✨</i><i>⭐</i></span>',
    out: '<span class="fx fx-out" aria-hidden="true"><i>👟</i></span>',
    unset: '<span class="fx fx-q" aria-hidden="true"><i>?</i></span>',
    stale: '<span class="fx fx-q" aria-hidden="true"><i>…</i></span>',
  }[act] || '';
  const conf = cele ? `<span class="confetti" aria-hidden="true">${[...Array(16)].map((_, i) => `<i style="--a:${i * 22.5}deg;--d:${(i % 4) * 60}ms;--k:${i % 5}"></i>`).join('')}</span>` : '';
  return fx + conf;
}
function avatarHTML(m, mode) {
  const st = avatarState(m);
  const [x, y] = mode === 'lobby' ? (SPOTS.lobby[m.id] || [50, 80]) : SPOTS.single;
  const h = HEIGHTS[mode][m.role === 'kid' ? 'kid' : 'adult'];
  const cele = !!(ui.celebrate && ui.celebrate.id === m.id && Date.now() < ui.celebrate.until);
  const mood = st.status && !st.stale && M.MOODS.find(k => k.k === st.status.mood);
  const action = mode === 'lobby' ? `data-action="go-floor" data-floor="${m.floor}"` : `data-action="edit-status" data-id="${m.id}"`;
  const aria = `${m.displayName}, ${st.label}. ${mode === 'lobby' ? `${m.floor}층 방으로 이동` : '상태 바꾸기'}`;
  return `<button type="button" class="av act-${st.act}${cele ? ' celebrate' : ''}" style="left:${x}%;top:${y}%;--h:${h}%;--c:${m.color}" ${action} aria-label="${esc(aria)}">
    <span class="av-fig">${avatarFigure(m, st.act)}</span>${fxHTML(st.act, cele)}
    <span class="av-tag"><b>${esc(m.displayName)}</b><small>${mood ? mood.e + ' ' : ''}${esc(st.label)}</small></span>
    ${mode === 'single' && st.status?.text && !st.stale ? `<span class="av-bubble">${esc(st.status.text)}</span>` : ''}
  </button>`;
}
function renderStage() {
  const n = ui.floor;
  $('#stage').classList.toggle('house-on', n === 0);
  if (n === 0) return renderHouse();
  const room = n === 1 ? S.family.lobbyRoom : memberOnFloor(n).room;
  const img = ASSETS.rooms[n];
  const art = img
    ? `<img class="room-img" src="${img}" alt="${n}층 ${esc(floorInfo(n).name)} 미니룸 그림">`
    : fallbackRoomSVG(n, room.backdrop);
  const people = n === 1 ? S.members : [memberOnFloor(n)];
  const stickers = (room.stickers || []).slice(0, M.STICKER_SLOTS.length).map((k, i) => {
    const st = M.STICKERS.find(s => s.k === k);
    if (!st) return '';
    const [sx, sy] = M.STICKER_SLOTS[i];
    return `<span class="sticker" style="left:${sx}%;top:${sy}%;--r:${(i % 2 ? 1 : -1) * (6 + i * 3)}deg" aria-hidden="true">${st.e}</span>`;
  }).join('');
  $('#stageFrame').className = `stage-frame bd-${room.backdrop}`;
  $('#sceneWrap').innerHTML = art + stickers + people.map(m => avatarHTML(m, n === 1 ? 'lobby' : 'single')).join('') +
    (img ? '' : '<span class="art-note">임시 그림 · Higgsfield 이미지 준비 중</span>');
  $('#elevInd').textContent = `${n}F`;
}

function lobbyHead() {
  const now = D.seoul();
  const [g, ic] = greeting(now.hour);
  const ev = instances(now.date, now.date).filter(i => i.ev.status !== 'cancelled');
  const left = issuesOn(now.date).filter(i => !i.done).length;
  return `<div class="hello">
    <p class="hello-date">${D.fmtDate(now.date, { year: true, long: true })}</p>
    <h1 class="hello-title">${g}, 우리 가족! <span aria-hidden="true">${ic}</span></h1>
    <p class="hello-sub">오늘 가족 일정 <b>${ev.length}</b>개 · 챙길 일 <b>${left}</b>개 남았어요</p>
  </div>`;
}
function memberHead(m) {
  return `<div class="hello" style="--c:${m.color}">
    <p class="hello-date">${m.floor}F · ${esc(m.space.name)}</p>
    <h1 class="hello-title">${esc(m.displayName)}의 미니룸 <span aria-hidden="true">🎀</span></h1>
    <p class="hello-sub">${ui.viewer === m.id ? '내 방이에요.' : `${esc(viewerName())}(으)로 방문 중 · 가족 전체 공개 항목만 보여요.`}</p>
    <div class="hello-btns"><button type="button" class="btn-s" data-action="go-floor" data-floor="1">← 1층 로비</button><button type="button" class="btn-s" data-action="decorate" data-id="${m.id}">🎀 방 꾸미기</button></div>
  </div>`;
}

function statusCard(m) {
  const st = avatarState(m);
  const s = st.status;
  const mood = s && M.MOODS.find(x => x.k === s.mood);
  return `<article class="st-card" style="--c:${m.color}" title="${esc(st.basis)}">
    <button type="button" class="st-ava" data-action="go-floor" data-floor="${m.floor}" aria-label="${m.floor}층 ${esc(m.space.name)}로 이동">${face(m, 'face-l')}</button>
    <div class="st-body">
      <p class="st-name">${esc(m.displayName)} <small>${m.floor}F ${esc(m.space.name)}</small></p>
      <p class="st-text">${s?.text && canSee({ ...s, ownerId: m.id }) ? esc(s.text) : '<span class="muted">상태 메시지 없음</span>'}</p>
      <p class="st-meta"><span class="pill act-${st.act}">${esc(st.label)}</span>${mood && !st.stale ? `<span class="mood">${mood.e} ${mood.l}</span>` : ''}</p>
      <p class="st-basis">${esc(st.basis)}</p>
      <div class="st-actions"><button type="button" class="btn-s" data-action="edit-status" data-id="${m.id}">상태 바꾸기</button><button type="button" class="btn-g" data-action="edit-away" data-id="${m.id}">📍 지내는 곳</button><button type="button" class="btn-g" data-action="go-floor" data-floor="${m.floor}">방 가기 →</button></div>
    </div>
  </article>`;
}

/** 글 안의 사진 — 잘리지 않게 통째로 보여 주고, 누르면 크게 */
/**
 * 글에 사진을 붙인다.
 *
 * 사진을 글 안에 담지 않는다. 기록은 모두 브라우저 저장칸 하나(약 5MB)에 함께 들어가는데,
 * 사진 한 장이 나머지 기록 전부보다 크다. 같이 두면 수십 장에서 저장이 막힌다.
 * 그래서 사진은 보관소(IndexedDB + 서버의 사진 표)에 두고, 글에는 이름만 남긴다.
 */
function attachPhoto(post, src) {
  const id = `ph_${post.id}`;
  post.photoId = id;
  post.photo = null;
  PH.markPending(id);     // 올릴 것으로 먼저 적어 둔다
  PH.keep(id, src);       // 이 기기에 둔다(못 두면 이번 화면은 머릿속에 든 것으로 버틴다)
  sync?.sendPhoto?.(id);  // 연결돼 있으면 바로 올리고, 아니면 다음 기회에
  return id;
}
/** 글에서 사진을 뗀다(글을 지우거나 '사진 빼기'를 눌렀을 때). */
function detachPhoto(post) {
  const id = post.photoId;
  post.photoId = null;
  post.photo = null;
  if (id) sync?.dropPhoto?.(id);
}

function postPhotoHTML(post) {
  const pid = post.photoId;
  if (!pid && !post.photo) return '';
  const who = memberName(post.memberId);
  // 사진이 글 안에 없으니 자리만 잡아 두고, 그린 뒤에 보관소에서 찾아 끼운다(fillPhotos).
  const src = post.photo || PH.peek(pid) || '';
  return `<button type="button" class="post-photo${src ? '' : ' ph-wait'}" data-action="view-photo" data-id="${post.id}"
    aria-label="${esc(who)}의 사진 크게 보기"><img ${src ? `src="${esc(src)}"` : `data-ph="${esc(pid)}"`} alt="${esc(who)}의 사진" draggable="false"></button>`;
}

/** 자리만 잡아 둔 사진을 보관소에서 찾아 끼운다. 없는 건 조용히 둔다. */
async function fillPhotos() {
  for (const img of $$('img[data-ph]')) {
    const id = img.dataset.ph;
    const src = await PH.get(id);
    if (!src || !img.isConnected) continue;
    img.src = src;
    img.removeAttribute('data-ph');
    img.closest('.post-photo')?.classList.remove('ph-wait');
  }
}

/**
 * 예전 글은 사진을 제 안에 품고 있다. 한 장씩 보관소로 옮긴다.
 *
 * 옮겼다고 글 안의 사진을 바로 지우지 않는다 — 서버에 올라간 것을 확인한 다음에 지운다.
 * 확인 전에 지우면, 올리기가 실패했을 때 사진이 글에서도 보관소에서도 사라질 수 있다.
 */
let movingPhotos = false;
async function movePhotosOut() {
  if (movingPhotos) return;
  const olds = S.posts.filter(x => typeof x.photo === 'string' && x.photo.startsWith('data:'));
  if (!olds.length) return;
  movingPhotos = true;
  try {
    for (const x of olds) {
      const id = x.photoId || `ph_${x.id}`;
      x.photoId = id;
      PH.markPending(id);
      await PH.keep(id, x.photo);
    }
    persist();                      // 이름(photoId)을 먼저 적어 둔다
    if (!connected()) return;       // 연결되면 그때 마저 옮긴다
    for (const x of olds) { try { await sync.sendPhoto(x.photoId); } catch { /* 다음 기회에 */ } }
    const left = new Set(PH.pending());
    let moved = 0;
    for (const x of olds) if (!left.has(x.photoId)) { x.photo = null; moved++; }
    if (moved) { persist(); renderAll(); }
  } finally { movingPhotos = false; }
}
/**
 * 댓글·방명록은 쓴 사람만 고치고 지운다.
 *
 * 화면에서 단추를 감추는 것만으로는 규칙이 아니다 — 보는 사람을 바꾸면 남의 글에도
 * 단추가 뜨고, 그 단추는 그대로 먹혔다. 지우는 자리마다 여기서 한 번 더 따진다.
 */
function mineOnly(rec) {
  if (!rec) return false;
  if (rec.authorId === ui.viewer) return true;
  toast(`${memberName(rec.authorId)}가 쓴 거예요. 본인이 쓴 것만 지울 수 있어요.`, 'err');
  return false;
}

// ───────────────────── 🧒 아이 화면 ─────────────────────
//
// 데스크탑에 띄워 두고 아이가 혼자 쓰는 화면.
// 어른 화면과 같은 데이터를 쓰지만, 손이 닿는 것만 크게 내놓는다.
//   · 글자를 다 못 읽어도 되게 — 🔊 읽어주기
//   · 타자가 느려도 되게 — 누르면 끝나는 큰 단추
//   · 엄마·아빠가 보낸 쪽지는 화면을 덮는 큰 팝업으로

/** 누르면 그대로 기록이 되는 것들. 아이가 하루에 할 만한 일. */
const KID_DID = [
  { e: '🦷', l: '양치했어요' },
  { e: '📚', l: '책 읽었어요' },
  { e: '🏠', l: '다녀왔습니다' },
  { e: '🍚', l: '밥 다 먹었어요' },
  { e: '😴', l: '잘 잤어요' },
  { e: '💗', l: '보고 싶어요' },
];

/**
 * 소리 내어 읽어 준다.
 *
 * lang 만 'ko-KR' 로 적어 두면 브라우저가 영어 목소리로 한글을 읽어 버린다.
 * ('잘 잤어요'가 '잘캇어요'로 들리던 게 그것이다.) 그래서 한국어 목소리를 직접 고른다.
 * 목소리 목록은 늦게 채워지는 일이 많아 onvoiceschanged 로 한 번 더 집는다.
 */
// 한국어 목소리 중에는 일부러 찌그러뜨린 장난 목소리가 섞여 있다(Rocko, Shelley 같은).
// 그게 걸리면 '잘 잤어요'가 '잘캇어요'로 들린다. 제대로 읽는 것부터 고른다.
const SILLY = /(eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley|bells|boing|bubbles|jester|organ|superstar|trinoids|whisper|wobble|zarvox|bahh|good news|bad news)/i;
let koVoice = null;
function pickVoice() {
  try {
    const vs = (window.speechSynthesis ? speechSynthesis.getVoices() : []) || [];
    const ko = vs.filter(v => /^ko/i.test(v.lang));
    koVoice = ko.find(v => /yuna|유나/i.test(v.name))      // 애플 기본 한국어 목소리
      || ko.find(v => /google/i.test(v.name))              // 크롬 기본 한국어 목소리
      || ko.find(v => !SILLY.test(v.name))
      || ko[0] || null;
  } catch { koVoice = null; }
}
if (window.speechSynthesis) {
  pickVoice();
  speechSynthesis.addEventListener?.('voiceschanged', pickVoice);
}
function say(text) {
  try {
    if (!window.speechSynthesis) return;
    if (!koVoice) pickVoice();
    const u = new SpeechSynthesisUtterance(String(text).slice(0, 300));
    u.lang = 'ko-KR';
    u.rate = 0.92;
    if (koVoice) u.voice = koVoice;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  } catch { /* 소리가 안 나와도 글자는 보인다 */ }
}

const kidId = () => (S.members.find(m => m.role === 'kid') || {}).id || 'm_kid';

/** 어른이 아이 방에 남긴 글 = 아이에게 보낸 쪽지. 아직 안 본 것부터. */
function kidNotes() {
  const kid = kidId();
  return S.posts
    .filter(p => p.memberId === kid && p.createdBy && p.createdBy !== kid && !p.kidSeenAt && canSee(p))
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}

function kidScreenHTML() {
  const kid = member(kidId());
  const note = kidNotes()[0];
  const got = sinceLast();
  const goal = Math.max(1, rewards().goal);
  // 붙은 스티커는 누르면 어떤 칭찬이었는지 크게 보여 주고 읽어 준다
  const dots = [...Array(Math.min(goal, 20))].map((_, i) => i < got.length
    ? `<button type="button" class="kd-dot on" data-action="kid-praise" data-id="${got[i].id}" aria-label="${i + 1}번째 칭찬 보기">${esc(got[i].emoji || '⭐')}</button>`
    : '<span class="kd-dot"></span>').join('');
  const now = D.seoul();
  const hi = now.hour < 11 ? '좋은 아침이에요' : now.hour < 18 ? '안녕하세요' : '좋은 저녁이에요';
  const pz = !note && ui.kidPraise && praiseById(ui.kidPraise);
  const pick = ui.kidPick || [];

  return `${pz ? `<div class="kd-note kd-praise" role="dialog" aria-label="칭찬 스티커">
      <div class="kd-note-in">
        <p class="kd-from">${esc(memberName(pz.by))}가 준 칭찬이에요${pz.at ? ` · ${esc(new Date(pz.at).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric' }))}` : ''}</p>
        <p class="kd-pz-e">${esc(pz.emoji || '⭐')}</p>
        <button type="button" class="kd-speak" data-action="kid-praise-say" data-id="${pz.id}" aria-label="읽어 주기">🔊</button>
        <p class="kd-msg">${esc(pz.reason || '칭찬!')}</p>
        <div class="kd-note-btns">
          <button type="button" class="kd-btn kd-ok" data-action="kid-praise-close">닫기</button>
        </div>
      </div>
    </div>` : ''}${note ? `<div class="kd-note" role="dialog" aria-label="엄마 아빠가 보낸 쪽지">
      <div class="kd-note-in">
        <p class="kd-from">${esc(memberName(note.createdBy))}가 보냈어요</p>
        <button type="button" class="kd-speak" data-action="kid-say" data-id="${note.id}" aria-label="읽어 주기">🔊</button>
        <p class="kd-msg">${esc(note.text)}</p>
        <div class="kd-note-btns">
          <button type="button" class="kd-btn kd-ok" data-action="kid-seen" data-id="${note.id}">확인했어요</button>
        </div>
      </div>
    </div>` : ''}
    <div class="kd-wrap">
      <header class="kd-head">
        <h1>${esc(kid?.displayName || '유안이')}야, ${hi}!</h1>
        <p>${esc(D.fmtDate(now.date, { long: true }))}</p>
      </header>

      <section class="kd-card kd-stickers">
        <h2>🌟 칭찬 스티커</h2>
        <div class="kd-dots">${dots}</div>
        <p class="kd-count"><b>${got.length}</b> / ${goal}개${rewards().prize ? ` · 🎁 ${esc(rewards().prize)}` : ''}</p>
        ${got.length ? '<p class="kd-tip">스티커를 누르면 어떤 칭찬인지 알려 줘요</p>' : ''}
      </section>

      <section class="kd-card kd-did">
        <h2>오늘 뭐 했어요?</h2>
        <div class="kd-grid">${KID_DID.map((d, i) => {
          const on = pick.includes(i);
          return `<button type="button" class="kd-do${on ? ' on' : ''}" data-action="kid-did" data-i="${i}" aria-pressed="${on}"><span>${d.e}</span>${esc(d.l)}</button>`;
        }).join('')}</div>
        <div class="kd-send">
          <button type="button" class="kd-btn kd-ok" data-action="kid-did-send" ${pick.length ? '' : 'disabled'}>입력 완료${pick.length ? ` · ${pick.length}개` : ''}</button>
          <p class="kd-tip">${ui.kidSent ? '✅ 엄마 아빠한테 보냈어요!' : pick.length ? '다 골랐으면 입력 완료를 눌러요' : '한 일을 고르고 입력 완료를 눌러요'}</p>
        </div>
      </section>

      <section class="kd-card kd-talk">
        <h2>하고 싶은 말</h2>
        <form class="kd-form" data-submit="kid-say-something">
          <input name="text" maxlength="100" placeholder="여기에 써 보세요" aria-label="하고 싶은 말">
          <button class="kd-btn kd-ok">보내기</button>
        </form>
      </section>

      <button type="button" class="kd-exit" data-action="kid-close">나가기</button>
    </div>`;
}

function renderKid() {
  let el = $('#kidScreen');
  if (!el) {
    el = document.createElement('div');
    el.id = 'kidScreen';
    document.body.appendChild(el);
  }
  el.innerHTML = kidScreenHTML();
  document.body.classList.add('kid-on');
}
function closeKid() {
  ui.kid = false;
  savePref('kid', '0');
  document.body.classList.remove('kid-on');
  $('#kidScreen')?.remove();
  renderAll();
}

// ───────────────────── 📍 장소 사전 · 지내는 곳 ─────────────────────

/** 적은 말로 장소를 찾는다 — 이름이든 다른 이름('소아과')이든. */
const normName = s => String(s || '').trim().replace(/\s+/g, '').toLowerCase();
function findPlace(name) {
  const k = normName(name);
  if (!k) return null;
  return S.places.find(p => normName(p.name) === k)
    || S.places.find(p => (p.aka || []).some(a => normName(a) === k))
    || null;
}

/**
 * 그 날 그 시간에 이 사람이 움직일 수 있나. 못 하면 이유를 돌려준다.
 * 여기서 보는 건 '사실'뿐이다 — 어디에 있는지, 무엇에 묶여 있는지.
 */
function awayReason(m, date, time) {
  if (!date) return null;
  const wd = D.weekday(date);
  for (const a of m.away || []) {
    if (!a.days.includes(wd)) continue;
    if (a.until && date > a.until) continue;
    if (a.from && a.to && time && !(time >= a.from && time < a.to)) continue;
    const when = a.from && a.to ? `${a.from}~${a.to} ` : '';
    return a.kind === 'out'
      ? `${when}${a.where || a.label || '밖'}에 있어요`
      : `${when}${a.label || '수업'} 중이에요`;
  }
  return null;
}

/**
 * 누가 맡으면 좋을지 제안한다. 제안일 뿐, 정하는 건 사람이다.
 *   ① 못 가는 사람을 뺀다(지내는 곳)
 *   ② 남은 사람 중 그 장소에 주로 갔던 사람을 고른다(지난 기록)
 * 왜 그렇게 골랐는지 항상 같이 돌려준다 — 이유를 못 대는 추천은 믿을 수 없다.
 */
function suggestOwner(date, time, placeId) {
  const adults = S.members.filter(m => m.role !== 'kid');
  if (!adults.length) return null;
  const blocked = adults.map(m => ({ m, why: awayReason(m, date, time) })).filter(x => x.why);
  const free = adults.filter(m => !blocked.some(b => b.m.id === m.id));
  if (!free.length) return null;
  const count = new Map();
  if (placeId) for (const e of S.events) {
    if (e.placeId !== placeId || e.sourceId === 'src_demo') continue;
    count.set(e.ownerId, (count.get(e.ownerId) || 0) + 1);
  }
  const best = free.slice().sort((a, b) => (count.get(b.id) || 0) - (count.get(a.id) || 0))[0];
  const why = [];
  for (const b of blocked) why.push(`${memberName(b.m.id)}는 ${b.why}`);
  const c = count.get(best.id) || 0;
  const total = [...count.values()].reduce((x, y) => x + y, 0);
  if (c && total) why.push(`이 장소는 지난 ${total}번 중 ${memberName(best.id)}가 ${c}번`);
  if (!why.length) return null;
  return { ownerId: best.id, why: why.join(' · ') };
}

/** 내가 언제 어디에 있는지 적어 두는 창. */
function awayDialog(m) {
  const rows = [...(m.away || []), {}].slice(0, 6);
  const row = (a, i) => `<fieldset class="fld aw-row"><legend>${i + 1}</legend>
    <div class="chips aw-days">${D.WD.map((w, d) => `<label><input type="checkbox" name="d${i}" value="${d}" ${(a.days || []).includes(d) ? 'checked' : ''}><span>${w}</span></label>`).join('')}</div>
    <div class="fld-row">
      <label class="fld"><span>무엇</span><input name="label${i}" maxlength="20" value="${esc(a.label || '')}" placeholder="대학원 · 현장강의"></label>
      <label class="fld"><span>어디</span><input name="where${i}" maxlength="20" value="${esc(a.where || '')}" placeholder="서울 · 집"></label>
    </div>
    <label class="fld"><span>어떤 상태</span><select name="kind${i}">${opt(M.AWAY_KINDS, a.kind || 'out')}</select></label>
    <div class="fld-row">
      <label class="fld"><span>시작 <small>(비우면 하루 종일)</small></span><input type="time" name="from${i}" value="${esc(a.from || '')}"></label>
      <label class="fld"><span>끝</span><input type="time" name="to${i}" value="${esc(a.to || '')}"></label>
    </div>
    <label class="fld"><span>언제까지 <small>(학기가 끝나는 날 등 · 비우면 계속)</small></span><input type="date" name="until${i}" value="${esc(a.until || '')}"></label>
  </fieldset>`;
  openDialog({
    title: `${esc(m.displayName)}는 언제 어디에 있나요`,
    body: `<p class="muted small">요일을 고른 줄만 저장돼요. 지우려면 요일을 모두 꺼 주세요.<br>
      여기 적은 건 <b>사실</b>이에요. 일정을 만들 때 누가 맡을지 고르는 데 쓰이고, 정하는 건 늘 사람이에요.</p>
      ${rows.map(row).join('')}`,
    actions: '<span class="sp"></span><button type="submit" value="save" class="btn-p">저장</button>',
    onSubmit(f) {
      const fd = new FormData(f);
      const next = [];
      for (let i = 0; i < rows.length; i++) {
        const days = fd.getAll(`d${i}`).map(Number);
        if (!days.length) continue;
        next.push({
          id: (rows[i] && rows[i].id) || M.newId('aw'), days,
          kind: String(fd.get(`kind${i}`) || 'out'),
          label: String(fd.get(`label${i}`) || '').trim(),
          where: String(fd.get(`where${i}`) || '').trim(),
          from: String(fd.get(`from${i}`) || ''), to: String(fd.get(`to${i}`) || ''),
          until: String(fd.get(`until${i}`) || ''),
        });
      }
      const before = m.away;
      m.away = next;
      if (!persist()) { m.away = before; return '저장하지 못했어요.'; }
      renderAll(); toast('적어 뒀어요.');
      return true;
    },
  });
}

/** 장소마다 다른 이름을 달아 둔다 — '소아과'로도 찾히게. */
function placeAkaDialog() {
  const used = id => S.events.filter(e => e.placeId === id).length;
  const list = S.places.slice().sort((a, b) => used(b.id) - used(a.id));
  if (!list.length) { toast('아직 장소가 없어요. 일정에 장소를 적으면 생겨요.'); return; }
  openDialog({
    title: '📍 장소 사전', cls: 'dlg-wide',
    body: `<p class="muted small">다른 이름을 쉼표로 적어 두면, 그렇게만 적어도 같은 장소로 알아봐요.<br>예) <b>튼튼소아과</b> → <code>소아과, 병원</code></p>
      ${list.map((p, i) => `<label class="fld"><span>${esc(p.name)} <small class="muted">· 일정 ${used(p.id)}번</small></span>
        <input name="aka${i}" maxlength="80" value="${esc((p.aka || []).join(', '))}" placeholder="다른 이름 (쉼표로)"></label>`).join('')}`,
    actions: '<span class="sp"></span><button type="submit" value="save" class="btn-p">저장</button>',
    onSubmit(f) {
      const fd = new FormData(f);
      const before = list.map(p => p.aka);
      list.forEach((p, i) => {
        p.aka = String(fd.get(`aka${i}`) || '').split(',').map(x => x.trim()).filter(Boolean).slice(0, 6);
      });
      if (!persist()) { list.forEach((p, i) => { p.aka = before[i]; }); return '저장하지 못했어요.'; }
      renderAll(); toast('장소 사전을 고쳤어요.');
      return true;
    },
  });
}

// ───────────────────── 🔗 이어 둔 기록 ─────────────────────

/** id 하나로 그 기록을 찾아, 무엇이고 뭐라고 부를지 돌려준다. */
function findRecord(id) {
  const p = S.posts.find(x => x.id === id);
  if (p) return { icon: '📷', what: '글', title: p.text || '사진', date: p.at,
    go: () => { if (p.photoId || p.photo) viewPhoto(p.id); else goFloor(member(p.memberId)?.floor || 1); } };
  const t = (S.trips || []).find(x => x.id === id);
  if (t) return { icon: '🧳', what: '여행', title: t.title, date: t.startDate, go: () => { setView('plan'); renderAll(); } };
  const e = S.events.find(x => x.id === id);
  if (e) return { icon: '📅', what: '일정', title: e.title, date: e.startDate, go: () => openEvent(e.id, e.startDate) };
  const i = S.issues.find(x => x.id === id);
  if (i) return { icon: '📝', what: '준비할 일', title: i.title, date: i.date, go: null };
  return null;
}

/** 이 기록에 이어 둔 것들. 어느 쪽에 적혔든 상대를 돌려준다. */
function linksOf(id) {
  return (S.links || []).map(l => {
    if (l.from === id) return { l, other: l.to, rel: M.RELS.find(r => r.k === l.rel), back: false };
    if (l.to === id) return { l, other: l.from, rel: M.RELS.find(r => r.k === l.rel), back: true };
    return null;
  }).filter(x => x && x.rel);
}

/** 글 아래에 붙는 '이어진 기록' 줄. 없으면 아무것도 안 내놓는다. */
function linkChipsHTML(id) {
  const rows = linksOf(id).map(x => ({ ...x, rec: findRecord(x.other) })).filter(x => x.rec);
  if (!rows.length) return '';
  return `<div class="lk-row">${rows.map(x => `<span class="lk">
    <button type="button" class="lk-go" data-action="link-go" data-id="${esc(x.other)}" title="${esc(x.back ? x.rel.rl : x.rel.l)}">${x.rec.icon} ${esc(x.rec.title).slice(0, 40)}</button>
    <button type="button" class="lk-x" data-action="link-del" data-id="${esc(x.l.id)}" aria-label="이 연결 풀기">✕</button>
  </span>`).join('')}</div>`;
}

/** 무엇과 이어 붙일지 고르는 창. 관계는 고른 것에서 저절로 정해진다. */
function linkDialog(post) {
  const dated = (a, b) => String(b.d || '').localeCompare(String(a.d || ''));
  const already = new Set(linksOf(post.id).map(x => x.other));
  const cand = [
    ...(S.trips || []).filter(canSee).map(t => ({ id: t.id, g: '🧳 여행', t: t.title, d: t.startDate, rel: 'PART_OF' })),
    ...S.events.filter(canSee).sort((a, b) => dated({ d: a.startDate }, { d: b.startDate })).slice(0, 15)
      .map(e => ({ id: e.id, g: '📅 일정', t: e.title, d: e.startDate, rel: 'ABOUT' })),
    ...S.posts.filter(x => x.id !== post.id && canSee(x) && x.filed !== false).sort((a, b) => dated({ d: a.at }, { d: b.at })).slice(0, 15)
      .map(x => ({ id: x.id, g: '📷 다른 글', t: x.text || '사진', d: x.at, rel: 'FOLLOWS' })),
  ].filter(c => !already.has(c.id));
  if (!cand.length) { toast('이어 붙일 것이 아직 없어요.'); return; }
  const groups = [...new Set(cand.map(c => c.g))];
  const body = `<p class="muted small">고른 것에 따라 어떻게 이어졌는지는 저절로 정해져요.</p>
    ${groups.map(g => `<fieldset class="fld lk-pick"><legend>${g}</legend>
      ${cand.filter(c => c.g === g).map((c, i) => `<label><input type="radio" name="to" value="${esc(c.id)}.${c.rel}" ${i === 0 && g === groups[0] ? 'checked' : ''}><span>${esc(String(c.t).slice(0, 40))}<small> · ${esc(c.d ? D.fmtDate(c.d) : '')}</small></span></label>`).join('')}
    </fieldset>`).join('')}`;
  openDialog({
    title: '🔗 이어 붙이기', body,
    actions: '<span class="sp"></span><button type="submit" value="save" class="btn-p">잇기</button>',
    onSubmit(f) {
      const v = String(new FormData(f).get('to') || '');
      const at = v.lastIndexOf('.');
      const to = v.slice(0, at), rel = v.slice(at + 1);
      if (!to || !M.RELS.some(r => r.k === rel) || !findRecord(to)) return '이어 붙일 것을 골라 주세요.';
      S.links ||= [];
      const id = M.linkId(post.id, rel, to);
      if (!S.links.some(l => l.id === id)) {
        S.links.push({ id, from: post.id, rel, to, at: new Date().toISOString(), by: ui.viewer, sourceId: 'src_manual' });
      }
      if (!persist()) { S.links = S.links.filter(l => l.id !== id); return '저장하지 못했어요.'; }
      renderAll(); toast('이어 붙였어요 🔗');
      return true;
    },
  });
}

// ───────────────────── 💬 글 댓글 · 공감 ─────────────────────
const commentsOn = id => (S.postComments || []).filter(c => c.postId === id && canSee(c))
  .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
const reactionsOn = id => (S.postReactions || []).filter(x => x.postId === id);
const myReaction = id => (S.postReactions || []).find(x => x.postId === id && x.memberId === ui.viewer);

/** 공감 단추 줄 — 한 사람이 글마다 하나만. 같은 걸 다시 누르면 취소된다. */
function reactionRowHTML(p, compact = false) {
  const all = reactionsOn(p.id);
  const mine = myReaction(p.id);
  // 문자형에서는 네 개를 늘 펼쳐 두지 않는다. 말풍선마다 단추 네 개가 서 있으면
  // 글보다 단추가 많아져 읽히지 않는다. 받은 공감만 보여 주고, 누를 때 펼친다.
  const pick = !compact || ui.openRx.has(p.id);
  const one = r => {
    const who = all.filter(x => x.kind === r.k);
    if (compact && !pick && !who.length) return '';
    const on = !!mine && mine.kind === r.k;
    const names = who.map(x => memberName(x.memberId)).join('·');
    return `<button type="button" class="rx${on ? ' on' : ''}" data-action="react" data-id="${p.id}" data-kind="${r.k}"
      aria-pressed="${on}" aria-label="${esc(r.l)}${who.length ? ` ${who.length}명` : ''}" title="${esc(r.l)}${names ? ` · ${esc(names)}` : ''}"
      ><span class="rx-e" aria-hidden="true">${r.e}</span>${who.length ? `<b>${who.length}</b>` : ''}</button>`;
  };
  const add = compact
    ? `<button type="button" class="rx rx-add${pick ? ' on' : ''}" data-action="rx-open" data-id="${p.id}"
        aria-expanded="${pick}" aria-label="공감 고르기" title="공감 고르기"><span class="rx-e" aria-hidden="true">${pick ? '×' : '☺'}</span></button>`
    : '';
  return `<div class="rx-row" role="group" aria-label="이 글에 공감하기">${M.REACTIONS.map(one).join('')}${add}</div>`;
}

/** 댓글 펼치기 단추 — 달린 수를 보여 준다 */
function commentToggleHTML(p, compact = false) {
  const nc = commentsOn(p.id).length;
  const open = ui.openComments.has(p.id);
  return `<button type="button" class="pc-toggle${open ? ' on' : ''}" data-action="toggle-comments" data-id="${p.id}" aria-expanded="${open}"
    aria-label="댓글 ${nc}개">💬${nc ? ` ${nc}` : compact ? '' : ' 댓글 달기'}${nc && !compact ? '개' : ''}</button>`;
}

/** 댓글 목록과 쓰는 칸 (공감 줄은 빼고) */
function postCommentsHTML(p, compact = false) {
  const list = commentsOn(p.id);
  const open = ui.openComments.has(p.id);
  const when = c => (compact ? stampTime(c.createdAt) : D.fmtStamp(c.createdAt));
  const one = c => `<li style="--c:${member(c.authorId)?.color || '#FF8FB8'}">${face(member(c.authorId))}<div><p><b>${esc(memberName(c.authorId))}</b> ${linkify(c.text)}</p><small>${esc(when(c))}${c.editedAt ? ' · 수정됨' : ''}</small></div><span class="post-btns">${c.authorId === ui.viewer ? `<button type="button" class="btn-x" data-action="edit-pcomment" data-id="${c.id}">고치기</button>` : ''}<button type="button" class="btn-x" data-action="del-pcomment" data-id="${c.id}" aria-label="댓글 지우기">✕</button></span></li>`;
  return `${list.length ? `<ul class="gb-list pc-list">${list.map(one).join('')}</ul>` : ''}
    ${open ? `<form class="gb-form pc-form" data-submit="post-comment" data-id="${p.id}">
      <span class="gb-me">${face(member(ui.viewer))}</span>
      <input name="text" maxlength="200" required placeholder="${esc(memberName(ui.viewer))}(으)로 댓글 남기기" aria-label="댓글">
      <button class="btn-p btn-sm">남기기</button>
    </form>` : ''}`;
}

/** 글 아래 붙는 공감 줄 + 댓글 목록 + 쓰는 칸 (방 안에서 쓰는 칸 모양) */
function postFootHTML(p) {
  const list = commentsOn(p.id);
  const open = ui.openComments.has(p.id);
  const one = c => `<li style="--c:${member(c.authorId)?.color || '#FF8FB8'}">${face(member(c.authorId))}<div><p><b>${esc(memberName(c.authorId))}</b> ${linkify(c.text)}</p><small>${D.fmtStamp(c.createdAt)}${c.editedAt ? ' · 수정됨' : ''}</small></div><span class="post-btns">${c.authorId === ui.viewer ? `<button type="button" class="btn-x" data-action="edit-pcomment" data-id="${c.id}">고치기</button>` : ''}<button type="button" class="btn-x" data-action="del-pcomment" data-id="${c.id}" aria-label="댓글 지우기">✕</button></span></li>`;
  return `<div class="pc-wrap">
    ${reactionRowHTML(p)}
    ${list.length ? `<ul class="gb-list pc-list">${list.map(one).join('')}</ul>` : ''}
    <button type="button" class="pc-toggle${open ? ' on' : ''}" data-action="toggle-comments" data-id="${p.id}" aria-expanded="${open}">💬 ${list.length ? `댓글 ${list.length}개` : '댓글 달기'}</button>
    ${open ? `<form class="gb-form pc-form" data-submit="post-comment" data-id="${p.id}">
      <span class="gb-me">${face(member(ui.viewer))}</span>
      <input name="text" maxlength="200" required placeholder="${esc(memberName(ui.viewer))}(으)로 댓글 남기기" aria-label="댓글">
      <button class="btn-p btn-sm">남기기</button>
    </form>` : ''}
  </div>`;
}

function toggleReaction(postId, kind) {
  const p = S.posts.find(x => x.id === postId);
  if (!p || !canSee(p) || !M.REACTIONS.some(r => r.k === kind)) return;
  S.postReactions ||= [];
  const i = S.postReactions.findIndex(x => x.postId === postId && x.memberId === ui.viewer);
  const at = new Date().toISOString();
  if (i >= 0 && S.postReactions[i].kind === kind) S.postReactions.splice(i, 1);
  else if (i >= 0) S.postReactions[i] = { ...S.postReactions[i], kind, at };
  // id 를 글·사람으로 정해 둔다 — 두 기기에서 같이 눌러도 한 줄로 합쳐지게.
  else S.postReactions.push({ id: `rx_${postId}.${ui.viewer}`, postId, memberId: ui.viewer, kind, at, sourceId: 'src_manual' });
  ui.openRx.delete(postId);   // 골랐으면 접는다 — 다시 조용한 한 줄로
  persist(); renderAll();
}

function editPostComment(id) {
  const c = (S.postComments || []).find(x => x.id === id);
  if (!mineOnly(c)) return;
  openDialog({
    title: '댓글 고치기',
    body: `<label class="fld"><span>댓글</span><textarea name="text" rows="3" maxlength="200" required>${esc(c.text)}</textarea></label>
      <p class="muted small">🔗 http 로 시작하는 주소를 적으면 눌러서 열 수 있는 링크가 돼요.</p>`,
    actions: '<span class="sp"></span><button type="submit" value="save" class="btn-p">저장</button>',
    onMount(f) { f.text.focus(); f.text.setSelectionRange(f.text.value.length, f.text.value.length); },
    onSubmit(f) {
      const text = f.text.value.trim();
      if (!text) return '내용을 적어 주세요.';
      const before = { text: c.text, editedAt: c.editedAt };
      c.text = text;
      c.editedAt = new Date().toISOString();
      if (!persist()) { Object.assign(c, before); renderAll(); return '저장하지 못했어요.'; }
      renderAll(); toast('고쳤어요.');
      return true;
    },
  });
}

async function viewPhoto(id) {
  const post = S.posts.find(x => x.id === id);
  if (!post || !canSee(post)) return;
  const src = post.photo || await PH.get(post.photoId);
  if (!src) { toast('사진을 불러오지 못했어요. 연결을 확인해 주세요.', 'err'); return; }
  openDialog({
    title: `${esc(memberName(post.memberId))}의 사진`,
    cls: 'dlg-photo',
    body: `<img class="photo-big" src="${esc(src)}" alt="${esc(memberName(post.memberId))}의 사진">
      ${post.text ? `<p class="photo-cap">${esc(post.text)}</p>` : ''}
      <p class="photo-meta">${D.fmtStamp(post.createdAt)} · ${esc(memberName(post.createdBy))} 씀</p>`,
    actions: '<span class="sp"></span><button type="button" class="btn-p" data-close>닫기</button>',
    onMount(f) { f.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => $('#dlg').close())); },
  });
}

/**
 * 원본이 어디 있는지 한 줄 — 자리표.
 * 여기 담긴 사진은 작게 줄인 미리보기뿐이다. 이 줄이 원본으로 가는 길이다.
 * 주소는 http(s) 가 아니면 내놓지 않는다.
 */
function traceHTML(p) {
  const t = p.trace || {};
  const w = M.TRACE_WHERE.find(o => o.k === t.where);
  const u = safeUrl(p.url);
  if (!w && !t.hint && !u) return '';
  const label = [w && w.l, t.hint].filter(Boolean).map(esc).join(' · ');
  return `<span class="trace" title="원본이 있는 곳">📍${label ? ` ${label}` : ''}${u ? ` <a class="ln" href="${u}" target="_blank" rel="noopener noreferrer">원본 열기</a>` : ''}</span>`;
}

const unfiled = () => S.posts.filter(p => p.filed === false && canSee(p))
  .sort((a, b) => (a.at || '').localeCompare(b.at || ''));

/**
 * 미분류함.
 *
 * 넣는 순간에 분류를 강요하면 사람은 안 넣는다. 그래서 던져넣을 때는 날짜만 받고,
 * 여행에 붙이거나 설명을 다는 건 마음먹었을 때 여기서 한다.
 */
function inboxCard() {
  const list = unfiled();
  if (!list.length) return '';
  const trips = (S.trips || []).filter(t => canSee(t)).sort((a, b) => (b.startDate || '').localeCompare(a.startDate || ''));
  const tripOpts = (sel) => `<option value="">여행 연결 안 함</option>` +
    trips.map(t => `<option value="${t.id}" ${t.id === sel ? 'selected' : ''}>${esc(t.title)} · ${esc(D.fmtDate(t.startDate))}</option>`).join('');
  return `<section class="card o-2 card-inbox"><header class="card-h"><h2>🗃️ 미분류함 <span class="pill">${list.length}</span></h2>
      <button type="button" class="btn-p btn-sm" data-action="inbox-shot">📷 사진 던져넣기</button></header>
    <p class="muted small">던져넣을 땐 <b>날짜만</b> 있으면 돼요. 한 줄 설명을 달아 두면 나중에 찾기가 훨씬 쉬워요.</p>
    <ul class="inbox">${list.map(p => `<li class="inbox-it">
      ${p.photoId || p.photo ? `<button type="button" class="inbox-th${p.photo || PH.peek(p.photoId) ? '' : ' ph-wait'}" data-action="view-photo" data-id="${p.id}" aria-label="사진 크게 보기"><img ${p.photo || PH.peek(p.photoId) ? `src="${esc(p.photo || PH.peek(p.photoId))}"` : `data-ph="${esc(p.photoId)}"`} alt="" draggable="false"></button>` : '<span class="inbox-th inbox-note">📝</span>'}
      <div class="inbox-f">
        <input class="inbox-tx" data-change="inbox-text" data-id="${p.id}" maxlength="140" value="${esc(p.text || '')}" placeholder="한 줄 설명 (예: 유안이 첫 바다)" aria-label="설명">
        <div class="inbox-row">
          <input type="date" data-change="inbox-at" data-id="${p.id}" value="${esc(p.at || D.today())}" aria-label="언제 있었던 일">
          <select data-change="inbox-trip" data-id="${p.id}" aria-label="여행 연결">${tripOpts(p.tripId)}</select>
          <select data-change="inbox-where" data-id="${p.id}" aria-label="원본이 있는 곳">${opt([{ k: '', l: '📍 원본 어디에?' }, ...M.TRACE_WHERE], p.trace?.where || '')}</select>
        </div>
      </div>
      <div class="inbox-b">
        <button type="button" class="btn-p btn-sm" data-action="inbox-file" data-id="${p.id}">정리 완료</button>
        <button type="button" class="btn-x" data-action="del-post" data-id="${p.id}">삭제</button>
      </div>
    </li>`).join('')}</ul>
    <div class="btn-row"><button type="button" class="btn-s" data-action="inbox-file-all">전부 정리 완료로</button></div>
  </section>`;
}

/**
 * 사진 여러 장을 한꺼번에 미분류함에 넣는다.
 * 여기 담는 건 작게 줄인 미리보기뿐이다 — 원본은 휴대폰에 그대로 두고,
 * 날짜를 단서로 나중에 사진첩에서 찾는다. 2년치 원본을 품으면 용량이 터진다.
 */
const localDay = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
async function importPhotos(files) {
  const list = [...files].slice(0, 30);
  if (!list.length) return;
  const mark = S.posts.length;
  toast(`사진 ${list.length}장을 줄이는 중…`);
  let ok = 0;
  for (const f of list) {
    try {
      const photo = await resizeImage(f, 480);
      // 사진의 시각은 '그 자리의 시각'이다. UTC 로 바꾸면 새벽에 찍은 게 전날로 밀린다.
      const at = f.lastModified ? localDay(new Date(f.lastModified)) : D.today();
      const post = {
        id: M.newId('po'), memberId: ui.viewer, text: '', photo: null, photoId: null, at, url: '', tripId: null, filed: false,
        createdAt: new Date().toISOString(), createdBy: ui.viewer, visibility: 'family', sourceId: 'src_manual',
      };
      attachPhoto(post, photo);
      S.posts.push(post);
      ok++;
    } catch { /* 한 장을 못 읽어도 나머지는 넣는다 */ }
  }
  if (!ok) { toast('사진을 읽지 못했어요.', 'err'); return; }
  if (!persist()) {
    for (const x of S.posts.slice(mark)) detachPhoto(x);
    S.posts.length = mark; renderAll(); toast('저장 공간이 모자라요. 몇 장씩 나눠 넣어 주세요.', 'err'); return;
  }
  renderAll();
  toast(`미분류함에 ${ok}장 넣었어요. 정리는 나중에 해도 돼요.`);
}

/** 날짜 구분선에 쓰는 이름 — 오늘·어제는 그렇게 부른다 */
function dayLabel(d) {
  const t = D.today();
  if (d === t) return '오늘';
  if (d === D.addDays(t, -1)) return '어제';
  return D.fmtDate(d, { year: d.slice(0, 4) !== t.slice(0, 4) });
}
/** 글이 올라온 시각(서울 시계)에서 '21:03' */
const stampTime = iso => (iso ? D.seoul(new Date(iso).getTime()).time : '');

/**
 * 집 전체 화면에서 보는, 온 가족의 짧은 글·사진 — 문자처럼.
 *
 * 전에는 가로 2칸 격자였다. 그래서 같은 줄에 어제 글과 오늘 글이 나란히 놓여,
 * 시간 순으로 읽을 수가 없었다. 이제 위에서 아래로 흐른다 —
 * 날짜가 바뀌면 구분선이 들어가고, 가장 최근 글이 맨 위에 온다.
 * 문자와 달리 위가 최신인 이유는, 이게 집 전체 화면에 놓인 '요약 칸'이기 때문이다.
 * 맨 아래로 내려가야 새 글이 보이면 요약이 아니다.
 * 내가 올린 글은 오른쪽, 남이 올린 글은 왼쪽. 그 자리는 문자와 같다.
 */
function allPostsCard() {
  // 최근 것이 먼저 — 맨 위가 가장 최근이다.
  const all = S.posts.filter(p => canSee(p) && p.filed !== false)
    .sort((a, b) => (b.at || '').localeCompare(a.at || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
  const posts = all.slice(0, ui.postsShown);
  const me = member(ui.viewer);
  let lastDay = '', lastWho = '';
  const rows = posts.map(p => {
    const day = p.at || (p.createdAt || '').slice(0, 10);
    const sep = day !== lastDay ? `<p class="chat-day"><span>${esc(dayLabel(day))}</span></p>` : '';
    const sameWho = day === lastDay && p.memberId === lastWho;   // 문자처럼, 이어지는 글은 이름을 되풀이하지 않는다
    lastDay = day; lastWho = p.memberId;
    const m = member(p.memberId);
    const mine = p.memberId === ui.viewer;
    const postedOn = (p.createdAt || '').slice(0, 10);
    return `${sep}<article class="chat-row${mine ? ' mine' : ''}${sameWho ? ' tight' : ''}" style="--c:${m?.color || '#FF8FB8'}">
      <span class="chat-face">${sameWho ? '' : face(m)}</span>
      <div class="chat-b">
        ${sameWho ? '' : `<p class="chat-who"><button type="button" class="link-ev" data-action="go-floor" data-floor="${m?.floor || 1}">${esc(memberName(p.memberId))}</button>${p.createdBy && p.createdBy !== p.memberId ? `<small> · ${esc(memberName(p.createdBy))} 씀</small>` : ''}${srcTag(p)}</p>`}
        <div class="bubble">${postPhotoHTML(p)}${p.text ? `<p>${linkify(p.text)}</p>` : ''}</div>
        <div class="chat-meta"><time>${esc(stampTime(p.createdAt))}</time>${postedOn && postedOn !== day ? `<span>${esc(D.fmtDate(postedOn, { wd: false }))}에 올림</span>` : ''}${p.editedAt ? '<span>수정됨</span>' : ''}${p.visibility === 'private' ? '<span>🔒</span>' : ''}${traceHTML(p)}
          ${p.relay ? (p.relay.ackBy
            ? `<span class="ack-ok">✅ ${esc(memberName(p.relay.ackBy))} 확인</span>`
            : `<button type="button" class="pc-toggle ack-ask" data-action="post-ack" data-id="${p.id}">✅ 확인했어요</button>`) : ''}
          ${reactionRowHTML(p, true)}${commentToggleHTML(p, true)}<button type="button" class="pc-toggle" data-action="link-add" data-id="${p.id}" aria-label="이어 붙이기">🔗</button>
          <span class="post-btns"><button type="button" class="btn-x" data-action="edit-post" data-id="${p.id}">고치기</button><button type="button" class="btn-x" data-action="del-post" data-id="${p.id}" aria-label="글 삭제">✕</button></span></div>
        ${linkChipsHTML(p.id)}
        ${commentsOn(p.id).length || ui.openComments.has(p.id)
          ? `<div class="chat-thread">${postCommentsHTML(p, true)}</div>` : ''}
      </div>
    </article>`;
  }).join('');
  return `<section class="card o-7"><header class="card-h"><h2>짧은 글 · 사진</h2>
      <button type="button" class="btn-p btn-sm" data-action="new-post" data-id="${ui.viewer}">+ 글 쓰기</button></header>
    ${posts.length ? `<div class="chat">
      ${rows}
      ${all.length > posts.length ? `<button type="button" class="chat-more" data-action="posts-more">↓ 이전 글 ${all.length - posts.length}개 더 보기</button>` : ''}
    </div>` : empty('📷', `아직 남긴 글이나 사진이 없어요.`, `<button type="button" class="btn-s" data-action="new-post" data-id="${ui.viewer}">${esc(me?.displayName || '나')}의 방에 글 쓰기</button>`)}
  </section>`;
}

/* ───────────────────────── 가족 대화 ─────────────────────────
 *
 * 짧은 글(posts)을 그대로 쓴다. 새 종류를 만들지 않는 이유는 디스코드 중계가
 * posts 만 보기 때문이다 — 따로 만들면 이 화면만 디스코드와 끊긴다. 여기서 보낸
 * 말이 1분 안에 디스코드로 나가고, 디스코드에서 온 말이 같은 자리에 들어온다.
 *
 * 집 화면의 '짧은 글·사진' 카드와 같은 글을 보되 순서가 반대다. 메신저처럼
 * 오래된 것이 위, 새 것이 아래고 쓰는 칸이 화면 아래에 붙어 있다. 집 화면은
 * 훑어보는 자리고 여기는 주고받는 자리라, 같은 글이어도 읽는 방향이 다르다.
 */
const talkSorted = () => S.posts.filter(p => canSee(p) && p.filed !== false)
  .sort((a, b) => String(a.createdAt || a.at || '').localeCompare(String(b.createdAt || b.at || '')));

/** 이 기기에서 대화를 마지막으로 본 뒤에 '남이' 올린 글 수 */
function talkUnread() {
  const seen = ui.talkSeen || '';
  return talkSorted().filter(p => p.memberId !== ui.viewer && String(p.createdAt || '') > seen).length;
}
function markTalkSeen() {
  ui.talkSeen = new Date().toISOString();
  savePref('talkSeen', ui.talkSeen);
  paintTalkBadge();
}
/** 탭에 붙는 안 읽은 개수. 화면을 다시 그리지 않고 숫자만 갈아 끼운다. */
function paintTalkBadge() {
  const n = ui.view === 'talk' ? 0 : talkUnread();
  $$('.tab-badge').forEach(b => { b.textContent = n > 99 ? '99+' : String(n); b.hidden = !n; });
}

function talkRowsHTML() {
  let lastDay = '', lastWho = '';
  return talkSorted().map(p => {
    const day = p.at || (p.createdAt || '').slice(0, 10);
    const sep = day !== lastDay ? `<p class="chat-day"><span>${esc(dayLabel(day))}</span></p>` : '';
    const sameWho = day === lastDay && p.memberId === lastWho;
    lastDay = day; lastWho = p.memberId;
    const m = member(p.memberId);
    const mine = p.memberId === ui.viewer;
    return `${sep}<article class="chat-row${mine ? ' mine' : ''}${sameWho ? ' tight' : ''}" style="--c:${m?.color || '#FF8FB8'}">
      <span class="chat-face">${sameWho ? '' : face(m)}</span>
      <div class="chat-b">
        ${sameWho ? '' : `<p class="chat-who">${esc(memberName(p.memberId))}${p.createdBy && p.createdBy !== p.memberId ? `<small> · ${esc(memberName(p.createdBy))} 씀</small>` : ''}</p>`}
        <div class="bubble">${postPhotoHTML(p)}${p.text ? `<p>${linkify(p.text)}</p>` : ''}</div>
        <div class="chat-meta"><time>${esc(stampTime(p.createdAt))}</time>${p.visibility === 'private' ? '<span>🔒</span>' : ''}
          ${p.relay ? (p.relay.ackBy
            ? `<span class="ack-ok">✅ ${esc(memberName(p.relay.ackBy))} 확인</span>`
            : `<button type="button" class="pc-toggle ack-ask" data-action="post-ack" data-id="${p.id}">✅ 확인했어요</button>`) : ''}
          <span class="post-btns"><button type="button" class="btn-x" data-action="edit-post" data-id="${p.id}">고치기</button><button type="button" class="btn-x" data-action="del-post" data-id="${p.id}" aria-label="글 삭제">✕</button></span></div>
      </div>
    </article>`;
  }).join('');
}

function renderTalk() {
  const kid = member(kidId());
  // 쪽지는 아이 화면에만 크게 뜬다. 그래서 받는 사람으로 고를 수 있는 것도 아이뿐이다.
  const canNote = kid && ui.viewer !== kid.id;
  const rows = talkRowsHTML();
  $('#talkBody').innerHTML = `<div class="talk-scroll" id="talkScroll">
      ${rows ? `<div class="chat">${rows}</div>`
        : empty('🗨️', '아직 주고받은 말이 없어요.', '<p class="muted small">아래 칸에 적어 보내면 디스코드에도 그대로 가요.</p>')}
    </div>
    <form class="talk-bar" data-submit="talk-send">
      <span class="talk-me">${face(member(ui.viewer))}</span>
      <button type="button" class="ibtn" data-action="view" data-view="ask"
        aria-label="AI 비서 열기" title="AI 비서에게 묻거나 시키기">💬</button>
      ${canNote ? `<select name="to" class="ito" aria-label="받는 사람">
        <option value="">가족 전체</option>
        <option value="${esc(kid.id)}">${esc(kid.displayName)}에게</option>
      </select>` : '<input type="hidden" name="to" value="">'}
      <div class="ifield">
        <input name="text" maxlength="300" required autocomplete="off"
          placeholder="${esc(memberName(ui.viewer))}(으)로 보내기" aria-label="보낼 말">
        <button class="isend" aria-label="보내기"><span aria-hidden="true">↑</span></button>
      </div>
    </form>`;
  // 메신저처럼 늘 맨 아래(가장 새 글)가 먼저 보인다.
  // 글이 페이지와 함께 흐르므로 스크롤도 페이지 것을 움직인다. 사진은 뒤늦게
  // 들어와 키를 늘리므로 한 번 더 내린다 — 안 그러면 사진이 많은 날 중간에 선다.
  const toEnd = () => { if (ui.view === 'talk') window.scrollTo({ top: document.body.scrollHeight }); };
  requestAnimationFrame(toEnd);
  setTimeout(toEnd, 180);
  markTalkSeen();
}


function lobbyPanels() {
  const t = D.today();
  const today = instances(t, t);
  const iss = issuesOn(t);
  const up = instances(D.addDays(t, 1), D.addDays(t, 7)).filter(i => i.ev.status !== 'cancelled').slice(0, 6);
  const main = `<section class="card o-5"><header class="card-h"><h2>가족 상태</h2><span class="hint">각자 직접 설정한 상태예요</span></header>
    <div class="status-grid">${S.members.map(statusCard).join('')}</div></section>
  ${inboxCard()}
  ${allPostsCard()}`;
  const side = `
  <section class="card card-today o-3"><header class="card-h"><h2>오늘의 가족 일정</h2><button type="button" class="btn-p btn-sm" data-action="new-event" data-date="${t}">+ 일정</button></header>
    ${today.length ? `<ul class="ev-list">${today.map(i => evRow(i)).join('')}</ul>` : empty('☁️', '오늘은 등록된 가족 일정이 없어요.', `<button type="button" class="btn-s" data-action="new-event" data-date="${t}">일정 추가하기</button>`)}
  </section>
  <section class="card card-issue o-4"><header class="card-h"><h2>오늘의 이슈 · 준비할 일</h2><button type="button" class="btn-p btn-sm" data-action="new-issue" data-date="${t}">+ 이슈</button></header>
    ${iss.length ? `<ul class="is-list">${iss.map(i => issueRow(i)).join('')}</ul>` : empty('🎒', '오늘 챙길 일이 없어요.', `<button type="button" class="btn-s" data-action="new-issue" data-date="${t}">준비할 일 추가</button>`)}
  </section>
  <section class="card o-7"><header class="card-h"><h2>다가오는 일정</h2><button type="button" class="btn-g" data-action="view" data-view="cal">캘린더 →</button></header>
    ${up.length ? `<ul class="ev-list ev-compact">${up.map(i => evRow(i, { showDate: true })).join('')}</ul>` : empty('📭', '앞으로 7일 동안 예정된 일정이 없어요.')}
  </section>
  ${activityCard()}
  ${planSummaryCard()}`;
  return { main, side };
}

// ───────────────────── 🌟 칭찬 스티커 · 보상 ─────────────────────
const rewards = () => S.family.rewards;            // 목표 개수·보상 이름
const praise = () => (S.praise ||= []);            // 스티커 한 장이 한 줄
const praiseById = id => praise().find(x => x.id === id);
const prizes = () => (S.prizes ||= []);            // 받은 보상 한 번이 한 줄
/** 마지막 보상 이후 모은 스티커 — 보상을 받으면 0개부터 다시 모은다 */
const sinceLast = () => {
  const last = prizes().reduce((t, x) => (String(x.at || '') > t ? String(x.at) : t), '');
  return praise().filter(x => (x.at || '') > last)
    .sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
};
function rewardCardHTML(m) {
  const r = rewards();
  const got = sinceLast();
  const n = got.length, goal = Math.max(1, r.goal);
  const full = n >= goal;
  const row = [...Array(Math.min(goal, 30))].map((_, i) => i < n
    ? `<button type="button" class="pz-dot on" data-action="praise-show" data-id="${got[i].id}" title="${esc(got[i].reason || '칭찬!')}" aria-label="${i + 1}번째 칭찬 보기">${esc(got[i].emoji || '⭐')}</button>`
    : '<span class="pz-dot"></span>').join('');
  const recent = got.slice(-4).reverse();
  return `<section class="card card-praise o-3" style="--c:${m.color}">
    <header class="card-h"><h2>🌟 칭찬 스티커</h2>
      <button type="button" class="btn-g btn-sm" data-action="reward-setup">보상 정하기</button></header>
    <p class="pz-count"><b>${n}</b> / ${goal}개</p>
    <div class="pz-board">${row}</div>
    <div class="pz-bar"><i style="width:${Math.min(100, Math.round(n / goal * 100))}%"></i></div>
    <p class="pz-prize">🎁 ${r.prize ? esc(r.prize) : '<span class="muted">보상을 아직 안 정했어요</span>'}</p>
    <p class="pz-left">${full ? '<b>다 모았어요! 보상 받을 수 있어요 🎉</b>' : `${goal - n}개만 더 모으면 받아요!`}</p>
    <div class="btn-row">
      <button type="button" class="btn-p" data-action="reward-add" data-id="${m.id}">+ 칭찬 스티커 주기</button>
      ${full && r.prize ? '<button type="button" class="btn-s" data-action="reward-claim">🎁 보상 받기</button>' : ''}
    </div>
    ${recent.length ? `<ul class="pz-log">${recent.map(x => `<li><span class="pz-e">${esc(x.emoji || '⭐')}</span><span>${esc(x.reason || '칭찬!')}</span><small>${esc(memberName(x.by))} · ${D.fmtStamp(x.at)}</small></li>`).join('')}</ul>` : ''}
    ${prizes().length ? `<p class="muted small">지금까지 받은 보상 ${prizes().length}번 · 가장 최근 ${esc(prizes()[prizes().length - 1].prize)}</p>` : ''}
  </section>`;
}
/** 붙은 스티커 한 장 — 어떤 칭찬이었는지, 누가 언제 줬는지. */
function praiseDialog(x) {
  openDialog({
    title: '칭찬 스티커', cls: 'dlg-praise',
    body: `<div class="pz-show">
        <span class="pz-big" aria-hidden="true">${esc(x.emoji || '⭐')}</span>
        <p class="pz-why">${esc(x.reason || '칭찬!')}</p>
        <p class="muted small">${esc(memberName(x.by))}가 줬어요 · ${esc(D.fmtStamp(x.at))}</p>
      </div>`,
    actions: '<span class="sp"></span><button type="submit" value="close" class="btn-p">닫기</button>',
    onSubmit: () => true,
  });
}
function giveSticker(memberId) {
  const body = `<fieldset class="fld chips pz-pick"><legend>스티커</legend>
      ${M.PRAISE.map((e, i) => `<label><input type="radio" name="emoji" value="${e}" ${i === 0 ? 'checked' : ''}><span>${e}</span></label>`).join('')}</fieldset>
    <label class="fld"><span>어떤 칭찬인가요?</span><input name="reason" maxlength="40" required placeholder="예) 양치 혼자 했어요"></label>`;
  openDialog({
    title: '칭찬 스티커 주기', body,
    actions: '<span class="sp"></span><button type="submit" value="save" class="btn-p">주기</button>',
    onMount(f) { f.reason.focus(); },
    onSubmit(f) {
      const fd = new FormData(f);
      const reason = String(fd.get('reason') || '').trim();
      if (!reason) return '어떤 칭찬인지 적어 주세요.';
      // 스티커 한 장이 자기 줄로 올라간다 — 다른 기기가 덮어쓸 수 없다. 그래서 개수도 줄이지 않는다.
      praise().push({ id: M.newId('pz'), memberId, emoji: String(fd.get('emoji') || '⭐'), reason, by: ui.viewer, at: new Date().toISOString(), sourceId: 'src_manual' });
      logActivity('member', memberId, `칭찬 스티커를 받았어요 — ${reason}`);
      ui.celebrate = { id: memberId, until: Date.now() + 2600 };
      persist(); renderAll(); toast('칭찬 스티커를 줬어요 🌟');
      return true;
    },
  });
}
function rewardSetup() {
  const r = rewards();
  const body = `<label class="fld"><span>보상</span><input name="prize" maxlength="60" value="${esc(r.prize)}" placeholder="예) 놀이공원 가기"></label>
    <label class="fld"><span>스티커 몇 개를 모으면 받나요?</span><input type="number" name="goal" min="1" max="100" required value="${r.goal}"></label>
    <p class="muted small">보상을 받으면 스티커는 0개부터 다시 모아요. 지금까지 기록은 남아요.</p>`;
  openDialog({
    title: '보상 정하기', body,
    actions: '<span class="sp"></span><button type="submit" value="save" class="btn-p">저장</button>',
    onSubmit(f) {
      const fd = new FormData(f);
      const goal = Math.round(+fd.get('goal'));
      if (!Number.isFinite(goal) || goal < 1 || goal > 100) return '1부터 100 사이로 정해 주세요.';
      r.prize = String(fd.get('prize') || '').trim().slice(0, 60);
      r.goal = goal;
      persist(); renderAll(); toast('보상을 정했어요 🎁');
      return true;
    },
  });
}
function claimReward() {
  const r = rewards();
  const n = sinceLast().length;
  if (n < r.goal || !r.prize) return;
  if (!confirm(`'${r.prize}' 보상을 받을까요?\n스티커는 0개부터 다시 모아요.`)) return;
  prizes().push({ id: M.newId('rw'), prize: r.prize, count: n, at: new Date().toISOString(), sourceId: 'src_manual' });
  logActivity('family', 'main', `🎁 보상을 받았어요 — ${r.prize}`);
  const kid = S.members.find(x => x.role === 'kid');
  if (kid) ui.celebrate = { id: kid.id, until: Date.now() + 3200 };
  persist(); renderAll(); toast(`🎁 ${r.prize} — 축하해요!`);
}

function memberPanels(m) {
  const t = D.today();
  const st = avatarState(m);
  const s = st.status;
  const mood = s && M.MOODS.find(x => x.k === s.mood);
  const mine = new Set([m.id]);
  const today = instances(t, t, mine);
  const memos = S.issues
    .filter(i => canSee(i) && i.ownerId === m.id && i.date >= t && i.date <= D.addDays(t, 7) && (!i.done || i.date === t))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.done - b.done) || prioRank[a.priority] - prioRank[b.priority]);
  const posts = S.posts.filter(p => p.memberId === m.id && canSee(p) && p.filed !== false)
    .sort((a, b) => (b.at || '').localeCompare(a.at || '') || b.createdAt.localeCompare(a.createdAt)).slice(0, 8);
  const gb = S.guestbook.filter(g => g.roomOwnerId === m.id && canSee(g)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 20);
  const side = `
  ${m.role === 'kid' ? `<section class="card o-3"><header class="card-h"><h2>🧒 ${esc(m.displayName)} 화면</h2></header>
    <p class="muted small">데스크탑에 띄워 두면 ${esc(m.displayName)}가 혼자 쓸 수 있어요. 큰 단추, 읽어 주기, 엄마·아빠 쪽지가 들어 있어요.</p>
    <button type="button" class="btn-p" data-action="kid-open">${esc(m.displayName)} 화면 열기</button></section>` : ''}
    ${m.role === 'kid' ? rewardCardHTML(m) : ''}
  <section class="card me-status o-3" style="--c:${m.color}"><header class="card-h"><h2>오늘의 상태</h2><button type="button" class="btn-s" data-action="edit-status" data-id="${m.id}">바꾸기</button></header>
    <div class="speech${st.stale ? ' is-stale' : ''}">${s?.text && canSee({ ...s, ownerId: m.id }) ? esc(s.text) : '<span class="muted">아직 상태 메시지가 없어요</span>'}</div>
    <dl class="kv">
      <div><dt>지금</dt><dd><span class="pill act-${st.act}">${esc(st.label)}</span></dd></div>
      <div><dt>기분</dt><dd>${mood && !st.stale ? `${mood.e} ${mood.l}` : '<span class="muted">—</span>'}</dd></div>
      <div><dt>기준</dt><dd class="small">${esc(st.basis)}</dd></div>
    </dl>
  </section>
  <section class="card o-4"><header class="card-h"><h2>오늘 일정</h2><button type="button" class="btn-p btn-sm" data-action="new-event" data-date="${t}" data-owner="${m.id}">+ 일정</button></header>
    ${today.length ? `<ul class="ev-list">${today.map(i => evRow(i)).join('')}</ul>` : empty('🌷', `오늘 ${esc(m.displayName)}의 일정은 없어요.`)}
  </section>
  <section class="card o-5"><header class="card-h"><h2>관련 메모 · 준비</h2><button type="button" class="btn-p btn-sm" data-action="new-issue" data-date="${t}" data-owner="${m.id}">+ 메모</button></header>
    ${memos.length ? `<ul class="is-list">${memos.map(i => issueRow(i, { showDate: i.date !== t })).join('')}</ul>` : empty('📝', '이번 주에 챙길 메모가 없어요.')}
  </section>`;
  const main = `
  <section class="card o-7"><header class="card-h"><h2>짧은 글 · 사진</h2><button type="button" class="btn-p btn-sm" data-action="new-post" data-id="${m.id}">+ 글 쓰기</button></header>
    ${posts.length ? `<ul class="posts">${posts.map(p => `<li class="post">
        ${postPhotoHTML(p)}
        <p>${linkify(p.text)}</p>
        <footer><span>${D.fmtStamp(p.createdAt)} · ${esc(memberName(p.createdBy))} 씀${p.editedAt ? ' · 수정됨' : ''}${p.visibility === 'private' ? ' · 🔒' : ''}</span>${traceHTML(p)}${srcTag(p)}<span class="post-btns"><button type="button" class="btn-x" data-action="edit-post" data-id="${p.id}">고치기</button><button type="button" class="btn-x" data-action="del-post" data-id="${p.id}" aria-label="글 삭제">삭제</button></span></footer>
        ${postFootHTML(p)}
      </li>`).join('')}</ul>` : empty('📷', '아직 남긴 글이나 사진이 없어요.')}
  </section>
  <section class="card guest o-8"><header class="card-h"><h2>방명록</h2><span class="hint">${gb.length}개</span></header>
    <form class="gb-form" data-submit="guestbook" data-id="${m.id}">
      <span class="gb-me">${face(member(ui.viewer))}</span>
      <input name="text" maxlength="100" required placeholder="${esc(m.displayName)}에게 짧은 응원 한마디" aria-label="방명록 내용">
      <select name="visibility" aria-label="공개 범위"><option value="family">가족 전체</option><option value="private">비밀글</option></select>
      <button class="btn-p btn-sm">남기기</button>
    </form>
    ${gb.length ? `<ul class="gb-list">${gb.map(g => `<li style="--c:${member(g.authorId)?.color || '#FF8FB8'}">${face(member(g.authorId))}<div><p><b>${esc(memberName(g.authorId))}</b> ${esc(g.text)}</p><small>${D.relTime(g.createdAt)}${g.visibility === 'private' ? ' · 🔒 비밀글' : ''}</small></div>${g.authorId === ui.viewer || m.id === ui.viewer ? `<button type="button" class="btn-x" data-action="del-gb" data-id="${g.id}" aria-label="방명록 삭제">✕</button>` : ''}</li>`).join('')}</ul>` : empty('💌', '첫 방명록을 남겨 보세요.')}
  </section>`;
  return { main, side };
}

function renderWorld() {
  renderDir();
  const n = ui.floor;
  document.body.classList.remove('fit'); // 1층도 다른 층과 같은 배치를 쓴다(예전 'fit' 전용 배치는 쓰지 않음)
  if (n === 0) {
    $('#floorHead').innerHTML = lobbyHead();
    const p = lobbyPanels();
    $('#panelMain').innerHTML = p.main; $('#panelSide').innerHTML = p.side;
    $('#stageTitle').innerHTML = '<h2>🏠 집 전체</h2><span class="hint">층을 누르면 그 방으로 들어가요</span>';
  } else if (n === 1) {
    $('#floorHead').innerHTML = lobbyHead();
    const p = lobbyPanels();
    $('#panelMain').innerHTML = p.main; $('#panelSide').innerHTML = p.side;
    $('#stageTitle').innerHTML = `<h2>1F 가족 로비</h2><span class="hint stage-hint" title="캐릭터 동작은 캘린더 일정이나 직접 설정한 상태로만 정해져요. 둘이 겹치면 나중에 적은 쪽이 먼저예요. 상태가 없으면 멈추고, 12시간이 지나면 '확인 중'이에요.">ⓘ 움직임 기준</span><button type="button" class="btn-g" data-action="decorate" data-id="lobby">🎀 꾸미기</button>`;
  } else {
    const m = memberOnFloor(n);
    $('#floorHead').innerHTML = memberHead(m);
    const p = memberPanels(m);
    $('#panelMain').innerHTML = p.main; $('#panelSide').innerHTML = p.side;
    $('#stageTitle').innerHTML = `<h2>${n}F ${esc(m.space.name)}</h2><span class="hint">캐릭터를 누르면 상태를 바꿀 수 있어요</span>`;
  }
  renderStage();
  setupFolds();
}

async function goFloor(n) {
  n = +n;
  if (![0, 1, 2, 3, 4].includes(n) || ui.elevating) return;
  const wasWorld = ui.view === 'world';
  if (!wasWorld) setView('world');
  if (n === ui.floor) { if (wasWorld) renderWorld(); scrollTopIfMobile(); return; }
  const from = ui.floor;
  savePref('floor', String(n));
  scrollTopIfMobile();
  // 집 전체 보기는 엘리베이터로 오르내리는 층이 아니라 건물 바깥에서 보는 화면이라 연출 없이 바꾼다.
  if (reduceMotion.matches || !wasWorld || n === 0 || from === 0) { ui.floor = n; renderWorld(); return; }
  ui.elevating = true;
  const stage = $('#stage'), ind = $('#elevInd');
  $('#car').style.setProperty('--i', String(4 - n));
  $$('.floor-btn').forEach(b => b.classList.toggle('on', +b.dataset.floor === n));
  ind.textContent = `${from}F`;
  stage.classList.add('closing');
  await wait(420);
  const step = n > from ? 1 : -1;
  for (let f = from; f !== n;) { f += step; await wait(230); ind.textContent = `${f}F ${step > 0 ? '▲' : '▼'}`; }
  ui.floor = n;
  renderWorld();
  ind.textContent = `${n}F`;
  await wait(180);
  stage.classList.remove('closing');
  stage.classList.add('arrive');
  await wait(520);
  stage.classList.remove('arrive');
  ui.elevating = false;
}
function scrollTopIfMobile() {
  if (mobileMQ.matches) window.scrollTo({ top: 0, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
}

// ───────────────────────── 캘린더 ─────────────────────────
function renderCal() {
  const c = ui.cal;
  const title = c.mode === 'month' ? D.fmtMonth(c.cursor)
    : c.mode === 'week' ? `${D.fmtDate(D.startOfWeek(c.cursor), { wd: false })} – ${D.fmtDate(D.addDays(D.startOfWeek(c.cursor), 6), { wd: false })}`
      : D.fmtDate(c.cursor, { year: true, long: true });
  $('#calTitle').textContent = title;
  $$('#calModes button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === c.mode)));
  $('#calFilter').innerHTML = S.members.map(m => `<button type="button" class="fchip${c.filter.has(m.id) ? ' on' : ''}" style="--c:${m.color}" data-action="cal-filter" data-id="${m.id}" aria-pressed="${c.filter.has(m.id)}">${face(m)}${esc(m.displayName)}</button>`).join('');
  const grid = $('#calGrid');
  if (c.mode === 'month') grid.innerHTML = monthHTML();
  else if (c.mode === 'week') grid.innerHTML = mobileMQ.matches ? weekListHTML() : weekHTML();
  else grid.innerHTML = dayHTML(c.cursor);
  grid.dataset.mode = c.mode;
  const side = $('#calDay');
  side.hidden = c.mode === 'day';
  if (c.mode !== 'day') side.innerHTML = dayPanelHTML(c.selected);
  setupFolds();
}
function monthHTML() {
  const c = ui.cal, t = D.today();
  const first = D.startOfMonth(c.cursor);
  const start = D.startOfWeek(first);
  const list = instances(start, D.addDays(start, 41), c.filter);
  const month = first.slice(0, 7);
  let cells = '';
  for (let k = 0; k < 42; k++) {
    const d = D.addDays(start, k);
    const evs = onDate(list, d);
    const open = issuesOn(d).filter(i => !i.done).length;
    const wd = D.weekday(d);
    cells += `<div class="mcell${d.slice(0, 7) !== month ? ' out' : ''}${d === t ? ' today' : ''}${d === c.selected ? ' sel' : ''}${wd === 0 ? ' sun' : wd === 6 ? ' sat' : ''}" role="gridcell" tabindex="0" data-action="cal-select" data-date="${d}" aria-label="${D.fmtDate(d)} 일정 ${evs.length}개${open ? `, 챙길 일 ${open}개` : ''}">
      <span class="mnum">${+d.slice(8)}</span><span class="mlun" aria-hidden="true">${L.cellLabel(d)}</span>${open ? `<span class="mpin" title="챙길 일 ${open}개">📌${open}</span>` : ''}
      <span class="mchips">${evs.slice(0, 3).map(i => `<span class="mchip${i.ev.status === 'cancelled' ? ' is-cancel' : ''}${rank(i.ev) < 2 ? ' allday' : ''}" style="--c:${member(i.ev.ownerId)?.color || '#FF8FB8'}">${rank(i.ev) === 2 ? `<em>${i.ev.startTime}</em>` : ''}${esc(i.ev.title)}</span>`).join('')}${evs.length > 3 ? `<span class="mmore">+${evs.length - 3}</span>` : ''}</span>
      <span class="mdots" aria-hidden="true">${evs.slice(0, 4).map(i => `<i style="--c:${member(i.ev.ownerId)?.color || '#FF8FB8'}"></i>`).join('')}</span>
    </div>`;
  }
  return `<div class="month" role="grid"><div class="mhead" role="row">${D.WD.map((w, i) => `<span class="${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}" role="columnheader">${w}</span>`).join('')}</div><div class="mgrid">${cells}</div></div>`;
}
const HOUR_PX = 42, H0 = 6;
function weekHTML() {
  const c = ui.cal, t = D.today();
  const start = D.startOfWeek(c.cursor);
  const list = instances(start, D.addDays(start, 6), c.filter);
  const days = [...Array(7)].map((_, k) => D.addDays(start, k));
  const head = days.map(d => `<button type="button" class="wh${d === t ? ' today' : ''}${d === c.selected ? ' sel' : ''}" data-action="cal-select" data-date="${d}"><small>${D.WD[D.weekday(d)]}</small><b>${+d.slice(8)}</b></button>`).join('');
  const allRow = days.map(d => `<div class="wall">${onDate(list, d).filter(i => rank(i.ev) < 2).map(i => `<button type="button" class="wchip${i.ev.status === 'cancelled' ? ' is-cancel' : ''}" style="--c:${member(i.ev.ownerId)?.color}" data-action="open-event" data-id="${i.ev.id}" data-date="${i.date}">${i.ev.timeUnset ? '⏳ ' : ''}${esc(i.ev.title)}</button>`).join('')}</div>`).join('');
  const hours = [...Array(24 - H0)].map((_, k) => `<span style="top:${k * HOUR_PX}px">${H0 + k}:00</span>`).join('');
  const toMin = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
  const cols = days.map(d => {
    const timed = onDate(list, d).filter(i => rank(i.ev) === 2 && i.date === d);
    const lanes = [];
    const blocks = timed.map(i => {
      const s = Math.max(toMin(i.ev.startTime), H0 * 60);
      let e = i.ev.endTime && i.endDate === d ? toMin(i.ev.endTime) : (i.endDate > d ? 24 * 60 : toMin(i.ev.startTime) + 60);
      if (e <= s) e = s + 30;
      let lane = lanes.findIndex(end => end <= s);
      if (lane < 0) { lane = lanes.length; lanes.push(e); } else lanes[lane] = e;
      return { i, s, e, lane };
    });
    const n = Math.max(1, lanes.length);
    return `<div class="wcol${d === t ? ' today' : ''}">${blocks.map(b => `<button type="button" class="wblk${b.i.ev.status === 'cancelled' ? ' is-cancel' : ''}" style="--c:${member(b.i.ev.ownerId)?.color};top:${(b.s - H0 * 60) / 60 * HOUR_PX}px;height:${Math.max(22, (b.e - b.s) / 60 * HOUR_PX - 2)}px;left:${b.lane / n * 100}%;width:${100 / n}%" data-action="open-event" data-id="${b.i.ev.id}" data-date="${b.i.date}"><em>${b.i.ev.startTime}</em> ${esc(b.i.ev.title)}</button>`).join('')}</div>`;
  }).join('');
  return `<div class="week"><div class="wrow whead"><span></span>${head}</div>
    <div class="wrow wallrow"><span class="wlab">종일·미정</span>${allRow}</div>
    <div class="wbody"><div class="whours">${hours}</div><div class="wcols" style="height:${(24 - H0) * HOUR_PX}px">${cols}</div></div></div>`;
}
function weekListHTML() {
  const c = ui.cal, start = D.startOfWeek(c.cursor);
  const list = instances(start, D.addDays(start, 6), c.filter);
  return `<div class="wlist">${[...Array(7)].map((_, k) => {
    const d = D.addDays(start, k), evs = onDate(list, d), iss = issuesOn(d).filter(i => !i.done);
    return `<section class="wl-day${d === D.today() ? ' today' : ''}"><button type="button" class="wl-h" data-action="cal-goday" data-date="${d}">${D.fmtDate(d)}${iss.length ? ` <span class="mpin">📌${iss.length}</span>` : ''}</button>
      ${evs.length ? `<ul class="ev-list ev-compact">${evs.map(i => evRow(i)).join('')}</ul>` : '<p class="muted small">일정 없음</p>'}</section>`;
  }).join('')}</div>`;
}
function dayHTML(d) {
  const list = onDate(instances(d, d, ui.cal.filter), d);
  const flex = list.filter(i => rank(i.ev) < 2), timed = list.filter(i => rank(i.ev) === 2);
  const iss = issuesOn(d);
  return `<div class="dayv">
    <section><h3 class="sub-h">하루 종일 · 시간 미정</h3>${flex.length ? `<ul class="ev-list">${flex.map(i => evRow(i)).join('')}</ul>` : '<p class="muted small">없음</p>'}</section>
    <section><h3 class="sub-h">시간별 일정</h3>${timed.length ? `<ul class="ev-list timeline">${timed.map(i => evRow(i)).join('')}</ul>` : empty('☁️', '시간이 정해진 일정이 없어요.')}</section>
    <section><h3 class="sub-h">이 날의 이슈 · 준비할 일</h3>${iss.length ? `<ul class="is-list">${iss.map(i => issueRow(i)).join('')}</ul>` : '<p class="muted small">없음</p>'}</section>
    <div class="day-add"><button type="button" class="btn-p" data-action="new-event" data-date="${d}">+ 일정</button><button type="button" class="btn-s" data-action="new-issue" data-date="${d}">+ 이슈</button></div>
  </div>`;
}
function dayPanelHTML(d) {
  const list = onDate(instances(d, d, ui.cal.filter), d);
  const iss = issuesOn(d);
  return `<header class="card-h"><h2>${D.fmtDate(d)}${d === D.today() ? ' <span class="tag tag-today">오늘</span>' : ''}</h2><button type="button" class="btn-g" data-action="cal-goday" data-date="${d}">하루 보기</button></header>
    <h3 class="sub-h">일정</h3>${list.length ? `<ul class="ev-list">${list.map(i => evRow(i)).join('')}</ul>` : empty('☁️', '이 날은 일정이 없어요.')}
    <h3 class="sub-h">이슈 · 준비할 일</h3>${iss.length ? `<ul class="is-list">${iss.map(i => issueRow(i)).join('')}</ul>` : '<p class="muted small">이 날 챙길 일이 없어요.</p>'}
    <div class="day-add"><button type="button" class="btn-p" data-action="new-event" data-date="${d}">+ 일정</button><button type="button" class="btn-s" data-action="new-issue" data-date="${d}">+ 이슈</button></div>`;
}
function calMove(dir) {
  const c = ui.cal;
  if (c.mode === 'month') c.cursor = D.addMonths(c.cursor, dir);
  else if (c.mode === 'week') c.cursor = D.addDays(c.cursor, 7 * dir);
  else c.cursor = D.addDays(c.cursor, dir);
  if (c.mode !== 'month') c.selected = c.mode === 'day' ? c.cursor : D.startOfWeek(c.cursor) <= c.selected && c.selected <= D.addDays(D.startOfWeek(c.cursor), 6) ? c.selected : c.cursor;
  else if (c.selected.slice(0, 7) !== c.cursor.slice(0, 7)) c.selected = c.cursor.slice(0, 7) === D.today().slice(0, 7) ? D.today() : c.cursor;
  renderCal();
}

// ───────────────────────── 연동·데이터 ─────────────────────────
// ───────────────────────── 🔔 알림 · 미리알림 ─────────────────────────
// 앱이 열려 있는 동안 다가오는 일정을 미리 알려 주고, 가족이 뭔가 올리면 알려 준다.
const LEAD_CHOICES = [[0, '끄기'], [10, '10분 전'], [30, '30분 전'], [60, '1시간 전'], [120, '2시간 전']];
const SECOND_LEAD = 5;         // 일정 2차: 시작 5분 전 ('이제 나가야 해요')
const ISSUE_EVE_HOUR = 20;     // 메모·준비 1차: 전날 저녁 8시 (2차는 당일 아침 브리핑)
const leadMin = () => { const v = +loadPref('notifyLead'); return LEAD_CHOICES.some(([k]) => k === v) ? v : 30; };
const peerOn = () => loadPref('notifyPeer') !== 'off';

/** 일정 한 회차의 시작 시각. 하루 종일·시간 미정이면 null */
function instStart(inst) {
  const e = inst.ev;
  if (e.allDay || e.timeUnset || !e.startTime) return null;
  const t = new Date(`${inst.date}T${e.startTime}:00`);
  return Number.isNaN(+t) ? null : t;
}

/** 다가오는 일정을 확인해 미리알림을 띄운다 */
/**
 * 일정 미리알림 — 한 일정에 두 번.
 * 1차는 설정한 시간 전(준비 시작), 2차는 시작 5분 전(이제 나가야 할 때).
 * 1차가 5분보다 짧게 잡혀 있으면 두 번이 겹치므로, 그때는 2차를 시작 시각으로 민다.
 */
function eventLeads() {
  const lead = leadMin();
  if (!lead) return [];
  return lead > SECOND_LEAD ? [lead, SECOND_LEAD] : [lead, 0];
}
async function checkReminders() {
  const leads = eventLeads();
  if (!leads.length || !N.granted()) return;
  const now = new Date();
  const t = D.today();
  for (const i of instances(t, D.addDays(t, 1))) {
    if (i.ev.status === 'cancelled') continue;
    const st = instStart(i);
    if (!st) continue;
    const mins = (st - now) / 60000;
    if (mins < -1 || mins > leads[0]) continue;
    const where = place(i.ev.placeId)?.name;
    const who = (i.ev.attendeeIds || []).length ? i.ev.attendeeIds.map(memberName).join('·') : memberName(i.ev.ownerId);
    for (let k = 0; k < leads.length; k++) {
      // 앱을 늦게 열어 두 차례가 한꺼번에 밀려 있어도, 지금에 맞는 한 번만 보낸다
      const floor = k + 1 < leads.length ? leads[k + 1] : -1;
      if (mins > leads[k] || mins <= floor) continue;
      const when = mins < 1 ? '곧 시작' : `${Math.round(mins)}분 뒤`;
      await N.show(`⏰ ${when} · ${i.ev.startTime} ${i.ev.title}`,
        [where ? `📍 ${where}` : '', who].filter(Boolean).join(' · ') || '우리집 미니월드',
        { key: `ev:${i.ev.id}:${i.date}:${i.ev.startTime}:${leads[k]}` });
    }
  }
}

/**
 * 메모·준비 미리알림 — 날짜만 있고 시각이 없으니 시각 대신 '때'를 정한다.
 * 1차는 전날 저녁 8시(아직 챙길 수 있는 시간), 2차는 당일 아침 브리핑.
 * 2차는 morningBrief 와 같은 key 를 써서 겹쳐 뜨지 않게 한다.
 */
async function checkIssueReminders() {
  if (!leadMin() || !N.granted()) return;
  const now = D.seoul();
  if (now.hour < ISSUE_EVE_HOUR) return;
  const tm = D.addDays(now.date, 1);
  for (const is of S.issues) {
    if (is.date !== tm || is.done || !canSee(is)) continue;
    const e = M.ISSUE_TYPES.find(x => x.k === is.type)?.e || '🎒';
    await N.show(`${e} 내일 · ${is.title}`,
      [is.priority === 'high' ? '❗중요' : '', memberName(is.ownerId), '미리 챙겨 두세요'].filter(Boolean).join(' · '),
      { key: `eve:${tm}:is:${is.id}` });
  }
}

/** 하루 한 번, 오늘 일정을 모아서 알려 준다 */
/** 알림 한 줄에 담을 일정 — 잠금 화면에서 잘려도 알아볼 수 있게 앞쪽에 핵심을 둔다 */
function evNotice(inst) {
  const ev = inst.ev;
  const when = ev.allDay ? '하루 종일' : ev.timeUnset || !ev.startTime ? '시간 미정'
    : ev.endTime ? `${ev.startTime}–${ev.endTime}` : ev.startTime;
  const who = (ev.attendeeIds || []).length ? ev.attendeeIds.map(memberName).join('·') : memberName(ev.ownerId);
  const where = place(ev.placeId)?.name;
  return {
    title: `${when} · ${ev.title}`,
    body: [where ? `📍 ${where}` : '', who].filter(Boolean).join(' · '),
    key: `day:${inst.date}:ev:${ev.id}`,
  };
}
function issueNotice(is, t) {
  const PRIO = { high: '❗', normal: '', low: '' };
  return {
    title: `🎒 ${PRIO[is.priority] || ''}${is.title}`,
    body: ['오늘 챙길 일', memberName(is.ownerId)].filter(Boolean).join(' · '),
    key: `day:${t}:is:${is.id}`,
  };
}

/**
 * 아침 8시에 그날 일정·챙길 일을 한 건씩 따로 알린다.
 * 한 통에 몰아넣으면 잠금 화면에서 뒤가 잘려 무엇이 있는지 알 수 없다.
 * 앱을 늦게 열어도 그날 것은 한 번은 받도록, 8시가 지났고 아직 안 보냈으면 그때 보낸다.
 */
const MORNING_HOUR = 8;
async function morningBrief() {
  if (!N.granted()) return;
  const t = D.today();
  if (loadPref('notifyDay') === t) return;
  if (D.seoul().hour < MORNING_HOUR) return;
  savePref('notifyDay', t);

  const evs = instances(t, t).filter(i => i.ev.status !== 'cancelled').sort(cmpInst);
  const iss = S.issues.filter(i => i.date === t && !i.done && canSee(i));
  if (!evs.length && !iss.length) return;

  // 맨 앞에 오늘 전체를 한 줄로 — 나머지는 한 건씩
  await N.show(`🌤️ 오늘 일정 ${evs.length}건${iss.length ? ` · 챙길 일 ${iss.length}개` : ''}`,
    evs.length ? `가장 먼저 ${evNotice(evs[0]).title}` : '오늘은 챙길 일만 있어요',
    { key: `day:${t}` });
  for (const i of evs) { const n = evNotice(i); await N.show(n.title, n.body, { key: n.key }); }
  for (const i of iss) { const n = issueNotice(i, t); await N.show(n.title, n.body, { key: n.key }); }
}

const PEER_LABEL = { events: '일정', issues: '준비할 일', trips: '여행 계획', tripComments: '여행 메모', boardItems: '살 것', posts: '가족 글', postComments: '글 댓글', guestbook: '방명록', places: '장소' };
/** 가족이 뭔가 올리거나 바꿨을 때 */
function peerNotify(row) {
  if (!peerOn() || !N.granted()) return;
  const label = PEER_LABEL[row.kind];
  if (!label) return;
  // 화면을 보고 있으면 목록이 바로 갱신되니 알림 대신 가볍게 알려 준다.
  const text = String(row.data?.title || row.data?.text || '').slice(0, 60);
  if (document.visibilityState === 'visible') { toast(`👪 가족이 ${label}을(를) ${row.deleted ? '지웠어요' : '올렸어요'}`); return; }
  N.show(`👪 ${label}${row.deleted ? '이 지워졌어요' : '이 올라왔어요'}`, text || '가족이 방금 바꿨어요',
    { key: `peer:${row.kind}:${row.id}:${row.updated_at}` });
}

/** 알림을 켠 기기를 서버에 등록해 둔다 — 앱을 닫아도 푸시가 오게. */
async function registerPush() {
  const set = v => { ui.push = v; if (ui.view === 'sync' && !$('#dlg').open) renderSync(); };
  if (!PUSH_PUBLIC_KEY) { set('앱에 푸시 키가 없어요'); return false; }
  if (!N.granted()) { set('이 기기 알림이 꺼져 있어요'); return false; }
  if (!connected()) { set('가족 동기화에 로그인해야 해요'); return false; }
  let sub = null;
  try { sub = await N.getPushSubscription(PUSH_PUBLIC_KEY); } catch { /* 아래에서 처리 */ }
  if (!sub) { set('이 브라우저가 푸시를 막았어요 (아이폰은 홈 화면에 추가 필요)'); return false; }
  const ok = await sync.savePush(sub, ui.viewer);
  set(ok ? '등록됨' : '서버에 저장하지 못했어요');
  return ok;
}

let notifyTimer = null;
function startNotifyLoop() {
  clearInterval(notifyTimer);
  if (!N.granted()) return;
  const tick = () => { morningBrief(); checkReminders(); checkIssueReminders(); };
  registerPush();
  tick();
  notifyTimer = setInterval(tick, 30000);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') startNotifyLoop(); });

function notifyCardHTML() {
  const p = N.permission();
  const lead = leadMin();
  const pill = p === 'granted' ? '<span class="pill">켜짐</span>'
    : p === 'denied' ? '<span class="pill pill-off">브라우저에서 차단됨</span>'
      : p === 'unsupported' ? '<span class="pill pill-off">이 브라우저는 지원 안 함</span>'
        : '<span class="pill pill-off">꺼짐</span>';
  return `<section class="card card-notify"><header class="card-h"><h2>🔔 알림 · 미리알림</h2>${pill}</header>
    <p class="muted small">다가오는 일정을 미리 알려 주고, 가족이 일정·준비할 일을 올리면 알려 줘요. 기기마다 따로 켜야 해요.</p>
    ${p === 'denied' ? '<p class="small">브라우저 주소창 왼쪽 자물쇠 → 알림을 <b>허용</b>으로 바꾼 뒤 새로고침해 주세요.</p>' : ''}
    ${p === 'default' ? '<div class="btn-row"><button type="button" class="btn-p" data-action="notify-ask">🔔 알림 켜기</button></div>' : ''}
    ${p === 'granted' ? `<div class="fld-row">
      <label class="fld"><span>미리알림 1차</span><select data-change="notify-lead">${LEAD_CHOICES.map(([k, l]) => `<option value="${k}" ${k === lead ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="fld fld-check"><input type="checkbox" data-change="notify-peer" ${peerOn() ? 'checked' : ''}><span>가족이 올리면 알리기</span></label>
    </div>
    <div class="btn-row"><button type="button" class="btn-s" data-action="notify-test">지금 보내 보기</button></div>` : ''}
    <details class="notify-when"><summary>알림이 언제 오나요?</summary>
      <ul class="small">
        <li><b>일정</b> — 두 번 와요. <b>1차</b>는 정한 시간(기본 30분) 전, <b>2차</b>는 시작 5분 전.</li>
        <li><b>메모 · 준비할 것</b> — 시각이 없으니 두 번 와요. <b>1차</b>는 <b>전날 저녁 8시</b>, <b>2차</b>는 <b>당일 아침 8시</b>.</li>
        <li><b>아침 8시</b> — 그날 일정과 챙길 일을 <b>한 건씩</b> 따로 알려 줘요.</li>
        <li><b>가족이 올린 것</b> — <b>다른 가족</b>이 일정·준비할 일을 올렸을 때. 내가 올린 건 나한테 오지 않아요.</li>
        <li>받는 기기에서 <b>각자 알림을 켜야</b> 해요. 이 기기에서 켜도 다른 기기는 따로 켜야 해요.</li>
        <li>지금은 <b>앱이 열려 있거나 방금까지 열려 있던 동안</b>에만 와요. 앱을 완전히 닫으면 멈춰요.</li>
        <li>📱 휴대폰은 앱을 <b>홈 화면에 추가</b>해야 알림이 와요(아이폰은 필수).</li>
      </ul>
      <p class="small muted">앱을 닫아도 받으려면 서버 푸시가 필요해요. 받을 준비는 끝났고 보내는 쪽만 남았어요(<code>supabase/push/</code>).</p>
    </details>
    <dl class="kv kv-wide small">
      <div><dt>이 기기 알림</dt><dd>${p === 'granted' ? '✅ 켜짐' : p === 'denied' ? '🚫 브라우저에서 차단' : p === 'unsupported' ? '— 지원 안 함' : '⛔ 꺼짐'}</dd></div>
      <div><dt>가족 동기화</dt><dd>${connected() ? '✅ 연결됨' : '⛔ 로그인 필요 — 가족이 올린 것은 연결해야 알 수 있어요'}</dd></div>
      <div><dt>홈 화면 설치</dt><dd>${window.matchMedia('(display-mode: standalone)').matches ? '✅ 설치됨' : '⛔ 아직 — 휴대폰이면 설치해 주세요'}</dd></div>
      <div><dt>앱을 닫아도 오는 푸시</dt><dd>${ui.push === '등록됨' ? '✅ 이 기기 등록됨' : `⛔ ${esc(ui.push || '아직 등록 안 됨')}`}
        <button type="button" class="btn-g btn-sm" data-action="push-register">다시 등록</button></dd></div>
    </dl>
  </section>`;
}

/**
 * 기록이 '언제의 일'인지 — 올린 날이 아니라 일어난 날에서 뽑는다.
 *
 * 연말에 한 해를 한 권으로 묶으려면 기록마다 이 값이 흔들리지 않아야 한다.
 * 반년 전 사진을 오늘 올려도 그 사진은 반년 전 해에 속한다.
 */
const YEAR_OF = {
  events: x => x.startDate, issues: x => x.date, posts: x => x.at, trips: x => x.startDate,
  praise: x => x.at, prizes: x => x.at, activity: x => x.at, links: x => x.at,
  postComments: x => x.createdAt, postReactions: x => x.at, guestbook: x => x.createdAt,
};
const yearOf = (kind, x) => String((YEAR_OF[kind] && YEAR_OF[kind](x)) || x.createdAt || '').slice(0, 4);

/** 한 권이 될 묶음 — 해마다 무엇이 얼마나 쌓였나. */
const YEAR_KINDS = [['posts', '글·사진'], ['postComments', '댓글'], ['events', '일정'], ['praise', '칭찬 스티커'],
  ['trips', '여행'], ['issues', '준비할 일'], ['guestbook', '방명록'], ['links', '이어 둔 줄']];
function yearCardHTML() {
  const years = new Map();
  for (const [k] of YEAR_KINDS) {
    for (const x of S[k] || []) {
      if (!x || x.sourceId === 'src_demo') continue;
      const y = yearOf(k, x);
      if (!/^\d{4}$/.test(y)) continue;
      if (!years.has(y)) years.set(y, {});
      const row = years.get(y);
      row[k] = (row[k] || 0) + 1;
    }
  }
  if (!years.size) return '';
  const now = D.today().slice(0, 4);
  const rows = [...years.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  return `<section class="card"><header class="card-h"><h2>📚 해마다 쌓인 기록</h2></header>
    <p class="muted small">연말에 한 해를 <b>한 권</b>으로 묶어 책장에 꽂고, 새 해를 빈 책상에서 시작할 거예요. 아래가 그 한 권이 될 묶음이에요.</p>
    <div class="yr-wrap"><table class="adm-table"><thead><tr><th>해</th>${YEAR_KINDS.map(([, l]) => `<th>${l}</th>`).join('')}<th>모두</th></tr></thead>
      <tbody>${rows.map(([y, row]) => {
        const total = YEAR_KINDS.reduce((a, [k]) => a + (row[k] || 0), 0);
        return `<tr${y === now ? ' class="yr-now"' : ''}><td><b>${y}년</b>${y === now ? ' <span class="tag">쓰는 중</span>' : ''}</td>${YEAR_KINDS.map(([k]) => `<td>${row[k] || '<span class="muted">·</span>'}</td>`).join('')}<td><b>${total}</b></td></tr>`;
      }).join('')}</tbody></table></div>
    <p class="muted small">책에 들어가는 건 위 표의 기록이에요. <b>넘어가는 것</b>은 식구 · 장소 · 반복 일정(생일·제사) · 보상 설정 · 아직 안 끝난 준비할 일이고요.</p>
    <p class="muted small">묶는 기능은 아직 없어요. 지금은 <b>한 해가 어떻게 차고 있는지</b>만 보여 줍니다.</p>
  </section>`;
}

function renderSync() {
  const a = S.sync.apple;
  const srcs = S.sources.filter(s => s.kind === 'ics-import');
  const counts = { 일정: S.events.length, 이슈: S.issues.length, 글: S.posts.length, 방명록: S.guestbook.length, 장소: S.places.length };
  const hasDemo = S.events.some(e => e.sourceId === 'src_demo') || S.issues.some(i => i.sourceId === 'src_demo');
  const photoBytes = S.posts.reduce((n, p) => n + (p.photo ? p.photo.length : 0), 0);
  $('#syncBody').innerHTML = `
  ${installCardHTML()}
  <section class="card card-sync"><header class="card-h"><h2>👪 가족 자동 동기화</h2>${syncPill()}</header>
    ${syncCardBody()}
  </section>
  ${notifyCardHTML()}
  <section class="card"><header class="card-h"><h2>📍 장소 사전</h2>
      <button type="button" class="btn-g btn-sm" data-action="place-aka">다른 이름 달기</button></header>
    <p class="muted small">장소 <b>${S.places.length}곳</b>을 알고 있어요. '소아과'처럼 평소 부르는 말을 달아 두면, 그렇게만 적어도 같은 장소로 알아봐요.</p>
    <p class="muted small">그리고 일정을 만들 때 <b>그 장소에 주로 간 사람</b>과 <b>그날 지내는 곳</b>을 보고 담당자를 제안해요. 정하는 건 늘 사람이고요.</p>
  </section>
  ${yearCardHTML()}
  <section class="card"><header class="card-h"><h2>🍎 Apple 캘린더 연결 상태</h2></header>
    <dl class="kv kv-wide">
      <div><dt>현재 연결 방식</dt><dd><b>.ics 파일로 주고받기 (수동)</b></dd></div>
      <div><dt>양방향 자동 동기화</dt><dd><span class="pill pill-off">지원하지 않음</span> <span class="small muted">아래 검토 결과 참고</span></dd></div>
      <div><dt>마지막 가져오기</dt><dd>${a.lastImportAt ? `${D.fmtStamp(a.lastImportAt)} · ${esc(a.lastImportFile || '')} · ${a.lastImportCount}건` : '<span class="muted">아직 가져온 적 없음</span>'}</dd></div>
      <div><dt>마지막 내보내기</dt><dd>${a.lastExportAt ? D.fmtStamp(a.lastExportAt) : '<span class="muted">아직 내보낸 적 없음</span>'}</dd></div>
      <div><dt>가져온 파일</dt><dd>${srcs.length ? srcs.map(s => `${esc(s.label)} <span class="muted small">(${D.fmtStamp(s.importedAt)})</span>`).join('<br>') : '<span class="muted">없음</span>'}</dd></div>
    </dl>
  </section>
  <div class="sync-grid">
    <section class="card"><header class="card-h"><h2>가져오기 · .ics → 가족 캘린더</h2></header>
      <ol class="steps">
        <li>Mac <b>캘린더</b> 앱에서 가져올 캘린더를 고른 뒤 <b>파일 › 내보내기 › 내보내기…</b>로 .ics 파일을 저장해요.</li>
        <li>아래에서 파일을 고르면 미리 보기 후 가족 캘린더에 넣어요. 같은 일정(UID)은 새로 만들지 않고 갱신해요.</li>
      </ol>
      <label class="file-btn btn-p"><input type="file" accept=".ics,text/calendar" data-change="import-ics" hidden>📂 .ics 파일 고르기</label>
      <p class="small muted">반복 예외(특정 회차만 바뀐 일정)와 일부 복잡한 반복 규칙은 아직 가져오지 않고, 몇 건 건너뛰었는지 알려 드려요.</p>
    </section>
    <section class="card"><header class="card-h"><h2>내보내기 · 가족 캘린더 → Apple 캘린더</h2></header>
      <p>가족 전체 공개 일정(과 지금 보는 사람의 '본인만' 일정)을 .ics 파일 하나로 받아요. 아이폰 Safari에서는 받은 파일을 열면 <b>캘린더에 추가</b> 화면이 떠요.</p>
      <button type="button" class="btn-p" data-action="export-ics">⬇️ 전체 일정 .ics 받기</button>
      <p class="small muted">일정 하나만 보내려면 일정 창의 <b>Apple 캘린더에 추가</b> 버튼을 쓰세요. 같은 파일을 여러 번 추가하면 Apple 캘린더에 중복으로 들어갈 수 있어요.</p>
    </section>
  </div>
  <section class="card"><header class="card-h"><h2>🔍 양방향 자동 동기화가 가능한지 검토했어요</h2></header>
    <ul class="check">
      <li><b>이 앱은 GitHub Pages의 정적 페이지예요.</b> 서버가 없어서 백그라운드로 주기적 동기화를 돌릴 수 없어요.</li>
      <li><b>iCloud 캘린더는 공개 웹 API가 없고 CalDAV만 있어요.</b> CalDAV에는 Apple ID 앱 전용 암호가 필요하고, 브라우저에서 바로 호출하면 교차 출처(CORS) 정책에 막혀요.</li>
      <li><b>앱 전용 암호를 브라우저나 공개 저장소에 두는 것은 위험해요.</b> 그래서 이 앱은 암호를 받지 않아요.</li>
      <li><b>가능한 다음 단계:</b> ① 인증이 있는 가족 전용 서버(DB)를 두고 그 서버가 CalDAV로 동기화, ② 아이폰 앱(EventKit)으로 직접 연동, ③ 서버가 구독용 캘린더 주소(.ics, 읽기 전용)를 제공.</li>
      <li>그 전까지는 <b>파일로 주고받는 수동 방식</b>만 제공하고, 화면 어디에도 '자동 동기화 중'이라고 표시하지 않아요.</li>
    </ul>
  </section>
  <section class="card"><header class="card-h"><h2>💬 카톡 글로 일정 만들기</h2></header>
    <p>단톡방에서 복사한 글을 붙여 넣으면 날짜·시간·장소·담당자를 찾아 <b>일정 후보</b>를 보여 줘요. 확인하고 저장한 것만 캘린더에 들어가요. 카톡을 자동으로 읽지는 않아요.</p>
    <button type="button" class="btn-p" data-action="kakao">💬 카톡 글 붙여 넣기</button>
  </section>
  <section class="card"><header class="card-h"><h2>📲 다른 기기로 옮기기</h2></header>
    <p>가족 데이터는 기기마다 따로 저장돼요. 이 기기의 일정·이슈·여행·살 것 목록을 <b>링크 하나</b>에 담아 다른 기기(아이폰 등)에서 열면 합쳐져요. 예시와 '본인만' 항목, 사진은 빠져요.</p>
    <button type="button" class="btn-p" data-action="make-share">🔗 옮기기 링크 만들기</button>
    <div id="shareOut" hidden><input class="share-url" readonly aria-label="옮기기 링크"></div>
    <p class="small muted">링크에는 일정 내용이 들어 있어요. 주소의 # 뒤 부분은 웹사이트 서버로 전송되지 않지만, 메신저로 보내면 그 메신저에는 남을 수 있으니 AirDrop이나 나에게 보내기처럼 가족만 보는 곳으로 보내 주세요. 아직 자동 공유는 아니라서, 한쪽에서 고친 뒤 다시 옮겨야 해요.</p>
  </section>
  <section class="card"><header class="card-h"><h2>💾 데이터 저장 범위</h2><span class="pill ${ui.saveError ? 'pill-err' : 'pill-on'}">${ui.saveError ? '저장 실패' : '저장됨'}</span></header>
    <dl class="kv kv-wide">
      <div><dt>저장 위치</dt><dd><b>${STORAGE_MODE.label}</b><br><span class="small muted">${STORAGE_MODE.detail}</span></dd></div>
      <div><dt>마지막 저장</dt><dd>${S.meta.updatedAt ? D.fmtStamp(S.meta.updatedAt) : '—'}</dd></div>
      <div><dt>담긴 항목</dt><dd>${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(' · ')}${photoBytes ? ` · 사진 약 ${Math.round(photoBytes / 1024)}KB` : ''}</dd></div>
      <div><dt>가족 계정</dt><dd><span class="muted">아직 없음 · 나중에 가족 계정과 초대 기능을 붙일 수 있게 자리를 만들어 두었어요.</span></dd></div>
      <div><dt>앱 버전</dt><dd>v${esc(APP_VER)} <span class="small muted">· 이 숫자가 낮으면 앱을 완전히 닫았다 다시 열어 주세요</span></dd></div>
    </dl>
    <div class="btn-row">
      <button type="button" class="btn-s" data-action="backup">백업 파일(JSON) 받기</button>
      <label class="btn-s file-btn"><input type="file" accept="application/json,.json" data-change="restore" hidden>백업 불러오기</label>
      ${hasDemo ? '<button type="button" class="btn-s" data-action="strip-demo">예시 데이터 지우기</button>' : ''}
      ${connected() ? '<span class="small muted">가족 동기화 중에는 전체 초기화를 막아 두었어요(다른 가족 기기까지 지워지지 않도록).</span>' : `<button type="button" class="btn-g" data-action="reset-demo">예시로 되돌리기</button>
      <button type="button" class="btn-g danger" data-action="reset-empty">모두 지우기</button>`}
    </div>
  </section>
  <section class="card"><header class="card-h"><h2>🔒 개인정보 · 공개 범위</h2></header>
    <ul class="check">
      <li>이 페이지 주소는 공개 웹에 있지만, <b>가족 데이터는 이 기기 브라우저에만</b> 있어요. 저장소(GitHub)에는 올라가지 않아요.</li>
      <li>검색엔진 색인을 막아 두었고, 사이트 메뉴에도 연결하지 않았어요.</li>
      <li>필요한 정보만 받아요: 호칭·일정·장소 이름 정도이고, 주소·연락처·주민번호 같은 정보는 받지 않아요. 사진은 작게 줄여 이 기기에만 보관해요.</li>
      <li><b>'본인만' 공개는 아직 잠금이 아니에요.</b> 위쪽 '지금 보는 사람'을 바꾸면 누구나 볼 수 있어요. 가족 계정이 생기면 실제 권한으로 바뀌도록 모든 항목에 공개 범위를 저장해요.</li>
    </ul>
  </section>`;
  setupFolds();
}


function tripCommentsHTML(t) {
  const list = (S.tripComments || []).filter(c => c.tripId === t.id && canSee(c)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return `<section class="t-comments"><h3 class="sub-h">💬 여행 이야기 <small class="muted">${list.length}개</small></h3>
    ${list.length ? `<ul class="gb-list">${list.map(c => `<li style="--c:${member(c.authorId)?.color || '#FF8FB8'}">${face(member(c.authorId))}<div><p><b>${esc(memberName(c.authorId))}</b> ${linkify(c.text)}</p><small>${D.fmtStamp(c.createdAt)}${c.editedAt ? ' · 수정됨' : ''}${c.visibility === 'private' ? ' · 🔒' : ''}${srcTag(c)}</small></div>${c.authorId === ui.viewer ? `<span class="post-btns"><button type="button" class="btn-x" data-action="edit-tcomment" data-id="${c.id}">고치기</button><button type="button" class="btn-x" data-action="del-tcomment" data-id="${c.id}" aria-label="댓글 삭제">✕</button></span>` : ''}</li>`).join('')}</ul>` : '<p class="muted small">가고 싶은 곳, 먹고 싶은 것, 걱정되는 것을 편하게 남겨 보세요. 🔗 주소를 붙여 넣으면 링크가 돼요.</p>'}
    <form class="gb-form" data-submit="trip-comment" data-id="${t.id}">
      <span class="gb-me">${face(member(ui.viewer))}</span>
      <input name="text" maxlength="200" required placeholder="${esc(memberName(ui.viewer))}(으)로 댓글 남기기" aria-label="여행 댓글">
      <button class="btn-p btn-sm">남기기</button>
    </form>
  </section>`;
}
// ───────────────────────── 앱으로 설치(PWA) ─────────────────────────
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; if (ui.view === 'sync') renderSync(); });
window.addEventListener('appinstalled', () => { deferredInstall = null; toast('앱으로 설치했어요 🏠'); });
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function installCardHTML() {
  if (isStandalone()) return `<section class="card"><header class="card-h"><h2>📱 앱으로 쓰는 중</h2><span class="pill pill-on">설치됨</span></header><p class="small muted">홈 화면 아이콘으로 열었어요. 인터넷이 끊겨도 화면은 열리고, 입력한 내용은 이 기기에 저장돼요.</p></section>`;
  const how = isIOS()
    ? `<ol class="steps"><li><b>Safari</b>로 이 페이지를 열어요. (카톡 안 브라우저에서는 안 돼요 → 오른쪽 아래 메뉴에서 'Safari로 열기')</li><li>아래쪽 <b>공유 버튼(□↑)</b>을 눌러요.</li><li><b>홈 화면에 추가</b>를 누르고 '추가'를 눌러요.</li></ol>`
    : deferredInstall
      ? `<button type="button" class="btn-p" data-action="install-app">📲 앱으로 설치하기</button>`
      : `<ol class="steps"><li>Chrome 메뉴(⋮)를 열어요.</li><li><b>앱 설치</b> 또는 <b>홈 화면에 추가</b>를 눌러요.</li></ol>`;
  return `<section class="card card-install"><header class="card-h"><h2>📱 휴대폰 앱으로 설치하기</h2></header>
    <div class="install-row"><img src="img/icon-192.png" alt="" class="app-ico"><div><p>홈 화면에 <b>우리집</b> 아이콘이 생기고, 주소창 없이 앱처럼 전체 화면으로 열려요. 인터넷이 끊겨도 화면은 열려요.</p>${how}</div></div>
  </section>`;
}
function syncPill() {
  const s = ui.sync || {};
  if (s.state === 'connected') return `<span class="pill pill-on">${s.realtime ? '실시간 연결됨' : '연결됨'}</span>`;
  if (s.state === 'error') return '<span class="pill pill-err">문제 있음</span>';
  if (s.state === 'off') return '<span class="pill pill-off">준비 중</span>';
  return '<span class="pill pill-off">연결 안 됨</span>';
}
function memberPick(name = 'memberId') {
  return `<fieldset class="fld chips"><legend>나는 누구인가요?</legend>${S.members.map((m, i) => `<label style="--c:${m.color}"><input type="radio" name="${name}" value="${m.id}" ${m.id === ui.viewer ? 'checked' : ''} required><span>${face(m)}${esc(m.displayName)}</span></label>`).join('')}</fieldset>`;
}
function syncCardBody() {
  const s = ui.sync || { state: 'off' };
  if (!syncConfigured() || s.state === 'off') return `<p>가족 서버가 아직 연결되지 않았어요. 연결되면 가족 계정으로 로그인해 일정·이슈·여행·살 것 목록이 모든 기기에 자동으로 맞춰져요.</p>`;
  if (s.state === 'signed-out') return `<p>가족 각자 <b>이메일과 비밀번호</b>로 로그인하면, 한 사람이 고친 내용이 다른 가족의 폰·컴퓨터에도 바로 반영돼요. 처음이면 '처음이에요'로 계정을 만들어요.</p>
    <form class="sync-form sync-col" data-submit="sync-login">
      <input type="email" name="email" required autocomplete="email" placeholder="이메일 주소" aria-label="이메일 주소">
      <input type="password" name="password" required minlength="12" autocomplete="current-password" placeholder="비밀번호 (12자 이상)" aria-label="비밀번호">
      <div class="sync-row"><button class="btn-p" name="how" value="up">🌱 처음이에요 · 계정 만들기</button><button class="btn-s" name="how" value="in">이미 계정이 있어요 · 로그인</button></div>
    </form>
    <p class="small muted">비밀번호는 이 앱이 아니라 가족 서버(Supabase)의 로그인 기능이 안전하게 보관해요. 다른 곳과 같은 비밀번호는 쓰지 마세요.</p>`;
  if (s.state === 'connecting') return '<p>연결하는 중이에요…</p>';
  if (s.state === 'no-family') return `<p><b>${esc(s.user?.email || '')}</b>(으)로 로그인했어요. 처음이면 가족을 만들고, 이미 가족이 만들었다면 초대 코드로 참여하세요.</p>
    <form class="sync-form sync-col" data-submit="sync-join">${memberPick()}
      <div class="sync-row"><input name="code" maxlength="20" placeholder="초대 코드 (예: 3f9a1c2b7d4e)" aria-label="초대 코드" autocapitalize="off"><button class="btn-p" name="how" value="join">초대 코드로 참여</button></div>
      <div class="sync-row"><span class="muted small">또는</span><button class="btn-s" name="how" value="create">우리 가족 새로 만들기</button></div>
    </form>
    <button type="button" class="btn-g btn-sm" data-action="sync-signout">로그아웃</button>`;
  const me = member(s.membership?.member_id);
  return `<dl class="kv kv-wide">
      <div><dt>로그인</dt><dd>${esc(s.user?.email || '')} · <b>${esc(me?.displayName || '')}</b>(으)로 사용 중</dd></div>
      <div><dt>가족 초대</dt><dd class="small muted">초대 코드는 관리자가 🛠 관리자 탭에서 필요할 때만 만들어요(한 번만 쓸 수 있고 24시간 뒤 사라져요).</dd></div>
      <div><dt>동기화 상태</dt><dd>${s.error ? `<span class="pill pill-err">${esc(s.error)}</span>` : s.pending ? '올리는 중…' : '모두 맞춰져 있어요'}${s.lastSyncAt ? ` · 마지막 동기화 ${D.fmtStamp(s.lastSyncAt)}` : ''}${s.realtime ? ' · 실시간 수신 중' : ''}</dd></div>
    </dl>
    <div class="btn-row"><button type="button" class="btn-s" data-action="sync-now">지금 동기화</button><button type="button" class="btn-g" data-action="sync-signout">로그아웃</button></div>
    <p class="small muted">일정·이슈·여행·댓글·살 것 목록·상태·방 꾸미기가 함께 맞춰져요. 예시 데이터는 올라가지 않아요. 로그아웃해도 이 기기의 데이터는 남아요.</p>`;
}


// ───────────────────────── 변경 내역 · 가족 소식 ─────────────────────────
const FIELD_LABEL = { title: '제목', startDate: '날짜', endDate: '끝나는 날', startTime: '시작 시간', endTime: '종료 시간', allDay: '하루 종일', timeUnset: '시간 미정', placeId: '장소', ownerId: '담당자', attendeeIds: '참석자', status: '상태', visibility: '공개 범위', memo: '메모', pinned: '고정', rr: '반복' };
function diffEvent(a, b) {
  if (!a) return [];
  const out = [];
  const bb = { ...b, rr: JSON.stringify(rule(b.recurrenceRuleId) || null) };
  for (const k of Object.keys(FIELD_LABEL)) {
    if (JSON.stringify(a[k] ?? null) === JSON.stringify(bb[k] ?? null)) continue;
    if (k === 'ownerId') out.push(`담당자 ${memberName(a.ownerId)} → ${memberName(b.ownerId)}`);
    else if (k === 'startDate') out.push(`날짜 ${D.fmtDate(a.startDate)} → ${D.fmtDate(b.startDate)}`);
    else if (k === 'startTime' && a.startTime && b.startTime) out.push(`시간 ${a.startTime} → ${b.startTime}`);
    else if (k === 'status') out.push(`상태 ${M.EVENT_STATUS.find(x => x.k === b.status)?.l}`);
    else out.push(`${FIELD_LABEL[k]} 변경`);
  }
  return [...new Set(out)];
}
function addHistory(ev, changes) {
  ev.history ||= [];
  ev.history.push({ at: new Date().toISOString(), by: ui.viewer, changes });
  if (ev.history.length > 20) ev.history = ev.history.slice(-20);
}
function historyHTML(ev) {
  const h = (ev.history || []).slice().reverse();
  if (!h.length) return ev.createdAt ? `<p class="meta-line">만든 사람: ${esc(memberName(ev.createdBy))} · ${D.fmtStamp(ev.createdAt)}</p>` : '';
  return `<details class="history"><summary>🕘 변경 내역 ${h.length}건</summary><ul>${h.map(x => `<li><b>${esc(memberName(x.by))}</b> · ${D.fmtStamp(x.at)}<br>${x.changes.map(esc).join(', ')}</li>`).join('')}</ul></details>`;
}
/** 가족 소식: 항목 하나씩 저장해 동기화 때 서로 덮어쓰지 않는다. 최근 150개만 둔다. */
function logActivity(kind, targetId, text) {
  S.activity ||= [];
  S.activity.push({ id: M.newId('ac'), at: new Date().toISOString(), by: ui.viewer, kind, targetId, text, sourceId: 'src_manual' });
  if (S.activity.length > 150) S.activity = S.activity.slice(-150);
}
function activityCard() {
  const seen = loadPref(`seen:${ui.viewer}`) || '';
  const list = (S.activity || []).slice().sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8);
  const fresh = list.filter(a => a.by !== ui.viewer && a.at > seen).length;
  return `<section class="card o-7"><header class="card-h"><h2>🔔 가족 소식 ${fresh ? `<span class="tag tag-high">새 소식 ${fresh}</span>` : ''}</h2>${fresh ? '<button type="button" class="btn-g btn-sm" data-action="seen-activity">다 읽음</button>' : ''}${(S.activity || []).length ? '<button type="button" class="btn-g btn-sm" data-action="clear-activity">모두 지우기</button>' : ''}</header>
    ${list.length ? `<ul class="act-list">${list.map(a => `<li class="${a.by !== ui.viewer && a.at > seen ? 'new' : ''}" style="--c:${member(a.by)?.color || '#FF8FB8'}">${face(member(a.by))}<div><p>${esc(a.text)}</p><small>${esc(memberName(a.by))} · ${D.relTime(a.at)}</small></div><span class="act-btns">${a.kind === 'event' && S.events.some(e => e.id === a.targetId) ? `<button type="button" class="btn-g btn-sm" data-action="open-event" data-id="${a.targetId}">보기</button>` : ''}<button type="button" class="btn-x" data-action="del-activity" data-id="${a.id}" aria-label="${esc(a.text)} 소식 지우기">✕</button></span></li>`).join('')}</ul>` : '<p class="muted small">일정을 추가하거나 고치면 누가 언제 바꿨는지 여기에 쌓여요. 가족 동기화를 켜면 다른 가족의 변경도 보여요.</p>'}
  </section>`;
}

// ───────────────────────── 카톡 붙여넣기 → 일정 후보 ─────────────────────────
function kakaoDialog() {
  openDialog({
    title: '💬 카톡 글로 일정 만들기', cls: 'dlg-kakao',
    body: `<p class="small muted">카톡을 자동으로 읽지 않아요. 단톡방에서 <b>직접 복사한 글</b>을 붙여 넣으면 날짜·시간·장소·담당자를 찾아 <b>후보</b>로 보여 드려요. 확인하고 저장하기 전에는 캘린더에 들어가지 않아요.</p>
      <label class="fld"><span>복사한 카톡 글</span><textarea name="raw" rows="6" placeholder="예) 토요일 3시 치과 예약했어요. 진료카드 챙겨주세요!"></textarea></label>
      <div class="kk-out"></div>`,
    actions: '<button type="submit" value="parse" class="btn-s" formnovalidate>후보 찾기</button><span class="sp"></span><button type="submit" value="save" class="btn-p" disabled>선택한 후보 저장</button>',
    onMount(f) { f.raw.focus(); },
    onSubmit(f, sub) {
      if (sub === 'parse') {
        const res = parseKakao(f.raw.value, { today: D.today(), members: S.members, viewer: ui.viewer });
        const out = f.querySelector('.kk-out');
        if (!res.events.length && !res.preps.length) { out.innerHTML = '<p class="form-err">날짜나 시간을 찾지 못했어요. "11월 20일 3시 …"처럼 날짜와 시간이 들어간 글을 붙여 넣어 주세요.</p>'; return false; }
        out.innerHTML = `<h3 class="sub-h">찾은 일정 후보 ${res.events.length}개</h3>
          ${res.events.map((c, i) => `<div class="kk-cand${c.needsCheck ? ' check' : ''}">
            <label class="kk-pick"><input type="checkbox" name="pick" value="${i}" checked> 저장${c.needsCheck ? ' <span class="tag tag-tent">확인 필요</span>' : ''}</label>
            <p class="kk-src">“${esc(c.line)}”</p>
            <div class="fld-row"><label class="fld"><span>제목</span><input name="t${i}" value="${esc(c.title)}" maxlength="60"></label><label class="fld"><span>장소</span><input name="p${i}" value="${esc(c.place)}" maxlength="40"></label></div>
            <div class="fld-row kk-3"><label class="fld"><span>날짜</span><input type="date" name="d${i}" value="${c.date}"></label><label class="fld"><span>시작</span><input type="time" name="s${i}" value="${c.startTime || ''}"></label><label class="fld"><span>종료</span><input type="time" name="e${i}" value="${c.endTime || ''}"></label></div>
            <label class="fld"><span>담당자</span><select name="o${i}">${memberOpts(c.ownerId || ui.viewer)}</select></label>
          </div>`).join('')}
          ${res.preps.length ? `<h3 class="sub-h">찾은 준비 항목 ${res.preps.length}개</h3>${res.preps.map((p, i) => `<label class="kk-prep"><input type="checkbox" name="prep" value="${i}" checked> 🎒 <input name="pt${i}" value="${esc(p.title)}" maxlength="50"> <input type="date" name="pd${i}" value="${p.date || D.today()}"></label>`).join('')}` : ''}
          <p class="small muted">시간을 비워 두면 '시간 미정'으로 저장돼요. 저장한 항목의 출처는 '카톡 붙여넣기'로 남아요.</p>`;
        f._kk = res;
        f.querySelector('button[value=save]').disabled = false;
        return false;
      }
      const res = f._kk;
      if (!res) return '먼저 후보 찾기를 눌러 주세요.';
      const now = new Date().toISOString();
      if (!S.sources.some(x => x.id === 'src_kakao')) S.sources.push({ id: 'src_kakao', kind: 'kakao-paste', label: '카톡 붙여넣기' });
      const picks = $$('input[name=pick]:checked', f).map(x => +x.value);
      const made = [];
      for (const i of picks) {
        const title = f[`t${i}`].value.trim() || '새 일정';
        const date = f[`d${i}`].value || D.today();
        const st = f[`s${i}`].value || null, et = f[`e${i}`].value || null;
        if (st && et && et <= st) return `'${title}' 종료 시간이 시작 시간보다 늦어야 해요.`;
        const placeName = f[`p${i}`].value.trim();
        let placeId = null;
        if (placeName) { let p = S.places.find(x => x.name === placeName); if (!p) { p = { id: M.newId('pl'), name: placeName }; S.places.push(p); } placeId = p.id; }
        const owner = f[`o${i}`].value;
        const ev = { id: M.newId('ev'), title, startDate: date, endDate: date, startTime: st, endTime: st ? et : null, allDay: false, timeUnset: !st, placeId, ownerId: owner, attendeeIds: [owner], memo: res.events[i].line.slice(0, 300), status: 'confirmed', sourceId: 'src_kakao', externalUid: null, recurrenceRuleId: null, exDates: [], visibility: 'family', createdBy: ui.viewer, createdAt: now, updatedAt: now };
        addHistory(ev, ['카톡 글에서 만듦']);
        S.events.push(ev); made.push(ev);
        logActivity('event', ev.id, `'${title}' 일정을 카톡 글에서 추가했어요 (${D.fmtDate(date)})`);
      }
      let preps = 0;
      for (const x of $$('input[name=prep]:checked', f).map(x => +x.value)) {
        const title = f[`pt${x}`].value.trim();
        if (!title) continue;
        const date = f[`pd${x}`].value || D.today();
        const ev = made.find(e => e.startDate === date);
        S.issues.push({ id: M.newId('is'), title, date, type: 'prep', ownerId: ev?.ownerId || '', done: false, priority: 'normal', eventId: ev?.id || null, sourceId: 'src_kakao', visibility: 'family', createdBy: ui.viewer, createdAt: now, updatedAt: now });
        preps++;
      }
      if (!made.length && !preps) return '저장할 후보를 하나 이상 골라 주세요.';
      persist(); renderAll(); toast(`카톡 글에서 일정 ${made.length}개${preps ? `, 준비 항목 ${preps}개` : ''}를 저장했어요.`);
      return true;
    },
  });
}


// ───────────────────────── 관리자 모드 ─────────────────────────
// 관리자 = 가족을 처음 만든 사람. 동기화 전(이 기기 전용)에는 이 기기 사용자가 관리자다.
// 계정 내보내기·초대 코드·가족 이름은 서버(RPC)에서도 관리자만 할 수 있게 막혀 있다.
const isAdmin = () => !connected() || !!ui.sync?.membership?.isAdmin;
async function loadAccounts() {
  if (!connected()) { ui.admin.accounts = null; return; }
  try { ui.admin.accounts = await sync.listAccounts(); ui.admin.accountsErr = null; }
  catch { ui.admin.accountsErr = '가족 계정 목록을 불러오지 못했어요.'; }
  if (ui.view === 'admin') renderAdmin();
}
function renderAdmin() {
  const box = $('#adminBody');
  const s = ui.sync || {};
  if (connected() && !isAdmin()) {
    box.innerHTML = `<section class="card"><header class="card-h"><h2>🛠 관리자 모드</h2><span class="pill pill-off">보기 전용</span></header>
      <p>관리자는 <b>가족을 처음 만든 사람</b>이에요. 구성원 이름·방 꾸미기는 각자 방에서 바꿀 수 있고, 계정·초대 코드 관리는 관리자에게 부탁해 주세요.</p></section>`;
    return;
  }
  if (connected() && !ui.admin.accounts && !ui.admin.accountsErr) loadAccounts();
  const counts = [['일정', S.events], ['이슈', S.issues], ['여행', S.trips || []], ['여행 댓글', S.tripComments || []], ['살 것·준비할 것', S.boardItems || []], ['글', S.posts], ['방명록', S.guestbook], ['칭찬 스티커', S.praise || []], ['이어 둔 줄', S.links || []], ['가족 소식', S.activity || []]]
    .map(([l, a]) => [l, a.filter(x => x.sourceId !== 'src_demo').length, a.filter(x => x.sourceId === 'src_demo').length]);
  const evs = S.events.filter(e => e.sourceId !== 'src_demo').sort((a, b) => a.startDate.localeCompare(b.startDate));
  const today = D.today();
  const oldEvents = S.events.filter(e => e.sourceId !== 'src_demo' && !e.recurrenceRuleId && !e.pinned && (e.endDate || e.startDate) < D.addDays(today, -60)).length;
  const doneIssues = S.issues.filter(i => i.done && i.date < today).length;
  const acc = ui.admin.accounts;
  box.innerHTML = `
  <section class="card"><header class="card-h"><h2>🛠 관리자 모드</h2><span class="pill pill-on">${connected() ? '가족 관리자' : '이 기기 관리자'}</span></header>
    <p class="small muted">${connected() ? `${esc(s.user?.email || '')} 계정이 이 가족을 만들어서 관리자예요.` : '아직 가족 동기화 전이라, 이 기기에서 쓰는 사람이 관리자예요. 동기화를 켜면 가족을 만든 사람이 관리자가 돼요.'}</p>
  </section>

  <section class="card"><header class="card-h"><h2>👪 가족 정보</h2></header>
    <form class="adm-form" data-submit="adm-family">
      <label class="fld"><span>가족 이름</span><input name="name" maxlength="20" value="${esc(s.family?.name || S.family.name || '우리 가족')}"></label>
      <button class="btn-p btn-sm">저장</button>
    </form>
  </section>

  <section class="card"><header class="card-h"><h2>🧑‍🤝‍🧑 구성원 프로필</h2><span class="hint">이름·역할·방 이름·색</span></header>
    <form data-submit="adm-members" class="adm-members">
      ${S.members.map(m => `<fieldset class="adm-mem" style="--c:${m.color}"><legend>${face(m)} ${m.floor}F</legend>
        <label class="fld"><span>부르는 이름</span><input name="dn_${m.id}" maxlength="10" value="${esc(m.displayName)}" required></label>
        <label class="fld"><span>역할</span><input name="rl_${m.id}" maxlength="6" value="${esc(m.roleLabel)}" required></label>
        <label class="fld"><span>방 이름</span><input name="sp_${m.id}" maxlength="16" value="${esc(m.space.name)}" required></label>
        <label class="fld adm-color"><span>색</span><input type="color" name="co_${m.id}" value="${m.color}"></label>
      </fieldset>`).join('')}
      <div class="btn-row"><button class="btn-p">프로필 저장</button></div>
    </form>
  </section>

  ${connected() ? `<section class="card"><header class="card-h"><h2>🔑 가족 계정</h2><button type="button" class="btn-g btn-sm" data-action="adm-reload">새로고침</button></header>
    ${ui.admin.accountsErr ? `<p class="form-err">${esc(ui.admin.accountsErr)}</p>` : !acc ? '<p class="muted small">불러오는 중…</p>' : `<ul class="adm-acc">${acc.map(a => `<li style="--c:${member(a.member_id)?.color || '#FF8FB8'}">${face(member(a.member_id))}<div><b>${esc(memberName(a.member_id))}</b>${a.admin ? ' <span class="tag tag-today">관리자</span>' : ''}${a.me ? ' <span class="tag tag-src">나</span>' : ''}<br><small>${esc(a.email || '이메일 정보 없음')} · ${D.fmtStamp(a.joined_at)} 참여</small></div>${a.me ? '' : `<button type="button" class="btn-g danger btn-sm" data-action="adm-remove" data-id="${a.user_id}" data-name="${esc(a.email || memberName(a.member_id))}">내보내기</button>`}</li>`).join('')}</ul>`}
    <dl class="kv kv-wide"><div><dt>초대 코드</dt><dd>${ui.admin.invite ? `<code class="invite">${esc(ui.admin.invite)}</code> <button type="button" class="btn-s btn-sm" data-action="copy-invite">복사</button> ` : '<span class="muted">지금은 닫혀 있어요.</span> '}<button type="button" class="btn-g btn-sm" data-action="adm-rotate">${ui.admin.invite ? '새 코드 만들기' : '초대 코드 만들기'}</button><br><span class="small muted">코드는 <b>한 사람이 한 번만</b> 쓸 수 있고 <b>24시간</b> 뒤 사라져요. 가족이 참여하면 바로 닫혀요. 이미 참여한 가족은 그대로예요.</span></dd></div></dl>
  </section>` : ''}

  <section class="card"><header class="card-h"><h2>📊 데이터 한눈에</h2></header>
    <table class="adm-table"><thead><tr><th>종류</th><th>우리 데이터</th><th>예시</th></tr></thead><tbody>${counts.map(([l, n, d]) => `<tr><td>${l}</td><td><b>${n}</b></td><td class="muted">${d || '-'}</td></tr>`).join('')}</tbody></table>
    <div class="btn-row">
      <button type="button" class="btn-s" data-action="adm-clean-old" ${oldEvents ? '' : 'disabled'}>60일 지난 일정 정리 (${oldEvents})</button>
      <button type="button" class="btn-s" data-action="adm-clean-done" ${doneIssues ? '' : 'disabled'}>지난 완료 이슈 정리 (${doneIssues})</button>
      <button type="button" class="btn-s" data-action="backup">백업(JSON) 받기</button>
    </div>
    <p class="small muted">📌 고정 일정과 반복 일정은 정리 대상에서 빠져요.</p>
  </section>

  <section class="card"><header class="card-h"><h2>📅 일정 관리</h2><span class="hint">${evs.length}개</span></header>
    ${evs.length ? `<div class="adm-ev-wrap"><table class="adm-table adm-ev"><thead><tr><th><input type="checkbox" data-change="adm-pick-all" aria-label="모두 선택"></th><th>날짜</th><th>제목</th><th>담당</th><th>표시</th></tr></thead><tbody>
      ${evs.map(e => `<tr><td><input type="checkbox" data-change="adm-pick" value="${e.id}" ${ui.admin.picked.has(e.id) ? 'checked' : ''} aria-label="${esc(e.title)} 선택"></td><td>${D.fmtDate(e.startDate, { wd: false })}${e.recurrenceRuleId ? ' 🔁' : ''}</td><td><button type="button" class="link-ev" data-action="open-event" data-id="${e.id}" data-date="${e.startDate}">${esc(e.title)}</button></td><td>${esc(memberName(e.ownerId))}</td><td>${e.pinned ? '📌' : ''}${e.status === 'cancelled' ? ' 취소' : ''}${e.visibility === 'private' ? ' 🔒' : ''}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="btn-row"><button type="button" class="btn-g danger" data-action="adm-delete-picked" ${ui.admin.picked.size ? '' : 'disabled'}>🗑️ 선택한 ${ui.admin.picked.size}개 삭제</button></div>` : '<p class="muted small">아직 직접 넣은 일정이 없어요.</p>'}
  </section>

  <section class="card"><header class="card-h"><h2>🕘 전체 활동 기록</h2><span class="hint">최근 ${Math.min(30, (S.activity || []).length)}건</span></header>
    ${(S.activity || []).length ? `<ul class="act-list">${(S.activity || []).slice().sort((a, b) => b.at.localeCompare(a.at)).slice(0, 30).map(a => `<li style="--c:${member(a.by)?.color || '#FF8FB8'}">${face(member(a.by))}<div><p>${esc(a.text)}</p><small>${esc(memberName(a.by))} · ${D.fmtStamp(a.at)}</small></div></li>`).join('')}</ul>` : '<p class="muted small">아직 기록이 없어요.</p>'}
  </section>`;
  setupFolds();
}

// ───────────────────────── 대화상자 ─────────────────────────
function openDialog({ title, body, actions, onSubmit, onMount, cls = '' }) {
  const d = $('#dlg');
  d.className = cls;
  d.innerHTML = `<form class="dlg-form" novalidate>
    <header class="dlg-h"><h2>${title}</h2><button type="button" class="x" data-close aria-label="닫기">✕</button></header>
    <div class="dlg-b">${body}<p class="form-err" role="alert" hidden></p></div>
    <footer class="dlg-f">${actions}</footer></form>`;
  const f = d.querySelector('form');
  const err = f.querySelector('.form-err');
  f.addEventListener('submit', e => {
    e.preventDefault();
    const sub = e.submitter?.value || 'save';
    if (sub === 'save' && !f.checkValidity()) { f.reportValidity(); return; }
    err.hidden = true;
    const r = onSubmit?.(f, sub);
    if (typeof r === 'string') { err.textContent = r; err.hidden = false; return; }
    if (r !== false) d.close();
  });
  d.querySelector('[data-close]').addEventListener('click', () => d.close());
  d.showModal();
  onMount?.(f);
}
const opt = (list, val, lk = 'l') => list.map(o => `<option value="${o.k}" ${o.k === val ? 'selected' : ''}>${o[lk]}</option>`).join('');
const memberOpts = (val, allowAll = false) => (allowAll ? `<option value="" ${!val ? 'selected' : ''}>👪 가족 모두</option>` : '') + S.members.map(m => `<option value="${m.id}" ${m.id === val ? 'selected' : ''}>${esc(m.displayName)}${m.roleLabel !== m.displayName ? ` (${m.roleLabel})` : ''}</option>`).join('');

function openEvent(id, occDate) {
  const ev = S.events.find(e => e.id === id);
  if (!ev) return toast('일정을 찾을 수 없어요.', 'err');
  eventDialog(ev, occDate);
}
function newEvent(date, ownerId, title = '') {
  const owner = ownerId || ui.viewer;
  eventDialog({ title: String(title).slice(0, 60), startDate: date || D.today(), endDate: date || D.today(), startTime: '10:00', endTime: '11:00', allDay: false, timeUnset: false, placeId: null, ownerId: owner, attendeeIds: [owner], memo: '', status: 'confirmed', sourceId: 'src_manual', recurrenceRuleId: null, exDates: [], visibility: 'family' }, null);
}
function eventDialog(ev, occDate) {
  const isNew = !ev.id;
  const kind = ev.allDay ? 'allday' : ev.timeUnset || !ev.startTime ? 'unset' : 'timed';
  const rr = rule(ev.recurrenceRuleId);
  const src = source(ev.sourceId);
  const linked = isNew ? [] : S.issues.filter(i => i.eventId === ev.id && canSee(i)).sort((a, b) => a.date.localeCompare(b.date));
  const places = S.places.map(p => `<option value="${esc(p.name)}">`).join('');
  const byDay = rr?.byDay?.length ? rr.byDay : [D.DAYCODES[D.weekday(ev.startDate)]];
  const body = `
    <label class="fld"><span>제목</span><input name="title" required maxlength="60" value="${esc(ev.title)}" placeholder="예) 치과 진료"></label>
    <div class="fld-row">
      <label class="fld"><span>날짜</span><input type="date" name="startDate" required value="${ev.startDate}"></label>
      <label class="fld"><span>끝나는 날</span><input type="date" name="endDate" value="${ev.endDate || ev.startDate}"></label>
    </div>
    <fieldset class="fld seg-radio"><legend>시간</legend>
      ${[['timed', '시간 지정'], ['allday', '하루 종일'], ['unset', '시간 미정']].map(([k, l]) => `<label><input type="radio" name="kind" value="${k}" ${k === kind ? 'checked' : ''}><span>${l}</span></label>`).join('')}
    </fieldset>
    <div class="fld-row times">
      <label class="fld"><span>시작</span><input type="time" name="startTime" value="${ev.startTime || '10:00'}"></label>
      <label class="fld"><span>종료</span><input type="time" name="endTime" value="${ev.endTime || ''}"></label>
    </div>
    <label class="fld"><span>장소</span><input name="place" maxlength="40" list="placeList" value="${esc(ev.placeName ?? place(ev.placeId)?.name ?? '')}" placeholder="장소 이름만 적어요 (주소 불필요)"><datalist id="placeList">${places}</datalist></label>
    <div class="fld-row">
      <label class="fld"><span>담당자</span><select name="ownerId">${memberOpts(ev.ownerId)}</select></label>
      <label class="fld"><span>상태</span><select name="status">${opt(M.EVENT_STATUS, ev.status)}</select></label>
    </div>
    <p class="muted small sg-why" hidden></p>
    <fieldset class="fld chips"><legend>참석자</legend>${S.members.map(m => `<label style="--c:${m.color}"><input type="checkbox" name="att" value="${m.id}" ${(ev.attendeeIds || []).includes(m.id) ? 'checked' : ''}><span>${face(m)}${esc(m.displayName)}</span></label>`).join('')}</fieldset>
    <div class="fld-row">
      <label class="fld"><span>반복</span><select name="freq">${opt(M.FREQS, rr?.freq || '')}</select></label>
      <label class="fld rr-only"><span>반복 끝나는 날</span><input type="date" name="until" value="${rr?.until || ''}"></label>
    </div>
    <p class="small rr-lunar" hidden></p>
    <p class="muted small rr-hint">💡 위의 <b>끝나는 날</b>은 그 회차가 끝나는 날이에요. 하루짜리면 시작 날짜와 같게 두세요. 반복을 언제까지 할지는 <b>반복 끝나는 날</b>에 넣어요.</p>
    <fieldset class="fld chips rr-week"><legend>반복 요일</legend>${D.DAYCODES.map((c, i) => `<label><input type="checkbox" name="byday" value="${c}" ${byDay.includes(c) ? 'checked' : ''}><span>${D.WD[i]}</span></label>`).join('')}</fieldset>
    <label class="fld"><span>공개 범위</span><select name="visibility">${opt(M.VISIBILITY, ev.visibility)}</select></label>
    <label class="fld fld-check pin-check"><input type="checkbox" name="pinned" ${ev.pinned ? 'checked' : ''}><span>📌 고정 일정 <small class="muted">(예시 지우기·모두 지우기로 지워지지 않아요)</small></span></label>
    <label class="fld"><span>메모</span><textarea name="memo" rows="2" maxlength="300">${esc(ev.memo)}</textarea></label>
    <p class="meta-line">출처: <b>${esc(src?.label || '직접 입력')}</b>${ev.updatedAt ? ` · 마지막 수정 ${D.fmtStamp(ev.updatedAt)}` : ''}${rr && occDate ? ` · 반복 일정은 전체가 함께 수정돼요` : ''}</p>
    ${ev.tripId ? `<p class="trip-note">🧳 여행 계획과 연결된 일정이에요. 날짜·참여자는 <button type="button" class="btn-s btn-sm" data-action="open-trip" data-id="${ev.tripId}">여행 계획표</button>에서 바꾸면 함께 바뀌어요.</p>` : ''}
    ${historyHTML(ev)}
    ${isNew ? '' : `<div class="linked"><h3 class="sub-h">연결된 준비 항목</h3>${linked.length ? `<ul class="is-list">${linked.map(i => issueRow(i, { showDate: true })).join('')}</ul>` : '<p class="muted small">아직 없어요.</p>'}<button type="button" class="btn-s btn-sm" data-action="new-issue" data-date="${occDate || ev.startDate}" data-event="${ev.id}" data-owner="${ev.ownerId}">+ 준비 항목 추가</button></div>`}`;
  const actions = `${isNew ? '' : `<button type="submit" value="apple" class="btn-g" formnovalidate>🍎 Apple 캘린더에 추가</button>`}
    ${!isNew && rr && occDate ? `<button type="submit" value="skip" class="btn-g" formnovalidate>이 날만 취소</button><button type="submit" value="from-here" class="btn-g danger" formnovalidate>✂️ 이 날부터 모두 삭제</button>` : ''}
    ${!isNew ? `<button type="submit" value="cancel" class="btn-g" formnovalidate>${ev.status === 'cancelled' ? '취소 되돌리기' : '일정 취소'}</button><button type="submit" value="delete" class="btn-g danger" formnovalidate>🗑️ 삭제</button>` : ''}
    <span class="sp"></span><button type="submit" value="save" class="btn-p">${isNew ? '추가' : '저장'}</button>`;

  openDialog({
    title: isNew ? '새 일정' : '일정',
    body, actions, cls: 'dlg-event',
    onMount(f) {
      const sync = () => {
        const k = f.kind.value, fr = f.freq.value;
        f.querySelector('.times').hidden = k !== 'timed';
        f.querySelector('.rr-only').hidden = !fr;
        f.querySelector('.rr-hint').hidden = !fr;
        f.querySelector('.rr-week').hidden = fr !== 'WEEKLY';
        const lun = f.querySelector('.rr-lunar');
        if (lun) {
          lun.hidden = fr !== 'LUNAR_YEARLY';
          if (fr === 'LUNAR_YEARLY') lun.textContent = `🌙 ${L.human(f.startDate.value) || '음력을 읽지 못했어요'} 기준으로 해마다 돌아와요.`;
        }
      };
      /*
       * 담당자 제안 — 새 일정에서, 사람이 담당자를 직접 건드리기 전까지만.
       * 한 번이라도 직접 고르면 그 뒤로는 끼어들지 않는다. 제안은 제안이어야 한다.
       */
      let ownerTouched = !isNew;
      const why = f.querySelector('.sg-why');
      const suggest = () => {
        if (!why) return;
        const sg = suggestOwner(f.startDate.value, f.kind.value === 'timed' ? f.startTime.value : '', findPlace(f.place.value)?.id || null);
        why.hidden = !sg;
        if (!sg) return;
        if (!ownerTouched && f.ownerId.value !== sg.ownerId) {
          f.ownerId.value = sg.ownerId;
          const c = f.querySelector(`input[name=att][value="${sg.ownerId}"]`);
          if (c) c.checked = true;
        }
        why.innerHTML = `💡 ${esc(memberName(sg.ownerId))}로 뒀어요 — ${esc(sg.why)}. 바꿔도 돼요.`;
      };
      f.addEventListener('change', e => {
        if (e.target.name === 'ownerId') ownerTouched = true;
        if (['startDate', 'startTime', 'place', 'kind'].includes(e.target.name)) suggest();
        if (e.target.name === 'startDate' && f.endDate.value < f.startDate.value) f.endDate.value = f.startDate.value;
        if (e.target.name === 'startDate' && f.startDate.value) {
          // 반복 요일이 하나만 골라져 있으면 새 날짜의 요일로 따라간다
          const boxes = [...f.querySelectorAll('input[name=byday]')];
          if (boxes.filter(x => x.checked).length <= 1) boxes.forEach(x => { x.checked = x.value === D.DAYCODES[D.weekday(f.startDate.value)]; });
        }
        if (e.target.name === 'ownerId') { const c = f.querySelector(`input[name=att][value="${f.ownerId.value}"]`); if (c) c.checked = true; }
        sync();
      });
      sync();
      suggest();
      if (isNew) f.title.focus();
    },
    onSubmit(f, sub) {
      if (sub === 'apple') { exportEvents([ev], `${ev.title}.ics`); return false; }
      if (sub === 'delete') {
        const pinNote = ev.pinned ? '📌 고정 일정이에요. 고정을 풀고 삭제할까요?\n' : '';
        if (!confirm(`${pinNote}'${ev.title}' 일정을 삭제할까요? 되돌릴 수 없어요.${rr ? '\n반복 일정 전체(매주 반복 포함)가 삭제돼요. 하루만 빼려면 \'이 날만 취소\'를 눌러 주세요.' : ''}`)) return false;
        S.events = S.events.filter(e => e.id !== ev.id);
        if (rr) S.recurrenceRules = S.recurrenceRules.filter(r => r.id !== rr.id);
        S.issues.forEach(i => { if (i.eventId === ev.id) i.eventId = null; });
        (S.trips || []).forEach(t => { if (t.eventId === ev.id) t.eventId = null; });
        logActivity('event', ev.id, `'${ev.title}' 일정을 삭제했어요`);
        persist(); renderAll(); toast('일정을 삭제했어요.');
        return true;
      }
      if (sub === 'cancel') {
        ev.status = ev.status === 'cancelled' ? 'confirmed' : 'cancelled';
        ev.updatedAt = new Date().toISOString();
        addHistory(ev, [ev.status === 'cancelled' ? '일정 취소' : '취소 되돌림']);
        logActivity('event', ev.id, `'${ev.title}' ${ev.status === 'cancelled' ? '일정을 취소했어요' : '취소를 되돌렸어요'}`);
        persist(); renderAll(); toast(ev.status === 'cancelled' ? '일정을 취소로 표시했어요.' : '취소를 되돌렸어요.');
        return true;
      }
      if (sub === 'from-here') {
        // 이 회차부터 뒤는 모두 지우고, 앞 회차는 남긴다: 반복 끝나는 날을 전날로.
        if (occDate <= ev.startDate) {
          if (!confirm(`'${ev.title}'의 첫 회차예요. 반복 일정 전체를 삭제할까요?`)) return false;
          S.events = S.events.filter(e => e.id !== ev.id);
          S.recurrenceRules = S.recurrenceRules.filter(r => r.id !== rr.id);
          S.issues.forEach(i => { if (i.eventId === ev.id) i.eventId = null; });
          logActivity('event', ev.id, `'${ev.title}' 반복 일정을 모두 삭제했어요`);
          persist(); renderAll(); toast('반복 일정을 모두 삭제했어요.');
          return true;
        }
        if (!confirm(`'${ev.title}'을(를) ${D.fmtDate(occDate)}부터 모두 삭제할까요?\n그 전 회차는 그대로 남아요.`)) return false;
        const until = D.addDays(occDate, -1);
        rr.until = rr.until && rr.until < until ? rr.until : until;
        rr.count = null;
        ev.exDates = (ev.exDates || []).filter(x => x < occDate);
        ev.updatedAt = new Date().toISOString();
        addHistory(ev, [`${D.fmtDate(occDate)}부터 반복 끝`]);
        logActivity('event', ev.id, `'${ev.title}' ${D.fmtDate(occDate)}부터 모두 삭제했어요`);
        persist(); renderAll(); toast(`${D.fmtDate(occDate)}부터 모두 삭제했어요.`);
        return true;
      }
      if (sub === 'skip') {
        ev.exDates = [...new Set([...(ev.exDates || []), occDate])];
        ev.updatedAt = new Date().toISOString();
        addHistory(ev, [`${D.fmtDate(occDate)} 하루 빠짐`]);
        logActivity('event', ev.id, `'${ev.title}' ${D.fmtDate(occDate)} 하루를 뺐어요`);
        persist(); renderAll(); toast(`${D.fmtDate(occDate)} 하루만 뺐어요.`);
        return true;
      }
      // 저장
      const fd = new FormData(f);
      const title = String(fd.get('title')).trim();
      if (!title) return '제목을 적어 주세요.';
      const kindV = fd.get('kind');
      const startDate = fd.get('startDate');
      let endDate = fd.get('endDate') || startDate;
      if (endDate < startDate) endDate = startDate;
      let startTime = null, endTime = null;
      if (kindV === 'timed') {
        startTime = fd.get('startTime');
        endTime = fd.get('endTime') || null;
        if (!startTime) return '시작 시간을 정하거나 "시간 미정"을 골라 주세요.';
        if (endTime && endDate === startDate && endTime <= startTime) return '종료 시간이 시작 시간보다 늦어야 해요.';
      }
      const freq = fd.get('freq');
      const until = fd.get('until') || null;
      if (freq && until && until < startDate) return '반복 끝나는 날이 시작 날짜보다 빨라요.';
      // 한 회차가 다음 회차까지 이어지면 달력이 매일 채워진다. 「끝나는 날」과 「반복 끝나는 날」을 헷갈린 경우.
      if (freq && D.diffDays(startDate, endDate) >= ({ DAILY: 1, WEEKLY: 7, MONTHLY: 28, YEARLY: 365 }[freq] || 1))
        return '한 회차가 다음 회차까지 이어져서 달력이 매일 채워져요. 「끝나는 날」은 그 회차가 끝나는 날이에요. 반복을 언제까지 할지는 「반복 끝나는 날」에 넣어 주세요.';
      const now = new Date().toISOString();
      const target = isNew ? { id: M.newId('ev'), sourceId: 'src_manual', externalUid: null, exDates: [], createdBy: ui.viewer, createdAt: now } : ev;
      const placeName = String(fd.get('place') || '').trim();
      let placeId = null;
      if (placeName) {
        // '소아과'처럼 다른 이름으로 적어도 이미 있는 장소를 찾는다(같은 곳이 두 줄로 늘지 않게).
        let p = findPlace(placeName);
        if (!p) { p = { id: M.newId('pl'), name: placeName, aka: [] }; S.places.push(p); }
        placeId = p.id;
      }
      const ownerId = fd.get('ownerId');
      const att = new Set(fd.getAll('att')); att.add(ownerId);
      const before = isNew ? null : { ...target, rr: JSON.stringify(rule(target.recurrenceRuleId) || null) };
      Object.assign(target, {
        title, startDate, endDate, startTime, endTime,
        allDay: kindV === 'allday', timeUnset: kindV === 'unset',
        placeId, ownerId, attendeeIds: S.members.map(m => m.id).filter(id => att.has(id)),
        status: fd.get('status'), visibility: fd.get('visibility'), memo: String(fd.get('memo') || '').trim(),
        pinned: fd.get('pinned') === 'on',
        updatedAt: now,
      });
      if (freq) {
        let r = rule(target.recurrenceRuleId);
        if (!r) { r = { id: M.newId('rr') }; S.recurrenceRules.push(r); target.recurrenceRuleId = r.id; }
        const days = fd.getAll('byday');
        Object.assign(r, { freq, interval: 1, byDay: freq === 'WEEKLY' ? (days.length ? days : [D.DAYCODES[D.weekday(startDate)]]) : [], until, count: null });
      } else if (target.recurrenceRuleId) {
        S.recurrenceRules = S.recurrenceRules.filter(r => r.id !== target.recurrenceRuleId);
        target.recurrenceRuleId = null; target.exDates = [];
      } else target.recurrenceRuleId = null;
      if (isNew) { S.events.push(target); addHistory(target, ['새로 만듦']); logActivity('event', target.id, `'${target.title}' 일정을 추가했어요 (${D.fmtDate(target.startDate)})`); }
      else {
        const ch = diffEvent(before, target);
        if (ch.length) { addHistory(target, ch); logActivity('event', target.id, `'${target.title}' ${ch.join(', ')}`); }
      }
      persist(); renderAll(); toast(isNew ? '일정을 추가했어요.' : '일정을 저장했어요.');
      return true;
    },
  });
}

function issueDialog(is, preset = {}) {
  const isNew = !is;
  const x = is || { title: String(preset.title || '').slice(0, 60), date: preset.date || D.today(), type: preset.eventId ? 'prep' : 'prep', ownerId: preset.ownerId ?? ui.viewer, priority: 'normal', eventId: preset.eventId || null, done: false, visibility: 'family', sourceId: 'src_manual' };
  const evOpts = d => {
    const list = onDate(instances(D.addDays(d, -7), D.addDays(d, 7)), d);
    const ids = new Set(list.map(i => i.ev.id));
    const extra = x.eventId && !ids.has(x.eventId) ? S.events.filter(e => e.id === x.eventId) : [];
    return `<option value="">연결 안 함</option>` + [...list.map(i => i.ev), ...extra].filter((e, i, a) => a.indexOf(e) === i)
      .map(e => `<option value="${e.id}" ${e.id === x.eventId ? 'selected' : ''}>${esc(timeLabel(e))} · ${esc(e.title)}</option>`).join('');
  };
  const body = `
    <label class="fld"><span>내용</span><input name="title" required maxlength="60" value="${esc(x.title)}" placeholder="예) 진료카드 챙기기"></label>
    <div class="fld-row">
      <label class="fld"><span>날짜</span><input type="date" name="date" required value="${x.date}"></label>
      <label class="fld"><span>유형</span><select name="type">${M.ISSUE_TYPES.map(t => `<option value="${t.k}" ${t.k === x.type ? 'selected' : ''}>${t.e} ${t.l}</option>`).join('')}</select></label>
    </div>
    <div class="fld-row">
      <label class="fld"><span>담당자</span><select name="ownerId">${memberOpts(x.ownerId, true)}</select></label>
      <label class="fld"><span>중요도</span><select name="priority">${opt(M.PRIORITY, x.priority)}</select></label>
    </div>
    <label class="fld"><span>관련 일정</span><select name="eventId">${evOpts(x.date)}</select></label>
    <div class="fld-row">
      <label class="fld"><span>공개 범위</span><select name="visibility">${opt(M.VISIBILITY, x.visibility)}</select></label>
      <label class="fld fld-check"><input type="checkbox" name="done" ${x.done ? 'checked' : ''}><span>완료했어요</span></label>
    </div>
    <p class="meta-line">일정은 '언제·어디서 무엇을', 이슈는 '그날 기억하거나 준비할 것'이에요.${!isNew ? ` · 출처: ${esc(source(x.sourceId)?.label || '직접 입력')}` : ''}</p>`;
  const actions = `${isNew ? '' : '<button type="submit" value="delete" class="btn-g danger" formnovalidate>삭제</button>'}<span class="sp"></span><button type="submit" value="save" class="btn-p">${isNew ? '추가' : '저장'}</button>`;
  openDialog({
    title: isNew ? '새 이슈 · 준비할 일' : '이슈 · 준비할 일', body, actions, cls: 'dlg-issue',
    onMount(f) {
      f.date.addEventListener('change', () => { x.date = f.date.value; f.eventId.innerHTML = evOpts(f.date.value); });
      if (isNew) f.title.focus();
    },
    onSubmit(f, sub) {
      if (sub === 'delete') {
        if (!confirm(`'${x.title}' 항목을 삭제할까요?`)) return false;
        S.issues = S.issues.filter(i => i.id !== x.id);
        persist(); renderAll(); toast('삭제했어요.');
        return true;
      }
      const fd = new FormData(f);
      const title = String(fd.get('title')).trim();
      if (!title) return '내용을 적어 주세요.';
      const now = new Date().toISOString();
      const wasDone = !!x.done;
      const target = isNew ? { id: M.newId('is'), sourceId: 'src_manual', createdBy: ui.viewer, createdAt: now } : x;
      Object.assign(target, {
        title, date: fd.get('date'), type: fd.get('type'), ownerId: fd.get('ownerId'),
        priority: fd.get('priority'), eventId: fd.get('eventId') || null, visibility: fd.get('visibility'),
        done: fd.get('done') === 'on', updatedAt: now,
      });
      if (isNew) { S.issues.push(target); logActivity('issue', target.id, `이슈 '${target.title}' (${D.fmtDate(target.date)})를 추가했어요`); }
      persist();
      if (target.done && !wasDone) celebrate(target); else renderAll();
      toast(isNew ? '이슈를 추가했어요.' : '저장했어요.');
      return true;
    },
  });
}

function statusDialog(m) {
  const s = m.status || {};
  // 지금이 일정 시간이면 그 사실을 적어 둔다 — 달력과 다른 것을 고르는 자리이므로
  const live = liveInstance(m);
  const body = `
    <div class="st-preview" style="--c:${m.color}">${face(m, 'face-l')}<div><b>${esc(m.displayName)}</b><p class="small muted">설정하는 사람: ${esc(viewerName())} · 설정 시각이 함께 저장돼요. 12시간이 지나면 '확인 중'으로 바뀌어요.</p></div></div>
    <label class="fld"><span>상태 메시지</span><input name="text" maxlength="40" value="${esc(s.text || '')}" placeholder="예) 오늘은 칼퇴가 목표예요"></label>
    <fieldset class="fld chips"><legend>오늘의 기분</legend>${M.MOODS.map(o => `<label><input type="radio" name="mood" value="${o.k}" ${o.k === s.mood ? 'checked' : ''}><span>${o.e} ${o.l}</span></label>`).join('')}</fieldset>
    <fieldset class="fld chips"><legend>지금 하는 일 <small>(캐릭터 동작에 반영돼요)</small></legend>
      ${live ? `<p class="small muted">지금은 '${esc(live.ev.title)}' 일정 시간이에요. 여기서 고르면 일정보다 이 동작이 먼저 보여요.</p>` : ''}
      <label><input type="radio" name="activity" value="" ${!s.activity ? 'checked' : ''}><span>고르지 않음</span></label>
      ${M.ACTS.map(o => `<label><input type="radio" name="activity" value="${o.k}" ${o.k === s.activity ? 'checked' : ''}><span>${o.e} ${o.l}</span></label>`).join('')}</fieldset>
    <label class="fld"><span>공개 범위</span><select name="visibility">${opt(M.VISIBILITY, s.visibility || 'family')}</select></label>`;
  const actions = `${m.status ? '<button type="submit" value="clear" class="btn-g" formnovalidate>상태 비우기</button>' : ''}<span class="sp"></span><button type="submit" value="save" class="btn-p">저장</button>`;
  openDialog({
    title: `${esc(m.displayName)}의 상태`, body, actions, cls: 'dlg-status',
    onSubmit(f, sub) {
      const fd = new FormData(f);
      if (sub === 'clear') { m.status = null; persist(); renderAll(); toast('상태를 비웠어요.'); return true; }
      const text = String(fd.get('text') || '').trim();
      const mood = fd.get('mood') || null, activity = fd.get('activity') || null;
      if (!text && !mood && !activity) { m.status = null; persist(); renderAll(); toast('상태가 비어 있어 미설정으로 둘게요.'); return true; }
      m.status = { text, mood, activity, setAt: new Date().toISOString(), setBy: ui.viewer, visibility: fd.get('visibility') };
      if (fd.get('visibility') !== 'private') logActivity('status', m.id, `${m.displayName} 상태: ${text || M.ACTS.find(a => a.k === activity)?.l || '바뀜'}`);
      persist();
      if (activity === 'done') { ui.celebrate = { id: m.id, until: Date.now() + 2600 }; setTimeout(() => ui.view === 'world' && renderStage(), 2700); }
      renderAll(); toast('상태를 저장했어요.');
      return true;
    },
  });
}

/**
 * 여기 담기는 사진은 '미리보기'다 — 원본은 기기에 그대로 두고, 줄인 것만 품는다.
 *
 * 크기가 왜 중요하냐면, 이 앱의 모든 기록은 브라우저 저장칸(약 5MB) 하나에 함께 들어간다.
 * 2026-11-15 에 재 보니 사진 두 장이 전체 데이터의 91% 였고, 한 장이 171kB 였다.
 * 그대로 두면 서른 장쯤에서 저장이 막힌다.
 *
 * webp 는 같은 화질에서 jpeg 보다 2.5배쯤 작다. 못 만드는 브라우저면 jpeg 로 돌아간다
 * (그런 브라우저에서 toDataURL 은 webp 를 청하면 png 를 돌려주는데, png 는 훨씬 크다).
 */
async function resizeImage(file, max = 480) {
  const bmp = await createImageBitmap(file);
  const r = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * r); c.height = Math.round(bmp.height * r);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const webp = c.toDataURL('image/webp', 0.72);
  return webp.startsWith('data:image/webp') ? webp : c.toDataURL('image/jpeg', 0.72);
}
/** 글 쓰는 칸에서 자리표를 읽어 온다. 아무것도 안 적었으면 두지 않는다. */
function readTrace(f) {
  const where = M.TRACE_WHERE.some(o => o.k === f.where?.value) ? f.where.value : '';
  const hint = (f.hint?.value || '').trim().slice(0, 80);
  return (where || hint) ? { where, hint, checked: D.today() } : null;
}

function postDialog(m, post = null) {
  let photo = null;                 // 이번에 새로 고른 사진(없으면 건드리지 않는다)
  let dropPhoto = false;
  const had = !!(post && (post.photoId || post.photo));
  const body = `
    <label class="fld"><span>짧은 글</span><textarea name="text" rows="3" maxlength="140" required placeholder="오늘 있었던 일을 한두 줄로">${esc(post?.text || '')}</textarea></label>
    <label class="fld"><span>언제 있었던 일 <small>(올린 날이 아니라 그 일이 있던 날)</small></span><input type="date" name="at" required value="${post?.at || D.today()}"></label>
    <label class="fld"><span>사진 <small>(선택 · 작게 줄여 저장)</small></span><input type="file" name="photo" accept="image/*"></label>
    <img class="photo-prev" alt="" ${had ? (post.photo ? `src="${esc(post.photo)}"` : `data-ph="${esc(post.photoId)}"`) : 'hidden'}>
    ${had ? '<label class="fld fld-check"><input type="checkbox" name="nophoto"><span>사진 빼기</span></label>' : ''}
    <fieldset class="fld fld-trace"><legend>📍 원본은 어디에 <small>(선택)</small></legend>
      <select name="where" aria-label="원본이 있는 곳">${opt([{ k: '', l: '안 적을래요' }, ...M.TRACE_WHERE], post?.trace?.where || '')}</select>
      <input name="hint" maxlength="80" placeholder="찾아갈 단서 (예: 속초 앨범 · 5월 4일 오후)" value="${esc(post?.trace?.hint || '')}" aria-label="찾아갈 단서">
      <input name="url" type="url" maxlength="400" inputmode="url" placeholder="주소가 있으면 (https://…)" value="${esc(post?.url || '')}" aria-label="원본 주소">
    </fieldset>
    <p class="muted small">📷 여기 담기는 건 <b>작게 줄인 미리보기</b>예요. 원본은 휴대폰에 그대로 두고, <b>어디에 뒀는지만</b> 적어 두면 나중에 한 번에 찾아갈 수 있어요.</p>
    <p class="muted small">🔗 글 안에 http 로 시작하는 주소를 적으면 눌러서 열 수 있는 링크가 돼요.</p>
    <label class="fld"><span>공개 범위</span><select name="visibility">${opt(M.VISIBILITY, post?.visibility || 'family')}</select></label>`;
  openDialog({
    title: post ? '글 고치기' : `${esc(m.displayName)}의 미니룸에 글 쓰기`, body, cls: 'dlg-post',
    actions: `<span class="sp"></span><button type="submit" value="save" class="btn-p">${post ? '저장' : '올리기'}</button>`,
    onMount(f) {
      f.photo.addEventListener('change', async () => {
        const file = f.photo.files[0];
        const prev = f.querySelector('.photo-prev');
        if (!file) return;
        try { photo = await resizeImage(file); prev.src = photo; prev.hidden = false; dropPhoto = false; if (f.nophoto) f.nophoto.checked = false; }
        catch { toast('사진을 읽지 못했어요.', 'err'); }
      });
      f.nophoto?.addEventListener('change', () => {
        dropPhoto = f.nophoto.checked;
        const prev = f.querySelector('.photo-prev');
        prev.hidden = dropPhoto;
      });
      // 고칠 때 띄우는 미리보기도 보관소에서 찾아 끼운다
      const prev = f.querySelector('.photo-prev[data-ph]');
      if (prev) PH.get(prev.dataset.ph).then(src => { if (src) { prev.src = src; prev.hidden = false; prev.removeAttribute('data-ph'); } });
      f.text.focus();
      f.text.setSelectionRange(f.text.value.length, f.text.value.length);
    },
    onSubmit(f) {
      const text = f.text.value.trim();
      if (!text) return '글을 적어 주세요.';
      if (post) {
        const before = { text: post.text, photo: post.photo, photoId: post.photoId, visibility: post.visibility, at: post.at, url: post.url, trace: post.trace };
        post.text = text;
        if (dropPhoto) detachPhoto(post);
        else if (photo) attachPhoto(post, photo);
        post.at = f.at.value || post.at;
        post.url = f.url.value.trim().slice(0, 400);
        post.trace = readTrace(f);
        post.visibility = f.visibility.value;
        post.editedAt = new Date().toISOString();
        if (!persist()) { Object.assign(post, before); renderAll(); return '저장하지 못했어요. 사진이 너무 크면 빼고 올려 주세요.'; }
        renderAll(); toast('글을 고쳤어요.');
        return true;
      }
      const p = { id: M.newId('po'), memberId: m.id, text, photo: null, photoId: null, trace: readTrace(f),
        at: f.at.value || D.today(), url: f.url.value.trim().slice(0, 400), tripId: null, filed: true,
        createdAt: new Date().toISOString(), createdBy: ui.viewer, visibility: f.visibility.value, sourceId: 'src_manual' };
      if (photo) attachPhoto(p, photo);
      S.posts.push(p);
      if (!persist()) { S.posts.pop(); if (p.photoId) detachPhoto(p); renderAll(); return '저장하지 못했어요.'; }
      renderAll(); toast('글을 올렸어요.');
      return true;
    },
  });
}

function editTripComment(id) {
  const c = (S.tripComments || []).find(x => x.id === id);
  if (!mineOnly(c)) return;
  openDialog({
    title: '여행 이야기 고치기',
    body: `<label class="fld"><span>이야기</span><textarea name="text" rows="3" maxlength="200" required>${esc(c.text)}</textarea></label>
      <p class="muted small">🔗 http 로 시작하는 주소를 적으면 눌러서 열 수 있는 링크가 돼요.</p>
      <label class="fld"><span>공개 범위</span><select name="visibility">${opt(M.VISIBILITY, c.visibility || 'family')}</select></label>`,
    actions: '<span class="sp"></span><button type="submit" value="save" class="btn-p">저장</button>',
    onMount(f) { f.text.focus(); f.text.setSelectionRange(f.text.value.length, f.text.value.length); },
    onSubmit(f) {
      const text = f.text.value.trim();
      if (!text) return '내용을 적어 주세요.';
      const before = { text: c.text, visibility: c.visibility };
      c.text = text;
      c.visibility = f.visibility.value;
      c.editedAt = new Date().toISOString();
      if (!persist()) { Object.assign(c, before); renderAll(); return '저장하지 못했어요.'; }
      renderAll(); toast('고쳤어요.');
      return true;
    },
  });
}

function decorateDialog(id) {
  const lobby = id === 'lobby';
  const m = lobby ? null : member(id);
  const room = lobby ? S.family.lobbyRoom : m.room;
  const body = `
    <p class="small muted">방 그림 둘레의 배경 무늬와 스티커를 고를 수 있어요. 스티커는 최대 ${M.STICKER_SLOTS.length}개까지 붙어요.</p>
    <fieldset class="fld swatches"><legend>배경 무늬</legend>${M.BACKDROPS.map(b => `<label><input type="radio" name="backdrop" value="${b.k}" ${b.k === room.backdrop ? 'checked' : ''}><span class="sw bd-${b.k}"></span><small>${b.l}</small></label>`).join('')}</fieldset>
    <fieldset class="fld chips"><legend>스티커</legend>${M.STICKERS.map(s => `<label><input type="checkbox" name="st" value="${s.k}" ${(room.stickers || []).includes(s.k) ? 'checked' : ''}><span>${s.e} ${s.l}</span></label>`).join('')}</fieldset>`;
  openDialog({
    title: lobby ? '1층 로비 꾸미기' : `${esc(m.displayName)}의 방 꾸미기`, body, cls: 'dlg-deco',
    actions: '<span class="sp"></span><button type="submit" value="save" class="btn-p">적용</button>',
    onMount(f) {
      f.addEventListener('change', () => {
        const picked = $$('input[name=st]:checked', f);
        if (picked.length > M.STICKER_SLOTS.length) { picked.at(-1).checked = false; toast(`스티커는 ${M.STICKER_SLOTS.length}개까지예요.`); }
      });
    },
    onSubmit(f) {
      room.backdrop = f.backdrop.value;
      const prev = room.stickers || [];
      const now = $$('input[name=st]:checked', f).map(i => i.value);
      room.stickers = [...prev.filter(k => now.includes(k)), ...now.filter(k => !prev.includes(k))];
      persist(); renderAll(); toast('방을 꾸몄어요 🎀');
      return true;
    },
  });
}


// ───────────────────────── 여행 계획 · 살 것/준비할 것 ─────────────────────────
const trips = () => (S.trips || []).filter(canSee).sort((a, b) => a.startDate.localeCompare(b.startDate));
const boardItems = () => (S.boardItems || []).filter(canSee);
const tripById = id => (S.trips || []).find(t => t.id === id);
function dday(d) {
  const n = D.diffDays(D.today(), d);
  return n > 0 ? `D-${n}` : n === 0 ? 'D-DAY' : null;
}
function tripStatus(t) {
  const today = D.today();
  if (t.endDate < today) return '다녀왔어요';
  if (t.startDate <= today) return '여행 중';
  return dday(t.startDate);
}
function pickTrip() {
  const list = trips();
  if (ui.plan.tripId && list.some(t => t.id === ui.plan.tripId)) return tripById(ui.plan.tripId);
  const t = list.find(x => x.endDate >= D.today()) || list.at(-1) || null;
  ui.plan.tripId = t?.id || null;
  return t;
}
function planSummaryCard() {
  const next = trips().find(t => t.endDate >= D.today());
  const open = boardItems().filter(b => !b.done);
  const buy = open.filter(b => b.kind === 'buy').length, prep = open.length - buy;
  return `<section class="card o-8"><header class="card-h"><h2>🧳 여행 · 🛒 살 것</h2><button type="button" class="btn-g" data-action="view" data-view="plan">보드 →</button></header>
    ${next ? `<button type="button" class="trip-mini" data-action="open-trip" data-id="${next.id}"><b>${esc(next.title)}</b><span>${D.fmtDate(next.startDate, { wd: false })} – ${D.fmtDate(next.endDate, { wd: false })}</span><em>${tripStatus(next)}</em></button>` : '<p class="muted small">예정된 여행이 없어요.</p>'}
    <p class="board-count">🛒 살 것 <b>${buy}</b> · 🎒 준비할 것 <b>${prep}</b> 남았어요</p>
  </section>`;
}
function boardRow(b, { showTrip = true } = {}) {
  const k = M.BOARD_KINDS.find(x => x.k === b.kind) || M.BOARD_KINDS[0];
  const t = b.tripId && tripById(b.tripId);
  return `<li class="bd-row${b.done ? ' is-done' : ''} k-${b.kind}">
    <label class="chk" title="${b.done ? '되돌리기' : '완료'}"><input type="checkbox" data-change="toggle-board" data-id="${b.id}" ${b.done ? 'checked' : ''}><span aria-hidden="true"></span><b class="sr">${esc(b.title)} 완료</b></label>
    <button type="button" class="is-main" data-action="open-board" data-id="${b.id}">
      <span class="is-type">${k.e} ${k.l}${b.qty ? ` · ${esc(b.qty)}` : ''}${b.dueDate ? ` · ${D.fmtDate(b.dueDate)}까지` : ''}</span>
      <span class="is-title">${esc(b.title)}</span>
    </button>
    <div class="is-meta">${srcTag(b)}${pchip(b.ownerId)}${showTrip && t ? `<button type="button" class="link-ev" data-action="open-trip" data-id="${t.id}">🧳 ${esc(t.title)}</button>` : ''}</div>
  </li>`;
}
function boardAddForm(tripId = '') {
  return `<form class="bd-add" data-submit="board-add">
    <select name="kind" aria-label="종류">${M.BOARD_KINDS.map(k => `<option value="${k.k}">${k.e} ${k.l}</option>`).join('')}</select>
    <input name="title" maxlength="50" required placeholder="예) 선크림, 여권 챙기기" aria-label="내용">
    <input name="qty" maxlength="12" placeholder="수량" aria-label="수량" class="bd-qty">
    <select name="ownerId" aria-label="담당자">${memberOpts('', true)}</select>
    <input type="hidden" name="tripId" value="${tripId}">
    <button class="btn-p btn-sm">추가</button>
  </form>`;
}
function renderPlan(force = false) {
  // 일정표 안에서 고치는 중이면, 저절로 다시 그리기(15초마다·동기화)가 입력칸을 날리지 않게 둔다
  const ef = $('#tbEdit');
  if (ef && ui.plan.edit) {
    if (!force) return;
    // 방금 줄을 더한 경우처럼 새 draft 를 이미 만들어 왔으면 화면 값으로 덮지 않는다
    if (ui.plan.edit.fresh) ui.plan.edit.fresh = false;
    else ui.plan.edit.draft = planEditValues(ef);
  }
  const list = trips();
  const t = pickTrip();
  const today = D.today();
  const tripCards = list.length ? list.map(x => `<li><button type="button" class="trip-card${x.id === t?.id ? ' on' : ''}${x.endDate < today ? ' past' : ''}" data-action="select-trip" data-id="${x.id}">
      <b>${esc(x.title)}</b>
      <span>${D.fmtDate(x.startDate, { wd: false })} – ${D.fmtDate(x.endDate, { wd: false })}${x.destination ? ` · 📍${esc(x.destination)}` : ''}</span>
      <em>${tripStatus(x) || ''}</em>
    </button></li>`).join('') : '';
  let detail;
  if (!t) detail = empty('🧳', '아직 여행 계획이 없어요. 여행을 만들면 날짜별 일정표와 동선 지도가 함께 생겨요.', '<button type="button" class="btn-p" data-action="new-trip">+ 여행 만들기</button>');
  else {
    const n = Math.min(30, D.diffDays(t.startDate, t.endDate) + 1);
    const days = [...Array(n)].map((_, k) => D.addDays(t.startDate, k));
    const nights = n - 1;
    pickPlanDay(t, days);
    detail = `<div class="tb">
      <header class="tb-hero">
        <span class="tb-cloud c1" aria-hidden="true"></span><span class="tb-cloud c2" aria-hidden="true"></span><span class="tb-cloud c3" aria-hidden="true"></span>
        <svg class="tb-plane" viewBox="0 0 64 64" aria-hidden="true"><path d="M60 6c-2-2-6-1-9 2L39 20 11 12l-5 5 22 13-10 10-8-1-3 3 9 5 5 9 3-3-1-8 10-10 13 22 5-5-8-28 12-12c3-3 4-7 2-9z"/></svg>
        <div class="tb-head">
          <p class="tb-kicker">OUR FAMILY TRIP ${tripStatus(t) ? `<span>${tripStatus(t)}</span>` : ''}${srcTag(t)}</p>
          <h2 class="tb-title">${esc(t.title)} <span>일정표</span></h2>
          <p class="tb-sub">${D.fmtDate(t.startDate, { year: true })} – ${D.fmtDate(t.endDate)} · ${nights}박 ${n}일${t.destination ? ` · 📍 ${esc(t.destination)}` : ''}</p>
          <div class="tb-btns"><button type="button" class="btn-s btn-sm" data-action="edit-trip" data-id="${t.id}">여행 정보 수정</button>${t.eventId ? `<button type="button" class="btn-g btn-sm" data-action="open-event" data-id="${t.eventId}" data-date="${t.startDate}">📅 캘린더에서 보기</button>` : ''}</div>
        </div>
        <img class="tb-family" src="${ASSETS.tripFamily}" alt="" width="655" height="420" decoding="async">
      </header>
      <section class="tb-info">
        <h3 class="tb-tag">여행 한눈에</h3>
        <div class="tb-card tb-info-c">
          <p class="tb-memo">${t.memo ? esc(t.memo) : '여행 정보 수정에서 이 여행 소개를 적어 보세요.'}</p>
          <ul class="tb-facts">
            <li><b>가는 날</b> ${D.fmtDate(t.startDate)}</li>
            <li><b>오는 날</b> ${D.fmtDate(t.endDate)}</li>
            ${t.destination ? `<li><b>여행지</b> ${esc(t.destination)}</li>` : ''}
            <li><b>함께</b> <span class="ev-people">${(t.memberIds || []).map(id => pchip(id)).join('')}</span></li>
          </ul>
        </div>
      </section>
      ${planDayTabs(t, days)}
      <div class="tb-body">
        <aside class="tb-mapcol">
          <div class="tb-mapcard">
            <h3 class="tb-maph">🗺️ 동선 지도</h3>
            ${tripMapHTML(t, days)}
          </div>
        </aside>
        <div class="tb-days">${days.map((d, k) => d === ui.plan.day ? tripDayHTML(t, d, k) : '').join('')}</div>
      </div>
      ${tripCommentsHTML(t)}
    </div>`;
  }
  ui.plan.mapRoutes = t ? tripMapRoutes(t) : null;
  const f = ui.plan.filter;
  const all = boardItems().filter(b => f === 'all' || b.kind === f).sort((a, b) => (a.done - b.done) || (a.dueDate || '9').localeCompare(b.dueDate || '9'));
  const doneCount = boardItems().filter(b => b.done).length;
  $('#planBody').innerHTML = `
    <div class="plan-trips card">
      <header class="card-h"><h2>🧳 여행 계획</h2><button type="button" class="btn-p btn-sm" data-action="new-trip">+ 여행 만들기</button></header>
      ${list.length ? `<ul class="trip-list">${tripCards}</ul>` : ''}
      <div class="trip-detail">${detail}</div>
    </div>
    <aside class="card plan-board">
      <header class="card-h"><h2>🛒 살 것 · 준비할 것</h2>${doneCount ? `<button type="button" class="btn-g btn-sm" data-action="clear-board">완료 ${doneCount}개 정리</button>` : ''}</header>
      <div class="seg" role="group" aria-label="종류">${[['all', '전체'], ['buy', '🛒 살 것'], ['prep', '🎒 준비할 것']].map(([k, l]) => `<button type="button" data-action="board-filter" data-k="${k}" aria-pressed="${f === k}">${l}</button>`).join('')}</div>
      ${boardAddForm('')}
      ${all.length ? `<ul class="is-list">${all.map(b => boardRow(b)).join('')}</ul>` : empty('🛍️', '적어 둔 살 것·준비할 것이 없어요.')}
      <p class="small muted">가족 누구나 추가하고 체크할 수 있어요. 여행과 연결한 항목은 여행 계획표에도 함께 보여요.</p>
    </aside>`;
  setupFolds();
  const slot = $('#tripMapSlot');
  if (slot && ui.plan.mapRoutes) TM.mountTripMap(slot, ui.plan.mapRoutes.routes, ui.plan.mapRoutes.key);
  if (ui.plan.edit?.focus) {
    const which = ui.plan.edit.focus;
    ui.plan.edit.focus = false;
    const f = $('#tbEdit');
    const inp = f && (which === 'last' ? [...f.querySelectorAll('[name=title]')].at(-1) : f.querySelector('[name=title]'));
    if (inp) { inp.scrollIntoView({ block: 'center', behavior: 'smooth' }); inp.focus({ preventScroll: true }); }
  }
}

// ── 여행 동선 ── 계획 항목에 좌표(lat·lng)가 있으면 날짜별로 이어 지도에 그린다.
const planItemsOn = (t, d) => (t.plan || []).filter(p => p.date === d).sort((a, b) => (a.time || '99').localeCompare(b.time || '99'));
/** 보여 줄 날짜. 한 번에 하루만 펼친다 — 여행 중이면 오늘, 아니면 1일차부터. */
function pickPlanDay(t, days) {
  if (ui.plan.dayFor !== t.id) {
    ui.plan.dayFor = t.id;
    ui.plan.day = days.includes(D.today()) ? D.today() : days[0];
  }
  if (!days.includes(ui.plan.day)) ui.plan.day = days[0];
  return ui.plan.day;
}
function planDayTabs(t, days) {
  const cur = pickPlanDay(t, days);
  return `<nav class="tb-daybar" aria-label="날짜 고르기"><div class="tday-tabs">
    ${days.map((d, k) => `<button type="button" data-action="plan-day" data-d="${d}" aria-pressed="${cur === d}" style="--dc:${TM.dayColor(k)}"><b>${k + 1}일차</b> ${esc(D.fmtDate(d, { wd: true }))}</button>`).join('')}
  </div></nav>`;
}
/** 일정에 붙이는 링크는 http(s) 주소만 받는다 (javascript: 등은 화면에 링크로 만들지 않는다) */
const URL_OK = /^https?:\/\/[^\s<>"'`]+$/i;
/** 숙소인가. 직접 표시(stay)가 우선이고, 없으면 장소 이름으로 짐작한다. */
const STAY_RE = /호텔|숙소|힐튼|월도프|리조트|료칸|펜션|게스트\s*하우스|hotel|resort|inn\b|ryokan/i;
const isStay = p => !!p && (p.stay === true || (p.stay !== false && STAY_RE.test(`${p.place || ''}`)));
/** 지도 번호: 좌표가 있는 숙소가 아닌 곳만 1, 2, 3 … 숙소는 🏨 */
function planMarks(its) {
  let n = 0;
  return its.map(p => (!TM.hasPoint(p) ? null : isStay(p) ? '🏨' : String(++n)));
}
function tripMapRoutes(t) {
  const n = Math.min(30, D.diffDays(t.startDate, t.endDate) + 1);
  const days = [...Array(n)].map((_, k) => D.addDays(t.startDate, k));
  const cur = ui.plan.day;
  const k = days.indexOf(cur);
  if (k < 0) return null;
  const its = planItemsOn(t, cur);
  const marks = planMarks(its);
  const points = [];
  its.forEach((p, i) => {
    if (!marks[i]) return;
    points.push({ lat: +p.lat, lng: +p.lng, n: marks[i], stay: isStay(p), label: `${p.time ? `${esc(p.time)} ` : ''}${esc(p.place || p.title)}` });
  });
  if (!points.length) return null;
  const routes = [{ color: TM.dayColor(k), points, numbered: true }];
  return { routes, key: `${t.id}|${cur}|${JSON.stringify(routes)}` };
}
function tripMapHTML(t) {
  const r = tripMapRoutes(t);
  if (!r) return `<p class="small muted map-hint">${(t.plan || []).length ? '이날 계획에 장소 좌표를 적으면 동선이 지도에 그려져요.' : '계획에 장소 좌표를 적으면 동선이 지도에 그려져요.'}</p>`;
  const urls = TM.directionsURLs(r.routes[0].points);
  const links = urls.map((u, i) => `<a class="btn-s btn-sm" href="${esc(u)}" target="_blank" rel="noopener noreferrer">🧭 구글 지도 길찾기${urls.length > 1 ? ` ${i + 1}/${urls.length}` : ''}</a>`).join('');
  return `<div class="trip-map-wrap">
    <div id="tripMapSlot" class="trip-map"></div>
    ${links ? `<p class="map-links">${links}</p>` : ''}
    <p class="small muted map-note">숫자는 일정 순서, 🏨 는 숙소예요. 바탕 지도는 OpenStreetMap 서버에서 받아 와요.</p>
  </div>`;
}
/** 그날 들르는 곳을 순서대로 (같은 곳이 이어지면 한 번만) */
function dayRouteNames(its) {
  const names = [];
  for (const p of its) {
    const nm = (p.place || '').trim();
    if (nm && names.at(-1) !== nm) names.push(nm);
  }
  return names;
}
const TRIP_PICS = 6;
function tripDayHTML(t, d, k) {
  const its = planItemsOn(t, d);
  const names = dayRouteNames(its);
  const route = names.length > 6 ? [...names.slice(0, 5), '…', names.at(-1)] : names;
  const timed = its.filter(p => p.time);
  const marks = planMarks(its);
  const pic = ASSETS.tripPics[k % TRIP_PICS];
  const ed = ui.plan.edit && ui.plan.edit.tripId === t.id && ui.plan.edit.date === d ? ui.plan.edit : null;
  const row = (p, i) => `<li><em>${p.time || '미정'}</em><span>${marks[i] ? `<i class="tp-n${marks[i] === '🏨' ? ' stay' : ''}">${marks[i]}</i>` : ''}${URL_OK.test(p.url || '') ? `<a class="tb-ln" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer" title="${esc(p.url)}"><b>${esc(p.title)}</b> <span aria-hidden="true">🔗</span></a>` : `<b>${esc(p.title)}</b>`}${p.place && p.place !== p.title ? `<small>📍 ${esc(p.place)}</small>` : ''}${p.move ? `<small class="tp-move">➡️ ${esc(p.move)}</small>` : ''}${p.memo ? `<small>${linkify(p.memo)}</small>` : ''}</span></li>`;
  return `<article class="tb-day on" style="--dc:${TM.dayColor(k)}">
    <h3 class="tb-tag"><span><b>${k + 1}일차</b> ${esc(D.fmtDate(d, { wd: true }))}</span></h3>
    <div class="tb-stack">
      <div class="tb-card tb-sum">
        ${pic ? `<img class="tb-sum-pic" src="${pic}" alt="" width="240" height="240" loading="lazy" decoding="async">` : ''}
        ${route.length ? `<p class="tb-route">${route.map(x => x === '…' ? '<i>…</i>' : `<span>${esc(x)}</span>`).join('<em aria-hidden="true">→</em>')}</p>` : '<p class="tb-route muted">아직 정한 장소가 없어요</p>'}
        <ul class="tb-facts">
          <li><b>일정</b> ${its.length}개${timed.length ? ` · ${timed[0].time} ~ ${timed.at(-1).time}` : ''}</li>
          ${names.length ? `<li><b>장소</b> ${names.length}곳</li>` : ''}
        </ul>
      </div>
      <div class="tb-rings" aria-hidden="true"><i></i><i></i></div>
      <div class="tb-card tb-sched${ed ? ' editing' : ''}">
        ${ed ? planDayEditHTML(t, d, its, ed) : `
        <div class="tb-sched-h"><h4>일정</h4><span class="tb-sched-btns"><button type="button" class="btn-g btn-sm" data-action="plan-add" data-id="${t.id}" data-date="${d}">+ 추가</button>${its.length ? `<button type="button" class="btn-s btn-sm" data-action="plan-edit" data-id="${t.id}" data-date="${d}">✏️ 수정</button>` : ''}</span></div>
        ${its.length ? `<ol class="tb-list">${its.map(row).join('')}</ol>` : '<p class="muted small">아직 계획이 없어요. + 추가로 적어 보세요.</p>'}`}
      </div>
    </div>
  </article>`;
}
/**
 * 그날 일정표를 그 모습 그대로 고치는 칸으로 바꾼다.
 * 글자 자리가 그대로 입력칸이 되고, [완료]를 누르면 한꺼번에 저장한다.
 * draft 는 고치던 내용(줄마다 { id, time, title, place, coord, move, memo, stay, del, date }).
 */
function planDayDraft(its, d) {
  return its.map(p => ({ id: p.id, date: p.date, time: p.time || '', title: p.title || '', place: p.place || '', coord: TM.fmtLatLng(p), move: p.move || '', memo: p.memo || '', url: p.url || '', stay: isStay(p), del: false }));
}
function planDayEditHTML(t, d, its, ed) {
  const n = Math.min(30, D.diffDays(t.startDate, t.endDate) + 1);
  const days = [...Array(n)].map((_, k) => D.addDays(t.startDate, k));
  const rows = ed.draft || planDayDraft(its, d);
  // 비어 있는 칸(장소·좌표·이동·링크·메모)은 접어 두고, '＋ 더 적기'로 편다
  const fld = (v, name, icon, attrs, ph, label, cls = '') => `<label class="tbx-f${cls}${(v[name] || '').trim() ? '' : ' empty'}"><span aria-hidden="true">${icon}</span>${name === 'memo'
    ? `<textarea name="memo" rows="1" maxlength="300" placeholder="${ph}" aria-label="${label}">${esc(v.memo || '')}</textarea>`
    : `<input name="${name}" ${attrs} value="${esc(v[name] || '')}" placeholder="${ph}" aria-label="${label}">`}</label>`;
  const line = (v, i) => {
    const hasEmpty = ['place', 'coord', 'move', 'url', 'memo'].some(k => !(v[k] || '').trim());
    return `<li class="tbx${v.del ? ' del' : ''}${v.id ? '' : ' more'}" data-row="${i}" data-id="${esc(v.id || '')}">
    <input class="tbx-time" type="time" name="time" value="${esc(v.time)}" aria-label="시간 (비우면 미정)">
    <div class="tbx-main">
      <input class="tbx-title" name="title" maxlength="50" value="${esc(v.title)}" placeholder="할 일 · 갈 곳" aria-label="할 일 · 갈 곳">
      ${fld(v, 'place', '📍', 'maxlength="60"', '장소 (지도에 보일 이름)', '장소')}
      ${fld(v, 'coord', '🌐', 'inputmode="decimal" maxlength="60"', '좌표 (구글 지도에서 길게 눌러 복사)', '좌표', ' tbx-coord')}
      ${fld(v, 'move', '➡️', 'maxlength="120"', '다음 장소까지 이동', '다음 장소까지 이동')}
      ${fld(v, 'url', '🔗', 'inputmode="url" maxlength="400"', '링크 (구글맵·예약 페이지 주소, https:// 로 시작)', '링크')}
      ${fld(v, 'memo', '📝', '', '메모', '메모')}
      <div class="tbx-opts">
        ${hasEmpty && v.id ? '<button type="button" class="btn-x tbx-morebtn" data-action="plan-row-more">＋ 더 적기</button>' : ''}
        <label class="tbx-stay"><input type="checkbox" name="stay" ${v.stay ? 'checked' : ''}> 🏨 숙소</label>
        <select name="date" aria-label="날짜">${days.map((x, k) => `<option value="${x}" ${x === (v.date || d) ? 'selected' : ''}>${k + 1}일차</option>`).join('')}</select>
        <input type="hidden" name="del" value="${v.del ? '1' : ''}">
        <button type="button" class="btn-x tbx-delbtn" data-action="plan-row-del">${v.del ? '되살리기' : '🗑 지우기'}</button>
      </div>
    </div>
  </li>`;
  };
  return `<form id="tbEdit" data-submit="plan-day-save" data-id="${t.id}" data-date="${d}" autocomplete="off">
    <div class="tb-sched-h"><h4>일정 <small class="muted">고치는 중</small></h4><span class="tb-sched-btns"><button type="button" class="btn-g btn-sm" data-action="plan-edit-cancel">취소</button><button class="btn-p btn-sm">완료</button></span></div>
    <ol class="tb-list tbx-list">${rows.map(line).join('')}</ol>
    <button type="button" class="btn-g btn-sm tbx-add" data-action="plan-row-add">+ 일정 한 줄 더</button>
    <p class="tbe-err" role="alert" hidden></p>
  </form>`;
}
/** 고치는 칸에 적힌 내용을 줄마다 읽는다 */
function planEditValues(f) {
  return [...f.querySelectorAll('.tbx')].map(li => {
    const q = n => li.querySelector(`[name=${n}]`);
    return { id: li.dataset.id || '', date: q('date').value, time: q('time').value, title: q('title').value, place: q('place').value, coord: q('coord').value, move: q('move').value, memo: q('memo').value, url: q('url').value, stay: q('stay').checked, del: q('del').value === '1' };
  });
}
function savePlanDay(f) {
  const t = tripById(f.dataset.id);
  if (!t) return;
  const errBox = f.querySelector('.tbe-err');
  f.querySelectorAll('[aria-invalid]').forEach(x => x.removeAttribute('aria-invalid'));
  const fail = (li, name, msg) => { const x = li.querySelector(`[name=${name}]`); x.setAttribute('aria-invalid', 'true'); x.focus(); errBox.textContent = msg; errBox.hidden = false; };
  const rows = planEditValues(f);
  const lis = [...f.querySelectorAll('.tbx')];
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const v = rows[i];
    if (v.del) { out.push(v); continue; }
    const title = v.title.trim();
    if (!title) {
      if (!v.id && !v.place.trim() && !v.memo.trim()) continue;      // 비워 둔 새 줄은 그냥 버린다
      return fail(lis[i], 'title', '할 일 · 갈 곳이 비어 있는 줄이 있어요.');
    }
    const ct = v.coord.trim();
    let pt = ct ? TM.parseLatLng(ct) : null;
    if (ct && !pt) return fail(lis[i], 'coord', '좌표는 "35.18523, 136.89911"처럼 위도, 경도 숫자 두 개로 적어 주세요.');
    // 좌표를 안 적었으면 장소 이름으로 사전을 찾아 둔다(위 ensureGeo 설명 참고).
    if (!pt && v.place.trim()) {
      const hit = GEO.lookup(v.place.trim());
      if (hit) pt = { lat: hit.lat, lng: hit.lng };
    }
    const url = v.url.trim();
    if (url && !URL_OK.test(url)) return fail(lis[i], 'url', '링크는 https:// 로 시작하는 주소를 붙여 넣어 주세요.');
    out.push({ ...v, title, pt, url });
  }
  t.plan ||= [];
  let changed = 0;
  for (const v of out) {
    const it = v.id ? t.plan.find(p => p.id === v.id) : null;
    if (v.del) { if (it) { t.plan = t.plan.filter(p => p.id !== it.id); changed++; } continue; }
    const val = { date: v.date, time: v.time || '', title: v.title, memo: v.memo.trim(), place: v.place.trim(), move: v.move.trim(), lat: v.pt ? v.pt.lat : null, lng: v.pt ? v.pt.lng : null, url: v.url, stay: !!v.stay };
    if (it) {
      if (Object.keys(val).some(k => (it[k] ?? null) !== (val[k] ?? null))) { Object.assign(it, val); changed++; }
    } else { t.plan.push({ id: M.newId('tp'), ...val }); changed++; }
  }
  ui.plan.edit = null;
  if (changed) { t.updatedAt = new Date().toISOString(); persist(); }
  renderAll();
  toast(changed ? '일정표를 고쳤어요.' : '바뀐 내용이 없어요.');
}
function syncTripEvent(t) {
  const now = new Date().toISOString();
  let ev = t.eventId && S.events.find(e => e.id === t.eventId);
  if (!ev) {
    ev = { id: M.newId('ev'), sourceId: t.sourceId === 'src_demo' ? 'src_demo' : 'src_manual', externalUid: null, exDates: [], recurrenceRuleId: null, createdBy: ui.viewer, createdAt: now, status: 'confirmed' };
    S.events.push(ev); t.eventId = ev.id;
  }
  let placeId = null;
  if (t.destination) {
    let p = S.places.find(x => x.name === t.destination);
    if (!p) { p = { id: M.newId('pl'), name: t.destination }; S.places.push(p); }
    placeId = p.id;
  }
  const members = t.memberIds?.length ? t.memberIds : [ui.viewer];
  Object.assign(ev, {
    // 여행에서 따라 만든 일정은 그 여행의 출처를 그대로 물려받는다. 예시 여행이
    // 만든 일정이 '직접 입력'으로 남으면, 예시뿐인 새 기기가 진짜 데이터가 있는
    // 걸로 오해돼 잠기고, '예시 지우기'도 이 일정만 남긴다.
    sourceId: t.sourceId === 'src_demo' ? 'src_demo' : ev.sourceId || 'src_manual',
    title: `🧳 ${t.title}`, startDate: t.startDate, endDate: t.endDate, startTime: null, endTime: null, allDay: true, timeUnset: false,
    placeId, ownerId: members[0], attendeeIds: members, memo: '여행 계획표에서 자세히 보기', visibility: t.visibility, tripId: t.id, updatedAt: now,
  });
}
function tripDialog(t) {
  const isNew = !t;
  const x = t || { title: '', startDate: D.today(), endDate: D.addDays(D.today(), 1), destination: '', memberIds: S.members.map(m => m.id), memo: '', visibility: 'family' };
  openDialog({
    title: isNew ? '새 여행 만들기' : '여행 정보', cls: 'dlg-trip',
    body: `<label class="fld"><span>여행 이름</span><input name="title" required maxlength="40" value="${esc(x.title)}" placeholder="예) 제주 가족여행"></label>
      <div class="fld-row">
        <label class="fld"><span>가는 날</span><input type="date" name="startDate" required value="${x.startDate}"></label>
        <label class="fld"><span>오는 날</span><input type="date" name="endDate" required value="${x.endDate}"></label>
      </div>
      <label class="fld"><span>여행지</span><input name="destination" maxlength="40" value="${esc(x.destination || '')}" placeholder="도시·지역 이름만"></label>
      <fieldset class="fld chips"><legend>함께 가는 가족</legend>${S.members.map(m => `<label style="--c:${m.color}"><input type="checkbox" name="mem" value="${m.id}" ${(x.memberIds || []).includes(m.id) ? 'checked' : ''}><span>${face(m)}${esc(m.displayName)}</span></label>`).join('')}</fieldset>
      <label class="fld"><span>메모</span><textarea name="memo" rows="2" maxlength="200">${esc(x.memo || '')}</textarea></label>
      <label class="fld"><span>공개 범위</span><select name="visibility">${opt(M.VISIBILITY, x.visibility)}</select></label>
      <p class="meta-line">저장하면 가족 캘린더에 여행 기간이 하루 종일 일정으로 함께 표시돼요.</p>`,
    actions: `${isNew ? '' : '<button type="submit" value="delete" class="btn-g danger" formnovalidate>여행 삭제</button>'}<span class="sp"></span><button type="submit" value="save" class="btn-p">${isNew ? '만들기' : '저장'}</button>`,
    onMount(f) { f.startDate.addEventListener('change', () => { if (f.endDate.value < f.startDate.value) f.endDate.value = f.startDate.value; }); if (isNew) f.title.focus(); },
    onSubmit(f, sub) {
      if (sub === 'delete') {
        if (!confirm(`'${x.title}' 여행을 삭제할까요? 계획표와 캘린더 일정도 함께 지워져요. 준비물은 남겨 둘게요.`)) return false;
        S.trips = S.trips.filter(tt => tt.id !== x.id);
        S.events = S.events.filter(e => e.id !== x.eventId);
        S.boardItems.forEach(b => { if (b.tripId === x.id) b.tripId = null; });
        ui.plan.tripId = null;
        persist(); renderAll(); toast('여행을 삭제했어요.');
        return true;
      }
      const fd = new FormData(f);
      const title = String(fd.get('title')).trim();
      if (!title) return '여행 이름을 적어 주세요.';
      const startDate = fd.get('startDate'), endDate = fd.get('endDate');
      if (endDate < startDate) return '오는 날이 가는 날보다 빨라요.';
      if (D.diffDays(startDate, endDate) > 30) return '여행 기간은 31일까지 만들 수 있어요.';
      const now = new Date().toISOString();
      const target = isNew ? { id: M.newId('trip'), plan: [], sourceId: 'src_manual', createdBy: ui.viewer, createdAt: now } : x;
      Object.assign(target, {
        title, startDate, endDate, destination: String(fd.get('destination') || '').trim(),
        memberIds: S.members.map(m => m.id).filter(id => fd.getAll('mem').includes(id)),
        memo: String(fd.get('memo') || '').trim(), visibility: fd.get('visibility'), updatedAt: now,
      });
      if (isNew) { S.trips ||= []; S.trips.push(target); logActivity('trip', target.id, `여행 '${target.title}'을 만들었어요`); }
      syncTripEvent(target);
      ui.plan.tripId = target.id;
      persist();
      if (ui.view !== 'plan') setView('plan'); else renderAll();
      toast(isNew ? '여행을 만들었어요 🧳' : '여행 정보를 저장했어요.');
      return true;
    },
  });
}
function boardDialog(b) {
  openDialog({
    title: '살 것 · 준비할 것', cls: 'dlg-board',
    body: `<label class="fld"><span>내용</span><input name="title" required maxlength="50" value="${esc(b.title)}"></label>
      <div class="fld-row">
        <label class="fld"><span>종류</span><select name="kind">${M.BOARD_KINDS.map(k => `<option value="${k.k}" ${k.k === b.kind ? 'selected' : ''}>${k.e} ${k.l}</option>`).join('')}</select></label>
        <label class="fld"><span>수량</span><input name="qty" maxlength="12" value="${esc(b.qty || '')}"></label>
      </div>
      <div class="fld-row">
        <label class="fld"><span>담당자</span><select name="ownerId">${memberOpts(b.ownerId, true)}</select></label>
        <label class="fld"><span>언제까지</span><input type="date" name="dueDate" value="${b.dueDate || ''}"></label>
      </div>
      <label class="fld"><span>연결된 여행</span><select name="tripId"><option value="">없음</option>${trips().map(t => `<option value="${t.id}" ${t.id === b.tripId ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}</select></label>
      <label class="fld"><span>메모</span><input name="memo" maxlength="80" value="${esc(b.memo || '')}"></label>
      <label class="fld fld-check"><input type="checkbox" name="done" ${b.done ? 'checked' : ''}><span>완료했어요</span></label>`,
    actions: '<button type="submit" value="delete" class="btn-g danger" formnovalidate>삭제</button><span class="sp"></span><button type="submit" value="save" class="btn-p">저장</button>',
    onSubmit(f, sub) {
      if (sub === 'delete') { S.boardItems = S.boardItems.filter(x => x.id !== b.id); persist(); renderAll(); return true; }
      const title = f.title.value.trim();
      if (!title) return '내용을 적어 주세요.';
      Object.assign(b, { title, kind: f.kind.value, qty: f.qty.value.trim(), ownerId: f.ownerId.value, dueDate: f.dueDate.value || null, tripId: f.tripId.value || null, memo: f.memo.value.trim(), done: f.done.checked, updatedAt: new Date().toISOString() });
      persist(); renderAll(); toast('저장했어요.');
      return true;
    },
  });
}

// ───────────────────────── 동작 ─────────────────────────
function celebrate(issue) {
  const m = member(issue.ownerId);
  if (m) {
    ui.celebrate = { id: m.id, until: Date.now() + 2600 };
    setTimeout(() => { if (ui.view === 'world') renderStage(); }, 2700);
  }
  renderAll();
  toast(`🎉 ${m ? m.displayName : '가족'} · '${issue.title}' 완료!`);
}
function toggleIssue(id, checked) {
  const is = S.issues.find(i => i.id === id);
  if (!is) return;
  is.done = checked; is.updatedAt = new Date().toISOString();
  if (checked) logActivity('issue', is.id, `'${is.title}' 완료!`);
  persist();
  if (checked) celebrate(is); else renderAll();
}
function exportEvents(events, filename) {
  const ctx = { memberName, memberRole: id => member(id)?.role || '', placeName: id => place(id)?.name || '', rule };
  downloadText(filename.replace(/[\\/:*?"<>|]/g, '_'), buildICS(events, ctx));
  S.sync.apple.lastExportAt = new Date().toISOString();
  persist(); renderHeader();
  if (ui.view === 'sync') renderSync();
  toast('.ics 파일을 만들었어요. 열면 Apple 캘린더에 추가할 수 있어요.');
}
async function importICS(file) {
  let text;
  try { text = await file.text(); } catch { return toast('파일을 읽지 못했어요.', 'err'); }
  const res = M.clean(parseICS(text));
  if (!res.events.length) return toast('이 파일에서 일정을 찾지 못했어요.', 'err');
  const dates = res.events.map(e => e.startDate).sort();
  const known = new Set(S.events.filter(e => e.externalUid).map(e => e.externalUid));
  const upd = res.events.filter(e => e.uid && known.has(e.uid)).length;
  openDialog({
    title: '.ics 가져오기 미리 보기', cls: 'dlg-import',
    body: `<p><b>${esc(file.name)}</b>에서 일정 <b>${res.events.length}</b>건을 찾았어요 (${D.fmtDate(dates[0], { year: true })} ~ ${D.fmtDate(dates.at(-1), { year: true })}).</p>
      <ul class="check small">
        <li>새로 추가 ${res.events.length - upd}건 · 이미 있는 일정 갱신 ${upd}건</li>
        ${res.skippedOverrides ? `<li>반복 일정의 예외 회차 ${res.skippedOverrides}건은 건너뛰어요.</li>` : ''}
        ${res.unsupportedRules ? `<li>복잡한 반복 규칙 ${res.unsupportedRules}건은 첫 회차만 가져와요.</li>` : ''}
      </ul>
      <ul class="imp-prev">${res.events.slice(0, 8).map(e => `<li><em>${D.fmtDate(e.startDate)} ${e.allDay ? '하루 종일' : e.timeUnset ? '시간 미정' : e.startTime}</em> ${esc(e.title)}</li>`).join('')}${res.events.length > 8 ? `<li class="muted">… 외 ${res.events.length - 8}건</li>` : ''}</ul>
      <div class="fld-row">
        <label class="fld"><span>담당자가 적혀 있지 않은 일정의 담당자</span><select name="ownerId">${memberOpts(ui.viewer)}</select></label>
        <label class="fld"><span>공개 범위</span><select name="visibility">${opt(M.VISIBILITY, 'family')}</select></label>
      </div>`,
    actions: '<span class="sp"></span><button type="submit" value="save" class="btn-p">가져오기</button>',
    onSubmit(f) {
      const now = new Date().toISOString();
      const src = { id: M.newId('src'), kind: 'ics-import', label: file.name, importedAt: now };
      S.sources.push(src);
      let added = 0, updated = 0;
      for (const x of res.events) {
        let placeId = null;
        if (x.location) {
          let p = S.places.find(pp => pp.name === x.location);
          if (!p) { p = { id: M.newId('pl'), name: x.location.slice(0, 60) }; S.places.push(p); }
          placeId = p.id;
        }
        let ev = x.uid ? S.events.find(e => e.externalUid === x.uid) : null;
        const fields = {
          title: x.title.slice(0, 80), startDate: x.startDate, endDate: x.endDate, startTime: x.startTime, endTime: x.endTime,
          allDay: x.allDay, timeUnset: x.timeUnset, placeId, memo: x.memo.slice(0, 300), status: x.status,
          exDates: x.exDates, sourceId: src.id, updatedAt: now,
        };
        if (ev) { Object.assign(ev, fields); updated++; }
        else {
          const byRole = r => S.members.find(m => m.role === r)?.id;
          const ownerId = byRole(x.ownerRole) || f.ownerId.value;
          const att = [...new Set([ownerId, ...x.attendeeRoles.map(byRole).filter(Boolean)])];
          ev = { id: M.newId('ev'), externalUid: x.uid, ownerId, attendeeIds: att, visibility: f.visibility.value, recurrenceRuleId: null, createdBy: ui.viewer, createdAt: now, ...fields };
          S.events.push(ev); added++;
        }
        if (x.rrule) {
          let r = rule(ev.recurrenceRuleId);
          if (!r) { r = { id: M.newId('rr') }; S.recurrenceRules.push(r); ev.recurrenceRuleId = r.id; }
          Object.assign(r, x.rrule);
        }
      }
      Object.assign(S.sync.apple, { lastImportAt: now, lastImportFile: file.name, lastImportCount: added + updated });
      if (!persist()) return '저장하지 못했어요.';
      renderAll(); toast(`가져왔어요 · 추가 ${added}건, 갱신 ${updated}건`);
      return true;
    },
  });
}
function backup() {
  downloadText(`family-backup-${D.today()}.json`, JSON.stringify(S, null, 2), 'application/json');
  toast('백업 파일을 만들었어요. 가족 정보가 들어 있으니 안전한 곳에 보관하세요.');
}
async function restore(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!data || !Array.isArray(data.members) || !Array.isArray(data.events)) throw new Error('형식');
    if (!confirm('지금 데이터를 백업 파일 내용으로 바꿀까요? 현재 내용은 사라져요.')) return;
    S = M.migrate(data);
    persist(); renderAll(); toast('백업을 불러왔어요.');
  } catch { toast('백업 파일 형식이 아니에요.', 'err'); }
}

function setView(v) {
  ui.view = v;
  if (v !== 'world') document.body.classList.remove('fit');
  // 지금 어느 화면인지 적어 둔다 — 떠다니는 비서 단추가 이걸 보고 비켜서거나 숨는다
  document.body.dataset.view = v;
  $$('.view').forEach(s => { s.hidden = s.dataset.view !== v; });
  $$('[data-action=view]').forEach(b => b.setAttribute('aria-current', b.dataset.view === v ? 'page' : 'false'));
  renderView();
  // 시작할 때는 renderAll 을 거치지 않고 setView('world') 로 바로 들어온다.
  // 안 읽은 개수는 여기서도 칠해야 첫 화면부터 보인다.
  paintTalkBadge();
}
function renderView() {
  if (ui.view === 'world') renderWorld();
  else if (ui.view === 'cal') renderCal();
  else if (ui.view === 'plan') renderPlan();
  else if (ui.view === 'ask') renderAsk();
  else if (ui.view === 'talk') renderTalk();
  else if (ui.view === 'admin') renderAdmin();
  else renderSync();
}
// ── 카드 접기 ── 카드 제목 옆 ▾ 로 내용을 접는다. 접은 카드는 이 기기에 기억된다.
let foldSet = new Set();
try { foldSet = new Set(JSON.parse(loadPref('folded') || '[]')); } catch { foldSet = new Set(); }
const foldKey = h2 => h2.textContent.replace(/[0-9]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
// 휴대폰에서 처음 열 때만, 주로 보는 것 말고는 접어 둔다. 그 뒤로는 사용자가 정한 대로.
const FOLD_DEFAULTS = ['가족 상태', '다가오는 일정', '🔔 가족 소식', '🧳 여행 · 🛒 살 것', '방명록'];
function applyMobileFoldDefaults() {
  if (loadPref('foldInit') === '1') return;
  if (!window.matchMedia('(max-width: 760px)').matches) return;
  savePref('foldInit', '1');
  FOLD_DEFAULTS.forEach(k => foldSet.add(k));
  savePref('folded', JSON.stringify([...foldSet]));
}
function setupFolds() {
  applyMobileFoldDefaults();
  $$('.card').forEach(card => {
    if (card.classList.contains('stage-card')) return; // 미니월드 그림은 접지 않는다
    const head = card.querySelector(':scope > .card-h');
    const h2 = head?.querySelector('h2');
    if (!h2 || head.querySelector('.fold-btn')) return;
    const key = foldKey(h2);
    if (!key) return;
    card.dataset.fold = key;
    const on = foldSet.has(key);
    card.classList.toggle('folded', on);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'fold-btn';
    b.dataset.action = 'fold-card';
    b.setAttribute('aria-expanded', String(!on));
    b.setAttribute('aria-label', `${h2.textContent.trim()} 접기/펼치기`);
    b.innerHTML = '<span aria-hidden="true">▾</span>';
    head.appendChild(b);
  });
}
function renderAll() {
  // 아이 화면을 켜 둔 기기는 그 화면만 그린다. 어른 화면은 CSS 로 가린다.
  if (ui.kid) { renderKid(); return; }
  renderHeader(); renderBanner(); renderView(); fillPhotos(); paintTalkBadge();
}

let toastT;
function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg; t.className = `toast show ${kind}`;
  clearTimeout(toastT);
  toastT = setTimeout(() => { t.className = 'toast'; }, 3200);
}

const ACTIONS = {
  'go-floor': b => goFloor(b.dataset.floor),
  'reward-add': b => giveSticker(b.dataset.id),
  'reward-setup': () => rewardSetup(),
  'reward-claim': () => claimReward(),
  'notify-ask': async () => {
    const r = await N.ask();
    renderSync();
    if (r === 'granted') { savePref('notifyAsk', 'off'); renderBanner(); startNotifyLoop(); await registerPush(); await N.test(); toast('알림을 켰어요.'); }
    else if (r === 'denied') toast('브라우저에서 알림이 차단됐어요.', 'warn');
    else toast('알림을 켜지 않았어요.');
  },
  'push-register': async () => { const ok = await registerPush(); renderSync(); toast(ok ? '이 기기를 푸시에 등록했어요.' : `등록하지 못했어요 — ${ui.push}`, ok ? '' : 'warn'); },
  'notify-later': () => { savePref('notifyAsk', 'off'); renderBanner(); },
  'notify-test': async () => { const ok = await N.test(); toast(ok ? '알림을 보냈어요.' : '알림을 보내지 못했어요.', ok ? '' : 'warn'); },
  'fold-card': b => {
    const card = b.closest('.card'), key = card.dataset.fold;
    const on = !card.classList.contains('folded');
    card.classList.toggle('folded', on);
    b.setAttribute('aria-expanded', String(!on));
    if (on) foldSet.add(key); else foldSet.delete(key);
    savePref('folded', JSON.stringify([...foldSet]));
  },
  view: b => { setView(b.dataset.view); scrollTopIfMobile(); },
  'open-event': b => { if ($('#dlg').open) $('#dlg').close(); openEvent(b.dataset.id, b.dataset.date); },
  'new-event': b => { if ($('#dlg').open) $('#dlg').close(); newEvent(b.dataset.date, b.dataset.owner); },
  'open-issue': b => { const is = S.issues.find(i => i.id === b.dataset.id); if (is) { if ($('#dlg').open) $('#dlg').close(); issueDialog(is); } },
  'new-issue': b => { if ($('#dlg').open) $('#dlg').close(); issueDialog(null, { date: b.dataset.date, eventId: b.dataset.event, ownerId: b.dataset.owner }); },
  'edit-status': b => statusDialog(member(b.dataset.id)),
  'new-post': b => postDialog(member(b.dataset.id)),
  'inbox-shot': () => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*'; inp.multiple = true;
    inp.addEventListener('change', () => importPhotos(inp.files));
    inp.click();
  },
  'inbox-file': b => {
    const p = S.posts.find(x => x.id === b.dataset.id);
    if (!p) return;
    p.filed = true; p.updatedAt = new Date().toISOString();
    persist(); renderAll(); toast('정리했어요.');
  },
  'inbox-file-all': () => {
    const list = unfiled();
    if (!list.length) return;
    if (!confirm(`${list.length}건을 모두 정리 완료로 둘까요?\n설명을 안 단 것도 그대로 들어가요.`)) return;
    const now = new Date().toISOString();
    for (const p of list) { p.filed = true; p.updatedAt = now; }
    persist(); renderAll(); toast(`${list.length}건을 정리했어요.`);
  },
  'view-photo': b => { if ($('#dlg').open) $('#dlg').close(); viewPhoto(b.dataset.id); },
  'del-activity': b => { S.activity = (S.activity || []).filter(x => x.id !== b.dataset.id); persist(); renderAll(); toast('소식을 지웠어요.'); },
  'clear-activity': () => { if (!confirm('가족 소식을 모두 지울까요?\n일정이나 준비할 일은 지워지지 않아요.')) return; S.activity = []; persist(); renderAll(); toast('가족 소식을 모두 지웠어요.'); },
  'edit-post': b => { const p = S.posts.find(x => x.id === b.dataset.id); if (p) postDialog(member(p.memberId) || member(ui.viewer), p); },
  'edit-tcomment': b => editTripComment(b.dataset.id),
  'react': b => toggleReaction(b.dataset.id, b.dataset.kind),
  'edit-pcomment': b => editPostComment(b.dataset.id),
  'del-pcomment': b => {
    const c = (S.postComments || []).find(x => x.id === b.dataset.id);
    if (!c) return;
    if (!confirm('이 댓글을 지울까요?')) return;
    S.postComments = (S.postComments || []).filter(x => x.id !== c.id);
    persist(); renderAll();
  },
  'posts-more': () => { ui.postsShown += 12; renderAll(); },
  'edit-away': b => { const m = member(b.dataset.id); if (m) awayDialog(m); },
  'place-aka': () => placeAkaDialog(),
  'kid-open': () => { ui.kid = true; savePref('kid', '1'); renderAll(); },
  'kid-close': () => closeKid(),
  'kid-say': b => { const p = S.posts.find(x => x.id === b.dataset.id); if (p) say(p.text); },
  'praise-show': b => { const x = praiseById(b.dataset.id); if (x) praiseDialog(x); },
  'kid-praise': b => {
    const x = praiseById(b.dataset.id);
    if (!x) return;
    ui.kidPraise = x.id; renderKid();
    say(`${memberName(x.by)}가 준 칭찬이에요. ${x.reason || '칭찬!'}`);
  },
  'kid-praise-say': b => { const x = praiseById(b.dataset.id); if (x) say(x.reason || '칭찬!'); },
  'kid-praise-close': () => { ui.kidPraise = null; try { speechSynthesis.cancel(); } catch { /* 소리 없는 기기 */ } renderKid(); },
  'kid-seen': b => {
    const p = S.posts.find(x => x.id === b.dataset.id);
    if (!p) return;
    p.kidSeenAt = new Date().toISOString();
    logActivity('member', p.memberId, `${memberName(p.memberId)}가 쪽지를 봤어요 — ${String(p.text).slice(0, 20)}`);
    persist(); renderAll();
  },
  // 카드를 누르면 고르기만 한다. 장난으로 눌러도 글이 올라가지 않게,
  // '입력 완료'를 따로 눌러야 짧은 글에 올라간다.
  'kid-did': b => {
    const i = +b.dataset.i;
    const d = KID_DID[i];
    if (!d) return;
    const pick = (ui.kidPick ||= []);
    const k = pick.indexOf(i);
    if (k < 0) { pick.push(i); say(d.l); } else pick.splice(k, 1);
    ui.kidSent = false;
    renderKid();
  },
  'kid-did-send': () => {
    const pick = (ui.kidPick || []).filter(i => KID_DID[i]).sort((a, b) => a - b);
    if (!pick.length) return;
    const kid = kidId();
    const now = new Date().toISOString();
    const added = pick.map(i => ({
      id: M.newId('po'), memberId: kid, text: `${KID_DID[i].l} ${KID_DID[i].e}`, photo: null, photoId: null, trace: null,
      at: D.today(), url: '', tripId: null, filed: true,
      createdAt: now, createdBy: kid, visibility: 'family', sourceId: 'src_manual',
    }));
    S.posts.push(...added);
    if (!persist()) { S.posts.splice(-added.length); return; }
    ui.kidPick = [];
    ui.kidSent = true;
    say('엄마 아빠한테 보냈어요');
    renderAll();
    clearTimeout(ui.kidSentTimer);
    ui.kidSentTimer = setTimeout(() => { if (ui.kidSent) { ui.kidSent = false; if (ui.kid) renderKid(); } }, 4000);
  },
  /**
   * 디스코드에서 건너온 글에 '봤어요'를 남긴다.
   * 서버가 1분 안에 디스코드 원본에 ✅ 와 '누가 확인했어요' 한 줄을 단다.
   * ackedAt(디스코드에 실제로 단 시각)은 서버가 적는다 — 앱이 미리 단정하지 않게.
   */
  'post-ack': b => {
    const p = S.posts.find(x => x.id === b.dataset.id);
    if (!p || !p.relay || p.relay.ackBy) return;
    const before = p.relay;
    p.relay = { ...p.relay, ackBy: ui.viewer, ackAt: new Date().toISOString() };
    if (!persist()) { p.relay = before; return; }
    renderAll(); toast('확인했어요 — 디스코드에도 표시할게요 ✅');
  },
  'link-add': b => { const p = S.posts.find(x => x.id === b.dataset.id); if (p) linkDialog(p); },
  'link-go': b => { findRecord(b.dataset.id)?.go?.(); },
  'link-del': b => {
    if (!confirm('이 연결을 풀까요?\n\n기록 자체는 지워지지 않아요.')) return;
    S.links = (S.links || []).filter(l => l.id !== b.dataset.id);
    persist(); renderAll(); toast('연결을 풀었어요.');
  },
  'rx-open': b => {
    const id = b.dataset.id;
    if (ui.openRx.has(id)) ui.openRx.delete(id); else ui.openRx.add(id);
    renderAll();
  },
  'toggle-comments': b => {
    const id = b.dataset.id;
    if (ui.openComments.has(id)) ui.openComments.delete(id); else ui.openComments.add(id);
    renderAll();
    if (ui.openComments.has(id)) $$('.pc-form').find(f => f.dataset.id === id)?.text?.focus();
  },
  'del-post': b => {
    if (!confirm('이 글을 삭제할까요?\n\n달린 댓글과 공감도 함께 지워져요.')) return;
    const id = b.dataset.id;
    const gone = S.posts.find(p => p.id === id);
    if (gone) detachPhoto(gone);
    S.posts = S.posts.filter(p => p.id !== id);
    S.postComments = (S.postComments || []).filter(c => c.postId !== id);
    S.postReactions = (S.postReactions || []).filter(x => x.postId !== id);
    S.links = (S.links || []).filter(l => l.from !== id && l.to !== id);
    ui.openComments.delete(id);
    persist(); renderAll();
  },
  'del-gb': b => {
    const g = S.guestbook.find(x => x.id === b.dataset.id);
    if (!g) return;
    if (!confirm('이 방명록을 삭제할까요?')) return;
    S.guestbook = S.guestbook.filter(x => x.id !== g.id);
    persist(); renderAll();
  },
  decorate: b => decorateDialog(b.dataset.id),
  'new-trip': () => { if ($('#dlg').open) $('#dlg').close(); tripDialog(null); },
  'edit-trip': b => tripDialog(tripById(b.dataset.id)),
  'select-trip': b => { ui.plan.tripId = b.dataset.id; ui.plan.edit = null; renderPlan(true); },
  'plan-day': b => {
    ui.plan.day = b.dataset.d || '';
    ui.plan.edit = null;
    renderPlan(true);
  },
  'open-trip': b => { if ($('#dlg').open) $('#dlg').close(); ui.plan.tripId = b.dataset.id; setView('plan'); scrollTopIfMobile(); },
  // 일정은 창을 띄우지 않고, 일정표 글자 자리에서 바로 고친다
  'plan-edit': b => { ui.plan.edit = { tripId: b.dataset.id, date: b.dataset.date, focus: 'first' }; renderPlan(true); },
  'plan-add': b => {
    const t = tripById(b.dataset.id);
    const rows = planDayDraft(planItemsOn(t, b.dataset.date), b.dataset.date);
    rows.push({ id: '', date: b.dataset.date, time: '', title: '', place: '', coord: '', move: '', memo: '', url: '', stay: false, del: false });
    ui.plan.edit = { tripId: t.id, date: b.dataset.date, draft: rows, focus: 'last' };
    renderPlan(true);
  },
  'plan-row-add': b => {
    const f = b.closest('form');
    const rows = planEditValues(f);
    rows.push({ id: '', date: f.dataset.date, time: '', title: '', place: '', coord: '', move: '', memo: '', url: '', stay: false, del: false });
    ui.plan.edit = { ...ui.plan.edit, draft: rows, focus: 'last', fresh: true };
    renderPlan(true);
  },
  'plan-row-del': b => {
    // 지우기는 [완료]를 눌러야 확정된다. 그전에는 되살릴 수 있다.
    const li = b.closest('.tbx');
    const h = li.querySelector('[name=del]');
    const del = h.value !== '1';
    h.value = del ? '1' : '';
    li.classList.toggle('del', del);
    b.textContent = del ? '되살리기' : '🗑 지우기';
  },
  'plan-edit-cancel': () => { ui.plan.edit = null; renderPlan(true); },
  'plan-row-more': b => { b.closest('.tbx').classList.add('more'); b.remove(); },
  'open-board': b => { const it = (S.boardItems || []).find(x => x.id === b.dataset.id); if (it) boardDialog(it); },
  'board-filter': b => { ui.plan.filter = b.dataset.k; renderPlan(true); },
  'clear-board': () => {
    const n = S.boardItems.filter(b => b.done && canSee(b)).length;
    if (!confirm(`완료한 ${n}개를 목록에서 지울까요?`)) return;
    S.boardItems = S.boardItems.filter(b => !(b.done && canSee(b))); persist(); renderAll(); toast('정리했어요.');
  },
  'cal-prev': () => calMove(-1),
  'cal-next': () => calMove(1),
  'cal-today': () => { ui.cal.cursor = ui.cal.selected = D.today(); renderCal(); },
  'cal-mode': b => { ui.cal.mode = b.dataset.mode; if (b.dataset.mode === 'day') ui.cal.cursor = ui.cal.selected; else ui.cal.cursor = ui.cal.selected; renderCal(); },
  'cal-select': b => { ui.cal.selected = b.dataset.date; renderCal(); if (mobileMQ.matches) $('#calDay').scrollIntoView({ behavior: reduceMotion.matches ? 'auto' : 'smooth', block: 'start' }); },
  'cal-goday': b => { ui.cal.mode = 'day'; ui.cal.cursor = ui.cal.selected = b.dataset.date; renderCal(); },
  'cal-filter': b => {
    const f = ui.cal.filter, id = b.dataset.id;
    if (f.has(id) && f.size === 1) { S.members.forEach(m => f.add(m.id)); }
    else if (f.has(id)) f.delete(id); else f.add(id);
    renderCal();
  },
  'export-ics': () => {
    const evs = S.events.filter(e => canSee(e));
    if (!evs.length) return toast('내보낼 일정이 없어요.');
    exportEvents(evs, `family-calendar-${D.today()}.ics`);
  },
  backup,
  'strip-demo': () => {
    const mine = S.events.filter(e => e.sourceId !== 'src_demo').length;
    const msg = mine
      ? `'예시' 표시가 붙은 항목만 지워요. 직접 넣거나 가져온 일정 ${mine}개는 그대로 남아요.\n계속할까요? (지운 뒤 되돌릴 수 있어요)`
      : `이 기기에는 직접 넣은 일정이 아직 없어서, 예시를 지우면 캘린더가 비어요.\n다른 기기에 넣은 일정은 '연동 › 다른 기기로 옮기기' 링크로 가져올 수 있어요.\n그래도 지울까요? (지운 뒤 되돌릴 수 있어요)`;
    if (!confirm(msg)) return;
    try { localStorage.setItem(UNDO_KEY, JSON.stringify(S)); } catch { /* 되돌리기 없이 진행 */ }
    M.stripDemo(S); persist(); renderAll(); toast('예시 데이터를 지웠어요.');
  },
  'undo-strip': () => {
    try {
      const snap = JSON.parse(localStorage.getItem(UNDO_KEY));
      if (snap && Array.isArray(snap.members)) { S = M.migrate(snap); localStorage.removeItem(UNDO_KEY); persist(); renderAll(); toast('되돌렸어요.'); }
    } catch { toast('되돌리기 정보를 찾지 못했어요.', 'err'); }
  },
  'drop-undo': () => { try { localStorage.removeItem(UNDO_KEY); } catch { /* 무시 */ } renderBanner(); },
  'make-share': async () => {
    try {
      const url = await makeShareLink();
      const box = $('#shareOut');
      box.hidden = false;
      const inp = box.querySelector('input');
      inp.value = url; inp.onclick = () => inp.select();
      try { await navigator.clipboard.writeText(url); toast('링크를 복사했어요. 다른 기기에서 열어 주세요.'); }
      catch { toast('아래 링크를 길게 눌러 복사해 주세요.'); }
    } catch { toast('이 브라우저에서는 링크를 만들 수 없어요.', 'err'); }
  },
  'del-tcomment': b => {
    const c = (S.tripComments || []).find(x => x.id === b.dataset.id);
    if (!c) return;
    if (!confirm('이 댓글을 지울까요?')) return;
    S.tripComments = S.tripComments.filter(x => x.id !== c.id);
    persist(); renderAll();
  },
  'sync-now': async () => { await sync.syncNow(); toast('동기화했어요.'); },
  'sync-signout': async () => {
    if (!confirm('이 기기에서 로그아웃할까요?\n\n이 기기에 내려받아 둔 가족 일정·사진·메모를 지우고, 현관 비밀번호 화면으로 돌아가요.\n서버에는 그대로 있어서 다시 들어와 로그인하면 돌아와요.')) return;
    // 푸시 구독부터 끊는다 — 서버의 구독 기록을 지우려면 아직 로그인 상태여야 한다
    try { const ep = await N.dropPushSubscription(); if (ep) await sync.dropPush(ep); } catch { /* 못 지워도 로그아웃은 진행 */ }
    // 서버 로그아웃이 실패해도(비행기 모드, 토큰 만료 등) 이 기기 정리는 반드시 한다.
    // 여기서 걸려 버리면 '로그아웃했는데 일정이 그대로 보이는' 상태가 되기 때문이다.
    let signOutErr = null;
    try { await sync.signOut(); } catch (e) { signOutErr = e; }
    wipeLocal();
    if (signOutErr) {
      // 인터넷이 끊겼다는 뜻이므로 현관문은 건드리지 않는다 — 어차피 닫으러 갈 수 없다.
      setView('world');
      renderAll();
      toast('이 기기의 가족 데이터는 지웠어요. 다만 서버 로그아웃은 실패했어요 — 인터넷이 되면 다시 눌러 주세요.', 'err');
      return;
    }
    // 현관문도 함께 닫는다. 표가 HttpOnly 쿠키라 여기서 지울 수 없어 서버에 부탁한다.
    // 문을 열어 둔 채 계정만 끊으면, 다음 사람이 비밀번호 없이 앱 화면까지 들어온다.
    try { await fetch('__gate/out', { method: 'POST', cache: 'no-store' }); } catch { /* 문을 안 걸어 둔 설정이면 그냥 지나간다 */ }
    // 새로 받아 와야 현관문이 다시 선다. 화면만 바꾸면 이미 내려받은 앱이 그대로 돈다.
    location.replace('./');
  },
  // 남에게 넘길 기기 등, 보관해 둔 것까지 완전히 지우고 싶을 때
  'local-wipe': () => {
    if (!confirm('이 기기에 보관 중인 가족 일정·사진·메모를 아주 지울까요?\n\n서버에는 그대로 있어서 다시 로그인하면 받아 올 수 있어요.\n이 기기에서만 지웁니다.')) return;
    wipeLocal();
    setView('world'); renderAll();
    toast('이 기기에서 지웠어요.');
  },
  'copy-invite': async () => { try { await navigator.clipboard.writeText(ui.admin.invite || ''); toast('초대 코드를 복사했어요.'); } catch { toast('코드를 길게 눌러 복사해 주세요.'); } },
  kakao: () => kakaoDialog(),
  'adm-reload': () => { ui.admin.accounts = null; ui.admin.accountsErr = null; renderAdmin(); },
  'adm-rotate': async () => {
    if (!confirm('초대 코드를 만들까요? 한 번만 쓸 수 있고 24시간 뒤 사라져요. 예전 코드는 못 쓰게 돼요.')) return;
    try { ui.admin.invite = await sync.rotateInvite(); toast('초대 코드를 만들었어요. 가족에게만 알려 주세요.'); renderAdmin(); } catch { toast('관리자만 바꿀 수 있어요.', 'err'); }
  },
  'adm-remove': async b => {
    if (!confirm(`${b.dataset.name} 계정을 가족에서 내보낼까요? 그 사람은 더 이상 가족 데이터를 볼 수 없어요.`)) return;
    try { await sync.removeAccount(b.dataset.id); toast('내보냈어요.'); ui.admin.accounts = null; renderAdmin(); } catch { toast('내보내지 못했어요.', 'err'); }
  },
  'adm-clean-old': () => {
    const cut = D.addDays(D.today(), -60);
    const ids = new Set(S.events.filter(e => e.sourceId !== 'src_demo' && !e.recurrenceRuleId && !e.pinned && (e.endDate || e.startDate) < cut).map(e => e.id));
    if (!ids.size || !confirm(`60일 지난 일정 ${ids.size}개를 지울까요?`)) return;
    S.events = S.events.filter(e => !ids.has(e.id));
    S.issues.forEach(i => { if (ids.has(i.eventId)) i.eventId = null; });
    logActivity('event', '', `관리자가 지난 일정 ${ids.size}개를 정리했어요`);
    persist(); renderAll(); toast('정리했어요.');
  },
  'adm-clean-done': () => {
    const n = S.issues.filter(i => i.done && i.date < D.today()).length;
    if (!n || !confirm(`지난 완료 이슈 ${n}개를 지울까요?`)) return;
    S.issues = S.issues.filter(i => !(i.done && i.date < D.today()));
    persist(); renderAll(); toast('정리했어요.');
  },
  'adm-delete-picked': () => {
    const ids = ui.admin.picked;
    if (!ids.size) return;
    const pinned = S.events.filter(e => ids.has(e.id) && e.pinned).length;
    if (!confirm(`선택한 일정 ${ids.size}개를 삭제할까요?${pinned ? `\n📌 고정 일정 ${pinned}개도 함께 지워져요.` : ''}\n반복 일정은 모든 회차가 지워져요.`)) return;
    const rr = new Set(S.events.filter(e => ids.has(e.id)).map(e => e.recurrenceRuleId).filter(Boolean));
    S.events = S.events.filter(e => !ids.has(e.id));
    S.recurrenceRules = S.recurrenceRules.filter(r => !rr.has(r.id));
    S.issues.forEach(i => { if (ids.has(i.eventId)) i.eventId = null; });
    (S.trips || []).forEach(t => { if (ids.has(t.eventId)) t.eventId = null; });
    logActivity('event', '', `관리자가 일정 ${ids.size}개를 삭제했어요`);
    ui.admin.picked = new Set();
    persist(); renderAll(); toast('삭제했어요.');
  },
  'move-home': async () => {
    try { location.href = await makeShareLink(APP_URL); }
    catch { location.href = APP_URL; }
  },
  'install-app': async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    await deferredInstall.userChoice.catch(() => null);
    deferredInstall = null; if (ui.view === 'sync') renderSync();
  },
  'seen-activity': () => { savePref(`seen:${ui.viewer}`, new Date().toISOString()); renderView(); },
  'reset-demo': () => {
    if (!confirm('모든 데이터를 지우고 예시 데이터로 되돌릴까요? 되돌릴 수 없어요.')) return;
    const keep = M.emptyState(S); S = M.demoState(D.today()); S.events.push(...keep.events); S.recurrenceRules.push(...keep.recurrenceRules); S.places.push(...keep.places.filter(p => !S.places.some(x => x.id === p.id))); persist(); renderAll(); toast('예시 데이터로 되돌렸어요. 📌 고정 일정은 남겨 두었어요.');
  },
  'reset-empty': () => {
    if (!confirm('이 브라우저에 저장된 가족 데이터를 모두 지울까요? 백업이 없으면 되돌릴 수 없어요.')) return;
    S = M.emptyState(S); persist(); renderAll(); toast('모두 지웠어요. 📌 고정 일정은 남겨 두었어요.');
  },
};

document.addEventListener('click', e => {
  const b = e.target.closest('[data-action]');
  if (!b || b.disabled) return;
  const fn = ACTIONS[b.dataset.action];
  if (fn) { e.preventDefault(); fn(b, e); }
});
document.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.mcell[data-action]')) { e.preventDefault(); ACTIONS['cal-select'](e.target); }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'viewerSel') { ui.viewer = t.value; savePref('viewer', t.value); renderAll(); toast(`${viewerName()}(으)로 보고 있어요. (로그인이 아니라 보기 전환이에요)`); return; }
  const a = t.dataset.change;
  if (a === 'toggle-issue') toggleIssue(t.dataset.id, t.checked);
  if (a === 'inbox-text' || a === 'inbox-at' || a === 'inbox-trip' || a === 'inbox-where') {
    const p = S.posts.find(x => x.id === t.dataset.id);
    if (p) {
      if (a === 'inbox-text') p.text = t.value.trim().slice(0, 140);
      if (a === 'inbox-at' && t.value) p.at = t.value;
      if (a === 'inbox-trip') p.tripId = t.value || null;
      if (a === 'inbox-where') {
        const where = M.TRACE_WHERE.some(o => o.k === t.value) ? t.value : '';
        p.trace = where ? { ...(p.trace || { hint: '' }), where, checked: D.today() } : null;
      }
      p.updatedAt = new Date().toISOString();
      persist();            // 화면은 다시 그리지 않는다 — 타이핑하던 칸이 사라지면 안 되니까
    }
  }
  if (a === 'adm-pick') { t.checked ? ui.admin.picked.add(t.value) : ui.admin.picked.delete(t.value); renderAdmin(); }
  if (a === 'adm-pick-all') { ui.admin.picked = t.checked ? new Set(S.events.filter(e => e.sourceId !== 'src_demo').map(e => e.id)) : new Set(); renderAdmin(); }
  if (a === 'toggle-board') {
    const b = (S.boardItems || []).find(x => x.id === t.dataset.id);
    if (b) { b.done = t.checked; b.updatedAt = new Date().toISOString(); persist(); renderAll(); if (t.checked) toast(`✅ '${b.title}' 완료!`); }
  }
  if (a === 'notify-lead') { savePref('notifyLead', t.value); startNotifyLoop(); toast(+t.value ? `일정은 ${LEAD_CHOICES.find(([k]) => k === +t.value)[1]}과 5분 전, 두 번 알려 드릴게요.` : '미리알림을 껐어요.'); }
  if (a === 'notify-peer') { savePref('notifyPeer', t.checked ? 'on' : 'off'); toast(t.checked ? '가족이 올리면 알려 드릴게요.' : '가족 알림을 껐어요.'); }
  if (a === 'import-ics' && t.files[0]) { importICS(t.files[0]); t.value = ''; }
  if (a === 'restore' && t.files[0]) { restore(t.files[0]); t.value = ''; }
});
document.addEventListener('submit', e => {
  const f = e.target;
  if (f.dataset.submit === 'adm-family') {
    e.preventDefault();
    const name = f.name.value.trim() || '우리 가족';
    S.family.name = name;
    persist();
    if (connected()) sync.renameFamily(name).catch(() => toast('서버의 가족 이름은 관리자만 바꿀 수 있어요.', 'err'));
    toast('가족 이름을 저장했어요.'); renderAll();
    return;
  }
  if (f.dataset.submit === 'adm-members') {
    e.preventDefault();
    for (const m of S.members) {
      m.displayName = f[`dn_${m.id}`].value.trim() || m.displayName;
      m.roleLabel = f[`rl_${m.id}`].value.trim() || m.roleLabel;
      m.space.name = f[`sp_${m.id}`].value.trim() || m.space.name;
      m.color = f[`co_${m.id}`].value || m.color;
    }
    logActivity('status', '', '관리자가 구성원 프로필을 바꿨어요');
    persist(); renderAll(); toast('프로필을 저장했어요.');
    return;
  }
  if (f.dataset.submit === 'plan-day-save') { e.preventDefault(); savePlanDay(f); return; }
  if (f.dataset.submit === 'trip-comment') {
    e.preventDefault();
    const text = f.text.value.trim();
    if (!text) return;
    S.tripComments ||= [];
    S.tripComments.push({ id: M.newId('tc'), tripId: f.dataset.id, authorId: ui.viewer, text, createdAt: new Date().toISOString(), visibility: 'family', sourceId: 'src_manual' });
    persist(); renderAll(); toast('댓글을 남겼어요 💬');
    return;
  }
  if (f.dataset.submit === 'talk-send') {
    e.preventDefault();
    const text = f.text.value.trim();
    if (!text) return;
    // 받는 사람을 고르면 그 사람 방에 적힌다(= 아이 화면에 쪽지로 뜬다).
    // 고르지 않으면 내 방에 적히고, 대화에서는 둘 다 한 줄로 보인다.
    const to = f.to.value || ui.viewer;
    const p = {
      id: M.newId('po'), memberId: to, text, photo: null, photoId: null, trace: null,
      at: D.today(), url: '', tripId: null, filed: true,
      createdAt: new Date().toISOString(), createdBy: ui.viewer, visibility: 'family', sourceId: 'src_manual',
    };
    S.posts.push(p);
    if (!persist()) { S.posts.pop(); toast('보내지 못했어요.', 'err'); return; }
    renderAll();
    $('.talk-bar input[name=text]')?.focus();
    return;
  }
  if (f.dataset.submit === 'kid-say-something') {
    e.preventDefault();
    const text = f.text.value.trim();
    if (!text) return;
    const kid = kidId();
    S.posts.push({
      id: M.newId('po'), memberId: kid, text, photo: null, photoId: null, trace: null,
      at: D.today(), url: '', tripId: null, filed: true,
      createdAt: new Date().toISOString(), createdBy: kid, visibility: 'family', sourceId: 'src_manual',
    });
    if (!persist()) { S.posts.pop(); return; }
    f.text.value = '';
    say('보냈어요');
    renderAll();
    return;
  }
  if (f.dataset.submit === 'post-comment') {
    e.preventDefault();
    const text = f.text.value.trim();
    if (!text) return;
    const post = S.posts.find(x => x.id === f.dataset.id);
    if (!post) return;
    S.postComments ||= [];
    S.postComments.push({ id: M.newId('pc'), postId: post.id, authorId: ui.viewer, text, createdAt: new Date().toISOString(), visibility: 'family', sourceId: 'src_manual' });
    persist(); renderAll(); toast('댓글을 남겼어요 💬');
    return;
  }
  if (f.dataset.submit === 'sync-login') {
    e.preventDefault();
    const how = e.submitter?.value, email = f.email.value.trim(), pw = f.password.value;
    if (pw.length < 12) return toast('비밀번호는 12자 이상이에요. (가족 서버가 요구하는 길이예요)');
    const btns = [...f.querySelectorAll('button')];
    btns.forEach(x => { x.disabled = true; });
    const done = () => btns.forEach(x => { x.disabled = false; });
    (how === 'up' ? sync.signUp(email, pw) : sync.signIn(email, pw).then(() => ({})))
      .then(r => { if (r.needsConfirm) { done(); toast('메일 확인이 필요해요. 받은 메일의 링크를 누르거나 가족 서버 설정에서 메일 확인을 꺼 주세요.'); } else toast('로그인했어요 👪'); })
      .catch(err => {
        done();
        const m = err?.message || '';
        toast(/Invalid login/i.test(m) ? '로그인하지 못했어요. 처음이면 「처음이에요 · 계정 만들기」를 눌러 주세요. 계정이 있다면 이메일·비밀번호를 확인해 주세요.' : /already registered/i.test(m) ? '이미 있는 계정이에요. 로그인을 눌러 주세요.' : /rate|too many/i.test(m) ? '잠시 뒤 다시 시도해 주세요.' : /confirm/i.test(m) ? '메일 확인이 아직 안 됐어요.' : '로그인하지 못했어요.', 'err');
      });
    return;
  }
  if (f.dataset.submit === 'sync-email') {
    e.preventDefault();
    const btn = f.querySelector('button'); btn.disabled = true;
    sync.sendLink(f.email.value.trim())
      .then(() => { f.outerHTML = `<p class="sync-sent">📬 <b>${esc(f.email.value)}</b>로 로그인 링크를 보냈어요. 메일의 링크를 이 기기에서 열어 주세요.</p>`; })
      .catch(err => { btn.disabled = false; toast(/rate/i.test(err?.message || '') ? '메일을 너무 자주 보냈어요. 잠시 뒤 다시 시도해 주세요.' : '메일을 보내지 못했어요.', 'err'); });
    return;
  }
  if (f.dataset.submit === 'sync-join') {
    e.preventDefault();
    const how = e.submitter?.value, mid = f.memberId.value;
    if (!mid) return toast('나는 누구인지 골라 주세요.');
    const p = how === 'create' ? sync.createFamily('우리 가족', mid) : (f.code.value.trim() ? sync.joinFamily(f.code.value.trim(), mid) : Promise.reject(new Error('code')));
    p.then(() => toast(how === 'create' ? '가족을 만들었어요! 초대 코드를 가족에게 알려 주세요.' : '가족과 연결됐어요 👪'))
      .catch(err => toast(err?.message === 'code' ? '초대 코드를 넣어 주세요.' : /invalid invite/.test(err?.message || '') ? '초대 코드가 맞지 않거나 이미 쓴 코드예요. 관리자에게 새 코드를 받아 주세요.' : /family is full/.test(err?.message || '') ? '가족 정원이 다 찼어요.' : '연결하지 못했어요.', 'err'));
    return;
  }
  if (f.dataset.submit === 'board-add') {
    e.preventDefault();
    const title = f.title.value.trim();
    if (!title) return;
    const now = new Date().toISOString();
    S.boardItems ||= [];
    S.boardItems.push({ id: M.newId('bi'), title, kind: f.kind.value, qty: f.qty.value.trim(), ownerId: f.ownerId.value, tripId: f.tripId.value || null, dueDate: null, done: false, memo: '', visibility: 'family', sourceId: 'src_manual', createdBy: ui.viewer, createdAt: now, updatedAt: now });
    persist(); renderAll(); toast('목록에 추가했어요.');
    setTimeout(() => $(`form[data-submit=board-add] input[name=title]`)?.focus(), 0);
    return;
  }
  if (f.dataset.submit !== 'guestbook') return;
  e.preventDefault();
  const text = f.text.value.trim();
  if (!text) return;
  S.guestbook.push({ id: M.newId('gb'), roomOwnerId: f.dataset.id, authorId: ui.viewer, text, createdAt: new Date().toISOString(), visibility: f.visibility.value, sourceId: 'src_manual' });
  persist(); renderAll(); toast('방명록을 남겼어요 💌');
});

mobileMQ.addEventListener('change', () => { if (ui.view === 'cal') renderCal(); });

// 1분마다 시계·진행 중 일정·오래된 상태를 다시 계산한다(대화상자가 열려 있으면 건너뜀).
setInterval(() => {
  const now = D.seoul();
  if (now.time === ui.lastMinute) return;
  ui.lastMinute = now.time;
  renderHeader();
  if (!$('#dlg').open && !ui.elevating && document.visibilityState === 'visible') renderView();
}, 15000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !$('#dlg').open) renderAll(); });

// ───────────────────────── 다른 기기로 옮기기 ─────────────────────────
// 데이터를 gzip+base64url 로 압축해 주소의 # 뒤(fragment)에 담는다.
// fragment 는 브라우저가 서버로 보내지 않으므로 GitHub 서버에도 남지 않는다.
const UNDO_KEY = 'family-home:undo';
function hasUndo() { try { return !!localStorage.getItem(UNDO_KEY); } catch { return false; } }
const SHARE_KEYS = ['events', 'issues', 'trips', 'tripComments', 'boardItems', 'places', 'recurrenceRules', 'sources', 'activity'];
const b64url = buf => { let s = ''; const b = new Uint8Array(buf); for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64url = str => { const s = atob(str.replace(/-/g, '+').replace(/_/g, '/')); const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; };
async function makeShareLink(base = APP_URL || `${location.origin}${location.pathname}`) {
  const pick = arr => (arr || []).filter(x => x.sourceId !== 'src_demo' && x.visibility !== 'private');
  const payload = { kind: 'family-share', v: 1, at: new Date().toISOString() };
  for (const k of SHARE_KEYS) payload[k] = k === 'places' || k === 'recurrenceRules' || k === 'sources' ? (S[k] || []) : pick(S[k]);
  payload.statuses = S.members.map(m => ({ id: m.id, status: m.status && !m.status.demo && m.status.visibility !== 'private' ? m.status : null }));
  const gz = new Blob([JSON.stringify(payload)]).stream().pipeThrough(new CompressionStream('gzip'));
  return `${base}#import=${b64url(await new Response(gz).arrayBuffer())}`;
}
/**
 * 바로 추가.
 *
 * 홈 화면 바로가기나 아이폰 단축어가 이 주소로 앱을 열면 추가 창이 바로 뜬다.
 *   ?add=issue            할 일·메모 추가 창
 *   ?add=event            일정 추가 창
 *   ?add=issue&t=우유      제목까지 미리 채워서
 *   ?add=issue&t=우유&go=1 창 없이 바로 오늘 할 일로 저장 (위젯용)
 *   ?add=record&t=…&at=… 미분류함에 한 줄 던져넣기 (나중에 정리)
 *
 * 주소는 곧바로 지운다. 새로고침할 때 또 뜨거나, 적은 글귀가 방문 기록에
 * 남지 않게 하기 위해서다. 글귀는 창의 입력칸에만 들어가고 화면에 HTML 로
 * 섞이지 않는다(입력값은 esc 로 감싼다).
 */
function readQuickAdd() {
  const q = new URLSearchParams(location.search);
  const what = q.get('add');
  if (!what) return;
  const t = (q.get('t') || '').slice(0, 60).trim();
  history.replaceState(null, '', location.pathname + location.hash);
  if (locked) { toast('로그인하면 바로 추가할 수 있어요.'); return; }
  // 위젯에서 이미 글을 받아 왔으면 창을 또 띄우지 않고 바로 적는다.
  // 일정은 시각·장소를 정해야 하므로 바로 저장하지 않고 창을 띄운다.
  if (what === 'issue' && q.get('go') === '1' && t) { quickSaveIssue(t); return; }
  if (what === 'record') { quickSaveRecord(t, q.get('at'), q.get('u')); return; }
  // 첫 그리기가 끝난 뒤에 띄워야 창이 가려지지 않는다
  setTimeout(() => {
    if (what === 'event') newEvent(D.today(), ui.viewer, t);
    else if (what === 'issue') issueDialog(null, { date: D.today(), ownerId: ui.viewer, title: t });
  }, 60);
}

/** 미분류함에 한 줄 던져넣는다. 날짜만 챙기고 분류는 묻지 않는다. */
function quickSaveRecord(text, at, url) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(at || '') ? at : D.today();
  const now = new Date().toISOString();
  S.posts.push({
    id: M.newId('po'), memberId: ui.viewer, text: (text || '').slice(0, 140), photo: null,
    at: day, url: /^https?:\/\//i.test(url || '') ? url.slice(0, 400) : '', tripId: null, filed: false,
    createdAt: now, createdBy: ui.viewer, visibility: 'family', sourceId: 'src_manual',
  });
  persist(); renderAll();
  toast('🗃️ 미분류함에 넣었어요. 정리는 나중에.');
}

/**
 * 창 없이 오늘 할 일 하나를 적는다.
 * 아직 가족 서버에 붙기 전이라도 괜찮다 — 연결이 끝나면 밀린 것까지 함께 올라간다.
 */
function quickSaveIssue(title) {
  const now = new Date().toISOString();
  const is = {
    id: M.newId('is'), title, date: D.today(), type: 'prep', ownerId: ui.viewer, priority: 'normal',
    eventId: null, done: false, visibility: 'family', sourceId: 'src_manual',
    createdBy: ui.viewer, createdAt: now, updatedAt: now,
  };
  S.issues.push(is);
  logActivity('issue', is.id, `이슈 '${is.title}' (${D.fmtDate(is.date)})를 추가했어요`);
  persist();
  renderAll();
  toast(`🎒 오늘 챙길 일에 더했어요 · ${title}`);
}

async function readShareLink() {
  const m = location.hash.match(/^#import=([A-Za-z0-9_-]+)$/);
  if (!m) return;
  history.replaceState(null, '', location.pathname + location.search);
  let data;
  try {
    const st = new Blob([unb64url(m[1])]).stream().pipeThrough(new DecompressionStream('gzip'));
    data = JSON.parse(await new Response(st).text());
    if (!data || typeof data !== 'object' || Array.isArray(data) || data.kind !== 'family-share') throw new Error('kind');
    M.clean(data);
    for (const k of SHARE_KEYS) data[k] = M.validItems(data[k]);
    data.statuses = M.validItems(data.statuses);
  } catch { toast('링크에 담긴 데이터를 읽지 못했어요.', 'err'); return; }
  const n = (data.events || []).length, t = (data.trips || []).length, b = (data.boardItems || []).length;
  openDialog({
    title: '다른 기기에서 보낸 가족 데이터', cls: 'dlg-import',
    body: `<p>일정 <b>${n}</b>개 · 이슈 ${(data.issues || []).length}개 · 여행 ${t}개 · 살 것/준비할 것 ${b}개가 들어 있어요.</p>
      <ul class="imp-prev">${(data.events || []).slice(0, 8).map(e => `<li><em>${esc(D.fmtDate(e.startDate))} ${esc(e.startTime || '')}</em> ${esc(e.title)}${e.recurrenceRuleId ? ' 🔁' : ''}</li>`).join('')}</ul>
      <p class="small muted"><b>합치기</b>는 이 기기 데이터를 지우지 않고 없는 항목만 더하고, 같은 항목은 더 최근에 고친 쪽으로 맞춰요.</p>`,
    actions: '<span class="sp"></span><button type="submit" value="save" class="btn-p">합치기</button>',
    onSubmit() {
      let added = 0;
      for (const k of SHARE_KEYS) {
        S[k] ||= [];
        for (const x of data[k] || []) {
          const i = S[k].findIndex(y => y.id === x.id);
          if (i < 0) { S[k].push(x); if (k === 'events') added++; }
          else if ((x.updatedAt || '') > (S[k][i].updatedAt || '')) S[k][i] = x;
        }
      }
      for (const s of data.statuses || []) {
        const mm = member(s.id);
        if (mm && s.status && (!mm.status || (s.status.setAt || '') > (mm.status.setAt || ''))) mm.status = s.status;
      }
      persist(); renderAll(); toast(`가져왔어요 · 새 일정 ${added}개`);
      return true;
    },
  });
}

/* ── 가족 비서가 적어 두는 길 ────────────────────────────────────
 *
 * 비서 화면(js/ask.js)은 초안까지만 만든다. 실제로 적는 일은 여기서 한다 —
 * 사람이 '이대로 등록'을 누른 뒤에만 불린다. 모델에게 쓰기를 맡기지 않는다는
 * 뜻이고, 그래서 비서가 틀려도 달력이 혼자 바뀌는 일은 없다.
 *
 * 저장은 이 기기와 가족 서버(Supabase)에만 한다. 비서가 쓰는 OpenRouter 쪽으로
 * 가족 일정이 올라가는 경로는 없다.
 */

/*
 * 장소 사전 — 이름을 좌표로 (js/geo.js · data/places-geo.json, 14KB).
 *
 * 지금까지 좌표는 구글 지도에서 복사해 붙여야 했다. 공항·역·이름난 곳은 사전에
 * 있으니 이름만 적어도 채워진다. 처음 쓸 때 한 번만 읽는다 — 여행 화면을 열기
 * 전에는 쓸 일이 없다.
 */
let geoReady = false, geoLoading = false;
function ensureGeo() {
  if (geoReady || geoLoading) return geoReady;
  geoLoading = true;
  GEO.loadPlaces().then(() => { geoReady = true; }).finally(() => { geoLoading = false; });
  return false;
}

/*
 * 일정표에서 장소를 적으면 좌표 칸을 대신 채운다.
 *
 * 사람이 이미 적어 둔 좌표는 건드리지 않는다 — 사전보다 사람이 맞다. 사전에
 * 없으면 지금처럼 구글 지도에서 좌표를 복사해 붙이면 된다.
 */
document.addEventListener('input', e => {
  const inp = e.target.closest?.('.tbx [name=place]');
  if (!inp) return;
  const row = inp.closest('.tbx');
  const coord = row?.querySelector('[name=coord]');
  if (!coord || coord.value.trim()) return;
  if (!ensureGeo()) return;                       // 사전이 아직 안 왔으면 다음 글자에
  const hit = GEO.lookup(inp.value);
  if (!hit) return;
  coord.value = TM.fmtLatLng(hit);
  coord.closest('.tbx-f')?.classList.remove('empty');
});

/** 비서에게 빌려주는 것 — 오늘·가족·여행 목록. 일정 본문은 넘기지 않는다. */
function askContext() {
  // 장소 사전을 미리 읽어 둔다 — 비서로 적은 계획도 좌표가 붙어 지도에 바로 선다.
  ensureGeo();
  return {
    today: D.today(),
    viewer: ui.viewer,
    members: S.members.map(m => ({ id: m.id, displayName: m.displayName, roleLabel: m.roleLabel, role: m.role })),
    trips: (S.trips || []).map(t => ({ id: t.id, title: t.title, destination: t.destination, startDate: t.startDate, endDate: t.endDate })),
  };
}

/** 초안 → 실제 기록. 돌려주는 message 는 사람이 읽을 한 줄이다. */
function askCommit(d) {
  if (locked) return { ok: false, error: '로그인이 풀려 있어요. 로그인하면 바로 넣어 드려요.' };
  const title = String(d?.title || '').trim().slice(0, 60);
  if (!title) return { ok: false, error: '무엇을 적을지 알아듣지 못했어요. 고쳐서 등록해 주세요.' };
  const date = /^\d{4}-\d{2}-\d{2}$/.test(d.date || '') ? d.date : null;
  if (!date) return { ok: false, error: '날짜를 알아듣지 못했어요. 고쳐서 등록해 주세요.' };

  const now = new Date().toISOString();
  const time = /^\d{2}:\d{2}$/.test(d.startTime || '') ? d.startTime : null;
  const memo = String(d.memo || '').trim().slice(0, 200);

  // 여행 기간 안이면 그 여행 계획표에 담는다. 사람이 '일본여행 일정 중' 이라고
  // 말한 것을 일반 일정으로 떨어뜨리면, 계획표를 다시 열어 옮겨야 한다.
  const trip = d.tripId ? tripById(d.tripId) : null;
  if (trip && date >= trip.startDate && date <= trip.endDate) {
    trip.plan ||= [];
    /*
     * 비서가 읽어 낸 장소도 함께 담는다.
     *
     * 사전에 있는 이름이면 좌표까지 붙어 동선 지도에 바로 핀이 선다. 사전에
     * 없으면 이름만 남는데, 그때는 일정표에서 좌표를 붙여 넣으면 된다 —
     * 적어 놓고 다시 열어 위치부터 넣게 하는 것보다 낫다.
     */
    const pName = String(d.place || '').trim().slice(0, 40);
    const hit = pName ? GEO.lookup(pName) : null;
    trip.plan.push({
      id: M.newId('tp'), date, time: time || '', title, memo: memo.slice(0, 80),
      place: pName, lat: hit ? hit.lat : null, lng: hit ? hit.lng : null,
    });
    trip.updatedAt = now;
    logActivity('trip', trip.id, `'${trip.title}' 계획표에 '${title}' 을(를) 넣었어요 (${D.fmtDate(date)})`);
    persist(); renderAll();
    return { ok: true, message: `🧳 ${trip.title} 계획표 · ${D.fmtDate(date)}${time ? ' ' + time : ''} · ${title}` };
  }

  if (d.kind === 'todo') {
    const is = {
      id: M.newId('is'), title, date, type: 'prep',
      ownerId: S.members.some(m => m.id === d.ownerId) ? d.ownerId : ui.viewer,
      priority: 'normal', eventId: null, done: false, visibility: 'family', sourceId: 'src_manual',
      createdBy: ui.viewer, createdAt: now, updatedAt: now,
    };
    S.issues.push(is);
    logActivity('issue', is.id, `'${title}' 할 일을 적었어요 (${D.fmtDate(date)})`);
    persist(); renderAll();
    return { ok: true, message: `✅ ${D.fmtDate(date)} · ${title}` };
  }

  const owner = S.members.some(m => m.id === d.ownerId) ? d.ownerId : ui.viewer;
  let placeId = null;
  const placeName = String(d.place || '').trim();
  if (placeName) {
    // 같은 곳이 두 줄로 늘지 않게 별칭까지 보고 찾는다(일정 창과 같은 규칙).
    let p = findPlace(placeName);
    if (!p) { p = { id: M.newId('pl'), name: placeName.slice(0, 40), aka: [] }; S.places.push(p); }
    placeId = p.id;
  }
  const ev = {
    id: M.newId('ev'), title, startDate: date, endDate: date,
    startTime: time,
    endTime: /^\d{2}:\d{2}$/.test(d.endTime || '') && time && d.endTime > time ? d.endTime : null,
    allDay: false, timeUnset: !time,
    placeId, ownerId: owner, attendeeIds: [owner],
    memo, status: 'confirmed', visibility: 'family',
    sourceId: 'src_manual', externalUid: null, recurrenceRuleId: null, exDates: [],
    tripId: trip ? trip.id : null,
    createdBy: ui.viewer, createdAt: now, updatedAt: now,
  };
  S.events.push(ev);
  addHistory(ev, ['비서에게 말해서 추가']);
  logActivity('event', ev.id, `'${title}' 일정을 추가했어요 (${D.fmtDate(date)})`);
  persist(); renderAll();
  return { ok: true, message: `📅 ${D.fmtDate(date)}${time ? ' ' + time : ' (시간 미정)'} · ${title}` };
}

/** 초안을 원래 쓰던 창에 담아 연다. 검사·반복·참석자는 그 창이 맡는다. */
function askOpen(d) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(d?.date || '') ? d.date : D.today();
  if (d?.kind === 'todo') {
    issueDialog(null, { date, ownerId: d.ownerId, title: String(d.title || '').slice(0, 60) });
    return;
  }
  const owner = S.members.some(m => m.id === d?.ownerId) ? d.ownerId : ui.viewer;
  const time = /^\d{2}:\d{2}$/.test(d?.startTime || '') ? d.startTime : '';
  eventDialog({
    title: String(d?.title || '').slice(0, 60), startDate: date, endDate: date,
    startTime: time || '10:00', endTime: time ? (d.endTime || null) : '11:00',
    allDay: false, timeUnset: !time,
    placeId: null, placeName: String(d?.place || '').slice(0, 40),
    ownerId: owner, attendeeIds: [owner], memo: String(d?.memo || '').slice(0, 200),
    status: 'confirmed', sourceId: 'src_manual', recurrenceRuleId: null, exDates: [], visibility: 'family',
  }, null);
}

configureAsk({
  context: askContext,
  commit: askCommit,
  open: askOpen,
  memberName,
  fmtDate: d => D.fmtDate(d),
});

// 시작
persist(); // 첫 실행·이전 데이터 변환(migrate) 결과를 바로 저장
ui.lastMinute = D.seoul().time;
setView('world');
renderHeader();
renderBanner();
if (ui.kid) renderKid();   // 아이 화면을 켜 둔 기기는 처음부터 그 화면으로 연다
readShareLink();
readQuickAdd();
sync.start();
window.addEventListener('hashchange', readShareLink);
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').then(startNotifyLoop).catch(() => {});
} else {
  startNotifyLoop();
}
