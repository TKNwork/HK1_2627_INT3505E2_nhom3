/**
 * Kho lưu trữ bảng lịch cá nhân theo từng user (localStorage) & dữ liệu Demo Mode
 * cho phép chuyển qua lại giữa các user để xem lịch hôm nay và các ngày khác.
 */

import { addDaysPlainDate, isValidPlainDateIso } from './calendarDate.js';

const STORAGE_KEY_PREFIX = 'smartschedule.user-calendar.v1.';
const memoryCalendarFallback = new Map();

function getBrowserLocalStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export const DEMO_CALENDAR_USERS = Object.freeze([
  {
    id: '11111111-1111-4111-8111-111111111111',
    displayName: 'Chủ phòng demo',
    email: 'owner@smartschedule.example.com',
    systemRole: 'user',
    status: 'active',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    displayName: 'Thành viên demo',
    email: 'member@smartschedule.example.com',
    systemRole: 'user',
    status: 'active',
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    displayName: 'Người ngoài phòng demo',
    email: 'outsider@smartschedule.example.com',
    systemRole: 'user',
    status: 'active',
  },
]);

const DEMO_GROUPS_BY_USER = Object.freeze({
  '11111111-1111-4111-8111-111111111111': [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      name: 'Phòng Đồ Án Nhóm 3',
      myRole: 'owner',
      inviteCode: 'demo-nhom3-owner',
    },
    {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      name: 'Phòng Điều Phối Tuần 14',
      myRole: 'owner',
      inviteCode: 'demo-tuan14-owner',
    },
  ],
  '22222222-2222-4222-8222-222222222222': [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      name: 'Phòng Đồ Án Nhóm 3',
      myRole: 'member',
    },
  ],
  '33333333-3333-4333-8333-333333333333': [
    {
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      name: 'Phòng Nghiên Cứu Riêng',
      myRole: 'owner',
      inviteCode: 'demo-outsider-room',
    },
  ],
});

const CATEGORY_SET = new Set(['personal', 'meeting', 'deadline']);
const PRIORITY_SET = new Set(['high', 'medium', 'low']);

export function createDemoSession(userId = DEMO_CALENDAR_USERS[0].id) {
  const user =
    DEMO_CALENDAR_USERS.find((item) => item.id === userId) || DEMO_CALENDAR_USERS[0];
  return {
    accessToken: `demo-local-token-${user.id.slice(0, 8)}`,
    tokenType: 'Bearer',
    expiresIn: 3600,
    isDemo: true,
    user: { ...user },
  };
}

export function getDemoGroupsForUser(userId) {
  const list = DEMO_GROUPS_BY_USER[userId] || [];
  return list.map((item) => ({ ...item }));
}

export function getUserCalendarStorageKey(userId) {
  return `${STORAGE_KEY_PREFIX}${String(userId || '').trim()}`;
}

export function sortCalendarItems(items) {
  if (!Array.isArray(items)) return [];
  return items.toSorted((a, b) => {
    const dateCmp = String(a?.date || '').localeCompare(String(b?.date || ''));
    if (dateCmp !== 0) return dateCmp;
    const timeCmp = String(a?.time || '').localeCompare(String(b?.time || ''));
    if (timeCmp !== 0) return timeCmp;
    const titleCmp = String(a?.title || '').localeCompare(String(b?.title || ''), 'vi');
    if (titleCmp !== 0) return titleCmp;
    return String(a?.id || '').localeCompare(String(b?.id || ''));
  });
}

function makeTask(id, date, time, title, {
  category = 'personal',
  priority = 'medium',
  done = false,
  location = null,
  note = null,
  groupName = null,
} = {}) {
  return {
    id,
    source: 'personal',
    date,
    time,
    title,
    category: CATEGORY_SET.has(category) ? category : 'personal',
    priority: PRIORITY_SET.has(priority) ? priority : 'medium',
    done: Boolean(done),
    location: location || null,
    note: note || null,
    groupName: groupName || null,
  };
}

/**
 * Tạo bộ công việc mẫu riêng biệt cho từng user, neo theo ngày hôm nay (`todayIso`).
 */
