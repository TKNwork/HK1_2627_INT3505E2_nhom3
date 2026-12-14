import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { isValidPlainDateIso } from '../utils/calendarDate.js';
import {
  buildReminderStartsAtWithOffset,
  canonicalizeIanaTimeZone,
  computeReminderSchedule,
  isValidIanaTimeZone,
} from '../utils/reminderFormat.js';
import {
  AlertCircleIcon,
  CalendarClockIcon,
  CheckIcon,
  PlusIcon,
  UserIcon,
  UsersIcon,
} from './Icons.jsx';

const BASE_TIMEZONES = [
  { value: 'Asia/Ho_Chi_Minh', label: 'Asia/Ho_Chi_Minh (GMT+7)' },
  { value: 'Asia/Singapore', label: 'Asia/Singapore (GMT+8)' },
  { value: 'Asia/Tokyo', label: 'Asia/Tokyo (GMT+9)' },
  { value: 'Europe/London', label: 'Europe/London' },
  { value: 'America/New_York', label: 'America/New_York' },
  { value: 'UTC', label: 'UTC' },
];

const LEAD_OPTIONS = [
  { value: 0, label: 'Đúng giờ (0 phút)' },
  { value: 5, label: 'Trước 5 phút' },
  { value: 10, label: 'Trước 10 phút' },
  { value: 15, label: 'Trước 15 phút' },
  { value: 30, label: 'Trước 30 phút' },
  { value: 60, label: 'Trước 1 giờ' },
  { value: 120, label: 'Trước 2 giờ' },
];

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * Form tự tạo tay hoặc chỉnh sửa lịch (lịch cá nhân hoặc lịch chung cho nhóm chat).
 * Áp dụng chuẩn validate-input-after-interaction & accessible-error-announcement:
 * - Khởi tạo aria-invalid="false" trên các field bắt buộc.
 * - Chỉ hiển thị lỗi và gắn aria-describedby vào lỗi sau khi blur hoặc submit.
 * - Bảo toàn toàn bộ dữ liệu người dùng đã nhập khi có lỗi validation hoặc lỗi server.
 */
