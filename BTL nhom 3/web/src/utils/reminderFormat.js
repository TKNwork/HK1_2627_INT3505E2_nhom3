/**
 * Định dạng thời gian lịch nhắc theo đúng múi giờ IANA của lịch (T14-W03 · Issue #56).
 *
 * Ưu tiên Temporal.ZonedDateTime khi trình duyệt/runtime hỗ trợ native Temporal
 * (Chrome 144+, Edge 144+, Firefox 139+, Node 26+) và tự dự phòng bằng Intl.DateTimeFormat
 * để bảo đảm giờ họp và giờ nhắc không lệch múi giờ cục bộ hay chuyển đổi DST.
 */

const DISPLAY_LOCALE = 'vi-VN';
const WALL_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const WALL_TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

const LEGACY_IANA_TIMEZONE_ALIASES = Object.freeze({
  'Africa/Asmera': 'Africa/Asmara',
  'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Catamarca': 'America/Argentina/Catamarca',
  'America/Cordoba': 'America/Argentina/Cordoba',
  'America/Godthab': 'America/Nuuk',
  'America/Indianapolis': 'America/Indiana/Indianapolis',
  'America/Jujuy': 'America/Argentina/Jujuy',
  'America/Louisville': 'America/Kentucky/Louisville',
  'America/Mendoza': 'America/Argentina/Mendoza',
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
  'Europe/Kiev': 'Europe/Kyiv',
  'Pacific/Enderbury': 'Pacific/Kanton',
  'Pacific/Ponape': 'Pacific/Pohnpei',
  'Pacific/Truk': 'Pacific/Chuuk',
});

export function canonicalizeIanaTimeZone(timeZone) {
  if (typeof timeZone !== 'string') return '';
  const trimmed = timeZone.trim();
  if (!trimmed) return '';
  return Object.hasOwn(LEGACY_IANA_TIMEZONE_ALIASES, trimmed)
    ? LEGACY_IANA_TIMEZONE_ALIASES[trimmed]
    : trimmed;
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function pad4(value) {
  return String(value).padStart(4, '0');
}

function formatOffsetMinutes(totalMinutes) {
  const sign = totalMinutes < 0 ? '-' : '+';
  const abs = Math.abs(Math.round(totalMinutes));
  const hours = Math.floor(abs / 60);
  const minutes = abs % 60;
  return `${sign}${pad2(hours)}:${pad2(minutes)}`;
}

function getZonedDatePartsIntl(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);

  const byType = {};
  parts.forEach((part) => {
    byType[part.type] = part.value;
  });

  const hourRaw = byType.hour === '24' ? '00' : byType.hour || '00';
  return {
    year: Number(byType.year),
    month: Number(byType.month),
    day: Number(byType.day),
    hour: Number(hourRaw),
    minute: Number(byType.minute),
    second: Number(byType.second || '0'),
  };
}

function getTimeZoneOffsetMinutesIntl(utcMs, timeZone) {
  const p = getZonedDatePartsIntl(new Date(utcMs), timeZone);
  const asUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtcMs - utcMs) / 60_000);
}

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
    const raw = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const canonical = canonicalizeIanaTimeZone(raw);
    return isValidIanaTimeZone(canonical)
      ? canonical
      : isValidIanaTimeZone(raw)
        ? raw.trim()
        : null;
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
 * Tách chuỗi startsAt sang ngày/giờ wall-clock (YYYY-MM-DD, HH:MM) theo đúng múi giờ IANA của lịch
 * để đổ vào form đổi giờ mà không bị lệch theo múi giờ cục bộ của trình duyệt.
 */
