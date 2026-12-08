/*
 * family/ 를 Vercel 과 같은 순서로 돌리는 확인용 서버.
 *
 *   node family/scripts/devserver.mjs   →  http://localhost:8142
 *
 *   요청 → middleware.js(현관문) → api/<이름>.js → 정적 파일
 *
 * 배포 전에 현관문과 비서를 한 화면에서 같이 보려고 만들었다. `python3 -m http.server`
 * 로는 미들웨어도 서버 함수도 돌지 않아서, 올려 보기 전에는 확인할 방법이 없다.
 * 배포에는 쓰지 않는다 — .vercelignore 가 scripts/ 를 빼고 올린다.
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, normalize, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// 이 파일이 family/scripts/ 안에 있으므로 한 단계 위가 앱 뿌리다.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8142;
const require_ = createRequire(import.meta.url);

// 키는 저장소 밖 ~/.config/hmson/keys.env 에만 둔다. 확인용 서버라 여기서 읽어 넣는다.
try {
  const { readFileSync } = await import('node:fs');
  const txt = readFileSync(process.env.HOME + '/.config/hmson/keys.env', 'utf8');
  for (const line of txt.split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
} catch {}

const middleware = (await import('file://' + join(ROOT, 'middleware.js'))).default;
const askHandler = require_(join(ROOT, 'api/ask.js'));

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};

const readBody = req => new Promise(res => {
  let b = ''; req.on('data', c => { b += c; }); req.on('end', () => res(b));
});

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost:' + PORT);
  const raw = await (['POST', 'PUT', 'PATCH'].includes(req.method) ? readBody(req) : Promise.resolve(''));

  // 1) 미들웨어 — Vercel 과 같은 모양의 Request 를 만들어 넘긴다
  const wreq = new Request(url.toString(), {
    method: req.method,
    headers: Object.fromEntries(Object.entries(req.headers).filter(([, v]) => typeof v === 'string')),
    body: raw || undefined,
  });
  const gate = await middleware(wreq);
  if (gate instanceof Response) {
    const h = {};
    gate.headers.forEach((v, k) => { h[k] = v; });
    res.writeHead(gate.status, h);
    res.end(Buffer.from(await gate.arrayBuffer()));
    return;
  }

  // 2) 서버 함수 — Vercel 처럼 /api/<이름> 을 api/<이름>.js 로 보낸다
  const fn = url.pathname.match(/^\/api\/([a-z][a-z0-9-]*)$/);
  if (fn) {
    let handler;
    try { handler = require_(join(ROOT, 'api', fn[1] + '.js')); }
    catch { res.writeHead(404); res.end(JSON.stringify({ error: '그런 함수가 없습니다: ' + fn[1] })); return; }
    const shim = {
      setHeader(k, v) { res.setHeader(k, v); return this; },
      status(c) { this._c = c; return this; },
      json(o) { res.writeHead(this._c || 200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(o)); return this; },
    };
    try { await handler({ method: req.method, url: req.url, body: raw }, shim); }
    catch (e) { res.writeHead(500); res.end(JSON.stringify({ error: String(e) })); }
    return;
  }

  // 3) 정적 파일
  let p = normalize(decodeURIComponent(url.pathname));
  if (p.includes('..')) { res.writeHead(400); res.end('no'); return; }
  let file = join(ROOT, p);
  try {
    if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
  } catch { res.writeHead(404); res.end('없음: ' + p); return; }
  try {
    const buf = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(buf);
  } catch { res.writeHead(404); res.end('없음: ' + p); }
}).listen(PORT, () => {
  console.log('http://localhost:' + PORT);
  console.log('현관 비밀번호:', process.env.GATE_PASSWORD ? '설정됨' : '없음(문 열림)');
});
