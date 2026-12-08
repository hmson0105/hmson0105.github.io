# hmson0105.github.io

손혜미(KAIST I&TM 석사과정 / 중소벤처기업진흥공단 리스크준법실)의 연구 포트폴리오.
**순수 정적 HTML — 빌드 도구·프레임워크·패키지 매니저를 쓰지 않는다.**
GitHub Pages 가 파일을 그대로 서빙한다.

---

## 새 컴퓨터에서 시작할 때

저장소를 클론해도 **따라오지 않는 것**이 있다. 아래를 먼저 갖춰야 데이터 수집과
배포가 동작한다.

| 필요한 것 | 위치 | 없으면 |
|---|---|---|
| ECOS / KOSIS API 키 | `~/.config/hmson/keys.env` | 수집 스크립트 전부 실패 |
| GitHub SSH 키 | `~/.ssh/id_ed25519_github` | 푸시 불가 (배포 불가) |
| scikit-learn | `pip3 install scikit-learn` | `crawl_topic.py` 만 실패 |
| 특허 원본 CSV | 저장소 밖 (아래 참조) | patent-atlas 재생성 불가 |

`keys.env` 형식 — 파일 권한은 `chmod 600`:

```
ECOS_API_KEY=...
KOSIS_API_KEY=...
```

수집 스크립트는 이 파일 또는 동명의 환경변수에서 키를 읽는다.
**키를 저장소 안에 두지 않는다.** 공개 저장소라 커밋되는 즉시 노출된다.

---

## 로컬 실행 / 배포

```bash
python3 -m http.server 8139        # http://localhost:8139
```

컴파일도 설치도 없다. 배포는 `main` 에 푸시하면 끝이고, GitHub Pages 반영까지
보통 1~2분 걸린다.

```bash
GIT_SSH_COMMAND="ssh -i ~/.ssh/id_ed25519_github -o IdentitiesOnly=yes" git push origin main
```

`-o IdentitiesOnly=yes` 가 없으면 ssh-agent 가 다른 키를 먼저 제시해
`Permission denied (publickey)` 로 막히는 경우가 있다.

배포 확인은 캐시를 우회해서 본다:

```bash
curl -s "https://hmson0105.github.io/assets/site.css?cb=$RANDOM" | grep "찾을문자열"
```

`assets/site.css` 와 `site.js` 는 `?v=3` 처럼 버전을 달고 참조한다. GitHub Pages
가 에셋에 `max-age=600` 을 주기 때문에, 버전을 올리지 않으면 재방문자가 최대
10분 동안 이전 파일을 그대로 받는다. 두 파일을 고칠 때마다 숫자를 올린다.

---

## 라우팅

각 경로는 자기 `index.html` 을 가진 **실제 디렉터리**다. 직접 URL 입력과 새로고침이
모두 실제 파일로 해석된다. 해시 라우팅·클라이언트 라우터·`404.html` 우회 트릭을
쓰지 않는다 — 빌드 없이 GitHub Pages 에서 안정적인 유일한 방식이다.

| URL | 파일 |
|---|---|
| `/` | `index.html` — 커튼 영상 랜딩, 전체화면, 스크롤 없음 |
| `/about/` | `about/index.html` |
| `/research/` | `research/index.html` |
| `/projects/` | `projects/index.html` |
| `/contact/` | `contact/index.html` |

상세 페이지:

```
papers/japan-ev-battery/          dashboards/sme-crisis-index/
patents/ai-power-health-index/    dashboards/patent-atlas/
                                  dashboards/tactile-sensor-ip/
```

---

## 디자인 시스템

`assets/site.css` 하나가 전 페이지를 관장한다. 페이지별 인라인 `<style>` 은
아래 두 곳에만 있고, 둘 다 의도된 예외다.

**타이포 스케일** — 본문 17px / 행간 1.62 가 기준. 대시보드와 포트폴리오가
같은 값을 쓴다.

