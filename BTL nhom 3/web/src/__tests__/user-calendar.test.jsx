import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App, { parseGroupIdFromPath, parseViewFromPath } from '../App.jsx';
import { coreApi, saveStoredSession } from '../api/client.js';
import CalendarManualForm from '../components/CalendarManualForm.jsx';
import { useUserCalendar } from '../hooks/useUserCalendar.js';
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
import { canonicalizeIanaTimeZone, getViewerTimeZone } from '../utils/reminderFormat.js';
import {
  DEMO_CALENDAR_USERS,
  clearCalendarMemoryFallback,
  createDemoSession,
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
  it.each(['constructor', '__proto__'])('giữ %s là chuỗi khi không có trong bảng alias', (value) => {
    expect(canonicalizeIanaTimeZone(value)).toBe(value);
  });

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

  function renderDemoCalendarApp(userId = DEMO_CALENDAR_USERS[0].id) {
    saveStoredSession(createDemoSession(userId));
    window.history.pushState({}, '', '/calendar');
    return render(<App />);
  }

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
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearCalendarMemoryFallback();
    window.sessionStorage.clear();
  });

  it('bỏ qua kết quả lưu lịch của phiên cũ khi phiên mới đang lưu', async () => {
    let resolvePrevious;
    let resolveCurrent;
    const previousResponse = new Promise((resolve) => { resolvePrevious = resolve; });
    const currentResponse = new Promise((resolve) => { resolveCurrent = resolve; });
    vi.spyOn(coreApi, 'createCalendarEvent')
      .mockReturnValueOnce(previousResponse)
      .mockReturnValueOnce(currentResponse);

    const previous = { user: { id: 'first' }, token: 'first-token', todayIso };
    const current = { user: { id: 'second' }, token: 'second-token', todayIso };
    const { result, rerender } = renderHook(useUserCalendar, { initialProps: previous });

    let pendingPrevious;
    act(() => { pendingPrevious = result.current.addTask({ title: 'Lịch thứ nhất' }); });
    rerender(current);

    let pendingCurrent;
    act(() => { pendingCurrent = result.current.addTask({ title: 'Lịch thứ hai' }); });
    expect(result.current.mutating).toBe(true);

    await act(async () => {
      resolvePrevious({ id: 'old-event', title: 'Lịch thứ nhất' });
      expect(await pendingPrevious).toBeNull();
    });
    expect(result.current.personalTasks).toEqual([]);
    expect(result.current.mutating).toBe(true);

    await act(async () => {
      resolveCurrent({ id: 'new-event', title: 'Lịch thứ hai' });
      expect(await pendingCurrent).toMatchObject({ id: 'new-event' });
    });
    expect(result.current.personalTasks.map(({ id }) => id)).toEqual(['new-event']);
    expect(result.current.mutating).toBe(false);
  });

  it('đọc lại múi giờ và ngày địa phương khi đăng nhập sau lúc qua nửa đêm', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.stubGlobal('Temporal', undefined);
    vi.setSystemTime(new Date('2026-12-14T16:59:00Z'));
    let detectedTimeZone = 'UTC';
    const originalResolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function () {
      return { ...originalResolvedOptions.call(this), timeZone: detectedTimeZone };
    });
    vi.spyOn(coreApi, 'createSession').mockResolvedValue({
      accessToken: 'timezone-test-token',
      user: { id: 'timezone-test-user', email: 'owner@smartschedule.example.com', displayName: 'Chủ phòng demo' },
    });
    vi.spyOn(coreApi, 'listMyGroups').mockResolvedValue({ items: [], nextCursor: null });
    vi.spyOn(coreApi, 'getMyCalendar').mockResolvedValue({ personalEvents: [], roomReminders: [] });

    render(<App />);
    detectedTimeZone = 'Asia/Saigon';
    vi.setSystemTime(new Date('2026-12-14T17:01:00Z'));

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Chủ phòng demo' }));
    await user.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    await user.click(await screen.findByTestId('topbar-calendar-btn'));

    expect(await screen.findByTestId('calendar-today-date')).toHaveTextContent('ngày 15 tháng 12 năm 2026');
    expect(screen.getByTestId('calendar-today-banner')).toHaveTextContent('Asia/Ho_Chi_Minh');
  });

  it('màn hình đăng nhập không còn hiển thị mục Mở Demo bảng lịch (không cần backend)', () => {
    render(<App />);

    expect(screen.queryByTestId('start-calendar-demo-btn')).not.toBeInTheDocument();
    expect(screen.queryByText(/Mở Demo bảng lịch/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/không cần backend/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Chủ phòng demo' })).toBeInTheDocument();
  });

  it('vào Demo Mode không gọi backend, hiển thị đúng hôm nay là ngày gì và các công việc hôm nay', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    renderDemoCalendarApp();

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
    renderDemoCalendarApp();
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
    renderDemoCalendarApp();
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
    renderDemoCalendarApp();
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
    renderDemoCalendarApp();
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

  it('phiên thật từ Core API đồng bộ GET /me/calendar, ẩn nút lịch mẫu, hỗ trợ tự tạo tay lịch cá nhân/nhóm và điều hướng về phòng', async () => {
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
    const manualRoomDateIso = addDaysPlainDate(todayIso, 3);
    const reminderId = '99999999-9999-4999-8999-999999999999';
    const manualRoomReminderId = '88888888-8888-4888-8888-888888888888';

    let personalEventsDb = [
      {
        id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        source: 'manual',
        title: 'Việc lưu sẵn trên PostgreSQL',
        date: todayIso,
        time: '08:00',
        timezone: 'Asia/Ho_Chi_Minh',
        category: 'personal',
        priority: 'medium',
        done: false,
        location: null,
        note: 'Từ backend thật',
        leadMinutes: 15,
        groupId: null,
        groupName: null,
        createdAt: '2026-12-11T00:00:00Z',
        updatedAt: '2026-12-11T00:00:00Z',
      },
    ];
    let roomRemindersDb = [
      {
        id: reminderId,
        groupId: groupA.id,
        groupName: groupA.name,
        myRole: 'owner',
        title: 'Họp chốt kiến trúc từ @AI',
        startsAt: `${reminderDateIso}T10:30:00+07:00`,
        timezone: 'Asia/Ho_Chi_Minh',
        location: 'Phòng 402 · E3',
        leadMinutes: 15,
        status: 'active',
        version: 1,
        origin: 'ai',
        analysisRunId: '77777777-7777-4777-8777-777777777777',
        evidenceMessageIds: ['22222222-2222-4222-8222-222222222222'],
      },
    ];

    const fetchSpy = vi.fn(async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url, 'http://localhost');
      const path = url.pathname.slice('/api/v1'.length);
      const method = (init.method || 'GET').toUpperCase();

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
      if (path === '/me/calendar' && method === 'GET') {
        return new Response(
          JSON.stringify({
            personalEvents: personalEventsDb,
            roomReminders: roomRemindersDb,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (path === '/me/calendar-events' && method === 'POST') {
        const body = JSON.parse(init.body);
        const created = {
          id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
          source: 'manual',
          ...body,
          done: false,
          groupName: body.groupId ? groupA.name : null,
          createdAt: '2026-12-11T01:00:00Z',
          updatedAt: '2026-12-11T01:00:00Z',
        };
        personalEventsDb = [...personalEventsDb, created];
        return new Response(JSON.stringify(created), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (path.startsWith('/me/calendar-events/') && method === 'PATCH') {
        const eventId = path.split('/').pop();
        const patch = JSON.parse(init.body);
        personalEventsDb = personalEventsDb.map((ev) =>
          ev.id === eventId ? { ...ev, ...patch } : ev,
        );
        const updated = personalEventsDb.find((ev) => ev.id === eventId);
        return new Response(JSON.stringify(updated), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (path === `/groups/${groupA.id}/reminders` && method === 'POST') {
        const body = JSON.parse(init.body);
        const created = {
          id: manualRoomReminderId,
          groupId: groupA.id,
          title: body.title,
          startsAt: body.startsAt,
          timezone: body.timezone,
          location: body.location ?? null,
          leadMinutes: body.leadMinutes,
          status: 'active',
          version: 1,
        };
        roomRemindersDb = [
          ...roomRemindersDb,
          {
            ...created,
            groupName: groupA.name,
            myRole: 'owner',
            origin: 'manual',
            analysisRunId: null,
            evidenceMessageIds: [],
          },
        ];
        return new Response(JSON.stringify(created), {
          status: 201,
          headers: { 'Content-Type': 'application/json', ETag: '"v1"' },
        });
      }
      if (path === `/groups/${groupA.id}/reminders` && method === 'GET') {
        return new Response(JSON.stringify({ items: roomRemindersDb, nextCursor: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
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
          headers: { 'Content-Type': 'application/json' },
        });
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
    // Chưa mở Bảng lịch thì không tự gọi /me/calendar hay /reminders
    expect(
      fetchSpy.mock.calls.some(([arg]) => String(arg).includes('/me/calendar') || String(arg).includes('/reminders')),
    ).toBe(false);

    await user.click(screen.getByTestId('nav-my-calendar'));
    await screen.findByTestId('user-calendar-panel');

    // Không hiện nút "Khôi phục lịch mẫu" ở phiên backend thật
    expect(screen.queryByTestId('calendar-reset-demo-btn')).not.toBeInTheDocument();

    // Hiển thị việc cá nhân lưu trên PostgreSQL
    expect(
      await within(screen.getByTestId('calendar-agenda-list')).findByText('Việc lưu sẵn trên PostgreSQL'),
    ).toBeInTheDocument();

    // Tạo tay lịch cá nhân qua POST /me/calendar-events và sửa lại qua PATCH
    await user.click(screen.getByTestId('calendar-hero-create-btn'));
    await user.type(screen.getByTestId('calendar-task-title-input'), 'Tự tạo tay từ backend');
    await user.click(screen.getByTestId('calendar-task-submit-btn'));
    expect(
      await within(screen.getByTestId('calendar-agenda-list')).findByText('Tự tạo tay từ backend'),
    ).toBeInTheDocument();

    await user.click(screen.getByTestId('calendar-task-edit-ffffffff-ffff-4fff-8fff-ffffffffffff'));
    const editTitleInput = within(
      screen.getByTestId('calendar-edit-task-form-ffffffff-ffff-4fff-8fff-ffffffffffff'),
    ).getByTestId('calendar-task-title-input');
    await user.clear(editTitleInput);
    await user.type(editTitleInput, 'Đã sửa qua API thật');
    await user.click(
      within(
        screen.getByTestId('calendar-edit-task-form-ffffffff-ffff-4fff-8fff-ffffffffffff'),
      ).getByTestId('calendar-task-submit-btn'),
    );
    expect(
      await within(screen.getByTestId('calendar-agenda-list')).findByText('Đã sửa qua API thật'),
    ).toBeInTheDocument();

    // Tạo tay lịch chung cho nhóm chat qua POST /groups/:id/reminders
    await user.click(screen.getByTestId('calendar-hero-create-btn'));
    await user.click(screen.getByTestId('calendar-task-scope-room'));
    await user.type(screen.getByTestId('calendar-task-title-input'), 'Họp nhóm tự tạo tay');
    fireEvent.change(screen.getByTestId('calendar-task-date-input'), {
      target: { value: manualRoomDateIso },
    });
    fireEvent.change(screen.getByTestId('calendar-task-time-input'), {
      target: { value: '15:00' },
    });
    await user.click(screen.getByTestId('calendar-task-submit-btn'));

    expect(
      await within(screen.getByTestId('calendar-agenda-list')).findByText('Họp nhóm tự tạo tay'),
    ).toBeInTheDocument();

    // Xem ngày có Lịch AI và mở phòng chat
    await user.click(screen.getByTestId(`calendar-day-${reminderDateIso}`));
    const agendaList = await screen.findByTestId('calendar-agenda-list');
    expect(
      await within(agendaList).findByText('Họp chốt kiến trúc từ @AI'),
    ).toBeInTheDocument();
    expect(within(agendaList).getByText('Phòng 402 · E3')).toBeInTheDocument();
    expect(within(agendaList).getByText('Lịch AI')).toBeInTheDocument();

    // Bấm "Mở phòng chat ->" từ thẻ lịch phòng
    await user.click(screen.getByTestId(`calendar-open-group-${groupA.id}`));
    expect(await screen.findByTestId('chat-room-title')).toHaveTextContent('Phòng Đồ Án Nhóm 3');
  });

  it('tích hợp Lịch AI dựa vào nhóm chat ngay trên Bảng lịch (cả nhánh scheduled và needs_clarification)', async () => {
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
    const aiDateIso = addDaysPlainDate(todayIso, 4);
    const aiReminderId = '66666666-6666-4666-8666-666666666666';
    const clarifyRunId = '55555555-5555-4555-8555-555555555555';
    const scheduledRunId = '44444444-4444-4444-8444-444444444444';

    let messagesDb = [
      {
        id: '11111111-2222-4333-8444-000000000001',
        groupId: groupA.id,
        senderType: 'user',
        senderId: ownerUser.id,
        text: 'Tuần này mình họp lúc 9h hay 10h?',
        replyToId: null,
        seq: 1,
        sentAt: '2026-12-11T08:00:00Z',
      },
    ];
    let roomRemindersDb = [];
    let runCounter = 0;
    let clarificationReads = 0;

    const fetchSpy = vi.fn(async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url, 'http://localhost');
      const path = url.pathname.slice('/api/v1'.length);
      const method = (init.method || 'GET').toUpperCase();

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
      if (path === '/me/calendar') {
        return new Response(
          JSON.stringify({ personalEvents: [], roomReminders: roomRemindersDb }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (path === `/groups/${groupA.id}/messages` && method === 'GET') {
        return new Response(JSON.stringify({ items: messagesDb, nextCursor: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (path === `/groups/${groupA.id}/messages` && method === 'POST') {
        const body = JSON.parse(init.body);
        const created = {
          id: '11111111-2222-4333-8444-000000000002',
          groupId: groupA.id,
          senderType: 'user',
          senderId: ownerUser.id,
          text: body.text,
          replyToId: body.replyToId || null,
          seq: messagesDb.length + 1,
          sentAt: '2026-12-11T08:05:00Z',
        };
        messagesDb = [...messagesDb, created];
        return new Response(JSON.stringify(created), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (path === `/groups/${groupA.id}/analysis-runs` && method === 'POST') {
        runCounter += 1;
        const runId = runCounter === 1 ? clarifyRunId : scheduledRunId;
        return new Response(JSON.stringify({ id: runId, status: 'queued' }), {
          status: 202,
          headers: {
            'Content-Type': 'application/json',
            Location: `/api/v1/groups/${groupA.id}/analysis-runs/${runId}`,
          },
        });
      }
      if (path === `/groups/${groupA.id}/analysis-runs/${clarifyRunId}`) {
        clarificationReads += 1;
        if (clarificationReads === 2) {
          return new Response(JSON.stringify({ message: 'Tạm thời không đọc được kết quả.' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const processing = clarificationReads === 1;
        return new Response(
          JSON.stringify({
            id: clarifyRunId,
            status: processing ? 'processing' : 'completed',
            outcome: processing ? null : 'needs_clarification',
            evidenceMessageIds: processing ? [] : [messagesDb[0].id],
            reminderId: null,
            question: processing ? null : 'Nhóm chọn họp lúc 9h hay 10h?',
            errorCode: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (path === `/groups/${groupA.id}/analysis-runs/${scheduledRunId}`) {
        roomRemindersDb = [
          {
            id: aiReminderId,
            groupId: groupA.id,
            groupName: groupA.name,
            myRole: 'owner',
            title: 'Họp nhóm từ phân tích AI',
            startsAt: `${aiDateIso}T10:00:00+07:00`,
            timezone: 'Asia/Ho_Chi_Minh',
            location: 'Phòng 304',
            leadMinutes: 15,
            status: 'active',
            version: 1,
            origin: 'ai',
            analysisRunId: scheduledRunId,
            evidenceMessageIds: [messagesDb[0].id, messagesDb[1].id],
          },
        ];
        return new Response(
          JSON.stringify({
            id: scheduledRunId,
            status: 'completed',
            outcome: 'scheduled',
            evidenceMessageIds: [messagesDb[0].id, messagesDb[1].id],
            reminderId: aiReminderId,
            question: null,
            errorCode: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    vi.stubGlobal('fetch', fetchSpy);

    const user = userEvent.setup();
    render(<App analysisPollIntervalMs={10} />);

    await user.click(screen.getByRole('button', { name: 'Chủ phòng demo' }));
    await user.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    await screen.findByTestId('authenticated-app');

    await user.click(screen.getByTestId('nav-my-calendar'));
    await screen.findByTestId('user-calendar-panel');

    await user.click(screen.getByTestId('calendar-toggle-ai-panel-btn'));
    const aiPanel = await screen.findByTestId('calendar-ai-panel');
    expect(
      await within(aiPanel).findByText('Tuần này mình họp lúc 9h hay 10h?'),
    ).toBeInTheDocument();

    // Lần 1: phân tích hội thoại hiện tại -> AI hỏi lại (needs_clarification)
    await user.click(screen.getByTestId('calendar-ai-run-btn'));
    const retryCheck = await screen.findByRole('button', { name: 'Kiểm tra lại kết quả' });
    expect(screen.getByTestId('calendar-ai-run-btn')).toBeDisabled();
    await user.click(retryCheck);
    expect(await screen.findByTestId('calendar-ai-clarification-box')).toHaveTextContent(
      'Nhóm chọn họp lúc 9h hay 10h?',
    );
    expect(clarificationReads).toBe(3);
    expect(runCounter).toBe(1);

    // Lần 2: trả lời chốt giờ ngay trong bảng lịch -> AI chốt lịch (scheduled) & tự nhảy tới ngày lịch AI
    await user.type(
      screen.getByTestId('calendar-ai-message-input'),
      `Chốt họp lúc 10h ngày ${aiDateIso.slice(8, 10)}/${aiDateIso.slice(5, 7)} tại phòng 304`,
    );
    await user.click(screen.getByTestId('calendar-ai-send-run-btn'));

    expect(await screen.findByTestId('calendar-ai-result-scheduled')).toBeInTheDocument();
    expect(screen.getByTestId('calendar-selected-date')).toHaveTextContent(
      formatVietnameseFullDate(aiDateIso),
    );
    const agendaList = await screen.findByTestId('calendar-agenda-list');
    expect(await within(agendaList).findByText('Họp nhóm từ phân tích AI')).toBeInTheDocument();
    expect(within(agendaList).getByText('2 tin căn cứ')).toBeInTheDocument();
  });

  it('CalendarManualForm tự chuẩn hóa viewerTimeZone Asia/Saigon thành Asia/Ho_Chi_Minh khi khởi tạo và gửi form', async () => {
    const onSubmitPersonal = vi.fn().mockResolvedValue({});
    const user = userEvent.setup();

    render(
      <CalendarManualForm
        mode="create"
        defaultDate="2026-12-20"
        viewerTimeZone="Asia/Saigon"
        onSubmitPersonal={onSubmitPersonal}
      />,
    );

    const tzSelect = screen.getByTestId('calendar-task-tz-select');
    expect(tzSelect.value).toBe('Asia/Ho_Chi_Minh');
    expect(
      Array.from(tzSelect.options).some((opt) => opt.value === 'Asia/Saigon'),
    ).toBe(false);

    await user.type(screen.getByTestId('calendar-task-title-input'), 'Họp');
    await user.click(screen.getByTestId('calendar-task-submit-btn'));

    await waitFor(() => {
      expect(onSubmitPersonal).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Họp',
          date: '2026-12-20',
          timezone: 'Asia/Ho_Chi_Minh',
        }),
      );
    });
  });
});
