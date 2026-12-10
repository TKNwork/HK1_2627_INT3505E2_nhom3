/**
 * Tiện ích ngày lịch thuần (location-agnostic PlainDate) & định dạng tiếng Việt
 * cho Bảng lịch cá nhân theo chuẩn modern-web-guidance:
 * - Ưu tiên Temporal.PlainDate / Temporal.Now.plainDateISO khi runtime hỗ trợ.
 * - Không bao giờ dựng `new Date('YYYY-MM-DD')` hay `T00:00:00Z` để tránh lệch ngày theo múi giờ.
 */

import { extractReminderWallClock, getViewerTimeZone } from './reminderFormat.js';

const PLAIN_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DISPLAY_LOCALE = 'vi-VN';

const WEEKDAY_LABELS_VI = Object.freeze({
  1: 'Thứ Hai',
  2: 'Thứ Ba',
  3: 'Thứ Tư',
  4: 'Thứ Năm',
  5: 'Thứ Sáu',
  6: 'Thứ Bảy',
  7: 'Chủ Nhật',
});

const MONTH_DAYS_NO_LEAP = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function pad2(value) {
  return String(value).padStart(2, '0');
}

function pad4(value) {
  return String(value).padStart(4, '0');
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year, month) {
  if (month === 2 && isLeapYear(year)) return 29;
  return MONTH_DAYS_NO_LEAP[month - 1] || 30;
}

function hasTemporalPlainDate() {
  return typeof globalThis.Temporal?.PlainDate?.from === 'function';
}

/**
 * Định dạng { year, month, day } thành chuỗi YYYY-MM-DD.
 */