| 요소 | 크기 |
|---|---|
| 본문 | 17px / 1.62 |
| 페이지 제목 `.page-title` | 31px |
| 리드문 `.page-lede` | 17.5px |
| 소제목 `h2.sub` | 21px |
| 카드 본문 `.proj-desc`, `.focus-item p` | 16px |
| 라벨 `.eyebrow`, `.block-head` | 12px / letter-spacing .14em |

680px 이하에서 한 단계 낮춘 값으로 분기한다.

**색 토큰** — `--paper #F6F6F4` / `--ink #17191B` / `--ink-2 #5C6166` /
`--ink-3 #8A9095` / `--line #E0E1DE`. 폰트는 IBM Plex Sans (`--serif` 는
`--sans` 를 가리키는 별칭이라 세리프가 실제로 쓰이지는 않는다).

**예외 1 — `/research/`**: youngjun.ch 사양을 그대로 따르도록 요청받은
페이지다. 인라인 `<style>` 에서 본문 14.67px / `.rs-name` 29.33px 등을 직접
지정하며 `site.css` 의 스케일을 덮어쓴다. **여기 폰트 크기를 전역 규칙에
맞춰 고치지 말 것.**

**예외 2 — 대시보드**: 각 대시보드는 독립 문서로 자체 스타일을 갖는다.
`sme-crisis-index` 는 배경 `#FBFBFA`, 본문 `#181A1D` 17px/1.62,
컨테이너 1120px.

**예외 3 — `/family/` (가족 미니월드)**: 아빠·엄마·딸 가족 캘린더 앱. 독립 문서로
`family/family.css` 를 쓰며 사이트 메뉴에 연결하지 않고 `noindex` 를 건다.
**가족 데이터는 방문자 브라우저의 localStorage 에만 저장한다 — 저장소에 가족 정보를
커밋하지 않는다.** 데모 데이터는 가상의 예시다. 방·아바타 그림은 Higgsfield 로 생성해
`family/img/` 에 두고 `family/js/scene.js` 의 `ASSETS` 에 경로를 적는다(없는 그림은
SVG 대체 그림). JS 는 ES 모듈이라 내부 import 에도 `?v=N` 을 달아 함께 올린다.

**`/family/` 작업 규칙**
- 대표 주소는 Vercel `https://family-miniworld.vercel.app/` **하나뿐이다** (Vercel 프로젝트
  `hyemi5/family-miniworld`, Root Directory `family`, `main` 푸시 시 자동 배포).
- **GitHub Pages 는 가족 앱을 더 이상 서빙하지 않는다.** `_config.yml` 의 `exclude` 가
  `family/` 를 배포에서 빼고, 루트의 `family-moved.html` 이 `permalink: /family/` 로 그
  자리에 새 주소 안내 한 장만 남긴다. 이유는 아래 현관문이다 — Pages 는 서버 코드를 돌릴
  수 없어 같은 문을 세울 방법이 없고, 두 곳에서 모두 열리면 문이 있으나 마나다.
  `family/` 안의 파일은 건드리지 않으므로 Vercel 쪽은 영향이 없다.
