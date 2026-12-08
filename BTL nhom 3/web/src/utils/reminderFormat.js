/**
 * Định dạng thời gian lịch nhắc theo đúng múi giờ IANA của lịch (T14-W03 · Issue #56).
 *
 * Ưu tiên Temporal.ZonedDateTime khi trình duyệt/runtime hỗ trợ native Temporal
 * (Chrome 144+, Edge 144+, Firefox 139+, Node 26+) và tự dự phòng bằng Intl.DateTimeFormat
 * để bảo đảm giờ họp và giờ nhắc không lệch múi giờ cục bộ hay chuyển đổi DST.
 */

const DISPLAY_LOCALE = 'vi-VN';

export function isValidIanaTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone.trim()) return false;
  try {
    new Intl.DateTimeFormat(DISPLAY_LOCALE, { timeZone: timeZone.trim() });
    return true;
  } catch {
    return false;
  }
}

export function getViewerTimeZone() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidIanaTimeZone(tz) ? tz : null;
  } catch {
    return null;
  }
}

function formatOffsetLabel(date, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat(DISPLAY_LOCALE, {
      timeZone,
      timeZoneName: 'shortOffset',
    }).formatToParts(date);
    return parts.find((part) => part.type === 'timeZoneName')?.value || '';
  } catch {
    return '';
  }
}