export default function CalendarManualForm({
  mode = 'create',
  initialItem = null,
  defaultDate,
  viewerTimeZone = 'Asia/Ho_Chi_Minh',
  isDemo = false,
  groups = [],
  submitting = false,
  onSubmitPersonal = null,
  onSubmitRoomReminder = null,
  onCancel = null,
}) {
  const normalizedViewerTz = canonicalizeIanaTimeZone(viewerTimeZone);
  const effectiveDefaultTz = isValidIanaTimeZone(normalizedViewerTz)
    ? normalizedViewerTz
    : 'Asia/Ho_Chi_Minh';

  const [scope, setScope] = useState('personal');
  const [title, setTitle] = useState(() => initialItem?.title || '');
  const [dateValue, setDateValue] = useState(() => initialItem?.date || defaultDate || '');
  const [timeValue, setTimeValue] = useState(() => initialItem?.time || '09:00');
  const [timezone, setTimezone] = useState(() => {
    const initialTz = canonicalizeIanaTimeZone(initialItem?.timezone);
    return isValidIanaTimeZone(initialTz) ? initialTz : effectiveDefaultTz;
  });
  const [category, setCategory] = useState(() => initialItem?.category || 'personal');
  const [priority, setPriority] = useState(() => initialItem?.priority || 'medium');
  const [leadMinutes, setLeadMinutes] = useState(() =>
    Number.isInteger(initialItem?.leadMinutes) ? initialItem.leadMinutes : 15,
  );
  const [groupId, setGroupId] = useState(
    () => initialItem?.groupId || (groups[0]?.id ?? ''),
  );
  const [location, setLocation] = useState(() => initialItem?.location || '');
  const [note, setNote] = useState(() => initialItem?.note || '');

  const [touched, setTouched] = useState({
    title: false,
    date: false,
    time: false,
    groupId: false,
  });
  const [submitted, setSubmitted] = useState(false);
  const [serverError, setServerError] = useState(null);

  const titleInputRef = useRef(null);
  const dateInputRef = useRef(null);
  const timeInputRef = useRef(null);
  const groupSelectRef = useRef(null);

  const titleInputId = useId();
  const titleErrorId = useId();
  const dateInputId = useId();
  const dateErrorId = useId();
  const timeInputId = useId();
  const timeErrorId = useId();
  const tzSelectId = useId();
  const leadSelectId = useId();
  const categorySelectId = useId();
  const prioritySelectId = useId();
  const groupSelectId = useId();
  const groupErrorId = useId();
  const locationInputId = useId();
  const noteInputId = useId();

  useEffect(() => {
    if (mode === 'create' && defaultDate && !initialItem) {
      setDateValue(defaultDate);
    }
  }, [defaultDate, mode, initialItem]);

  useEffect(() => {
    titleInputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (scope === 'room' && !groupId && groups.length > 0) {
      setGroupId(groups[0].id);
    }
  }, [scope, groupId, groups]);

  const timezoneOptions = useMemo(() => {
    const exists = BASE_TIMEZONES.some((opt) => opt.value === timezone);
    if (exists || !timezone) return BASE_TIMEZONES;
    return [{ value: timezone, label: timezone }, ...BASE_TIMEZONES];
  }, [timezone]);

  const isRoomScope = mode === 'create' && !isDemo && scope === 'room';
  const canChooseRoomScope = mode === 'create' && !isDemo && groups.length > 0;

  const titleValidation = useMemo(() => {
    if (!title.trim()) return 'Vui lòng nhập tên công việc.';
    return null;
  }, [title]);

  const dateValidation = useMemo(() => {
    if (!dateValue.trim()) return 'Vui lòng chọn ngày thực hiện.';
    if (!isValidPlainDateIso(dateValue)) return 'Ngày không hợp lệ (YYYY-MM-DD).';
    return null;
  }, [dateValue]);

  const timeValidation = useMemo(() => {
    if (!timeValue.trim()) return 'Vui lòng chọn giờ bắt đầu.';
    if (!TIME_PATTERN.test(timeValue.trim())) return 'Giờ phải theo định dạng HH:MM.';
    return null;
  }, [timeValue]);

  const groupValidation = useMemo(() => {
    if (isRoomScope && !groupId) return 'Vui lòng chọn nhóm chat để tạo lịch chung.';
    return null;
  }, [isRoomScope, groupId]);

  const showTitleError = Boolean((touched.title || submitted) && titleValidation);
  const showDateError = Boolean((touched.date || submitted) && dateValidation);
  const showTimeError = Boolean((touched.time || submitted) && timeValidation);
  const showGroupError = Boolean((touched.groupId || submitted) && groupValidation);

  const roomPreview = useMemo(() => {
    if (!isRoomScope || dateValidation || timeValidation) return null;
    const built = buildReminderStartsAtWithOffset({
      date: dateValue,
      time: timeValue,
      timeZone: timezone,
    });
    if (!built.valid) return { built, schedule: null };
    const schedule = computeReminderSchedule({
      title: title.trim() || 'Lịch phòng',
      startsAt: built.startsAt,
      timezone: built.timeZone,
      leadMinutes: Number(leadMinutes) || 0,
      location: location.trim() || null,
    });
    return { built, schedule };
  }, [isRoomScope, dateValidation, timeValidation, dateValue, timeValue, timezone, title, leadMinutes, location]);

  function handleScopeSwitch(nextScope) {
    setScope(nextScope);
    setServerError(null);
    if (nextScope === 'room' && !groupId && groups.length > 0) {
      setGroupId(groups[0].id);
    }
    if (nextScope === 'personal' && mode === 'create' && !initialItem) {
      setGroupId('');
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (submitting) return;

    setSubmitted(true);
    setTouched({ title: true, date: true, time: true, groupId: true });
    setServerError(null);

    if (titleValidation) {
      titleInputRef.current?.focus();
      return;
    }
    if (dateValidation) {
      dateInputRef.current?.focus();
      return;
    }
    if (timeValidation) {
      timeInputRef.current?.focus();
      return;
    }
    if (groupValidation) {
      groupSelectRef.current?.focus();
      return;
    }

    try {
      if (isRoomScope) {
        const built = buildReminderStartsAtWithOffset({
          date: dateValue,
          time: timeValue,
          timeZone: timezone,
        });
        if (!built.valid) {
          setServerError(built.error || 'Không thể chuẩn hóa thời gian lịch phòng.');
          dateInputRef.current?.focus();
          return;
        }
        await onSubmitRoomReminder?.({
          groupId,
          title: title.trim(),
          startsAt: built.startsAt,
          timezone: built.timeZone,
          location: location.trim() || null,
          leadMinutes: Number(leadMinutes) || 0,
        });
      } else {
        await onSubmitPersonal?.({
          date: dateValue,
          time: timeValue.trim(),
          timezone,
          title: title.trim(),
          category,
          priority,
          leadMinutes: Number(leadMinutes) || 0,
          location: location.trim(),
          note: note.trim(),
          groupId: !isDemo && groupId ? groupId : null,
        });
      }
    } catch (err) {
      setServerError(err?.message || 'Không thể lưu lịch. Vui lòng thử lại.');
    }
  }

  return (
    <form
      className="calendar-add-form"
      onSubmit={handleSubmit}
      noValidate
      data-testid={mode === 'edit' ? `calendar-edit-task-form-${initialItem?.id}` : 'calendar-add-task-form'}
    >
      <div className="calendar-add-form-header">
        <div className="calendar-add-form-title">
          {mode === 'edit' ? (
            <>Chỉnh sửa công việc <strong>{initialItem?.title}</strong></>
          ) : (
            <>Tự tạo tay lịch mới</>
          )}
        </div>

        {canChooseRoomScope && (
          <div className="calendar-scope-tabs" role="group" aria-label="Loại lịch muốn tạo">
            <button
              type="button"
              aria-pressed={!isRoomScope}
              className={!isRoomScope ? 'chip-btn active' : 'chip-btn'}
              onClick={() => handleScopeSwitch('personal')}
              data-testid="calendar-task-scope-personal"
            >
              <UserIcon size={12} />
              <span>Lịch cá nhân</span>
            </button>
            <button
              type="button"
              aria-pressed={isRoomScope}
              className={isRoomScope ? 'chip-btn active' : 'chip-btn'}
              onClick={() => handleScopeSwitch('room')}
              data-testid="calendar-task-scope-room"
            >
              <UsersIcon size={12} />
              <span>Lịch chung nhóm chat</span>
            </button>
          </div>
        )}
      </div>

      {serverError && (
        <div className="banner banner-error" role="alert" data-testid="calendar-form-server-error">
          <div className="banner-row">
            <AlertCircleIcon size={15} className="banner-icon" />
            <div>{serverError}</div>
          </div>
        </div>
      )}

      <div className="field">
        <label htmlFor={titleInputId}>
          Tên lịch / công việc <span aria-hidden="true">*</span>
        </label>
        <input
          ref={titleInputRef}
          id={titleInputId}
          type="text"
          required
          maxLength={200}
          placeholder={
            isRoomScope
              ? 'Ví dụ: Họp chốt tiến độ đồ án tuần 15'
              : 'Ví dụ: Họp review sprint, nộp báo cáo...'
          }
          value={title}
          aria-invalid={showTitleError ? 'true' : 'false'}
          aria-describedby={showTitleError ? titleErrorId : undefined}
          className={showTitleError ? 'field-input-invalid' : undefined}
          onChange={(e) => {
            setTitle(e.target.value);
            if (serverError) setServerError(null);
          }}
          onBlur={() => setTouched((prev) => ({ ...prev, title: true }))}
          disabled={submitting}
          data-testid="calendar-task-title-input"
        />
        {showTitleError && (
          <span id={titleErrorId} className="field-error-text" data-testid="calendar-task-title-error">
            {titleValidation}
          </span>
        )}
      </div>

      <div className="calendar-form-row">
        <div className="field">
          <label htmlFor={dateInputId}>
            Ngày <span aria-hidden="true">*</span>
          </label>
          <input
            ref={dateInputRef}
            id={dateInputId}
            type="date"
            required
            value={dateValue}
            aria-invalid={showDateError ? 'true' : 'false'}
            aria-describedby={showDateError ? dateErrorId : undefined}
            className={showDateError ? 'field-input-invalid' : undefined}
            onChange={(e) => {
              setDateValue(e.target.value);
              if (serverError) setServerError(null);
            }}
            onBlur={() => setTouched((prev) => ({ ...prev, date: true }))}
            disabled={submitting}
            data-testid="calendar-task-date-input"
          />
          {showDateError && (
            <span id={dateErrorId} className="field-error-text">
              {dateValidation}
            </span>
          )}
        </div>

        <div className="field">
          <label htmlFor={timeInputId}>
            Giờ bắt đầu <span aria-hidden="true">*</span>
          </label>
          <input
            ref={timeInputRef}
            id={timeInputId}
            type="time"
            required
            value={timeValue}
            aria-invalid={showTimeError ? 'true' : 'false'}
            aria-describedby={showTimeError ? timeErrorId : undefined}
            className={showTimeError ? 'field-input-invalid' : undefined}
            onChange={(e) => {
              setTimeValue(e.target.value);
              if (serverError) setServerError(null);
            }}
            onBlur={() => setTouched((prev) => ({ ...prev, time: true }))}
            disabled={submitting}
            data-testid="calendar-task-time-input"
          />
          {showTimeError && (
            <span id={timeErrorId} className="field-error-text">
              {timeValidation}
            </span>
          )}
        </div>

        <div className="field">
          <label htmlFor={leadSelectId}>Nhắc trước</label>
          <select
            id={leadSelectId}
            value={String(leadMinutes)}
            onChange={(e) => setLeadMinutes(Number(e.target.value))}
            disabled={submitting}
            data-testid="calendar-task-lead-select"
          >
            {LEAD_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {isRoomScope ? (
        <div className="calendar-form-row two-col">
          <div className="field">
            <label htmlFor={groupSelectId}>
              Nhóm chat nhận lịch <span aria-hidden="true">*</span>
            </label>
            <select
              ref={groupSelectRef}
              id={groupSelectId}
              value={groupId}
              aria-invalid={showGroupError ? 'true' : 'false'}
              aria-describedby={showGroupError ? groupErrorId : undefined}
              className={showGroupError ? 'field-input-invalid' : undefined}
              onChange={(e) => {
                setGroupId(e.target.value);
                if (serverError) setServerError(null);
              }}
              onBlur={() => setTouched((prev) => ({ ...prev, groupId: true }))}
              disabled={submitting}
              data-testid="calendar-task-group-select"
            >
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
            {showGroupError && (
              <span id={groupErrorId} className="field-error-text">
                {groupValidation}
              </span>
            )}
          </div>

          <div className="field">
            <label htmlFor={tzSelectId}>Múi giờ lịch</label>
            <select
              id={tzSelectId}
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              disabled={submitting}
              data-testid="calendar-task-tz-select"
            >
              {timezoneOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      ) : (
        <div className="calendar-form-row">
          <div className="field">
            <label htmlFor={categorySelectId}>Phân loại</label>
            <select
              id={categorySelectId}
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              disabled={submitting}
              data-testid="calendar-task-category-select"
            >
              <option value="personal">Công việc cá nhân</option>
              <option value="meeting">Họp nhóm</option>
              <option value="deadline">Hạn nộp</option>
            </select>
          </div>

          <div className="field">
            <label htmlFor={prioritySelectId}>Mức ưu tiên</label>
            <select
              id={prioritySelectId}
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
              disabled={submitting}
              data-testid="calendar-task-priority-select"
            >
              <option value="high">Ưu tiên cao</option>
              <option value="medium">Trung bình</option>
              <option value="low">Thấp</option>
            </select>
          </div>

          <div className="field">
            <label htmlFor={tzSelectId}>Múi giờ</label>
            <select
              id={tzSelectId}
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              disabled={submitting}
              data-testid="calendar-task-tz-select"
            >
              {timezoneOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {!isRoomScope && !isDemo && groups.length > 0 && (
        <div className="field">
          <label htmlFor={groupSelectId}>Gắn với nhóm chat (tùy chọn)</label>
          <select
            id={groupSelectId}
            value={groupId}
            onChange={(e) => setGroupId(e.target.value)}
            disabled={submitting}
            data-testid="calendar-task-group-select"
          >
            <option value="">Không gắn nhóm chat</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className={isRoomScope ? 'field' : 'calendar-form-row two-col'}>
        <div className="field">
          <label htmlFor={locationInputId}>Địa điểm (tùy chọn)</label>
          <input
            id={locationInputId}
            type="text"
            maxLength={200}
            placeholder="Phòng họp hoặc link Meet..."
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            disabled={submitting}
            data-testid="calendar-task-location-input"
          />
        </div>

        {!isRoomScope && (
          <div className="field">
            <label htmlFor={noteInputId}>Ghi chú (tùy chọn)</label>
            <input
              id={noteInputId}
              type="text"
              maxLength={1000}
              placeholder="Chi tiết cần chuẩn bị..."
              value={note}
              onChange={(e) => setNote(e.target.value)}
              disabled={submitting}
              data-testid="calendar-task-note-input"
            />
          </div>
        )}
      </div>

      {isRoomScope && roomPreview?.built?.valid && roomPreview.schedule && (
        <div className="reminder-edit-preview" data-testid="calendar-room-create-preview">
          <div>
            <CalendarClockIcon size={13} />{' '}
            Gửi nhắc toàn nhóm lúc{' '}
            <strong>{roomPreview.schedule.remindDateTime || roomPreview.schedule.leadLabel}</strong>{' '}
            (họp {roomPreview.schedule.meetingDateTime} · {roomPreview.schedule.timezoneLabel})
          </div>
          {roomPreview.built.dstConflict && (
            <div className="banner-meta">
              Lưu ý: Khung giờ chọn rơi vào mốc chuyển đổi DST và đã chuẩn hóa sang{' '}
              <code>{roomPreview.built.startsAt}</code>.
            </div>
          )}
        </div>
      )}

      <div className="calendar-add-form-actions">
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onCancel}
          disabled={submitting}
          data-testid="calendar-task-cancel-btn"
        >
          Hủy
        </button>
        <button
          type="submit"
          className="btn btn-primary btn-sm"
          disabled={submitting}
          data-testid="calendar-task-submit-btn"
        >
          {mode === 'edit' ? <CheckIcon size={14} /> : <PlusIcon size={14} />}
          <span>
            {submitting
              ? 'Đang lưu...'
              : mode === 'edit'
                ? 'Cập nhật lịch'
                : isRoomScope
                  ? 'Tạo lịch cho nhóm'
                  : 'Lưu vào lịch'}
          </span>
        </button>
      </div>
    </form>
  );
}
