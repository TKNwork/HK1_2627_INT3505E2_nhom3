/**
 * Bộ tự kiểm chứng tuyến proxy HTTP thật của Vite (`vite.config.js` `/api/v1` -> upstream)
 * và kịch bản `tests/live_web_e2e_w14.mjs` (chạy 2 lượt liên tiếp để kiểm tra tính lặp lại).
 *
 * LƯU Ý PHÂN BIỆT MÔI TRƯỜNG (theo chuẩn báo cáo #58):
 * - Thành phần THẬT: Vite Dev Server HTTP proxy (`vite.config.js`), bộ phân tích tiếng Việt
 *   `BTL nhom 3/services/ai/analyzer.py` + kiểm tra hợp đồng `validate_pair` (gọi qua Python),
 *   và tập lệnh HTTP thật `tests/live_web_e2e_w14.mjs`.
 * - Thành phần MÔ PHỎNG: HTTP Core Gateway stub trong tiến trình test (vì C01–C05 #46–#50
 *   chưa merge vào `services/core/app/`). Không thay thế lượt chạy trên Docker Gateway + PostgreSQL thật.
 */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..');
const AI_SERVICE_DIR = path.resolve(WEB_DIR, '../services/ai');
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'SmartSchedule-demo-13';

const STRONG_ETAG_PATTERN = /^"v([1-9][0-9]*)"$/;
const OFFSET_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

