import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App.jsx';
import ChatPanel from '../components/ChatPanel.jsx';
import { saveStoredSession } from '../api/client.js';

const OWNER_USER = {
  id: '11111111-1111-4111-8111-111111111111',
  displayName: 'Chủ phòng demo',
  email: 'owner@smartschedule.example.com',
  systemRole: 'user',
  status: 'active',
};

const GROUP_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const GROUP_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MSG_A_1 = '20000000-0000-4000-8000-000000000001';
const MSG_B_1 = '30000000-0000-4000-8000-000000000001';
const REMINDER_A_1 = '44444444-4444-4444-8444-444444444444';

function createDeferred() {
  return Promise.withResolvers();
}

function sleep(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function makeRunPayload(runId, overrides = {}) {
  return {
    id: runId,
    status: 'queued',
    outcome: null,
    evidenceMessageIds: [],
    reminderId: null,
    question: null,
    errorCode: null,
    ...overrides,
  };
}

/**
 * Mô phỏng Core API + C02 (POST /analysis-runs -> 202 + Location) + C03 (GET Location -> AnalysisRun)
 * theo chuỗi phản hồi cấu hình được cho từng run.
 */
function createMockStatusServer({
  runStepsFactory = null,
  locationSuffix = '',
} = {}) {
  let idCounter = 100;
  const nextUuid = (prefix = '72000000') => {
    idCounter += 1;
    return `${prefix}-0000-4000-8000-${String(idCounter).padStart(12, '0')}`;
  };

  const groups = new Map([
    [
      GROUP_A,
      {
        id: GROUP_A,
        name: 'Phòng Đồ Án A',
        myRole: 'owner',
        inviteCode: 'invite-a',
        lastSeq: 1,
      },
    ],
    [
      GROUP_B,
      {
        id: GROUP_B,
        name: 'Phòng Dự Án B',
        myRole: 'owner',
        inviteCode: 'invite-b',
        lastSeq: 1,
      },
    ],
  ]);

  const messagesByGroup = new Map([
    [
      GROUP_A,
      [
        {
          id: MSG_A_1,
          groupId: GROUP_A,
          senderType: 'user',
          senderId: OWNER_USER.id,
          text: 'Chốt 10h ngày 02/12, nhắc trước 15 phút.',
          replyToId: null,
          seq: 1,
          sentAt: '2026-12-02T09:00:00+07:00',
        },
      ],
    ],
    [
      GROUP_B,
      [
        {
          id: MSG_B_1,
          groupId: GROUP_B,
          senderType: 'user',
          senderId: OWNER_USER.id,
          text: 'Trao đổi sprint phòng B.',
          replyToId: null,
          seq: 1,
          sentAt: '2026-12-02T09:05:00+07:00',
        },
      ],
    ],
  ]);

  const runQueues = new Map();
  const createdRuns = [];
  const recordedRequests = [];

  function jsonResponse(status, body, extraHeaders = {}) {
    return new Response(body === null ? null : JSON.stringify(body), {
      status,
      headers: {
        ...(body === null ? {} : { 'Content-Type': 'application/json' }),
        ...extraHeaders,
      },
    });
  }

  function errorResponse(status, code, message, requestId = 'req-mock-w02') {
    return jsonResponse(status, { code, message, requestId });
  }

  function setRunSteps(runId, steps) {
    runQueues.set(runId, [...steps]);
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

    if (headers.get('Authorization') !== 'Bearer tok-w02-valid') {
      return errorResponse(401, 'UNAUTHENTICATED', 'Phiên không hợp lệ.');
    }

    if (method === 'GET' && path === '/me') {
      return jsonResponse(200, OWNER_USER);
    }

    if (method === 'GET' && path === '/me/groups') {
      return jsonResponse(200, {
        items: Array.from(groups.values()).map(({ id, name, myRole, inviteCode }) => ({
          id,
          name,
          myRole,
          inviteCode,
        })),
        nextCursor: null,
      });
    }

    const groupDetailMatch = /^\/groups\/([^/]+)$/.exec(path);
    if (method === 'GET' && groupDetailMatch) {
      const gid = decodeURIComponent(groupDetailMatch[1]);
      const g = groups.get(gid);
      if (!g) return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.');
      return jsonResponse(200, {
        id: g.id,
        name: g.name,
        myRole: g.myRole,
        inviteCode: g.inviteCode,
      });
    }

    const membersMatch = /^\/groups\/([^/]+)\/memberships$/.exec(path);
    if (method === 'GET' && membersMatch) {
      const gid = decodeURIComponent(membersMatch[1]);
      return jsonResponse(200, {
        items: [
          {
            id: '90000000-0000-4000-8000-000000000001',
            groupId: gid,
            userId: OWNER_USER.id,
            role: 'owner',
            joinedAt: '2026-12-01T08:00:00+07:00',
            displayName: OWNER_USER.displayName,
          },
        ],
        nextCursor: null,
      });
    }

    const messagesMatch = /^\/groups\/([^/]+)\/messages$/.exec(path);
    if (messagesMatch) {
      const gid = decodeURIComponent(messagesMatch[1]);
      const group = groups.get(gid);
      if (!group) return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.');
      const list = messagesByGroup.get(gid) || [];

      if (method === 'GET') {
        const afterParam = url.searchParams.get('after');
        const afterSeq = afterParam ? Number(afterParam) : 0;
        const items = list.filter((m) => m.seq > afterSeq);
        return jsonResponse(200, { items, nextCursor: null });
      }

      if (method === 'POST') {
        group.lastSeq += 1;
        const saved = {
          id: nextUuid('22000000'),
          groupId: gid,
          senderType: 'user',
          senderId: OWNER_USER.id,
          text: body.text,
          replyToId: body.replyToId ?? null,
          seq: group.lastSeq,
          sentAt: '2026-12-02T10:00:00+07:00',
        };
        list.push(saved);
        messagesByGroup.set(gid, list);
        return jsonResponse(201, saved);
      }
    }

    const createRunMatch = /^\/groups\/([^/]+)\/analysis-runs$/.exec(path);
    if (method === 'POST' && createRunMatch) {
      const gid = decodeURIComponent(createRunMatch[1]);
      const runId = nextUuid('72000000');
      const location = `/api/v1/groups/${gid}/analysis-runs/${runId}${locationSuffix}`;
      const runInfo = {
        runId,
        groupId: gid,
        location,
        triggerMessageId: body.triggerMessageId,
      };
      createdRuns.push(runInfo);

      if (typeof runStepsFactory === 'function') {
        const steps = runStepsFactory(runInfo);
        if (Array.isArray(steps)) {
          runQueues.set(runId, [...steps]);
        }
      }

      return jsonResponse(
        202,
        { id: runId, status: 'queued' },
        { Location: location },
      );
    }

    const getRunMatch = /^\/groups\/([^/]+)\/analysis-runs\/([^/]+)$/.exec(path);
    if (method === 'GET' && getRunMatch) {
      const runId = decodeURIComponent(getRunMatch[2]);
      const queue = runQueues.get(runId);
      if (!queue || queue.length === 0) {
        return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy lần phân tích.');
      }

      const step = queue.length > 1 ? queue.shift() : queue[0];
      const resolvedStep = typeof step === 'function' ? await step(record) : step;

      if (resolvedStep?.networkError) {
        throw new TypeError(resolvedStep.networkError);
      }
      if (resolvedStep?.httpError) {
        const { status, code, message, requestId } = resolvedStep.httpError;
        return errorResponse(status, code, message, requestId);
      }

      return jsonResponse(200, makeRunPayload(runId, resolvedStep));
    }

    return errorResponse(404, 'NOT_FOUND', `Unhandled mock route: ${method} ${path}`);
  }

  return {
    fetchHandler,
    recordedRequests,
    createdRuns,
    setRunSteps,
    getPollRequests(runId = null) {
      return recordedRequests.filter((r) => {
        if (r.method !== 'GET') return false;
        if (!/^\/groups\/[^/]+\/analysis-runs\/[^/]+$/.test(r.path)) return false;
        return runId ? r.path.endsWith(`/${runId}`) : true;
      });
    },
  };
}

function seedAuthenticatedSession() {
  saveStoredSession({
    accessToken: 'tok-w02-valid',
    tokenType: 'Bearer',
    expiresIn: 900,
    user: OWNER_USER,
  });
}

describe('[T14-W02] Issue #55 · Theo dõi trạng thái lần phân tích qua Location', () => {
  beforeEach(() => {
    seedAuthenticatedSession();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Thử lại run đầu sau hai lỗi GET trong cùng phòng', async () => {
    const server = createMockStatusServer({
      runStepsFactory: () => [{ httpError: { status: 500, code: 'INTERNAL_ERROR', message: 'GET failed' } }],
    });
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByTestId(`room-item-${GROUP_A}`));
    for (const text of ['@AI lịch A', '@AI lịch B']) {
      await user.type(await screen.findByLabelText(/Nội dung tin nhắn/i), text);
      await user.click(screen.getByTestId('send-message-submit'));
      await waitFor(() => expect(screen.getAllByTestId('ai-run-poll-error'))
        .toHaveLength(text.endsWith('A') ? 1 : 2));
    }
    const [a, b] = server.createdRuns;
    const firstBanner = screen.getAllByTestId('ai-run-accepted')
      .find(banner => banner.dataset.runId === a.runId);
    await user.click(within(firstBanner).getByRole('button', { name: /Kiểm tra lại kết quả/i }));
    await waitFor(() => expect(server.getPollRequests(a.runId)).toHaveLength(2));
    expect(server.getPollRequests(b.runId)).toHaveLength(1);
    expect(server.createdRuns).toHaveLength(2);
  });

  it('Mô phỏng queued → processing → completed (scheduled): đọc theo Location có xác thực, chuyển dữ liệu sang W03, UI hết chờ và ngừng GET', async () => {
    const step2Gate = createDeferred();
    const step3Gate = createDeferred();

    const server = createMockStatusServer({
      locationSuffix: '?source=location-header',
      runStepsFactory: ({ runId }) => [
        { status: 'queued' },
        async () => {
          await step2Gate.promise;
          return { status: 'processing' };
        },
        async () => {
          await step3Gate.promise;
          return {
            status: 'completed',
            outcome: 'scheduled',
            reminderId: REMINDER_A_1,
            evidenceMessageIds: [MSG_A_1],
          };
        },
      ],
    });
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    const completedRuns = [];
    const user = userEvent.setup();

    render(
      <ChatPanel
        token="tok-w02-valid"
        currentUser={OWNER_USER}
        groupId={GROUP_A}
        groupDetail={{ id: GROUP_A, name: 'Phòng Đồ Án A', myRole: 'owner' }}
        members={[]}
        roomError={null}
        analysisPollIntervalMs={20}
        onAnalysisRunCompleted={(run) => completedRuns.push(run)}
      />,
    );

    expect(await screen.findByText('Chốt 10h ngày 02/12, nhắc trước 15 phút.')).toBeInTheDocument();

    // Gửi tin @AI để tạo run (W01 -> bàn giao Location sang W02)
    await user.type(screen.getByLabelText(/Nội dung tin nhắn/i), '@AI tạo lịch họp giúp nhóm.');
    await user.click(screen.getByTestId('send-message-submit'));

    // 1. Trạng thái queued: đang chờ (progressbar + polling indicator) và gọi đúng Location (kèm query ?source=location-header)
    const banner = await screen.findByTestId('ai-run-accepted');
    await waitFor(() => {
      expect(server.getPollRequests()).toHaveLength(2);
    });
    expect(banner).toHaveAttribute('data-run-status', 'queued');
    expect(banner).toHaveAttribute('data-tracking-state', 'polling');
    expect(banner).toHaveAttribute('role', 'progressbar');
    expect(screen.getByTestId('ai-run-polling-indicator')).toBeInTheDocument();

    const runId = server.createdRuns[0].runId;
    const expectedLocation = `/api/v1/groups/${GROUP_A}/analysis-runs/${runId}?source=location-header`;
    expect(server.getPollRequests(runId)[0].rawUrl).toBe(expectedLocation);
    expect(server.getPollRequests(runId)[0].authorization).toBe('Bearer tok-w02-valid');

    // 2. Chuyển sang processing -> vẫn đang chờ
    step2Gate.resolve();
    await waitFor(() => {
      expect(screen.getByTestId('ai-run-accepted')).toHaveAttribute('data-run-status', 'processing');
    });
    expect(screen.getByTestId('ai-run-accepted')).toHaveAttribute('data-tracking-state', 'polling');
    expect(screen.getByTestId('ai-run-polling-indicator')).toBeInTheDocument();

    // Đợi GET thứ 3 đã bắt đầu gửi
    await waitFor(() => {
      expect(server.getPollRequests(runId)).toHaveLength(3);
    });

    // 3. Chuyển sang completed (scheduled) -> UI hết chờ, hiện kết quả bàn giao W03 và ngừng GET
    step3Gate.resolve();
    const scheduledDetail = await screen.findByTestId('ai-run-outcome-scheduled');
    expect(scheduledDetail).toHaveTextContent(REMINDER_A_1);
    expect(screen.getByTestId('ai-run-reminder-id')).toHaveTextContent(REMINDER_A_1);
    expect(screen.getByTestId('ai-run-evidence-ids')).toHaveTextContent(MSG_A_1);
    expect(screen.queryByTestId('ai-run-polling-indicator')).not.toBeInTheDocument();
    expect(screen.getByTestId('ai-run-accepted')).toHaveAttribute('data-run-status', 'completed');
    expect(screen.getByTestId('ai-run-accepted')).toHaveAttribute('data-run-outcome', 'scheduled');
    expect(screen.getByTestId('ai-run-accepted')).toHaveAttribute('role', 'status');

    // Bàn giao đầy đủ dữ liệu sang W03 (#56)
    expect(completedRuns).toHaveLength(1);
    expect(completedRuns[0]).toMatchObject({
      runId,
      groupId: GROUP_A,
      location: expectedLocation,
      status: 'completed',
      outcome: 'scheduled',
      reminderId: REMINDER_A_1,
      evidenceMessageIds: [MSG_A_1],
    });

    // Đợi quá nhiều chu kỳ poll -> KHÔNG gửi thêm bất kỳ GET nào nữa
    const countAtCompletion = server.getPollRequests(runId).length;
    expect(countAtCompletion).toBe(3);
    await sleep(90);
    expect(server.getPollRequests(runId)).toHaveLength(countAtCompletion);
  });

  it('Completed với outcome no_action và needs_clarification hiển thị rõ kết quả, bàn giao W03 và dừng GET', async () => {
    const runNoActionId = '72000000-0000-4000-8000-000000000501';
    const runClarifyId = '72000000-0000-4000-8000-000000000502';

    const server = createMockStatusServer();
    server.setRunSteps(runNoActionId, [
      { status: 'queued' },
      { status: 'processing' },
      { status: 'completed', outcome: 'no_action', evidenceMessageIds: [] },
    ]);
    server.setRunSteps(runClarifyId, [
      {
        status: 'completed',
        outcome: 'needs_clarification',
        question: 'Nhóm chọn họp lúc 8h30 hay 10h ngày 02/12?',
        evidenceMessageIds: [MSG_A_1],
      },
    ]);
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    const completedRuns = [];

    const { rerender } = render(
      <ChatPanel
        token="tok-w02-valid"
        currentUser={OWNER_USER}
        groupId={GROUP_A}
        groupDetail={{ id: GROUP_A, name: 'Phòng Đồ Án A', myRole: 'owner' }}
        members={[]}
        roomError={null}
        analysisPollIntervalMs={15}
        latestAnalysisRun={{
          id: runNoActionId,
          runId: runNoActionId,
          groupId: GROUP_A,
          status: 'queued',
          location: `/api/v1/groups/${GROUP_A}/analysis-runs/${runNoActionId}`,
          triggerMessageId: MSG_A_1,
        }}
        onAnalysisRunCompleted={(run) => completedRuns.push(run)}
      />,
    );

    // 1. no_action hiển thị rõ ràng, hết chờ và ngừng GET
    const noActionEl = await screen.findByTestId('ai-run-outcome-no-action');
    expect(noActionEl).toHaveTextContent(/không dẫn tới lịch nhắc mới/i);
    expect(screen.getByTestId('ai-run-accepted')).toHaveTextContent(/no_action/i);
    expect(screen.queryByTestId('ai-run-polling-indicator')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ai-run-reminder-id')).not.toBeInTheDocument();

    const noActionCount = server.getPollRequests(runNoActionId).length;
    expect(noActionCount).toBe(3);
    await sleep(70);
    expect(server.getPollRequests(runNoActionId)).toHaveLength(noActionCount);

    // 2. needs_clarification hiển thị câu hỏi + căn cứ và bàn giao W03
    rerender(
      <ChatPanel
        token="tok-w02-valid"
        currentUser={OWNER_USER}
        groupId={GROUP_A}
        groupDetail={{ id: GROUP_A, name: 'Phòng Đồ Án A', myRole: 'owner' }}
        members={[]}
        roomError={null}
        analysisPollIntervalMs={15}
        latestAnalysisRun={{
          id: runClarifyId,
          runId: runClarifyId,
          groupId: GROUP_A,
          status: 'queued',
          location: `/api/v1/groups/${GROUP_A}/analysis-runs/${runClarifyId}`,
          triggerMessageId: MSG_A_1,
        }}
        onAnalysisRunCompleted={(run) => completedRuns.push(run)}
      />,
    );

    expect(await screen.findByTestId('ai-run-outcome-clarification')).toBeInTheDocument();
    expect(screen.getByTestId('ai-run-question')).toHaveTextContent(
      'Nhóm chọn họp lúc 8h30 hay 10h ngày 02/12?',
    );
    expect(screen.getByTestId('ai-run-evidence-ids')).toHaveTextContent(MSG_A_1);
    expect(completedRuns).toHaveLength(2);
    expect(completedRuns[0].outcome).toBe('no_action');
    expect(completedRuns[1]).toMatchObject({
      runId: runClarifyId,
      outcome: 'needs_clarification',
      question: 'Nhóm chọn họp lúc 8h30 hay 10h ngày 02/12?',
      evidenceMessageIds: [MSG_A_1],
    });
  });

  it('GET 200 với status failed → đọc và hiển thị errorCode (tách biệt với lỗi GET HTTP), thông báo người dùng và dừng polling', async () => {
    const failedRunId = '72000000-0000-4000-8000-000000000601';
    const server = createMockStatusServer();
    server.setRunSteps(failedRunId, [
      { status: 'processing' },
      { status: 'failed', errorCode: 'AI_TIMEOUT' },
    ]);
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    const completedRuns = [];

    render(
      <ChatPanel
        token="tok-w02-valid"
        currentUser={OWNER_USER}
        groupId={GROUP_A}
        groupDetail={{ id: GROUP_A, name: 'Phòng Đồ Án A', myRole: 'owner' }}
        members={[]}
        roomError={null}
        analysisPollIntervalMs={15}
        latestAnalysisRun={{
          id: failedRunId,
          runId: failedRunId,
          groupId: GROUP_A,
          status: 'queued',
          location: `/api/v1/groups/${GROUP_A}/analysis-runs/${failedRunId}`,
          triggerMessageId: MSG_A_1,
        }}
        onAnalysisRunCompleted={(run) => completedRuns.push(run)}
      />,
    );

    const failedDetail = await screen.findByTestId('ai-run-failed-detail');
    expect(failedDetail).toHaveAttribute('data-error-kind', 'run-failed');
    expect(screen.getByTestId('ai-run-error-code')).toHaveTextContent('AI_TIMEOUT');
    expect(screen.getByTestId('ai-run-accepted')).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('ai-run-accepted')).toHaveAttribute('data-run-status', 'failed');
    expect(screen.queryByTestId('ai-run-poll-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ai-run-polling-indicator')).not.toBeInTheDocument();
    expect(screen.queryByTestId('retry-poll-run-btn')).not.toBeInTheDocument();
    expect(completedRuns).toHaveLength(0);

    // Đảm bảo dừng hẳn polling sau khi gặp status=failed
    const callsAfterFail = server.getPollRequests(failedRunId).length;
    expect(callsAfterFail).toBe(2);
    await sleep(75);
    expect(server.getPollRequests(failedRunId)).toHaveLength(callsAfterFail);
  });

  it('Lỗi tải kết quả GET (HTTP 500 rồi lỗi mạng) được phân biệt với status=failed, cho phép thử lại cùng runId cho tới khi hoàn tất', async () => {
    const runId = '72000000-0000-4000-8000-000000000701';
    const location = `/api/v1/groups/${GROUP_A}/analysis-runs/${runId}`;

    const server = createMockStatusServer();
    server.setRunSteps(runId, [
      {
        httpError: {
          status: 500,
          code: 'INTERNAL_ERROR',
          message: 'Core Service tạm thời lỗi khi đọc kết quả.',
          requestId: 'req-get-500',
        },
      },
      { networkError: 'Failed to fetch' },
      { status: 'processing' },
      {
        status: 'completed',
        outcome: 'no_action',
        evidenceMessageIds: [],
      },
    ]);
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    const user = userEvent.setup();

    render(
      <ChatPanel
        token="tok-w02-valid"
        currentUser={OWNER_USER}
        groupId={GROUP_A}
        groupDetail={{ id: GROUP_A, name: 'Phòng Đồ Án A', myRole: 'owner' }}
        members={[]}
        roomError={null}
        analysisPollIntervalMs={15}
        latestAnalysisRun={{
          id: runId,
          runId,
          groupId: GROUP_A,
          status: 'queued',
          location,
          triggerMessageId: MSG_A_1,
        }}
      />,
    );

    // 1. Gặp HTTP 500 khi GET -> hiển thị lỗi tải GET (tách biệt hẳn với status=failed), dừng polling
    const httpErrBox = await screen.findByTestId('ai-run-poll-error');
    expect(httpErrBox).toHaveAttribute('data-error-kind', 'fetch-error');
    expect(httpErrBox).toHaveAttribute('data-http-status', '500');
    expect(httpErrBox).toHaveAttribute('data-error-code', 'INTERNAL_ERROR');
    expect(httpErrBox).toHaveTextContent('req-get-500');
    expect(screen.queryByTestId('ai-run-failed-detail')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ai-run-error')).not.toBeInTheDocument();

    // Không tự động bắn thêm GET khi đang ở trạng thái fetch_error
    expect(server.getPollRequests(runId)).toHaveLength(1);
    await sleep(60);
    expect(server.getPollRequests(runId)).toHaveLength(1);

    // 2. Bấm "Kiểm tra lại kết quả" -> gọi lại ĐÚNG cùng runId/Location -> lần này gặp lỗi mạng
    await user.click(screen.getByTestId('retry-poll-run-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('ai-run-poll-error')).toHaveAttribute(
        'data-error-code',
        'NETWORK_ERROR',
      );
    });
    expect(screen.getByTestId('ai-run-poll-error')).toHaveAttribute('data-http-status', '0');
    expect(server.getPollRequests(runId)).toHaveLength(2);
    expect(server.getPollRequests(runId)[1].rawUrl).toBe(location);

    // 3. Bấm "Kiểm tra lại kết quả" lần nữa -> processing -> completed (no_action) cùng runId, KHÔNG POST tạo run mới
    await user.click(screen.getByTestId('retry-poll-run-btn'));
    expect(await screen.findByTestId('ai-run-outcome-no-action')).toBeInTheDocument();
    expect(screen.getByTestId('ai-run-accepted')).toHaveAttribute('data-run-id', runId);

    const postRunCalls = server.recordedRequests.filter(
      (r) => r.method === 'POST' && r.path.endsWith('/analysis-runs'),
    );
    expect(postRunCalls).toHaveLength(0);
    expect(server.getPollRequests(runId)).toHaveLength(4);
    server.getPollRequests(runId).forEach((req) => {
      expect(req.rawUrl).toBe(location);
    });
  });

  it('Chuyển từ phòng A sang B khi còn chờ và có phản hồi về muộn → kết quả A không hiện ở B, ngừng GET ở A, quay lại A có thể kiểm tra lại run cũ', async () => {
    const lateResponseGate = createDeferred();
    let capturedAbortSignal = null;

    const server = createMockStatusServer({
      runStepsFactory: () => [
        { status: 'queued' },
        async (record) => {
          capturedAbortSignal = record.signal;
          await lateResponseGate.promise;
          return {
            status: 'completed',
            outcome: 'scheduled',
            reminderId: REMINDER_A_1,
            evidenceMessageIds: [MSG_A_1],
          };
        },
        {
          status: 'completed',
          outcome: 'scheduled',
          reminderId: REMINDER_A_1,
          evidenceMessageIds: [MSG_A_1],
        },
      ],
    });
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    const completedRuns = [];
    const user = userEvent.setup();

    render(
      <App
        analysisPollIntervalMs={15}
        onAnalysisRunCompleted={(run) => completedRuns.push(run)}
      />,
    );

    // Mở phòng A và gửi @AI
    await user.click(await screen.findByTestId(`room-item-${GROUP_A}`));
    expect(await screen.findByText('Chốt 10h ngày 02/12, nhắc trước 15 phút.')).toBeInTheDocument();

    await user.type(screen.getByLabelText(/Nội dung tin nhắn/i), '@AI chốt lịch phòng A.');
    await user.click(screen.getByTestId('send-message-submit'));

    // Chờ GET #2 của phòng A đang in-flight
    await waitFor(() => {
      expect(server.getPollRequests()).toHaveLength(2);
    });
    const runAId = server.createdRuns[0].runId;
    expect(capturedAbortSignal).not.toBeNull();
    expect(capturedAbortSignal.aborted).toBe(false);

    // Chuyển sang phòng B trong khi phòng A đang chờ GET #2!
    await user.click(screen.getByTestId(`room-item-${GROUP_B}`));
    expect(await screen.findByTestId('chat-room-title')).toHaveTextContent('Phòng Dự Án B');
    expect(await screen.findByText('Trao đổi sprint phòng B.')).toBeInTheDocument();

    // Request GET in-flight của phòng A đã bị phát tín hiệu abort
    expect(capturedAbortSignal.aborted).toBe(true);

    // Giải phóng phản hồi về muộn của phòng A (giả lập response vẫn trả về sau khi đổi phòng)
    lateResponseGate.resolve();
    await sleep(75);

    // Phòng B TUYỆT ĐỐI không hiện banner hay kết quả của phòng A, và KHÔNG gửi thêm GET nào cho phòng A
    expect(screen.queryByTestId('ai-run-accepted')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ai-run-outcome-scheduled')).not.toBeInTheDocument();
    expect(screen.queryByText(REMINDER_A_1)).not.toBeInTheDocument();
    expect(completedRuns).toHaveLength(0);
    expect(server.getPollRequests(runAId)).toHaveLength(2);

    // Quay lại phòng A -> thấy thông báo đã tạm dừng khi rời phòng, giữ nguyên run cũ và cho kiểm tra lại
    await user.click(screen.getByTestId(`room-item-${GROUP_A}`));
    expect(await screen.findByTestId('chat-room-title')).toHaveTextContent('Phòng Đồ Án A');

    const pausedNotice = await screen.findByTestId('ai-run-paused-notice');
    expect(pausedNotice).toHaveTextContent(/rời phòng/i);
    expect(screen.getByTestId('ai-run-accepted')).toHaveAttribute('data-run-id', runAId);
    expect(screen.getByTestId('ai-run-accepted')).toHaveAttribute('data-tracking-state', 'paused');

    // Không tự động spam GET cho tới khi người dùng chủ động bấm "Kiểm tra lại kết quả"
    expect(server.getPollRequests(runAId)).toHaveLength(2);

    await user.click(screen.getByTestId('retry-poll-run-btn'));
    expect(await screen.findByTestId('ai-run-outcome-scheduled')).toBeInTheDocument();
    expect(screen.getByTestId('ai-run-reminder-id')).toHaveTextContent(REMINDER_A_1);
    expect(server.getPollRequests(runAId)).toHaveLength(3);
    expect(completedRuns).toHaveLength(1);
    expect(completedRuns[0].runId).toBe(runAId);
  });

  it('Unmount khi đang chờ (cả đang đợi timer lẫn đang in-flight) sẽ hủy request và không tiếp tục gửi GET định kỳ', async () => {
    const runId = '72000000-0000-4000-8000-000000000801';
    const inFlightGate = createDeferred();
    let secondSignal = null;

    const server = createMockStatusServer();
    server.setRunSteps(runId, [
      { status: 'queued' },
      async (record) => {
        secondSignal = record.signal;
        await inFlightGate.promise;
        return { status: 'processing' };
      },
      { status: 'processing' },
    ]);
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    const { unmount } = render(
      <ChatPanel
        token="tok-w02-valid"
        currentUser={OWNER_USER}
        groupId={GROUP_A}
        groupDetail={{ id: GROUP_A, name: 'Phòng Đồ Án A', myRole: 'owner' }}
        members={[]}
        roomError={null}
        analysisPollIntervalMs={15}
        latestAnalysisRun={{
          id: runId,
          runId,
          groupId: GROUP_A,
          status: 'queued',
          location: `/api/v1/groups/${GROUP_A}/analysis-runs/${runId}`,
          triggerMessageId: MSG_A_1,
        }}
      />,
    );

    await waitFor(() => {
      expect(server.getPollRequests(runId)).toHaveLength(2);
    });
    expect(secondSignal).not.toBeNull();
    expect(secondSignal.aborted).toBe(false);

    // Unmount trong lúc GET #2 đang in-flight
    unmount();
    expect(secondSignal.aborted).toBe(true);

    // Kể cả khi phản hồi về muộn sau unmount và thời gian trôi qua nhiều chu kỳ, không có thêm GET nào
    inFlightGate.resolve();
    await sleep(90);
    expect(server.getPollRequests(runId)).toHaveLength(2);

    // Kiểm tra thêm ca unmount khi đang đợi timer giữa hai lượt GET (không có request in-flight)
    const timerRunId = '72000000-0000-4000-8000-000000000802';
    server.setRunSteps(timerRunId, [{ status: 'queued' }, { status: 'processing' }]);

    const { unmount: unmountDuringTimer } = render(
      <ChatPanel
        token="tok-w02-valid"
        currentUser={OWNER_USER}
        groupId={GROUP_A}
        groupDetail={{ id: GROUP_A, name: 'Phòng Đồ Án A', myRole: 'owner' }}
        members={[]}
        roomError={null}
        analysisPollIntervalMs={40}
        latestAnalysisRun={{
          id: timerRunId,
          runId: timerRunId,
          groupId: GROUP_A,
          status: 'queued',
          location: `/api/v1/groups/${GROUP_A}/analysis-runs/${timerRunId}`,
          triggerMessageId: MSG_A_1,
        }}
      />,
    );

    await waitFor(() => {
      expect(server.getPollRequests(timerRunId)).toHaveLength(1);
    });
    unmountDuringTimer();
    await sleep(120);
    expect(server.getPollRequests(timerRunId)).toHaveLength(1);
  });

  it('Người dùng bấm Dừng theo dõi sẽ ngừng polling và có thể kiểm tra lại cùng runId; 401 khi GET gọi onSessionExpired và dừng polling', async () => {
    const runId = '72000000-0000-4000-8000-000000000901';
    const server = createMockStatusServer();
    server.setRunSteps(runId, [
      { status: 'queued' },
      {
        httpError: {
          status: 401,
          code: 'UNAUTHENTICATED',
          message: 'Access token đã hết hạn.',
          requestId: 'req-get-401',
        },
      },
      {
        status: 'completed',
        outcome: 'no_action',
        evidenceMessageIds: [],
      },
    ]);
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    const sessionExpiredSpy = vi.fn();
    const user = userEvent.setup();

    render(
      <ChatPanel
        token="tok-w02-valid"
        currentUser={OWNER_USER}
        groupId={GROUP_A}
        groupDetail={{ id: GROUP_A, name: 'Phòng Đồ Án A', myRole: 'owner' }}
        members={[]}
        roomError={null}
        analysisPollIntervalMs={300}
        onSessionExpired={sessionExpiredSpy}
        latestAnalysisRun={{
          id: runId,
          runId,
          groupId: GROUP_A,
          status: 'queued',
          location: `/api/v1/groups/${GROUP_A}/analysis-runs/${runId}`,
          triggerMessageId: MSG_A_1,
        }}
      />,
    );

    await waitFor(() => {
      expect(server.getPollRequests(runId)).toHaveLength(1);
    });

    // 1. Dừng theo dõi thủ công -> không chạy tiếp poll theo timer
    fireEvent.click(screen.getByTestId('pause-poll-run-btn'));
    expect(await screen.findByTestId('ai-run-paused-notice')).toBeInTheDocument();
    await sleep(350);
    expect(server.getPollRequests(runId)).toHaveLength(1);

    // 2. Kiểm tra lại -> gặp 401 -> kích hoạt onSessionExpired và dừng polling
    await user.click(screen.getByTestId('retry-poll-run-btn'));
    await waitFor(() => {
      expect(sessionExpiredSpy).toHaveBeenCalledWith('Access token đã hết hạn.');
    });
    expect(screen.getByTestId('ai-run-poll-error')).toHaveAttribute('data-http-status', '401');
    await sleep(110);
    expect(server.getPollRequests(runId)).toHaveLength(2);

    // 3. Kiểm tra lại lần nữa (sau khi phiên đã được làm mới) -> hoàn tất cùng runId
    await user.click(screen.getByTestId('retry-poll-run-btn'));
    expect(await screen.findByTestId('ai-run-outcome-no-action')).toBeInTheDocument();
    expect(server.getPollRequests(runId)).toHaveLength(3);
  });
});
