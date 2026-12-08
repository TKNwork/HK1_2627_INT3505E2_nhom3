import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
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

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Mô phỏng Core API + hợp đồng C02 (POST /api/v1/groups/{groupId}/analysis-runs)
 * tuân thủ OpenAPI 3.1 và cơ chế chống trùng theo (userId, groupId, Idempotency-Key).
 */
function createMockAnalysisServer({
  failNextMessagePost = null,
  dropNextAnalysisResponse = false,
  deferMessagePostForGroup = null,
  deferAnalysisPostForGroup = null,
} = {}) {
  let idCounter = 500;
  const nextUuid = (prefix = '50000000') => {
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
        inviteCode: 'invite-room-a',
        lastSeq: 1,
      },
    ],
    [
      GROUP_B,
      {
        id: GROUP_B,
        name: 'Phòng Dự Án B',
        myRole: 'owner',
        inviteCode: 'invite-room-b',
        lastSeq: 1,
      },
    ],
  ]);

  const initialMsgA = {
    id: '20000000-0000-4000-8000-000000000001',
    groupId: GROUP_A,
    senderType: 'user',
    senderId: OWNER_USER.id,
    text: 'Đề xuất họp nhóm A lúc 10h sáng thứ Tư.',
    replyToId: null,
    seq: 1,
    sentAt: '2026-12-02T09:00:00+07:00',
  };

  const initialMsgB = {
    id: '30000000-0000-4000-8000-000000000001',
    groupId: GROUP_B,
    senderType: 'user',
    senderId: OWNER_USER.id,
    text: 'Thảo luận lịch sprint phòng B.',
    replyToId: null,
    seq: 1,
    sentAt: '2026-12-02T09:05:00+07:00',
  };

  const messagesByGroup = new Map([
    [GROUP_A, [initialMsgA]],
    [GROUP_B, [initialMsgB]],
  ]);

  // C02 idempotency store: key = `${userId}:${groupId}:${idempotencyKey}`
  const idempotencyStore = new Map();
  const createdRuns = [];
  const recordedRequests = [];

  let pendingMessageFailure = failNextMessagePost;
  let shouldDropAnalysisResponse = dropNextAnalysisResponse;
  let deferredMessageGate = deferMessagePostForGroup;
  let deferredAnalysisGate = deferAnalysisPostForGroup;

  function jsonResponse(status, body, extraHeaders = {}) {
    return new Response(body === null ? null : JSON.stringify(body), {
      status,
      headers: {
        ...(body === null ? {} : { 'Content-Type': 'application/json' }),
        ...extraHeaders,
      },
    });
  }

  function errorResponse(status, code, message, requestId = 'req-mock-w01') {
    return jsonResponse(status, { code, message, requestId });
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
      path,
      search: url.search,
      authorization: headers.get('Authorization'),
      idempotencyKey: headers.get('Idempotency-Key'),
      body,
    };
    recordedRequests.push(record);

    if (headers.get('Authorization') !== 'Bearer tok-w01-valid') {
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
        if (deferredMessageGate && deferredMessageGate.groupId === gid) {
          const gate = deferredMessageGate.gate;
          deferredMessageGate = null;
          await gate.promise;
        }

        if (pendingMessageFailure) {
          const fail = pendingMessageFailure;
          pendingMessageFailure = null;
          if (fail === 'NETWORK_ERROR') {
            throw new TypeError('Failed to fetch');
          }
          return errorResponse(fail.status, fail.code, fail.message, fail.requestId);
        }

        group.lastSeq += 1;
        const saved = {
          id: nextUuid('21000000'),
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
        record.responseMessageId = saved.id;
        return jsonResponse(201, saved);
      }
    }

    const analysisMatch = /^\/groups\/([^/]+)\/analysis-runs$/.exec(path);
    if (method === 'POST' && analysisMatch) {
      const gid = decodeURIComponent(analysisMatch[1]);
      const group = groups.get(gid);
      if (!group) return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.');

      const idemKey = headers.get('Idempotency-Key');
      if (!idemKey || idemKey.length < 1 || idemKey.length > 128) {
        return errorResponse(422, 'VALIDATION_ERROR', 'Thiếu hoặc sai Idempotency-Key.');
      }

      const allowedKeys = new Set(['triggerMessageId', 'focusMessageId']);
      if (
        !body?.triggerMessageId ||
        Object.keys(body).some((k) => !allowedKeys.has(k))
      ) {
        return errorResponse(422, 'VALIDATION_ERROR', 'Body không hợp lệ.');
      }

      const list = messagesByGroup.get(gid) || [];
      if (!list.some((m) => m.id === body.triggerMessageId)) {
        return errorResponse(422, 'VALIDATION_ERROR', 'triggerMessageId không thuộc phòng.');
      }
      if (body.focusMessageId && !list.some((m) => m.id === body.focusMessageId)) {
        return errorResponse(422, 'VALIDATION_ERROR', 'focusMessageId không thuộc phòng.');
      }

      if (deferredAnalysisGate && deferredAnalysisGate.groupId === gid) {
        const gate = deferredAnalysisGate.gate;
        deferredAnalysisGate = null;
        await gate.promise;
      }

      const canonicalPayload = JSON.stringify({
        triggerMessageId: body.triggerMessageId,
        focusMessageId: body.focusMessageId ?? null,
      });
      const scopeKey = `${OWNER_USER.id}:${gid}:${idemKey}`;
      let entry = idempotencyStore.get(scopeKey);

      if (entry) {
        if (entry.canonicalPayload !== canonicalPayload) {
          return errorResponse(
            409,
            'CONFLICT',
            'Cùng Idempotency-Key nhưng payload khác.',
          );
        }
      } else {
        const runId = nextUuid('71000000');
        const location = `/api/v1/groups/${gid}/analysis-runs/${runId}`;
        entry = {
          runId,
          status: 'queued',
          location,
          groupId: gid,
          triggerMessageId: body.triggerMessageId,
          focusMessageId: body.focusMessageId ?? null,
          idempotencyKey: idemKey,
          canonicalPayload,
        };
        idempotencyStore.set(scopeKey, entry);
        createdRuns.push(entry);
      }

      // Mô phỏng server đã tiếp nhận & tạo run nhưng response bị mất trên đường truyền
      if (shouldDropAnalysisResponse) {
        shouldDropAnalysisResponse = false;
        throw new TypeError('Failed to fetch');
      }

      return jsonResponse(
        202,
        { id: entry.runId, status: entry.status },
        { Location: entry.location },
      );
    }

    return errorResponse(404, 'NOT_FOUND', `Unhandled mock route: ${method} ${path}`);
  }

  return {
    fetchHandler,
    recordedRequests,
    createdRuns,
    initialMsgA,
    initialMsgB,
    setDropNextAnalysisResponse(flag) {
      shouldDropAnalysisResponse = flag;
    },
    setFailNextMessagePost(failure) {
      pendingMessageFailure = failure;
    },
    setDeferMessagePost(groupId, gate) {
      deferredMessageGate = { groupId, gate };
    },
    setDeferAnalysisPost(groupId, gate) {
      deferredAnalysisGate = { groupId, gate };
    },
  };
}