function formatZonedPartsWithTemporal(zdt) {
  const timeText = zdt.toLocaleString(DISPLAY_LOCALE, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const dateText = zdt.toLocaleString(DISPLAY_LOCALE, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  return {
    timeText,
    dateText,
    dateTimeText: `${timeText} · ${dateText}`,
  };
}

function formatDatePartsWithIntl(date, timeZone) {
  const timeText = new Intl.DateTimeFormat(DISPLAY_LOCALE, {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
  const dateText = new Intl.DateTimeFormat(DISPLAY_LOCALE, {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
  return {
    timeText,
    dateText,
    dateTimeText: `${timeText} · ${dateText}`,
  };
}

export function formatLeadMinutesLabel(leadMinutes) {
  const minutes = Number(leadMinutes);
  if (!Number.isFinite(minutes) || minutes <= 0) {
    return 'Đúng giờ họp (trước 0 phút)';
  }
  return `Trước ${minutes} phút`;
}

/**
 * Tính toán đầy đủ thông tin hiển thị cho một Reminder:
 * - Giờ họp trong múi giờ reminder.timezone
 * - Giờ nhắc = startsAt - leadMinutes trong cùng múi giờ
 * - Nhãn múi giờ (ví dụ: Asia/Ho_Chi_Minh (GMT+7))
 * - Địa điểm đã làm sạch (null nếu trống — không sinh dữ liệu giả)
 * - Giờ tương đương theo múi giờ thiết bị nếu khác reminder.timezone
 */
export function computeReminderSchedule(reminder, { viewerTimeZone = getViewerTimeZone() } = {}) {
  const rawStartsAt = typeof reminder?.startsAt === 'string' ? reminder.startsAt.trim() : '';
  const rawTimezone = typeof reminder?.timezone === 'string' ? reminder.timezone.trim() : '';
  const leadMinutes =
    Number.isInteger(reminder?.leadMinutes) && reminder.leadMinutes >= 0
      ? reminder.leadMinutes
      : 0;
  const location =
    typeof reminder?.location === 'string' && reminder.location.trim().length > 0
      ? reminder.location.trim()
      : null;

  const hasValidTz = isValidIanaTimeZone(rawTimezone);
  const effectiveTimeZone = hasValidTz ? rawTimezone : 'UTC';
  const hasNativeTemporal =
    typeof globalThis.Temporal?.Instant?.from === 'function';

  if (hasNativeTemporal && rawStartsAt) {
    try {
      const startInstant = globalThis.Temporal.Instant.from(rawStartsAt);
      const startZdt = startInstant.toZonedDateTimeISO(effectiveTimeZone);
      const remindZdt = startZdt.subtract({ minutes: leadMinutes });

      const meeting = formatZonedPartsWithTemporal(startZdt);
      const remind = formatZonedPartsWithTemporal(remindZdt);
      const offsetLabel = formatOffsetLabel(new Date(startInstant.epochMilliseconds), effectiveTimeZone);
      const timezoneLabel = hasValidTz
        ? offsetLabel
          ? `${rawTimezone} (${offsetLabel})`
          : rawTimezone
        : rawTimezone || 'UTC';

      let localEquivalent = null;
      if (
        hasValidTz &&
        viewerTimeZone &&
        isValidIanaTimeZone(viewerTimeZone) &&
        viewerTimeZone !== effectiveTimeZone
      ) {
        const localStart = startZdt.withTimeZone(viewerTimeZone);
        const localRemind = remindZdt.withTimeZone(viewerTimeZone);
        localEquivalent = {
          timeZone: viewerTimeZone,
          meetingDateTime: formatZonedPartsWithTemporal(localStart).dateTimeText,
          remindDateTime: formatZonedPartsWithTemporal(localRemind).dateTimeText,
        };
      }

      return {
        valid: true,
        startsAtIso: rawStartsAt,
        remindAtIso: remindZdt.toInstant().toString(),
        meetingTime: meeting.timeText,
        meetingDate: meeting.dateText,
        meetingDateTime: meeting.dateTimeText,
        remindTime: remind.timeText,
        remindDate: remind.dateText,
        remindDateTime: remind.dateTimeText,
        leadMinutes,
        leadLabel: formatLeadMinutesLabel(leadMinutes),
        timezone: rawTimezone || effectiveTimeZone,
        timezoneLabel,
        location,
        localEquivalent,
      };
    } catch {
      // Nếu chuỗi ISO không chuẩn Temporal, chuyển xuống nhánh Date/Intl dự phòng
    }
  }

  const startDate = new Date(rawStartsAt);
  if (!rawStartsAt || Number.isNaN(startDate.getTime())) {
    return {
      valid: false,
      startsAtIso: rawStartsAt,
      remindAtIso: '',
      meetingTime: rawStartsAt,
      meetingDate: '',
      meetingDateTime: rawStartsAt,
      remindTime: '',
      remindDate: '',
      remindDateTime: '',
      leadMinutes,
      leadLabel: formatLeadMinutesLabel(leadMinutes),
      timezone: rawTimezone,
      timezoneLabel: rawTimezone,
      location,
      localEquivalent: null,
    };
  }

  const remindDate = new Date(startDate.getTime() - leadMinutes * 60_000);
  const meeting = formatDatePartsWithIntl(startDate, effectiveTimeZone);
  const remind = formatDatePartsWithIntl(remindDate, effectiveTimeZone);
  const offsetLabel = formatOffsetLabel(startDate, effectiveTimeZone);
  const timezoneLabel = hasValidTz
    ? offsetLabel
      ? `${rawTimezone} (${offsetLabel})`
      : rawTimezone
    : rawTimezone || 'UTC';

  let localEquivalent = null;
  if (
    hasValidTz &&
    viewerTimeZone &&
    isValidIanaTimeZone(viewerTimeZone) &&
    viewerTimeZone !== effectiveTimeZone
  ) {
    localEquivalent = {
      timeZone: viewerTimeZone,
      meetingDateTime: formatDatePartsWithIntl(startDate, viewerTimeZone).dateTimeText,
      remindDateTime: formatDatePartsWithIntl(remindDate, viewerTimeZone).dateTimeText,
    };
  }

  return {
    valid: true,
    startsAtIso: rawStartsAt,
    remindAtIso: remindDate.toISOString(),
    meetingTime: meeting.timeText,
    meetingDate: meeting.dateText,
    meetingDateTime: meeting.dateTimeText,
    remindTime: remind.timeText,
    remindDate: remind.dateText,
    remindDateTime: remind.dateTimeText,
    leadMinutes,
    leadLabel: formatLeadMinutesLabel(leadMinutes),
    timezone: rawTimezone || effectiveTimeZone,
    timezoneLabel,
    location,
    localEquivalent,
  };
}

/**
 * Sắp xếp danh sách lịch theo đúng thứ tự C04: startsAt tăng dần, rồi id tăng dần (không mutate mảng gốc).
 */
export function sortReminders(reminders) {
  if (!Array.isArray(reminders)) return [];
  return reminders.toSorted((a, b) => {
    const timeA = Date.parse(a?.startsAt || '');
    const timeB = Date.parse(b?.startsAt || '');
    if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
      return timeA - timeB;
    }
    if (a?.startsAt !== b?.startsAt) {
      return String(a?.startsAt || '').localeCompare(String(b?.startsAt || ''));
    }
    return String(a?.id || '').localeCompare(String(b?.id || ''));
  });
}

export function mergeUniqueReminders(existing, incoming) {
  const byId = new Map();
  (existing || []).forEach((item) => {
    if (item?.id) byId.set(item.id, item);
  });
  (incoming || []).forEach((item) => {
    if (item?.id) byId.set(item.id, item);
  });
  return sortReminders(Array.from(byId.values()));
}

/**
 * Cuộn mượt tới phần tử mục tiêu và chỉ kích hoạt focus/highlight sau khi cuộn hoàn tất.
 * Hỗ trợ progressive enhancement cho trình duyệt chưa trả Promise từ scrollIntoView().
 */
export async function scrollToTargetElement(element, { isCancelled = () => false } = {}) {
  if (!element) return false;

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (typeof element.scrollIntoView === 'function') {
    const result = element.scrollIntoView({
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
      block: 'center',
    });
    if (result instanceof Promise) {
      await result;
    }
  }

  if (isCancelled()) return false;

  if (typeof element.focus === 'function') {
    element.focus({ preventScroll: true });
  }
  return true;
}
