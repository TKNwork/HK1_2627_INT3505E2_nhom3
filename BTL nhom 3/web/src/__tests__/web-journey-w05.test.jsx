import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App.jsx';
import { saveStoredSession } from '../api/client.js';

const DEMO_PASSWORD = 'SmartSchedule-demo-13';

const OWNER_USER = {
  id: '11111111-1111-4111-8111-111111111111',
  displayName: 'Chủ phòng demo',
  email: 'owner@smartschedule.example.com',
  systemRole: 'user',
  status: 'active',
};

const MEMBER_USER = {
  id: '22222222-2222-4222-8222-222222222222',
  displayName: 'Thành viên demo',
  email: 'member@smartschedule.example.com',
  systemRole: 'user',
  status: 'active',
};

const OUTSIDER_USER = {
  id: '33333333-3333-4333-8333-333333333333',
  displayName: 'Người ngoài phòng',
  email: 'outsider@smartschedule.example.com',
  systemRole: 'user',
  status: 'active',
};

const STRONG_ETAG_PATTERN = /^"v([1-9][0-9]*)"$/;
const OFFSET_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/**
 * Mô phỏng trọn vẹn Core + AI theo hợp đồng OpenAPI Tuần 13–14 cho diễn tập UI W05 (#58):
 * - 3 tài khoản độc lập (owner, member, outsider) đăng nhập thật qua POST /api/v1/sessions
 * - Tạo phòng mới (POST /groups), tham gia bằng mã mời (POST /memberships), thêm bằng userId
 * - Gửi/đọc tin nhắn, gọi @AI (POST/GET analysis-runs với queued -> processing -> completed)
 *   hỗ trợ cả nhánh scheduled (tạo Reminder thật) và nhánh needs_clarification (Core tự đăng 1 tin AI)
 * - Xem/đổi/hủy lịch (GET/PATCH reminders với If-Match ETag mạnh, 403/412/428/422)
 */
