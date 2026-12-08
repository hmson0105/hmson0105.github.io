/*
 * 가족 비서 화면 — 물어보기와 적어 두기.
 *
 * 한 칸에 두 가지 말을 받는다.
 *   묻는 말  "이번 주에 뭐 있어?"        → 예시 일정에서 찾아 답한다 (api/ask)
 *   시키는 말 "2/26 10시 치과 추가"       → 일정 초안을 만들어 보여 준다 (js/parse)
 *
 * ■ 읽기와 쓰기가 보는 데이터가 다르다 — 화면에 그대로 적는다
 *   묻는 말: **예시(가상) 일정**만 본다. 가족이 실제로 적은 일정은 서버로
 *            보내지 않는다.
 *   시키는 말: **진짜 가족 일정**에 적힌다. 이걸 흐리게 두면 사람은 예시인 줄
 *            알고 적었다가 진짜 달력이 바뀐 것을 나중에 안다.
 *
 * ■ 모델에게 쓰기를 맡기지 않는다
 * 비서는 초안까지만 만든다. 적히는 것은 사람이 '이대로 등록'을 누른 뒤다.
 * 틀린 초안은 눈에 보이지만, 몰래 적힌 일정은 보이지 않는다.
 *
 * ■ 인라인 이벤트를 쓰지 않는 이유
 * 이 앱의 CSP 는 onclick= 같은 속성을 막는다. 그래서 #askBody 에 위임
 * 리스너를 한 번만 걸고, 다시 그릴 때마다 새로 걸지 않는다.
 */
import { intent, draft as makeDraft, resolve } from './parse.js?v=2';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const SAMPLES = [
  '이번 주에 뭐 있어?',
  '2/26 10시 치과 예약 추가',
  '다음 주 토요일 저녁 가족 외식 넣어 줘',
  '주말에 할 일 있나?',
];

const MAX = 200;

/*
 * 앱이 넣어 주는 연결선.
 *
 * 이 모듈은 app.js 를 가져오지 않는다(서로 가져오면 고리가 생긴다). 대신
 * app.js 가 시작할 때 configureAsk 로 필요한 함수만 건넨다. 그래서 이 파일은
 * 가족 데이터를 직접 들고 있지 않고, 필요할 때 빌려 본다.
 */
let api = null;
export function configureAsk(a) { api = a; }

let st = { q: '', busy: false, answer: '', sources: [], meta: null, error: '', draft: null, saved: '' };
let wired = false;

/*
 * 마지막으로 그린 내용의 지문.
 *
 * app.js 는 분이 바뀔 때마다 renderView() 를 다시 부른다(시계·진행 중 일정을
 * 새로 계산하려고). 이 화면에는 시간에 따라 바뀌는 게 없는데, 그때마다
 * innerHTML 을 새로 쓰면 **사람이 입력하던 글자와 커서가 날아간다.**
 * 질문을 천천히 적는 사람일수록 더 자주 당한다.
 *
 * 그래서 바뀐 게 없으면 손대지 않는다. 입력 중인 글자는 지문에서 뺀다 —
 * 그건 DOM 이 이미 들고 있고, 한 글자마다 다시 그릴 이유가 없다.
 */
let drawn = null;
const sign = () => JSON.stringify([st.busy, st.answer, st.error, st.sources.length, st.draft, st.saved]);

const body = () => document.querySelector('#askBody');

/** 답에 들어 있는 [1] [2] 를 근거 번호로 보이게 한다. */
const marks = s => esc(s).replace(/\[(\d{1,2})\]/g, '<b class="ask-ref">[$1]</b>');

/*
 * 줄바꿈과 - 목록만 살린다.
 *
 * 모델이 보낸 건 사람이 읽을 글이라서 그 이상은 해석하지 않는다. 마크다운을
 * 통째로 그리면 모델이 만든 글자가 태그가 될 자리가 생긴다. esc 를 먼저
 * 거치고 나서 번호만 굵게 바꾸는 순서를 지킨다.
 */
function prose(text) {
  const lines = String(text).split('\n');
  const out = [];
  let list = null;
  const flush = () => { if (list) { out.push('<ul>' + list.join('') + '</ul>'); list = null; } };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    const li = line.match(/^[-*·]\s+(.*)$/);
    if (li) { (list ||= []).push('<li>' + marks(li[1]) + '</li>'); continue; }
    flush();
    out.push('<p>' + marks(line) + '</p>');
  }
  flush();
  return out.join('');
}