export function buildSeedTasksForUser(user, todayIso) {
  const userId = user?.id || '';
  const email = String(user?.email || '').toLowerCase();
  const displayName = user?.displayName || 'Bạn';

  if (
    userId === '11111111-1111-4111-8111-111111111111' ||
    email === 'owner@smartschedule.example.com'
  ) {
    return sortCalendarItems([
      makeTask('owner-d-2-a', addDaysPlainDate(todayIso, -2), '14:00', 'Rà soát đặc tả API tuần 14', {
        category: 'meeting',
        priority: 'medium',
        done: true,
        location: 'Phòng Đồ Án Nhóm 3',
        note: 'Đã chốt endpoint /reminders và ETag.',
        groupName: 'Phòng Đồ Án Nhóm 3',
      }),
      makeTask('owner-d-1-a', addDaysPlainDate(todayIso, -1), '10:00', 'Kiểm tra luồng @AI nhắc lịch', {
        category: 'personal',
        priority: 'high',
        done: true,
        note: 'Hoàn tất đối chiếu evidenceMessageIds.',
      }),
      makeTask('owner-d0-a', todayIso, '09:00', 'Họp đồng bộ tiến độ Đồ Án Nhóm 3', {
        category: 'meeting',
        priority: 'high',
        done: false,
        location: 'Google Meet · Phòng Nhóm 3',
        note: 'Review lịch nhắc chung và phân công kiểm thử cuối kỳ.',
        groupName: 'Phòng Đồ Án Nhóm 3',
      }),
      makeTask('owner-d0-b', todayIso, '14:30', 'Duyệt Pull Request giao diện Web', {
        category: 'personal',
        priority: 'medium',
        done: false,
        note: 'Kiểm tra responsive và kiểm thử Vitest.',
      }),
      makeTask('owner-d0-c', todayIso, '19:30', 'Tổng hợp báo cáo cuối ngày cho nhóm', {
        category: 'deadline',
        priority: 'low',
        done: false,
        note: 'Gửi tóm tắt vào kênh chung.',
      }),
      makeTask('owner-d1-a', addDaysPlainDate(todayIso, 1), '08:30', 'Chạy smoke test Gateway + Core', {
        category: 'personal',
        priority: 'high',
        done: false,
        location: 'Lab máy chủ nội bộ',
      }),
      makeTask('owner-d1-b', addDaysPlainDate(todayIso, 1), '15:00', 'Trao đổi giảng viên hướng dẫn', {
        category: 'meeting',
        priority: 'high',
        done: false,
        location: 'Phòng 304 · Nhà E3',
      }),
      makeTask('owner-d2-a', addDaysPlainDate(todayIso, 2), '10:00', 'Kiểm tra bot Telegram gửi nhắc lịch', {
        category: 'meeting',
        priority: 'medium',
        done: false,
        groupName: 'Phòng Điều Phối Tuần 14',
      }),
      makeTask('owner-d4-a', addDaysPlainDate(todayIso, 4), '09:30', 'Chuẩn bị slide demo bảo vệ', {
        category: 'personal',
        priority: 'medium',
        done: false,
      }),
      makeTask('owner-d4-b', addDaysPlainDate(todayIso, 4), '16:00', 'Chốt danh sách câu hỏi QA', {
        category: 'meeting',
        priority: 'low',
        done: false,
      }),
      makeTask('owner-d7-a', addDaysPlainDate(todayIso, 7), '23:00', 'Hạn nộp báo cáo Tuần 14', {
        category: 'deadline',
        priority: 'high',
        done: false,
        location: 'Hệ thống nộp bài môn học',
      }),
    ]);
  }

  if (
    userId === '22222222-2222-4222-8222-222222222222' ||
    email === 'member@smartschedule.example.com'
  ) {
    return sortCalendarItems([
      makeTask('member-d-1-a', addDaysPlainDate(todayIso, -1), '16:00', 'Cập nhật test case W03 & W04', {
        category: 'personal',
        priority: 'medium',
        done: true,
        note: 'Đã pass toàn bộ bộ kiểm tra UI.',
      }),
      makeTask('member-d0-a', todayIso, '09:00', 'Tham gia họp nhóm chốt module Web', {
        category: 'meeting',
        priority: 'high',
        done: false,
        location: 'Google Meet · Phòng Nhóm 3',
        groupName: 'Phòng Đồ Án Nhóm 3',
      }),
      makeTask('member-d0-b', todayIso, '16:00', 'Viết tài liệu hướng dẫn người dùng cuối', {
        category: 'personal',
        priority: 'medium',
        done: false,
        note: 'Bổ sung ảnh chụp màn hình mới.',
      }),
      makeTask('member-d1-a', addDaysPlainDate(todayIso, 1), '10:30', 'Kiểm tra hiển thị múi giờ trên thiết bị', {
        category: 'personal',
        priority: 'medium',
        done: false,
      }),
      makeTask('member-d1-b', addDaysPlainDate(todayIso, 1), '20:00', 'Ôn tập thuyết trình phần Frontend', {
        category: 'personal',
        priority: 'low',
        done: false,
      }),
      makeTask('member-d3-a', addDaysPlainDate(todayIso, 3), '14:00', 'Họp thử nghiệm tích hợp Gateway', {
        category: 'meeting',
        priority: 'high',
        done: false,
        location: 'Phòng Đồ Án Nhóm 3',
        groupName: 'Phòng Đồ Án Nhóm 3',
      }),
      makeTask('member-d6-a', addDaysPlainDate(todayIso, 6), '09:00', 'Rà soát checklist nghiệm thu thành viên', {
        category: 'deadline',
        priority: 'high',
        done: false,
      }),
      makeTask('member-d6-b', addDaysPlainDate(todayIso, 6), '15:30', 'Chạy lại demo đa tài khoản', {
        category: 'meeting',
        priority: 'medium',
        done: false,
      }),
    ]);
  }

  if (
    userId === '33333333-3333-4333-8333-333333333333' ||
    email === 'outsider@smartschedule.example.com'
  ) {
    return sortCalendarItems([
      makeTask('outsider-d0-a', todayIso, '13:30', 'Nghiên cứu đề tài lịch cá nhân độc lập', {
        category: 'personal',
        priority: 'medium',
        done: false,
        location: 'Thư viện trường',
        note: 'Tài khoản này chưa tham gia Phòng Đồ Án Nhóm 3.',
      }),
      makeTask('outsider-d2-a', addDaysPlainDate(todayIso, 2), '08:30', 'Khám phá phòng nghiên cứu riêng', {
        category: 'meeting',
        priority: 'medium',
        done: false,
        groupName: 'Phòng Nghiên Cứu Riêng',
      }),
      makeTask('outsider-d2-b', addDaysPlainDate(todayIso, 2), '17:00', 'Chạy bộ & tổng kết tuần', {
        category: 'personal',
        priority: 'low',
        done: false,
      }),
      makeTask('outsider-d5-a', addDaysPlainDate(todayIso, 5), '20:00', 'Nộp báo cáo cá nhân tuần', {
        category: 'deadline',
        priority: 'high',
        done: false,
      }),
    ]);
  }

  return sortCalendarItems([
    makeTask(`user-${userId.slice(0, 6)}-d0`, todayIso, '09:30', `Lập kế hoạch ngày hôm nay (${displayName})`, {
      category: 'personal',
      priority: 'medium',
      done: false,
      note: 'Bạn có thể thêm việc mới hoặc chọn ngày khác trên bảng lịch để theo dõi.',
    }),
    makeTask(`user-${userId.slice(0, 6)}-d1`, addDaysPlainDate(todayIso, 1), '14:00', 'Kiểm tra lại lịch họp nhóm trong tuần', {
      category: 'meeting',
      priority: 'medium',
      done: false,
    }),
  ]);
}