- **현관문(공동 비밀번호)은 `family/middleware.js` 가 맡는다.** Vercel 라우팅 미들웨어라
  정적 파일보다 **먼저** 돌고, 비밀번호를 모르면 `index.html` 자체가 나가지 않는다.
  브라우저 JS 로 화면만 가리는 방식과 다른 점이고, 그래서 이 방식을 골랐다.
  환경변수 `GATE_PASSWORD`(가족 공동 비밀번호)·`GATE_SECRET`(쿠키 서명용 32자 이상)을
  Vercel 프로젝트 설정에 넣어야 동작한다. 둘 중 하나라도 비면 문을 걸지 않고 통과시킨다
  — 설정을 깜빡한 사이 가족이 못 들어가는 쪽보다 잠기지 않은 걸 보이게 두는 쪽이 낫다.
  현관문은 가족 각자의 Supabase 로그인을 **대체하지 않는다.** 데이터 보호는 여전히
  로그인과 RLS 가 맡고, 현관 비밀번호가 새어도 가족 일정은 보이지 않는다.
  통과 쿠키는 `HttpOnly`·`Secure`·30일이고 비밀번호 자체를 담지 않는다. `GATE_SECRET`
  을 바꾸면 모든 기기가 다시 입력한다.
  **로그아웃은 문도 함께 닫는다.** 앱이 `/__gate/out` 을 불러 표를 거두고 `location.replace('./')`
  로 다시 받아 온다 — 쿠키가 `HttpOnly` 라 브라우저 JS 로는 지울 수 없어 거두는 자리를
  미들웨어에 두었다. 계정만 끊고 문을 열어 두면 다음 사람이 비밀번호 없이 앱 화면까지
  들어오고, 수업 시연처럼 남 앞에서 열어 보일 때 문이 있는지 확인할 방법도 없다.
  동기화 서버 로그아웃이 실패하면(인터넷 끊김) 문은 건드리지 않는다 — 닫으러 갈 수 없다.
  `sw.js` 는 현관문이 돌려준 401 을 저장하지 않는다. 저장하면 들어온 뒤에도 인터넷이
  끊긴 자리에서 현관 화면이 되살아난다.
- 기능 요청·버그는 GitHub Issues(템플릿: 가족 미니월드)에 적는다. 코드 변경은 브랜치에서
  하고 PR 로 올린다. 검토 후 `main` 에 병합하면 GitHub Pages 가 자동으로 다시 배포한다
  (Pages 의 "브랜치에서 배포" 설정 — 별도 Actions 워크플로 없이도 병합 = 배포).
- **가족 비서(RAG)는 예시 데이터만 본다.** 구성은 세 조각이다 —
  `scripts/build-rag-index.mjs`(색인 생성) → `api/_corpus.json`(벡터 74건·512차원) →
  `api/ask.js`(질문 임베딩 → 코사인 유사도 → 답 생성). 화면은 `js/ask.js`.
  색인하는 것은 `js/model.js` 의 `demoState` 가 만드는 **가상 데이터뿐이고**, 생성기가
  `meta.demo` 와 `sourceId` 를 확인해 실제 데이터면 멈춘다. 가족이 실제로 적은 일정은
  브라우저 저장소와 Supabase 에만 있고 이 경로가 조회하지 않는다.
  **날짜는 벡터에 넣지 않는다** — `demoState` 가 오늘 기준으로 날짜를 만들어서 색인이
  하루 만에 낡기 때문이다. 의미만 임베딩하고 날짜는 `offset` 으로 두어 질문 시점에
  실제 날짜로 바꾼다. 그래서 '이번 주' 같은 말은 벡터가 아니라 달력으로 범위를 잡고,
  사람 이름도 따로 찾는다(이름은 꼬리표라 임베딩이 약하다).
  예시 데이터를 고치면 `cd family && node scripts/build-rag-index.mjs` 로 색인을 다시 만든다.
  환경변수 `OPENROUTER_API_KEY` 가 Vercel 에 있어야 하고, 없으면 503 으로 안내만 한다.
  모델은 `openai/text-embedding-3-small`(512차원)과 `anthropic/claude-haiku-5.5`.
  질문 하나에 약 0.7원. `max_tokens` 를 넉넉히(2500) 두는데, 이 모델은 답 전에 쓰는
  reasoning 토큰도 같은 예산에서 깎여서 700 으로 두면 본문이 빈 채로 돌아온다.
