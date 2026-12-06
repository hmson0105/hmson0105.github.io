#!/usr/bin/env node
/*
 * 우리집 미니월드 — MCP 서버.
 *
 * AI 에이전트가 가족 앱의 **예시(가상) 일정**을 도구로 쓸 수 있게 연다.
 * Claude Desktop, Claude Code 처럼 MCP 를 말하는 프로그램이면 무엇이든 붙는다.
 *
 * ■ 왜 이 방식인가
 * 요즘 나온 에이전트 앱(피클 등) 상당수는 사람의 아이디와 비밀번호를 받아
 * 대신 로그인하는 방식이다. 그러면 그 하나로 앱 전체가 열리고, 실제 가족
 * 일정·사진까지 남의 손에 들어간다. 네이버·카카오가 그 방식을 막은 이유다.
 *
 * MCP 는 반대 방향이다. **줄 것만 골라서 연다.** 여기 열린 것은 예시 데이터를
 * 읽는 도구 두 개뿐이고, 쓰기는 없다. 출입증(AGENT_TOKEN)은 가족 비밀번호와
 * 다른 값이라 언제든 그것만 버릴 수 있다.
 *
 * ■ 전송 방식
 * 표준 입출력으로 주고받는 JSON-RPC 2.0, 한 줄에 한 메시지(MCP stdio).
 * **stdout 에는 프로토콜 메시지만 쓴다.** 사람이 읽을 기록은 전부 stderr 로
 * 보낸다 — stdout 에 딴 글자가 섞이면 상대가 연결을 끊는다.
 *
 * ■ 쓰는 법
 *   FAMILY_API_BASE=https://family-miniworld.vercel.app \
 *   FAMILY_AGENT_TOKEN=... \
 *   node family/mcp/server.mjs
 * 붙이는 설정은 같은 폴더의 README.md 참조.
 */
import { createInterface } from 'node:readline';

const NAME = 'family-miniworld';
const VERSION = '1.0.0';

// 우리가 아는 규격. 상대가 이 중 하나를 말하면 그대로 맞춰 준다.
const KNOWN = ['2025-06-18', '2025-03-26', '2024-11-05'];
const PREFERRED = '2025-06-18';

const BASE = (process.env.FAMILY_API_BASE || 'https://family-miniworld.vercel.app')
  .replace(/\/+$/, '');
const TOKEN = process.env.FAMILY_AGENT_TOKEN || '';

