# 리체 회의록 자동화 (Docker 버전)

클로바노트 txt 파일을 웹페이지에 올리면 → Claude가 회의록 양식으로 정리 → 구글닥스에 **새 탭**으로 자동 생성됩니다.

```
브라우저 (txt 업로드)
   → Docker 컨테이너 (Node.js/Express)
      → Claude API (녹취록 → 회의록 정리)
         → Google Docs API (새 탭 생성 후 삽입)
         └→ 구글닥스 미설정/실패 시: 워드(.docx) 파일로 자동 다운로드
```

구글닥스 연동은 **선택**입니다. 서비스 계정 설정 없이 Claude API 키만 넣고 실행하면 "워드 파일 모드"로 동작하고, 구글닥스를 연동한 경우에도 입력에 실패하면(권한 오류 등) 같은 양식의 워드 파일을 대신 만들어 다운로드해 줍니다.

**모든 키(Claude API 키, 구글 서비스 계정 키 포함)는 `.env` 파일 하나로만 관리합니다.**

## 회의록 구조

회의마다 구글닥스에 새 탭이 생성되며, 탭 이름은 `26.07.14(화) 리체회의록` 형식입니다. 같은 날짜 탭이 이미 있으면 `_2`, `_3` 일련번호가 붙습니다.

회의록 내용 순서: **회의 개요 → 핵심 요약 → To-Do 리스트 → 상세내용 공유** (A4 2페이지 이내 요약)

## 폴더 구조

```
meeting-bot/
├── docker-compose.yml     # 실행 설정
├── Dockerfile
├── .env.example           # 이걸 복사해서 .env 만들기
├── .gitignore             # .env는 git 제외
├── package.json
├── server.js              # 서버 (Claude 호출 + 구글닥스 쓰기)
└── public/index.html      # 업로드 웹페이지
```

## 설치 (총 20~30분, 최초 1회)

### 1단계. Claude API 키 발급

1. https://console.anthropic.com 가입/로그인
2. **Billing**에서 카드 등록 후 크레딧 충전 ($5면 수개월 사용)
3. **API Keys** → **Create Key** → `sk-ant-...` 키 복사

> **빨리 시작하고 싶으면:** 1단계(Claude API 키)만 하고 2·3단계의 구글 부분은 건너뛰어도 됩니다. 이 경우 회의록이 워드 파일로 다운로드되며, 구글닥스 연동은 나중에 추가할 수 있습니다.

### 2단계. 구글 서비스 계정 만들기 (구글닥스 접근용 — 선택)

서버가 사람 로그인 없이 문서를 수정하려면 "서비스 계정"이라는 로봇 계정이 필요합니다.

1. https://console.cloud.google.com 접속 → 상단에서 **새 프로젝트** 생성 (이름: meeting-bot 등)
2. **API 및 서비스 → 라이브러리** → "Google Docs API" 검색 → **사용 설정**
3. **API 및 서비스 → 사용자 인증 정보** → **사용자 인증 정보 만들기 → 서비스 계정**
   - 이름 입력 → 만들기 → 역할은 건너뛰어도 됨 → 완료
4. 만들어진 서비스 계정 클릭 → **키** 탭 → **키 추가 → 새 키 만들기 → JSON** → 다운로드
5. **가장 중요:** JSON 안의 `client_email` 값(예: `meeting-bot@xxx.iam.gserviceaccount.com`)을 복사한 뒤,
   구글닥스 문서에서 **공유 → 이 이메일 추가 → 편집자** 권한 부여
   (이걸 안 하면 403 권한 오류가 납니다)

### 3단계. .env 설정

```bash
cp .env.example .env
```

`.env`를 열어 다음을 입력합니다:

1. `ANTHROPIC_API_KEY` — 1단계에서 발급한 키
2. `GOOGLE_SERVICE_ACCOUNT_JSON_BASE64` — 2단계에서 다운로드한 JSON 파일을 base64로 변환한 값:

   ```bash
   # 맥/리눅스 (다운로드 폴더에서 실행, 파일명은 실제 이름으로)
   base64 -i service-account.json | tr -d '\n'

   # 윈도우 PowerShell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("service-account.json"))
   ```

   출력된 긴 문자열(`ewogIC...`)을 통째로 복사해 붙여넣으세요.

### 4단계. 실행

Docker Desktop(맥/윈도우 동일)이 설치되어 있어야 합니다. 터미널에서:

```bash
cd meeting-bot
docker compose up -d --build
```

브라우저에서 **http://localhost:8080** 접속 → 끝.

```bash
docker compose logs -f    # 로그 보기
docker compose down       # 중지
docker compose up -d --build   # 코드 수정 후 재시작
```

## 사용법 (매일)

1. 클로바노트에서 녹취록 **txt 내보내기** (화자 이름 포함 옵션 켜기 권장)
2. http://localhost:8080 접속
3. 날짜 확인(기본 오늘) → txt 끌어다 놓기 → **회의록 정리해서 올리기**
4. 30초~1분 후 완료 → 구글닥스에 새 탭으로 회의록 확인

## 팀원들도 쓰게 하려면

localhost는 내 컴퓨터에서만 접속됩니다. 팀 공유 옵션:

| 방법 | 설명 |
|---|---|
| 같은 사무실 네트워크 | `http://내컴퓨터IP:8080` 으로 접속 가능 (맥: 시스템 설정 → 네트워크에서 IP 확인) |
| 클라우드 서버 | 이 폴더를 그대로 서버(예: 라이트세일, EC2, NCP)에 올려 `docker compose up -d` — 이때 `APP_PASSWORD` 필수 설정 |
| Cloudflare Tunnel / tailscale | 서버 없이 내 컴퓨터를 외부에 안전하게 노출 |

## 알아두면 좋은 것

- **탭은 자동 생성:** 회의 건마다 `26.07.14(화) 리체회의록` 형식의 탭이 자동으로 만들어집니다. 같은 날짜가 이미 있으면 `_2`, `_3`이 붙습니다.
- **양식 수정:** `server.js`의 `systemPrompt`(한국어 지시문)를 고치면 정리 방식이 바뀝니다.
- **비용:** 1시간 회의 1건당 약 $0.05~0.15 (Sonnet 기준). `.env`에서 `CLAUDE_MODEL=claude-haiku-4-5-20251001`로 바꾸면 더 저렴합니다.

## 문제 해결

| 증상 | 해결 |
|---|---|
| 시작하자마자 "환경변수 ... 가 없습니다" | `.env` 파일 존재 여부·오타 확인 |
| "서비스 계정 키를 해석하지 못했습니다" | base64 값이 중간에 잘렸거나 줄바꿈 포함 → 변환 명령을 다시 실행해 한 줄 전체를 복사 |
| `403 The caller does not have permission` | 문서에 서비스 계정 이메일(시작 로그에 출력됨)을 편집자로 공유했는지 확인 |
| `401 authentication_error` | ANTHROPIC_API_KEY 오타/만료 |
| Claude 크레딧 오류 | console.anthropic.com에서 충전 |
| "새 탭 생성 후 탭 ID를 가져오지 못했습니다" | Google Docs API 권한 확인, 서비스 계정 키 재확인 |
| 한글 깨짐 | txt가 UTF-8인지 확인 (클로바노트 기본값은 정상) |
