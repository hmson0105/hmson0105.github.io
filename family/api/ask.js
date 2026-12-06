/*
 * 가족 비서 — 물어보면 예시 일정에서 찾아 답한다 (RAG).
 *
 * POST /api/ask   { question: "이번 주에 뭐 있어?" }
 *   -> { answer, sources: [...], retrieved, usage }
 *
 * ■ 세 단계로 돈다
 *   1) 질문을 벡터로 바꾼다            (OpenRouter 임베딩)
 *   2) 색인에서 가까운 글을 고른다      (코사인 유사도 + 날짜 범위)
 *   3) 고른 글만 모델에 주고 답을 받는다 (OpenRouter 챗)
 * 모델이 보는 것은 3단계에서 고른 글뿐이다. 색인 전체를 주지 않는다.
 *
 * ■ 무엇이 모델에 가는가
 * api/_corpus.json 의 **예시(가상) 데이터**뿐이다. 가족이 실제로 적은 일정·
 * 메모·사진은 이 함수가 읽을 길이 없다 — 그건 브라우저 저장소와 Supabase 에만
 * 있고, 여기서는 아예 조회하지 않는다.
 *
 * ■ 기록하지 않는 것
 * 질문 내용과 답을 로그에 남기지 않는다. 길이와 걸린 시간만 남긴다.
 *
 * ■ 키
 * OPENROUTER_API_KEY 는 서버 환경변수에서만 읽는다. 브라우저로 나가지 않는다.
 */
/*
 * CommonJS 로 쓴 이유.
 *
 * family/ 에는 package.json 이 없다. 그래서 Vercel 은 api/*.js 를 CommonJS 로
 * 읽고, import/export 를 쓰면 문법 오류가 된다. package.json 을 새로 넣거나
 * .mjs 로 바꾸는 길도 있지만, 둘 다 이 정적 프로젝트의 빌드 설정을 건드린다.
 * require 는 Vercel 번들러가 가장 오래, 가장 확실하게 추적하는 경로다.
 * 제출 기한이 걸린 기능이라 불확실성이 없는 쪽을 골랐다.
 */
const corpus = require('./_corpus.json');

const EMBED_URL = 'https://openrouter.ai/api/v1/embeddings';
const CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';
const CHAT_MODEL = process.env.ASK_MODEL || 'anthropic/claude-haiku-5.5';

const TOP_K = 6;             // 유사도로 고르는 개수
const MAX_DOCS = 10;         // 날짜 범위로 더한 것까지 합친 상한
const MAX_Q = 200;           // 질문 길이 상한

/*
 * 답 길이 예산.
 *
 * 이 모델은 답하기 전에 '생각(reasoning)'을 하고, 그 토큰도 이 예산에서
 * 같이 깎인다. 700 으로 두었더니 생각이 161토큰을 쓰고 본문이 통째로 비어
 * 돌아온 적이 있다. 한국어는 글자당 토큰도 많이 먹으니 넉넉히 둔다.
 * 다 쓰더라도 한 번에 1원이 안 된다.
 */
const MAX_TOKENS = 2500;

// 날짜 다루는 일은 api/_lib.js 에 모아 두었다. items.js 와 같은 규칙을 쓰려고 그렇다.
const { seoulToday, addDays, label, dateWindow, describe } = require('./_lib.js');

/*
 * 색인에 나오는 사람 이름. 색인에서 직접 뽑아 두어 구성원이 바뀌어도 따라간다.
 *
 * '아빠는 지금 뭐 해?' 가 벡터만으로는 엄마의 상태를 먼저 물어 왔다. 이름은
 * 의미가 아니라 꼬리표라서 임베딩이 약하다. 날짜를 달력으로 푼 것과 같은
 * 이유로, 이름은 이름으로 푼다.
 */
const PEOPLE = [...new Set(corpus.docs.flatMap(d => d.who || []))]
  .filter(n => n && n !== '가족 전체');

// ── 검색 ────────────────────────────────────────────────────────────
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

function retrieve(qvec, question, today) {
  // 색인은 길이 1로 맞춰 두었다. 질문 벡터만 맞추면 내적이 곧 코사인 유사도다.
  const n = Math.hypot(...qvec) || 1;
  const q = qvec.map(x => x / n);

  const scored = corpus.docs.map((d, i) => ({ i, d, score: dot(q, d.vec) }));
  scored.sort((a, b) => b.score - a.score);

  const picked = new Map();
  for (const s of scored.slice(0, TOP_K)) picked.set(s.i, { ...s, why: '의미가 가까움' });

  const win = dateWindow(question, today);
  if (win) {
    for (const s of scored) {
      if (picked.size >= MAX_DOCS) break;
      if (picked.has(s.i) || !s.d.when) continue;
      const date = addDays(today, s.d.when.offset);
      if (date >= win.from && date <= win.to) picked.set(s.i, { ...s, why: '날짜가 범위 안' });
    }
  }

  const named = PEOPLE.filter(p => question.includes(p));
  if (named.length) {
    for (const s of scored) {
      if (picked.size >= MAX_DOCS) break;
      if (picked.has(s.i)) continue;
      if ((s.d.who || []).some(w => named.includes(w))) picked.set(s.i, { ...s, why: '물어본 사람' });
    }
  }

  return [...picked.values()].sort((a, b) => b.score - a.score);
}

/** 모델에게 줄 글. describe 가 offset 을 실제 날짜로 바꾼다. */
const render = (hits, today) => hits.map((h, i) => describe(h.d, today, i + 1)).join('\n\n');