function sanitizeStoredTask(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  const date = typeof raw.date === 'string' ? raw.date.trim() : '';
  const time = typeof raw.time === 'string' && /^\d{2}:\d{2}$/.test(raw.time.trim())
    ? raw.time.trim()
    : '09:00';

  if (!id || !title || !isValidPlainDateIso(date)) return null;

  return {
    id,
    source: 'personal',
    date,
    time,
    title,
    category: CATEGORY_SET.has(raw.category) ? raw.category : 'personal',
    priority: PRIORITY_SET.has(raw.priority) ? raw.priority : 'medium',
    done: Boolean(raw.done),
    location: typeof raw.location === 'string' && raw.location.trim() ? raw.location.trim() : null,
    note: typeof raw.note === 'string' && raw.note.trim() ? raw.note.trim() : null,
    groupName: typeof raw.groupName === 'string' && raw.groupName.trim() ? raw.groupName.trim() : null,
  };
}

export function saveUserCalendarTasks(userId, tasks) {
  if (!userId) return;
  const key = getUserCalendarStorageKey(userId);
  const serialized = JSON.stringify(sortCalendarItems(tasks));
  memoryCalendarFallback.set(key, serialized);
  try {
    const storage = getBrowserLocalStorage();
    if (storage) {
      storage.setItem(key, serialized);
    }
  } catch {
    // Đã lưu vào bộ nhớ dự phòng nếu trình duyệt chặn localStorage
  }
}

export function loadUserCalendarTasks(user, todayIso) {
  const userId = user?.id;
  if (!userId) return [];

  const key = getUserCalendarStorageKey(userId);
  let raw = null;
  try {
    const storage = getBrowserLocalStorage();
    if (storage) {
      raw = storage.getItem(key);
    }
  } catch {
    raw = null;
  }

  if (!raw && memoryCalendarFallback.has(key)) {
    raw = memoryCalendarFallback.get(key);
  }

  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return sortCalendarItems(parsed.map(sanitizeStoredTask).filter(Boolean));
      }
    } catch {
      // Dự phòng sang seed nếu JSON hỏng
    }
  }

  const seeded = buildSeedTasksForUser(user, todayIso);
  saveUserCalendarTasks(userId, seeded);
  return seeded;
}

export function clearCalendarMemoryFallback() {
  memoryCalendarFallback.clear();
}

export function resetUserCalendarTasks(user, todayIso) {
  if (!user?.id) return [];
  const seeded = buildSeedTasksForUser(user, todayIso);
  saveUserCalendarTasks(user.id, seeded);
  return seeded;
}

export function createPersonalTaskInput({
  date,
  time = '09:00',
  title,
  category = 'personal',
  priority = 'medium',
  location = '',
  note = '',
}) {
  const trimmedTitle = typeof title === 'string' ? title.trim() : '';
  const trimmedTime = typeof time === 'string' ? time.trim() : '09:00';
  const id =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? `task-${globalThis.crypto.randomUUID()}`
      : `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  return makeTask(id, date, /^\d{2}:\d{2}$/.test(trimmedTime) ? trimmedTime : '09:00', trimmedTitle, {
    category,
    priority,
    done: false,
    location: typeof location === 'string' ? location.trim() : '',
    note: typeof note === 'string' ? note.trim() : '',
  });
}
