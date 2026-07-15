/**********************************************************************
 * 리체 회의록 자동화 서버 (Docker)
 * 클로바노트 txt 업로드 → Claude 정리 → 구글닥스 기존 문서에 새 탭 생성
 *
 * 필요한 환경변수(.env):
 *   ANTHROPIC_API_KEY                   Claude API 키
 *   GOOGLE_DOC_ID                       기존 구글닥스 문서 ID (탭 추가 방식)
 *   GOOGLE_SERVICE_ACCOUNT_JSON_BASE64  서비스 계정 키 JSON을 base64로 인코딩한 값 (권장)
 *   GOOGLE_SERVICE_ACCOUNT_JSON         또는 JSON 원문을 한 줄로 붙여넣기 (둘 중 하나만)
 *   CLAUDE_MODEL                        (선택) 기본 claude-sonnet-5
 *   APP_PASSWORD                        (선택) 설정하면 웹페이지에서 비밀번호 요구
 *   PORT                                (선택) 기본 8080
 **********************************************************************/
import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { google } from 'googleapis';
import { Document, Packer, Paragraph, TextRun, HeadingLevel, BorderStyle } from 'docx';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8080;
const MODEL = process.env.CLAUDE_MODEL || 'claude-sonnet-5';

if (!process.env.ANTHROPIC_API_KEY) {
  console.error('[설정 오류] 환경변수 ANTHROPIC_API_KEY 가 없습니다. .env 파일을 확인하세요.');
  process.exit(1);
}

/* ── 구글 서비스 계정 키를 .env에서 읽기 (선택 — 없으면 워드 파일 모드로 동작) ── */
function loadGoogleCredentials() {
  const b64 = process.env.GOOGLE_SERVICE_ACCOUNT_JSON_BASE64;
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;

  let jsonStr;
  if (b64 && b64.trim()) {
    jsonStr = Buffer.from(b64.trim(), 'base64').toString('utf-8');
  } else if (raw && raw.trim()) {
    jsonStr = raw.trim();
  } else {
    return null;
  }

  let creds;
  try {
    creds = JSON.parse(jsonStr);
  } catch {
    console.error('[설정 오류] 서비스 계정 키를 해석하지 못했습니다. base64 인코딩이 잘못됐거나 JSON이 한 줄이 아닙니다. (.env.example 참고)');
    return null;
  }
  if (!creds.client_email || !creds.private_key) {
    console.error('[설정 오류] 서비스 계정 키에 client_email/private_key가 없습니다. 올바른 키 파일인지 확인하세요.');
    return null;
  }
  console.log(`[구글 인증] 서비스 계정: ${creds.client_email}`);
  console.log('※ 이 이메일이 구글닥스 문서에 "편집자"로 공유되어 있어야 합니다.');
  return creds;
}

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const googleCreds = loadGoogleCredentials();
const GOOGLE_DOC_ID = process.env.GOOGLE_DOC_ID;
const GOOGLE_ENABLED = Boolean(googleCreds && GOOGLE_DOC_ID);
let docs = null;
if (GOOGLE_ENABLED) {
  const auth = new google.auth.GoogleAuth({
    credentials: googleCreds,
    scopes: ['https://www.googleapis.com/auth/documents'],
  });
  docs = google.docs({ version: 'v1', auth });
  console.log(`[구글닥스] 문서 ID: ${GOOGLE_DOC_ID}`);
} else {
  console.warn('[안내] 구글닥스 설정이 없어 "워드 파일 모드"로 동작합니다. (회의록이 .docx 파일로 다운로드됨)');
}

const app = express();
app.use(express.json({ limit: '20mb' }));
app.use(express.static(path.join(__dirname, 'public')));

/* ── 선택적 비밀번호 보호 ── */
app.use('/api', (req, res, next) => {
  if (process.env.APP_PASSWORD && req.get('x-app-password') !== process.env.APP_PASSWORD) {
    return res.status(401).json({ error: '비밀번호가 올바르지 않습니다.' });
  }
  next();
});

app.get('/api/config', (_req, res) => {
  res.json({
    needPassword: Boolean(process.env.APP_PASSWORD),
    googleEnabled: GOOGLE_ENABLED,
  });
});

