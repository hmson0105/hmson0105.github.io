/*
 * 가족 미니월드 — 집 앞의 공동 현관문.
 *
 * 이 파일은 Vercel 에서 '라우팅 미들웨어'로 돌아간다. 브라우저가 이 사이트의
 * 어떤 주소를 열더라도 정적 파일보다 먼저 여기를 지난다. 그래서 비밀번호를
 * 모르는 사람은 앱 파일을 받지 못한다 — 받은 뒤에 화면만 가리는 방식과 다른
 * 점이고, 이 방식을 고른 이유다.
 *
 * 가족 각자의 로그인(Supabase 이메일·비밀번호)은 그대로 둔다. 이건 그 앞에
 * 세운 공동 현관문이고, 실제 데이터 보호는 여전히 로그인과 RLS 가 맡는다.
 * 현관 비밀번호가 새어 나가도 가족 일정은 보이지 않는다.
 *
 * 필요한 환경변수 — Vercel 프로젝트 설정 → Environment Variables:
 *   GATE_PASSWORD  가족이 함께 쓰는 현관 비밀번호
 *   GATE_SECRET    쿠키 서명용 임의 문자열(32자 이상). 바꾸면 모두 다시 입력한다.
 *
 * 둘 중 하나라도 비어 있으면 문을 걸지 않고 그냥 통과시킨다. 설정을 깜빡한
 * 사이에 가족이 못 들어가는 쪽보다, 잠기지 않은 것을 눈에 보이게 두는 쪽이 낫다.
 */

const COOKIE = 'family_gate';
const DAYS = 30;
const GATE = '/__gate';
const GATE_OUT = '/__gate/out';

const enc = new TextEncoder();