export function extractReminderWallClock(startsAt, timeZone) {
  const rawStartsAt = typeof startsAt === 'string' ? startsAt.trim() : '';
  const canonicalTimezone = canonicalizeIanaTimeZone(timeZone);
  const effectiveTimeZone = isValidIanaTimeZone(canonicalTimezone) ? canonicalTimezone : 'UTC';

  if (!rawStartsAt) {
    return { valid: false, date: '', time: '', timeZone: effectiveTimeZone };
  }

  if (typeof globalThis.Temporal?.Instant?.from === 'function') {
    try {
      const instant = globalThis.Temporal.Instant.from(rawStartsAt);
      const zdt = instant.toZonedDateTimeISO(effectiveTimeZone);
      return {
        valid: true,
        date: `${pad4(zdt.year)}-${pad2(zdt.month)}-${pad2(zdt.day)}`,
        time: `${pad2(zdt.hour)}:${pad2(zdt.minute)}`,
        timeZone: effectiveTimeZone,
      };
    } catch {
      // Dự phòng sang Intl.DateTimeFormat
    }
  }

  const parsed = new Date(rawStartsAt);
  if (Number.isNaN(parsed.getTime())) {
    return { valid: false, date: '', time: '', timeZone: effectiveTimeZone };
  }

  const parts = getZonedDatePartsIntl(parsed, effectiveTimeZone);
  return {
    valid: true,
    date: `${pad4(parts.year)}-${pad2(parts.month)}-${pad2(parts.day)}`,
    time: `${pad2(parts.hour)}:${pad2(parts.minute)}`,
    timeZone: effectiveTimeZone,
  };
}

/**
 * Ghép ngày (YYYY-MM-DD) và giờ (HH:MM) theo múi giờ IANA của lịch thành chuỗi RFC 3339 có offset
 * (ví dụ 2026-12-02T11:00:00+07:00) cho PATCH /reminders/{reminderId}.
 *
 * Ưu tiên Temporal.ZonedDateTime.from() với kiểm tra disambiguation='reject' để phát hiện giờ
 * rơi vào chuyển đổi DST, rồi chuẩn hóa an toàn bằng disambiguation='compatible'; tự dự phòng bằng
 * Intl.DateTimeFormat hai lượt trên trình duyệt chưa có Temporal.
 */