- **비서에게 시키는 말은 읽기와 반대다 — 쓰기는 진짜 가족 달력에 들어간다.**
  "2/26 10시 치과 추가" 처럼 적으면 일정 초안을 만든다. 묻는 말은 예시 데이터를
  보지만 시키는 말은 실제 일정을 만들므로, 이 차이를 비서 화면 안내문에 그대로
  적어 둔다. 흐리게 두면 예시인 줄 알고 적었다가 진짜 달력이 바뀐 것을 나중에 안다.
  - **모델에 쓰기를 맡기지 않는다.** 비서는 초안까지만 만들고, 저장은 사람이
    '이대로 등록'을 누른 뒤 `js/app.js` 의 `askCommit()` 이 한다. 틀린 초안은 눈에
    보이지만 몰래 적힌 일정은 보이지 않는다. `api/parse.js` 가 뚫려도 일정은 생기지 않는다.
  - **규칙이 먼저, 모델은 나중.** `js/parse.js` 가 날짜·시간·장소·사람·여행을 이
    기기에서 읽는다. 여기서 풀리면 네트워크를 쓰지 않는다 — 빠르고, 돈이 안 들고,
    문장이 기기를 떠나지 않는다. 못 푼 자리가 있을 때만 `api/parse` 로 보낸다.
    `api/parse` 한 번에 0.4~0.6원($0.00027~$0.00041, 2026. 12. 6. 측정), 2~4초.
  - **못 읽은 날짜를 지어내지 않는다.** '크리스마스 즈음' 같은 말은 모델도 날짜를
    못 박는다. 그때 오늘로 메우면 카드에는 날짜가 보이는데 등록 단추는 꺼져 있어
    무엇이 잘못됐는지 알 수 없다. 못 읽었으면 못 읽었다고 보이고 '고쳐서 등록'으로
    넘긴다. 다만 규칙 쪽은 다르다 — 거기서 날짜가 없다는 건 날짜 말이 아예 없었다는
    뜻이라, 할 일이면 오늘로 둔다.
  - **서버로 보내는 것은 문장 하나와 오늘 날짜뿐이다.** 가족 명단·여행 목록·일정은
    보내지 않는다. 그래서 모델은 `who`·`trip` 을 **사람이 적은 낱말 그대로** 돌려주고,
    그 낱말이 누구이고 어느 여행인지는 브라우저가 제 목록과 맞춘다(`resolve`).
  - 날짜·시간 규칙은 `js/kakao.js` 의 `findDate`·`findTime` 을 **그대로 가져다 쓴다.**
    붙여넣기와 비서가 '내일 3시'를 다르게 읽으면 같은 문장이 화면마다 다른 날짜가 된다.
    장소는 날짜·시간을 걷어낸 글에서 찾는다 — 안 그러면 '저녁 7시 튼튼치과에서' 의
    장소가 '7시 튼튼치과' 가 되어 장소가 한 줄 더 생긴다.
  - 여행 이름이 맞고 날짜가 그 기간 안이면 일반 일정이 아니라 **그 여행 계획표**에
    담는다. '일본여행 일정 중' 이라고 말한 것을 일반 일정으로 떨어뜨리면 사람이
    계획표를 다시 열어 옮겨야 한다. 이때 '2일차' 는 그 여행의 둘째 날이다 — 날짜
    규칙에 맡기면 '2일' 만 보고 이번 달 2일로 읽어서, 1월 31일에 떠나는 여행에
    1월 2일짜리 계획이 생긴다. 기간 밖이면(4박 여행의 '9일차') 날짜를 비워 두고
    사람에게 넘긴다.
- **대화 화면(`talk`)은 짧은 글(`posts`)을 그대로 쓴다.** 새 종류를 만들지 않는다 — 디스코드
  중계(`mirror`/`pull`)가 보는 것이 `posts` 뿐이라, 따로 만들면 그 화면만 디스코드와 끊긴다.
  집 화면의 '짧은 글·사진' 카드와 같은 글을 보되 순서가 반대다(오래된 것이 위, 쓰는 칸이 아래).
  받는 사람을 고르면 그 사람 방에 적히고, 아이 방에 적힌 어른 글은 아이 화면에 쪽지로 크게 뜬다.
  높이를 `100dvh` 에서 빼지 않는다 — 머리말·탭·배너가 있다 없다 하고 배너는 로그인 상태에 따라
  줄 수가 달라져서 뺄 값이 화면마다 다르다. 글은 페이지와 함께 흐르게 두고 쓰는 칸만 `sticky`.