function runNodeScriptAsync(scriptPath, args, { cwd, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd,
      env,
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

function runRealPythonAiAnalyzer(payload) {
  const pyCode = [
    'import json, sys',
    `sys.path.insert(0, ${JSON.stringify(AI_SERVICE_DIR)})`,
    'from schemas import AnalyzeRequest, validate_pair',
    'from analyzer import analyze_conversation',
    'raw = json.load(sys.stdin)',
    'req = AnalyzeRequest.model_validate(raw)',
    'res = analyze_conversation(req)',
    'validate_pair(req, res)',
    'print(res.model_dump_json())',
  ].join('\n');

  return new Promise((resolve, reject) => {
    const proc = spawn('python', ['-c', pyCode], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    proc.on('error', reject);
    proc.on('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`Gọi services/ai/analyzer.py thất bại (exit=${code}): ${stderr || stdout}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout.trim()));
      } catch (err) {
        reject(new Error(`JSON đầu ra từ services/ai/analyzer.py không hợp lệ: ${stdout}`));
      }
    });
    proc.stdin.end(JSON.stringify(payload), 'utf8');
  });
}

function createContractCoreHttpServer() {
  const users = new Map([
    [
      '11111111-1111-4111-8111-111111111111',
      {
        id: '11111111-1111-4111-8111-111111111111',
        displayName: 'Chủ phòng demo',
        email: 'owner@smartschedule.example.com',
        systemRole: 'user',
        status: 'active',
      },
    ],
    [
      '22222222-2222-4222-8222-222222222222',
      {
        id: '22222222-2222-4222-8222-222222222222',
        displayName: 'Thành viên demo',
        email: 'member@smartschedule.example.com',
        systemRole: 'user',
        status: 'active',
      },
    ],
    [
      '33333333-3333-4333-8333-333333333333',
      {
        id: '33333333-3333-4333-8333-333333333333',
        displayName: 'Người ngoài phòng',
        email: 'outsider@smartschedule.example.com',
        systemRole: 'user',
        status: 'active',
      },
    ],
  ]);
  const usersByEmail = new Map(Array.from(users.values()).map((u) => [u.email, u]));
  const tokens = new Map();
  const groups = new Map();
  const memberships = [];
  const messagesByGroup = new Map();
  const remindersByGroup = new Map();
  const runs = new Map();
  const idempotency = new Map();

  function sendJson(res, status, data, extraHeaders = {}) {
    const body = data === null ? '' : JSON.stringify(data);
    res.writeHead(status, {
      ...(data === null ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
      ...extraHeaders,
    });
    res.end(body);
  }

  function sendError(res, status, code, message) {
    sendJson(res, status, { code, message, requestId: `req-proxy-${randomUUID().slice(0, 8)}` });
  }

  async function readJsonBody(req) {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    return raw ? JSON.parse(raw) : null;
  }

  function authenticate(req) {
    const auth = req.headers.authorization || '';
    const match = /^Bearer\s+(.+)$/i.exec(auth);
    if (!match) return null;
    const uid = tokens.get(match[1]);
    return uid ? users.get(uid) : null;
  }

  function findMembership(groupId, userId) {
    return memberships.find((m) => m.groupId === groupId && m.userId === userId) || null;
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const method = (req.method || 'GET').toUpperCase();

      if (url.pathname === '/health' && method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('ok\n');
        return;
      }

      if (url.pathname === '/api/v1/sessions' && method === 'POST') {
        const body = await readJsonBody(req);
        const user = usersByEmail.get(body?.email);
        if (!user || body?.password !== DEMO_PASSWORD) {
          sendError(res, 401, 'UNAUTHENTICATED', 'Email hoặc mật khẩu không đúng.');
          return;
        }
        const accessToken = `tok-${randomUUID()}`;
        tokens.set(accessToken, user.id);
        sendJson(res, 201, { accessToken, tokenType: 'Bearer', expiresIn: 900, user });
        return;
      }

      const actor = authenticate(req);
      if (!actor) {
        sendError(res, 401, 'UNAUTHENTICATED', 'Thiếu hoặc sai access token.');
        return;
      }

      if (url.pathname === '/api/v1/me' && method === 'GET') {
        sendJson(res, 200, actor);
        return;
      }

      if (url.pathname === '/api/v1/groups' && method === 'POST') {
        const body = await readJsonBody(req);
        const name = typeof body?.name === 'string' ? body.name.trim() : '';
        if (!name) {
          sendError(res, 422, 'VALIDATION_ERROR', 'Tên phòng không hợp lệ.');
          return;
        }
        const id = randomUUID();
        const inviteCode = `inv-${randomUUID().slice(0, 8)}`;
        groups.set(id, { id, name, inviteCode, lastSeq: 0 });
        messagesByGroup.set(id, []);
        remindersByGroup.set(id, []);
        memberships.push({
          id: randomUUID(),
          groupId: id,
          userId: actor.id,
          role: 'owner',
          joinedAt: new Date().toISOString(),
        });
        sendJson(res, 201, { id, name, myRole: 'owner', inviteCode });
        return;
      }

      if (url.pathname === '/api/v1/memberships' && method === 'POST') {
        const body = await readJsonBody(req);
        const target = Array.from(groups.values()).find((g) => g.inviteCode === body?.inviteCode);
        if (!target) {
          sendError(res, 404, 'NOT_FOUND', 'Không tìm thấy mã mời.');
          return;
        }
        if (findMembership(target.id, actor.id)) {
          sendError(res, 409, 'CONFLICT', 'Đã tham gia phòng.');
          return;
        }
        const created = {
          id: randomUUID(),
          groupId: target.id,
          userId: actor.id,
          role: 'member',
          joinedAt: new Date().toISOString(),
          displayName: actor.displayName,
        };
        memberships.push(created);
        sendJson(res, 201, created);
        return;
      }

      const groupMatch = /^\/api\/v1\/groups\/([^/]+)$/.exec(url.pathname);
      if (groupMatch && method === 'GET') {
        const groupId = decodeURIComponent(groupMatch[1]);
        const g = groups.get(groupId);
        if (!g) {
          sendError(res, 404, 'NOT_FOUND', 'Không tìm thấy phòng.');
          return;
        }
        const m = findMembership(groupId, actor.id);
        if (!m) {
          sendError(res, 403, 'FORBIDDEN', 'Cần vai trò user và tư cách thành viên trong phòng.');
          return;
        }
        sendJson(res, 200, {
          id: g.id,
          name: g.name,
          myRole: m.role,
          ...(m.role === 'owner' ? { inviteCode: g.inviteCode } : {}),
        });
        return;
      }

      const messagesMatch = /^\/api\/v1\/groups\/([^/]+)\/messages$/.exec(url.pathname);
      if (messagesMatch) {
        const groupId = decodeURIComponent(messagesMatch[1]);
        const g = groups.get(groupId);
        if (!g) {
          sendError(res, 404, 'NOT_FOUND', 'Không tìm thấy phòng.');
          return;
        }
        if (!findMembership(groupId, actor.id)) {
          sendError(res, 403, 'FORBIDDEN', 'Bạn không phải thành viên phòng.');
          return;
        }
        if (method === 'GET') {
          const after = Number(url.searchParams.get('after') || 0);
          const limit = Number(url.searchParams.get('limit') || 20);
          const filtered = messagesByGroup
            .get(groupId)
            .filter((msg) => msg.seq > after)
            .toSorted((a, b) => a.seq - b.seq);
          const items = filtered.slice(0, limit);
          const nextCursor = filtered.length > limit ? String(items.at(-1).seq) : null;
          sendJson(res, 200, { items, nextCursor });
          return;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const text = typeof body?.text === 'string' ? body.text.trim() : '';
          if (!text) {
            sendError(res, 422, 'VALIDATION_ERROR', 'Nội dung tin nhắn không hợp lệ.');
            return;
          }
          g.lastSeq += 1;
          const msg = {
            id: randomUUID(),
            groupId,
            senderType: 'user',
            senderId: actor.id,
            senderDisplayName: actor.displayName,
            text,
            replyToId: body?.replyToId || null,
            seq: g.lastSeq,
            sentAt: new Date().toISOString(),
          };
          messagesByGroup.get(groupId).push(msg);
          sendJson(res, 201, msg);
          return;
        }
      }

      const createRunMatch = /^\/api\/v1\/groups\/([^/]+)\/analysis-runs$/.exec(url.pathname);
      if (createRunMatch && method === 'POST') {
        const groupId = decodeURIComponent(createRunMatch[1]);
        const g = groups.get(groupId);
        if (!g) {
          sendError(res, 404, 'NOT_FOUND', 'Không tìm thấy phòng.');
          return;
        }
        if (!findMembership(groupId, actor.id)) {
          sendError(res, 403, 'FORBIDDEN', 'Bạn không phải thành viên phòng.');
          return;
        }
        const idemKey = String(req.headers['idempotency-key'] || '').trim();
        if (!idemKey || idemKey.length > 128) {
          sendError(res, 422, 'VALIDATION_ERROR', 'Thiếu Idempotency-Key hợp lệ.');
          return;
        }
        const body = await readJsonBody(req);
        const triggerMessageId = body?.triggerMessageId;
        const focusMessageId = body?.focusMessageId || null;
        const userMessages = messagesByGroup
          .get(groupId)
          .filter((m) => m.senderType === 'user')
          .toSorted((a, b) => a.seq - b.seq);

        if (!userMessages.some((m) => m.id === triggerMessageId)) {
          sendError(res, 422, 'VALIDATION_ERROR', 'triggerMessageId không thuộc phòng.');
          return;
        }

        const scopeKey = `${actor.id}:${groupId}:${idemKey}`;
        const sig = JSON.stringify({ triggerMessageId, focusMessageId });
        if (idempotency.has(scopeKey)) {
          const prev = idempotency.get(scopeKey);
          if (prev.sig !== sig) {
            sendError(res, 409, 'CONFLICT', 'Trùng Idempotency-Key với payload khác.');
            return;
          }
          sendJson(
            res,
            202,
            { id: prev.runId, status: 'queued' },
            { Location: `/api/v1/groups/${groupId}/analysis-runs/${prev.runId}` },
          );
          return;
        }

        // Gọi bộ phân tích THẬT services/ai/analyzer.py + validate_pair
        const aiResult = await runRealPythonAiAnalyzer({
          groupId,
          triggerMessageId,
          focusMessageId,
          timezone: 'Asia/Ho_Chi_Minh',
          messages: userMessages.map((m) => ({ id: m.id, seq: m.seq, text: m.text })),
        });

        const runId = randomUUID();
        let reminderId = null;
        if (aiResult.outcome === 'scheduled' && aiResult.reminder) {
          reminderId = randomUUID();
          remindersByGroup.get(groupId).push({
            id: reminderId,
            groupId,
            title: aiResult.reminder.title,
            startsAt: aiResult.reminder.startsAt,
            timezone: aiResult.reminder.timezone,
            location: aiResult.reminder.location ?? null,
            leadMinutes: aiResult.reminder.leadMinutes ?? 15,
            status: 'active',
            version: 1,
          });
        } else if (aiResult.outcome === 'needs_clarification' && aiResult.question) {
          g.lastSeq += 1;
          messagesByGroup.get(groupId).push({
            id: randomUUID(),
            groupId,
            senderType: 'ai',
            senderId: null,
            senderDisplayName: 'Trợ lý AI',
            text: aiResult.question,
            replyToId: triggerMessageId,
            seq: g.lastSeq,
            sentAt: new Date().toISOString(),
          });
        }

        runs.set(runId, {
          groupId,
          polls: 0,
          finalRun: {
            id: runId,
            status: 'completed',
            outcome: aiResult.outcome,
            evidenceMessageIds: aiResult.evidenceMessageIds,
            reminderId,
            question: aiResult.question,
            errorCode: null,
          },
        });
        idempotency.set(scopeKey, { runId, sig });

        sendJson(
          res,
          202,
          { id: runId, status: 'queued' },
          { Location: `/api/v1/groups/${groupId}/analysis-runs/${runId}` },
        );
        return;
      }

      const getRunMatch = /^\/api\/v1\/groups\/([^/]+)\/analysis-runs\/([^/]+)$/.exec(url.pathname);
      if (getRunMatch && method === 'GET') {
        const groupId = decodeURIComponent(getRunMatch[1]);
        const runId = decodeURIComponent(getRunMatch[2]);
        if (!findMembership(groupId, actor.id)) {
          sendError(res, 403, 'FORBIDDEN', 'Bạn không phải thành viên phòng.');
          return;
        }
        const entry = runs.get(runId);
        if (!entry || entry.groupId !== groupId) {
          sendError(res, 404, 'NOT_FOUND', 'Không tìm thấy lần phân tích.');
          return;
        }
        entry.polls += 1;
        if (entry.polls === 1) {
          sendJson(res, 200, {
            id: runId,
            status: 'processing',
            outcome: null,
            evidenceMessageIds: [],
            reminderId: null,
            question: null,
            errorCode: null,
          });
          return;
        }
        sendJson(res, 200, entry.finalRun);
        return;
      }

      const listRemindersMatch = /^\/api\/v1\/groups\/([^/]+)\/reminders$/.exec(url.pathname);
      if (listRemindersMatch && method === 'GET') {
        const groupId = decodeURIComponent(listRemindersMatch[1]);
        if (!groups.has(groupId)) {
          sendError(res, 404, 'NOT_FOUND', 'Không tìm thấy phòng.');
          return;
        }
        if (!findMembership(groupId, actor.id)) {
          sendError(res, 403, 'FORBIDDEN', 'Bạn không phải thành viên phòng.');
          return;
        }
        const statusParam = url.searchParams.get('status');
        const items = remindersByGroup
          .get(groupId)
          .filter((r) => !statusParam || r.status === statusParam)
          .toSorted((a, b) => {
            const diff = Date.parse(a.startsAt) - Date.parse(b.startsAt);
            return diff !== 0 ? diff : a.id.localeCompare(b.id);
          });
        sendJson(res, 200, { items, nextCursor: null });
        return;
      }

      const patchReminderMatch = /^\/api\/v1\/groups\/([^/]+)\/reminders\/([^/]+)$/.exec(
        url.pathname,
      );
      if (patchReminderMatch && method === 'PATCH') {
        const groupId = decodeURIComponent(patchReminderMatch[1]);
        const reminderId = decodeURIComponent(patchReminderMatch[2]);
        const m = findMembership(groupId, actor.id);
        if (!m || m.role !== 'owner') {
          sendError(res, 403, 'FORBIDDEN', 'Chỉ chủ phòng được đổi giờ hoặc hủy lịch.');
          return;
        }
        const ifMatch = req.headers['if-match'];
        if (!ifMatch) {
          sendError(res, 428, 'PRECONDITION_REQUIRED', 'Yêu cầu cần header If-Match.');
          return;
        }
        const match = STRONG_ETAG_PATTERN.exec(String(ifMatch).trim());
        if (!match) {
          sendError(res, 422, 'VALIDATION_ERROR', 'Header If-Match không đúng dạng ETag mạnh.');
          return;
        }
        const target = (remindersByGroup.get(groupId) || []).find((r) => r.id === reminderId);
        if (!target) {
          sendError(res, 404, 'NOT_FOUND', 'Không tìm thấy lịch nhắc trong phòng.');
          return;
        }
        const body = await readJsonBody(req);
        const keys = body && typeof body === 'object' ? Object.keys(body) : [];
        const isReschedule =
          keys.length === 1 &&
          keys[0] === 'startsAt' &&
          OFFSET_DATETIME_PATTERN.test(String(body.startsAt || ''));
        const isCancel = keys.length === 1 && keys[0] === 'status' && body.status === 'cancelled';
        if (!isReschedule && !isCancel) {
          sendError(res, 422, 'VALIDATION_ERROR', 'Body PATCH không hợp lệ.');
          return;
        }
        const expectedVersion = Number.parseInt(match[1], 10);
        if (expectedVersion !== target.version) {
          sendError(res, 412, 'VERSION_MISMATCH', 'Phiên bản lịch đã thay đổi.');
          return;
        }
        if (isReschedule) {
          target.startsAt = body.startsAt;
        } else {
          target.status = 'cancelled';
        }
        target.version += 1;
        sendJson(res, 200, { ...target }, { ETag: `"v${target.version}"` });
        return;
      }

      sendError(res, 404, 'NOT_FOUND', `Không hỗ trợ ${method} ${url.pathname}`);
    } catch (err) {
      sendError(res, 500, 'INTERNAL_ERROR', err?.message || 'Lỗi nội bộ stub server.');
    }
  });
}

