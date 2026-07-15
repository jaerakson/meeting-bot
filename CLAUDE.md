# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 프로젝트 개요

클로바노트 txt 녹취록 → Claude API 정리 → 구글닥스 해당 월 탭 자동 입력 (실패 시 .docx 다운로드 폴백).

**기술 스택:** Node.js (ESM), Express, Anthropic SDK, Google Docs API, docx 라이브러리, Docker

## 실행 / 개발 명령어

```bash
# 빌드 & 실행 (Docker)
docker compose up -d --build

# 로그 확인
docker compose logs -f

# 중지
docker compose down

# Docker 없이 로컬 직접 실행 (node 설치 필요)
npm install
node server.js
```

서버는 http://localhost:8080 에서 동작.

## 코드 구조

파일이 3개뿐인 단순한 프로젝트:

- **`server.js`** — 모든 서버 로직이 여기 있음. 크게 세 파트:
  1. `summarizeWithClaude()` — Claude API 호출, 녹취록 → JSON 구조화 (`{attendees, absentees, background, summary, todos}`)
  2. `writeToDoc()` — Google Docs batchUpdate로 월 탭 맨 위(index 1)에 삽입. 탭은 `TAB_PATTERN`으로 매칭
  3. `buildDocx()` — 구글닥스 미설정/실패 시 .docx 파일 생성 후 base64로 반환
- **`public/index.html`** — 단일 파일 프론트엔드. txt 드래그앤드롭 → `/api/process` POST → 결과 표시 또는 docx 자동 다운로드
- **`.env`** — 모든 키/설정 관리 (`.env.example` 참조)

## 환경변수 (.env)

| 변수 | 필수 | 설명 |
|------|------|------|
| `ANTHROPIC_API_KEY` | 필수 | Claude API 키 |
| `GOOGLE_DOC_ID` | 선택 | 구글닥스 문서 ID |
| `GOOGLE_SERVICE_ACCOUNT_JSON_BASE64` | 선택 | 서비스 계정 JSON을 base64 변환한 값 |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | 선택 | 위 대안: JSON 원문 한 줄 |
| `CLAUDE_MODEL` | 선택 | 기본 `claude-sonnet-5`. 비용 절감 시 `claude-haiku-4-5-20251001` |
| `MONTH_TAB_PATTERN` | 선택 | 기본 `리체 {M}월 내부미팅 회의록` (`{M}`이 월 숫자로 치환) |
| `APP_PASSWORD` | 선택 | 웹 접속 비밀번호 |
| `PORT` | 선택 | 기본 8080 |

## 회의록 형식 수정

`server.js`의 `systemPrompt` 상수를 수정하면 정리 방식이 변경됨. Claude는 반드시 다음 JSON 구조를 반환해야 함:

```json
{
  "attendees": "...",
  "absentees": "...",
  "background": ["문장1", "문장2"],
  "summary": [{"category": "운영", "lines": ["..."]}],
  "todos": [{"section": "운영", "items": ["..."]}]
}
```

## 구글닥스 탭 매칭 로직

매달 새 탭을 수동으로 만들어야 함 (Google Docs API가 탭 생성 미지원). `writeToDoc()`에서 `flattenTabs()`로 모든 하위 탭을 포함해 제목 일치 탭을 찾고, 없으면 첫 번째 탭에 삽입.