- **글 쓰는 칸은 `.ifield` 하나로 통일한다**(비서·대화). 가는 테두리 캡슐 안 오른쪽 끝에 동그란
  보내기(↑)를 둔다. 비었을 때 흐려지는 것은 `:placeholder-shown` 으로 한다 — 한 글자마다
  자바스크립트로 상태를 갈면 입력 중에 화면이 덜컥거린다.
  떠다니는 단추는 **AI 비서 하나뿐**이고, 비서·대화 화면에서는 숨긴다(`body[data-view=...]`).
  대화 화면에서는 쓰는 칸 안에 같은 단추(`.ibtn`)를 넣었다 — 바닥에 붙은 칸과 떠다니는 단추는
  어떤 숫자를 줘도 화면 높이에 따라 다시 겹친다.
- **여행 동선 지도는 Leaflet + OpenStreetMap 타일**이다(`family/js/tripmap.js`, 라이브러리는
  `js/vendor/leaflet-1.9.4.*`). 타일 주소에는 지도 칸 번호만 들어가고 장소 이름·일정 글은
  나가지 않는다. CSP 의 `img-src` 에 타일 주소 하나만 열어 두었다.
- **장소 사전으로 좌표를 대신 채운다**(`family/js/geo.js` + `data/places-geo.json`, 155곳).
  좌표를 구글 지도에서 복사해 붙이는 일을 줄이려는 것이다. 일정표에서 장소 이름을 적으면
  좌표 칸이 채워지고(사람이 적어 둔 좌표는 덮지 않는다), 비서로 적은 계획도 같은 사전을
  거쳐 지도에 바로 핀이 선다.
  - 사전은 `scripts/build-places.mjs` 가 만든다. 공항·도시는 Natural Earth(퍼블릭 도메인),
    명소는 OpenStreetMap Nominatim(1초에 한 번, **빌드 때만**). 앱에서 지오코딩을 부르지
    않는 이유는 CSP 이기도 하고, 풀면 가족이 적은 장소 이름이 적을 때마다 바깥으로
    나가기 때문이다 — '○○산부인과' 같은 것까지.
  - 받은 좌표는 나라 경계 안에 있는지 점-다각형 검사로 거른다. 이 검사가 '해운대' 가
    남대서양으로, '고베항' 이 시즈오카로 잡힌 것을 잡아냈다. 검사에 쓰는 해안선은
    저장소에 두지 않는다(13MB, `scripts/_geo_src/` 에 받아 두고 gitignore).
  - 사전에 없으면 **억지로 맞추지 않는다.** 비슷한 이름으로 아무 데나 찍어 주는 것보다
    비워 두는 쪽이 낫다 — 틀린 핀은 맞는 핀처럼 보인다. 그때는 구글 지도에서 좌표를
    복사해 붙인다.