async function waitForHttpReady(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status === 200) return;
    } catch {
      // chờ Vite khởi động xong
    }
    await delay(200);
  }
  throw new Error(`Hết thời gian chờ ${url} sẵn sàng.`);
}

async function main() {
  const argv = process.argv.slice(2);
  let reportPath = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--report' && argv[i + 1]) {
      reportPath = path.resolve(argv[++i]);
    }
  }

  const coreServer = createContractCoreHttpServer();
  await new Promise((resolve) => coreServer.listen(0, '127.0.0.1', resolve));
  const corePort = coreServer.address().port;

  // Chọn cổng trống tạm cho Vite dev server
  const probeServer = http.createServer();
  await new Promise((resolve) => probeServer.listen(0, '127.0.0.1', resolve));
  const vitePort = probeServer.address().port;
  await new Promise((resolve) => probeServer.close(resolve));

  const viteBin = path.resolve(WEB_DIR, 'node_modules/vite/bin/vite.js');
  const viteProc = spawn(
    process.execPath,
    [viteBin, '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'],
    {
      cwd: WEB_DIR,
      env: {
        ...process.env,
        WEB_API_TARGET: `http://127.0.0.1:${corePort}`,
        WEB_API_STRIP_PREFIX: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let viteLogs = '';
  viteProc.stdout.on('data', (chunk) => {
    viteLogs += chunk.toString();
  });
  viteProc.stderr.on('data', (chunk) => {
    viteLogs += chunk.toString();
  });

  try {
    const webUrl = `http://127.0.0.1:${vitePort}`;
    await waitForHttpReady(`${webUrl}/health`, 20000);

    console.log(
      `MODE: Real Vite HTTP Proxy (${webUrl}) + Real services/ai/analyzer.py + OpenAPI Core HTTP Stub (127.0.0.1:${corePort})`,
    );

    // Chạy 2 lượt liên tiếp trên cùng tiến trình để xác minh không đụng dữ liệu giữa các lượt
    const roundReports = [];
    for (const round of [1, 2]) {
      console.log(`\n--- Lượt chạy live_web_e2e_w14.mjs #${round} qua Vite HTTP Proxy thật ---`);
      const tempReportPath = reportPath ? `${reportPath}.round${round}.tmp.json` : null;
      const scriptArgs = ['--web-url', webUrl, '--poll-interval-ms', '25'];
      if (tempReportPath) {
        mkdirSync(path.dirname(tempReportPath), { recursive: true });
        scriptArgs.push('--report', tempReportPath);
      }
      const exitCode = await runNodeScriptAsync(
        path.resolve(__dirname, 'live_web_e2e_w14.mjs'),
        scriptArgs,
        { cwd: WEB_DIR, env: process.env },
      );
      if (exitCode !== 0) {
        throw new Error(`Lượt chạy #${round} của live_web_e2e_w14.mjs thất bại (exit=${exitCode}).`);
      }
      if (tempReportPath) {
        roundReports.push(JSON.parse(readFileSync(tempReportPath, 'utf8')));
      }
    }

    if (reportPath) {
      const commitProc = spawn('git', ['rev-parse', '--short', 'HEAD'], {
        cwd: WEB_DIR,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      let commitSha = 'unknown';
      for await (const chunk of commitProc.stdout) {
        commitSha = chunk.toString('utf8').trim() || commitSha;
      }
      const bundle = {
        metadata: {
          schema: 'smartschedule.w14.backup-trace.v1',
          environmentMode: 'vite-proxy-real-ai-core-stub',
          isLiveCorePostgres: false,
          realComponents: [
            'Vite Dev Server HTTP Proxy (vite.config.js /api/v1)',
            'services/ai/analyzer.py + schemas.validate_pair (Python)',
            'web/tests/live_web_e2e_w14.mjs',
          ],
          simulatedComponents: [
            'OpenAPI Core HTTP Stub (thay cho Core C01-C05/PostgreSQL khi chưa merge)',
          ],
          commit: commitSha,
          capturedAt: new Date().toISOString(),
          roundsExecuted: roundReports.length,
        },
        rounds: roundReports,
      };
      writeFileSync(reportPath, `${JSON.stringify(bundle, null, 2)}\n`, 'utf8');
      for (const round of [1, 2]) {
        const tmpFile = `${reportPath}.round${round}.tmp.json`;
        try {
          const { unlinkSync } = await import('node:fs');
          unlinkSync(tmpFile);
        } catch {
          // bỏ qua nếu file tạm không còn
        }
      }
      console.log(`Đã lưu gói bằng chứng dự phòng tại: ${reportPath}`);
    }

    console.log(
      '\nPASS verify_live_w14_via_vite_proxy: 2 lượt liên tiếp qua Vite HTTP proxy thật + services/ai/analyzer.py thật đạt 100%.',
    );
  } catch (err) {
    console.error('Vite logs:\n', viteLogs);
    throw err;
  } finally {
    viteProc.kill();
    await new Promise((resolve) => coreServer.close(resolve));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
