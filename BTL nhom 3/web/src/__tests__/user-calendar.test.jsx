import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App, { parseGroupIdFromPath, parseViewFromPath } from '../App.jsx';
import {
  addDaysPlainDate,
  addMonthsPlainDate,
  buildMonthGrid,
  diffDaysPlainDate,
  formatVietnameseFullDate,
  formatVietnameseShortDate,
  getTodayPlainDate,
  parsePlainDate,
} from '../utils/calendarDate.js';
import { getViewerTimeZone } from '../utils/reminderFormat.js';
import {
  DEMO_CALENDAR_USERS,
  clearCalendarMemoryFallback,
} from '../utils/userCalendarStorage.js';

function createMemoryStorage() {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
    removeItem(key) {
      store.delete(String(key));
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
  };
}

describe('Tiện ích ngày lịch thuần (calendarDate.js)', () => {
  it('cộng/trừ ngày, giới hạn cuối tháng khi cộng tháng và tính hiệu ngày chính xác', () => {
    expect(addDaysPlainDate('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysPlainDate('2026-03-01', -1)).toBe('2026-02-28');
    expect(addMonthsPlainDate('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonthsPlainDate('2024-01-31', 1)).toBe('2024-02-29');
    expect(diffDaysPlainDate('2026-12-11', '2026-12-15')).toBe(4);
    expect(diffDaysPlainDate('2026-12-11', '2026-12-10')).toBe(-1);
  });

  it('dựng lưới 42 ô bắt đầu từ Thứ Hai và định dạng ngày tiếng Việt', () => {
    const grid = buildMonthGrid(2026, 12);
    expect(grid).toHaveLength(42);
    expect(grid[0].dayOfWeek).toBe(1);
    expect(grid[6].dayOfWeek).toBe(7);
    expect(grid[0].iso).toBe('2026-11-30');
    expect(grid[1].iso).toBe('2026-12-01');
    expect(grid[1].inCurrentMonth).toBe(true);
    expect(grid[0].inCurrentMonth).toBe(false);

    expect(formatVietnameseFullDate('2026-12-11')).toBe('Thứ Sáu, ngày 11 tháng 12 năm 2026');
    expect(formatVietnameseShortDate('2026-12-11')).toBe('Thứ Sáu, 11/12/2026');
  });

  it('parseViewFromPath và parseGroupIdFromPath nhận diện đúng route', () => {
    expect(parseViewFromPath('/calendar')).toBe('calendar');
    expect(parseViewFromPath('/calendar/')).toBe('calendar');
    expect(parseViewFromPath('/')).toBe('rooms');
    expect(parseGroupIdFromPath('/groups/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')).toBe(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    );
  });
});

describe('Bảng lịch cá nhân theo từng user (Demo Mode & Core API)', () => {
  const viewerTz = getViewerTimeZone();
  const todayIso = getTodayPlainDate(viewerTz).iso;

  beforeEach(() => {
    const mockStorage = createMemoryStorage();
    vi.stubGlobal('localStorage', mockStorage);
    if (typeof window !== 'undefined') {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        writable: true,
        value: mockStorage,
      });
    }
    clearCalendarMemoryFallback();
    window.sessionStorage.clear();
    window.history.pushState({}, '', '/');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearCalendarMemoryFallback();
    window.sessionStorage.clear();
  });

  it('vào Demo Mode không gọi backend, hiển thị đúng hôm nay là ngày gì và các công việc hôm nay', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByTestId('start-calendar-demo-btn'));

    expect(await screen.findByTestId('user-calendar-panel')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/calendar');
    expect(fetchSpy).not.toHaveBeenCalled();

    expect(screen.getByTestId('calendar-today-date')).toHaveTextContent(
      formatVietnameseFullDate(todayIso),
    );
    expect(screen.getByTestId('calendar-selected-relative')).toHaveTextContent('Hôm nay');
    expect(screen.getByTestId('calendar-owner-badge')).toHaveTextContent('Chủ phòng demo');

    const agenda = screen.getByTestId('calendar-agenda-list');
    expect(within(agenda).getByText('Họp đồng bộ tiến độ Đồ Án Nhóm 3')).toBeInTheDocument();
    expect(within(agenda).getByText('Duyệt Pull Request giao diện Web')).toBeInTheDocument();
    expect(within(agenda).getByText('Tổng hợp báo cáo cuối ngày cho nhóm')).toBeInTheDocument();
    expect(screen.getByTestId('calendar-today-total')).toHaveTextContent('3');
  });

  it('tách biệt bảng lịch giữa từng user và lưu bền vững theo userId trong localStorage', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByTestId('start-calendar-demo-btn'));
    await screen.findByTestId('user-calendar-panel');

    // Thêm một công việc riêng vào lịch của Chủ phòng demo
    await user.click(screen.getByTestId('calendar-toggle-add-task'));
    await user.type(screen.getByTestId('calendar-task-title-input'), 'Việc riêng của Chủ phòng');
    await user.click(screen.getByTestId('calendar-task-submit-btn'));

    expect(
      await within(screen.getByTestId('calendar-agenda-list')).findByText(
        'Việc riêng của Chủ phòng',
      ),
    ).toBeInTheDocument();

    // Chuyển sang user Thành viên demo -> không thấy việc của Chủ phòng và thấy lịch riêng của Thành viên
    const memberUser = DEMO_CALENDAR_USERS[1];
    await user.click(screen.getByTestId(`demo-switch-user-${memberUser.id}`));

    expect(screen.getByTestId('calendar-owner-badge')).toHaveTextContent('Thành viên demo');
    expect(screen.queryByText('Việc riêng của Chủ phòng')).not.toBeInTheDocument();
    const memberAgenda = screen.getByTestId('calendar-agenda-list');
    expect(within(memberAgenda).getByText('Tham gia họp nhóm chốt module Web')).toBeInTheDocument();
    expect(
      within(memberAgenda).getByText('Viết tài liệu hướng dẫn người dùng cuối'),
    ).toBeInTheDocument();

    // Chuyển sang Người ngoài phòng demo -> thấy lịch hoàn toàn độc lập
    const outsiderUser = DEMO_CALENDAR_USERS[2];
    await user.click(screen.getByTestId(`demo-switch-user-${outsiderUser.id}`));
    expect(screen.getByTestId('calendar-owner-badge')).toHaveTextContent('Người ngoài phòng demo');
    const outsiderAgenda = screen.getByTestId('calendar-agenda-list');
    expect(
      within(outsiderAgenda).getByText('Nghiên cứu đề tài lịch cá nhân độc lập'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Tham gia họp nhóm chốt module Web')).not.toBeInTheDocument();

    // Quay lại Chủ phòng demo -> việc riêng đã thêm vẫn còn nguyên
    const ownerUser = DEMO_CALENDAR_USERS[0];
    await user.click(screen.getByTestId(`demo-switch-user-${ownerUser.id}`));
    expect(
      within(screen.getByTestId('calendar-agenda-list')).getByText('Việc riêng của Chủ phòng'),
    ).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('truy cập các ngày khác bằng click ô lịch, nút Ngày sau/trước, chuyển tháng, ô chọn ngày và Về hôm nay', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByTestId('start-calendar-demo-btn'));
    await screen.findByTestId('user-calendar-panel');

    const tomorrowIso = addDaysPlainDate(todayIso, 1);
    const emptyDayIso = addDaysPlainDate(todayIso, 3);

    // Bấm nút Ngày sau -> xem ngày mai
    await user.click(screen.getByTestId('calendar-next-day'));
    expect(screen.getByTestId('calendar-selected-relative')).toHaveTextContent('Ngày mai');
    expect(screen.getByTestId('calendar-selected-date')).toHaveTextContent(
      formatVietnameseFullDate(tomorrowIso),
    );
    expect(
      within(screen.getByTestId('calendar-agenda-list')).getByText(
        'Chạy smoke test Gateway + Core',
      ),
    ).toBeInTheDocument();

    // Bấm ô ngày trên lưới tháng (ngày +3 không có việc của Owner)
    await user.click(screen.getByTestId(`calendar-day-${emptyDayIso}`));
    expect(screen.getByTestId('calendar-selected-relative')).toHaveTextContent('Sau 3 ngày');
    expect(screen.getByTestId('calendar-agenda-empty')).toHaveTextContent(
      `Không có công việc nào vào ${formatVietnameseShortDate(emptyDayIso)}.`,
    );

    // Đổi tháng tới / tháng trước
    const nextMonthSample = addMonthsPlainDate(todayIso, 1);
    const nextMonthParsed = parsePlainDate(nextMonthSample);
    await user.click(screen.getByTestId('calendar-next-month'));
    expect(screen.getByTestId('calendar-month-label')).toHaveTextContent(
      `Tháng ${nextMonthParsed.month} năm ${nextMonthParsed.year}`,
    );

    // Nhảy tới một ngày bất kỳ qua input[type="date"]
    const jumpTarget = addDaysPlainDate(todayIso, 7);
    fireEvent.change(screen.getByTestId('calendar-date-picker'), {
      target: { value: jumpTarget },
    });
    expect(screen.getByTestId('calendar-selected-date')).toHaveTextContent(
      formatVietnameseFullDate(jumpTarget),
    );
    expect(
      within(screen.getByTestId('calendar-agenda-list')).getByText('Hạn nộp báo cáo Tuần 14'),
    ).toBeInTheDocument();

    // Quay về hôm nay
    await user.click(screen.getByTestId('calendar-jump-today'));
    expect(screen.getByTestId('calendar-selected-relative')).toHaveTextContent('Hôm nay');
    expect(
      within(screen.getByTestId('calendar-agenda-list')).getByText(
        'Họp đồng bộ tiến độ Đồ Án Nhóm 3',
      ),
    ).toBeInTheDocument();
  });

  it('thêm, đánh dấu hoàn thành, xóa công việc và khôi phục lịch mẫu', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByTestId('start-calendar-demo-btn'));
    await screen.findByTestId('user-calendar-panel');

    const emptyDayIso = addDaysPlainDate(todayIso, 3);
    await user.click(screen.getByTestId(`calendar-day-${emptyDayIso}`));
    expect(screen.getByTestId('calendar-agenda-empty')).toBeInTheDocument();

    // Validate khi bỏ trống tên công việc
    await user.click(screen.getByTestId('calendar-toggle-add-task'));
    await user.click(screen.getByTestId('calendar-task-submit-btn'));
    expect(screen.getByTestId('calendar-task-title-input')).toHaveAttribute('aria-invalid', 'true');

    // Tạo mới một công việc
    await user.type(screen.getByTestId('calendar-task-title-input'), 'Chuẩn bị slide demo lịch');
    fireEvent.change(screen.getByTestId('calendar-task-time-input'), {
      target: { value: '15:45' },
    });
    await user.selectOptions(screen.getByTestId('calendar-task-category-select'), 'deadline');
    await user.selectOptions(screen.getByTestId('calendar-task-priority-select'), 'high');
    await user.type(screen.getByTestId('calendar-task-location-input'), 'Phòng E3-201');
    await user.click(screen.getByTestId('calendar-task-submit-btn'));

    const agendaList = await screen.findByTestId('calendar-agenda-list');
    const createdHeading = await within(agendaList).findByText('Chuẩn bị slide demo lịch');
    const createdCard = createdHeading.closest('li');
    expect(createdCard).toBeInTheDocument();
    expect(createdCard).toHaveTextContent('15:45');
    expect(createdCard).toHaveTextContent('Phòng E3-201');

    // Đánh dấu hoàn thành
    const toggleBtn = within(createdCard).getByRole('button', {
      name: /Đánh dấu hoàn thành: Chuẩn bị slide demo lịch/i,
    });
    await user.click(toggleBtn);
    expect(createdCard).toHaveClass('is-done');

    // Xóa công việc
    const deleteBtn = within(createdCard).getByRole('button', { name: /Xóa/i });
    await user.click(deleteBtn);
    expect(screen.queryByText('Chuẩn bị slide demo lịch')).not.toBeInTheDocument();
    expect(screen.getByTestId('calendar-agenda-empty')).toBeInTheDocument();

    // Về hôm nay, thêm việc mới rồi bấm Khôi phục lịch mẫu -> xóa việc mới, giữ nguyên việc mẫu
    await user.click(screen.getByTestId('calendar-jump-today'));
    await user.click(screen.getByTestId('calendar-toggle-add-task'));
    await user.type(screen.getByTestId('calendar-task-title-input'), 'Việc tạm thời');
    await user.click(screen.getByTestId('calendar-task-submit-btn'));
    expect(
      await within(screen.getByTestId('calendar-agenda-list')).findByText('Việc tạm thời'),
    ).toBeInTheDocument();

    await user.click(screen.getByTestId('calendar-reset-demo-btn'));
    expect(screen.queryByText('Việc tạm thời')).not.toBeInTheDocument();
    expect(
      within(screen.getByTestId('calendar-agenda-list')).getByText(
        'Họp đồng bộ tiến độ Đồ Án Nhóm 3',
      ),
    ).toBeInTheDocument();
  });

  it('hỗ trợ điều hướng bàn phím 2D (Arrow keys) bên trong bảng lịch tháng', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByTestId('start-calendar-demo-btn'));
    await screen.findByTestId('user-calendar-panel');

    const todayBtn = screen.getByTestId(`calendar-day-${todayIso}`);
    todayBtn.focus();
    expect(todayBtn).toHaveFocus();

    const plusOneIso = addDaysPlainDate(todayIso, 1);
    const plusEightIso = addDaysPlainDate(todayIso, 8);

    await user.keyboard('{ArrowRight}');
    await waitFor(() => {
      expect(screen.getByTestId(`calendar-day-${plusOneIso}`)).toHaveFocus();
    });

    await user.keyboard('{ArrowDown}');
    await waitFor(() => {
      expect(screen.getByTestId(`calendar-day-${plusEightIso}`)).toHaveFocus();
    });

    await user.keyboard('{Enter}');
    expect(screen.getByTestId('calendar-selected-date')).toHaveTextContent(
      formatVietnameseFullDate(plusEightIso),
    );
  });

  it('phiên thật từ Core API tự đồng bộ lịch nhắc các phòng vào Bảng lịch cá nhân và điều hướng về phòng', async () => {
    const ownerUser = {
      id: '11111111-1111-4111-8111-111111111111',
      displayName: 'Chủ phòng demo',
      email: 'owner@smartschedule.example.com',
      systemRole: 'user',
      status: 'active',
    };
    const groupA = {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      name: 'Phòng Đồ Án Nhóm 3',
      myRole: 'owner',
      inviteCode: 'invite-nhom3',
    };
    const reminderDateIso = addDaysPlainDate(todayIso, 2);

    const fetchSpy = vi.fn(async (input) => {
      const url = new URL(typeof input === 'string' ? input : input.url, 'http://localhost');
      const path = url.pathname.slice('/api/v1'.length);

      if (path === '/sessions') {
        return new Response(
          JSON.stringify({
            accessToken: 'real-jwt-token',
            tokenType: 'Bearer',
            expiresIn: 900,
            user: ownerUser,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (path === '/me/groups') {
        return new Response(
          JSON.stringify({ items: [groupA], nextCursor: null }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (path === `/groups/${groupA.id}/reminders`) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: '99999999-9999-4999-8999-999999999999',
                groupId: groupA.id,
                title: 'Họp chốt kiến trúc từ @AI',
                startsAt: `${reminderDateIso}T10:30:00+07:00`,
                timezone: 'Asia/Ho_Chi_Minh',
                location: 'Phòng 402 · E3',
                leadMinutes: 15,
                status: 'active',
                version: 1,
              },
            ],
            nextCursor: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (path === `/groups/${groupA.id}`) {
        return new Response(JSON.stringify(groupA), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (path === `/groups/${groupA.id}/memberships`) {
        return new Response(JSON.stringify({ items: [], nextCursor: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (path === `/groups/${groupA.id}/messages`) {
        return new Response(JSON.stringify({ items: [], nextCursor: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ code: 'NOT_FOUND', message: 'Not found', requestId: 'r1' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    vi.stubGlobal('fetch', fetchSpy);

    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: 'Chủ phòng demo' }));
    await user.click(screen.getByRole('button', { name: 'Đăng nhập' }));

    await screen.findByTestId('authenticated-app');
    // Chưa mở Bảng lịch thì không tự gọi /reminders
    expect(
      fetchSpy.mock.calls.some(([arg]) => String(arg).includes('/reminders')),
    ).toBe(false);

    await user.click(screen.getByTestId('nav-my-calendar'));
    await screen.findByTestId('user-calendar-panel');

    await user.click(screen.getByTestId(`calendar-day-${reminderDateIso}`));
    const agendaList = await screen.findByTestId('calendar-agenda-list');
    expect(
      await within(agendaList).findByText('Họp chốt kiến trúc từ @AI'),
    ).toBeInTheDocument();
    expect(within(agendaList).getByText('Phòng 402 · E3')).toBeInTheDocument();

    // Bấm "Mở phòng chat ->" từ thẻ lịch phòng
    await user.click(screen.getByTestId(`calendar-open-group-${groupA.id}`));
    expect(await screen.findByTestId('chat-room-title')).toHaveTextContent('Phòng Đồ Án Nhóm 3');
  });
});