- **외부 AI 에이전트는 MCP 로만 붙인다** (`family/mcp/server.mjs`, 설명은 같은 폴더 README).
  계정 아이디·비밀번호를 넘겨 대신 로그인시키는 방식(피클 등 CUA 에이전트)은 쓰지 않는다 —
  그 하나로 앱 전체가 열리고 실제 가족 데이터까지 들어간다. 네이버·카카오가 막은 방식이다.
  MCP 서버는 예시 데이터를 **읽는** 도구 둘(`ask_family_calendar`, `list_family_calendar`)만
  열고 쓰기가 없다. 출입증 `AGENT_TOKEN`(24자 이상)은 현관 비밀번호와 다른 값이고,
  미들웨어가 이 출입증으로는 api 경로만 지나게 한다 — 정적 파일·첫 화면은 401 이다.
  의심스러우면 Vercel 에서 `AGENT_TOKEN` 만 지우면 되고 가족은 영향을 받지 않는다.
  규격은 MCP `2025-06-18`, 의존성 없음. `/api/` 엔드포인트가 둘 이상이므로 날짜 처리는
  `api/_lib.js` 에 모은다(양쪽이 어긋나면 같은 일정이 다른 날짜로 나온다).
  `api/` 안에서 `_` 로 시작하는 파일은 Vercel 이 엔드포인트로 만들지 않는다 — 그래서
  `_corpus.json`, `_lib.js` 는 주소가 생기지 않는다.
- **실제 가족 데이터(일정·장소·사진·이메일·초대 코드)를 코드·예시·이슈·커밋에 넣지 않는다.**
  예시 데이터(`demoState`, `js/model.js`)는 가상의 내용만 쓴다. 기능을 눈으로 확인할 만큼은
  두되(일정 22건·여행 2건·반복 4종·지난 날과 두 달 뒤), 어느 한 줄도 실제 기록이 아니다.
  예시 여행 계획에는 `place` 와 함께 `lat`·`lng` 를 적어 둔다 — 장소 사전이 늦게 읽히므로,
  사전이 오기 전에도 지도가 보이게 하려는 것이다. 좌표는 손으로 쓰지 말고
  `data/places-geo.json` 의 값을 그대로 옮긴다. 예시를 고치면 색인을 다시 만든다
  (`node scripts/build-rag-index.mjs`). 고정이 필요한 실제 일정은 앱에서 📌 고정
  표시를 하고, 데이터는 브라우저 저장소 또는 가족 동기화 서버(Supabase, RLS)에만 둔다.
- **로그인이 풀린 화면에서 만진 것은 예시 자리에 따로 저장한다.** 받아 둔 가족 기록은
  `family-home:v1` 에 그대로 두고, 게스트가 바꾼 예시 상태는 `family-home:guest` 에 담는다
  (`js/store.js` 의 `loadGuest`·`saveGuest`·`clearGuest`). 한 자리를 같이 쓰면 예시가 진짜
  기록을 덮고, 반대로 아무 데도 저장하지 않으면 로그아웃 화면에서 상태·지내는 곳을 바꿔도
  적용되지 않는다 — `persist()` 가 돌려주는 false 를 부르는 쪽들이 '저장 실패'로 읽어 방금
  바꾼 것을 되돌려 놓기 때문이다. 예시 일정은 오늘을 기준으로 만들어지므로 만든 날을 함께
  적어 두고, 날이 바뀌면 이어 쓰지 않고 새로 만든다. 다시 로그인하면 `unlock()` 이 이 자리를
  비운다.
- **캐릭터 동작은 일정이 먼저다.** 일정 시간 중에는 '지금 하는 일'을 골라도 캐릭터가 그대로다
  (`avatarState` 가 `liveInstance` 를 먼저 본다). 그 사실을 상태 대화상자와 저장 알림에 적어
  둔다 — 적지 않으면 저장이 안 된 것으로 보인다.
- 브라우저 코드에는 공개용 키(Supabase publishable/anon)만 둔다. service_role 등 비밀 키 금지.
  접근 제한은 `family/supabase/schema.sql` 의 RLS(가족 구성원만)로 한다.
