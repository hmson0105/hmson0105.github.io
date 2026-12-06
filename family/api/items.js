/*
 * 예시 일정을 날짜 순으로 그대로 돌려준다.
 *
 *   GET /api/items?days=7
 *   -> { today, from, to, count, items: [...] }
 *
 * ■ ask.js 와 다른 점
 * 여기엔 모델이 없다. 색인을 날짜로 걸러 정렬해서 줄 뿐이라 돈이 들지 않고,
 * 같은 질문에 늘 같은 답이 나온다. 에이전트가 스스로 읽고 판단하고 싶을 때는
 * 요약된 답보다 이쪽이 낫다 — 요약은 무엇이 빠졌는지 알 수 없다.
 *
 * ■ 무엇을 돌려주는가
 * api/_corpus.json 의 **예시(가상) 데이터뿐이다.** 가족이 실제로 적은 일정은
 * 이 경로가 조회하지 않는다.
 */
const corpus = require('./_corpus.json');
const { seoulToday, addDays, label, describe } = require('./_lib.js');

const MAX_DAYS = 60;

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'GET 또는 POST 로 보내 주세요.' });
  }

  // 질의문자열과 JSON 몸통 양쪽을 받는다. 에이전트마다 보내는 방식이 다르다.
  let days = 7;
  try {
    const url = new URL(req.url || '/', 'http://x');
    const fromQuery = url.searchParams.get('days');
    const fromBody = req.method === 'POST'
      ? (typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {})).days
      : null;
    const raw = fromBody ?? fromQuery;
    if (raw != null && raw !== '') {
      const n = Number(raw);
      if (!Number.isFinite(n)) return res.status(400).json({ error: 'days 는 숫자여야 해요.' });
      days = Math.min(MAX_DAYS, Math.max(0, Math.floor(n)));
    }
  } catch {
    return res.status(400).json({ error: '보낸 내용을 읽지 못했어요.' });
  }

  const today = seoulToday();
  const to = addDays(today, days);

  const dated = corpus.docs
    .filter(d => d.when && typeof d.when.offset === 'number')
    .map(d => ({ d, date: addDays(today, d.when.offset) }))
    .filter(x => x.date >= today && x.date <= to)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1
      : String(a.d.when.time || '').localeCompare(String(b.d.when.time || ''))));

  return res.status(200).json({
    today,
    from: today,
    to,
    days,
    count: dated.length,
    indexed: corpus.docs.length,
    source: corpus.source,
    note: '예시(가상) 데이터입니다. 실제 가족 일정이 아닙니다.',
    items: dated.map(x => ({
      date: x.date,
      when: label(x.date, today),
      time: x.d.when.time || null,
      kind: x.d.kind,
      title: x.d.title,
      who: x.d.who,
      place: x.d.place || null,
      memo: x.d.memo || null,
      text: describe(x.d, today),
    })),
  });
};