/** 비밀값으로 서명한 짧은 문자열. 쿠키 표와 비밀번호 비교에 함께 쓴다. */
async function hmac(msg, secret) {
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(msg));
  let s = '';
  for (const b of new Uint8Array(sig)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/*
 * 두 문자열을 처음부터 끝까지 다 보고 나서 판정한다.
 *
 * `a === b` 는 다른 글자를 만나면 바로 끝낸다. 그 차이가 수십 마이크로초로
 * 남아서, 첫 글자부터 하나씩 넣어 보며 시간을 재면 비밀번호를 한 글자씩
 * 알아낼 수 있다. 비교하는 값을 둘 다 hmac 으로 바꿔 넣기 때문에 길이도
 * 항상 같고, 길이에서 새는 정보도 없다.
 */
function same(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** 쿠키에 넣는 표: '만료시각.서명'. 서명이 맞지 않으면 손으로 만든 표다. */
async function issue(secret) {
  const exp = Date.now() + DAYS * 86400000;
  return exp + '.' + await hmac(String(exp), secret);
}

async function accepted(token, secret) {
  if (!token) return false;
  const dot = token.indexOf('.');
  if (dot < 1) return false;
  const exp = Number(token.slice(0, dot));
  if (!Number.isFinite(exp) || exp <= Date.now()) return false;
  return same(token, exp + '.' + await hmac(String(exp), secret));
}

function cookieOf(header, name) {
  for (const part of (header || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return '';
}

/*
 * 현관 화면.
 *
 * 스크립트를 한 줄도 쓰지 않는다. 이 사이트의 CSP 가 script-src 'self' 라서
 * 페이지에 박아 넣은 <script> 는 실행되지 않는다. 평범한 <form> 이면 그 제약
 * 안에서 동작하고, 자바스크립트가 꺼진 브라우저에서도 들어올 수 있다.
 */
function door(wrong) {
  const msg = wrong
    ? '<p class="no">비밀번호가 달라요. 다시 넣어 주세요.</p>'
    : '<p class="hint">가족이 함께 쓰는 비밀번호를 넣어 주세요.</p>';
  const html = '<!DOCTYPE html><html lang="ko"><head><meta charset="UTF-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
    + '<title>우리집 미니월드</title>'
    + '<meta name="robots" content="noindex,nofollow,noarchive,nosnippet,noimageindex,noai,noimageai">'
    + '<meta name="referrer" content="no-referrer"><meta name="theme-color" content="#FFE4EE">'
    + '<style>'
    + ':root{color-scheme:light}'
    + '*{box-sizing:border-box}'
    + 'body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;'
    + 'background:linear-gradient(160deg,#FFF4F8,#FFF9F0 55%,#F3F7FF);'
    + "font:17px/1.62 -apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif;color:#3B2F33}"
    + '.card{width:100%;max-width:340px;background:#fff;border:1px solid #F2DCE4;'
    + 'border-radius:26px;padding:34px 28px 30px;text-align:center;'
    + 'box-shadow:0 18px 44px -22px rgba(120,70,90,.34)}'
    + '.ico{font-size:46px;line-height:1;margin:0 0 12px}'
    + 'h1{margin:0 0 6px;font-size:22px;letter-spacing:-.01em}'
    + 'h1 b{color:#E0719B}'
    + '.hint,.no{margin:0 0 20px;font-size:14.5px;line-height:1.56}'
    + '.hint{color:#8A7C82}'
    + '.no{color:#C4396B;font-weight:600}'
    + 'label{display:block;text-align:left;font-size:13px;font-weight:600;'
    + 'color:#8A7C82;margin:0 0 7px}'
    + 'input{width:100%;padding:14px 15px;font-size:17px;font-family:inherit;color:inherit;'
    + 'background:#FFFBFC;border:1.5px solid #F0D7E0;border-radius:14px}'
    + 'input:focus{outline:none;border-color:#E0719B;background:#fff}'
    + 'button{width:100%;margin-top:14px;padding:14px;font-size:17px;font-weight:700;'
    + 'font-family:inherit;color:#fff;background:#E0719B;border:0;border-radius:14px;cursor:pointer}'
    + 'button:hover{background:#D25C8A}'
    + '.foot{margin:18px 0 0;font-size:12.5px;line-height:1.55;color:#AEA2A8}'
    + '</style></head><body><main class="card">'
    + '<p class="ico" aria-hidden="true">\u{1F3E0}</p>'
    + '<h1>우리집 <b>미니월드</b></h1>'
    + msg
    + '<form method="POST" action="' + GATE + '">'
    + '<label for="pw">현관 비밀번호</label>'
    + '<input id="pw" name="pw" type="password" autocomplete="current-password" '
    + 'autofocus required inputmode="text" enterkeyhint="go">'
    + '<button type="submit">들어가기</button></form>'
    + '<p class="foot">가족만 쓰는 공간이에요.<br>'
    + '들어간 뒤에 각자 계정으로 한 번 더 로그인해요.</p>'
    + '</main></body></html>';

  return new Response(html, {
    status: wrong ? 401 : 401,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      // 미들웨어가 직접 만든 응답에는 vercel.json 의 헤더가 붙지 않으므로 여기서 건다.
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; "
        + "form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet, noimageindex, noai, noimageai',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      // 현관 화면은 어디에도 저장하지 않는다. 비밀번호를 넣어 들어간 뒤에도
      // 뒤로 가기에서 이 화면이 되살아나면 사람이 혼란스럽다.
      'Cache-Control': 'no-store, must-revalidate',
    },
  });
}

export default async function middleware(request) {
  const pass = process.env.GATE_PASSWORD;
  const secret = process.env.GATE_SECRET;
  if (!pass || !secret) return;          // 설정 전에는 문을 걸지 않는다

  const url = new URL(request.url);

  /*
   * 나가기 — 현관 표를 거둔다.
   *
   * 쿠키가 HttpOnly 라서 앱의 자바스크립트는 이 표를 지우지 못한다. 준 쪽만
   * 거둘 수 있으므로 자리를 여기에 둔다. 앱이 로그아웃할 때 이 자리를 부르고,
   * 그러면 다음에 들어올 때 현관 비밀번호를 다시 묻는다. 로그아웃이 계정만
   * 끊고 문은 열어 두면, 남들 앞에서 시연할 때 문이 있으나 마나다.
   *
   * 표를 거두는 일에는 잃을 것이 없어서 주소창으로 열어도 받는다. 남이 시켜
   * 봐야 비밀번호를 한 번 더 치게 되는 것이 전부다.
   */
  if (url.pathname === GATE_OUT) {
    return new Response(null, {
      status: 303,
      headers: {
        Location: '/',
        'Set-Cookie': COOKIE + '=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax',
        'Cache-Control': 'no-store',
      },
    });
  }

  // 비밀번호를 받는 자리
  if (url.pathname === GATE) {
    if (request.method !== 'POST') {
      return new Response(null, { status: 303, headers: { Location: '/' } });
    }
    let given = '';
    try {
      given = String((await request.formData()).get('pw') || '');
    } catch { /* 몸통이 비었거나 형식이 다르면 틀린 것으로 본다 */ }

    const ok = same(await hmac(given, secret), await hmac(pass, secret));
    if (!ok) return door(true);

    return new Response(null, {
      status: 303,
      headers: {
        Location: '/',
        'Set-Cookie': COOKIE + '=' + await issue(secret)
          + '; Path=/; Max-Age=' + DAYS * 86400 + '; HttpOnly; Secure; SameSite=Lax',
        'Cache-Control': 'no-store',
      },
    });
  }

  /*
   * 에이전트 출입증.
   *
   * AI 에이전트(MCP 등)는 현관 화면에 비밀번호를 칠 수 없다. 그렇다고 가족
   * 비밀번호를 쥐여 주면, 그 하나로 앱 전체가 열린다 — 사람과 같은 열쇠다.
   *
   * 그래서 따로 둔다. 이 출입증으로 지날 수 있는 것은 api 경로뿐이고, 그 끝에
   * 있는 것은 예시(가상) 데이터뿐이다. 실제 가족 일정은 이 길로 닿지 않는다.
   * 쿠키도 주지 않아서 이 요청 하나로 끝난다. 의심스러우면 Vercel 에서
   * AGENT_TOKEN 만 지우면 되고, 가족은 아무 영향을 받지 않는다.
   *
   * 짧은 값은 받지 않는다. 사람이 외울 만한 길이면 맞혀질 길이다.
   */
  const agent = process.env.AGENT_TOKEN;
  if (agent && agent.length >= 24 && url.pathname.startsWith('/api/')) {
    const given = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
    if (given && same(await hmac(given, secret), await hmac(agent, secret))) return;
  }

  // 표가 있으면 통과시킨다. 아래로 내려가면 평소의 정적 파일이 나간다.
  if (await accepted(cookieOf(request.headers.get('cookie'), COOKIE), secret)) return;

  /*
   * 주소창으로 들어온 요청에만 현관 화면을 보여 준다.
   *
   * 그림이나 CSS 를 달라는 요청에 HTML 을 돌려주면, 서비스 워커가 그 HTML 을
   * 그림 자리에 저장해 버린다. 그러면 나중에 제대로 들어온 가족에게도 깨진
   * 화면이 남는다. 그런 요청에는 빈 401 만 돌려준다.
   */
  const navigating = request.headers.get('sec-fetch-mode') === 'navigate'
    || (request.headers.get('accept') || '').includes('text/html');
  if (!navigating) {
    return new Response(null, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  }
  return door(false);
}