- **알림에서 본인을 빼는 기준은 계정이 아니라 사람(member)이다.** 아이는 제 계정이 없어
  어른 계정으로 로그인된 컴퓨터에서 아이 화면으로 글을 쓴다. 그래서 그 글의 `updated_by` 는
  어른 계정이고, 계정으로 빼면 정작 알려야 할 그 어른의 휴대폰까지 조용해진다. 글에 적힌
  `createdBy`(쓴 사람)로 뺀다 — 푸시는 `supabase/functions/send-push/index.ts` 의
  `sendItem`·`sendRecent`, 앱 안 알림은 `js/sync.js` 의 realtime 구독. 둘이 어긋나면
  같은 글이 푸시로는 오고 화면에서는 조용하다. `createdBy` 가 없는 옛 기록만 계정으로 뺀다.
  푸시 함수를 고치면 Vault 를 읽는 모양을 그대로 둔 채 배포한다(환경변수판으로 덮으면 함수가 죽는다).
- **보안 규칙(2026-11-13 강화)**: ① 외부 CDN·외부 폰트를 쓰지 않는다(라이브러리는 `family/js/vendor/`,
  글꼴은 `family/fonts/`). ② CSP(`family/index.html` meta + `family/vercel.json`)가 인라인 스크립트·
  `onclick=` 속성·외부 전송을 막으므로 이벤트는 JS 에서 건다. ③ 기기 밖에서 온 데이터(가져오기 링크·
  `.ics`·동기화 서버·저장소)는 `M.clean()` 을 거치고, 사람이 쓴 글은 화면에 넣을 때 `esc()` 한다.
  새 자유 입력 필드를 만들면 `model.js` 의 `FREE_TEXT` 에 키를 추가한다. ④ 초대 코드는 관리자만
  만들고 1회용·24시간. DB 변경은 `family/supabase/` 에 SQL 로 남긴다.

---

## 데이터 파이프라인

### sme-crisis-index (중소기업 조기경보)

실제 API 수집 결과로만 구성한다. 하드코딩 금지 — 과거에 하드코딩된 값이
실제 수치와 어긋난 적이 있다(2023.12 연체율 0.48 vs 실제 0.60).

실행 순서가 있다. `build_index.py` 는 `collect_ecos.py` 의 산출물을 읽는다.

```bash
cd dashboards/sme-crisis-index
python3 analysis/collect_ecos.py    # ECOS 22종 + KOSIS 2종 → analysis/ecos_result.json
python3 analysis/build_index.py     # 상관분석·종합지수      → data/ecos.json
python3 analysis/collect_region.py  # 시도별 산업·신용       → data/region.json
python3 analysis/build_map.py       # 시도 경계 SVG          → data/kmap.json
python3 analysis/crawl_topic.py     # 뉴스 크롤링 + LDA      → analysis/topic_result.json
```

주의할 점:

- **ECOS 2차원 통계표는 item1 만 지정하면 안 된다.** 은행 종류가 섞여 같은
  월이 여러 번 나온다. item2 까지 지정하고, 중복 시점이 나오면 중단하는
  검사가 `collect_ecos.py` 에 들어 있다.
- **KOSIS 는 4만 셀 제한**이 있다. `DT_1K52F01` 은 거부되어 사업체구분
  차원이 없는 `DT_1K52F08` 로 바꿨다.
- **중소기업 전용 연체율은 전국 단위 표에 없다.** 지역별 표
  `141Y005/R4AB12` 에만 있어서 지도 섹션에서만 쓴다.
- `build_index.py` 는 수준(level)이 아니라 **전년동월대비**로 상관을 잰다.
  둘 다 시간에 따라 흐른다는 이유만으로 상관이 높게 나오는 허위상관을 피하기
  위해서다. 시차는 0~6개월.
- `build_map.py` 는 7.5MB GeoJSON 을 처음 한 번 내려받아
  `analysis/_kmap_src.json` 에 캐시한다(gitignore 됨). 새 컴퓨터에서는
  자동으로 다시 받는다.
- 지도 라벨은 무게중심이 아니라 **자기 폴리곤 안 + 남의 폴리곤 밖**인 지점을
  격자 탐색으로 찾는다. 경기도처럼 서울을 감싸는 도넛 모양에서 중심이 구멍에
  떨어지는 문제 때문이다.

### patent-atlas