const log = (...a) => process.stderr.write('[family-mcp] ' + a.join(' ') + '\n');
const send = msg => process.stdout.write(JSON.stringify(msg) + '\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

/** 도구가 실행은 됐는데 잘 안 된 경우. 프로토콜 오류와 구분해서 돌려준다. */
const toolText = (id, text, isError = false) =>
  reply(id, { content: [{ type: 'text', text }], isError });

// ── 앱에 물어보기 ───────────────────────────────────────────────────
async function callApi(path, { method = 'GET', body = null } = {}) {
  const headers = {};
  if (TOKEN) headers.Authorization = 'Bearer ' + TOKEN;
  if (body) headers['Content-Type'] = 'application/json';

  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 30000);
  try {
    const r = await fetch(BASE + path, {
      method, headers, signal: ac.signal,
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();

    /*
     * 401 은 출입증 문제다. 현관 미들웨어가 본문 없는 401 만 주므로 여기서
     * 말을 붙여 준다 — 에이전트에게 숫자만 주면 같은 요청을 계속 되풀이한다.
     */
    if (r.status === 401) {
      return { error: '출입증이 거절됐어요. FAMILY_AGENT_TOKEN 이 Vercel 의 AGENT_TOKEN 과 같은지 확인해 주세요.' };
    }
    let data = null;
    try { data = JSON.parse(text); } catch { /* 아래에서 처리 */ }
    if (!r.ok) return { error: (data && data.error) || `앱이 ${r.status} 로 답했어요.` };
    if (!data) return { error: '앱의 답을 읽지 못했어요.' };
    return { data };
  } catch (e) {
    return { error: e.name === 'AbortError' ? '시간이 너무 걸려 멈췄어요.' : '앱에 닿지 못했어요: ' + BASE };
  } finally { clearTimeout(t); }
}

// ── 도구 ────────────────────────────────────────────────────────────
const TOOLS = [
  {
    name: 'ask_family_calendar',
    title: '가족 일정에 물어보기',
    description:
      '가족 캘린더(예시·가상 데이터)에 한국어로 물어보면, 관련 항목을 찾아 요약해 답한다. '
      + '답에는 [1] [2] 처럼 근거 번호가 붙고, 어떤 항목을 봤는지 함께 돌려준다. '
      + '"이번 주에 뭐 있어?", "제주 여행에 뭐 챙겨야 해?" 처럼 묻는다. '
      + '주의: 실제 가족의 일정이 아니라 시연용 가상 데이터다.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '한국어 질문. 200자까지.' },
      },
      required: ['question'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_family_calendar',
    title: '가족 일정 그대로 보기',
    description:
      '오늘부터 정한 일수까지의 가족 일정·할 일을 날짜 순으로 요약 없이 그대로 돌려준다. '
      + '모델을 거치지 않아 같은 입력에 늘 같은 결과가 나온다. '
      + '무엇이 빠졌는지까지 직접 확인하고 싶을 때 ask_family_calendar 대신 쓴다. '
      + '주의: 실제 가족의 일정이 아니라 시연용 가상 데이터다.',
    inputSchema: {
      type: 'object',
      properties: {
        days: {
          type: 'integer', minimum: 0, maximum: 60, default: 7,
          description: '오늘부터 며칠까지 볼지. 기본 7일, 최대 60일.',
        },
      },
      additionalProperties: false,
    },
  },
];

async function runTool(name, args) {
  if (name === 'ask_family_calendar') {
    const q = String(args?.question ?? '').trim();
    if (!q) return { text: '질문을 적어 주세요.', isError: true };

    const { data, error } = await callApi('/api/ask', { method: 'POST', body: { question: q } });
    if (error) return { text: error, isError: true };

    const src = (data.sources || [])
      .map(s => `  [${s.n}] ${s.kind}: ${s.title}` + (s.why ? ` (${s.why})` : ''))
      .join('\n');
    return {
      text: [
        data.answer,
        '',
        `— 본 자료 ${data.retrieved ?? 0}건 (색인 ${data.indexed ?? '?'}건 중)`,
        src,
        '',
        '※ 시연용 가상 데이터입니다. 실제 가족 일정이 아닙니다.',
      ].filter(x => x !== undefined).join('\n'),
    };
  }

  if (name === 'list_family_calendar') {
    const days = args?.days ?? 7;
    const { data, error } = await callApi(`/api/items?days=${encodeURIComponent(days)}`);
    if (error) return { text: error, isError: true };

    if (!data.count) {
      return { text: `${data.from} 부터 ${data.to} 까지 적힌 일정이 없어요.\n\n※ 시연용 가상 데이터입니다.` };
    }
    return {
      text: [
        `오늘 ${data.today} 기준, 앞으로 ${data.days}일 동안 ${data.count}건.`,
        '',
        data.items.map(i => i.text).join('\n\n'),
        '',
        '※ 시연용 가상 데이터입니다. 실제 가족 일정이 아닙니다.',
      ].join('\n'),
    };
  }

  return null;   // 모르는 도구 — 부른 쪽에서 프로토콜 오류로 돌려준다
}

// ── 메시지 처리 ─────────────────────────────────────────────────────
async function handle(msg) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;

  // id 가 없으면 알림이다. 답하지 않는다(notifications/initialized 포함).
  if (!isRequest) return;

  if (method === 'initialize') {
    const want = params?.protocolVersion;
    const version = KNOWN.includes(want) ? want : PREFERRED;
    log(`연결됨 · 상대 규격 ${want || '없음'} → ${version} · 대상 ${BASE}`);
    if (!TOKEN) log('경고: FAMILY_AGENT_TOKEN 이 비어 있습니다. 현관문이 걸려 있으면 거절됩니다.');
    return reply(id, {
      protocolVersion: version,
      capabilities: { tools: {} },        // listChanged 는 알리지 않으므로 선언하지 않는다
      serverInfo: { name: NAME, title: '우리집 미니월드', version: VERSION },
      instructions:
        '가족 캘린더의 예시(가상) 일정을 읽는 도구입니다. 실제 가족 데이터는 들어 있지 않고, '
        + '쓰기 기능도 없습니다. 날짜를 직접 계산하지 말고 도구가 돌려준 날짜를 그대로 쓰세요.',
    });
  }

  if (method === 'ping') return reply(id, {});

  if (method === 'tools/list') return reply(id, { tools: TOOLS });

  if (method === 'tools/call') {
    const name = params?.name;
    if (!TOOLS.some(t => t.name === name)) {
      return fail(id, -32602, `Unknown tool: ${name}`);
    }
    try {
      const out = await runTool(name, params?.arguments || {});
      if (!out) return fail(id, -32602, `Unknown tool: ${name}`);
      return toolText(id, out.text, !!out.isError);
    } catch (e) {
      log('도구 실행 중 오류:', String(e));
      return toolText(id, '도구를 실행하지 못했어요: ' + String(e && e.message || e), true);
    }
  }

  return fail(id, -32601, `Method not found: ${method}`);
}

const rl = createInterface({ input: process.stdin });
rl.on('line', async line => {
  const s = line.trim();
  if (!s) return;
  let msg;
  try { msg = JSON.parse(s); } catch {
    // id 를 모르니 JSON-RPC 규칙대로 null 로 답한다
    return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  }
  try { await handle(msg); } catch (e) { log('처리 중 오류:', String(e)); }
});

// 상대가 stdin 을 닫으면 끝낸다 — MCP 가 정한 종료 방식이다.
rl.on('close', () => process.exit(0));

log(`준비됨 · ${NAME} ${VERSION} · 대상 ${BASE}`);