function createFullJourneyMockServer() {
  let seqId = 100;
  const nextUuid = (prefix = '58000000') => {
    seqId += 1;
    return `${prefix}-0000-4000-8000-${String(seqId).padStart(12, '0')}`;
  };

  const users = new Map([
    [OWNER_USER.id, OWNER_USER],
    [MEMBER_USER.id, MEMBER_USER],
    [OUTSIDER_USER.id, OUTSIDER_USER],
  ]);
  const usersByEmail = new Map([
    [OWNER_USER.email, OWNER_USER],
    [MEMBER_USER.email, MEMBER_USER],
    [OUTSIDER_USER.email, OUTSIDER_USER],
  ]);

  const tokens = new Map();
  const groups = new Map();
  const memberships = [];
  const messagesByGroup = new Map();
  const remindersByGroup = new Map();
  const analysisRuns = new Map();
  const idempotencyStore = new Map();
  const recordedRequests = [];
  let reqCounter = 0;

  function jsonResponse(status, body, extraHeaders = {}) {
    return new Response(body === null ? null : JSON.stringify(body), {
      status,
      headers: {
        ...(body === null ? {} : { 'Content-Type': 'application/json' }),
        ...extraHeaders,
      },
    });
  }

  function errorResponse(status, code, message) {
    return jsonResponse(status, {
      code,
      message,
      requestId: `req-w05-${++reqCounter}`,
    });
  }

  function authenticate(headers) {
    const auth = headers.get('Authorization') || headers.get('authorization') || '';
    const match = /^Bearer\s+(.+)$/i.exec(auth);
    if (!match) return null;
    const userId = tokens.get(match[1]);
    return userId ? users.get(userId) : null;
  }

  function findMembership(groupId, userId) {
    return memberships.find((m) => m.groupId === groupId && m.userId === userId) || null;
  }

  function analyzeConversation(groupId, triggerMessageId) {
    const userMessages = (messagesByGroup.get(groupId) || []).filter(
      (msg) => msg.senderType === 'user',
    );
    const hasResolvedConfirmation = userMessages.some((msg) => /chốt\s*10h/i.test(msg.text));
    if (hasResolvedConfirmation) {
      const confirmMsg = userMessages.find((msg) => /chốt\s*10h/i.test(msg.text));
      return {
        outcome: 'scheduled',
        evidenceMessageIds: [confirmMsg.id],
        reminderDraft: {
          title: 'Họp nhóm',
          startsAt: '2026-12-02T10:00:00+07:00',
          timezone: 'Asia/Ho_Chi_Minh',
          location: null,
          leadMinutes: 15,
        },
        question: null,
      };
    }

    const proposal830 = userMessages.find((msg) => /8h30/i.test(msg.text));
    const proposal10 = userMessages.find((msg) => /10h/i.test(msg.text) && msg.id !== triggerMessageId);
    if (proposal830 && proposal10) {
      return {
        outcome: 'needs_clarification',
        evidenceMessageIds: [proposal830.id, proposal10.id],
        reminderDraft: null,
        question: 'Nhóm chọn họp lúc 8h30 hay 10h ngày 02/12?',
      };
    }

    return {
      outcome: 'no_action',
      evidenceMessageIds: [],
      reminderDraft: null,
      question: null,
    };
  }

  const fetchMock = vi.fn(async (input, init = {}) => {
    const rawUrl = typeof input === 'string' ? input : input.url;
    const url = new URL(rawUrl, 'http://localhost:5173');
    const method = (init.method || 'GET').toUpperCase();
    const headers = new Headers(init.headers || {});
    const body = init.body ? JSON.parse(init.body) : null;

    const record = {
      method,
      path: `${url.pathname}${url.search}`,
      headers: Object.fromEntries(headers.entries()),
      body,
      responseStatus: null,
      responseBody: null,
      responseEtag: null,
      responseLocation: null,
    };
    recordedRequests.push(record);

    const finalize = (response, parsedBody = null) => {
      record.responseStatus = response.status;
      record.responseBody = parsedBody;
      record.responseEtag = response.headers.get('etag');
      record.responseLocation = response.headers.get('location');
      return response;
    };

    // Đăng nhập độc lập theo từng tài khoản
    if (url.pathname === '/api/v1/sessions' && method === 'POST') {
      const user = usersByEmail.get(body?.email);
      if (!user || body?.password !== DEMO_PASSWORD) {
        return finalize(errorResponse(401, 'UNAUTHENTICATED', 'Email hoặc mật khẩu không đúng.'));
      }
      const accessToken = `tok-${user.id.slice(0, 8)}-${++reqCounter}`;
      tokens.set(accessToken, user.id);
      const sessionPayload = {
        accessToken,
        tokenType: 'Bearer',
        expiresIn: 900,
        user,
      };
      return finalize(jsonResponse(201, sessionPayload), sessionPayload);
    }

    if (url.pathname === '/api/v1/sessions/current' && method === 'DELETE') {
      return finalize(jsonResponse(204, null));
    }

    if (url.pathname === '/api/v1/sessions/refresh' && method === 'POST') {
      return finalize(errorResponse(401, 'UNAUTHENTICATED', 'Cookie refreshToken không hợp lệ.'));
    }

    const actor = authenticate(headers);
    if (!actor) {
      return finalize(errorResponse(401, 'UNAUTHENTICATED', 'Thiếu hoặc sai access token.'));
    }

    if (url.pathname === '/api/v1/me' && method === 'GET') {
      return finalize(jsonResponse(200, actor), actor);
    }

    if (url.pathname === '/api/v1/me/groups' && method === 'GET') {
      const items = memberships
        .filter((m) => m.userId === actor.id)
        .map((m) => {
          const g = groups.get(m.groupId);
          return {
            id: g.id,
            name: g.name,
            myRole: m.role,
            ...(m.role === 'owner' ? { inviteCode: g.inviteCode } : {}),
          };
        });
      const payload = { items, nextCursor: null };
      return finalize(jsonResponse(200, payload), payload);
    }

    if (url.pathname === '/api/v1/groups' && method === 'POST') {
      const name = typeof body?.name === 'string' ? body.name.trim() : '';
      if (!name) {
        return finalize(errorResponse(422, 'VALIDATION_ERROR', 'Tên phòng không được rỗng.'));
      }
      const groupId = nextUuid('58aa0000');
      const inviteCode = `inv-${groupId.slice(-6)}`;
      const createdGroup = { id: groupId, name, inviteCode, lastSeq: 0 };
      groups.set(groupId, createdGroup);
      messagesByGroup.set(groupId, []);
      remindersByGroup.set(groupId, []);
      memberships.push({
        id: nextUuid('58bb0000'),
        groupId,
        userId: actor.id,
        role: 'owner',
        joinedAt: new Date().toISOString(),
      });
      const payload = { id: groupId, name, myRole: 'owner', inviteCode };
      return finalize(jsonResponse(201, payload), payload);
    }

    if (url.pathname === '/api/v1/memberships' && method === 'POST') {
      const inviteCode = typeof body?.inviteCode === 'string' ? body.inviteCode.trim() : '';
      const targetGroup = Array.from(groups.values()).find((g) => g.inviteCode === inviteCode);
      if (!targetGroup) {
        return finalize(errorResponse(404, 'NOT_FOUND', 'Không tìm thấy mã mời.'));
      }
      if (findMembership(targetGroup.id, actor.id)) {
        return finalize(errorResponse(409, 'CONFLICT', 'Tài khoản đã tham gia phòng.'));
      }
      const membership = {
        id: nextUuid('58bb0000'),
        groupId: targetGroup.id,
        userId: actor.id,
        role: 'member',
        joinedAt: new Date().toISOString(),
        displayName: actor.displayName,
      };
      memberships.push(membership);
      return finalize(jsonResponse(201, membership), membership);
    }

    const groupMatch = /^\/api\/v1\/groups\/([^/]+)$/.exec(url.pathname);
    if (groupMatch && method === 'GET') {
      const groupId = decodeURIComponent(groupMatch[1]);
      const g = groups.get(groupId);
      if (!g) {
        return finalize(errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.'));
      }
      const m = findMembership(groupId, actor.id);
      if (!m) {
        return finalize(
          errorResponse(403, 'FORBIDDEN', 'Cần vai trò user và tư cách thành viên trong phòng.'),
        );
      }
      const payload = {
        id: g.id,
        name: g.name,
        myRole: m.role,
        ...(m.role === 'owner' ? { inviteCode: g.inviteCode } : {}),
      };
      return finalize(jsonResponse(200, payload), payload);
    }

    const membersMatch = /^\/api\/v1\/groups\/([^/]+)\/memberships$/.exec(url.pathname);
    if (membersMatch && method === 'GET') {
      const groupId = decodeURIComponent(membersMatch[1]);
      if (!groups.has(groupId)) {
        return finalize(errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.'));
      }
      if (!findMembership(groupId, actor.id)) {
        return finalize(errorResponse(403, 'FORBIDDEN', 'Bạn không phải thành viên phòng.'));
      }
      const items = memberships
        .filter((m) => m.groupId === groupId)
        .map((m) => ({
          ...m,
          displayName: users.get(m.userId)?.displayName || 'Người dùng ứng dụng',
        }));
      const payload = { items, nextCursor: null };
      return finalize(jsonResponse(200, payload), payload);
    }

    if (membersMatch && method === 'POST') {
      const groupId = decodeURIComponent(membersMatch[1]);
      if (!groups.has(groupId)) {
        return finalize(errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.'));
      }
      const m = findMembership(groupId, actor.id);
      if (!m || m.role !== 'owner') {
        return finalize(
          errorResponse(403, 'FORBIDDEN', 'Chỉ chủ phòng được thêm thành viên vào phòng.'),
        );
      }
      const targetUser = users.get(body?.userId);
      if (!targetUser) {
        return finalize(errorResponse(404, 'NOT_FOUND', 'Không tìm thấy người dùng đích.'));
      }
      if (findMembership(groupId, targetUser.id)) {
        return finalize(errorResponse(409, 'CONFLICT', 'Người dùng đã là thành viên phòng.'));
      }
      const created = {
        id: nextUuid('58bb0000'),
        groupId,
        userId: targetUser.id,
        role: 'member',
        joinedAt: new Date().toISOString(),
        displayName: targetUser.displayName,
      };
      memberships.push(created);
      return finalize(jsonResponse(201, created), created);
    }

    const messagesMatch = /^\/api\/v1\/groups\/([^/]+)\/messages$/.exec(url.pathname);
    if (messagesMatch && method === 'GET') {
      const groupId = decodeURIComponent(messagesMatch[1]);
      if (!groups.has(groupId)) {
        return finalize(errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.'));
      }
      if (!findMembership(groupId, actor.id)) {
        return finalize(errorResponse(403, 'FORBIDDEN', 'Bạn không phải thành viên phòng.'));
      }
      const afterSeq = Number(url.searchParams.get('after') || 0);
      const limit = Number(url.searchParams.get('limit') || 20);
      const filtered = (messagesByGroup.get(groupId) || [])
        .filter((msg) => msg.seq > afterSeq)
        .toSorted((a, b) => a.seq - b.seq);
      const pageItems = filtered.slice(0, limit);
      const nextCursor = filtered.length > limit ? String(pageItems.at(-1).seq) : null;
      const payload = { items: pageItems, nextCursor };
      return finalize(jsonResponse(200, payload), payload);
    }

    if (messagesMatch && method === 'POST') {
      const groupId = decodeURIComponent(messagesMatch[1]);
      const g = groups.get(groupId);
      if (!g) {
        return finalize(errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.'));
      }
      if (!findMembership(groupId, actor.id)) {
        return finalize(errorResponse(403, 'FORBIDDEN', 'Bạn không phải thành viên phòng.'));
      }
      const text = typeof body?.text === 'string' ? body.text.trim() : '';
      if (!text) {
        return finalize(errorResponse(422, 'VALIDATION_ERROR', 'Nội dung tin nhắn không hợp lệ.'));
      }
      g.lastSeq += 1;
      const msg = {
        id: nextUuid('58cc0000'),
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
      return finalize(jsonResponse(201, msg), msg);
    }

    const createRunMatch = /^\/api\/v1\/groups\/([^/]+)\/analysis-runs$/.exec(url.pathname);
    if (createRunMatch && method === 'POST') {
      const groupId = decodeURIComponent(createRunMatch[1]);
      const g = groups.get(groupId);
      if (!g) {
        return finalize(errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.'));
      }
      if (!findMembership(groupId, actor.id)) {
        return finalize(errorResponse(403, 'FORBIDDEN', 'Bạn không phải thành viên phòng.'));
      }
      const idemKey = headers.get('idempotency-key')?.trim();
      if (!idemKey || idemKey.length > 128) {
        return finalize(errorResponse(422, 'VALIDATION_ERROR', 'Thiếu header Idempotency-Key.'));
      }
      const triggerId = body?.triggerMessageId;
      const groupMsgs = messagesByGroup.get(groupId) || [];
      if (!groupMsgs.some((m) => m.id === triggerId && m.senderType === 'user')) {
        return finalize(errorResponse(422, 'VALIDATION_ERROR', 'triggerMessageId không hợp lệ.'));
      }

      const scopeKey = `${actor.id}:${groupId}:${idemKey}`;
      const serializedPayload = JSON.stringify({
        triggerMessageId: triggerId,
        focusMessageId: body?.focusMessageId || null,
      });
      if (idempotencyStore.has(scopeKey)) {
        const existing = idempotencyStore.get(scopeKey);
        if (existing.serializedPayload !== serializedPayload) {
          return finalize(
            errorResponse(409, 'CONFLICT', 'Trùng Idempotency-Key với payload khác.'),
          );
        }
        const location = `/api/v1/groups/${groupId}/analysis-runs/${existing.runId}`;
        const payload = { id: existing.runId, status: 'queued' };
        return finalize(jsonResponse(202, payload, { Location: location }), payload);
      }

      const runId = nextUuid('58dd0000');
      const analysis = analyzeConversation(groupId, triggerId);
      let reminderId = null;

      if (analysis.outcome === 'scheduled' && analysis.reminderDraft) {
        reminderId = nextUuid('58ee0000');
        remindersByGroup.get(groupId).push({
          id: reminderId,
          groupId,
          ...analysis.reminderDraft,
          status: 'active',
          version: 1,
        });
      } else if (analysis.outcome === 'needs_clarification' && analysis.question) {
        g.lastSeq += 1;
        messagesByGroup.get(groupId).push({
          id: nextUuid('58cf0000'),
          groupId,
          senderType: 'ai',
          senderId: null,
          senderDisplayName: 'Trợ lý AI',
          text: analysis.question,
          replyToId: triggerId,
          seq: g.lastSeq,
          sentAt: new Date().toISOString(),
        });
      }

      analysisRuns.set(runId, {
        groupId,
        pollCount: 0,
        finalRun: {
          id: runId,
          status: 'completed',
          outcome: analysis.outcome,
          evidenceMessageIds: analysis.evidenceMessageIds,
          reminderId,
          question: analysis.question,
          errorCode: null,
        },
      });
      idempotencyStore.set(scopeKey, { runId, serializedPayload });

      const location = `/api/v1/groups/${groupId}/analysis-runs/${runId}`;
      const accepted = { id: runId, status: 'queued' };
      return finalize(jsonResponse(202, accepted, { Location: location }), accepted);
    }

    const getRunMatch = /^\/api\/v1\/groups\/([^/]+)\/analysis-runs\/([^/]+)$/.exec(url.pathname);
    if (getRunMatch && method === 'GET') {
      const groupId = decodeURIComponent(getRunMatch[1]);
      const runId = decodeURIComponent(getRunMatch[2]);
      if (!findMembership(groupId, actor.id)) {
        return finalize(errorResponse(403, 'FORBIDDEN', 'Bạn không phải thành viên phòng.'));
      }
      const entry = analysisRuns.get(runId);
      if (!entry || entry.groupId !== groupId) {
        return finalize(errorResponse(404, 'NOT_FOUND', 'Không tìm thấy lần phân tích.'));
      }
      entry.pollCount += 1;
      if (entry.pollCount === 1) {
        const processing = {
          id: runId,
          status: 'processing',
          outcome: null,
          evidenceMessageIds: [],
          reminderId: null,
          question: null,
          errorCode: null,
        };
        return finalize(jsonResponse(200, processing), processing);
      }
      return finalize(jsonResponse(200, entry.finalRun), entry.finalRun);
    }

    const listRemindersMatch = /^\/api\/v1\/groups\/([^/]+)\/reminders$/.exec(url.pathname);
    if (listRemindersMatch && method === 'GET') {
      const groupId = decodeURIComponent(listRemindersMatch[1]);
      if (!groups.has(groupId)) {
        return finalize(errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.'));
      }
      if (!findMembership(groupId, actor.id)) {
        return finalize(errorResponse(403, 'FORBIDDEN', 'Bạn không phải thành viên phòng.'));
      }
      const statusParam = url.searchParams.get('status');
      const items = (remindersByGroup.get(groupId) || [])
        .filter((r) => !statusParam || r.status === statusParam)
        .toSorted((a, b) => {
          const diff = Date.parse(a.startsAt) - Date.parse(b.startsAt);
          return diff !== 0 ? diff : a.id.localeCompare(b.id);
        })
        .map((r) => ({ ...r }));
      const payload = { items, nextCursor: null };
      return finalize(jsonResponse(200, payload), payload);
    }

    const patchReminderMatch = /^\/api\/v1\/groups\/([^/]+)\/reminders\/([^/]+)$/.exec(
      url.pathname,
    );
    if (patchReminderMatch && method === 'PATCH') {
      const groupId = decodeURIComponent(patchReminderMatch[1]);
      const reminderId = decodeURIComponent(patchReminderMatch[2]);
      const m = findMembership(groupId, actor.id);
      if (!m || m.role !== 'owner') {
        return finalize(
          errorResponse(403, 'FORBIDDEN', 'Chỉ chủ phòng được đổi giờ hoặc hủy lịch.'),
        );
      }
      const ifMatch = headers.get('if-match');
      if (!ifMatch) {
        return finalize(errorResponse(428, 'PRECONDITION_REQUIRED', 'Yêu cầu cần header If-Match.'));
      }
      const etagMatch = STRONG_ETAG_PATTERN.exec(ifMatch.trim());
      if (!etagMatch) {
        return finalize(errorResponse(422, 'VALIDATION_ERROR', 'Header If-Match không hợp lệ.'));
      }
      const target = (remindersByGroup.get(groupId) || []).find((r) => r.id === reminderId);
      if (!target) {
        return finalize(errorResponse(404, 'NOT_FOUND', 'Không tìm thấy lịch nhắc trong phòng.'));
      }
      const keys = body && typeof body === 'object' ? Object.keys(body) : [];
      const isReschedule =
        keys.length === 1 &&
        keys[0] === 'startsAt' &&
        OFFSET_DATETIME_PATTERN.test(String(body.startsAt || ''));
      const isCancel = keys.length === 1 && keys[0] === 'status' && body.status === 'cancelled';
      if (!isReschedule && !isCancel) {
        return finalize(errorResponse(422, 'VALIDATION_ERROR', 'Payload PATCH không hợp lệ.'));
      }
      const expectedVersion = Number.parseInt(etagMatch[1], 10);
      if (expectedVersion !== target.version) {
        return finalize(errorResponse(412, 'VERSION_MISMATCH', 'Phiên bản lịch đã thay đổi.'));
      }
      if (isReschedule) {
        target.startsAt = body.startsAt;
      } else {
        target.status = 'cancelled';
      }
      target.version += 1;
      const updated = { ...target };
      return finalize(jsonResponse(200, updated, { ETag: `"v${updated.version}"` }), updated);
    }

    return finalize(errorResponse(404, 'NOT_FOUND', `Không hỗ trợ ${method} ${url.pathname}`));
  });

  return {
    fetchMock,
    recordedRequests,
    getGroupReminders(groupId) {
      return (remindersByGroup.get(groupId) || []).map((r) => ({ ...r }));
    },
    getGroupMessages(groupId) {
      return (messagesByGroup.get(groupId) || []).map((m) => ({ ...m }));
    },
    mutateReminderDirectly(groupId, reminderId, patch) {
      const target = (remindersByGroup.get(groupId) || []).find((r) => r.id === reminderId);
      if (target) Object.assign(target, patch);
    },
  };
}

async function loginViaAuthScreen(user, email) {
  const emailInput = await screen.findByLabelText(/Email/i);
  const passwordInput = screen.getByLabelText(/Mật khẩu/i);
  await user.clear(emailInput);
  await user.type(emailInput, email);
  await user.clear(passwordInput);
  await user.type(passwordInput, DEMO_PASSWORD);
  await user.click(screen.getByRole('button', { name: /^Đăng nhập$/i }));
  await screen.findByTestId('authenticated-app');
}

describe('[T14-W05] Issue #58 · Diễn tập hành trình UI đầy đủ 3 phiên (owner, member, outsider)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
    window.history.pushState({}, '', '/');
  });

  it('Hành trình đầy đủ: owner tạo phòng → member tham gia → chat & gọi @AI tạo lịch → owner đổi 10h→11h → refresh khớp runId/reminderId/v2 trên cả owner & member → chặn outsider 403 & member 403', async () => {
    const server = createFullJourneyMockServer();
    vi.stubGlobal('fetch', server.fetchMock);
    const user = userEvent.setup();

    // 1. Owner đăng nhập độc lập qua AuthScreen và tạo phòng mới
    const ownerTab = render(<App analysisPollIntervalMs={15} />);
    await loginViaAuthScreen(user, OWNER_USER.email);

    await user.click(screen.getByTestId('sidebar-room-actions-toggle'));
    await user.type(screen.getByLabelText(/Tạo phòng mới/i), 'Phòng Diễn Tập W05');
    await user.click(screen.getByRole('button', { name: /^Tạo$/i }));

    const inviteBox = await screen.findByTestId('owner-invite-box');
    const inviteCode = inviteBox.querySelector('code').textContent.trim();
    const roomGroupId = /^\/groups\/([^/]+)$/.exec(window.location.pathname)?.[1];
    expect(roomGroupId).toBeTruthy();
    expect(inviteCode).toBeTruthy();

    // Lưu bản sao phiên owner để mô phỏng tải lại trình duyệt (refresh) sau này
    const ownerSessionSnapshot = JSON.parse(window.sessionStorage.getItem('smartschedule.session.v1'));

    // 2. Owner gửi đề xuất 8h30 trước
    const ownerComposer = await screen.findByLabelText(/Nội dung tin nhắn/i);
    await user.type(ownerComposer, 'Họp ngày 02/12/2026 lúc 8h30 nhé?');
    await user.click(screen.getByTestId('send-message-submit'));
    await screen.findByText('Họp ngày 02/12/2026 lúc 8h30 nhé?');
    ownerTab.unmount();

    // 3. Member đăng nhập phiên độc lập, tham gia phòng bằng inviteCode và gửi tin đề xuất 10h
    window.sessionStorage.clear();
    window.history.pushState({}, '', '/');
    const memberTab1 = render(<App analysisPollIntervalMs={15} />);
    await loginViaAuthScreen(user, MEMBER_USER.email);

    await user.click(screen.getByTestId('sidebar-room-actions-toggle'));
    await user.type(screen.getByLabelText(/Tham gia bằng mã mời/i), inviteCode);
    await user.click(screen.getByRole('button', { name: /^Vào$/i }));

    await screen.findByText('Họp ngày 02/12/2026 lúc 8h30 nhé?');
    const memberComposer = screen.getByLabelText(/Nội dung tin nhắn/i);
    await user.type(memberComposer, 'Chuyển sang 10h được không?');
    await user.click(screen.getByTestId('send-message-submit'));
    await screen.findByText('Chuyển sang 10h được không?');

    const memberSessionSnapshot = JSON.parse(window.sessionStorage.getItem('smartschedule.session.v1'));
    expect(memberSessionSnapshot.accessToken).not.toBe(ownerSessionSnapshot.accessToken);
    memberTab1.unmount();

    // 4. Owner quay lại phòng với phiên độc lập, chốt 10h và gọi @AI tạo lịch
    saveStoredSession(ownerSessionSnapshot);
    window.history.pushState({}, '', `/groups/${roomGroupId}`);
    const ownerTab2 = render(<App analysisPollIntervalMs={15} />);

    await screen.findByText('Chuyển sang 10h được không?');
    await user.type(
      screen.getByLabelText(/Nội dung tin nhắn/i),
      'Chốt 10h ngày 02/12, nhắc trước 15 phút.',
    );
    await user.click(screen.getByTestId('send-message-submit'));
    await screen.findByText('Chốt 10h ngày 02/12, nhắc trước 15 phút.');

    await user.type(screen.getByLabelText(/Nội dung tin nhắn/i), '@AI tạo lịch giúp nhóm.');
    await user.click(screen.getByTestId('send-message-submit'));

    // Chờ lần phân tích hoàn tất (scheduled) và đối chiếu runId/reminderId giữa API response và UI
    const runBanner = await screen.findByTestId('ai-run-accepted');
    await waitFor(() => {
      expect(runBanner).toHaveAttribute('data-run-status', 'completed');
      expect(runBanner).toHaveAttribute('data-run-outcome', 'scheduled');
    });

    const completedRunReq = server.recordedRequests.findLast(
      (r) => r.method === 'GET' && /\/analysis-runs\/[^/]+$/.test(r.path) && r.responseBody?.status === 'completed',
    );
    const expectedRunId = completedRunReq.responseBody.id;
    const expectedReminderId = completedRunReq.responseBody.reminderId;
    expect(expectedRunId).toBeTruthy();
    expect(expectedReminderId).toBeTruthy();
    expect(runBanner).toHaveAttribute('data-run-id', expectedRunId);
    expect(within(runBanner).getByTestId('ai-run-reminder-id')).toHaveTextContent(expectedReminderId);

    const cardV1 = await screen.findByTestId(`reminder-card-${expectedReminderId}`);
    expect(within(cardV1).getByTestId('reminder-starts-at')).toHaveTextContent('10:00 · 02/12/2026');
    expect(within(cardV1).getByTestId('reminder-remind-at')).toHaveTextContent('09:45 · 02/12/2026');
    expect(within(cardV1).getByTestId('reminder-version')).toHaveTextContent('v1');
    expect(within(cardV1).getByTestId(`reminder-evidence-${expectedReminderId}`)).toHaveTextContent(
      'Chốt 10h ngày 02/12, nhắc trước 15 phút.',
    );

    // 5. Owner đổi giờ 10:00 -> 11:00 (If-Match: "v1" -> 200 ETag: "v2")
    await user.click(within(cardV1).getByTestId(`reminder-edit-btn-${expectedReminderId}`));
    const editForm = within(cardV1).getByTestId(`reminder-edit-form-${expectedReminderId}`);
    fireEvent.change(within(editForm).getByTestId(`reminder-time-input-${expectedReminderId}`), {
      target: { value: '11:00' },
    });
    await user.click(within(editForm).getByTestId(`reminder-save-btn-${expectedReminderId}`));

    await waitFor(() => {
      expect(within(cardV1).getByTestId('reminder-starts-at')).toHaveTextContent('11:00 · 02/12/2026');
      expect(within(cardV1).getByTestId('reminder-remind-at')).toHaveTextContent('10:45 · 02/12/2026');
      expect(within(cardV1).getByTestId('reminder-version')).toHaveTextContent('v2');
    });

    // 6. Refresh toàn bộ Web của Owner -> đọc lại từ API, vẫn khớp reminderId, 11:00, 10:45, v2
    ownerTab2.unmount();
    saveStoredSession(ownerSessionSnapshot);
    window.history.pushState({}, '', `/groups/${roomGroupId}`);
    const ownerRefreshed = render(<App analysisPollIntervalMs={15} />);

    const cardOwnerAfterRefresh = await screen.findByTestId(`reminder-card-${expectedReminderId}`);
    expect(within(cardOwnerAfterRefresh).getByTestId('reminder-starts-at')).toHaveTextContent(
      '11:00 · 02/12/2026',
    );
    expect(within(cardOwnerAfterRefresh).getByTestId('reminder-remind-at')).toHaveTextContent(
      '10:45 · 02/12/2026',
    );
    expect(within(cardOwnerAfterRefresh).getByTestId('reminder-version')).toHaveTextContent('v2');
    ownerRefreshed.unmount();

    // 7. Member tải lại phòng trên phiên độc lập -> khớp đúng cùng reminderId, 11:00, v2; chỉ xem & bị chặn 403 khi cố thêm thành viên
    saveStoredSession(memberSessionSnapshot);
    window.history.pushState({}, '', `/groups/${roomGroupId}`);
    const memberRefreshed = render(<App analysisPollIntervalMs={15} />);

    const cardMember = await screen.findByTestId(`reminder-card-${expectedReminderId}`);
    expect(within(cardMember).getByTestId('reminder-starts-at')).toHaveTextContent('11:00 · 02/12/2026');
    expect(within(cardMember).getByTestId('reminder-remind-at')).toHaveTextContent('10:45 · 02/12/2026');
    expect(within(cardMember).getByTestId('reminder-version')).toHaveTextContent('v2');
    expect(screen.getByTestId('reminders-readonly-hint')).toBeInTheDocument();
    expect(
      within(cardMember).queryByTestId(`reminder-edit-btn-${expectedReminderId}`),
    ).not.toBeInTheDocument();

    // Ca từ chối 1 (Member): cố thêm outsider bằng userId -> server từ chối 403 FORBIDDEN
    await user.type(screen.getByLabelText(/User ID \(UUID\)/i), OUTSIDER_USER.id);
    await user.click(screen.getByTestId('add-member-submit'));
    const addErr = await screen.findByTestId('add-member-error');
    expect(addErr).toHaveAttribute('data-error-status', '403');
    expect(addErr).toHaveAttribute('data-error-code', 'FORBIDDEN');
    memberRefreshed.unmount();

    // 8. Ca từ chối 2 (Outsider): đăng nhập phiên độc lập và mở thẳng phòng theo groupId -> bị chặn 403 tại server, không rò rỉ dữ liệu
    window.sessionStorage.clear();
    window.history.pushState({}, '', '/');
    render(<App analysisPollIntervalMs={15} />);
    await loginViaAuthScreen(user, OUTSIDER_USER.email);

    await user.click(screen.getByTestId('sidebar-room-actions-toggle'));
    await user.type(screen.getByLabelText(/Mở phòng theo Group ID/i), roomGroupId);
    await user.click(screen.getByRole('button', { name: /^Mở$/i }));

    const roomErr = await screen.findByTestId('chat-error-banner');
    expect(roomErr).toHaveTextContent('403');
    expect(roomErr).toHaveTextContent('FORBIDDEN');
    expect(screen.queryByTestId('reminders-panel')).not.toBeInTheDocument();
    expect(screen.queryByText('Chốt 10h ngày 02/12, nhắc trước 15 phút.')).not.toBeInTheDocument();
    expect(screen.queryByTestId(`reminder-card-${expectedReminderId}`)).not.toBeInTheDocument();
  });

  it('Nhánh hỏi lại (needs_clarification) trên phòng mới: hiện đúng 1 câu hỏi AI, 0 thẻ lịch mới sau refresh, và xử lý từ chối 412 khi sửa bản cũ', async () => {
    const server = createFullJourneyMockServer();
    vi.stubGlobal('fetch', server.fetchMock);
    const user = userEvent.setup();

    // 1. Owner tạo phòng mới thứ hai và gọi @AI trên hội thoại mâu thuẫn 8h30 vs 10h
    const view1 = render(<App analysisPollIntervalMs={15} />);
    await loginViaAuthScreen(user, OWNER_USER.email);

    await user.click(screen.getByTestId('sidebar-room-actions-toggle'));
    await user.type(screen.getByLabelText(/Tạo phòng mới/i), 'Phòng Hỏi Lại W05');
    await user.click(screen.getByRole('button', { name: /^Tạo$/i }));
    await screen.findByTestId('owner-invite-box');
    const clarifyGroupId = /^\/groups\/([^/]+)$/.exec(window.location.pathname)?.[1];
    const ownerSession = JSON.parse(window.sessionStorage.getItem('smartschedule.session.v1'));

    await user.type(
      screen.getByLabelText(/Nội dung tin nhắn/i),
      'Họp ngày 02/12/2026 lúc 8h30 nhé?',
    );
    await user.click(screen.getByTestId('send-message-submit'));
    await screen.findByText('Họp ngày 02/12/2026 lúc 8h30 nhé?');

    await user.type(screen.getByLabelText(/Nội dung tin nhắn/i), 'Mình chỉ họp được lúc 10h.');
    await user.click(screen.getByTestId('send-message-submit'));
    await screen.findByText('Mình chỉ họp được lúc 10h.');

    await user.type(screen.getByLabelText(/Nội dung tin nhắn/i), '@AI nhóm họp lúc nào?');
    await user.click(screen.getByTestId('send-message-submit'));

    const banner = await screen.findByTestId('ai-run-accepted');
    await waitFor(() => {
      expect(banner).toHaveAttribute('data-run-status', 'completed');
      expect(banner).toHaveAttribute('data-run-outcome', 'needs_clarification');
    });

    // Kiểm tra đúng 1 câu hỏi AI trong luồng chat, 2 tin căn cứ và 0 thẻ lịch mới
    await waitFor(() => {
      expect(screen.getAllByText('Nhóm chọn họp lúc 8h30 hay 10h ngày 02/12?')).toHaveLength(1);
    });
    expect(screen.getByTestId('reminders-empty')).toBeInTheDocument();
    expect(server.getGroupReminders(clarifyGroupId)).toHaveLength(0);

    // Refresh Web -> vẫn đúng 1 câu hỏi AI và 0 thẻ lịch
    view1.unmount();
    saveStoredSession(ownerSession);
    window.history.pushState({}, '', `/groups/${clarifyGroupId}`);
    const view2 = render(<App analysisPollIntervalMs={15} />);

    await waitFor(() => {
      expect(screen.getAllByText('Nhóm chọn họp lúc 8h30 hay 10h ngày 02/12?')).toHaveLength(1);
    });
    expect(screen.getByTestId('reminders-empty')).toBeInTheDocument();

    // 2. Sau khi chốt 10h và tạo lịch thành công -> kiểm tra ca từ chối 412 khi phiên bản trên server đã tăng lên v2
    await user.type(
      screen.getByLabelText(/Nội dung tin nhắn/i),
      'Chốt 10h ngày 02/12, nhắc trước 15 phút.',
    );
    await user.click(screen.getByTestId('send-message-submit'));
    await screen.findByText('Chốt 10h ngày 02/12, nhắc trước 15 phút.');

    await user.type(screen.getByLabelText(/Nội dung tin nhắn/i), '@AI tạo lịch chốt nhé.');
    await user.click(screen.getByTestId('send-message-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('ai-run-accepted')).toHaveAttribute('data-run-outcome', 'scheduled');
    });
    const scheduledReminder = server.getGroupReminders(clarifyGroupId)[0];
    const card = await screen.findByTestId(`reminder-card-${scheduledReminder.id}`);
    expect(within(card).getByTestId('reminder-version')).toHaveTextContent('v1');

    // Giả lập một phiên khác đã cập nhật lên 11:00 (v2) trên server trước khi tab này gửi PATCH v1
    server.mutateReminderDirectly(clarifyGroupId, scheduledReminder.id, {
      startsAt: '2026-12-02T11:00:00+07:00',
      version: 2,
    });

    await user.click(within(card).getByTestId(`reminder-edit-btn-${scheduledReminder.id}`));
    const form = within(card).getByTestId(`reminder-edit-form-${scheduledReminder.id}`);
    fireEvent.change(within(form).getByTestId(`reminder-time-input-${scheduledReminder.id}`), {
      target: { value: '14:00' },
    });
    await user.click(within(form).getByTestId(`reminder-save-btn-${scheduledReminder.id}`));

    const conflict = await within(card).findByTestId(`reminder-conflict-${scheduledReminder.id}`);
    expect(conflict).toHaveAttribute('data-error-status', '412');
    expect(conflict).toHaveAttribute('data-error-code', 'VERSION_MISMATCH');
    await waitFor(() => {
      expect(within(card).getByTestId('reminder-starts-at')).toHaveTextContent('11:00 · 02/12/2026');
      expect(within(card).getByTestId('reminder-version')).toHaveTextContent('v2');
    });
    view2.unmount();
  });
});