`analysis/patent_atlas.py`, `patent_topics.py` 는 **저장소 밖 절대경로**의
CSV 를 읽는다:

```
/Users/home/Desktop/카이스트/2025.하반기/이노베이션 경영/4.특허분석/1.데이터/(최종) patent_raw.csv
```

약 42MB, cp949 인코딩. 다른 컴퓨터에는 없으므로 스크립트가 바로 실패한다.
산출물 `data/patent_atlas.json`, `data/patent_topics.json` 은 커밋되어 있어
**페이지 자체는 정상 동작한다.** 재생성이 필요할 때만 원본을 옮기고 스크립트
상단의 `SRC` 를 고치면 된다.

특허 데이터를 API 로 다시 수집하려는 시도는 이미 한 번 막혔다 — KIPRIS,
WisDomain, WIPS ON 모두 이 사용자가 쓸 수 있는 셀프서비스 API 를 제공하지
않는다. 다시 검토하지 않아도 된다.

---

## 저장소에 넣지 않는 것

`.gitignore` 로 막아둔 것들이다.

- `*.csv` — 수집 원본
- `keys.env`, `.env` — 자격증명
- `참고논문/` — 논문 PDF (재배포 문제)
- `dashboards/*/analysis/_kmap_src.json` — 지도 원본 캐시
- `dashboards/*/analysis/raw/` — 수집 중간 산출물

`KIET/`, `_workspace/` 는 추적한 적 없는 로컬 작업 폴더다.

**저장소에는 있지만 공개 사이트에 올리지 않는 것**은 `_config.yml` 의 `exclude` 가
막는다. `family/`(위 참조), `CLAUDE.md`, `README.md`, `KIET/`. 이 문서는 한동안
`https://hmson0105.github.io/CLAUDE.md` 로 그대로 공개돼 있었다 — Jekyll 이 front
matter 없는 파일을 원문 그대로 복사하기 때문이다. 저장소에 두는 것과 사이트에
올리는 것은 별개라서, 새 문서·작업 메모를 루트에 추가할 때 `exclude` 도 함께 본다.

---

## 작업 관례

**커밋 메시지는 한국어 한 줄 요약**으로 쓴다. 무엇을 왜 바꿨는지가 드러나게
— "문체를 공공기관 보고서체로 전환", "지도에 지역명·위기지수 표기, 여백 제거".

**문체**: 사용자는 공공기관 종사자다. 한글 산출물은 `~했다/봤다` 같은 구어체
대신 객관 서술체를 쓴다. 영문 페이지도 1인칭 서술(`I examine…`)이 아니라
측정된 전문 서술(`The subject of analysis is…`)로 맞춰져 있다.

**검증**: 화면 변경은 브라우저에서 계산된 값으로 확인한다. 스크린샷이 빈
화면으로 나오는 경우가 잦으므로(브라우저 패널이 숨겨져 있을 때)
`getComputedStyle`, `scrollWidth`, `Chart.getChart` 같은 값을 직접 읽는 편이
확실하다. 데스크톱 1280px 과 모바일 375px 양쪽에서 가로 오버플로를 본다.

---

## 알려진 함정

- **`<figure>` 기본 마진** — 브라우저가 `margin: 16px 40px` 을 적용한다.
  그리드 안에서 칸 밖으로 40px 밀려나므로 `margin: 0` 을 명시해야 한다.
- **그리드 자식의 `min-width: auto`** — 모바일에서 그리드가 뷰포트를 뚫고
  나간다. `.chart-grid > *` 등에 `min-width: 0` 이 필요하다.
- **`const` TDZ** — 선언 전에 참조하면 그 시점부터 스크립트 전체가 죽는다.
  차트가 통째로 사라진 적이 있다.
- `assets/kitty.png`, `kitty.svg` 는 리디자인 때 참조가 모두 제거되어
  파일만 남아 있다. README 의 파비콘 설명은 오래된 내용이다.