const SYSTEM = [
  '너는 어느 가족의 캘린더 앱에 있는 비서다. 아래 "찾은 자료"만 보고 답한다.',
  '',
  '지켜야 하는 것:',
  '- 자료에 없는 것은 "그건 적혀 있지 않아요"라고 말한다. 추측해서 채우지 않는다.',
  '- 자료에 없으면 없다고만 말하고 끝낸다. 묻지 않은 다른 일정을 대신 알려 주지 않는다.',
  '- 날짜와 시간은 자료에 적힌 그대로 쓴다. 직접 계산하거나 바꾸지 않는다.',
  '- 쓴 자료는 문장 끝에 [1] [2] 처럼 번호로 밝힌다.',
  '- 세 문장에서 다섯 문장으로 짧게. 목록이 자연스러우면 목록으로.',
  '- 한국어로, 가족에게 말하듯 편하게. 과장하거나 꾸미지 않는다.',
  '- 의료·법률·금전 판단은 하지 않는다. 적힌 사실만 전한다.',
].join('\n');

async function or_(url, key, body, timeoutMs) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      method: 'POST', signal: ac.signal,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    if (!r.ok) return { error: `상위 서비스가 ${r.status} 로 답했습니다`, detail: text.slice(0, 300) };
    try { return { data: JSON.parse(text) }; }
    catch { return { error: '답을 읽지 못했습니다' }; }
  } catch (e) {
    return { error: e.name === 'AbortError' ? '시간이 너무 걸려 멈췄습니다' : '연결하지 못했습니다' };
  } finally { clearTimeout(t); }
}

module.exports = async function handler(req, res) {
  const t0 = Date.now();
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'POST 로 보내 주세요.' });
  }

  const key = process.env.OPENROUTER_API_KEY;
  if (!key) {
    return res.status(503).json({ error: '아직 설정이 끝나지 않았어요. (서버에 OPENROUTER_API_KEY 가 없습니다)' });
  }

  let question = '';
  try {
    const b = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    question = String(b.question || '').trim().replace(/\s+/g, ' ');
  } catch {
    return res.status(400).json({ error: '보낸 내용을 읽지 못했어요.' });
  }
  if (!question) return res.status(400).json({ error: '무엇을 물어볼지 적어 주세요.' });
  if (question.length > MAX_Q) return res.status(400).json({ error: `질문이 너무 길어요. ${MAX_Q}자까지요.` });

  const today = seoulToday();

  // 1단계 — 질문을 벡터로
  const emb = await or_(EMBED_URL, key, {
    model: corpus.embed_model, input: question, dimensions: corpus.dims,
  }, 8000);
  if (emb.error) return res.status(502).json({ error: '질문을 이해하지 못했어요. ' + emb.error });
  const qvec = emb.data?.data?.[0]?.embedding;
  if (!Array.isArray(qvec) || qvec.length !== corpus.dims) {
    return res.status(502).json({ error: '질문을 이해하지 못했어요.' });
  }

  // 2단계 — 색인에서 고르기
  const hits = retrieve(qvec, question, today);
  if (!hits.length) {
    return res.status(200).json({ answer: '찾을 만한 게 없었어요.', sources: [], retrieved: 0 });
  }

  // 3단계 — 고른 것만 주고 답 받기
  const chat = await or_(CHAT_URL, key, {
    model: CHAT_MODEL,
    max_tokens: MAX_TOKENS,
    temperature: 0.2,
    messages: [
      { role: 'system', content: SYSTEM },
      {
        role: 'user',
        content: `오늘은 ${label(today, today).replace(' 오늘', '')} 입니다.\n\n`
          + `찾은 자료 (${hits.length}건):\n\n${render(hits, today)}\n\n`
          + `질문: ${question}`,
      },
    ],
  }, 20000);
  if (chat.error) return res.status(502).json({ error: '답을 만들지 못했어요. ' + chat.error });

  const choice = chat.data?.choices?.[0];
  const answer = choice?.message?.content?.trim();

  /*
   * 길이에서 끊겼는지 먼저 본다.
   *
   * 생각이 예산을 다 쓰면 본문이 빈 채로 돌아온다. 그때 '답이 비어 있다'고만
   * 하면 사람은 고장으로 읽는다. 끊긴 것과 빈 것은 다른 일이라 다르게 말한다.
   */
  const cut = choice?.finish_reason === 'length';
  if (!answer) {
    return res.status(502).json({
      error: cut
        ? '답이 길어져서 끝까지 만들지 못했어요. 조금 더 좁혀서 물어봐 주세요.'
        : '답이 비어 있었어요. 다시 물어봐 주세요.',
    });
  }

  // 질문도 답도 로그에 남기지 않는다. 숫자만 남긴다.
  console.log(`ask ok · 질문 ${question.length}자 · 자료 ${hits.length}건 · ${Date.now() - t0}ms${cut ? ' · 끊김' : ''}`);

  return res.status(200).json({
    // 끊긴 답을 그대로 보여 주면 사람이 끝까지 읽은 줄 안다. 그래서 적어 준다.
    answer: cut ? answer + '\n\n(답이 길어서 여기서 끊겼어요. 더 좁혀서 물어봐 주세요.)' : answer,
    truncated: cut,
    sources: hits.map((h, i) => ({
      n: i + 1, kind: h.d.kind, title: h.d.title,
      score: +h.score.toFixed(3), why: h.why,
    })),
    retrieved: hits.length,
    indexed: corpus.docs.length,
    models: { embed: corpus.embed_model, chat: CHAT_MODEL },
    cost_usd: chat.data?.usage?.cost ?? null,
    ms: Date.now() - t0,
  });
};
