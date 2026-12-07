import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App.jsx';
import { saveStoredSession } from '../api/client.js';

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

const GROUP_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const REMINDER_1 = '33333333-3333-4333-8333-333333333333';

const INITIAL_REMINDER_V1 = {
  id: REMINDER_1,
  groupId: GROUP_A,
  title: 'Họp nhóm',
  startsAt: '2026-12-02T10:00:00+07:00',
  timezone: 'Asia/Ho_Chi_Minh',
  location: 'Phòng B204',
  leadMinutes: 15,
  status: 'active',
  version: 1,
};

const STRONG_ETAG_PATTERN = /^"v([1-9][0-9]*)"$/;
const OFFSET_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/**
 * Mô phỏng Core API đầy đủ cho T14-W04 (#57) theo đúng hợp đồng C04 (#49) & C05 (#50):
 * - GET /groups/{groupId}/reminders: lọc status, sắp theo startsAt rồi id
 * - PATCH /groups/{groupId}/reminders/{reminderId}:
 *     * Kiểm tra Bearer token (401)
 *     * Kiểm tra quyền chủ phòng (403 FORBIDDEN)
 *     * Kiểm tra If-Match bắt buộc (428 PRECONDITION_REQUIRED) và đúng định dạng mạnh "v<N>" (422)
 *     * Kiểm tra body oneOf: { startsAt có offset } hoặc { status: "cancelled" } (422)
 *     * So phiên bản nguyên tử: lệch -> 412 VERSION_MISMATCH (không đổi lịch), khớp -> tăng version +1, trả 200 + ETag mạnh mới
 */