function seedAuthenticatedSession() {
  saveStoredSession({
    accessToken: 'tok-w01-valid',
    tokenType: 'Bearer',
    expiresIn: 900,
    user: OWNER_USER,
  });
}

describe('[T14-W01] Issue #54 · Gọi @AI từ tin nhắn thật trong phòng', () => {
  beforeEach(() => {
    seedAuthenticatedSession();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Gửi tin thường (hoặc email chứa @ai) không tạo analysis-run; gửi @AI gọi POST tin nhắn trước POST analysis-runs với ID khớp, hỗ trợ focusMessageId và bàn giao Location cho W02', async () => {
    const server = createMockAnalysisServer();
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    const handedOffRuns = [];
    const user = userEvent.setup();

    render(
      <ChatPanel
        token="tok-w01-valid"
        currentUser={OWNER_USER}
        groupId={GROUP_A}
        groupDetail={{ id: GROUP_A, name: 'Phòng Đồ Án A', myRole: 'owner' }}
        members={[]}
        roomError={null}
        onAnalysisRunCreated={(run) => handedOffRuns.push(run)}
      />,
    );

    expect(await screen.findByText(server.initialMsgA.text)).toBeInTheDocument();

    // 1. Gửi tin thường -> KHÔNG tạo analysis-run
    await user.type(
      screen.getByLabelText(/Nội dung tin nhắn/i),
      'Mọi người kiểm tra slide và gửi về team@ai.com nhé.',
    );
    await user.click(screen.getByTestId('send-message-submit'));

    expect(
      await screen.findByText('Mọi người kiểm tra slide và gửi về team@ai.com nhé.'),
    ).toBeInTheDocument();
    expect(
      server.recordedRequests.filter((r) => r.path.endsWith('/analysis-runs')),
    ).toHaveLength(0);
    expect(screen.queryByTestId('ai-run-accepted')).not.toBeInTheDocument();

    // 2. Gửi @AI không chọn ngữ cảnh -> POST /messages trước POST /analysis-runs, triggerMessageId khớp ID vừa lưu
    await user.type(
      screen.getByLabelText(/Nội dung tin nhắn/i),
      '@AI nhắc cả nhóm họp lúc 10h, trước 15 phút.',
    );
    expect(screen.getByTestId('ai-trigger-hint')).toBeInTheDocument();
    await user.click(screen.getByTestId('send-message-submit'));

    const acceptedBanner = await screen.findByTestId('ai-run-accepted');
    const postMsgReqs = server.recordedRequests.filter(
      (r) => r.method === 'POST' && r.path === `/groups/${GROUP_A}/messages`,
    );
    const postRunReqs = server.recordedRequests.filter(
      (r) => r.method === 'POST' && r.path === `/groups/${GROUP_A}/analysis-runs`,
    );

    expect(postMsgReqs).toHaveLength(2);
    expect(postRunReqs).toHaveLength(1);

    const triggerMsgReq = postMsgReqs[1];
    const firstRunReq = postRunReqs[0];

    expect(triggerMsgReq.order).toBeLessThan(firstRunReq.order);
    expect(firstRunReq.authorization).toBe('Bearer tok-w01-valid');
    expect(firstRunReq.idempotencyKey).toBeTruthy();
    expect(firstRunReq.idempotencyKey.length).toBeLessThanOrEqual(128);
    expect(firstRunReq.body).toEqual({
      triggerMessageId: triggerMsgReq.responseMessageId,
    });
    expect('focusMessageId' in firstRunReq.body).toBe(false);

    expect(acceptedBanner).toHaveAttribute('data-run-id', server.createdRuns[0].runId);
    expect(acceptedBanner).toHaveAttribute(
      'data-location',
      server.createdRuns[0].location,
    );
    expect(acceptedBanner).toHaveAttribute(
      'data-trigger-message-id',
      triggerMsgReq.responseMessageId,
    );
    expect(screen.getByTestId('ai-run-location')).toHaveTextContent(
      server.createdRuns[0].location,
    );

    expect(handedOffRuns).toHaveLength(1);
    expect(handedOffRuns[0]).toMatchObject({
      runId: server.createdRuns[0].runId,
      groupId: GROUP_A,
      status: 'queued',
      location: server.createdRuns[0].location,
      triggerMessageId: triggerMsgReq.responseMessageId,
      focusMessageId: null,
      idempotencyKey: firstRunReq.idempotencyKey,
    });

    // 3. Chọn ngữ cảnh (focusMessageId) và gửi lần gọi @AI mới -> gửi kèm focusMessageId và khóa mới khác lần 1
    const focusBtn = screen.getByTestId(`focus-btn-${server.initialMsgA.id}`);
    expect(focusBtn).toHaveAttribute('aria-pressed', 'false');
    await user.click(focusBtn);
    expect(focusBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('active-focus-banner')).toHaveTextContent(
      server.initialMsgA.text,
    );

    await user.type(
      screen.getByLabelText(/Nội dung tin nhắn/i),
      '@AI tổng hợp lịch theo tin này giúp nhóm.',
    );
    await user.click(screen.getByTestId('send-message-submit'));

    await waitFor(() => {
      expect(handedOffRuns).toHaveLength(2);
    });

    const postMsgReqsAfter = server.recordedRequests.filter(
      (r) => r.method === 'POST' && r.path === `/groups/${GROUP_A}/messages`,
    );
    const postRunReqsAfter = server.recordedRequests.filter(
      (r) => r.method === 'POST' && r.path === `/groups/${GROUP_A}/analysis-runs`,
    );

    const secondTriggerMsgId = postMsgReqsAfter[2].responseMessageId;
    const secondRunReq = postRunReqsAfter[1];

    expect(secondRunReq.body).toEqual({
      triggerMessageId: secondTriggerMsgId,
      focusMessageId: server.initialMsgA.id,
    });
    expect(secondRunReq.idempotencyKey).not.toBe(firstRunReq.idempotencyKey);
    expect(handedOffRuns[1]).toMatchObject({
      runId: server.createdRuns[1].runId,
      location: server.createdRuns[1].location,
      triggerMessageId: secondTriggerMsgId,
      focusMessageId: server.initialMsgA.id,
    });
    // Đã xóa ngữ cảnh sau khi gửi @AI thành công
    expect(screen.queryByTestId('active-focus-banner')).not.toBeInTheDocument();
  });

  it('Gửi tin @AI thất bại -> UI báo lỗi, giữ nguyên nội dung/ngữ cảnh và chưa gọi phân tích', async () => {
    const server = createMockAnalysisServer({
      failNextMessagePost: {
        status: 500,
        code: 'INTERNAL_ERROR',
        message: 'Core DB tạm thời lỗi khi lưu tin nhắn.',
        requestId: 'req-msg-fail-500',
      },
    });
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    const user = userEvent.setup();
    render(
      <ChatPanel
        token="tok-w01-valid"
        currentUser={OWNER_USER}
        groupId={GROUP_A}
        groupDetail={{ id: GROUP_A, name: 'Phòng Đồ Án A', myRole: 'owner' }}
        members={[]}
        roomError={null}
      />,
    );

    expect(await screen.findByText(server.initialMsgA.text)).toBeInTheDocument();

    await user.click(screen.getByTestId(`focus-btn-${server.initialMsgA.id}`));
    const textarea = screen.getByLabelText(/Nội dung tin nhắn/i);
    await user.type(textarea, '@AI tạo lịch họp lúc 10h.');
    await user.click(screen.getByTestId('send-message-submit'));

    const errBanner = await screen.findByTestId('send-message-error');
    expect(errBanner).toHaveTextContent('500');
    expect(errBanner).toHaveTextContent('INTERNAL_ERROR');
    expect(errBanner).toHaveTextContent('Core DB tạm thời lỗi khi lưu tin nhắn.');
    expect(errBanner).toHaveTextContent('req-msg-fail-500');

    // Không gọi POST /analysis-runs khi lưu tin thất bại
    expect(
      server.recordedRequests.filter((r) => r.path.endsWith('/analysis-runs')),
    ).toHaveLength(0);
    expect(server.createdRuns).toHaveLength(0);

    // Giữ nguyên nháp & ngữ cảnh để người dùng gửi lại thuận tiện
    expect(textarea).toHaveValue('@AI tạo lịch họp lúc 10h.');
    expect(screen.getByTestId('active-focus-banner')).toBeInTheDocument();
  });

  it('Mất response khi tạo run rồi retry -> gửi lại cùng Idempotency-Key và payload, server chỉ tạo một run; lần gọi @AI mới dùng khóa mới', async () => {
    const server = createMockAnalysisServer({
      dropNextAnalysisResponse: true,
    });
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    const handedOffRuns = [];
    const user = userEvent.setup();

    render(
      <ChatPanel
        token="tok-w01-valid"
        currentUser={OWNER_USER}
        groupId={GROUP_A}
        groupDetail={{ id: GROUP_A, name: 'Phòng Đồ Án A', myRole: 'owner' }}
        members={[]}
        roomError={null}
        onAnalysisRunCreated={(run) => handedOffRuns.push(run)}
      />,
    );

    expect(await screen.findByText(server.initialMsgA.text)).toBeInTheDocument();

    // Chọn ngữ cảnh và gửi tin @AI -> POST /messages OK, POST /analysis-runs mất response sau khi server đã tạo run
    await user.click(screen.getByTestId(`focus-btn-${server.initialMsgA.id}`));
    await user.type(
      screen.getByLabelText(/Nội dung tin nhắn/i),
      '@AI chốt lịch họp 10h sáng mai.',
    );
    await user.click(screen.getByTestId('send-message-submit'));

    const aiErrBanner = await screen.findByTestId('ai-run-error');
    expect(aiErrBanner).toHaveTextContent('NETWORK_ERROR');
    const savedMsgId = aiErrBanner.getAttribute('data-trigger-message-id');
    const originalKey = aiErrBanner.getAttribute('data-idempotency-key');
    expect(savedMsgId).toBeTruthy();
    expect(originalKey).toBeTruthy();

    // Tin nhắn đã lưu thành công (1 lần POST /messages), server đã có 1 run từ lần gọi bị mất response
    expect(
      server.recordedRequests.filter(
        (r) => r.method === 'POST' && r.path === `/groups/${GROUP_A}/messages`,
      ),
    ).toHaveLength(1);
    expect(server.createdRuns).toHaveLength(1);

    // Bấm "Thử gọi lại @AI" -> KHÔNG gửi lại POST /messages, chỉ retry POST /analysis-runs với cùng khóa & payload
    await user.click(screen.getByTestId('retry-analysis-run-btn'));

    const acceptedBanner = await screen.findByTestId('ai-run-accepted');
    expect(screen.queryByTestId('ai-run-error')).not.toBeInTheDocument();

    const msgPosts = server.recordedRequests.filter(
      (r) => r.method === 'POST' && r.path === `/groups/${GROUP_A}/messages`,
    );
    const runPosts = server.recordedRequests.filter(
      (r) => r.method === 'POST' && r.path === `/groups/${GROUP_A}/analysis-runs`,
    );

    expect(msgPosts).toHaveLength(1);
    expect(runPosts).toHaveLength(2);
    expect(runPosts[1].idempotencyKey).toBe(runPosts[0].idempotencyKey);
    expect(runPosts[1].idempotencyKey).toBe(originalKey);
    expect(runPosts[1].body).toEqual(runPosts[0].body);
    expect(runPosts[1].body).toEqual({
      triggerMessageId: savedMsgId,
      focusMessageId: server.initialMsgA.id,
    });

    // Server chỉ có ĐÚNG 1 run và bàn giao Location đó cho W02
    expect(server.createdRuns).toHaveLength(1);
    expect(acceptedBanner).toHaveAttribute('data-run-id', server.createdRuns[0].runId);
    expect(acceptedBanner).toHaveAttribute('data-location', server.createdRuns[0].location);
    expect(handedOffRuns).toHaveLength(1);
    expect(handedOffRuns[0].location).toBe(server.createdRuns[0].location);

    // Lần gọi @AI mới hoàn toàn -> tạo khóa mới và run mới (phân biệt với retry)
    await user.type(
      screen.getByLabelText(/Nội dung tin nhắn/i),
      '@AI chốt thêm lịch báo cáo chiều thứ Sáu.',
    );
    await user.click(screen.getByTestId('send-message-submit'));

    await waitFor(() => {
      expect(handedOffRuns).toHaveLength(2);
    });

    const runPostsAfterNewCall = server.recordedRequests.filter(
      (r) => r.method === 'POST' && r.path === `/groups/${GROUP_A}/analysis-runs`,
    );
    expect(runPostsAfterNewCall).toHaveLength(3);
    expect(runPostsAfterNewCall[2].idempotencyKey).not.toBe(originalKey);
    expect(runPostsAfterNewCall[2].body.triggerMessageId).not.toBe(savedMsgId);
    expect(server.createdRuns).toHaveLength(2);
  });

  it('Người dùng đổi từ phòng A sang phòng B trong khi gửi @AI -> request vẫn gắn với phòng A và tin A, kết quả không rò sang phòng B', async () => {
    const server = createMockAnalysisServer();
    const messageGate = createDeferred();
    server.setDeferMessagePost(GROUP_A, messageGate);
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    const user = userEvent.setup();
    render(<App />);

    // Mở phòng A
    await user.click(await screen.findByTestId(`room-item-${GROUP_A}`));
    expect(await screen.findByText(server.initialMsgA.text)).toBeInTheDocument();

    // Chọn ngữ cảnh phòng A và gửi tin @AI (POST /messages đang bị giữ in-flight)
    await user.click(screen.getByTestId(`focus-btn-${server.initialMsgA.id}`));
    await user.type(
      screen.getByLabelText(/Nội dung tin nhắn/i),
      '@AI tạo lịch cho phòng A lúc 10h.',
    );
    await user.click(screen.getByTestId('send-message-submit'));

    // Đợi request POST /messages phòng A đã thực sự được phát đi
    await waitFor(() => {
      expect(
        server.recordedRequests.some(
          (r) => r.method === 'POST' && r.path === `/groups/${GROUP_A}/messages`,
        ),
      ).toBe(true);
    });

    // Trong lúc đang gửi ở phòng A, người dùng đổi sang phòng B!
    await user.click(screen.getByTestId(`room-item-${GROUP_B}`));
    expect(await screen.findByTestId('chat-room-title')).toHaveTextContent('Phòng Dự Án B');
    expect(await screen.findByText(server.initialMsgB.text)).toBeInTheDocument();
    // Ô soạn tin ở phòng B trống và sẵn sàng gửi độc lập
    expect(screen.getByLabelText(/Nội dung tin nhắn/i)).toHaveValue('');

    // Giải phóng POST /messages của phòng A -> luồng vẫn phải tạo analysis-run cho PHÒNG A với tin của PHÒNG A
    messageGate.resolve();

    await waitFor(() => {
      expect(server.createdRuns).toHaveLength(1);
    });

    const msgPostA = server.recordedRequests.find(
      (r) => r.method === 'POST' && r.path === `/groups/${GROUP_A}/messages`,
    );
    const runPosts = server.recordedRequests.filter((r) =>
      r.path.endsWith('/analysis-runs'),
    );

    expect(runPosts).toHaveLength(1);
    expect(runPosts[0].path).toBe(`/groups/${GROUP_A}/analysis-runs`);
    expect(runPosts[0].body).toEqual({
      triggerMessageId: msgPostA.responseMessageId,
      focusMessageId: server.initialMsgA.id,
    });

    // Phòng B KHÔNG bị rò tin nhắn hay banner run của phòng A
    expect(
      screen.queryByText('@AI tạo lịch cho phòng A lúc 10h.'),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId('ai-run-accepted')).not.toBeInTheDocument();

    // Quay lại phòng A -> thấy đúng tin đã lưu và trạng thái run + Location của phòng A
    await user.click(screen.getByTestId(`room-item-${GROUP_A}`));
    expect(await screen.findByTestId('chat-room-title')).toHaveTextContent('Phòng Đồ Án A');
    expect(
      await screen.findByText('@AI tạo lịch cho phòng A lúc 10h.'),
    ).toBeInTheDocument();

    const roomAAccepted = await screen.findByTestId('ai-run-accepted');
    expect(roomAAccepted).toHaveAttribute('data-group-id', GROUP_A);
    expect(roomAAccepted).toHaveAttribute('data-run-id', server.createdRuns[0].runId);
    expect(roomAAccepted).toHaveAttribute('data-location', server.createdRuns[0].location);
    expect(roomAAccepted).toHaveAttribute(
      'data-trigger-message-id',
      msgPostA.responseMessageId,
    );
    expect(roomAAccepted).toHaveAttribute('data-focus-message-id', server.initialMsgA.id);
  });

  it('Đổi phòng khi POST analysis-runs đang chờ và bị mất response -> lỗi & nút retry vẫn gắn đúng phòng A khi quay lại', async () => {
    const server = createMockAnalysisServer({
      dropNextAnalysisResponse: true,
    });
    const analysisGate = createDeferred();
    server.setDeferAnalysisPost(GROUP_A, analysisGate);
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByTestId(`room-item-${GROUP_A}`));
    expect(await screen.findByText(server.initialMsgA.text)).toBeInTheDocument();

    await user.type(
      screen.getByLabelText(/Nội dung tin nhắn/i),
      '@AI nhắc nhóm A lúc 9h.',
    );
    await user.click(screen.getByTestId('send-message-submit'));

    // Chờ POST /analysis-runs của phòng A bắt đầu gửi
    await waitFor(() => {
      expect(
        server.recordedRequests.some(
          (r) => r.method === 'POST' && r.path === `/groups/${GROUP_A}/analysis-runs`,
        ),
      ).toBe(true);
    });

    await user.type(screen.getByLabelText(/Nội dung tin nhắn/i), 'Tin thường');
    await user.click(screen.getByTestId('send-message-submit'));
    expect(await screen.findByText('Tin thường')).toBeInTheDocument();

    // Chuyển sang phòng B rồi để request phòng A mất response
    await user.click(screen.getByTestId(`room-item-${GROUP_B}`));
    expect(await screen.findByTestId('chat-room-title')).toHaveTextContent('Phòng Dự Án B');
    analysisGate.resolve();

    // Đợi mock xử lý xong (tạo 1 run và ném lỗi mạng)
    await waitFor(() => {
      expect(server.createdRuns).toHaveLength(1);
    });
    // Phòng B không hiện lỗi của phòng A
    expect(screen.queryByTestId('ai-run-error')).not.toBeInTheDocument();

    // Quay lại phòng A -> thấy đúng banner lỗi + retry với cùng khóa của phòng A
    await user.click(screen.getByTestId(`room-item-${GROUP_A}`));
    const errBanner = await screen.findByTestId('ai-run-error');
    const firstKey = errBanner.getAttribute('data-idempotency-key');

    await user.type(screen.getByLabelText(/Nội dung tin nhắn/i), '@AI yêu cầu thứ hai');
    await user.click(screen.getByTestId('send-message-submit'));
    await waitFor(() => expect(screen.getByTestId('ai-run-accepted'))
      .toHaveAttribute('data-run-id', server.createdRuns[1]?.runId));
    await user.click(screen.getByTestId('retry-analysis-run-btn'));
    await waitFor(() => expect(screen.queryByTestId('ai-run-error')).not.toBeInTheDocument());

    const runPosts = server.recordedRequests.filter(
      (r) => r.method === 'POST' && r.path === `/groups/${GROUP_A}/analysis-runs`,
    );
    expect(runPosts).toHaveLength(3);
    expect(runPosts[0].idempotencyKey).toBe(firstKey);
    expect(runPosts[1].idempotencyKey).not.toBe(firstKey);
    expect(runPosts[2].idempotencyKey).toBe(firstKey);
    expect(runPosts[2].body).toEqual(runPosts[0].body);
    expect(server.createdRuns).toHaveLength(2);
    expect(screen.getAllByTestId('ai-run-accepted').map(banner => banner.dataset.runId))
      .toContain(server.createdRuns[0].runId);
  });
});
