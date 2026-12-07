import { findMatchingClarificationMessage } from '../components/ChatPanel.jsx';
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App.jsx';
import { saveStoredSession } from '../api/client.js';

const OWNER_USER = {
  id: '11111111-1111-4111-8111-111111111111',
  displayName: 'Chủ phòng demo',
  email: 'owner@smartschedule.example.com',
  password: 'SmartSchedule-demo-14',
  systemRole: 'user',
  status: 'active',
};

const MEMBER_USER = {
  id: '22222222-2222-4222-8222-222222222222',
  displayName: 'Thành viên demo',
  email: 'member@smartschedule.example.com',
  password: 'SmartSchedule-demo-14',
  systemRole: 'user',
  status: 'active',
};

const GROUP_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const GROUP_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

// Fixture 1 từ services/ai/samples/resolved.{request,response}.json
const RESOLVED_FIXTURE_MESSAGES = [
  {
    id: '11000000-0000-4000-8000-000000000001',
    groupId: GROUP_A,
    senderType: 'user',
    senderId: OWNER_USER.id,
    text: 'Họp ngày 02/12/2026 lúc 8h30 nhé?',
    replyToId: null,
    seq: 1,
    sentAt: '2026-12-01T09:00:00+07:00',
  },
  {
    id: '11000000-0000-4000-8000-000000000002',
    groupId: GROUP_A,
    senderType: 'user',
    senderId: MEMBER_USER.id,
    text: 'Chuyển sang 10h được không?',
    replyToId: null,
    seq: 2,
    sentAt: '2026-12-01T09:02:00+07:00',
  },
  {
    id: '11000000-0000-4000-8000-000000000003',
    groupId: GROUP_A,
    senderType: 'user',
    senderId: OWNER_USER.id,
    text: 'Chốt 10h ngày 02/12, nhắc trước 15 phút.',
    replyToId: null,
    seq: 3,
    sentAt: '2026-12-01T09:05:00+07:00',
  },
];

// Fixture 2 từ services/ai/samples/clarify.{request,response}.json
const CLARIFY_FIXTURE_MESSAGES = [
  {
    id: '22000000-0000-4000-8000-000000000001',
    groupId: GROUP_A,
    senderType: 'user',
    senderId: OWNER_USER.id,
    text: 'Họp ngày 02/12/2026 lúc 8h30 nhé?',
    replyToId: null,
    seq: 1,
    sentAt: '2026-12-01T09:00:00+07:00',
  },
  {
    id: '22000000-0000-4000-8000-000000000002',
    groupId: GROUP_A,
    senderType: 'user',
    senderId: MEMBER_USER.id,
    text: 'Mình chỉ họp được lúc 10h.',
    replyToId: null,
    seq: 2,
    sentAt: '2026-12-01T09:02:00+07:00',
  },
];

const CLARIFY_QUESTION = 'Nhóm chọn họp lúc 8h30 hay 10h ngày 02/12?';

function createDeferred() {
  return Promise.withResolvers();
}

