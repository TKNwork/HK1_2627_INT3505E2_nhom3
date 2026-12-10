import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App.jsx';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Bộ mô phỏng Core API tuân thủ chặt chẽ OpenAPI 3.1 & services/core/app/{auth,rooms}.py
 * để kiểm thử tích hợp giao diện React trên mọi luồng thành công và lỗi của Issue #22-#25.
 */
function createMockCoreServer() {
  let seqCounter = 100;
  const nextUuid = () => {
    seqCounter += 1;
    const tail = String(seqCounter).padStart(12, '0');
    return `00000000-0000-4000-8000-${tail}`;
  };

  const users = new Map([
    [
      '11111111-1111-4111-8111-111111111111',
      {
        id: '11111111-1111-4111-8111-111111111111',
        displayName: 'Chủ phòng demo',
        email: 'owner@smartschedule.example.com',
        password: 'SmartSchedule-demo-13',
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
        password: 'SmartSchedule-demo-13',
        systemRole: 'user',
        status: 'active',
      },
    ],
    [
      '33333333-3333-4333-8333-333333333333',
      {
        id: '33333333-3333-4333-8333-333333333333',
        displayName: 'Người ngoài phòng demo',
        email: 'outsider@smartschedule.example.com',
        password: 'SmartSchedule-demo-13',
        systemRole: 'user',
        status: 'active',
      },
    ],
    [
      '44444444-4444-4444-8444-444444444444',
      {
        id: '44444444-4444-4444-8444-444444444444',
        displayName: 'Tài khoản bị khóa',
        email: 'locked@smartschedule.example.com',
        password: 'SmartSchedule-demo-13',
        systemRole: 'user',
        status: 'locked',
      },
    ],
  ]);

  const tokens = new Map(); // accessToken -> userId
  let activeRefreshUserId = null;

  const groups = new Map([
    [
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        name: 'Phòng Đồ Án Nhóm 3',
        inviteCode: 'invite-nhom3-demo',
        lastSeq: 0,
      },
    ],
    [
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        name: 'Phòng Riêng Chủ Phòng',
        inviteCode: 'invite-private-owner',
        lastSeq: 0,
      },
    ],
  ]);

  // key: `${groupId}:${userId}`
  const memberships = new Map([
    [
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:11111111-1111-4111-8111-111111111111',
      {
        id: '90000000-0000-4000-8000-000000000001',
        groupId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        userId: '11111111-1111-4111-8111-111111111111',
        role: 'owner',
        joinedAt: '2026-11-30T08:00:00+07:00',
      },
    ],
    [
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:22222222-2222-4222-8222-222222222222',
      {
        id: '90000000-0000-4000-8000-000000000002',
        groupId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        userId: '22222222-2222-4222-8222-222222222222',
        role: 'member',
        joinedAt: '2026-11-30T08:05:00+07:00',
      },
    ],
    [
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb:11111111-1111-4111-8111-111111111111',
      {
        id: '90000000-0000-4000-8000-000000000003',
        groupId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        userId: '11111111-1111-4111-8111-111111111111',
        role: 'owner',
        joinedAt: '2026-11-30T09:00:00+07:00',
      },
    ],
  ]);

  const messagesByGroup = new Map([
    ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', []],
    ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', []],
  ]);

  const recordedRequests = [];

  function jsonResponse(status, body) {
    return new Response(body === null ? null : JSON.stringify(body), {
      status,
      headers: body === null ? {} : { 'Content-Type': 'application/json' },
    });
  }

  function errorResponse(status, code, message) {
    return jsonResponse(status, {
      code,
      message,
      requestId: '99999999-9999-4999-8999-999999999999',
    });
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

  function seedMessages(groupId, count) {
    const group = groups.get(groupId);
    const list = messagesByGroup.get(groupId) || [];
    for (let i = 1; i <= count; i += 1) {
      group.lastSeq += 1;
      list.push({
        id: nextUuid(),
        groupId,
        senderType: 'user',
        senderId:
          i % 2 === 1
            ? '11111111-1111-4111-8111-111111111111'
            : '22222222-2222-4222-8222-222222222222',
        text: `Tin lịch sử #${group.lastSeq}`,
        replyToId: null,
        seq: group.lastSeq,
        sentAt: `2026-11-30T10:${String(i % 60).padStart(2, '0')}:00+07:00`,
      });
    }
    messagesByGroup.set(groupId, list);
  }

  function requireUser(headers) {
    const auth = headers.get('Authorization') || '';
    if (!auth.startsWith('Bearer ')) return null;
    const token = auth.slice('Bearer '.length);
    const uid = tokens.get(token);
    if (!uid) return null;
    const user = users.get(uid);
    if (!user || user.status !== 'active') return null;
    return user;
  }

  async function fetchHandler(input, init = {}) {
    const rawUrl = typeof input === 'string' ? input : input.url;
    // Khẳng định frontend chỉ gọi đường dẫn tương đối /api/v1/...
    expect(rawUrl.startsWith('/api/v1/')).toBe(true);

    const url = new URL(rawUrl, 'http://localhost');
    const path = url.pathname.slice('/api/v1'.length);
    const method = (init.method || 'GET').toUpperCase();
    const headers = new Headers(init.headers || {});
    const body = init.body ? JSON.parse(init.body) : null;

    recordedRequests.push({ method, path, search: url.search, headers, body });

    // POST /users
    if (method === 'POST' && path === '/users') {
      if (!body?.displayName || !body?.email?.includes('@') || !body?.password) {
        return errorResponse(422, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ.');
      }
      const lower = body.email.toLowerCase();
      const exists = Array.from(users.values()).some((u) => u.email === lower);
      if (exists) {
        return errorResponse(409, 'CONFLICT', 'Email đã tồn tại.');
      }
      const created = {
        id: nextUuid(),
        displayName: body.displayName,
        email: lower,
        password: body.password,
        systemRole: 'user',
        status: 'active',
      };
      users.set(created.id, created);
      return jsonResponse(201, publicUser(created));
    }

    // POST /sessions
    if (method === 'POST' && path === '/sessions') {
      if (!body?.email?.includes('@') || !body?.password) {
        return errorResponse(422, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ.');
      }
      const user = Array.from(users.values()).find(
        (u) => u.email === body.email.toLowerCase(),
      );
      if (!user || user.password !== body.password) {
        return errorResponse(
          401,
          'UNAUTHENTICATED',
          'Thông tin xác thực không hợp lệ hoặc phiên đã hết hiệu lực.',
        );
      }
      if (user.status === 'locked') {
        return errorResponse(403, 'FORBIDDEN', 'Tài khoản đã bị khóa.');
      }
      const token = `tok-${nextUuid()}`;
      tokens.set(token, user.id);
      activeRefreshUserId = user.id;
      return jsonResponse(201, {
        accessToken: token,
        tokenType: 'Bearer',
        expiresIn: 900,
        user: publicUser(user),
      });
    }

    // POST /sessions/refresh
    if (method === 'POST' && path === '/sessions/refresh') {
      if (!activeRefreshUserId) {
        return errorResponse(
          401,
          'UNAUTHENTICATED',
          'Thông tin xác thực không hợp lệ hoặc phiên đã hết hiệu lực.',
        );
      }
      const user = users.get(activeRefreshUserId);
      const token = `tok-${nextUuid()}`;
      tokens.set(token, user.id);
      return jsonResponse(200, {
        accessToken: token,
        tokenType: 'Bearer',
        expiresIn: 900,
        user: publicUser(user),
      });
    }

    // DELETE /sessions/current
    if (method === 'DELETE' && path === '/sessions/current') {
      if (!activeRefreshUserId) {
        return errorResponse(401, 'UNAUTHENTICATED', 'Phiên đã thu hồi.');
      }
      activeRefreshUserId = null;
      tokens.clear();
      return jsonResponse(204, null);
    }

    // Các endpoint cần xác thực
    const caller = requireUser(headers);
    if (!caller) {
      return errorResponse(
        401,
        'UNAUTHENTICATED',
        'Thông tin xác thực không hợp lệ hoặc phiên đã hết hiệu lực.',
      );
    }

    // GET /me
    if (method === 'GET' && path === '/me') {
      return jsonResponse(200, publicUser(caller));
    }

    // GET /me/groups
    if (method === 'GET' && path === '/me/groups') {
      const limit = Number(url.searchParams.get('limit') || '20');
      const cursor = url.searchParams.get('cursor');
      const myMemberships = Array.from(memberships.values())
        .filter((m) => m.userId === caller.id)
        .sort((a, b) => b.joinedAt.localeCompare(a.joinedAt));

      let startIdx = 0;
      if (cursor) {
        const found = myMemberships.findIndex((m) => m.groupId === cursor);
        if (found === -1) {
          return errorResponse(400, 'INVALID_QUERY', 'Cursor không hợp lệ.');
        }
        startIdx = found + 1;
      }

      const slice = myMemberships.slice(startIdx, startIdx + limit);
      const items = slice.map((m) => {
        const g = groups.get(m.groupId);
        const item = { id: g.id, name: g.name, myRole: m.role };
        if (m.role === 'owner') item.inviteCode = g.inviteCode;
        return item;
      });
      const hasMore = startIdx + limit < myMemberships.length;
      return jsonResponse(200, {
        items,
        nextCursor: hasMore ? items[items.length - 1].id : null,
      });
    }

    // POST /groups
    if (method === 'POST' && path === '/groups') {
      if (!body?.name?.trim()) {
        return errorResponse(422, 'VALIDATION_ERROR', 'Tên phòng không hợp lệ.');
      }
      const gid = nextUuid();
      const group = {
        id: gid,
        name: body.name.trim(),
        inviteCode: `inv-${gid.slice(-6)}`,
        lastSeq: 0,
      };
      groups.set(gid, group);
      memberships.set(`${gid}:${caller.id}`, {
        id: nextUuid(),
        groupId: gid,
        userId: caller.id,
        role: 'owner',
        joinedAt: new Date().toISOString(),
      });
      messagesByGroup.set(gid, []);
      return jsonResponse(201, {
        id: group.id,
        name: group.name,
        myRole: 'owner',
        inviteCode: group.inviteCode,
      });
    }

    // POST /memberships (inviteCode)
    if (method === 'POST' && path === '/memberships') {
      const group = Array.from(groups.values()).find(
        (g) => g.inviteCode === body?.inviteCode,
      );
      if (!group) {
        return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy mã mời.');
      }
      const key = `${group.id}:${caller.id}`;
      if (memberships.has(key)) {
        return errorResponse(409, 'CONFLICT', 'Tài khoản đã tham gia phòng.');
      }
      const m = {
        id: nextUuid(),
        groupId: group.id,
        userId: caller.id,
        role: 'member',
        joinedAt: new Date().toISOString(),
      };
      memberships.set(key, m);
      return jsonResponse(201, m);
    }

    // GET /groups/:groupId
    const groupDetailMatch = /^\/groups\/([^/]+)$/.exec(path);
    if (method === 'GET' && groupDetailMatch) {
      const gid = decodeURIComponent(groupDetailMatch[1]);
      const group = groups.get(gid);
      if (!group) {
        return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.');
      }
      const m = memberships.get(`${gid}:${caller.id}`);
      if (!m) {
        return errorResponse(403, 'FORBIDDEN', 'Cần tư cách thành viên trong phòng.');
      }
      const payload = { id: group.id, name: group.name, myRole: m.role };
      if (m.role === 'owner') payload.inviteCode = group.inviteCode;
      return jsonResponse(200, payload);
    }

    // GET & POST /groups/:groupId/memberships
    const groupMembersMatch = /^\/groups\/([^/]+)\/memberships$/.exec(path);
    if (groupMembersMatch) {
      const gid = decodeURIComponent(groupMembersMatch[1]);
      const group = groups.get(gid);
      if (!group) {
        return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.');
      }
      const callerMembership = memberships.get(`${gid}:${caller.id}`);
      if (!callerMembership) {
        return errorResponse(403, 'FORBIDDEN', 'Cần tư cách thành viên trong phòng.');
      }

      if (method === 'GET') {
        const items = Array.from(memberships.values())
          .filter((m) => m.groupId === gid)
          .map((m) => ({
            ...m,
            displayName: users.get(m.userId)?.displayName || 'Người dùng ứng dụng',
          }));
        return jsonResponse(200, { items, nextCursor: null });
      }

      if (method === 'POST') {
        if (!body?.userId || !UUID_REGEX.test(body.userId)) {
          return errorResponse(422, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ.');
        }
        if (callerMembership.role !== 'owner') {
          return errorResponse(403, 'FORBIDDEN', 'Chỉ chủ phòng có quyền thêm thành viên.');
        }
        const target = users.get(body.userId);
        if (!target) {
          return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy tài khoản đích.');
        }
        const key = `${gid}:${target.id}`;
        if (memberships.has(key)) {
          return errorResponse(
            409,
            'CONFLICT',
            'Tài khoản đã là thành viên của phòng.',
          );
        }
        const created = {
          id: nextUuid(),
          groupId: gid,
          userId: target.id,
          role: 'member',
          joinedAt: '2026-11-30T12:00:00+07:00',
        };
        memberships.set(key, created);
        return jsonResponse(201, created);
      }
    }

    // GET & POST /groups/:groupId/messages
    const groupMessagesMatch = /^\/groups\/([^/]+)\/messages$/.exec(path);
    if (groupMessagesMatch) {
      const gid = decodeURIComponent(groupMessagesMatch[1]);
      const group = groups.get(gid);
      if (!group) {
        return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.');
      }
      const callerMembership = memberships.get(`${gid}:${caller.id}`);
      if (!callerMembership) {
        return errorResponse(403, 'FORBIDDEN', 'Cần tư cách thành viên trong phòng.');
      }

      const list = messagesByGroup.get(gid) || [];

      if (method === 'GET') {
        const afterParam = url.searchParams.get('after');
        const limit = Number(url.searchParams.get('limit') || '20');
        const afterSeq = afterParam ? Number(afterParam) : 0;
        const filtered = list.filter((m) => m.seq > afterSeq);
        const page = filtered.slice(0, limit);
        const nextCursor =
          filtered.length > limit ? String(page[page.length - 1].seq) : null;
        return jsonResponse(200, { items: page, nextCursor });
      }

      if (method === 'POST') {
        // Kiểm tra không gửi trường thừa ngoài text & replyToId
        const allowedKeys = new Set(['text', 'replyToId']);
        if (
          !body?.text?.trim() ||
          Object.keys(body).some((k) => !allowedKeys.has(k))
        ) {
          return errorResponse(422, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ.');
        }
        if (body.replyToId) {
          const parentExists = list.some((m) => m.id === body.replyToId);
          if (!parentExists) {
            return errorResponse(
              422,
              'VALIDATION_ERROR',
              'Tin được trả lời phải thuộc cùng phòng.',
            );
          }
        }
        group.lastSeq += 1;
        const msg = {
          id: nextUuid(),
          groupId: gid,
          senderType: 'user',
          senderId: caller.id,
          text: body.text,
          replyToId: body.replyToId ?? null,
          seq: group.lastSeq,
          sentAt: '2026-11-30T11:30:00+07:00',
        };
        list.push(msg);
        messagesByGroup.set(gid, list);
        return jsonResponse(201, msg);
      }
    }

    return errorResponse(404, 'NOT_FOUND', `Unhandled mock route: ${method} ${path}`);
  }

  return {
    fetchHandler,
    recordedRequests,
    seedMessages,
  };
}

describe('SmartSchedule Web · Kiểm thử các Issue #22, #23, #24, #25', () => {
  let mockServer;

  beforeEach(() => {
    mockServer = createMockCoreServer();
    vi.stubGlobal('fetch', vi.fn(mockServer.fetchHandler));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Issue #22: Đăng nhập sai hiển thị lỗi; đăng nhập đúng mở vùng ứng dụng, lưu token và gọi API với Bearer token', async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(
      screen.getByRole('heading', { name: /Đăng nhập hệ thống/i }),
    ).toBeInTheDocument();

    // 1. Thử đăng nhập sai mật khẩu -> hiển thị lỗi 401
    await user.type(screen.getByLabelText(/Email/i), 'owner@smartschedule.example.com');
    await user.type(screen.getByLabelText(/Mật khẩu/i), 'sai-mat-khau');
    await user.click(screen.getByRole('button', { name: /^Đăng nhập$/i }));

    const alert = await screen.findByTestId('auth-error');
    expect(alert).toHaveTextContent('401');
    expect(alert).toHaveTextContent('UNAUTHENTICATED');
    expect(screen.queryByTestId('authenticated-app')).not.toBeInTheDocument();

    // 2. Thử tài khoản bị khóa -> hiển thị lỗi 403
    await user.clear(screen.getByLabelText(/Email/i));
    await user.clear(screen.getByLabelText(/Mật khẩu/i));
    await user.type(screen.getByLabelText(/Email/i), 'locked@smartschedule.example.com');
    await user.type(screen.getByLabelText(/Mật khẩu/i), 'SmartSchedule-demo-13');
    await user.click(screen.getByRole('button', { name: /^Đăng nhập$/i }));

    expect(await screen.findByTestId('auth-error')).toHaveTextContent('Tài khoản đã bị khóa');

    // 3. Đăng nhập hợp lệ -> mở khu vực người dùng đã đăng nhập + dùng Bearer token tải phòng
    await user.clear(screen.getByLabelText(/Email/i));
    await user.type(screen.getByLabelText(/Email/i), 'owner@smartschedule.example.com');
    await user.click(screen.getByRole('button', { name: /^Đăng nhập$/i }));

    expect(await screen.findByTestId('authenticated-app')).toBeInTheDocument();
    expect(screen.getByTestId('current-user-name')).toHaveTextContent('Chủ phòng demo');
    expect(screen.getByTestId('current-user-id')).toHaveTextContent(
      '11111111-1111-4111-8111-111111111111',
    );

    const groupsReq = mockServer.recordedRequests.find(
      (r) => r.method === 'GET' && r.path === '/me/groups',
    );
    expect(groupsReq).toBeTruthy();
    expect(groupsReq.headers.get('Authorization')).toMatch(/^Bearer tok-/);

    // 4. Đăng xuất kết thúc phiên
    await user.click(screen.getByTestId('logout-btn'));
    expect(
      await screen.findByRole('heading', { name: /Đăng nhập hệ thống/i }),
    ).toBeInTheDocument();
  });

  it('Issue #23: Mỗi tài khoản chỉ thấy đúng phòng của mình và chọn phòng điều hướng sang đúng màn hình chat', async () => {
    const user = userEvent.setup();
    render(<App />);

    // Đăng nhập bằng member -> chỉ thấy "Phòng Đồ Án Nhóm 3", KHÔNG thấy "Phòng Riêng Chủ Phòng"
    await user.type(screen.getByLabelText(/Email/i), 'member@smartschedule.example.com');
    await user.type(screen.getByLabelText(/Mật khẩu/i), 'SmartSchedule-demo-13');
    await user.click(screen.getByRole('button', { name: /^Đăng nhập$/i }));

    const roomList = await screen.findByTestId('room-list');
    expect(within(roomList).getByText('Phòng Đồ Án Nhóm 3')).toBeInTheDocument();
    expect(within(roomList).queryByText('Phòng Riêng Chủ Phòng')).not.toBeInTheDocument();

    // Bấm vào phòng -> điều hướng URL /groups/:groupId và mở trang chat của phòng
    await user.click(
      screen.getByTestId('room-item-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    );

    expect(window.location.pathname).toBe(
      '/groups/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    );
    expect(await screen.findByTestId('chat-room-title')).toHaveTextContent(
      'Phòng Đồ Án Nhóm 3',
    );
  });

  it('Issue #24: Hai tài khoản gửi, đọc và trả lời tin nhắn trỏ đúng tin gốc; tải lịch sử theo cursor after và báo lỗi 403 khi thiếu quyền', async () => {
    const groupId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    // Tạo sẵn 22 tin nhắn lịch sử để kiểm thử phân trang cursor (mặc định limit=20)
    mockServer.seedMessages(groupId, 22);

    const user = userEvent.setup();
    render(<App />);

    // 1. Tài khoản member đăng nhập, mở phòng và kiểm tra tải trang đầu (20 tin) + tải tiếp bằng cursor (after=20)
    await user.type(screen.getByLabelText(/Email/i), 'member@smartschedule.example.com');
    await user.type(screen.getByLabelText(/Mật khẩu/i), 'SmartSchedule-demo-13');
    await user.click(screen.getByRole('button', { name: /^Đăng nhập$/i }));

    await user.click(await screen.findByTestId(`room-item-${groupId}`));
    expect(await screen.findByText('Tin lịch sử #1')).toBeInTheDocument();
    expect(screen.getByText('Tin lịch sử #20')).toBeInTheDocument();
    expect(screen.queryByText('Tin lịch sử #21')).not.toBeInTheDocument();

    const loadMoreBtn = await screen.findByTestId('load-more-messages');
    expect(loadMoreBtn).toHaveTextContent('after=20');
    await user.click(loadMoreBtn);

    expect(await screen.findByText('Tin lịch sử #22')).toBeInTheDocument();
    expect(screen.queryByTestId('load-more-messages')).not.toBeInTheDocument();

    const cursorReq = mockServer.recordedRequests.find(
      (r) =>
        r.method === 'GET' &&
        r.path === `/groups/${groupId}/messages` &&
        r.search.includes('after=20'),
    );
    expect(cursorReq).toBeTruthy();

    // 2. Member gửi tin nhắn đề xuất giờ họp
    await user.type(
      screen.getByLabelText(/Nội dung tin nhắn/i),
      'Nhóm mình họp lúc 10h sáng thứ Tư nhé!',
    );
    await user.click(screen.getByRole('button', { name: /Gửi tin/i }));
    expect(
      await screen.findByText('Nhóm mình họp lúc 10h sáng thứ Tư nhé!'),
    ).toBeInTheDocument();

    const sentByMember = mockServer.recordedRequests.find(
      (r) => r.method === 'POST' && r.path === `/groups/${groupId}/messages`,
    );
    expect(sentByMember.body).toEqual({
      text: 'Nhóm mình họp lúc 10h sáng thứ Tư nhé!',
    });

    // 3. Chuyển sang tài khoản Chủ phòng -> đọc được tin của Member và bấm "Trả lời"
    await user.click(screen.getByTestId('logout-btn'));
    await user.type(screen.getByLabelText(/Email/i), 'owner@smartschedule.example.com');
    await user.type(screen.getByLabelText(/Mật khẩu/i), 'SmartSchedule-demo-13');
    await user.click(screen.getByRole('button', { name: /^Đăng nhập$/i }));

    await user.click(await screen.findByTestId(`room-item-${groupId}`));
    await user.click(await screen.findByTestId('load-more-messages'));

    const memberMsgCard = (
      await screen.findByText('Nhóm mình họp lúc 10h sáng thứ Tư nhé!')
    ).closest('article');
    const memberMsgId = memberMsgCard.getAttribute('id').replace(/^msg-/, '');

    await user.click(within(memberMsgCard).getByRole('button', { name: /Trả lời/i }));
    expect(screen.getByTestId('active-reply-banner')).toHaveTextContent(
      'Nhóm mình họp lúc 10h sáng thứ Tư nhé!',
    );

    await user.type(
      screen.getByLabelText(/Nội dung tin nhắn/i),
      'Chốt 10h sáng thứ Tư, nhắc trước 15 phút.',
    );
    await user.click(screen.getByRole('button', { name: /Gửi trả lời/i }));

    const replyCard = (
      await screen.findByText('Chốt 10h sáng thứ Tư, nhắc trước 15 phút.')
    ).closest('article');
    const replyMsgId = replyCard.getAttribute('id').replace(/^msg-/, '');
    const replyRef = within(replyCard).getByTestId(`reply-ref-${replyMsgId}`);
    expect(replyRef).toHaveAttribute('data-reply-to-id', memberMsgId);
    expect(replyRef).toHaveTextContent('Nhóm mình họp lúc 10h sáng thứ Tư nhé!');

    // 4. Đăng nhập bằng tài khoản ngoài phòng (outsider) và thử mở phòng -> hiển thị rõ lỗi 403 FORBIDDEN
    await user.click(screen.getByTestId('logout-btn'));
    await user.type(
      screen.getByLabelText(/Email/i),
      'outsider@smartschedule.example.com',
    );
    await user.type(screen.getByLabelText(/Mật khẩu/i), 'SmartSchedule-demo-13');
    await user.click(screen.getByRole('button', { name: /^Đăng nhập$/i }));

    expect(await screen.findByTestId('empty-groups')).toBeInTheDocument();
    await user.click(screen.getByTestId('sidebar-room-actions-toggle'));
    await user.type(screen.getByLabelText(/Mở phòng theo Group ID/i), groupId);
    await user.click(screen.getByRole('button', { name: /^Mở$/i }));

    const errorBanner = await screen.findByTestId('chat-error-banner');
    expect(errorBanner).toHaveTextContent('403');
    expect(errorBanner).toHaveTextContent('FORBIDDEN');
    expect(errorBanner).toHaveTextContent('Cần tư cách thành viên trong phòng.');
  });

  it('Issue #25: Chủ phòng thêm thành viên bằng userId thành công (người mới mở được phòng) và xử lý rõ lỗi 409 thêm trùng, 403 thiếu quyền', async () => {
    const groupId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const outsiderId = '33333333-3333-4333-8333-333333333333';
    const memberId = '22222222-2222-4222-8222-222222222222';

    const user = userEvent.setup();
    render(<App />);

    // 1. Thành viên thường (member) thử thêm người khác -> giao diện báo rõ lỗi 403 FORBIDDEN
    await user.type(screen.getByLabelText(/Email/i), 'member@smartschedule.example.com');
    await user.type(screen.getByLabelText(/Mật khẩu/i), 'SmartSchedule-demo-13');
    await user.click(screen.getByRole('button', { name: /^Đăng nhập$/i }));

    await user.click(await screen.findByTestId(`room-item-${groupId}`));
    expect(await screen.findByTestId('non-owner-hint')).toBeInTheDocument();

    await user.type(screen.getByLabelText(/User ID \(UUID\)/i), outsiderId);
    await user.click(screen.getByTestId('add-member-submit'));

    const forbiddenErr = await screen.findByTestId('add-member-error');
    expect(forbiddenErr).toHaveAttribute('data-error-status', '403');
    expect(forbiddenErr).toHaveTextContent('403');
    expect(forbiddenErr).toHaveTextContent('Chỉ chủ phòng có quyền thêm thành viên.');

    // 2. Chủ phòng (owner) đăng nhập -> thử thêm trùng member (409) rồi thêm thành công outsider (201)
    await user.click(screen.getByTestId('logout-btn'));
    await user.type(screen.getByLabelText(/Email/i), 'owner@smartschedule.example.com');
    await user.type(screen.getByLabelText(/Mật khẩu/i), 'SmartSchedule-demo-13');
    await user.click(screen.getByRole('button', { name: /^Đăng nhập$/i }));

    await user.click(await screen.findByTestId(`room-item-${groupId}`));
    expect(await screen.findByTestId('owner-invite-box')).toBeInTheDocument();

    // Thêm trùng -> 409 CONFLICT
    await user.type(screen.getByLabelText(/User ID \(UUID\)/i), memberId);
    await user.click(screen.getByTestId('add-member-submit'));

    const conflictErr = await screen.findByTestId('add-member-error');
    expect(conflictErr).toHaveAttribute('data-error-status', '409');
    expect(conflictErr).toHaveTextContent('409');
    expect(conflictErr).toHaveTextContent('Tài khoản đã là thành viên của phòng.');

    // Thêm thành công outsider chưa thuộc phòng -> 201 Created + danh sách thành viên cập nhật
    await user.clear(screen.getByLabelText(/User ID \(UUID\)/i));
    await user.type(screen.getByLabelText(/User ID \(UUID\)/i), outsiderId);
    await user.click(screen.getByTestId('add-member-submit'));

    expect(await screen.findByTestId('add-member-success')).toHaveTextContent(
      outsiderId,
    );
    await waitFor(() => {
      expect(screen.getByTestId('members-list')).toHaveTextContent(
        'Người ngoài phòng demo',
      );
    });

    // 3. Người vừa được thêm (outsider) đăng nhập -> thấy phòng trong GET /me/groups và mở được phòng chat!
    await user.click(screen.getByTestId('logout-btn'));
    await user.type(
      screen.getByLabelText(/Email/i),
      'outsider@smartschedule.example.com',
    );
    await user.type(screen.getByLabelText(/Mật khẩu/i), 'SmartSchedule-demo-13');
    await user.click(screen.getByRole('button', { name: /^Đăng nhập$/i }));

    const outsiderRoomBtn = await screen.findByTestId(`room-item-${groupId}`);
    expect(outsiderRoomBtn).toHaveTextContent('Phòng Đồ Án Nhóm 3');
    await user.click(outsiderRoomBtn);

    expect(await screen.findByTestId('chat-room-title')).toHaveTextContent(
      'Phòng Đồ Án Nhóm 3',
    );
    expect(screen.queryByTestId('chat-error-banner')).not.toBeInTheDocument();
  });
});