export function buildReminderStartsAtWithOffset({ date, time, timeZone }) {
  const normalizedDate = typeof date === 'string' ? date.trim() : '';
  const normalizedTime = typeof time === 'string' ? time.trim() : '';
  const canonicalTimezone = canonicalizeIanaTimeZone(timeZone);
  const effectiveTimeZone = isValidIanaTimeZone(canonicalTimezone) ? canonicalTimezone : 'UTC';

  const dateMatch = WALL_DATE_PATTERN.exec(normalizedDate);
  if (!dateMatch) {
    return {
      valid: false,
      startsAt: '',
      offset: '',
      timeZone: effectiveTimeZone,
      dstConflict: false,
      error: 'Vui lòng chọn ngày họp hợp lệ (YYYY-MM-DD).',
    };
  }

  const timeMatch = WALL_TIME_PATTERN.exec(normalizedTime);
  if (!timeMatch) {
    return {
      valid: false,
      startsAt: '',
      offset: '',
      timeZone: effectiveTimeZone,
      dstConflict: false,
      error: 'Vui lòng chọn giờ họp hợp lệ (HH:MM).',
    };
  }

  const yearNum = Number(dateMatch[1]);
  const monthNum = Number(dateMatch[2]);
  const dayNum = Number(dateMatch[3]);
  const hourNum = Number(timeMatch[1]);
  const minuteNum = Number(timeMatch[2]);

  const calendarCheck = new Date(Date.UTC(yearNum, monthNum - 1, dayNum));
  if (
    calendarCheck.getUTCFullYear() !== yearNum ||
    calendarCheck.getUTCMonth() !== monthNum - 1 ||
    calendarCheck.getUTCDate() !== dayNum
  ) {
    return {
      valid: false,
      startsAt: '',
      offset: '',
      timeZone: effectiveTimeZone,
      dstConflict: false,
      error: 'Ngày họp không tồn tại trên lịch.',
    };
  }

  if (typeof globalThis.Temporal?.ZonedDateTime?.from === 'function') {
    const inputStr = `${normalizedDate}T${normalizedTime}:00[${effectiveTimeZone}]`;
    let dstConflict = false;
    try {
      globalThis.Temporal.ZonedDateTime.from(inputStr, { disambiguation: 'reject' });
    } catch (err) {
      if (err instanceof RangeError) {
        dstConflict = true;
      }
    }

    try {
      const resolvedZdt = globalThis.Temporal.ZonedDateTime.from(inputStr, {
        disambiguation: 'compatible',
      });
      const startsAt = resolvedZdt.toString({
        timeZoneName: 'never',
        smallestUnit: 'second',
      });
      return {
        valid: true,
        startsAt,
        offset: resolvedZdt.offset,
        timeZone: effectiveTimeZone,
        dstConflict,
        error: null,
      };
    } catch {
      // Dự phòng sang Intl.DateTimeFormat
    }
  }

  const targetWallUtcMs = Date.UTC(yearNum, monthNum - 1, dayNum, hourNum, minuteNum, 0);
  const offset1 = getTimeZoneOffsetMinutesIntl(targetWallUtcMs, effectiveTimeZone);
  let candidateUtcMs = targetWallUtcMs - offset1 * 60_000;
  const offset2 = getTimeZoneOffsetMinutesIntl(candidateUtcMs, effectiveTimeZone);
  if (offset2 !== offset1) {
    candidateUtcMs = targetWallUtcMs - offset2 * 60_000;
  }

  const finalOffsetMinutes = getTimeZoneOffsetMinutesIntl(candidateUtcMs, effectiveTimeZone);
  const resolvedParts = getZonedDatePartsIntl(new Date(candidateUtcMs), effectiveTimeZone);
  const formattedOffset = formatOffsetMinutes(finalOffsetMinutes);
  const dstConflict =
    offset1 !== offset2 ||
    resolvedParts.year !== yearNum ||
    resolvedParts.month !== monthNum ||
    resolvedParts.day !== dayNum ||
    resolvedParts.hour !== hourNum ||
    resolvedParts.minute !== minuteNum;

  return {
    valid: true,
    startsAt: `${pad4(resolvedParts.year)}-${pad2(resolvedParts.month)}-${pad2(resolvedParts.day)}T${pad2(resolvedParts.hour)}:${pad2(resolvedParts.minute)}:00${formattedOffset}`,
    offset: formattedOffset,
    timeZone: effectiveTimeZone,
    dstConflict,
    error: null,
  };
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
  const canonicalTimezone = canonicalizeIanaTimeZone(rawTimezone);
  const canonicalViewerTz = canonicalizeIanaTimeZone(viewerTimeZone);
  const leadMinutes =
    Number.isInteger(reminder?.leadMinutes) && reminder.leadMinutes >= 0
      ? reminder.leadMinutes
      : 0;
  const location =
    typeof reminder?.location === 'string' && reminder.location.trim().length > 0
      ? reminder.location.trim()
      : null;

  const hasValidTz = isValidIanaTimeZone(canonicalTimezone);
  const effectiveTimeZone = hasValidTz ? canonicalTimezone : 'UTC';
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
          ? `${canonicalTimezone} (${offsetLabel})`
          : canonicalTimezone
        : rawTimezone || 'UTC';

      let localEquivalent = null;
      if (
        hasValidTz &&
        canonicalViewerTz &&
        isValidIanaTimeZone(canonicalViewerTz) &&
        canonicalViewerTz !== effectiveTimeZone
      ) {
        const localStart = startZdt.withTimeZone(canonicalViewerTz);
        const localRemind = remindZdt.withTimeZone(canonicalViewerTz);
        localEquivalent = {
          timeZone: canonicalViewerTz,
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
        timezone: hasValidTz ? canonicalTimezone : rawTimezone || effectiveTimeZone,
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
      ? `${canonicalTimezone} (${offsetLabel})`
      : canonicalTimezone
    : rawTimezone || 'UTC';

  let localEquivalent = null;
  if (
    hasValidTz &&
    canonicalViewerTz &&
    isValidIanaTimeZone(canonicalViewerTz) &&
    canonicalViewerTz !== effectiveTimeZone
  ) {
    localEquivalent = {
      timeZone: canonicalViewerTz,
      meetingDateTime: formatDatePartsWithIntl(startDate, canonicalViewerTz).dateTimeText,
      remindDateTime: formatDatePartsWithIntl(remindDate, canonicalViewerTz).dateTimeText,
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
    timezone: hasValidTz ? canonicalTimezone : rawTimezone || effectiveTimeZone,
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