function createMockW04CoreServer({ initialReminders = [INITIAL_REMINDER_V1] } = {}) {
  const users = new Map([
    [OWNER_USER.id, OWNER_USER],
    [MEMBER_USER.id, MEMBER_USER],
  ]);

  const tokens = new Map([
    ['tok-owner-w04', OWNER_USER.id],
    ['tok-member-w04', MEMBER_USER.id],
  ]);

  const group = {
    id: GROUP_A,
    name: 'Phòng Đồ Án Tuần 14',
    inviteCode: 'inv-w04-room',
  };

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
  ];

  const reminders = initialReminders.map((item) => ({ ...item }));
  const recordedRequests = [];
  let nextPatchOverride = null;
  let nextGetRemindersOverride = null;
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

  function errorResponse(status, code, message, requestId) {
    return jsonResponse(status, {
      code,
      message,
      requestId: requestId || `req-w04-${++reqCounter}`,
    });
  }

  function authenticate(headers) {
    const auth = headers.get('Authorization') || headers.get('authorization') || '';
    const match = /^Bearer\s+(.+)$/i.exec(auth);
    if (!match) return null;
    const userId = tokens.get(match[1]);
    return userId ? users.get(userId) : null;
  }

  function findMembership(userId) {
    return memberships.find((m) => m.groupId === GROUP_A && m.userId === userId) || null;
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
      responseEtag: null,
    };
    recordedRequests.push(record);

    const finalize = (response) => {
      record.responseStatus = response.status;
      record.responseEtag = response.headers.get('etag');
      return response;
    };

    if (url.pathname === '/api/v1/sessions/refresh' && method === 'POST') {
      return finalize(
        errorResponse(401, 'UNAUTHENTICATED', 'Phiên đăng nhập đã hết hiệu lực.', 'req-refresh-401'),
      );
    }

    const actor = authenticate(headers);
    if (!actor) {
      return finalize(errorResponse(401, 'UNAUTHENTICATED', 'Thiếu hoặc sai access token.'));
    }

    if (url.pathname === '/api/v1/me' && method === 'GET') {
      return finalize(jsonResponse(200, actor));
    }

    if (url.pathname === '/api/v1/me/groups' && method === 'GET') {
      const m = findMembership(actor.id);
      const items = m
        ? [
            {
              id: group.id,
              name: group.name,
              myRole: m.role,
              ...(m.role === 'owner' ? { inviteCode: group.inviteCode } : {}),
            },
          ]
        : [];
      return finalize(jsonResponse(200, { items, nextCursor: null }));
    }

    const groupMatch = /^\/api\/v1\/groups\/([^/]+)$/.exec(url.pathname);
    if (groupMatch && method === 'GET') {
      const groupId = decodeURIComponent(groupMatch[1]);
      if (groupId !== GROUP_A) {
        return finalize(errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.'));
      }
      const m = findMembership(actor.id);
      if (!m) {
        return finalize(
          errorResponse(403, 'FORBIDDEN', 'Cần vai trò user và tư cách thành viên trong phòng.'),
        );
      }
      return finalize(
        jsonResponse(200, {
          id: group.id,
          name: group.name,
          myRole: m.role,
          ...(m.role === 'owner' ? { inviteCode: group.inviteCode } : {}),
        }),
      );
    }

    const membersMatch = /^\/api\/v1\/groups\/([^/]+)\/memberships$/.exec(url.pathname);
    if (membersMatch && method === 'GET') {
      const m = findMembership(actor.id);
      if (!m) {
        return finalize(errorResponse(403, 'FORBIDDEN', 'Bạn không phải thành viên phòng.'));
      }
      return finalize(
        jsonResponse(200, {
          items: memberships.map((item) => ({
            ...item,
            displayName: users.get(item.userId)?.displayName || 'Người dùng ứng dụng',
          })),
          nextCursor: null,
        }),
      );
    }

    const messagesMatch = /^\/api\/v1\/groups\/([^/]+)\/messages$/.exec(url.pathname);
    if (messagesMatch && method === 'GET') {
      const m = findMembership(actor.id);
      if (!m) {
        return finalize(errorResponse(403, 'FORBIDDEN', 'Bạn không phải thành viên phòng.'));
      }
      return finalize(jsonResponse(200, { items: [], nextCursor: null }));
    }

    const remindersMatch = /^\/api\/v1\/groups\/([^/]+)\/reminders$/.exec(url.pathname);
    if (remindersMatch && method === 'GET') {
      if (nextGetRemindersOverride) {
        const handler = nextGetRemindersOverride;
        nextGetRemindersOverride = null;
        const overridden = await handler({ actor, headers, record, errorResponse });
        if (overridden) {
          return finalize(overridden);
        }
      }
      const groupId = decodeURIComponent(remindersMatch[1]);
      if (groupId !== GROUP_A) {
        return finalize(errorResponse(404, 'NOT_FOUND', 'Không tìm thấy phòng.'));
      }
      const m = findMembership(actor.id);
      if (!m) {
        return finalize(errorResponse(403, 'FORBIDDEN', 'Bạn không phải thành viên phòng.'));
      }
      const statusParam = url.searchParams.get('status');
      const filtered = reminders
        .filter((item) => !statusParam || item.status === statusParam)
        .toSorted((a, b) => {
          const diff = Date.parse(a.startsAt) - Date.parse(b.startsAt);
          return diff !== 0 ? diff : a.id.localeCompare(b.id);
        })
        .map((item) => ({ ...item }));
      return finalize(jsonResponse(200, { items: filtered, nextCursor: null }));
    }

    const patchReminderMatch = /^\/api\/v1\/groups\/([^/]+)\/reminders\/([^/]+)$/.exec(
      url.pathname,
    );
    if (patchReminderMatch && method === 'PATCH') {
      if (nextPatchOverride) {
        const handler = nextPatchOverride;
        nextPatchOverride = null;
        const overridden = await handler({ actor, headers, body, record, errorResponse });
        if (overridden) {
          return finalize(overridden);
        }
      }

      const groupId = decodeURIComponent(patchReminderMatch[1]);
      const reminderId = decodeURIComponent(patchReminderMatch[2]);
      if (groupId !== GROUP_A) {
        return finalize(errorResponse(404, 'NOT_FOUND', 'Không tìm thấy lịch nhắc trong phòng.'));
      }

      const m = findMembership(actor.id);
      if (!m || m.role !== 'owner') {
        return finalize(
          errorResponse(403, 'FORBIDDEN', 'Chỉ chủ phòng được đổi giờ hoặc hủy lịch.'),
        );
      }

      const ifMatch = headers.get('if-match');
      if (!ifMatch) {
        return finalize(
          errorResponse(428, 'PRECONDITION_REQUIRED', 'Yêu cầu cần header If-Match.'),
        );
      }

      const etagMatch = STRONG_ETAG_PATTERN.exec(ifMatch.trim());
      if (!etagMatch) {
        return finalize(
          errorResponse(422, 'VALIDATION_ERROR', 'Header If-Match không đúng dạng ETag mạnh "vN".'),
        );
      }

      const target = reminders.find((item) => item.id === reminderId);
      if (!target) {
        return finalize(errorResponse(404, 'NOT_FOUND', 'Không tìm thấy lịch nhắc trong phòng.'));
      }

      const keys = body && typeof body === 'object' ? Object.keys(body) : [];
      const isReschedule =
        keys.length === 1 &&
        keys[0] === 'startsAt' &&
        typeof body.startsAt === 'string' &&
        OFFSET_DATETIME_PATTERN.test(body.startsAt);
      const isCancel =
        keys.length === 1 && keys[0] === 'status' && body.status === 'cancelled';

      if (!isReschedule && !isCancel) {
        return finalize(
          errorResponse(422, 'VALIDATION_ERROR', 'Body PATCH lịch không đúng schema OpenAPI.'),
        );
      }

      const expectedVersion = Number.parseInt(etagMatch[1], 10);
      if (expectedVersion !== target.version) {
        return finalize(
          errorResponse(
            412,
            'VERSION_MISMATCH',
            `Phiên bản lịch đã thay đổi (bạn gửi "v${expectedVersion}", máy chủ đang là "v${target.version}").`,
          ),
        );
      }

      if (isReschedule) {
        target.startsAt = body.startsAt;
      } else {
        target.status = 'cancelled';
      }
      target.version += 1;

      const newEtag = `"v${target.version}"`;
      return finalize(jsonResponse(200, { ...target }, { ETag: newEtag }));
    }

    return finalize(
      errorResponse(404, 'NOT_FOUND', `Chưa hỗ trợ tuyến ${method} ${url.pathname}`),
    );
  });

  return {
    fetchMock,
    recordedRequests,
    getReminder(reminderId = REMINDER_1) {
      const found = reminders.find((item) => item.id === reminderId);
      return found ? { ...found } : null;
    },
    setRole(userId, nextRole) {
      const m = memberships.find((item) => item.userId === userId);
      if (m) m.role = nextRole;
    },
    overrideNextPatch(fn) {
      nextPatchOverride = fn;
    },
    overrideNextGetReminders(fn) {
      nextGetRemindersOverride = fn;
    },
    mutateReminderDirectly(reminderId, patch) {
      const target = reminders.find((item) => item.id === reminderId);
      if (target) {
        Object.assign(target, patch);
      }
    },
  };
}