/* ── 초안 카드 ─────────────────────────────────────────────────── */

/** 알아서 메운 자리에 붙이는 표. 사람이 어디를 봐야 하는지 알려 준다. */
const guess = on => (on ? ' <span class="ask-guess">확인해 주세요</span>' : '');

function draftCard(d) {
  const when = d.date
    ? esc(api?.fmtDate ? api.fmtDate(d.date) : d.date) + (d.startTime
      ? ` ${esc(d.startTime)}${d.endTime ? '~' + esc(d.endTime) : ''}`
      : ' <span class="muted">시간 미정</span>')
    : '<span class="ask-bad-t">날짜를 못 알아들었어요</span>';

  const rows = [
    ['무엇', esc(d.title) || '<span class="ask-bad-t">내용을 못 알아들었어요</span>'],
    ['언제', when + guess(d.guessedDate) + (d.startTime ? guess(d.guessedTime) : '')],
    d.place ? ['어디', esc(d.place)] : null,
    d.kind === 'event' ? ['누구', esc(api?.memberName ? api.memberName(d.ownerId) : d.ownerId)] : null,
    d.tripTitle ? ['어디에', `🧳 ${esc(d.tripTitle)} 계획표`] : null,
    d.memo ? ['메모', esc(d.memo)] : null,
  ].filter(Boolean);

  const ok = !d.missing.includes('title') && !d.missing.includes('date');

  return `<div class="card ask-out ask-draft">
    <header class="card-h"><h2>${d.kind === 'todo' ? '✅ 할 일' : '📅 일정'} 초안</h2></header>
    <p class="small muted">비서가 적은 초안이에요. <b>누르기 전에는 저장되지 않아요.</b></p>
    <dl class="ask-dl">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
    <p class="ask-warn">여기서 등록하면 <b>예시가 아니라 우리 가족 달력</b>에 들어가요.</p>
    <div class="btn-row">
      <button type="button" class="btn-p" data-ask-act="save" ${ok ? '' : 'disabled'}>이대로 등록</button>
      <button type="button" class="btn-g" data-ask-act="edit">고쳐서 등록</button>
      <button type="button" class="btn-g" data-ask-act="cancel">취소</button>
    </div>
    ${d.source === 'model' ? '<p class="small muted ask-meta">규칙으로 못 풀어서 문장 한 줄만 서버에 보내 쪼갰어요. 가족 명단·일정은 보내지 않았어요.</p>' : ''}
  </div>`;
}

