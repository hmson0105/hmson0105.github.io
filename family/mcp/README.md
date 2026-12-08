# 우리집 미니월드 — MCP 서버

AI 에이전트가 가족 캘린더의 **예시(가상) 일정**을 도구로 쓸 수 있게 여는 서버다.
Claude Desktop, Claude Code 처럼 MCP 를 말하는 프로그램이면 무엇이든 붙는다.

---

## 왜 이렇게 만들었나

요즘 나온 에이전트 앱(피클 등) 상당수는 **사람의 아이디와 비밀번호를 받아 대신
로그인한다.** 가상 브라우저를 띄워 사람처럼 클릭하는 방식이라, 한 번 건네면 그
계정으로 할 수 있는 일 전부가 열린다. 네이버가 피클 로그인 연동을 제한하고
카카오톡 연동이 하루 만에 중단된 이유가 그것이다.

MCP 는 반대 방향이다. **줄 것만 골라서 연다.**

| | 계정 위임 방식 | 이 MCP 서버 |
|---|---|---|
| 건네는 것 | 가족 계정 아이디·비밀번호 | 전용 출입증(`AGENT_TOKEN`) |
| 열리는 범위 | 앱 전체 — 실제 일정·사진·메모 | `api` 경로의 읽기 도구 2개 |
| 보이는 데이터 | 실제 가족 데이터 | 예시(가상) 데이터만 |
| 쓰기 | 가능 | 없음 |
| 거두는 법 | 비밀번호 변경(가족 전원 영향) | 출입증만 삭제(가족 영향 없음) |

출입증은 현관 비밀번호와 **다른 값**이다. 미들웨어가 이 출입증으로는 `api` 경로만
지나게 하므로, 정적 파일도 첫 화면도 열리지 않는다(확인됨: 둘 다 401).

---

## 여는 도구

### `ask_family_calendar`

한국어로 물으면 관련 항목을 찾아 요약해 답한다. 답에 `[1] [2]` 근거 번호가
붙고, 어떤 항목을 봤는지 함께 온다.

```
질문: 제주 여행 언제 가?
답  : 제주 여행은 12월 26일(토)부터 28일(월)까지예요. 26일 오전 9시 30분에
      김포공항에서 출발하고 [4], 낮 12시에 렌터카 받고 점심을 먹어요 [6]. …
      — 본 자료 6건 (색인 32건 중)
```

### `list_family_calendar`

오늘부터 정한 일수까지의 일정을 **요약 없이 그대로** 돌려준다. 모델을 거치지
않아 돈이 들지 않고, 같은 입력에 늘 같은 결과가 나온다. 무엇이 빠졌는지까지
직접 확인하고 싶을 때 쓴다 — 요약은 빠진 것을 알려 주지 않는다.

---

## 붙이는 법

### 1. Vercel 에 출입증을 만든다

프로젝트 `hyemi5/family-miniworld` → Settings → Environment Variables:

| 이름 | 값 |
|---|---|
| `AGENT_TOKEN` | 24자 이상의 임의 문자열 |

만드는 법 — 값은 화면에 뜨지 않고 파일에만 들어간다:

```bash
printf '\nAGENT_TOKEN=%s\n' "$(openssl rand -hex 24)" >> ~/.config/hmson/keys.env
```

24자보다 짧으면 서버가 아예 받지 않는다. 사람이 외울 만한 길이면 맞혀질 길이다.

### 2. 에이전트에 서버를 등록한다

Claude Desktop 은 `claude_desktop_config.json`, Claude Code 는 `.mcp.json` 에
아래를 넣는다. `<출입증>` 자리에 1단계에서 만든 값을 넣는다.

```json
{
  "mcpServers": {
    "family-miniworld": {
      "command": "node",
      "args": ["/Users/home/Desktop/my-site/family/mcp/server.mjs"],
      "env": {
        "FAMILY_API_BASE": "https://family-miniworld.vercel.app",
        "FAMILY_AGENT_TOKEN": "<출입증>"
      }
    }
  }
}
```

### 3. 확인한다

에이전트에게 이렇게 물으면 된다.

> 가족 캘린더에서 이번 주에 뭐 있는지 봐 줘

---

## 직접 돌려 볼 때

```bash
FAMILY_API_BASE=http://localhost:8142 FAMILY_AGENT_TOKEN=... node mcp/server.mjs
```

표준 입력으로 JSON-RPC 를 한 줄씩 넣으면 응답이 한 줄씩 나온다.

```
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{}}}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_family_calendar","arguments":{"days":7}}}
```

사람이 읽을 기록은 전부 **stderr** 로 간다. stdout 에는 프로토콜 메시지만 쓴다 —
딴 글자가 한 줄이라도 섞이면 상대가 연결을 끊는다.

---

## 규격

MCP `2025-06-18`. 줄바꿈으로 나뉜 JSON-RPC 2.0, stdio 전송.
구현한 메서드는 `initialize` · `ping` · `tools/list` · `tools/call` 넷이다.
상대가 `2025-03-26` 이나 `2024-11-05` 를 말하면 그대로 맞춰 준다.

의존성이 없다. `npm install` 없이 Node 만으로 돈다 — 이 저장소가 빌드 도구를
쓰지 않는 것과 같은 이유다.

> 더 새 규격 `2026-07-28` 이 나와 있다. `initialize` 핸드셰이크를 없애고 요청마다
> `_meta` 로 버전을 싣는 방식이라 **호환되지 않는 변경**이고, `server/discover` 를
> 새로 구현해야 한다. 지금 쓰는 클라이언트들이 아직 `2025-06-18` 을 말하므로
> 그대로 두었다. 옮길 때는 두 규격을 함께 받는 쪽으로 한다.
