/**
 * Kiểm thử hành trình Web Tuần 14 End-to-End (Issue #58 · T14-W05)
 * chạy trực tiếp qua Web Dev Server Proxy (mặc định http://127.0.0.1:5173) -> Gateway -> Core + AI -> PostgreSQL thật.
 *
 * Bao phủ đầy đủ tiêu chí nghiệm thu W05 (#58) và xuất bảng ID phục vụ N06 (#71) / N07 (#72) / W06 (#59):
 *   1. Chuẩn bị 3 phiên độc lập (owner, member, outsider) + tạo phòng mới cho mỗi lượt chạy (an toàn khi chạy 2 lượt liên tiếp).
 *   2. Hành trình nhánh scheduled: tạo phòng -> tham gia bằng inviteCode -> gửi tin -> gọi @AI -> poll Location -> ghép reminderId.
 *   3. Chủ phòng đổi 10h -> 11h (If-Match: "v1" -> 200 ETag: "v2") -> đối chiếu đọc lại (refresh) trên cả owner & member.
 *   4. Kiểm tra các ca từ chối tại server: 412 VERSION_MISMATCH, 428 PRECONDITION_REQUIRED, 403 member PATCH, 403 outsider trên mọi route phòng.
 *   5. Chủ phòng hủy lịch (If-Match: "v2" -> 200 ETag: "v3", cancelled) -> member tải lại thấy cancelled.
 *   6. Hành trình nhánh hỏi lại (needs_clarification) trên phòng mới thứ hai: đúng 1 tin câu hỏi AI và 0 thẻ lịch mới.
 *
 * Cách chạy sau khi bật `docker compose up -d --build --wait` và `seed`:
 *   npm run test:live:w14
 *   npm run test:live:w14 -- --web-url http://127.0.0.1:5173 --report w14-trace.json
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

export function parseArgs(argv) {
  const args = {
    webUrl: (process.env.WEB_BASE_URL || 'http://127.0.0.1:5173').replace(/\/$/, ''),
    demoPassword: process.env.DEMO_PASSWORD || 'SmartSchedule-demo-13',
    pollTimeoutMs: Number(process.env.W14_POLL_TIMEOUT_MS || 15000),
    pollIntervalMs: Number(process.env.W14_POLL_INTERVAL_MS || 250),
    reportPath: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--web-url' && argv[i + 1]) {
      args.webUrl = argv[++i].replace(/\/$/, '');
    } else if (token === '--report' && argv[i + 1]) {
      args.reportPath = argv[++i];
    } else if (token === '--poll-timeout-ms' && argv[i + 1]) {
      args.pollTimeoutMs = Number(argv[++i]);
    } else if (token === '--poll-interval-ms' && argv[i + 1]) {
      args.pollIntervalMs = Number(argv[++i]);
    }
  }
  return args;
}

async function apiRequest(
  config,
  method,
  path,
  expectedStatus,
  { token = null, body = undefined, extraHeaders = {}, expectedCode = null } = {},
) {
  const headers = { ...extraHeaders };
  if (token) headers.Authorization = `Bearer ${token}`;
  let payloadBody;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payloadBody = JSON.stringify(body);
  }

  const targetUrl = path.startsWith('http://') || path.startsWith('https://')
    ? path
    : `${config.webUrl}${path}`;

  const res = await fetch(targetUrl, {
    method,
    headers,
    body: payloadBody,
    signal: AbortSignal.timeout(10000),
  });

  const text = await res.text();
  const data = text
    ? (() => {
        try {
          return JSON.parse(text);
        } catch {
          return text;
        }
      })()
    : null;

  assert.equal(
    res.status,
    expectedStatus,
    `${method} ${path} mong đợi HTTP ${expectedStatus}, nhận được ${res.status}: ${text}`,
  );

  if (expectedCode) {
    assert.equal(
      data?.code,
      expectedCode,
      `${method} ${path} mong đợi code=${expectedCode}, nhận được ${JSON.stringify(data)}`,
    );
    assert.ok(data?.message, `${method} ${path} phản hồi lỗi phải có message`);
    assert.ok(data?.requestId, `${method} ${path} phản hồi lỗi phải có requestId`);
  }

  return {
    status: res.status,
    headers: res.headers,
    data,
    location: res.headers.get('location'),
    etag: res.headers.get('etag'),
  };
}

function assertSameInstant(actual, expected, label) {
  assert.ok(typeof actual === 'string' && /(?:Z|[+-][0-9]{2}:[0-9]{2})$/i.test(actual),
    `${label} phải có offset, nhận ${actual}`);
  assert.equal(Date.parse(actual), Date.parse(expected),
    `${label} phải là cùng thời điểm ${expected}, nhận ${actual}`);
}

async function waitForRun(config, token, locationPath) {
  const normalizedPath = locationPath.startsWith('/api/v1/')
    ? locationPath
    : locationPath.startsWith('/groups/')
      ? `/api/v1${locationPath}`
      : locationPath;

  const deadline = Date.now() + config.pollTimeoutMs;
  const statusesSeen = [];

  while (Date.now() < deadline) {
    const res = await apiRequest(config, 'GET', normalizedPath, 200, { token });
    statusesSeen.push(res.data.status);
    if (res.data.status === 'completed' || res.data.status === 'failed') {
      return { run: res.data, statusesSeen };
    }
    await delay(config.pollIntervalMs);
  }

  throw new Error(
    `Quá thời gian chờ (${config.pollTimeoutMs}ms) cho GET ${normalizedPath}. Trạng thái đã thấy: ${statusesSeen.join(' -> ')}`,
  );
}

export async function runLiveJourney(config, {
  checkWebPage = true,
  scheduledDate,
  updatedStartsAt = '2026-12-02T11:00:00+07:00',
  onScheduled,
  extraApiChecks,
} = {}) {
  const request = (...args) => apiRequest(config, ...args);
  const pollAnalysisRun = (...args) => waitForRun(config, ...args);
  const fixtureDate = scheduledDate ?? '2026-12-02';
  const [year, month, day] = fixtureDate.split('-');
  const dateLabel = `${day}/${month}`;
  const closingDate = scheduledDate ? `${dateLabel}/${year}` : dateLabel;
  const originalStartsAt = `${fixtureDate}T10:00:00+07:00`;
  const runTag = randomUUID().slice(0, 8);
  const trace = {
    runTag,
    startedAt: new Date().toISOString(),
    webUrl: config.webUrl,
    scheduledJourney: {},
    clarificationJourney: {},
    rejections: {},
  };

  console.log(`[1/7] Kiểm tra ${checkWebPage ? 'trang Web React và /health' : 'Gateway /health'} tại ${config.webUrl}...`);
  const healthRes = await fetch(`${config.webUrl}/health`);
  assert.equal(healthRes.status, 200, 'GET /health phải trả 200');
  if (checkWebPage) {
    const indexRes = await fetch(`${config.webUrl}/`);
    assert.equal(indexRes.status, 200, 'GET / phải trả 200');
    const html = await indexRes.text();
    assert.ok(html.includes('<div id="root"></div>'), 'Trang chủ Web phải chứa <div id="root"></div>');
  }

  console.log('[2/7] Khởi tạo 3 phiên độc lập (owner, member, outsider) qua /api/v1/sessions...');
  const unauthMe = await request('GET', '/api/v1/me', 401, { expectedCode: 'UNAUTHENTICATED' });
  trace.rejections.unauthenticatedMe = { status: 401, code: unauthMe.data.code, requestId: unauthMe.data.requestId };

  const ownerLogin = await request('POST', '/api/v1/sessions', 201, {
    body: { email: 'owner@smartschedule.example.com', password: config.demoPassword },
  });
  const memberLogin = await request('POST', '/api/v1/sessions', 201, {
    body: { email: 'member@smartschedule.example.com', password: config.demoPassword },
  });
  const outsiderLogin = await request('POST', '/api/v1/sessions', 201, {
    body: { email: 'outsider@smartschedule.example.com', password: config.demoPassword },
  });

  const ownerToken = ownerLogin.data.accessToken;
  const memberToken = memberLogin.data.accessToken;
  const outsiderToken = outsiderLogin.data.accessToken;
  assert.notEqual(ownerToken, memberToken);
  assert.notEqual(ownerToken, outsiderToken);
  assert.notEqual(memberToken, outsiderToken);

  const ownerMe = await request('GET', '/api/v1/me', 200, { token: ownerToken });
  const memberMe = await request('GET', '/api/v1/me', 200, { token: memberToken });
  const outsiderMe = await request('GET', '/api/v1/me', 200, { token: outsiderToken });
  assert.equal(ownerMe.data.email, 'owner@smartschedule.example.com');
  assert.equal(memberMe.data.email, 'member@smartschedule.example.com');
  assert.equal(outsiderMe.data.email, 'outsider@smartschedule.example.com');

  console.log('[3/7] Tạo phòng mới (nhánh scheduled) và cho member tham gia bằng inviteCode...');
  const createdRoom = await request('POST', '/api/v1/groups', 201, {
    token: ownerToken,
    body: { name: `W14 Scheduled Room ${runTag}` },
  });
  const scheduledGroupId = createdRoom.data.id;
  const scheduledInviteCode = createdRoom.data.inviteCode;
  assert.equal(createdRoom.data.myRole, 'owner');
  assert.ok(scheduledInviteCode, 'Owner tạo phòng phải nhận inviteCode');

  const joined = await request('POST', '/api/v1/memberships', 201, {
    token: memberToken,
    body: { inviteCode: scheduledInviteCode },
  });
  assert.equal(joined.data.groupId, scheduledGroupId);
  assert.equal(joined.data.role, 'member');

  const memberRoomDetail = await request('GET', `/api/v1/groups/${scheduledGroupId}`, 200, {
    token: memberToken,
  });
  assert.equal(memberRoomDetail.data.myRole, 'member');
  assert.equal(memberRoomDetail.data.inviteCode, undefined, 'Member không được nhận inviteCode');

  console.log('[4/7] Gửi hội thoại chốt 10h, gọi @AI (kèm kiểm tra Idempotency-Key), poll Location và đối chiếu lịch v1...');
  const m1 = await request('POST', `/api/v1/groups/${scheduledGroupId}/messages`, 201, {
    token: ownerToken,
    body: { text: `Họp ngày ${dateLabel}/${year} lúc 8h30 nhé?` },
  });
  const m2 = await request('POST', `/api/v1/groups/${scheduledGroupId}/messages`, 201, {
    token: memberToken,
    body: { text: 'Chuyển sang 10h được không?', replyToId: m1.data.id },
  });
  const m3 = await request('POST', `/api/v1/groups/${scheduledGroupId}/messages`, 201, {
    token: ownerToken,
    body: { text: `Chốt 10h ngày ${closingDate}, nhắc trước 15 phút.` },
  });
  const triggerMsg = await request('POST', `/api/v1/groups/${scheduledGroupId}/messages`, 201, {
    token: ownerToken,
    body: { text: '@AI tạo lịch giúp nhóm.' },
  });

  const scheduledIdemKey = `w05-scheduled-${randomUUID()}`;
  const runAccepted = await request('POST', `/api/v1/groups/${scheduledGroupId}/analysis-runs`, 202, {
    token: ownerToken,
    extraHeaders: { 'Idempotency-Key': scheduledIdemKey },
    body: { triggerMessageId: triggerMsg.data.id },
  });
  assert.ok(runAccepted.data?.id, 'POST analysis-runs phải trả id');
  assert.ok(runAccepted.location, 'POST analysis-runs 202 phải trả header Location');

  // Retry cùng Idempotency-Key + cùng payload -> phải trả cùng runId (không nhân đôi)
  const runRetry = await request('POST', `/api/v1/groups/${scheduledGroupId}/analysis-runs`, 202, {
    token: ownerToken,
    extraHeaders: { 'Idempotency-Key': scheduledIdemKey },
    body: { triggerMessageId: triggerMsg.data.id },
  });
  assert.equal(runRetry.data.id, runAccepted.data.id, 'Retry cùng Idempotency-Key phải giữ nguyên runId');

  // Dùng lại Idempotency-Key với payload khác -> phải trả 409 CONFLICT
  const idemConflict = await request('POST', `/api/v1/groups/${scheduledGroupId}/analysis-runs`, 409, {
    token: ownerToken,
    extraHeaders: { 'Idempotency-Key': scheduledIdemKey },
    body: { triggerMessageId: m3.data.id },
    expectedCode: 'CONFLICT',
  });
  trace.rejections.idempotencyConflict = {
    status: 409,
    code: idemConflict.data.code,
    requestId: idemConflict.data.requestId,
  };

  const { run: scheduledRun, statusesSeen: scheduledStatuses } = await pollAnalysisRun(
    ownerToken,
    runAccepted.location,
  );
  assert.equal(scheduledRun.status, 'completed', 'Nhánh chốt giờ phải hoàn tất completed');
  assert.equal(scheduledRun.outcome, 'scheduled');
  assert.ok(scheduledRun.reminderId, 'Nhánh scheduled phải có reminderId');
  assert.ok(
    Array.isArray(scheduledRun.evidenceMessageIds) && scheduledRun.evidenceMessageIds.length >= 1,
    'Nhánh scheduled phải có evidenceMessageIds không rỗng',
  );
  const validScheduledMsgIds = new Set([m1.data.id, m2.data.id, m3.data.id, triggerMsg.data.id]);
  scheduledRun.evidenceMessageIds.forEach((eid) => {
    assert.ok(validScheduledMsgIds.has(eid), `evidenceMessageId ${eid} phải thuộc tin đã gửi trong phòng`);
  });

  const remindersV1Owner = await request('GET', `/api/v1/groups/${scheduledGroupId}/reminders`, 200, {
    token: ownerToken,
  });
  const reminderV1 = remindersV1Owner.data.items.find((r) => r.id === scheduledRun.reminderId);
  assert.ok(reminderV1, 'GET /reminders phải chứa đúng reminderId từ AnalysisRun');
  assert.equal(reminderV1.status, 'active');
  assert.equal(reminderV1.version, 1);
  assert.equal(reminderV1.leadMinutes, 15);
  assertSameInstant(reminderV1.startsAt, originalStartsAt, 'Giờ lịch v1');

  const remindersV1Member = await request('GET', `/api/v1/groups/${scheduledGroupId}/reminders`, 200, {
    token: memberToken,
  });
  const memberSawV1 = remindersV1Member.data.items.find((r) => r.id === scheduledRun.reminderId);
  assert.deepEqual(memberSawV1, reminderV1, 'Owner và member phải thấy cùng bản ghi lịch v1');

  if (onScheduled) {
    await onScheduled({ groupId: scheduledGroupId, reminder: reminderV1, ownerId: ownerMe.data.id,
      memberId: memberMe.data.id, remindersCount: remindersV1Owner.data.items.length });
  }

  console.log('[5/7] Owner đổi giờ (If-Match: "v1" → "v2"), kiểm tra 412/428/403, rồi hủy lịch và đọc lại từ member...');
  const patchedV2 = await request(
    'PATCH',
    `/api/v1/groups/${scheduledGroupId}/reminders/${reminderV1.id}`,
    200,
    {
      token: ownerToken,
      extraHeaders: { 'If-Match': '"v1"' },
      body: { startsAt: updatedStartsAt },
    },
  );
  assert.equal(patchedV2.etag, '"v2"', 'PATCH thành công phải trả header ETag: "v2"');
  assert.equal(patchedV2.data.version, 2);
  assert.equal(patchedV2.data.status, 'active');
  assert.equal(patchedV2.data.leadMinutes, 15);
  assertSameInstant(patchedV2.data.startsAt, updatedStartsAt, 'Giờ sau PATCH v2');

  // Refresh/đọc lại từ tài khoản member sau khi owner đổi giờ
  const memberReloadV2 = await request('GET', `/api/v1/groups/${scheduledGroupId}/reminders`, 200, {
    token: memberToken,
  });
  const memberItemV2 = memberReloadV2.data.items.find((r) => r.id === reminderV1.id);
  assert.equal(memberItemV2.version, 2);
  assertSameInstant(memberItemV2.startsAt, updatedStartsAt, 'Giờ v2 khi member đọc lại');

  // Ca từ chối 412: gửi If-Match cũ "v1" khi lịch đã là v2
  const err412 = await request(
    'PATCH',
    `/api/v1/groups/${scheduledGroupId}/reminders/${reminderV1.id}`,
    412,
    {
      token: ownerToken,
      extraHeaders: { 'If-Match': '"v1"' },
      body: { startsAt: '2026-12-02T14:00:00+07:00' },
      expectedCode: 'VERSION_MISMATCH',
    },
  );
  trace.rejections.staleVersion412 = { status: 412, code: err412.data.code, requestId: err412.data.requestId };

  // Ca từ chối 428: thiếu header If-Match
  const err428 = await request(
    'PATCH',
    `/api/v1/groups/${scheduledGroupId}/reminders/${reminderV1.id}`,
    428,
    {
      token: ownerToken,
      body: { startsAt: '2026-12-02T14:00:00+07:00' },
      expectedCode: 'PRECONDITION_REQUIRED',
    },
  );
  trace.rejections.missingIfMatch428 = { status: 428, code: err428.data.code, requestId: err428.data.requestId };

  // Ca từ chối 403: member thử PATCH đổi giờ với If-Match hợp lệ
  const errMemberPatch = await request(
    'PATCH',
    `/api/v1/groups/${scheduledGroupId}/reminders/${reminderV1.id}`,
    403,
    {
      token: memberToken,
      extraHeaders: { 'If-Match': '"v2"' },
      body: { startsAt: '2026-12-02T15:00:00+07:00' },
      expectedCode: 'FORBIDDEN',
    },
  );
  trace.rejections.memberPatch403 = {
    status: 403,
    code: errMemberPatch.data.code,
    requestId: errMemberPatch.data.requestId,
  };

  // Xác minh sau 3 ca bị từ chối, lịch trên server vẫn giữ nguyên 11:00 và version 2
  const afterRejections = await request('GET', `/api/v1/groups/${scheduledGroupId}/reminders`, 200, {
    token: ownerToken,
  });
  const stillV2 = afterRejections.data.items.find((r) => r.id === reminderV1.id);
  assert.equal(stillV2.version, 2);
  assertSameInstant(stillV2.startsAt, updatedStartsAt, 'Giờ v2 sau các PATCH bị từ chối');
  assert.equal(stillV2.status, 'active');

  // Owner hủy lịch (If-Match: "v2" -> ETag: "v3", status: "cancelled") -> member đọc lại thấy cancelled
  const cancelledV3 = await request(
    'PATCH',
    `/api/v1/groups/${scheduledGroupId}/reminders/${reminderV1.id}`,
    200,
    {
      token: ownerToken,
      extraHeaders: { 'If-Match': '"v2"' },
      body: { status: 'cancelled' },
    },
  );
  assert.equal(cancelledV3.etag, '"v3"');
  assert.equal(cancelledV3.data.version, 3);
  assert.equal(cancelledV3.data.status, 'cancelled');

  const memberReloadV3 = await request('GET', `/api/v1/groups/${scheduledGroupId}/reminders`, 200, {
    token: memberToken,
  });
  const memberItemV3 = memberReloadV3.data.items.find((r) => r.id === reminderV1.id);
  assert.equal(memberItemV3.version, 3);
  assert.equal(memberItemV3.status, 'cancelled');

  trace.scheduledJourney = {
    groupId: scheduledGroupId,
    triggerMessageId: triggerMsg.data.id,
    runId: scheduledRun.id,
    location: runAccepted.location,
    statusesSeen: scheduledStatuses,
    evidenceMessageIds: scheduledRun.evidenceMessageIds,
    reminderId: reminderV1.id,
    v1StartsAt: reminderV1.startsAt,
    v2StartsAt: patchedV2.data.startsAt,
    v2Etag: patchedV2.etag,
    v3Status: cancelledV3.data.status,
    v3Etag: cancelledV3.etag,
  };

  console.log('[6/7] Chạy nhánh hỏi lại (needs_clarification) trên phòng mới thứ hai...');
  const clarifyRoom = await request('POST', '/api/v1/groups', 201, {
    token: ownerToken,
    body: { name: `W14 Clarify Room ${runTag}` },
  });
  const clarifyGroupId = clarifyRoom.data.id;
  await request('POST', '/api/v1/memberships', 201, {
    token: memberToken,
    body: { inviteCode: clarifyRoom.data.inviteCode },
  });

  const c1 = await request('POST', `/api/v1/groups/${clarifyGroupId}/messages`, 201, {
    token: ownerToken,
    body: { text: 'Họp ngày 02/12/2026 lúc 8h30 nhé?' },
  });
  const c2 = await request('POST', `/api/v1/groups/${clarifyGroupId}/messages`, 201, {
    token: memberToken,
    body: { text: 'Mình chỉ họp được lúc 10h.' },
  });
  const cTrigger = await request('POST', `/api/v1/groups/${clarifyGroupId}/messages`, 201, {
    token: ownerToken,
    body: { text: '@AI nhóm họp lúc nào?' },
  });

  const clarifyAccepted = await request('POST', `/api/v1/groups/${clarifyGroupId}/analysis-runs`, 202, {
    token: ownerToken,
    extraHeaders: { 'Idempotency-Key': `w05-clarify-${randomUUID()}` },
    body: { triggerMessageId: cTrigger.data.id },
  });
  const { run: clarifyRun, statusesSeen: clarifyStatuses } = await pollAnalysisRun(
    ownerToken,
    clarifyAccepted.location,
  );
  assert.equal(clarifyRun.status, 'completed');
  assert.equal(clarifyRun.outcome, 'needs_clarification');
  assert.equal(clarifyRun.reminderId, null);
  assert.ok(typeof clarifyRun.question === 'string' && clarifyRun.question.trim().length > 0);
  assert.ok(clarifyRun.evidenceMessageIds.includes(c1.data.id));
  assert.ok(clarifyRun.evidenceMessageIds.includes(c2.data.id));

  const clarifyMessages = await request('GET', `/api/v1/groups/${clarifyGroupId}/messages?limit=50`, 200, {
    token: memberToken,
  });
  const aiMessages = clarifyMessages.data.items.filter((msg) => msg.senderType === 'ai');
  assert.equal(aiMessages.length, 1, 'Nhánh needs_clarification phải đăng đúng 1 tin câu hỏi senderType=ai');
  assert.equal(aiMessages[0].text.trim(), clarifyRun.question.trim());

  const clarifyReminders = await request('GET', `/api/v1/groups/${clarifyGroupId}/reminders`, 200, {
    token: memberToken,
  });
  assert.equal(clarifyReminders.data.items.length, 0, 'Nhánh needs_clarification không được tạo thẻ lịch nào');

  trace.clarificationJourney = {
    groupId: clarifyGroupId,
    triggerMessageId: cTrigger.data.id,
    runId: clarifyRun.id,
    location: clarifyAccepted.location,
    statusesSeen: clarifyStatuses,
    evidenceMessageIds: clarifyRun.evidenceMessageIds,
    question: clarifyRun.question,
    aiMessageId: aiMessages[0].id,
    remindersCount: clarifyReminders.data.items.length,
  };

  console.log('[7/7] Kiểm tra outsider bị chặn 403 FORBIDDEN trên tất cả tuyến phòng...');
  const outGroup = await request('GET', `/api/v1/groups/${scheduledGroupId}`, 403, {
    token: outsiderToken,
    expectedCode: 'FORBIDDEN',
  });
  const outMessages = await request('GET', `/api/v1/groups/${scheduledGroupId}/messages`, 403, {
    token: outsiderToken,
    expectedCode: 'FORBIDDEN',
  });
  const outRun = await request('POST', `/api/v1/groups/${scheduledGroupId}/analysis-runs`, 403, {
    token: outsiderToken,
    extraHeaders: { 'Idempotency-Key': `w05-out-${randomUUID()}` },
    body: { triggerMessageId: triggerMsg.data.id },
    expectedCode: 'FORBIDDEN',
  });
  const outReminders = await request('GET', `/api/v1/groups/${scheduledGroupId}/reminders`, 403, {
    token: outsiderToken,
    expectedCode: 'FORBIDDEN',
  });
  const outPatch = await request(
    'PATCH',
    `/api/v1/groups/${scheduledGroupId}/reminders/${reminderV1.id}`,
    403,
    {
      token: outsiderToken,
      extraHeaders: { 'If-Match': '"v3"' },
      body: { status: 'cancelled' },
      expectedCode: 'FORBIDDEN',
    },
  );

  trace.rejections.outsider403 = {
    getGroupRequestId: outGroup.data.requestId,
    getMessagesRequestId: outMessages.data.requestId,
    createRunRequestId: outRun.data.requestId,
    listRemindersRequestId: outReminders.data.requestId,
    patchReminderRequestId: outPatch.data.requestId,
  };
  if (extraApiChecks) {
    await extraApiChecks({ trace, request, pollAnalysisRun, ownerToken });
  }
  trace.finishedAt = new Date().toISOString();
  return trace;
}

async function main() {
  const config = parseArgs(process.argv.slice(2));
  const trace = await runLiveJourney(config);

  if (config.reportPath) {
    writeFileSync(config.reportPath, `${JSON.stringify(trace, null, 2)}\n`, 'utf8');
    console.log(`Đã xuất báo cáo JSON trace tại: ${config.reportPath}`);
  }

  console.log('=== TỔNG HỢP ID ĐỐI CHIẾU W05/N06 ===');
  console.log(JSON.stringify(trace, null, 2));
  console.log(
    `PASS W14 Web Live E2E (runTag=${trace.runTag}): owner/member/outsider, scheduled (v1->v2->v3), clarification (1 AI msg, 0 reminders), và các ca từ chối 401/403/409/412/428 đều khớp hợp đồng.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('FAIL W14 Web Live E2E:', err?.message || err);
    process.exitCode = 1;
  });
}