export function renderAsk() {
  const el = body();
  if (!el) return;

  // 이미 그려져 있고 바뀐 게 없으면 그대로 둔다 (위 drawn 설명 참조)
  const sig = sign();
  if (sig === drawn && el.querySelector('#askQ')) return;
  drawn = sig;

  // 다시 그리는 경우에도 보던 자리를 잃지 않게 적어 둔다
  const old = el.querySelector('#askQ');
  const keepFocus = !!old && document.activeElement === old;
  const caret = old ? old.selectionStart : null;

  const chips = SAMPLES.map(s =>
    `<button type="button" class="ask-chip" data-ask-sample="${esc(s)}">${esc(s)}</button>`).join('');

  let result = '';
  if (st.busy) {
    result = `<div class="card ask-out" aria-busy="true">
      <p class="ask-wait"><span class="ask-dots" aria-hidden="true"><i></i><i></i><i></i></span>
        ${st.busy === 'add' ? '적을 내용을 정리하고 있어요…' : '예시 일정에서 찾아보고 있어요…'}</p>
      <p class="small muted">${st.busy === 'add'
        ? '날짜·시간부터 이 기기에서 읽어요. 못 풀면 그때만 서버에 물어요.'
        : '찾기 → 고르기 → 답 만들기. 보통 3~6초 걸려요.'}</p>
    </div>`;
  } else if (st.error) {
    result = `<div class="card ask-out ask-bad" role="alert">
      <p><b>하지 못했어요.</b></p><p>${esc(st.error)}</p>
    </div>`;
  } else if (st.saved) {
    result = `<div class="card ask-out ask-done" role="status">
      <p><b>달력에 넣었어요.</b></p><p>${esc(st.saved)}</p>
    </div>`;
  } else if (st.draft) {
    result = draftCard(st.draft);
  } else if (st.answer) {
    const src = st.sources.map(s =>
      `<li><b class="ask-ref">[${s.n}]</b> <span class="ask-kind">${esc(s.kind)}</span>
        ${esc(s.title)} <small class="muted">· ${esc(s.why)}${
          typeof s.score === 'number' ? ' · 유사도 ' + s.score : ''}</small></li>`).join('');
    const m = st.meta || {};
    result = `<div class="card ask-out">
      <header class="card-h"><h2>답</h2></header>
      <div class="ask-answer">${prose(st.answer)}</div>
      <details class="ask-src">
        <summary>이 답이 본 자료 ${st.sources.length}건${
          m.indexed ? ` <small class="muted">(색인 ${m.indexed}건 중)</small>` : ''}</summary>
        <ul>${src}</ul>
        <p class="small muted">유사도는 질문과 자료를 각각 벡터로 바꿔 잰 값이에요.
          1에 가까울수록 가깝습니다. 날짜를 묻는 질문은 벡터가 아니라 달력으로 범위를 잡아요.</p>
      </details>
      ${m.models ? `<p class="small muted ask-meta">찾기 <code>${esc(m.models.embed)}</code>
        · 답 <code>${esc(m.models.chat)}</code>${m.ms ? ' · ' + (m.ms / 1000).toFixed(1) + '초' : ''}${
        typeof m.cost_usd === 'number' ? ' · $' + m.cost_usd.toFixed(5) : ''}</p>` : ''}
    </div>`;
  }

  el.innerHTML = `
    <div class="card">
      <header class="card-h"><h2>💬 가족 비서</h2></header>

      <p class="ask-note">
        <b>물어보면</b> 예시(가상) 일정에서 찾아 답해요 — 가족이 실제로 적은 일정·메모·사진은
        바깥으로 보내지 않아요.<br>
        <b>시키면</b>(“2/26 10시 치과 추가”) 우리 가족 달력에 넣을 초안을 만들어요.
        <b>확인 단추를 누르기 전에는 저장되지 않아요.</b>
      </p>

      <form class="ask-form" id="askForm">
        <label class="sr" for="askQ">무엇이 궁금한가요, 또는 무엇을 적을까요</label>
        <div class="ifield">
          <input id="askQ" name="q" type="text" maxlength="${MAX}" autocomplete="off"
            placeholder="예) 이번 주에 뭐 있어? · 내일 3시 치과 추가" value="${esc(st.q)}" ${st.busy ? 'disabled' : ''}>
          <button type="submit" class="isend" aria-label="보내기" ${st.busy ? 'disabled' : ''}>
            <span aria-hidden="true">↑</span></button>
        </div>
      </form>

      <p class="ask-samples-h small muted">눌러서 바로 해 보기</p>
      <div class="ask-samples">${chips}</div>
    </div>
    ${result}`;

  const now = el.querySelector('#askQ');
  if (now && keepFocus) {
    now.focus();
    const at = caret ?? now.value.length;
    now.setSelectionRange(at, at);
  }

  if (!wired) {
    wired = true;
    el.addEventListener('submit', e => {
      if (e.target.id !== 'askForm') return;
      e.preventDefault();
      run(new FormData(e.target).get('q'));
    });
    el.addEventListener('click', e => {
      const b = e.target.closest('[data-ask-sample]');
      if (b) { run(b.dataset.askSample); return; }
      const a = e.target.closest('[data-ask-act]');
      if (a) act(a.dataset.askAct);
    });
    // 적는 대로 들고 있는다. 다시 그려야 할 일이 생겨도 글자가 남는다.
    el.addEventListener('input', e => {
      if (e.target.id === 'askQ') st.q = e.target.value;
    });
  }
}

/* ── 초안 단추 ─────────────────────────────────────────────────── */

function act(what) {
  const d = st.draft;
  if (!d) return;
  if (what === 'cancel') { st = { ...st, draft: null, saved: '' }; renderAsk(); return; }
  if (what === 'edit') { api?.open?.(d); st = { ...st, draft: null }; renderAsk(); return; }
  if (what !== 'save') return;

  // 먼저 초안을 치운다. commit 이 renderAll() 을 부르는데, 그때 초안이 남아
  // 있으면 이미 저장된 카드가 한 번 더 깜빡인다.
  st = { ...st, draft: null };
  const r = api?.commit?.(d);
  if (!r || !r.ok) st = { ...st, error: (r && r.error) || '저장하지 못했어요.' };
  else st = { ...st, q: '', saved: r.message || '' };
  renderAsk();
}