function sleep(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/**
 * Mô phỏng Core API đầy đủ cho T14-W03 (#56):
 * - Auth (2 tài khoản: owner & member dùng chung phòng A, owner có thêm phòng B)
 * - Messages với phân trang after/limit theo seq tăng dần
 * - POST/GET analysis-runs (C02/C03):
 *     * scheduled -> tạo 1 Reminder thật trên server & trả reminderId + evidenceMessageIds
 *     * needs_clarification -> Core tự đăng đúng 1 tin senderType='ai' vào phòng & trả question
 *     * no_action -> không tạo Reminder và không đăng tin AI
 * - GET /groups/{groupId}/reminders (C04): lọc status, sắp startsAt rồi id, phân trang cursor/limit
 */
function createMockW03CoreServer({
  initialMessagesA = [],
  initialMessagesB = [],
  initialRemindersA = [],
  initialRemindersB = [],
  remindersPageSize = 20,
  onCreateAnalysisRun = null,
} = {}) {
  let idCounter = 500;
  const nextUuid = (prefix = '83000000') => {
    idCounter += 1;
    return `${prefix}-0000-4000-8000-${String(idCounter).padStart(12, '0')}`;
  };

  const users = new Map([
    [OWNER_USER.id, OWNER_USER],
    [MEMBER_USER.id, MEMBER_USER],
  ]);
  const tokens = new Map([
    ['tok-owner-w03', OWNER_USER.id],
    ['tok-member-w03', MEMBER_USER.id],
  ]);

  const groups = new Map([
    [
      GROUP_A,
      {
        id: GROUP_A,
        name: 'Phòng Đồ Án A',
        inviteCode: 'inv-room-a',
        lastSeq: initialMessagesA.reduce((max, m) => Math.max(max, m.seq), 0),
      },
    ],
    [
      GROUP_B,
      {
        id: GROUP_B,
        name: 'Phòng Dự Án B',
        inviteCode: 'inv-room-b',
        lastSeq: initialMessagesB.reduce((max, m) => Math.max(max, m.seq), 0),
      },
    ],
  ]);

  const memberships = [
    {
      id: '90000000-0000-4000-8000-000000000001',
      groupId: GROUP_A,
      userId: OWNER_USER.id,
      role: 'owner',
      joinedAt: '2026-12-01T08:00:00+07:00',
    },
    {
      id: '90000000-0000-4000-8000-000000000002',
      groupId: GROUP_A,
      userId: MEMBER_USER.id,
      role: 'member',
      joinedAt: '2026-12-01T08:05:00+07:00',
    },
    {
      id: '90000000-0000-4000-8000-000000000003',
      groupId: GROUP_B,
      userId: OWNER_USER.id,
      role: 'owner',
      joinedAt: '2026-12-01T08:10:00+07:00',
    },
  ];

  const messagesByGroup = new Map([
    [GROUP_A, [...initialMessagesA]],
    [GROUP_B, [...initialMessagesB]],
  ]);

  const remindersByGroup = new Map([
    [GROUP_A, [...initialRemindersA]],
    [GROUP_B, [...initialRemindersB]],
  ]);

  const runQueues = new Map();
  const recordedRequests = [];
  const deferredRemindersByGroup = new Map();

  function jsonResponse(status, body, extraHeaders = {}) {
    return new Response(body === null ? null : JSON.stringify(body), {
      status,
      headers: {
        ...(body === null ? {} : { 'Content-Type': 'application/json' }),
        ...extraHeaders,
      },
    });
  }

  function errorResponse(status, code, message, requestId = 'req-mock-w03') {
    return jsonResponse(status, { code, message, requestId });
  }

  function publicUser(u) {
    return {
      id: u.id,
      displayName: u.displayName,
      email: u.email,
      systemRole: u.systemRole,
      status: u.status,
    };
  }

  function requireUser(headers) {
    const auth = headers.get('Authorization') || '';
    if (!auth.startsWith('Bearer ')) return null;
    const uid = tokens.get(auth.slice('Bearer '.length));
    return uid ? users.get(uid) || null : null;
  }

  function appendAiMessage(gid, { text, replyToId = null }) {
    const group = groups.get(gid);
    const list = messagesByGroup.get(gid) || [];
    group.lastSeq += 1;
    const aiMsg = {
      id: nextUuid('61000000'),
      groupId: gid,
      senderType: 'ai',
      senderId: null,
      senderDisplayName: 'Trợ lý AI',
      text,
      replyToId,
      seq: group.lastSeq,
      sentAt: '2026-12-01T09:10:00+07:00',
    };
    list.push(aiMsg);
    messagesByGroup.set(gid, list);
    return aiMsg;
  }

  function addReminder(gid, reminder) {
    const list = remindersByGroup.get(gid) || [];
    const saved = {
      id: reminder.id || nextUuid('33000000'),
      groupId: gid,
      title: reminder.title,
      startsAt: reminder.startsAt,
      timezone: reminder.timezone || 'Asia/Ho_Chi_Minh',
      location: reminder.location ?? null,
      leadMinutes: reminder.leadMinutes ?? 15,
      status: reminder.status || 'active',
      version: reminder.version ?? 1,
    };
    list.push(saved);
    remindersByGroup.set(gid, list);
    return saved;
  }

  async function fetchHandler(input, init = {}) {
    const rawUrl = typeof input === 'string' ? input : input.url;
    expect(rawUrl.startsWith('/api/v1/')).toBe(true);

    const url = new URL(rawUrl, 'http://localhost');
    const path = url.pathname.slice('/api/v1'.length);
    const method = (init.method || 'GET').toUpperCase();
    const headers = new Headers(init.headers || {});
    const body = init.body ? JSON.parse(init.body) : null;

    const record = {
      order: recordedRequests.length + 1,
      method,
      rawUrl,
      path,
      search: url.search,
      authorization: headers.get('Authorization'),
      signal: init.signal || null,
      body,
    };
    recordedRequests.push(record);

    if (method === 'POST' && path === '/sessions') {
      const user = Array.from(users.values()).find(
        (u) => u.email === body?.email?.toLowerCase() && u.password === body?.password,
      );
      if (!user) return errorResponse(401, 'UNAUTHENTICATED', 'Sai thông tin đăng nhập.');
      const token = user.id === OWNER_USER.id ? 'tok-owner-w03' : 'tok-member-w03';
      return jsonResponse(201, {
        accessToken: token,
        tokenType: 'Bearer',
        expiresIn: 900,
        user: publicUser(user),
      });
    }

    if (method === 'DELETE' && path === '/sessions/current') {
      return jsonResponse(204, null);
    }

    const caller = requireUser(headers);
    if (!caller) {
      return errorResponse(401, 'UNAUTHENTICATED', 'Phiên không hợp lệ.');
    }

    if (method === 'GET' && path === '/me') {
      return jsonResponse(200, publicUser(caller));
    }

    if (method === 'GET' && path === '/me/groups') {
      const items = memberships
        .filter((m) => m.userId === caller.id)
        .map((m) => {
          const g = groups.get(m.groupId);
          return {
            id: g.id,
            name: g.name,
            myRole: m.role,
            ...(m.role === 'owner' ? { inviteCode: g.inviteCode } : {}),
          };
        });
      return jsonResponse(200, { items, nextCursor: null });
    }

    const groupMatch = /^\/groups\/([^/]+)$/.exec(path);
    if (method === 'GET' && groupMatch) {
      const gid = decodeURIComponent(groupMatch[1]);
      const g = groups.get(gid);
      const m = memberships.find((item) => item.groupId === gid && item.userId === caller.id);
      if (!g) return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.');
      if (!m) return errorResponse(403, 'FORBIDDEN', 'Không phải thành viên phòng.');
      return jsonResponse(200, {
        id: g.id,
        name: g.name,
        myRole: m.role,
        ...(m.role === 'owner' ? { inviteCode: g.inviteCode } : {}),
      });
    }

    const membersMatch = /^\/groups\/([^/]+)\/memberships$/.exec(path);
    if (method === 'GET' && membersMatch) {
      const gid = decodeURIComponent(membersMatch[1]);
      const items = memberships
        .filter((m) => m.groupId === gid)
        .map((m) => ({
          ...m,
          displayName: users.get(m.userId)?.displayName || 'Người dùng ứng dụng',
        }));
      return jsonResponse(200, { items, nextCursor: null });
    }

    const messagesMatch = /^\/groups\/([^/]+)\/messages$/.exec(path);
    if (messagesMatch) {
      const gid = decodeURIComponent(messagesMatch[1]);
      const group = groups.get(gid);
      if (!group) return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.');
      const list = messagesByGroup.get(gid) || [];

      if (method === 'GET') {
        const afterParam = url.searchParams.get('after');
        const limit = Number(url.searchParams.get('limit') || '20');
        const afterSeq = afterParam ? Number(afterParam) : 0;
        const filtered = list.filter((m) => m.seq > afterSeq);
        const slice = filtered.slice(0, limit);
        const nextCursor =
          filtered.length > limit ? String(slice[slice.length - 1].seq) : null;
        return jsonResponse(200, { items: slice, nextCursor });
      }

      if (method === 'POST') {
        group.lastSeq += 1;
        const saved = {
          id: nextUuid('51000000'),
          groupId: gid,
          senderType: 'user',
          senderId: caller.id,
          text: body.text,
          replyToId: body.replyToId ?? null,
          seq: group.lastSeq,
          sentAt: '2026-12-01T09:08:00+07:00',
        };
        list.push(saved);
        messagesByGroup.set(gid, list);
        return jsonResponse(201, saved);
      }
    }

    const createRunMatch = /^\/groups\/([^/]+)\/analysis-runs$/.exec(path);
    if (method === 'POST' && createRunMatch) {
      const gid = decodeURIComponent(createRunMatch[1]);
      const runId = nextUuid('73000000');
      const location = `/api/v1/groups/${gid}/analysis-runs/${runId}`;

      const steps =
        typeof onCreateAnalysisRun === 'function'
          ? onCreateAnalysisRun({
              runId,
              groupId: gid,
              triggerMessageId: body.triggerMessageId,
              focusMessageId: body.focusMessageId ?? null,
              addReminder: (r) => addReminder(gid, r),
              appendAiMessage: (msg) => appendAiMessage(gid, msg),
            })
          : [];

      runQueues.set(runId, [...steps]);
      return jsonResponse(202, { id: runId, status: 'queued' }, { Location: location });
    }

    const getRunMatch = /^\/groups\/([^/]+)\/analysis-runs\/([^/]+)$/.exec(path);
    if (method === 'GET' && getRunMatch) {
      const runId = decodeURIComponent(getRunMatch[2]);
      const queue = runQueues.get(runId);
      if (!queue || queue.length === 0) {
        return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy lần phân tích.');
      }
      const step = queue.length > 1 ? queue.shift() : queue[0];
      const payload = typeof step === 'function' ? await step(record) : step;
      return jsonResponse(200, {
        id: runId,
        status: 'completed',
        outcome: null,
        evidenceMessageIds: [],
        reminderId: null,
        question: null,
        errorCode: null,
        ...payload,
      });
    }

    const remindersMatch = /^\/groups\/([^/]+)\/reminders$/.exec(path);
    if (method === 'GET' && remindersMatch) {
      const gid = decodeURIComponent(remindersMatch[1]);
      const m = memberships.find((item) => item.groupId === gid && item.userId === caller.id);
      if (!groups.has(gid)) return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.');
      if (!m) return errorResponse(403, 'FORBIDDEN', 'Cần tư cách thành viên trong phòng.');

      const deferredGate = deferredRemindersByGroup.get(gid);
      if (deferredGate) {
        deferredRemindersByGroup.delete(gid);
        await deferredGate.promise;
      }

      const statusParam = url.searchParams.get('status');
      const cursorParam = url.searchParams.get('cursor');
      const limit = Math.min(Number(url.searchParams.get('limit') || remindersPageSize), remindersPageSize);

      let list = [...(remindersByGroup.get(gid) || [])];
      if (statusParam === 'active' || statusParam === 'cancelled') {
        list = list.filter((item) => item.status === statusParam);
      }
      list.sort((a, b) => {
        const diff = Date.parse(a.startsAt) - Date.parse(b.startsAt);
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
      });

      let startIdx = 0;
      if (cursorParam) {
        const idx = list.findIndex((item) => item.id === cursorParam);
        if (idx === -1) {
          return errorResponse(400, 'INVALID_QUERY', 'Cursor không hợp lệ.');
        }
        startIdx = idx + 1;
      }

      const slice = list.slice(startIdx, startIdx + limit);
      const nextCursor =
        startIdx + limit < list.length ? slice[slice.length - 1].id : null;
      return jsonResponse(200, { items: slice, nextCursor });
    }

    return errorResponse(404, 'NOT_FOUND', `Unhandled mock route: ${method} ${path}`);
  }

  return {
    fetchHandler,
    recordedRequests,
    addReminder,
    appendAiMessage,
    deferNextRemindersFetch(gid, gate) {
      deferredRemindersByGroup.set(gid, gate);
    },
    getReminderRequests(gid = null) {
      return recordedRequests.filter((r) => {
        if (r.method !== 'GET') return false;
        const match = /^\/groups\/([^/]+)\/reminders$/.exec(r.path);
        if (!match) return false;
        return gid ? decodeURIComponent(match[1]) === gid : true;
      });
    },
  };
}

function seedSession(user, token) {
  saveStoredSession({
    accessToken: token,
    tokenType: 'Bearer',
    expiresIn: 900,
    user: {
      id: user.id,
      displayName: user.displayName,
      email: user.email,
      systemRole: user.systemRole,
      status: user.status,
    },
  });
}

describe('[T14-W03] Issue #56 · Hiển thị câu hỏi, lịch chung và tin làm căn cứ', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Ghép câu hỏi trùng nội dung theo đúng tin kích hoạt', () => {
    const question = 'Họp lúc mấy giờ?';
    const run = { status: 'completed', outcome: 'needs_clarification', question,
      triggerMessageId: 'trigger-b', triggerSeq: 4 };
    const first = { id: 'q-a', senderType: 'ai', text: question, seq: 3, replyToId: 'trigger-a' };
    const second = { ...first, id: 'q-b', seq: 5, replyToId: 'trigger-b' };
    expect(findMatchingClarificationMessage([first], run)).toBeNull();
    expect(findMatchingClarificationMessage([first, second], run)).toBe(second);
  });

  it('Fixture scheduled: ghép đúng reminderId (10h, nhắc 9h45, Asia/Ho_Chi_Minh, địa điểm trống không hiện dữ liệu giả), tải lại Web và tài khoản thứ hai cùng phòng thấy đúng cùng lịch', async () => {
    const createdReminderId = '33333333-3333-4333-8333-333333333333';
    const evidenceMsgId = RESOLVED_FIXTURE_MESSAGES[2].id;

    const server = createMockW03CoreServer({
      initialMessagesA: RESOLVED_FIXTURE_MESSAGES,
      onCreateAnalysisRun: ({ addReminder }) => [
        { status: 'processing' },
        () => {
          addReminder({
            id: createdReminderId,
            title: 'Họp nhóm',
            startsAt: '2026-12-02T10:00:00+07:00',
            timezone: 'Asia/Ho_Chi_Minh',
            location: null,
            leadMinutes: 15,
            status: 'active',
            version: 1,
          });
          return {
            status: 'completed',
            outcome: 'scheduled',
            reminderId: createdReminderId,
            evidenceMessageIds: [evidenceMsgId],
          };
        },
      ],
    });
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    // 1. Tài khoản 1 (Chủ phòng) mở phòng A, gọi @AI theo fixture resolved
    seedSession(OWNER_USER, 'tok-owner-w03');
    const user = userEvent.setup();
    const firstMount = render(<App analysisPollIntervalMs={15} />);

    await user.click(await screen.findByTestId(`room-item-${GROUP_A}`));
    expect(
      await screen.findByText('Chốt 10h ngày 02/12, nhắc trước 15 phút.'),
    ).toBeInTheDocument();
    expect(await screen.findByTestId('reminders-empty')).toBeInTheDocument();

    await user.type(screen.getByLabelText(/Nội dung tin nhắn/i), '@AI tạo lịch giúp nhóm.');
    await user.click(screen.getByTestId('send-message-submit'));

    // Thẻ lịch khớp đúng reminderId từ Core GET /reminders
    const ownerCard = await screen.findByTestId(`reminder-card-${createdReminderId}`);
    expect(ownerCard).toHaveAttribute('data-matched-run', 'true');
    expect(ownerCard).toHaveAttribute('data-reminder-version', '1');
    expect(within(ownerCard).getByTestId('reminder-matched-badge')).toHaveTextContent(
      'Khớp từ @AI',
    );
    expect(within(ownerCard).getByTestId('reminder-title')).toHaveTextContent('Họp nhóm');
    expect(within(ownerCard).getByTestId('reminder-starts-at')).toHaveTextContent(
      '10:00 · 02/12/2026',
    );
    expect(within(ownerCard).getByTestId('reminder-timezone')).toHaveTextContent(
      'Asia/Ho_Chi_Minh',
    );
    expect(within(ownerCard).getByTestId('reminder-remind-at')).toHaveTextContent(
      '09:45 · 02/12/2026',
    );
    expect(within(ownerCard).getByTestId('reminder-remind-at')).toHaveTextContent(
      'Trước 15 phút',
    );
    // Địa điểm trống (location=null) TUYỆT ĐỐI không hiện trường địa điểm hay dữ liệu giả
    expect(within(ownerCard).queryByTestId('reminder-location')).not.toBeInTheDocument();
    expect(ownerCard).not.toHaveTextContent(/Địa điểm/i);

    // Tin làm căn cứ hiển thị đúng nội dung và ID; bấm đối chiếu làm nổi bật tin gốc trong hội thoại
    const cardEvidence = within(ownerCard).getByTestId(`reminder-evidence-${createdReminderId}`);
    expect(within(cardEvidence).getByTestId(`evidence-text-${evidenceMsgId}`)).toHaveTextContent(
      'Chốt 10h ngày 02/12, nhắc trước 15 phút.',
    );
    expect(within(cardEvidence).getByTestId(`evidence-id-${evidenceMsgId}`)).toHaveTextContent(
      evidenceMsgId,
    );

    const evidenceMsgEl = screen.getByTestId(`message-item-${evidenceMsgId}`);
    expect(evidenceMsgEl).toHaveAttribute('data-evidence-referenced', 'true');
    const scrollSpy = vi.fn();
    evidenceMsgEl.scrollIntoView = scrollSpy;

    await user.click(within(cardEvidence).getByTestId(`inspect-evidence-${evidenceMsgId}`));
    await waitFor(() => {
      expect(scrollSpy).toHaveBeenCalledTimes(1);
      expect(evidenceMsgEl).toHaveClass('highlighted');
    });

    // 2. Tải lại Web (unmount & remount cùng URL /groups/:groupA và phiên lưu trữ) -> vẫn thấy đúng lịch thật từ Core
    expect(window.location.pathname).toBe(`/groups/${GROUP_A}`);
    firstMount.unmount();

    const reloadedMount = render(<App analysisPollIntervalMs={15} />);
    const reloadedCard = await screen.findByTestId(`reminder-card-${createdReminderId}`);
    expect(within(reloadedCard).getByTestId('reminder-starts-at')).toHaveTextContent(
      '10:00 · 02/12/2026',
    );
    expect(within(reloadedCard).getByTestId('reminder-remind-at')).toHaveTextContent(
      '09:45 · 02/12/2026',
    );
    expect(within(reloadedCard).queryByTestId('reminder-location')).not.toBeInTheDocument();

    // 3. Tài khoản 2 (Thành viên cùng phòng) đăng nhập và vào phòng A -> thấy đúng cùng lịch 10h, nhắc 9h45
    await user.click(screen.getByTestId('logout-btn'));
    await user.type(screen.getByLabelText(/Email/i), MEMBER_USER.email);
    await user.type(screen.getByLabelText(/Mật khẩu/i), MEMBER_USER.password);
    await user.click(screen.getByRole('button', { name: /^Đăng nhập$/i }));

    await user.click(await screen.findByTestId(`room-item-${GROUP_A}`));
    const memberCard = await screen.findByTestId(`reminder-card-${createdReminderId}`);
    expect(within(memberCard).getByTestId('reminder-title')).toHaveTextContent('Họp nhóm');
    expect(within(memberCard).getByTestId('reminder-starts-at')).toHaveTextContent(
      '10:00 · 02/12/2026',
    );
    expect(within(memberCard).getByTestId('reminder-remind-at')).toHaveTextContent(
      '09:45 · 02/12/2026',
    );
    expect(within(memberCard).getByTestId('reminder-timezone')).toHaveTextContent(
      'Asia/Ho_Chi_Minh',
    );
    expect(within(memberCard).queryByTestId('reminder-location')).not.toBeInTheDocument();

    const memberReminderReq = server
      .getReminderRequests(GROUP_A)
      .find((req) => req.authorization === 'Bearer tok-member-w03');
    expect(memberReminderReq).toBeTruthy();

    reloadedMount.unmount();
  });

  it('Fixture needs_clarification: hiện đúng một câu hỏi do Core đăng trong luồng chat, không thêm trùng khi đọc GET run + làm mới + tải lại Web, kèm đủ 2 tin căn cứ và KHÔNG tạo thẻ lịch mới', async () => {
    let postedAiMessageId = null;

    const server = createMockW03CoreServer({
      initialMessagesA: CLARIFY_FIXTURE_MESSAGES,
      onCreateAnalysisRun: ({ triggerMessageId, appendAiMessage }) => [
        { status: 'processing' },
        () => {
          // Core C03 đăng đúng 1 tin nhắn senderType='ai' vào lịch sử phòng
          const aiMsg = appendAiMessage({
            text: CLARIFY_QUESTION,
            replyToId: triggerMessageId,
          });
          postedAiMessageId = aiMsg.id;
          return {
            status: 'completed',
            outcome: 'needs_clarification',
            reminderId: null,
            question: CLARIFY_QUESTION,
            evidenceMessageIds: [
              CLARIFY_FIXTURE_MESSAGES[0].id,
              CLARIFY_FIXTURE_MESSAGES[1].id,
            ],
          };
        },
      ],
    });
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    seedSession(OWNER_USER, 'tok-owner-w03');
    const user = userEvent.setup();
    const mount1 = render(<App analysisPollIntervalMs={15} />);

    await user.click(await screen.findByTestId(`room-item-${GROUP_A}`));
    expect(await screen.findByText('Mình chỉ họp được lúc 10h.')).toBeInTheDocument();

    await user.type(screen.getByLabelText(/Nội dung tin nhắn/i), '@AI nhóm họp lúc nào?');
    await user.click(screen.getByTestId('send-message-submit'));

    // Banner xác nhận câu hỏi đã nằm trong luồng chat (không nhân đôi text câu hỏi!)
    await screen.findByTestId('ai-run-clarification-in-chat');
    expect(postedAiMessageId).toBeTruthy();

    // ĐÚNG MỘT câu hỏi trên toàn bộ giao diện (nằm trong tin nhắn AI thật do Core đăng)
    expect(screen.getAllByText(CLARIFY_QUESTION)).toHaveLength(1);
    const aiMsgCard = screen.getByTestId(`message-item-${postedAiMessageId}`);
    expect(aiMsgCard).toHaveAttribute('data-sender-type', 'ai');
    expect(aiMsgCard).toHaveAttribute('data-ai-question', 'true');
    expect(within(aiMsgCard).getByText(CLARIFY_QUESTION)).toBeInTheDocument();

    // Cả hai tin nhắn làm căn cứ hiển thị đúng nội dung và ID ngay trên tin câu hỏi AI
    const msgEvidence = within(aiMsgCard).getByTestId(`message-evidence-${postedAiMessageId}`);
    expect(
      within(msgEvidence).getByTestId(`evidence-text-${CLARIFY_FIXTURE_MESSAGES[0].id}`),
    ).toHaveTextContent('Họp ngày 02/12/2026 lúc 8h30 nhé?');
    expect(
      within(msgEvidence).getByTestId(`evidence-text-${CLARIFY_FIXTURE_MESSAGES[1].id}`),
    ).toHaveTextContent('Mình chỉ họp được lúc 10h.');

    // Không có thẻ lịch mới nào được tạo
    expect(screen.getByTestId('reminders-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('reminders-list')).not.toBeInTheDocument();

    // Bấm "Làm mới tin nhắn" -> KHÔNG thêm trùng câu hỏi
    await user.click(screen.getByTestId('refresh-messages'));
    await sleep(30);
    expect(screen.getAllByText(CLARIFY_QUESTION)).toHaveLength(1);

    // Tải lại Web -> vẫn hiện đúng một câu hỏi do Core lưu trong luồng chat, không có thẻ lịch mới
    mount1.unmount();
    const mount2 = render(<App analysisPollIntervalMs={15} />);
    expect(await screen.findByTestId(`message-item-${postedAiMessageId}`)).toBeInTheDocument();
    expect(screen.getAllByText(CLARIFY_QUESTION)).toHaveLength(1);
    expect(await screen.findByTestId('reminders-empty')).toBeInTheDocument();
    mount2.unmount();
  });

  it('Nhánh no_action hiển thị kết quả rõ ràng và không tạo thẻ lịch mới hay tin câu hỏi AI nào', async () => {
    const server = createMockW03CoreServer({
      initialMessagesA: [
        {
          id: '41000000-0000-4000-8000-000000000001',
          groupId: GROUP_A,
          senderType: 'user',
          senderId: OWNER_USER.id,
          text: 'Chào cả nhóm buổi sáng!',
          replyToId: null,
          seq: 1,
          sentAt: '2026-12-01T08:00:00+07:00',
        },
      ],
      onCreateAnalysisRun: () => [
        { status: 'processing' },
        {
          status: 'completed',
          outcome: 'no_action',
          reminderId: null,
          question: null,
          evidenceMessageIds: [],
        },
      ],
    });
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    seedSession(OWNER_USER, 'tok-owner-w03');
    const user = userEvent.setup();
    render(<App analysisPollIntervalMs={15} />);

    await user.click(await screen.findByTestId(`room-item-${GROUP_A}`));
    expect(await screen.findByText('Chào cả nhóm buổi sáng!')).toBeInTheDocument();
    const reminderCallsBefore = server.getReminderRequests(GROUP_A).length;

    await user.type(screen.getByLabelText(/Nội dung tin nhắn/i), '@AI tóm tắt giúp mình.');
    await user.click(screen.getByTestId('send-message-submit'));

    expect(await screen.findByTestId('ai-run-outcome-no-action')).toBeInTheDocument();
    expect(screen.getByTestId('reminders-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('reminders-list')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ai-run-reminder-id')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ai-run-question')).not.toBeInTheDocument();

    // Không phát sinh tin senderType='ai' giả và không tạo thêm yêu cầu đồng bộ lịch mới
    const aiNodes = document.querySelectorAll('[data-sender-type="ai"]');
    expect(aiNodes).toHaveLength(0);
    expect(server.getReminderRequests(GROUP_A)).toHaveLength(reminderCallsBefore);
  });

  it('Tin làm căn cứ ngoài trang lịch sử đang hiển thị vẫn đối chiếu được đúng nội dung/ID, hiện địa điểm thật khi có và tải trang tới tin khi bấm xem', async () => {
    // Tạo 24 tin nhắn trong phòng A (trang đầu mặc định chỉ hiển thị #1..#20; #23 nằm ngoài trang hiện tại!)
    const history24 = Array.from({ length: 24 }, (_, idx) => {
      const seq = idx + 1;
      const id = `52000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
      return {
        id,
        groupId: GROUP_A,
        senderType: 'user',
        senderId: seq % 2 === 1 ? OWNER_USER.id : MEMBER_USER.id,
        text:
          seq === 23
            ? 'Chốt họp 10h ngày 02/12 tại Phòng họp B203, nhắc trước 15 phút.'
            : `Tin trao đổi lịch sử số #${seq}`,
        replyToId: null,
        seq,
        sentAt: `2026-12-01T08:${String(seq).padStart(2, '0')}:00+07:00`,
      };
    });

    const offPageEvidenceId = history24[22].id; // seq #23
    const missingEvidenceId = '52000000-0000-4000-8000-999999999999';
    const reminderWithLocationId = '33333333-3333-4333-8333-333333333399';

    const server = createMockW03CoreServer({
      initialMessagesA: history24,
      onCreateAnalysisRun: ({ addReminder }) => [
        () => {
          addReminder({
            id: reminderWithLocationId,
            title: 'Họp chốt kiến trúc',
            startsAt: '2026-12-02T10:00:00+07:00',
            timezone: 'Asia/Ho_Chi_Minh',
            location: 'Phòng họp B203',
            leadMinutes: 15,
            status: 'active',
            version: 1,
          });
          return {
            status: 'completed',
            outcome: 'scheduled',
            reminderId: reminderWithLocationId,
            evidenceMessageIds: [offPageEvidenceId, missingEvidenceId],
          };
        },
      ],
    });
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    seedSession(OWNER_USER, 'tok-owner-w03');
    const user = userEvent.setup();
    render(<App analysisPollIntervalMs={15} />);

    await user.click(await screen.findByTestId(`room-item-${GROUP_A}`));
    expect(await screen.findByText('Tin trao đổi lịch sử số #1')).toBeInTheDocument();
    expect(screen.getByText('Tin trao đổi lịch sử số #20')).toBeInTheDocument();
    // Xác nhận tin #23 chưa nằm trong trang lịch sử đang hiển thị
    expect(screen.queryByTestId(`message-item-${offPageEvidenceId}`)).not.toBeInTheDocument();

    // Gọi @AI (tin mới sẽ ở #25, ngoài trang #1..#20; tin căn cứ #23 cũng ở trang 2)
    await user.type(screen.getByLabelText(/Nội dung tin nhắn/i), '@AI tạo lịch chốt ở trên.');
    await user.click(screen.getByTestId('send-message-submit'));

    // Thẻ lịch khớp hiển thị đúng địa điểm thật "Phòng họp B203"
    const reminderCard = await screen.findByTestId(`reminder-card-${reminderWithLocationId}`);
    expect(within(reminderCard).getByTestId('reminder-location')).toHaveTextContent(
      'Phòng họp B203',
    );

    // Dù #23 chưa nằm trong trang #1..#20 đang hiển thị, phần căn cứ vẫn tự tra cứu và hiện đúng nội dung + ID + nhãn ngoài trang
    const cardEvidence = within(reminderCard).getByTestId(
      `reminder-evidence-${reminderWithLocationId}`,
    );
    expect(
      await within(cardEvidence).findByTestId(`evidence-text-${offPageEvidenceId}`),
    ).toHaveTextContent('Chốt họp 10h ngày 02/12 tại Phòng họp B203, nhắc trước 15 phút.');
    expect(within(cardEvidence).getByTestId(`evidence-id-${offPageEvidenceId}`)).toHaveTextContent(
      offPageEvidenceId,
    );
    expect(
      within(cardEvidence).getByTestId(`evidence-outside-${offPageEvidenceId}`),
    ).toBeInTheDocument();

    // Với ID căn cứ không có thật trên server -> chỉ hiện ID và thông báo rõ, không bịa nội dung
    expect(within(cardEvidence).getByTestId(`evidence-id-${missingEvidenceId}`)).toHaveTextContent(
      missingEvidenceId,
    );
    expect(
      await within(cardEvidence).findByTestId(`evidence-fallback-${missingEvidenceId}`),
    ).toHaveTextContent(/Chưa tìm thấy nội dung tin nhắn này/i);

    // Bấm "Tải & xem trong hội thoại" -> nạp trang chứa #23 vào luồng chat và làm nổi bật tin #23
    await user.click(within(cardEvidence).getByTestId(`inspect-evidence-${offPageEvidenceId}`));

    const loadedEvidenceMsg = await screen.findByTestId(`message-item-${offPageEvidenceId}`);
    expect(loadedEvidenceMsg).toHaveTextContent(
      'Chốt họp 10h ngày 02/12 tại Phòng họp B203, nhắc trước 15 phút.',
    );
    await waitFor(() => {
      expect(loadedEvidenceMsg).toHaveClass('highlighted');
    });
  });

  it('Phòng khác có danh sách lịch độc lập, hủy request về muộn khi chuyển phòng và luôn tải lại lịch thật khi vào lại phòng', async () => {
    const remA1 = {
      id: '33333333-3333-4333-8333-0000000000a1',
      groupId: GROUP_A,
      title: 'Họp phòng A sáng',
      startsAt: '2026-12-02T10:00:00+07:00',
      timezone: 'Asia/Ho_Chi_Minh',
      location: null,
      leadMinutes: 15,
      status: 'active',
      version: 1,
    };
    const remB1 = {
      id: '33333333-3333-4333-8333-0000000000b1',
      groupId: GROUP_B,
      title: 'Review phòng B chiều',
      startsAt: '2026-12-02T14:30:00+07:00',
      timezone: 'Asia/Ho_Chi_Minh',
      location: 'Phòng Lab 305',
      leadMinutes: 30,
      status: 'active',
      version: 1,
    };

    const server = createMockW03CoreServer({
      initialMessagesA: RESOLVED_FIXTURE_MESSAGES,
      initialRemindersA: [remA1],
      initialRemindersB: [remB1],
    });
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    seedSession(OWNER_USER, 'tok-owner-w03');
    const user = userEvent.setup();
    render(<App analysisPollIntervalMs={15} />);

    // 1. Vào phòng A -> chỉ thấy lịch của phòng A
    await user.click(await screen.findByTestId(`room-item-${GROUP_A}`));
    expect(await screen.findByTestId(`reminder-card-${remA1.id}`)).toBeInTheDocument();
    expect(screen.queryByTestId(`reminder-card-${remB1.id}`)).not.toBeInTheDocument();

    // 2. Kích hoạt tải lại chậm ở phòng A rồi chuyển ngay sang phòng B -> hủy request phòng A, phòng B chỉ hiện lịch B
    const slowRoomAGate = createDeferred();
    server.deferNextRemindersFetch(GROUP_A, slowRoomAGate);
    await user.click(screen.getByTestId('reload-reminders-btn'));

    await waitFor(() => {
      expect(server.getReminderRequests(GROUP_A)).toHaveLength(2);
    });
    const slowRoomAReq = server.getReminderRequests(GROUP_A)[1];
    expect(slowRoomAReq.signal.aborted).toBe(false);

    await user.click(screen.getByTestId(`room-item-${GROUP_B}`));
    expect(slowRoomAReq.signal.aborted).toBe(true);

    const cardB = await screen.findByTestId(`reminder-card-${remB1.id}`);
    expect(within(cardB).getByTestId('reminder-title')).toHaveTextContent('Review phòng B chiều');
    expect(within(cardB).getByTestId('reminder-starts-at')).toHaveTextContent('14:30 · 02/12/2026');
    expect(within(cardB).getByTestId('reminder-remind-at')).toHaveTextContent('14:00 · 02/12/2026');
    expect(within(cardB).getByTestId('reminder-location')).toHaveTextContent('Phòng Lab 305');

    // Giải phóng phản hồi về muộn của phòng A -> tuyệt đối không rò sang phòng B
    slowRoomAGate.resolve();
    await sleep(40);
    expect(screen.queryByTestId(`reminder-card-${remA1.id}`)).not.toBeInTheDocument();
    expect(screen.getByTestId(`reminder-card-${remB1.id}`)).toBeInTheDocument();

    // 3. Trong lúc ở phòng B, Core có thêm 1 lịch mới ở phòng A -> quay lại phòng A phải tải lại lịch thật từ Core
    const remA2 = server.addReminder(GROUP_A, {
      id: '33333333-3333-4333-8333-0000000000a2',
      title: 'Demo chốt tuần 14',
      startsAt: '2026-12-04T15:00:00+07:00',
      timezone: 'Asia/Ho_Chi_Minh',
      location: 'Hội trường G3',
      leadMinutes: 20,
      status: 'active',
      version: 1,
    });

    const roomACallsBeforeReenter = server.getReminderRequests(GROUP_A).length;
    await user.click(screen.getByTestId(`room-item-${GROUP_A}`));

    expect(await screen.findByTestId(`reminder-card-${remA2.id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`reminder-card-${remA1.id}`)).toBeInTheDocument();
    expect(screen.queryByTestId(`reminder-card-${remB1.id}`)).not.toBeInTheDocument();
    expect(server.getReminderRequests(GROUP_A).length).toBeGreaterThan(roomACallsBeforeReenter);
  });

  it('Ghép đúng reminderId nằm ở trang 2 của GET /reminders (theo nextCursor C04) và hỗ trợ lọc theo trạng thái active/cancelled', async () => {
    const existingActive = {
      id: '33333333-3333-4333-8333-000000000101',
      groupId: GROUP_A,
      title: 'Họp sớm 08h30',
      startsAt: '2026-12-02T08:30:00+07:00',
      timezone: 'Asia/Ho_Chi_Minh',
      location: null,
      leadMinutes: 15,
      status: 'active',
      version: 1,
    };
    const cancelledReminder = {
      id: '33333333-3333-4333-8333-000000000102',
      groupId: GROUP_A,
      title: 'Lịch đã hủy',
      startsAt: '2026-12-02T09:00:00+07:00',
      timezone: 'Asia/Ho_Chi_Minh',
      location: null,
      leadMinutes: 10,
      status: 'cancelled',
      version: 2,
    };
    const page2ReminderId = '33333333-3333-4333-8333-000000000103';

    const server = createMockW03CoreServer({
      initialMessagesA: RESOLVED_FIXTURE_MESSAGES,
      initialRemindersA: [existingActive, cancelledReminder],
      remindersPageSize: 2,
      onCreateAnalysisRun: ({ addReminder }) => [
        () => {
          addReminder({
            id: page2ReminderId,
            title: 'Họp nhóm trang 2',
            startsAt: '2026-12-02T10:00:00+07:00',
            timezone: 'Asia/Ho_Chi_Minh',
            location: null,
            leadMinutes: 15,
            status: 'active',
            version: 1,
          });
          return {
            status: 'completed',
            outcome: 'scheduled',
            reminderId: page2ReminderId,
            evidenceMessageIds: [RESOLVED_FIXTURE_MESSAGES[2].id],
          };
        },
      ],
    });
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    seedSession(OWNER_USER, 'tok-owner-w03');
    const user = userEvent.setup();
    render(<App analysisPollIntervalMs={15} />);

    await user.click(await screen.findByTestId(`room-item-${GROUP_A}`));
    expect(await screen.findByTestId(`reminder-card-${existingActive.id}`)).toBeInTheDocument();

    // Gọi @AI -> lịch mới tạo ở 10h nên rơi sang trang 2 (vì pageSize=2, trang 1 có 08h30 & 09h00)
    await user.type(screen.getByLabelText(/Nội dung tin nhắn/i), '@AI chốt lịch 10h.');
    await user.click(screen.getByTestId('send-message-submit'));

    // Web tự đi qua nextCursor để ghép đúng reminderId ở trang 2
    const matchedPage2Card = await screen.findByTestId(`reminder-card-${page2ReminderId}`);
    expect(matchedPage2Card).toHaveAttribute('data-matched-run', 'true');
    expect(within(matchedPage2Card).getByTestId('reminder-starts-at')).toHaveTextContent(
      '10:00 · 02/12/2026',
    );
    expect(
      server.getReminderRequests(GROUP_A).some((r) => r.search.includes(`cursor=${cancelledReminder.id}`)),
    ).toBe(true);

    // Lọc chỉ xem lịch đã hủy (status=cancelled)
    await user.selectOptions(screen.getByTestId('reminders-status-filter'), 'cancelled');
    await waitFor(() => {
      expect(screen.getByTestId(`reminder-card-${cancelledReminder.id}`)).toBeInTheDocument();
      expect(screen.queryByTestId(`reminder-card-${page2ReminderId}`)).not.toBeInTheDocument();
    });
    expect(
      server.getReminderRequests(GROUP_A).some((r) => r.search.includes('status=cancelled')),
    ).toBe(true);
  });
});
