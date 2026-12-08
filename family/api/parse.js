/*
 * 시키는 말 한 줄 → 달력 항목의 뼈대. 규칙이 막힌 문장만 여기로 온다.
 *
 * POST /api/parse   { text: "다음 주 수요일 저녁에 외식 잡아줘", today: "2026-12-06" }
 *   -> { action, title, date, time, endTime, place, who, trip, memo }
 *
 * ■ 무엇이 모델에 가는가 — 문장 하나와 오늘 날짜뿐이다
 * 가족이 누구인지, 어떤 여행이 있는지, 어떤 일정이 들어 있는지는 보내지 않는다.
 * 그래서 모델이 돌려주는 who·trip 은 **사람이 적은 낱말 그대로**다. 그 낱말이
 * 누구이고 어느 여행인지는 브라우저가 제 목록과 맞춘다(js/parse.js 의 resolve).
 * 가족 명단을 서버에 올리지 않고도 '엄마랑', '일본여행에' 가 동작하는 이유다.
 *
 * ■ 여기서 저장하지 않는다
 * 이 함수는 글자만 쪼갠다. 실제로 적히는 것은 사람이 화면에서 확인 단추를
 * 누른 뒤, 브라우저가 제 저장소와 가족 서버에 쓸 때다. 모델에게 쓰기 권한을
 * 주지 않는다는 뜻이고, 그래서 이 엔드포인트가 뚫려도 일정이 생기지 않는다.
 *
 * ■ 기록하지 않는 것
 * 문장도 결과도 로그에 남기지 않는다. 길이와 걸린 시간만 남긴다.
 *
 * CommonJS 로 쓴 이유는 api/ask.js 머리말 참고.
 */
const CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';
const CHAT_MODEL = process.env.PARSE_MODEL || 'anthropic/claude-haiku-5.5';

const MAX_TEXT = 200;

/*
 * 답 길이 예산.
 *
 * 돌려줄 JSON 은 200토큰이면 넉넉하다. 그런데 이 모델은 답하기 전에 쓰는
 * reasoning 토큰도 같은 예산에서 깎는다. ask.js 에서 700 으로 두었다가 본문이
 * 통째로 빈 채 돌아온 적이 있어, 여기서도 넉넉히 둔다.
 */
const MAX_TOKENS = 1200;

const SYSTEM = [
  '너는 한국어 한 문장을 달력 항목으로 쪼개는 도구다. 설명 없이 JSON 객체 하나만 출력한다.',
  '',
  '{"action","title","date","time","endTime","place","who","trip","memo"}',
  '',
  '- action: "event"(시각이 있는 일정) | "todo"(시각 없이 챙길 일) | "ask"(시키는 말이 아니라 묻는 말)',
  '- title: 무엇을 하는지. 심부름말("추가해 줘", "넣어 줘")과 날짜·시간은 빼고 적는다. 50자 이내.',
  '- date: "YYYY-MM-DD". 모르면 null. 주어진 오늘 날짜를 기준으로 계산한다.',
  '- time, endTime: "HH:mm" 24시간. 모르면 null. "0시"는 "00:00", "저녁 7시"는 "19:00".',
  '- place: 장소를 가리키는 말. 없으면 "".',
  '- who: 사람을 가리키는 말을 **문장에 적힌 그대로**. 없으면 "". 누구인지는 네가 알 수 없다.',
  '- trip: 여행을 가리키는 말을 **문장에 적힌 그대로**. 없으면 "". 어느 여행인지는 네가 알 수 없다.',
  '- memo: 덧붙은 말. 없으면 "".',
  '',
  '지켜야 하는 것:',
  '- 문장에 없는 날짜·시간·장소를 지어내지 않는다. 모르면 null 또는 "" 이다.',
  '- 연도가 없는 날짜는 오늘 이후로 가장 가까운 날로 본다.',
  '- JSON 밖에 아무 글자도 쓰지 않는다. 코드 블록 표시도 쓰지 않는다.',
].join('\n');

const DATE_OK = /^\d{4}-\d{2}-\d{2}$/;

/** 모델이 코드 블록이나 군더더기를 붙여 보내도 JSON 한 덩이를 꺼낸다. */
function readJson(text) {
  const s = String(text || '');
  const i = s.indexOf('{');
  const j = s.lastIndexOf('}');
  if (i < 0 || j <= i) return null;
  try { return JSON.parse(s.slice(i, j + 1)); } catch { return null; }
}

const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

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

  let text = '', today = '';
  try {
    const b = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    text = String(b.text || '').trim().replace(/\s+/g, ' ');
    today = DATE_OK.test(String(b.today || '')) ? b.today : '';
  } catch {
    return res.status(400).json({ error: '보낸 내용을 읽지 못했어요.' });
  }
  if (!text) return res.status(400).json({ error: '무엇을 적을지 알려 주세요.' });
  if (text.length > MAX_TEXT) return res.status(400).json({ error: `문장이 너무 길어요. ${MAX_TEXT}자까지요.` });

  // 오늘 날짜는 브라우저가 보낸 것을 쓴다. 기기와 서버의 날짜가 다르면
  // 사람이 보고 있는 달력 쪽이 맞다. 없으면 서울 기준으로 채운다.
  const base = today || new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15000);
  let data;
  try {
    const r = await fetch(CHAT_URL, {
      method: 'POST', signal: ac.signal,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: CHAT_MODEL,
        max_tokens: MAX_TOKENS,
        temperature: 0,
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: `오늘은 ${base} 입니다.\n\n문장: ${text}` },
        ],
      }),
    });
    const body = await r.text();
    if (!r.ok) return res.status(502).json({ error: `상위 서비스가 ${r.status} 로 답했습니다.` });
    data = JSON.parse(body);
  } catch (e) {
    return res.status(502).json({
      error: e.name === 'AbortError' ? '시간이 너무 걸려 멈췄어요.' : '연결하지 못했어요.',
    });
  } finally { clearTimeout(timer); }

  const out = readJson(data?.choices?.[0]?.message?.content);
  if (!out) return res.status(502).json({ error: '문장을 쪼개지 못했어요. 날짜와 시간을 넣어 다시 적어 주세요.' });

  // 문장도 결과도 남기지 않는다. 숫자만 남긴다.
  console.log(`parse ok · ${text.length}자 · ${Date.now() - t0}ms`);

  const action = ['event', 'todo', 'ask'].includes(out.action) ? out.action : 'event';
  return res.status(200).json({
    action,
    title: str(out.title, 50),
    date: DATE_OK.test(String(out.date || '')) ? out.date : null,
    time: /^\d{1,2}:\d{2}$/.test(String(out.time || '')) ? String(out.time).padStart(5, '0') : null,
    endTime: /^\d{1,2}:\d{2}$/.test(String(out.endTime || '')) ? String(out.endTime).padStart(5, '0') : null,
    place: str(out.place, 40),
    who: str(out.who, 20),
    trip: str(out.trip, 30),
    memo: str(out.memo, 80),
    model: CHAT_MODEL,
    cost_usd: data?.usage?.cost ?? null,
    ms: Date.now() - t0,
  });
};