export function formatPlainDateIso({ year, month, day }) {
  return `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Phân tích chuỗi YYYY-MM-DD thành { year, month, day, iso } hợp lệ trên lịch Gregory.
 */
export function parsePlainDate(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  const match = PLAIN_DATE_PATTERN.exec(raw);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    return null;
  }

  if (hasTemporalPlainDate()) {
    try {
      const pd = globalThis.Temporal.PlainDate.from({ year, month, day });
      return {
        year: pd.year,
        month: pd.month,
        day: pd.day,
        iso: pd.toString(),
      };
    } catch {
      return null;
    }
  }

  return {
    year,
    month,
    day,
    iso: formatPlainDateIso({ year, month, day }),
  };
}

export function isValidPlainDateIso(value) {
  return parsePlainDate(value) !== null;
}

/**
 * Lấy ngày hôm nay theo múi giờ người xem (hoặc múi giờ hệ thống), không lệch UTC.
 */
export function getTodayPlainDate(timeZone = getViewerTimeZone()) {
  const effectiveTimeZone = timeZone || undefined;

  if (typeof globalThis.Temporal?.Now?.plainDateISO === 'function') {
    try {
      const pd = globalThis.Temporal.Now.plainDateISO(effectiveTimeZone);
      return {
        year: pd.year,
        month: pd.month,
        day: pd.day,
        iso: pd.toString(),
      };
    } catch {
      // Dự phòng sang Intl.DateTimeFormat
    }
  }

  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-US', {
    ...(effectiveTimeZone ? { timeZone: effectiveTimeZone } : {}),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const byType = {};
  parts.forEach((part) => {
    byType[part.type] = part.value;
  });

  const year = Number(byType.year);
  const month = Number(byType.month);
  const day = Number(byType.day);
  return {
    year,
    month,
    day,
    iso: formatPlainDateIso({ year, month, day }),
  };
}

/**
 * Cộng/trừ số ngày nguyên trên lịch thuần (không qua local Date).
 */
export function addDaysPlainDate(iso, deltaDays) {
  const parsed = parsePlainDate(iso);
  if (!parsed) return iso;
  const delta = Math.trunc(Number(deltaDays) || 0);

  if (hasTemporalPlainDate()) {
    const pd = globalThis.Temporal.PlainDate.from(parsed.iso).add({ days: delta });
    return pd.toString();
  }

  const epochDayMs = Date.UTC(parsed.year, parsed.month - 1, parsed.day) + delta * 86_400_000;
  const dt = new Date(epochDayMs);
  return formatPlainDateIso({
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
  });
}

/**
 * Cộng/trừ số tháng nguyên trên lịch thuần với overflow='constrain'
 * (ví dụ 2026-01-31 + 1 tháng -> 2026-02-28).
 */
export function addMonthsPlainDate(iso, deltaMonths) {
  const parsed = parsePlainDate(iso);
  if (!parsed) return iso;
  const delta = Math.trunc(Number(deltaMonths) || 0);

  if (hasTemporalPlainDate()) {
    const pd = globalThis.Temporal.PlainDate.from(parsed.iso).add(
      { months: delta },
      { overflow: 'constrain' },
    );
    return pd.toString();
  }

  const zeroBasedMonth = parsed.year * 12 + (parsed.month - 1) + delta;
  const nextYear = Math.floor(zeroBasedMonth / 12);
  const nextMonth = ((zeroBasedMonth % 12) + 12) % 12 + 1;
  const clampedDay = Math.min(parsed.day, daysInMonth(nextYear, nextMonth));
  return formatPlainDateIso({ year: nextYear, month: nextMonth, day: clampedDay });
}

/**
 * Hiệu số ngày lịch giữa toIso và fromIso (toIso - fromIso).
 */
export function diffDaysPlainDate(fromIso, toIso) {
  const from = parsePlainDate(fromIso);
  const to = parsePlainDate(toIso);
  if (!from || !to) return 0;

  if (hasTemporalPlainDate()) {
    const a = globalThis.Temporal.PlainDate.from(from.iso);
    const b = globalThis.Temporal.PlainDate.from(to.iso);
    return a.until(b, { largestUnit: 'day' }).days;
  }

  const fromMs = Date.UTC(from.year, from.month - 1, from.day);
  const toMs = Date.UTC(to.year, to.month - 1, to.day);
  return Math.round((toMs - fromMs) / 86_400_000);
}

/**
 * Thứ trong tuần theo ISO-8601: 1 (Thứ Hai) .. 7 (Chủ Nhật).
 */
export function getDayOfWeekIso(iso) {
  const parsed = parsePlainDate(iso);
  if (!parsed) return 1;

  if (hasTemporalPlainDate()) {
    return globalThis.Temporal.PlainDate.from(parsed.iso).dayOfWeek;
  }

  const utcDay = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day)).getUTCDay();
  return utcDay === 0 ? 7 : utcDay;
}

/**
 * Tạo lưới 42 ô (6 tuần × 7 ngày, bắt đầu từ Thứ Hai) cho tháng (year, month).
 */
export function buildMonthGrid(year, month) {
  const firstDayIso = formatPlainDateIso({ year, month, day: 1 });
  const firstWeekday = getDayOfWeekIso(firstDayIso);
  const gridStartIso = addDaysPlainDate(firstDayIso, -(firstWeekday - 1));

  const cells = [];
  for (let idx = 0; idx < 42; idx += 1) {
    const iso = addDaysPlainDate(gridStartIso, idx);
    const parsed = parsePlainDate(iso);
    cells.push({
      iso,
      year: parsed.year,
      month: parsed.month,
      day: parsed.day,
      inCurrentMonth: parsed.year === year && parsed.month === month,
      dayOfWeek: (idx % 7) + 1,
    });
  }
  return cells;
}

/**
 * Ví dụ: "Thứ Sáu, ngày 11 tháng 12 năm 2026"
 */
export function formatVietnameseFullDate(iso) {
  const parsed = parsePlainDate(iso);
  if (!parsed) return iso;
  const weekday = WEEKDAY_LABELS_VI[getDayOfWeekIso(parsed.iso)] || '';
  return `${weekday}, ngày ${parsed.day} tháng ${parsed.month} năm ${parsed.year}`;
}

/**
 * Ví dụ: "Thứ Sáu, 11/12/2026"
 */
export function formatVietnameseShortDate(iso) {
  const parsed = parsePlainDate(iso);
  if (!parsed) return iso;
  const weekday = WEEKDAY_LABELS_VI[getDayOfWeekIso(parsed.iso)] || '';
  return `${weekday}, ${pad2(parsed.day)}/${pad2(parsed.month)}/${parsed.year}`;
}

/**
 * Ví dụ: "11/12"
 */
export function formatVietnameseDayMonth(iso) {
  const parsed = parsePlainDate(iso);
  if (!parsed) return iso;
  return `${pad2(parsed.day)}/${pad2(parsed.month)}`;
}

/**
 * Ví dụ: "Tháng 12 năm 2026"
 */
export function formatVietnameseMonthYear(year, month) {
  return `Tháng ${month} năm ${year}`;
}

/**
 * Nhãn tương đối so với ngày hôm nay.
 */
export function formatRelativeDayLabel(targetIso, todayIso) {
  const diff = diffDaysPlainDate(todayIso, targetIso);
  if (diff === 0) return 'Hôm nay';
  if (diff === 1) return 'Ngày mai';
  if (diff === -1) return 'Hôm qua';
  if (diff > 1) return `Sau ${diff} ngày`;
  return `${Math.abs(diff)} ngày trước`;
}

/**
 * Tách ngày YYYY-MM-DD và giờ HH:MM theo đúng múi giờ IANA của Reminder từ Core.
 */
export function extractDateKeyFromReminder(reminder) {
  if (!reminder?.startsAt) {
    return { valid: false, date: '', time: '', timeZone: reminder?.timezone || 'UTC' };
  }
  return extractReminderWallClock(reminder.startsAt, reminder.timezone);
}

export function getWeekdayHeaderLabels() {
  return ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
}

export function getMonthDisplayLocale() {
  return DISPLAY_LOCALE;
}
