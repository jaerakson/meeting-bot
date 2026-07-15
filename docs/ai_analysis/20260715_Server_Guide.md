# Meeting Bot 서버 실행 가이드

이 문서는 `liche-meeting-bot` 서버를 로컬 및 Docker 환경에서 실행하는 방법에 대해 안내합니다.

## 1. 사전 준비 (Environment Setup)

서버를 실행하기 전에 먼저 루트 디렉토리에 `.env` 파일을 구성해야 합니다. `.env.example` 파일을 복사하여 `.env` 파일을 생성하고 필요한 API Key 및 설정값을 입력하세요.

```bash
cp .env.example .env
```

### 주요 환경변수 설정
- `ANTHROPIC_API_KEY`: Claude API Key (필수)
- `GOOGLE_SERVICE_ACCOUNT_JSON`: 구글 서비스 계정 키 (구글 문서 연동 시 필요)
- `GOOGLE_DOC_ID`: 연동할 구글 문서 ID
- `PORT`: 서버 포트 (기본값: `8080`)

---

## 2. 서버 실행 방법

### 방법 A: Docker를 사용하여 실행 (권장)
Docker와 Docker Compose가 설치되어 있다면 다음 명령어로 간편하게 실행할 수 있습니다.

```bash
# 1. 빌드 및 백그라운드 실행
docker compose up -d --build

# 2. 실행 로그 확인
docker compose logs -f

# 3. 서버 중지
docker compose down
```

### 방법 B: 로컬에서 직접 실행 (Node.js 필요)
로컬 PC에 Node.js(v18 이상 권장)가 설치되어 있어야 합니다.

```bash
# 1. 의존성 패키지 설치
npm install

# 2. 서버 실행
npm start
```

서버가 성공적으로 실행되면 **[http://localhost:8080](http://localhost:8080)** 에서 웹 UI에 접속할 수 있습니다.

---

## 3. 서버 동작 흐름 (Architecture Flow)

서버의 전체적인 동작 흐름은 다음과 같습니다.

```mermaid
sequenceDiagram
    autonumber
    actor User as 사용자
    participant Front as Web UI (index.html)
    participant Back as Express Server (server.js)
    participant Claude as Claude API
    participant Google as Google Docs API

    User->>Front: 클로바노트 txt 파일 업로드 (Drag & Drop)
    Front->>Back: POST /api/process (FormData: txt 파일)
    Back->>Claude: 파일 내용 송신 및 정리 요청 (summarizeWithClaude)
    Claude-->>Back: JSON 형식의 회의 요약 데이터 반환
    
    alt Google Docs 연동 성공 시
        Back->>Google: 구글 문서 해당 월 탭에 회의록 삽입 (writeToDoc)
        Google-->>Back: 완료 응답
        Back-->>Front: 성공 응답 (구글 문서 삽입 완료)
        Front->>User: 완료 메시지 표시
    else Google Docs 연동 실패 또는 미설정 시 (Fallback)
        Back->>Back: .docx 파일 빌드 (buildDocx)
        Back-->>Front: .docx 파일 다운로드 데이터 반환 (Base64)
        Front->>User: .docx 파일 자동 다운로드 실행
    end
```
