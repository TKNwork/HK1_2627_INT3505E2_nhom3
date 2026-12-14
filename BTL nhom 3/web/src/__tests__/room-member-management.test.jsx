import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App.jsx';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const MEMBER_ID = '22222222-2222-4222-8222-222222222222';
const THIRD_ID = '33333333-3333-4333-8333-333333333333';
const GROUP_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function createRoomManagementMockServer({ includeThirdMember = true } = {}) {
  let seqCounter = 100;
  const nextUuid = () => {
    seqCounter += 1;
    return `00000000-0000-4000-8000-${String(seqCounter).padStart(12, '0')}`;
  };

  const users = new Map([
    [
      OWNER_ID,
      {
        id: OWNER_ID,
        displayName: 'Chủ phòng demo',
        email: 'owner@smartschedule.example.com',
        password: 'pw',
        systemRole: 'user',
        status: 'active',
      },
    ],
    [
      MEMBER_ID,
      {
        id: MEMBER_ID,
        displayName: 'Thành viên A',
        email: 'member@smartschedule.example.com',
        password: 'pw',
        systemRole: 'user',
        status: 'active',
      },
    ],
    [
      THIRD_ID,
      {
        id: THIRD_ID,
        displayName: 'Thành viên B',
        email: 'third@smartschedule.example.com',
        password: 'pw',
        systemRole: 'user',
        status: 'active',
      },
    ],
  ]);

  const tokens = new Map();
  const groups = new Map([
    [
      GROUP_ID,
      {
        id: GROUP_ID,
        name: 'Phòng Quản Lý Thành Viên',
        inviteCode: 'invite-room-mgmt',
      },
    ],
  ]);

  const memberships = new Map([
    [
      `${GROUP_ID}:${OWNER_ID}`,
      {
        id: '90000000-0000-4000-8000-000000000001',
        groupId: GROUP_ID,
        userId: OWNER_ID,
        role: 'owner',
        joinedAt: '2026-12-01T08:00:00+07:00',
      },
    ],
    [
      `${GROUP_ID}:${MEMBER_ID}`,
      {
        id: '90000000-0000-4000-8000-000000000002',
        groupId: GROUP_ID,
        userId: MEMBER_ID,
        role: 'member',
        joinedAt: '2026-12-01T08:05:00+07:00',
      },
    ],
  ]);

  if (includeThirdMember) {
    memberships.set(`${GROUP_ID}:${THIRD_ID}`, {
      id: '90000000-0000-4000-8000-000000000003',
      groupId: GROUP_ID,
      userId: THIRD_ID,
      role: 'member',
      joinedAt: '2026-12-01T08:10:00+07:00',
    });
  }

  let forcedError = null;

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

  function removeAndAutoDelete(gid, targetUserId) {
    memberships.delete(`${gid}:${targetUserId}`);
    const remaining = Array.from(memberships.values()).filter((m) => m.groupId === gid);
    const groupDeleted = remaining.length <= 1;
    if (groupDeleted) {
      groups.delete(gid);
      for (const m of remaining) {
        memberships.delete(`${gid}:${m.userId}`);
      }
    }
    return {
      groupId: gid,
      removedUserId: targetUserId,
      groupDeleted,
      remainingMemberCount: groupDeleted ? 0 : remaining.length,
    };
  }

  async function fetchHandler(input, init = {}) {
    const rawUrl = typeof input === 'string' ? input : input.url;
    const url = new URL(rawUrl, 'http://localhost');
    const path = url.pathname.slice('/api/v1'.length);
    const method = (init.method || 'GET').toUpperCase();
    const headers = new Headers(init.headers || {});
    const body = init.body ? JSON.parse(init.body) : null;

    if (method === 'POST' && path === '/sessions') {
      const user = Array.from(users.values()).find((u) => u.email === body?.email?.toLowerCase());
      if (!user || user.password !== body?.password) {
        return errorResponse(401, 'UNAUTHENTICATED', 'Sai thông tin.');
      }
      const token = `tok-${nextUuid()}`;
      tokens.set(token, user.id);
      return jsonResponse(201, {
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

    if (method === 'DELETE' && path === '/sessions/current') {
      tokens.clear();
      return jsonResponse(204, null);
    }

    const authHeader = headers.get('Authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : '';
    const callerId = tokens.get(token);
    const caller = callerId ? users.get(callerId) : null;
    if (!caller) {
      return errorResponse(401, 'UNAUTHENTICATED', 'Phiên không hợp lệ.');
    }

    if (method === 'GET' && path === '/me') {
      return jsonResponse(200, {
        id: caller.id,
        displayName: caller.displayName,
        email: caller.email,
        systemRole: caller.systemRole,
        status: caller.status,
      });
    }

    if (method === 'GET' && path === '/me/groups') {
      const items = Array.from(memberships.values())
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
    if (groupMatch && method === 'GET') {
      const gid = decodeURIComponent(groupMatch[1]);
      const g = groups.get(gid);
      if (!g) return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.');
      const m = memberships.get(`${gid}:${caller.id}`);
      if (!m) return errorResponse(403, 'FORBIDDEN', 'Cần tư cách thành viên trong phòng.');
      return jsonResponse(200, {
        id: g.id,
        name: g.name,
        myRole: m.role,
        ...(m.role === 'owner' ? { inviteCode: g.inviteCode } : {}),
      });
    }
    if (groupMatch && method === 'PATCH') {
      const gid = decodeURIComponent(groupMatch[1]);
      const g = groups.get(gid);
      if (!g) return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.');
      const m = memberships.get(`${gid}:${caller.id}`);
      if (!m) return errorResponse(403, 'FORBIDDEN', 'Cần tư cách thành viên trong phòng.');
      if (m.role !== 'owner') {
        return errorResponse(403, 'FORBIDDEN', 'Chỉ chủ phòng có quyền đổi tên phòng.');
      }
      const nextName = typeof body?.name === 'string' ? body.name.trim() : '';
      if (!nextName || nextName.length > 120) {
        return errorResponse(422, 'VALIDATION_ERROR', 'Tên phòng không hợp lệ.');
      }
      g.name = nextName;
      return jsonResponse(200, {
        id: g.id,
        name: g.name,
        myRole: 'owner',
        inviteCode: g.inviteCode,
      });
    }

    const membersMatch = /^\/groups\/([^/]+)\/memberships$/.exec(path);
    if (method === 'GET' && membersMatch) {
      const gid = decodeURIComponent(membersMatch[1]);
      if (!groups.get(gid)) return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.');
      if (!memberships.get(`${gid}:${caller.id}`)) {
        return errorResponse(403, 'FORBIDDEN', 'Cần tư cách thành viên trong phòng.');
      }
      const items = Array.from(memberships.values())
        .filter((m) => m.groupId === gid)
        .map((m) => ({
          ...m,
          displayName: users.get(m.userId)?.displayName || 'Người dùng ứng dụng',
        }));
      return jsonResponse(200, { items, nextCursor: null });
    }

    const leaveMatch = /^\/groups\/([^/]+)\/memberships\/me$/.exec(path);
    if (method === 'DELETE' && leaveMatch) {
      if (forcedError) {
        const err = forcedError;
        forcedError = null;
        return errorResponse(err.status, err.code, err.message);
      }
      const gid = decodeURIComponent(leaveMatch[1]);
      if (!groups.get(gid)) return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.');
      const callerMembership = memberships.get(`${gid}:${caller.id}`);
      if (!callerMembership) {
        return errorResponse(403, 'FORBIDDEN', 'Cần tư cách thành viên trong phòng.');
      }
      if (callerMembership.role === 'owner') {
        return errorResponse(
          409,
          'CONFLICT',
          'Chủ phòng không thể tự rời phòng. Hãy chuyển quyền chủ phòng cho thành viên khác trước.',
        );
      }
      return jsonResponse(200, removeAndAutoDelete(gid, caller.id));
    }

    const removeMatch = /^\/groups\/([^/]+)\/memberships\/([^/]+)$/.exec(path);
    if (method === 'DELETE' && removeMatch) {
      if (forcedError) {
        const err = forcedError;
        forcedError = null;
        return errorResponse(err.status, err.code, err.message);
      }
      const gid = decodeURIComponent(removeMatch[1]);
      const targetUserId = decodeURIComponent(removeMatch[2]);
      if (!groups.get(gid)) return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.');
      const callerMembership = memberships.get(`${gid}:${caller.id}`);
      if (!callerMembership) {
        return errorResponse(403, 'FORBIDDEN', 'Cần tư cách thành viên trong phòng.');
      }
      if (callerMembership.role !== 'owner') {
        return errorResponse(403, 'FORBIDDEN', 'Chỉ chủ phòng có quyền xóa thành viên khỏi phòng.');
      }
      if (targetUserId === caller.id) {
        return errorResponse(409, 'CONFLICT', 'Chủ phòng không thể tự xóa chính mình khỏi phòng.');
      }
      if (!memberships.has(`${gid}:${targetUserId}`)) {
        return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy thành viên trong phòng.');
      }
      return jsonResponse(200, removeAndAutoDelete(gid, targetUserId));
    }

    const transferMatch = /^\/groups\/([^/]+)\/owner$/.exec(path);
    if (method === 'PATCH' && transferMatch) {
      if (forcedError) {
        const err = forcedError;
        forcedError = null;
        return errorResponse(err.status, err.code, err.message);
      }
      const gid = decodeURIComponent(transferMatch[1]);
      if (!groups.get(gid)) return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.');
      const callerMembership = memberships.get(`${gid}:${caller.id}`);
      if (!callerMembership) {
        return errorResponse(403, 'FORBIDDEN', 'Cần tư cách thành viên trong phòng.');
      }
      if (callerMembership.role !== 'owner') {
        return errorResponse(403, 'FORBIDDEN', 'Chỉ chủ phòng có quyền chuyển quyền chủ phòng.');
      }
      const targetMembership = memberships.get(`${gid}:${body?.userId}`);
      if (!targetMembership) {
        return errorResponse(404, 'NOT_FOUND', 'Không tìm thấy thành viên đích trong phòng.');
      }
      callerMembership.role = 'member';
      targetMembership.role = 'owner';
      return jsonResponse(200, {
        ...targetMembership,
        displayName: users.get(targetMembership.userId)?.displayName || 'Người dùng ứng dụng',
      });
    }

    if (
      method === 'GET' &&
      (/^\/groups\/[^/]+\/messages$/.test(path) || /^\/groups\/[^/]+\/reminders$/.test(path))
    ) {
      return jsonResponse(200, { items: [], nextCursor: null });
    }

    return errorResponse(404, 'NOT_FOUND', `Unhandled mock route: ${method} ${path}`);
  }

  return {
    fetchHandler,
    groups,
    memberships,
    setNextError(status, code, message) {
      forcedError = { status, code, message };
    },
  };
}

async function loginAndOpenRoom(user, email) {
  await user.type(screen.getByLabelText(/Email/i), email);
  await user.type(screen.getByLabelText(/Mật khẩu/i), 'pw');
  await user.click(screen.getByRole('button', { name: /^Đăng nhập$/i }));
  await user.click(await screen.findByTestId(`room-item-${GROUP_ID}`));
  await screen.findByTestId('members-list');
}

describe('Room Member Management (kick, transfer ownership, leave, auto-delete)', () => {
  beforeEach(() => {
    window.history.pushState({}, '', '/');
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Chủ phòng xóa thành viên khỏi phòng 3 người (hủy dialog giữ nguyên, xác nhận xóa cập nhật danh sách) rồi xóa nốt người cuối cùng để tự động xóa phòng', async () => {
    const server = createRoomManagementMockServer({ includeThirdMember: true });
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    const user = userEvent.setup();
    render(<App />);
    await loginAndOpenRoom(user, 'owner@smartschedule.example.com');

    // 1. Thử bấm Xóa Thành viên B rồi bấm Hủy -> thành viên vẫn còn
    await user.click(await screen.findByTestId(`remove-member-btn-${THIRD_ID}`));
    const dialog = await screen.findByTestId('member-action-dialog');
    expect(within(dialog).getByText(/Thành viên B/i)).toBeInTheDocument();
    expect(within(dialog).queryByTestId('auto-delete-warning')).not.toBeInTheDocument();

    await user.click(within(dialog).getByTestId('member-action-cancel-btn'));
    expect(screen.getByTestId('members-list')).toHaveTextContent('Thành viên B');

    // 2. Bấm Xóa Thành viên B rồi Xác nhận -> còn 2 người, phòng vẫn tồn tại
    await user.click(screen.getByTestId(`remove-member-btn-${THIRD_ID}`));
    await user.click(within(screen.getByTestId('member-action-dialog')).getByTestId('member-action-confirm-btn'));

    expect(await screen.findByTestId('member-action-success')).toHaveTextContent(
      'Đã xóa Thành viên B khỏi phòng.',
    );
    await waitFor(() => {
      expect(screen.getByTestId('members-list')).not.toHaveTextContent('Thành viên B');
    });
    expect(server.groups.has(GROUP_ID)).toBe(true);

    // 3. Phòng còn 2 người -> bấm Xóa Thành viên A -> hiện cảnh báo tự động xóa phòng -> xác nhận -> phòng biến mất và điều hướng về /
    await user.click(screen.getByTestId(`remove-member-btn-${MEMBER_ID}`));
    const autoDeleteDialog = await screen.findByTestId('member-action-dialog');
    expect(within(autoDeleteDialog).getByTestId('auto-delete-warning')).toBeInTheDocument();

    await user.click(within(autoDeleteDialog).getByTestId('member-action-confirm-btn'));

    await waitFor(() => {
      expect(window.location.pathname).toBe('/');
    });
    expect(screen.getByTestId('topbar-notice')).toHaveTextContent('phòng đã tự động bị xóa');
    expect(screen.getByTestId('empty-groups')).toBeInTheDocument();
    expect(server.groups.has(GROUP_ID)).toBe(false);
  });

  it('Chủ phòng chuyển quyền chủ phòng cho thành viên khác rồi tự rời phòng, khiến phòng 2 người tự động bị xóa', async () => {
    const server = createRoomManagementMockServer({ includeThirdMember: false });
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    const user = userEvent.setup();
    render(<App />);
    await loginAndOpenRoom(user, 'owner@smartschedule.example.com');

    // Ban đầu là chủ phòng -> thấy mã mời và gợi ý phải chuyển quyền trước khi rời
    expect(await screen.findByTestId('owner-invite-box')).toBeInTheDocument();
    expect(screen.getByTestId('owner-leave-hint')).toBeInTheDocument();
    expect(screen.queryByTestId('leave-room-btn')).not.toBeInTheDocument();

    // Chuyển quyền chủ phòng cho Thành viên A
    await user.click(screen.getByTestId(`transfer-owner-btn-${MEMBER_ID}`));
    const transferDialog = await screen.findByTestId('member-action-dialog');
    expect(within(transferDialog).getByText(/Chuyển quyền chủ phòng\?/i)).toBeInTheDocument();
    await user.click(within(transferDialog).getByTestId('member-action-confirm-btn'));

    await waitFor(() => {
      expect(screen.queryByTestId('owner-invite-box')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('topbar-notice')).toHaveTextContent(
      'Đã chuyển quyền chủ phòng cho Thành viên A.',
    );
    expect(screen.queryByTestId(`remove-member-btn-${MEMBER_ID}`)).not.toBeInTheDocument();

    // Chủ phòng cũ giờ trở thành thành viên và thấy nút Rời phòng (không hiện cảnh báo tự động xóa phòng)
    expect(screen.queryByTestId('rename-room-btn')).not.toBeInTheDocument();
    expect(screen.queryByText(/nếu sau khi rời chỉ còn 1 người/i)).not.toBeInTheDocument();
    const leaveBtn = await screen.findByTestId('leave-room-btn');
    await user.click(leaveBtn);

    const leaveDialog = await screen.findByTestId('member-action-dialog');
    expect(within(leaveDialog).queryByTestId('auto-delete-warning')).not.toBeInTheDocument();
    await user.click(within(leaveDialog).getByTestId('member-action-confirm-btn'));

    await waitFor(() => {
      expect(window.location.pathname).toBe('/');
    });
    expect(screen.getByTestId('topbar-notice')).toHaveTextContent(
      'Bạn đã rời khỏi "Phòng Quản Lý Thành Viên".',
    );
    expect(screen.getByTestId('topbar-notice')).not.toHaveTextContent('tự động bị xóa');
    expect(server.groups.has(GROUP_ID)).toBe(false);
  });

  it.each(['detail', 'members'])('Giữ nguyên phòng mới khi phản hồi %s từ phòng cũ về muộn', async (responseType) => {
    const server = createRoomManagementMockServer();
    const otherRoom = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    server.groups.set(otherRoom, {
      id: otherRoom,
      name: 'Phòng khác',
      inviteCode: 'invite-other-room',
    });
    server.memberships.set(otherRoom + ':' + OWNER_ID, {
      id: '90000000-0000-4000-8000-000000000004',
      groupId: otherRoom,
      userId: OWNER_ID,
      role: 'owner',
      joinedAt: '2026-12-01T09:00:00+07:00',
    });

    let releaseResponse;
    const delay = new Promise((resolve) => {
      releaseResponse = resolve;
    });
    const path = '/api/v1/groups/' + GROUP_ID + (responseType === 'members' ? '/memberships' : '');
    let responseWaiting = false;
    vi.stubGlobal('fetch', vi.fn(async (input, init) => {
      const isTransferRefresh = server.memberships.get(GROUP_ID + ':' + OWNER_ID)?.role === 'member';
      const response = await server.fetchHandler(input, init);
      if (isTransferRefresh && (init?.method || 'GET') === 'GET'
          && new URL(input, window.location.origin).pathname === path) {
        responseWaiting = true;
        await delay;
      }
      return response;
    }));

    const user = userEvent.setup();
    render(<App />);
    await loginAndOpenRoom(user, 'owner@smartschedule.example.com');
    await user.click(screen.getByTestId('transfer-owner-btn-' + MEMBER_ID));
    const dialog = await screen.findByTestId('member-action-dialog');
    await user.click(within(dialog).getByTestId('member-action-confirm-btn'));
    await waitFor(() => expect(responseWaiting).toBe(true));

    await user.click(screen.getByTestId('room-item-' + otherRoom));
    await waitFor(() => expect(screen.getByTestId('owner-invite-box')).toHaveTextContent('invite-other-room'));
    await act(async () => releaseResponse());

    expect(screen.getByTestId('owner-invite-box')).toHaveTextContent('invite-other-room');
    expect(screen.getByTestId('rename-room-btn')).toBeInTheDocument();
    expect(within(screen.getByTestId('members-list')).queryByText('Thành viên A')).not.toBeInTheDocument();
  });

  it('Chủ phòng đổi tên phòng inline (validate tên rỗng, hủy giữ nguyên, lưu cập nhật cả header và sidebar); thành viên không thấy nút đổi tên', async () => {
    const server = createRoomManagementMockServer({ includeThirdMember: true });
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    const user = userEvent.setup();
    render(<App />);
    await loginAndOpenRoom(user, 'owner@smartschedule.example.com');

    // 1. Chủ phòng bấm Đổi tên -> thử nhập toàn khoảng trắng rồi Lưu -> hiển thị lỗi & aria-invalid="true"
    await user.click(await screen.findByTestId('rename-room-btn'));
    const input = await screen.findByTestId('rename-room-input');
    expect(input).toHaveAttribute('aria-invalid', 'false');

    await user.clear(input);
    await user.type(input, '   ');
    await user.click(screen.getByTestId('rename-room-save'));

    expect(await screen.findByTestId('rename-room-error')).toHaveTextContent(
      'Tên phòng không được để trống.',
    );
    expect(screen.getByTestId('rename-room-input')).toHaveAttribute('aria-invalid', 'true');

    // 2. Bấm Hủy -> quay về tên gốc
    await user.click(screen.getByTestId('rename-room-cancel'));
    expect(screen.getByTestId('chat-room-title')).toHaveTextContent('Phòng Quản Lý Thành Viên');

    // 3. Đổi sang tên mới hợp lệ -> header, sidebar và topbar notice đều cập nhật
    await user.click(screen.getByTestId('rename-room-btn'));
    const nextInput = await screen.findByTestId('rename-room-input');
    await user.clear(nextInput);
    await user.type(nextInput, 'Phòng Dự Án Đổi Tên');
    await user.click(screen.getByTestId('rename-room-save'));

    await waitFor(() => {
      expect(screen.getByTestId('chat-room-title')).toHaveTextContent('Phòng Dự Án Đổi Tên');
    });
    expect(screen.getByTestId(`room-item-${GROUP_ID}`)).toHaveTextContent('Phòng Dự Án Đổi Tên');
    expect(screen.getByTestId('topbar-notice')).toHaveTextContent(
      'Đã đổi tên phòng thành "Phòng Dự Án Đổi Tên".',
    );

    // 4. Đăng nhập bằng thành viên thường -> thấy tên mới nhưng không thấy nút Đổi tên
    await user.click(screen.getByTestId('logout-btn'));
    await loginAndOpenRoom(user, 'member@smartschedule.example.com');
    expect(screen.getByTestId('chat-room-title')).toHaveTextContent('Phòng Dự Án Đổi Tên');
    expect(screen.queryByTestId('rename-room-btn')).not.toBeInTheDocument();
  });

  it('Thành viên thường rời phòng 3 người thành công (phòng vẫn giữ cho 2 người còn lại) và hiển thị lỗi khi API từ chối', async () => {
    const server = createRoomManagementMockServer({ includeThirdMember: true });
    vi.stubGlobal('fetch', vi.fn(server.fetchHandler));

    const user = userEvent.setup();
    render(<App />);
    await loginAndOpenRoom(user, 'member@smartschedule.example.com');

    // Thành viên thường không thấy nút Xóa hay Chuyển chủ phòng, nhưng thấy nút Rời phòng
    expect(screen.queryByTestId(`remove-member-btn-${THIRD_ID}`)).not.toBeInTheDocument();
    expect(screen.queryByTestId(`transfer-owner-btn-${THIRD_ID}`)).not.toBeInTheDocument();

    // Giả lập lỗi 409 khi rời phòng -> hiển thị banner lỗi và giữ nguyên ở phòng
    server.setNextError(409, 'CONFLICT', 'Lỗi xung đột thử nghiệm.');
    await user.click(screen.getByTestId('leave-room-btn'));
    await user.click(within(await screen.findByTestId('member-action-dialog')).getByTestId('member-action-confirm-btn'));

    const errBanner = await screen.findByTestId('member-action-error');
    expect(errBanner).toHaveAttribute('data-error-status', '409');
    expect(errBanner).toHaveTextContent('Lỗi xung đột thử nghiệm.');
    expect(window.location.pathname).toBe(`/groups/${GROUP_ID}`);

    // Thử rời phòng thành công (3 người -> còn 2 người, không có cảnh báo tự xóa phòng)
    await user.click(screen.getByTestId('leave-room-btn'));
    const leaveDialog = await screen.findByTestId('member-action-dialog');
    expect(within(leaveDialog).queryByTestId('auto-delete-warning')).not.toBeInTheDocument();
    await user.click(within(leaveDialog).getByTestId('member-action-confirm-btn'));

    await waitFor(() => {
      expect(window.location.pathname).toBe('/');
    });
    expect(screen.getByTestId('topbar-notice')).toHaveTextContent(
      'Bạn đã rời khỏi "Phòng Quản Lý Thành Viên".',
    );
    expect(server.groups.has(GROUP_ID)).toBe(true);
    expect(
      Array.from(server.memberships.values()).filter((m) => m.groupId === GROUP_ID),
    ).toHaveLength(2);
  });
});