/* ── 보내기 ───────────────────────────────────────────────────── */

const clean = raw => String(raw || '').trim().replace(/\s+/g, ' ').slice(0, MAX);

function run(raw) {
  const q = clean(raw);
  if (!q || st.busy) return;
  if (intent(q) === 'add') return add(q);
  return askServer(q);
}

/**
 * 시키는 말.
 *
 * 규칙(js/parse.js)이 먼저다. 날짜와 내용이 다 나오면 거기서 끝 — 네트워크를
 * 쓰지 않으니 빠르고, 돈이 들지 않고, 문장이 이 기기를 떠나지 않는다.
 * 못 푼 자리가 있을 때만 문장 한 줄을 서버로 보낸다.
 */
async function add(q) {
  const ctx = api?.context?.();
  if (!ctx) {
    st = { ...st, q, busy: false, error: '아직 준비가 안 됐어요. 화면을 새로 고쳐 주세요.' };
    renderAsk();
    return;
  }

  const local = makeDraft(q, ctx);
  if (local && !local.missing.length) {
    st = { ...st, q, busy: false, answer: '', sources: [], error: '', saved: '', draft: local };
    renderAsk();
    return;
  }

  st = { ...st, q, busy: 'add', answer: '', sources: [], error: '', saved: '', draft: null };
  renderAsk();

  try {
    const r = await fetch('api/parse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: q, today: ctx.today }),
    });
    if (r.status === 401) {
      st = { ...st, busy: false, error: '현관 비밀번호가 풀렸어요. 화면을 새로 고쳐 다시 넣어 주세요.' };
      renderAsk();
      return;
    }
    let d = {};
    try { d = await r.json(); } catch { /* JSON 이 아니면 아래에서 일반 안내 */ }

    if (!r.ok) {
      // 서버가 못 해도 규칙이 읽어 낸 만큼은 보여 준다. 빈손보다 낫다 —
      // 사람이 '고쳐서 등록'으로 나머지를 채우면 된다.
      if (local) {
        st = { ...st, busy: false, draft: local };
      } else {
        st = { ...st, busy: false, error: d.error || `서버가 ${r.status} 로 답했어요.` };
      }
    } else if (d.action === 'ask') {
      // 모델이 보기에 묻는 말이면 물어보는 쪽으로 넘긴다.
      return askServer(q);
    } else {
      st = { ...st, busy: false, draft: resolve({ ...d, raw: q }, ctx) };
    }
  } catch {
    st = local ? { ...st, busy: false, draft: local }
      : { ...st, busy: false, error: '연결하지 못했어요. 잠시 뒤 다시 해 주세요.' };
  }
  renderAsk();
}

/** 묻는 말 — 예시 일정에서 찾아 답한다. */
async function askServer(q) {
  st = { q, busy: 'ask', answer: '', sources: [], meta: null, error: '', draft: null, saved: '' };
  renderAsk();

  try {
    const r = await fetch('api/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: q }),
    });

    /*
     * 401 은 현관 비밀번호가 풀린 것이다. 미들웨어는 본문 없는 401 만 주므로
     * 여기서 말을 붙여 준다 — 숫자만 보여 주면 사람이 할 일을 모른다.
     */
    if (r.status === 401) {
      st = { ...st, busy: false, error: '현관 비밀번호가 풀렸어요. 화면을 새로 고쳐 다시 넣어 주세요.' };
      renderAsk();
      return;
    }

    let d = {};
    try { d = await r.json(); } catch { /* JSON 이 아니면 아래에서 일반 안내 */ }

    if (!r.ok) {
      st = { ...st, busy: false, error: d.error || `서버가 ${r.status} 로 답했어요.` };
    } else {
      st = {
        ...st, busy: false,
        answer: d.answer || '',
        sources: Array.isArray(d.sources) ? d.sources : [],
        meta: {
          indexed: d.indexed, models: d.models, ms: d.ms,
          cost_usd: d.cost_usd, truncated: d.truncated,
        },
      };
      if (!st.answer) st.error = '답이 비어 있었어요. 다시 물어봐 주세요.';
    }
  } catch {
    st = { ...st, busy: false, error: '연결하지 못했어요. 잠시 뒤 다시 해 주세요.' };
  }
  renderAsk();
}