function seedAuthenticatedTab({ user, token, groupId = GROUP_A }) {
  saveStoredSession({
    accessToken: token,
    tokenType: 'Bearer',
    expiresIn: 900,
    user,
  });
  window.history.pushState({}, '', `/groups/${groupId}`);
}

describe('[T14-W04] Issue #57 · Cho chủ phòng đổi hoặc hủy lịch và xử lý xung đột', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
    window.history.pushState({}, '', '/');
  });

  it('Owner đổi 10h sang 11h gửi PATCH kèm If-Match mạnh và startsAt có offset → thẻ ghi 11h, nhắc 10h45, v2; Owner hủy → thành viên khác tải lại thấy cancelled', async () => {
    const server = createMockW04CoreServer();
    vi.stubGlobal('fetch', server.fetchMock);
    const user = userEvent.setup();

    seedAuthenticatedTab({ user: OWNER_USER, token: 'tok-owner-w04' });
    const ownerView = render(<App />);

    // 1. Thẻ lịch ban đầu ở 10:00 (nhắc 09:45), v1, chủ phòng có nút Đổi giờ & Hủy lịch
    const card = await screen.findByTestId(`reminder-card-${REMINDER_1}`);
    expect(within(card).getByTestId('reminder-starts-at')).toHaveTextContent('10:00 · 02/12/2026');
    expect(within(card).getByTestId('reminder-remind-at')).toHaveTextContent('09:45 · 02/12/2026');
    expect(within(card).getByTestId('reminder-version')).toHaveTextContent('v1');
    expect(within(card).getByTestId(`reminder-edit-btn-${REMINDER_1}`)).toBeInTheDocument();
    expect(within(card).getByTestId(`reminder-cancel-btn-${REMINDER_1}`)).toBeInTheDocument();

    // 2. Owner bấm Đổi giờ, đổi 10:00 -> 11:00
    await user.click(within(card).getByTestId(`reminder-edit-btn-${REMINDER_1}`));
    const editForm = within(card).getByTestId(`reminder-edit-form-${REMINDER_1}`);
    const dateInput = within(editForm).getByTestId(`reminder-date-input-${REMINDER_1}`);
    const timeInput = within(editForm).getByTestId(`reminder-time-input-${REMINDER_1}`);
    expect(dateInput).toHaveValue('2026-12-02');
    expect(timeInput).toHaveValue('10:00');
    expect(dateInput).toHaveAttribute('aria-invalid', 'false');
    expect(timeInput).toHaveAttribute('aria-invalid', 'false');

    fireEvent.change(timeInput, { target: { value: '11:00' } });
    expect(within(editForm).getByTestId(`reminder-starts-at-preview-${REMINDER_1}`)).toHaveTextContent(
      '2026-12-02T11:00:00+07:00',
    );
    expect(within(editForm).getByTestId(`reminder-edit-preview-${REMINDER_1}`)).toHaveTextContent(
      '10:45 · 02/12/2026',
    );

    await user.click(within(editForm).getByTestId(`reminder-save-btn-${REMINDER_1}`));

    // 3. Kiểm tra thẻ đồng bộ 11:00, giờ nhắc 10:45 và version v2 từ server
    await waitFor(() => {
      expect(within(card).getByTestId('reminder-starts-at')).toHaveTextContent('11:00 · 02/12/2026');
      expect(within(card).getByTestId('reminder-remind-at')).toHaveTextContent('10:45 · 02/12/2026');
      expect(within(card).getByTestId('reminder-version')).toHaveTextContent('v2');
      expect(card).toHaveAttribute('data-reminder-version', '2');
      expect(card).toHaveAttribute('data-reminder-status', 'active');
    });
    expect(within(card).getByTestId(`reminder-mutation-success-${REMINDER_1}`)).toHaveTextContent(
      'ETag mới: "v2"',
    );
    expect(within(card).queryByTestId(`reminder-edit-form-${REMINDER_1}`)).not.toBeInTheDocument();

    const rescheduleReq = server.recordedRequests.find(
      (r) => r.method === 'PATCH' && r.path.endsWith(`/reminders/${REMINDER_1}`),
    );
    expect(rescheduleReq).toBeDefined();
    expect(rescheduleReq.headers['if-match']).toBe('"v1"');
    expect(rescheduleReq.headers.authorization).toBe('Bearer tok-owner-w04');
    expect(rescheduleReq.body).toEqual({ startsAt: '2026-12-02T11:00:00+07:00' });
    expect(rescheduleReq.responseStatus).toBe(200);
    expect(rescheduleReq.responseEtag).toBe('"v2"');

    // 4. Owner bấm Hủy lịch -> chọn "Giữ lại lịch" trước -> không gọi PATCH
    await user.click(within(card).getByTestId(`reminder-cancel-btn-${REMINDER_1}`));
    const dialog = screen.getByTestId('cancel-reminder-dialog');
    expect(dialog).toHaveAttribute('open');
    await user.click(within(dialog).getByTestId('cancel-reminder-keep-btn'));
    expect(dialog).not.toHaveAttribute('open');
    expect(
      server.recordedRequests.filter((r) => r.method === 'PATCH'),
    ).toHaveLength(1);

    // 5. Owner bấm Hủy lịch lần nữa -> Xác nhận hủy lịch -> gửi PATCH If-Match: "v2", { status: "cancelled" }
    await user.click(within(card).getByTestId(`reminder-cancel-btn-${REMINDER_1}`));
    expect(dialog).toHaveAttribute('open');
    await user.click(within(dialog).getByTestId('cancel-reminder-confirm-btn'));

    await waitFor(() => {
      expect(card).toHaveAttribute('data-reminder-status', 'cancelled');
      expect(card).toHaveAttribute('data-reminder-version', '3');
      expect(within(card).getByTestId('reminder-status')).toHaveTextContent('Đã hủy');
      expect(within(card).getByTestId('reminder-version')).toHaveTextContent('v3');
    });
    expect(within(card).queryByTestId(`reminder-owner-actions-${REMINDER_1}`)).not.toBeInTheDocument();

    const patchRequests = server.recordedRequests.filter((r) => r.method === 'PATCH');
    expect(patchRequests).toHaveLength(2);
    expect(patchRequests[1].headers['if-match']).toBe('"v2"');
    expect(patchRequests[1].body).toEqual({ status: 'cancelled' });
    expect(patchRequests[1].responseStatus).toBe(200);
    expect(patchRequests[1].responseEtag).toBe('"v3"');

    // 6. Thành viên khác mở/tải lại phòng -> thấy trạng thái cancelled, 11:00 và v3 (không có nút sửa/hủy)
    ownerView.unmount();
    seedAuthenticatedTab({ user: MEMBER_USER, token: 'tok-member-w04' });
    render(<App />);

    const memberCard = await screen.findByTestId(`reminder-card-${REMINDER_1}`);
    expect(memberCard).toHaveAttribute('data-reminder-status', 'cancelled');
    expect(memberCard).toHaveAttribute('data-reminder-version', '3');
    expect(within(memberCard).getByTestId('reminder-status')).toHaveTextContent('Đã hủy');
    expect(within(memberCard).getByTestId('reminder-starts-at')).toHaveTextContent(
      '11:00 · 02/12/2026',
    );
    expect(within(memberCard).getByTestId('reminder-version')).toHaveTextContent('v3');
    expect(screen.getByTestId('reminders-readonly-hint')).toBeInTheDocument();
    expect(within(memberCard).queryByTestId(`reminder-edit-btn-${REMINDER_1}`)).not.toBeInTheDocument();
    expect(within(memberCard).queryByTestId(`reminder-cancel-btn-${REMINDER_1}`)).not.toBeInTheDocument();
  });

  it('Hai tab mở cùng v1: Tab A đổi 10h→11h lưu thành công (v2); Tab B sửa từ bản cũ v1 → nhận 412, tải bản v2 mới nhất, hiện xung đột và giữ dữ liệu Tab A (hỗ trợ quyết định lại)', async () => {
    const server = createMockW04CoreServer();
    vi.stubGlobal('fetch', server.fetchMock);
    const user = userEvent.setup();

    seedAuthenticatedTab({ user: OWNER_USER, token: 'tok-owner-w04' });

    // Dựng song song 2 phiên Web (Tab A và Tab B) cùng mở một phòng và cùng tải bản v1
    const tabAContainer = document.createElement('div');
    const tabBContainer = document.createElement('div');
    document.body.append(tabAContainer, tabBContainer);

    const tabA = render(<App />, { container: tabAContainer });
    const tabB = render(<App />, { container: tabBContainer });

    const cardA = await within(tabAContainer).findByTestId(`reminder-card-${REMINDER_1}`);
    const cardB = await within(tabBContainer).findByTestId(`reminder-card-${REMINDER_1}`);

    expect(within(cardA).getByTestId('reminder-version')).toHaveTextContent('v1');
    expect(within(cardB).getByTestId('reminder-version')).toHaveTextContent('v1');

    // Tab A đổi 10:00 -> 11:00 và lưu thành công (v1 -> v2)
    await user.click(within(cardA).getByTestId(`reminder-edit-btn-${REMINDER_1}`));
    const formA = within(cardA).getByTestId(`reminder-edit-form-${REMINDER_1}`);
    fireEvent.change(within(formA).getByTestId(`reminder-time-input-${REMINDER_1}`), {
      target: { value: '11:00' },
    });
    await user.click(within(formA).getByTestId(`reminder-save-btn-${REMINDER_1}`));

    await waitFor(() => {
      expect(within(cardA).getByTestId('reminder-starts-at')).toHaveTextContent('11:00 · 02/12/2026');
      expect(within(cardA).getByTestId('reminder-version')).toHaveTextContent('v2');
    });

    // Tab B vẫn đang giữ bản cũ v1 (10:00), sửa sang 14:00 và bấm lưu
    expect(within(cardB).getByTestId('reminder-version')).toHaveTextContent('v1');
    await user.click(within(cardB).getByTestId(`reminder-edit-btn-${REMINDER_1}`));
    const formB = within(cardB).getByTestId(`reminder-edit-form-${REMINDER_1}`);
    fireEvent.change(within(formB).getByTestId(`reminder-time-input-${REMINDER_1}`), {
      target: { value: '14:00' },
    });
    await user.click(within(formB).getByTestId(`reminder-save-btn-${REMINDER_1}`));

    // Tab B nhận 412 VERSION_MISMATCH, tự tải lại bản v2 mới nhất (11:00) của Tab A và hiện khung xử lý xung đột
    const conflictBannerB = await within(cardB).findByTestId(`reminder-conflict-${REMINDER_1}`);
    expect(conflictBannerB).toHaveAttribute('data-error-status', '412');
    expect(conflictBannerB).toHaveAttribute('data-error-code', 'VERSION_MISMATCH');

    await waitFor(() => {
      expect(conflictBannerB).toHaveAttribute('data-latest-version', '2');
      expect(within(cardB).getByTestId('reminder-starts-at')).toHaveTextContent('11:00 · 02/12/2026');
      expect(within(cardB).getByTestId('reminder-remind-at')).toHaveTextContent('10:45 · 02/12/2026');
      expect(within(cardB).getByTestId('reminder-version')).toHaveTextContent('v2');
    });

    expect(within(conflictBannerB).getByTestId(`reminder-conflict-latest-${REMINDER_1}`)).toHaveTextContent(
      'Bản mới nhất từ máy chủ (v2): 11:00 · 02/12/2026',
    );
    expect(within(conflictBannerB).getByTestId(`reminder-conflict-latest-${REMINDER_1}`)).toHaveTextContent(
      'Yêu cầu trước từ bản cũ (v1): Đổi sang 14:00 · 02/12/2026',
    );
    expect(within(cardB).queryByTestId(`reminder-mutation-success-${REMINDER_1}`)).not.toBeInTheDocument();

    // Kiểm tra dữ liệu trên máy chủ vẫn giữ đúng bản của Tab A (11:00, v2)
    expect(server.getReminder(REMINDER_1)).toMatchObject({
      startsAt: '2026-12-02T11:00:00+07:00',
      version: 2,
      status: 'active',
    });

    // Kiểm tra 2 request PATCH cạnh tranh cùng gửi If-Match: "v1" -> 1 trả 200, 1 trả 412
    const patchRequests = server.recordedRequests.filter((r) => r.method === 'PATCH');
    expect(patchRequests).toHaveLength(2);
    expect(patchRequests[0].headers['if-match']).toBe('"v1"');
    expect(patchRequests[0].responseStatus).toBe(200);
    expect(patchRequests[1].headers['if-match']).toBe('"v1"');
    expect(patchRequests[1].responseStatus).toBe(412);

    // Người dùng ở Tab B chọn "Giữ bản mới (v2)" -> giữ nguyên dữ liệu Tab A, không gửi PATCH nào thêm
    await user.click(within(conflictBannerB).getByTestId(`reminder-conflict-keep-${REMINDER_1}`));
    expect(within(cardB).queryByTestId(`reminder-conflict-${REMINDER_1}`)).not.toBeInTheDocument();
    expect(within(cardB).getByTestId('reminder-starts-at')).toHaveTextContent('11:00 · 02/12/2026');
    expect(server.recordedRequests.filter((r) => r.method === 'PATCH')).toHaveLength(2);

    // Kịch bản tiếp theo: Tab A đổi 11:00 -> 12:00 (v2 -> v3); Tab B đang giữ v2 thử đổi sang 15:00 -> 412,
    // tải bản v3 (12:00), rồi người dùng ở Tab B chọn "Sửa lại từ bản v3" và lưu 15:00 với If-Match: "v3" -> thành công v4
    await user.click(within(cardA).getByTestId(`reminder-edit-btn-${REMINDER_1}`));
    const formA2 = within(cardA).getByTestId(`reminder-edit-form-${REMINDER_1}`);
    fireEvent.change(within(formA2).getByTestId(`reminder-time-input-${REMINDER_1}`), {
      target: { value: '12:00' },
    });
    await user.click(within(formA2).getByTestId(`reminder-save-btn-${REMINDER_1}`));
    await waitFor(() => {
      expect(within(cardA).getByTestId('reminder-version')).toHaveTextContent('v3');
    });

    await user.click(within(cardB).getByTestId(`reminder-edit-btn-${REMINDER_1}`));
    const formB2 = within(cardB).getByTestId(`reminder-edit-form-${REMINDER_1}`);
    fireEvent.change(within(formB2).getByTestId(`reminder-time-input-${REMINDER_1}`), {
      target: { value: '15:00' },
    });
    await user.click(within(formB2).getByTestId(`reminder-save-btn-${REMINDER_1}`));

    const rescheduleConflictB = await within(cardB).findByTestId(`reminder-conflict-${REMINDER_1}`);
    await waitFor(() => {
      expect(rescheduleConflictB).toHaveAttribute('data-latest-version', '3');
      expect(within(cardB).getByTestId('reminder-starts-at')).toHaveTextContent('12:00 · 02/12/2026');
      expect(within(cardB).getByTestId('reminder-version')).toHaveTextContent('v3');
    });

    await user.click(
      within(rescheduleConflictB).getByTestId(`reminder-conflict-retry-edit-${REMINDER_1}`),
    );
    const retryFormB = within(cardB).getByTestId(`reminder-edit-form-${REMINDER_1}`);
    expect(within(retryFormB).getByTestId(`reminder-edit-conflict-hint-${REMINDER_1}`)).toHaveTextContent(
      '12:00 · 02/12/2026',
    );
    expect(within(retryFormB).getByTestId(`reminder-time-input-${REMINDER_1}`)).toHaveValue('15:00');
    await user.click(within(retryFormB).getByTestId(`reminder-save-btn-${REMINDER_1}`));

    await waitFor(() => {
      expect(within(cardB).getByTestId('reminder-starts-at')).toHaveTextContent('15:00 · 02/12/2026');
      expect(within(cardB).getByTestId('reminder-remind-at')).toHaveTextContent('14:45 · 02/12/2026');
      expect(within(cardB).getByTestId('reminder-version')).toHaveTextContent('v4');
    });
    const retryEditPatch = server.recordedRequests.filter((r) => r.method === 'PATCH').at(-1);
    expect(retryEditPatch.headers['if-match']).toBe('"v3"');
    expect(retryEditPatch.body).toEqual({ startsAt: '2026-12-02T15:00:00+07:00' });
    expect(retryEditPatch.responseStatus).toBe(200);

    // Kịch bản tiếp theo: Tab A vẫn đang ở v3 bấm Hủy -> 412, tải bản 15:00 (v4),
    // rồi người dùng ở Tab A xem xong quyết định "Vẫn hủy bản v4" -> gửi If-Match: "v4" -> thành công v5
    await user.click(within(cardA).getByTestId(`reminder-cancel-btn-${REMINDER_1}`));
    const dialogA = within(tabAContainer).getByTestId('cancel-reminder-dialog');
    await user.click(within(dialogA).getByTestId('cancel-reminder-confirm-btn'));

    const cancelConflictA = await within(cardA).findByTestId(`reminder-conflict-${REMINDER_1}`);
    await waitFor(() => {
      expect(cancelConflictA).toHaveAttribute('data-latest-version', '4');
      expect(within(cardA).getByTestId('reminder-starts-at')).toHaveTextContent('15:00 · 02/12/2026');
      expect(within(cardA).getByTestId('reminder-status')).toHaveTextContent('Đang hoạt động');
      expect(within(cardA).getByTestId('reminder-version')).toHaveTextContent('v4');
    });

    await user.click(
      within(cancelConflictA).getByTestId(`reminder-conflict-retry-cancel-${REMINDER_1}`),
    );
    expect(dialogA).toHaveAttribute('open');
    await user.click(within(dialogA).getByTestId('cancel-reminder-confirm-btn'));

    await waitFor(() => {
      expect(within(cardA).getByTestId('reminder-status')).toHaveTextContent('Đã hủy');
      expect(within(cardA).getByTestId('reminder-version')).toHaveTextContent('v5');
    });
    const finalPatch = server.recordedRequests.filter((r) => r.method === 'PATCH').at(-1);
    expect(finalPatch.headers['if-match']).toBe('"v4"');
    expect(finalPatch.body).toEqual({ status: 'cancelled' });
    expect(finalPatch.responseStatus).toBe(200);

    tabA.unmount();
    tabB.unmount();
    tabAContainer.remove();
    tabBContainer.remove();
  });

  it('Khi Tab A đã hủy lịch (v2) trong lúc Tab B đang lọc "active" và thử sửa từ v1 → Tab B nhận 412, tự chuyển bộ lọc để tải đúng bản đã hủy và chặn ghi đè', async () => {
    const server = createMockW04CoreServer();
    vi.stubGlobal('fetch', server.fetchMock);
    const user = userEvent.setup();

    seedAuthenticatedTab({ user: OWNER_USER, token: 'tok-owner-w04' });
    const tabAContainer = document.createElement('div');
    const tabBContainer = document.createElement('div');
    document.body.append(tabAContainer, tabBContainer);

    const tabA = render(<App />, { container: tabAContainer });
    const tabB = render(<App />, { container: tabBContainer });

    const cardA = await within(tabAContainer).findByTestId(`reminder-card-${REMINDER_1}`);
    await within(tabBContainer).findByTestId(`reminder-card-${REMINDER_1}`);

    // Tab B lọc theo trạng thái active
    await user.selectOptions(
      within(tabBContainer).getByTestId('reminders-status-filter'),
      'active',
    );
    const cardB = await within(tabBContainer).findByTestId(`reminder-card-${REMINDER_1}`);

    // Tab A hủy lịch -> v2 cancelled
    await user.click(within(cardA).getByTestId(`reminder-cancel-btn-${REMINDER_1}`));
    await user.click(
      within(within(tabAContainer).getByTestId('cancel-reminder-dialog')).getByTestId(
        'cancel-reminder-confirm-btn',
      ),
    );
    await waitFor(() => {
      expect(within(cardA).getByTestId('reminder-status')).toHaveTextContent('Đã hủy');
    });

    // Tab B thử sửa giờ từ bản v1 -> nhận 412, tự tải lại tất cả trạng thái và hiện đúng bản đã hủy v2
    await user.click(within(cardB).getByTestId(`reminder-edit-btn-${REMINDER_1}`));
    const formB = within(cardB).getByTestId(`reminder-edit-form-${REMINDER_1}`);
    fireEvent.change(within(formB).getByTestId(`reminder-time-input-${REMINDER_1}`), {
      target: { value: '15:00' },
    });
    await user.click(within(formB).getByTestId(`reminder-save-btn-${REMINDER_1}`));

    const conflictB = await within(tabBContainer).findByTestId(`reminder-conflict-${REMINDER_1}`);
    await waitFor(() => {
      expect(conflictB).toHaveAttribute('data-latest-version', '2');
      expect(within(tabBContainer).getByTestId('reminders-status-filter')).toHaveValue('all');
      expect(
        within(within(tabBContainer).getByTestId(`reminder-card-${REMINDER_1}`)).getByTestId(
          'reminder-status',
        ),
      ).toHaveTextContent('Đã hủy');
    });
    // Vì bản mới nhất đã bị hủy, không hiển thị nút sửa lại từ v2
    expect(
      within(conflictB).queryByTestId(`reminder-conflict-retry-edit-${REMINDER_1}`),
    ).not.toBeInTheDocument();

    tabA.unmount();
    tabB.unmount();
    tabAContainer.remove();
    tabBContainer.remove();
  });

  it('Member chỉ xem (không có nút sửa/hủy); các response lỗi 403, 500 và mất mạng không làm thẻ hiển thị trạng thái hủy hoặc cập nhật thành công sai', async () => {
    const server = createMockW04CoreServer();
    vi.stubGlobal('fetch', server.fetchMock);
    const user = userEvent.setup();

    // Phần 1: Member đăng nhập -> chỉ xem
    seedAuthenticatedTab({ user: MEMBER_USER, token: 'tok-member-w04' });
    const memberView = render(<App />);

    const memberCard = await screen.findByTestId(`reminder-card-${REMINDER_1}`);
    expect(within(memberCard).getByTestId('reminder-starts-at')).toHaveTextContent(
      '10:00 · 02/12/2026',
    );
    expect(screen.getByTestId('reminders-readonly-hint')).toBeInTheDocument();
    expect(screen.queryByTestId(`reminder-owner-actions-${REMINDER_1}`)).not.toBeInTheDocument();
    expect(screen.queryByTestId(`reminder-edit-btn-${REMINDER_1}`)).not.toBeInTheDocument();
    expect(screen.queryByTestId(`reminder-cancel-btn-${REMINDER_1}`)).not.toBeInTheDocument();
    expect(screen.queryByTestId('cancel-reminder-dialog')).not.toBeInTheDocument();
    memberView.unmount();

    // Phần 2: Owner mở phòng, sau đó server trả 403 / mất mạng / 500 cho các thao tác PATCH
    seedAuthenticatedTab({ user: OWNER_USER, token: 'tok-owner-w04' });
    render(<App />);
    const ownerCard = await screen.findByTestId(`reminder-card-${REMINDER_1}`);

    // 2a. Server trả 403 FORBIDDEN khi hủy (ví dụ quyền bị thay đổi trên server)
    server.overrideNextPatch(({ errorResponse }) =>
      errorResponse(403, 'FORBIDDEN', 'Chỉ chủ phòng được đổi giờ hoặc hủy lịch.', 'req-403-deny'),
    );
    await user.click(within(ownerCard).getByTestId(`reminder-cancel-btn-${REMINDER_1}`));
    await user.click(screen.getByTestId('cancel-reminder-confirm-btn'));

    const err403 = await within(ownerCard).findByTestId(`reminder-mutation-error-${REMINDER_1}`);
    expect(err403).toHaveAttribute('data-error-status', '403');
    expect(err403).toHaveAttribute('data-error-code', 'FORBIDDEN');
    expect(err403).toHaveTextContent('req-403-deny');
    expect(err403).toHaveTextContent('Thẻ lịch chưa thay đổi');
    expect(ownerCard).toHaveAttribute('data-reminder-status', 'active');
    expect(ownerCard).toHaveAttribute('data-reminder-version', '1');
    expect(within(ownerCard).getByTestId('reminder-status')).toHaveTextContent('Đang hoạt động');
    expect(within(ownerCard).queryByTestId(`reminder-mutation-success-${REMINDER_1}`)).not.toBeInTheDocument();

    // 2b. Mất kết nối mạng khi đổi giờ -> báo NETWORK_ERROR, giữ nguyên giờ cũ 10:00 & v1, giữ nguyên input để thử lại
    server.overrideNextPatch(() => {
      throw new TypeError('Failed to fetch');
    });
    await user.click(within(ownerCard).getByTestId(`reminder-edit-btn-${REMINDER_1}`));
    const editForm = within(ownerCard).getByTestId(`reminder-edit-form-${REMINDER_1}`);
    fireEvent.change(within(editForm).getByTestId(`reminder-time-input-${REMINDER_1}`), {
      target: { value: '16:30' },
    });
    await user.click(within(editForm).getByTestId(`reminder-save-btn-${REMINDER_1}`));

    const errNet = await within(ownerCard).findByTestId(`reminder-mutation-error-${REMINDER_1}`);
    expect(errNet).toHaveAttribute('data-error-status', '0');
    expect(errNet).toHaveAttribute('data-error-code', 'NETWORK_ERROR');
    expect(within(ownerCard).getByTestId('reminder-starts-at')).toHaveTextContent('10:00 · 02/12/2026');
    expect(within(ownerCard).getByTestId('reminder-remind-at')).toHaveTextContent('09:45 · 02/12/2026');
    expect(within(ownerCard).getByTestId('reminder-version')).toHaveTextContent('v1');
    expect(within(ownerCard).getByTestId(`reminder-time-input-${REMINDER_1}`)).toHaveValue('16:30');
    expect(within(ownerCard).queryByTestId(`reminder-mutation-success-${REMINDER_1}`)).not.toBeInTheDocument();

    // 2c. Server trả 500 INTERNAL_ERROR khi hủy -> thẻ vẫn active, v1, không báo đã hủy
    server.overrideNextPatch(({ errorResponse }) =>
      errorResponse(500, 'INTERNAL_ERROR', 'Core Service gặp lỗi nội bộ.', 'req-500-cancel'),
    );
    await user.click(within(ownerCard).getByTestId(`reminder-cancel-btn-${REMINDER_1}`));
    await user.click(screen.getByTestId('cancel-reminder-confirm-btn'));

    const err500 = await within(ownerCard).findByTestId(`reminder-mutation-error-${REMINDER_1}`);
    expect(err500).toHaveAttribute('data-error-status', '500');
    expect(err500).toHaveAttribute('data-error-code', 'INTERNAL_ERROR');
    expect(ownerCard).toHaveAttribute('data-reminder-status', 'active');
    expect(within(ownerCard).getByTestId('reminder-status')).toHaveTextContent('Đang hoạt động');
    expect(within(ownerCard).getByTestId('reminder-version')).toHaveTextContent('v1');
    expect(within(ownerCard).queryByTestId(`reminder-mutation-success-${REMINDER_1}`)).not.toBeInTheDocument();
  });

  it('Kiểm tra xác thực form truy cập (aria-invalid, focus lỗi, không gửi PATCH khi thiếu giờ) và xử lý 401 hết phiên trên PATCH', async () => {
    const server = createMockW04CoreServer();
    vi.stubGlobal('fetch', server.fetchMock);
    const user = userEvent.setup();

    seedAuthenticatedTab({ user: OWNER_USER, token: 'tok-owner-w04' });
    render(<App />);

    const card = await screen.findByTestId(`reminder-card-${REMINDER_1}`);
    await user.click(within(card).getByTestId(`reminder-edit-btn-${REMINDER_1}`));
    const form = within(card).getByTestId(`reminder-edit-form-${REMINDER_1}`);
    const timeInput = within(form).getByTestId(`reminder-time-input-${REMINDER_1}`);

    // Ban đầu chưa có lỗi -> aria-invalid="false"
    expect(timeInput).toHaveAttribute('aria-invalid', 'false');

    // Xóa trống giờ và bấm lưu -> báo lỗi truy cập, focus về input lỗi, không gửi PATCH
    fireEvent.change(timeInput, { target: { value: '' } });
    await user.click(within(form).getByTestId(`reminder-save-btn-${REMINDER_1}`));

    expect(timeInput).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(timeInput);
    expect(within(form).getByTestId(`reminder-time-error-${REMINDER_1}`)).toBeInTheDocument();
    expect(server.recordedRequests.filter((r) => r.method === 'PATCH')).toHaveLength(0);

    // Nhập lại giờ hợp lệ -> xóa lỗi ngay và gửi PATCH gặp 401 -> kích hoạt xử lý hết phiên
    fireEvent.change(timeInput, { target: { value: '11:30' } });
    expect(timeInput).toHaveAttribute('aria-invalid', 'false');

    server.overrideNextPatch(({ errorResponse }) =>
      errorResponse(401, 'UNAUTHENTICATED', 'Phiên đăng nhập đã hết hạn.', 'req-401-patch'),
    );
    await user.click(within(form).getByTestId(`reminder-save-btn-${REMINDER_1}`));

    await waitFor(() => {
      expect(screen.getByText(/Phiên đăng nhập đã hết hạn/i)).toBeInTheDocument();
    });
    expect(server.getReminder(REMINDER_1).startsAt).toBe('2026-12-02T10:00:00+07:00');
  });

  it('Nếu tự động tải bản mới sau 412 bị lỗi mạng tạm thời, thẻ và cảnh báo xung đột vẫn giữ nguyên để người dùng bấm tải lại bản mới nhất', async () => {
    const server = createMockW04CoreServer();
    vi.stubGlobal('fetch', server.fetchMock);
    const user = userEvent.setup();

    seedAuthenticatedTab({ user: OWNER_USER, token: 'tok-owner-w04' });
    render(<App />);

    const card = await screen.findByTestId(`reminder-card-${REMINDER_1}`);

    // Một tab khác đã cập nhật lên v2 (11:30) trên máy chủ
    server.mutateReminderDirectly(REMINDER_1, {
      startsAt: '2026-12-02T11:30:00+07:00',
      version: 2,
    });
    // Giả lập lỗi mạng đúng lúc tự động GET lại danh sách lịch sau 412
    server.overrideNextGetReminders(() => {
      throw new TypeError('Failed to fetch latest reminders');
    });

    await user.click(within(card).getByTestId(`reminder-edit-btn-${REMINDER_1}`));
    const form = within(card).getByTestId(`reminder-edit-form-${REMINDER_1}`);
    fireEvent.change(within(form).getByTestId(`reminder-time-input-${REMINDER_1}`), {
      target: { value: '14:00' },
    });
    await user.click(within(form).getByTestId(`reminder-save-btn-${REMINDER_1}`));

    const conflictBanner = await within(card).findByTestId(`reminder-conflict-${REMINDER_1}`);
    const reloadErr = await within(conflictBanner).findByTestId(
      `reminder-conflict-reload-error-${REMINDER_1}`,
    );
    expect(reloadErr).toHaveTextContent('NETWORK_ERROR');
    expect(within(card).getByTestId('reminder-starts-at')).toHaveTextContent('10:00 · 02/12/2026');

    // Người dùng bấm "Tải lại bản mới nhất" -> đồng bộ thành công bản 11:30 (v2)
    await user.click(
      within(conflictBanner).getByTestId(`reminder-conflict-retry-reload-${REMINDER_1}`),
    );
    await waitFor(() => {
      expect(conflictBanner).toHaveAttribute('data-latest-version', '2');
      expect(within(card).getByTestId('reminder-starts-at')).toHaveTextContent('11:30 · 02/12/2026');
      expect(within(card).getByTestId('reminder-remind-at')).toHaveTextContent('11:15 · 02/12/2026');
      expect(within(card).getByTestId('reminder-version')).toHaveTextContent('v2');
    });
  });
});