/* ── 메인 API: 녹취록 처리 (SSE 스트리밍) ── */
app.post('/api/process', async (req, res) => {
  const { text, date } = req.body;
  if (!text || text.trim().length < 30) {
    return res.status(400).json({ error: '녹취록 내용이 너무 짧습니다. txt 파일을 확인해 주세요.' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const sendEvent = (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const meetingDate = date ? new Date(`${date}T09:00:00+09:00`) : new Date();
  console.log(`[처리 시작] ${meetingDate.toISOString().slice(0, 10)}, 녹취록 ${text.length}자`);

  try {
    const data = await summarizeWithClaude(text, meetingDate, (token) => {
      sendEvent('token', { text: token });
    });

    const docx = await buildDocx(data, meetingDate);

    if (GOOGLE_ENABLED) {
      try {
        sendEvent('status', { text: '구글닥스에 새 탭을 생성하는 중…' });
        const url = await writeToDoc(data, meetingDate);
        console.log(`[완료: docx + 구글닥스] ${data.title}`);
        sendEvent('done', { ok: true, mode: 'both', title: data.title, url, ...docx });
      } catch (e) {
        console.error('[구글닥스 실패 → docx만 제공]', e.message);
        sendEvent('done', {
          ok: true, mode: 'docx', title: data.title, ...docx,
          warning: '구글닥스 입력에 실패해서 워드 파일만 제공합니다.\n(원인: ' + (e.message || '알 수 없음').slice(0, 200) + ')',
        });
      }
    } else {
      console.log(`[완료: 워드 파일] ${data.title}`);
      sendEvent('done', { ok: true, mode: 'docx', title: data.title, ...docx });
    }
  } catch (e) {
    console.error('[오류]', e);
    sendEvent('error', { message: e.message || String(e) });
  }

  res.end();
});

app.listen(PORT, () => console.log(`리체 회의록 자동화 서버 실행 중: http://localhost:${PORT}`));

/* ═══════════════ 1) Claude API 스트리밍으로 회의록 정리 ═══════════════ */
async function summarizeWithClaude(transcript, date, onToken = () => {}) {
  const dateStr = formatKoreanDate(date);

  const systemPrompt = `당신은 회의 녹취록을 회사 표준 회의록으로 정리하는 전문 서기입니다.
녹취록을 읽고 반드시 아래 JSON 형식으로만 응답하세요. JSON 외의 텍스트나 마크다운 코드블록 기호(\`\`\`)를 붙이지 마세요.

{
  "attendees": "참석자 이름을 쉼표로 나열 (녹취록에서 화자 이름 파악, 불명확하면 \\"녹취록에서 확인 필요\\")",
  "absentees": "미참석자 (파악 불가 시 \\"없음\\")",
  "background": ["소집 배경/주요 안건 요약 문장 2~3개"],
  "summary": [
    {"category": "운영", "lines": ["핵심 내용 요약 문장 (카테고리당 최대 3줄)"]},
    {"category": "개발", "lines": ["..."]},
    {"category": "일정", "lines": ["..."]}
  ],
  "todos": [
    {"section": "운영", "items": ["할 일 항목. 담당자가 있으면 끝에 (이름 님) 표기 (섹션당 최대 5개)"]},
    {"section": "개발", "items": ["..."]}
  ],
  "details": ["공유 필요한 상세 내용, 결정 근거, 참고 사항 등 (최대 5개 항목, 항목당 2줄 이내)"]
}

규칙:
- 전체 내용이 A4 2페이지를 넘지 않도록 핵심 위주로 간결하게 작성
- summary의 category는 운영/개발/일정/기타 중 실제 논의된 것만 포함
- 결정사항과 수치(금액, 날짜, 기한)는 빠뜨리지 말 것
- 잡담·인사말은 제외하고 업무 내용만 정리
- 모든 문장은 한국어 개조식(-함, -필요, -예정)으로 간결하게
- details에는 요약에 포함되지 않았지만 팀 공유가 필요한 구체적 내용이나 맥락을 기재`;

  let fullText = '';
  const stream = anthropic.messages.stream({
    model: MODEL,
    max_tokens: 4096,
    system: systemPrompt,
    messages: [{
      role: 'user',
      content: `회의 일자: ${dateStr}\n\n아래는 회의 녹취록 전문입니다.\n\n<녹취록>\n${transcript}\n</녹취록>`,
    }],
  });

  for await (const event of stream) {
    if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
      fullText += event.delta.text;
      onToken(event.delta.text);
    }
  }

  let raw = fullText.trim()
    .replace(/^```json?\s*/i, '')
    .replace(/```\s*$/, '');

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`Claude 응답을 해석하지 못했습니다. 다시 시도해 주세요.\n응답 일부: ${raw.slice(0, 200)}`);
  }

  data.title = formatTabName(date);
  data.dateStr = dateStr;
  return data;
}

/* ═══════════════ 2) 구글닥스 기존 문서에 새 탭 추가 후 내용 입력 ═══════════════ */
async function writeToDoc(s, date) {
  const documentId = GOOGLE_DOC_ID;

  // 기존 탭 목록 조회 (중복 이름 확인용)
  const docInfo = await docs.documents.get({ documentId });
  const existingTabs = flattenTabs(docInfo.data.tabs || []).map(t => t.tabProperties?.title || '');
  const existingNames = new Set(existingTabs);

  // 중복 시 일련번호 부여: "26.07.14(화) 리체회의록" → "_2", "_3" ...
  const baseName = s.title;
  let tabName = baseName;
  if (existingNames.has(tabName)) {
    for (let i = 2; i < 100; i++) {
      const candidate = `${baseName}_${i}`;
      if (!existingNames.has(candidate)) {
        tabName = candidate;
        break;
      }
    }
  }

  // 새 탭 생성
  const addTabRes = await docs.documents.batchUpdate({
    documentId,
    requestBody: {
      requests: [{
        addDocumentTab: {
          tabProperties: { title: tabName },
        },
      }],
    },
  });

  // 새 탭의 ID 가져오기
  const newTabProps = addTabRes.data.replies?.[0]?.addDocumentTab?.tabProperties;
  if (!newTabProps?.tabId) {
    throw new Error('새 탭 생성 후 탭 ID를 가져오지 못했습니다.');
  }
  const tabId = newTabProps.tabId;
  console.log(`[구글닥스] 새 탭 생성: "${tabName}" (tabId: ${tabId})`);

  // ── 회의록을 문단(segment) 목록으로 구성 ──
  // fontSize: pt 단위, fontColor: hex (# 없이), boldLen: 앞쪽 N글자만 bold
  const segs = [];
  const add = (text, opt = {}) => segs.push({ text, ...opt });

  add(tabName, { fontSize: 20, fontColor: '1F3864', allBold: true, borderBottomThick: true });

  add('회의 개요', { fontSize: 16, fontColor: '1F3864', allBold: true, spaceBefore: true });
  add(`회의 일자: ${s.dateStr}`, { fontSize: 12, bullet: true, boldLen: '회의 일자:'.length });
  add(`회의 참석자: ${s.attendees || '녹취록에서 확인 필요'}`, { fontSize: 12, bullet: true, boldLen: '회의 참석자:'.length });
  add(`미참석자: ${s.absentees || '없음'}`, { fontSize: 12, bullet: true, boldLen: '미참석자:'.length });
  add('소집 배경:', { fontSize: 12, bullet: true, boldLen: '소집 배경:'.length });
  for (const line of s.background || []) add(`- ${line}`, { fontSize: 12, indent: true });

  add('핵심 요약', { fontSize: 16, fontColor: '1F3864', allBold: true, spaceBefore: true });
  for (const sec of s.summary || []) {
    const lines = sec.lines || [];
    add(`[${sec.category}] ${lines[0] || ''}`, { fontSize: 12, boldLen: sec.category.length + 2, boldColor: '1F3864' });
    for (const line of lines.slice(1)) add(line, { fontSize: 12, indent: true });
  }

  add('To-Do 리스트', { fontSize: 16, fontColor: '1F3864', allBold: true, spaceBefore: true });
  for (const sec of s.todos || []) {
    add(sec.section, { fontSize: 14, fontColor: '2E5496', allBold: true });
    for (const item of sec.items || []) add(`- ${item}`, { fontSize: 12, indent: true });
  }

  add('상세 내용', { fontSize: 16, fontColor: '1F3864', allBold: true, spaceBefore: true });
  for (const item of s.details || []) add(item, { fontSize: 12, bullet: true });

  // ── batchUpdate 요청 생성 (새 탭에 삽입, tabId 지정) ──
  const fullText = segs.map(x => x.text).join('\n') + '\n';
  const requests = [{
    insertText: {
      location: { index: 1, tabId },
      text: fullText,
    },
  }];

  const hexToRgb = (hex) => ({
    red: parseInt(hex.slice(0, 2), 16) / 255,
    green: parseInt(hex.slice(2, 4), 16) / 255,
    blue: parseInt(hex.slice(4, 6), 16) / 255,
  });

  let idx = 1;
  for (const seg of segs) {
    const start = idx;
    const end = idx + seg.text.length + 1;
    const range = { startIndex: start, endIndex: end, tabId };
    const textRange = { startIndex: start, endIndex: end - 1, tabId }; // 줄바꿈 제외

    // 전체 텍스트 스타일 (fontSize, fontColor, allBold)
    if (seg.fontSize || seg.fontColor || seg.allBold) {
      const textStyle = {};
      const fields = [];
      if (seg.fontSize) { textStyle.fontSize = { magnitude: seg.fontSize, unit: 'PT' }; fields.push('fontSize'); }
      if (seg.fontColor) { textStyle.foregroundColor = { color: { rgbColor: hexToRgb(seg.fontColor) } }; fields.push('foregroundColor'); }
      if (seg.allBold) { textStyle.bold = true; fields.push('bold'); }
      requests.push({ updateTextStyle: { range: textRange, textStyle, fields: fields.join(',') } });
    }

    // 문단 스타일: 섹션 헤더용 하단 보더 (얇은)
    if (seg.borderBottom) {
      requests.push({
        updateParagraphStyle: {
          range,
          paragraphStyle: {
            borderBottom: { color: { color: { rgbColor: hexToRgb('BFBFBF') } }, width: { magnitude: 0.5, unit: 'PT' }, padding: { magnitude: 4, unit: 'PT' }, dashStyle: 'SOLID' },
            spaceBelow: { magnitude: 8, unit: 'PT' },
          },
          fields: 'borderBottom,spaceBelow',
        },
      });
    }
    // 제목 아래 두꺼운 보더
    if (seg.borderBottomThick) {
      requests.push({
        updateParagraphStyle: {
          range,
          paragraphStyle: {
            borderBottom: { color: { color: { rgbColor: hexToRgb('1F3864') } }, width: { magnitude: 1, unit: 'PT' }, padding: { magnitude: 4, unit: 'PT' }, dashStyle: 'SOLID' },
            spaceBelow: { magnitude: 12, unit: 'PT' },
          },
          fields: 'borderBottom,spaceBelow',
        },
      });
    }
    // 섹션 헤더 위·아래 여백
    if (seg.spaceBefore) {
      requests.push({
        updateParagraphStyle: {
          range,
          paragraphStyle: {
            spaceAbove: { magnitude: 24, unit: 'PT' },
            spaceBelow: { magnitude: 8, unit: 'PT' },
          },
          fields: 'spaceAbove,spaceBelow',
        },
      });
    }
    if (seg.indent) {
      requests.push({
        updateParagraphStyle: {
          range,
          paragraphStyle: { indentStart: { magnitude: 36, unit: 'PT' }, indentFirstLine: { magnitude: 36, unit: 'PT' }, spaceBelow: { magnitude: 4, unit: 'PT' }, lineSpacing: 130 },
          fields: 'indentStart,indentFirstLine,spaceBelow,lineSpacing',
        },
      });
    }
    if (seg.bullet) {
      requests.push({ createParagraphBullets: { range, bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE' } });
      if (!seg.borderBottom && !seg.borderBottomThick) {
        requests.push({
          updateParagraphStyle: {
            range,
            paragraphStyle: { spaceBelow: { magnitude: 4, unit: 'PT' }, lineSpacing: 130 },
            fields: 'spaceBelow,lineSpacing',
          },
        });
      }
    }
    // boldLen만 있고 bullet/indent/border 아닌 일반 본문 (카테고리 라인 등)
    if (seg.boldLen && !seg.bullet && !seg.indent && !seg.borderBottom) {
      requests.push({
        updateParagraphStyle: {
          range,
          paragraphStyle: { spaceBelow: { magnitude: 4, unit: 'PT' }, lineSpacing: 130 },
          fields: 'spaceBelow,lineSpacing',
        },
      });
    }
    // 앞쪽 N글자만 bold (+ 선택적 색상)
    if (seg.boldLen) {
      const boldStyle = { bold: true };
      const boldFields = ['bold'];
      if (seg.boldColor) {
        boldStyle.foregroundColor = { color: { rgbColor: hexToRgb(seg.boldColor) } };
        boldFields.push('foregroundColor');
      }
      requests.push({
        updateTextStyle: {
          range: { startIndex: start, endIndex: start + seg.boldLen, tabId },
          textStyle: boldStyle,
          fields: boldFields.join(','),
        },
      });
    }
    idx = end;
  }

  await docs.documents.batchUpdate({ documentId, requestBody: { requests } });
  return `https://docs.google.com/document/d/${documentId}/edit#tab=${tabId}`;
}

/* ── 탭 목록 평탄화 (하위 탭 포함) ── */
function flattenTabs(tabs) {
  const result = [];
  for (const tab of tabs) {
    result.push(tab);
    if (tab.childTabs) result.push(...flattenTabs(tab.childTabs));
  }
  return result;
}

/* ═══════════════ 2-B) 워드(.docx) 파일 생성 (구글닥스 폴백) ═══════════════ */
async function buildDocx(s, date) {
  const MG = 'Malgun Gothic';
  const r = (text, opts = {}) => new TextRun({ text, font: MG, ...opts });
  const sectionH = (text) => new Paragraph({
    spacing: { before: 320, after: 160 },
    border: { bottom: { style: BorderStyle.SINGLE, size: 6, space: 4, color: 'BFBFBF' } },
    children: [r(text, { bold: true, color: '1F3864', size: 28 })],
  });
  const subH = (text) => new Paragraph({
    spacing: { before: 240, after: 100 },
    children: [r(text, { bold: true, color: '2E5496', size: 24 })],
  });
  const bul = (runs) => new Paragraph({
    bullet: { level: 0 },
    spacing: { after: 40 },
    indent: { left: 397 },
    children: runs,
  });

  const children = [];

  children.push(new Paragraph({
    spacing: { after: 40 },
    children: [r(s.title, { bold: true, color: '1F3864', size: 36 })],
  }));

  children.push(new Paragraph({
    border: { bottom: { style: BorderStyle.SINGLE, size: 12, space: 4, color: '1F3864' } },
    spacing: { after: 240 },
    children: [r(s.dateStr, { color: '595959', size: 24 })],
  }));

  children.push(sectionH('회의 개요'));
  children.push(bul([r(`회의 일자: ${s.dateStr}`, { size: 20 })]));
  children.push(bul([r(`회의 참석자: ${s.attendees || '녹취록에서 확인 필요'}`, { size: 20 })]));
  if (s.absentees && s.absentees !== '없음') {
    children.push(bul([r(`미참석자: ${s.absentees}`, { size: 20 })]));
  }
  children.push(new Paragraph({
    spacing: { after: 60 },
    children: [r('소집 배경:', { size: 20 })],
  }));
  for (const line of s.background || []) {
    children.push(bul([r(line, { size: 20 })]));
  }

  children.push(sectionH('핵심 요약'));
  for (const sec of s.summary || []) {
    const lines = sec.lines || [];
    children.push(new Paragraph({
      spacing: { after: 60 },
      children: [
        r(`[${sec.category}] `, { bold: true, color: '1F3864', size: 20 }),
        r(lines[0] || '', { size: 20 }),
      ],
    }));
    for (const line of lines.slice(1)) {
      children.push(new Paragraph({
        spacing: { after: 40 },
        indent: { left: 397 },
        children: [r(line, { size: 20 })],
      }));
    }
  }

  children.push(sectionH('To-Do 리스트'));
  for (const sec of s.todos || []) {
    children.push(subH(sec.section));
    for (const item of sec.items || []) {
      children.push(bul([r(item, { size: 20 })]));
    }
  }

  children.push(sectionH('상세 내용'));
  for (const item of s.details || []) {
    children.push(bul([r(item, { size: 20 })]));
  }

  const doc = new Document({
    creator: '리체 회의록 자동화',
    styles: {
      default: {
        document: { run: { font: MG, size: 20 } },
      },
    },
    sections: [{
      properties: {
        page: {
          margin: { top: 1020, right: 1020, bottom: 1020, left: 1020 },
        },
      },
      children,
    }],
  });

  const buffer = await Packer.toBuffer(doc);
  const filename = `${s.title}.docx`;
  return { filename, fileBase64: buffer.toString('base64') };
}

/* ═══════════════ 헬퍼 ═══════════════ */
function formatTabName(d) {
  const days = ['일', '월', '화', '수', '목', '금', '토'];
  const yy = String(d.getFullYear()).slice(-2);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yy}.${mm}.${dd}(${days[d.getDay()]}) 리체회의록`;
}

function formatKoreanDate(d) {
  const days = ['일', '월', '화', '수', '목', '금', '토'];
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일(${days[d.getDay()]})`;
}
