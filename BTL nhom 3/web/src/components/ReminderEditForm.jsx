import React, { useId, useMemo, useRef, useState } from 'react';
import { formatReminderETag } from '../api/client.js';
import {
  buildReminderStartsAtWithOffset,
  computeReminderSchedule,
  extractReminderWallClock,
} from '../utils/reminderFormat.js';

/**
 * Form đổi giờ họp cho chủ phòng (PATCH /api/v1/groups/{groupId}/reminders/{reminderId}).
 * - Tách/ghép giờ theo đúng múi giờ IANA của lịch (ưu tiên Temporal.ZonedDateTime, dự phòng Intl)
 *   để luôn gửi startsAt có offset hợp lệ mà không lệ thuộc múi giờ cục bộ của trình duyệt.
 * - Đồng bộ trạng thái lỗi truy cập (aria-invalid="false" ban đầu, chỉ chuyển "true" và gắn
 *   aria-describedby sau khi tương tác blur/submit, dọn lỗi ngay khi người dùng sửa hợp lệ).
 */
export default function ReminderEditForm({
  formId,
  reminder,
  initialDate = '',
  initialTime = '',
  conflictHint = null,
  submitting = false,
  onSubmit,
  onCancel,
}) {
  const initialWallClock = useMemo(
    () => extractReminderWallClock(reminder.startsAt, reminder.timezone),
    [reminder.startsAt, reminder.timezone],
  );

  const [dateValue, setDateValue] = useState(() => initialDate || initialWallClock.date);
  const [timeValue, setTimeValue] = useState(() => initialTime || initialWallClock.time);
  const [touched, setTouched] = useState({ date: false, time: false });
  const [submitted, setSubmitted] = useState(false);

  const dateInputRef = useRef(null);
  const timeInputRef = useRef(null);

  const headingId = useId();
  const dateInputId = useId();
  const timeInputId = useId();
  const dateErrorId = useId();
  const timeErrorId = useId();
  const tzHelpId = useId();

  const dateValidation = useMemo(() => {
    if (!dateValue.trim()) {
      return 'Vui lòng chọn ngày họp.';
    }
    const probe = buildReminderStartsAtWithOffset({
      date: dateValue,
      time: '00:00',
      timeZone: reminder.timezone,
    });
    return probe.valid ? null : probe.error;
  }, [dateValue, reminder.timezone]);

  const timeValidation = useMemo(() => {
    if (!timeValue.trim()) {
      return 'Vui lòng chọn giờ họp.';
    }
    const probe = buildReminderStartsAtWithOffset({
      date: '2026-01-01',
      time: timeValue,
      timeZone: reminder.timezone,
    });
    return probe.valid ? null : probe.error;
  }, [timeValue, reminder.timezone]);

  const builtResult = useMemo(
    () =>
      buildReminderStartsAtWithOffset({
        date: dateValue,
        time: timeValue,
        timeZone: reminder.timezone,
      }),
    [dateValue, timeValue, reminder.timezone],
  );

  const previewSchedule = useMemo(() => {
    if (!builtResult.valid) return null;
    return computeReminderSchedule({
      ...reminder,
      startsAt: builtResult.startsAt,
    });
  }, [builtResult, reminder]);

  const showDateError = Boolean((touched.date || submitted) && dateValidation);
  const showTimeError = Boolean((touched.time || submitted) && timeValidation);

  const etagPreview = useMemo(() => {
    try {
      return formatReminderETag(reminder.version);
    } catch {
      return `"v${reminder.version}"`;
    }
  }, [reminder.version]);

  async function handleSubmit(event) {
    event.preventDefault();
    if (submitting) return;

    setSubmitted(true);
    setTouched({ date: true, time: true });

    if (dateValidation) {
      dateInputRef.current?.focus();
      return;
    }
    if (timeValidation) {
      timeInputRef.current?.focus();
      return;
    }
    if (!builtResult.valid) {
      dateInputRef.current?.focus();
      return;
    }

    await onSubmit?.(builtResult.startsAt);
  }

  return (
    <form
      id={formId}
      className="reminder-edit-form"
      aria-labelledby={headingId}
      onSubmit={handleSubmit}
      noValidate
      data-testid={`reminder-edit-form-${reminder.id}`}
    >
      <div className="reminder-edit-header">
        <h5 id={headingId} className="reminder-edit-title">
          Đổi giờ họp (dựa trên v{reminder.version})
        </h5>
        <span className="muted small">If-Match: <code>{etagPreview}</code></span>
      </div>

      {conflictHint && (
        <p className="reminder-edit-hint" data-testid={`reminder-edit-conflict-hint-${reminder.id}`}>
          {conflictHint}
        </p>
      )}

      <div className="reminder-edit-fields">
        <div className="reminder-field">
          <label htmlFor={dateInputId} className="field-label">
            Ngày họp <span aria-hidden="true">*</span>
          </label>
          <input
            ref={dateInputRef}
            id={dateInputId}
            name="startsDate"
            type="date"
            required
            value={dateValue}
            onChange={(e) => setDateValue(e.target.value)}
            onBlur={() => setTouched((prev) => ({ ...prev, date: true }))}
            aria-invalid={showDateError ? 'true' : 'false'}
            aria-describedby={showDateError ? dateErrorId : undefined}
            className={showDateError ? 'field-input-invalid' : undefined}
            disabled={submitting}
            data-testid={`reminder-date-input-${reminder.id}`}
          />
          {showDateError && (
            <span
              id={dateErrorId}
              className="field-error-text"
              data-testid={`reminder-date-error-${reminder.id}`}
            >
              {dateValidation}
            </span>
          )}
        </div>

        <div className="reminder-field">
          <label htmlFor={timeInputId} className="field-label">
            Giờ họp <span aria-hidden="true">*</span>
          </label>
          <input
            ref={timeInputRef}
            id={timeInputId}
            name="startsTime"
            type="time"
            required
            value={timeValue}
            onChange={(e) => setTimeValue(e.target.value)}
            onBlur={() => setTouched((prev) => ({ ...prev, time: true }))}
            aria-invalid={showTimeError ? 'true' : 'false'}
            aria-describedby={showTimeError ? `${tzHelpId} ${timeErrorId}` : tzHelpId}
            className={showTimeError ? 'field-input-invalid' : undefined}
            disabled={submitting}
            data-testid={`reminder-time-input-${reminder.id}`}
          />
          <span id={tzHelpId} className="field-help-text">
            Áp dụng theo múi giờ lịch: {reminder.timezone}
          </span>
          {showTimeError && (
            <span
              id={timeErrorId}
              className="field-error-text"
              data-testid={`reminder-time-error-${reminder.id}`}
            >
              {timeValidation}
            </span>
          )}
        </div>
      </div>

      {builtResult.valid && previewSchedule && (
        <div
          className="reminder-edit-preview"
          data-testid={`reminder-edit-preview-${reminder.id}`}
        >
          <div>
            Giờ họp mới: <strong>{previewSchedule.meetingDateTime}</strong> · Giờ nhắc dự kiến:{' '}
            <strong>{previewSchedule.remindDateTime || previewSchedule.leadLabel}</strong>
          </div>
          <div className="reminder-edit-iso">
            Giá trị gửi (<code>startsAt</code>):{' '}
            <code data-testid={`reminder-starts-at-preview-${reminder.id}`}>
              {builtResult.startsAt}
            </code>
          </div>
        </div>
      )}

      {builtResult.valid && builtResult.dstConflict && (
        <div
          className="banner banner-warning reminder-dst-warning"
          role="status"
          aria-live="polite"
          data-testid={`reminder-dst-warning-${reminder.id}`}
        >
          Khung giờ chọn rơi vào mốc chuyển đổi giờ mùa hè (DST) của múi giờ {builtResult.timeZone}{' '}
          và đã được chuẩn hóa thành <code>{builtResult.startsAt}</code>.
        </div>
      )}

      <div className="reminder-edit-actions">
        <button
          type="submit"
          className="btn btn-primary btn-xs"
          disabled={submitting}
          data-testid={`reminder-save-btn-${reminder.id}`}
        >
          {submitting ? 'Đang lưu...' : 'Lưu giờ mới'}
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-xs"
          onClick={onCancel}
          disabled={submitting}
          data-testid={`reminder-edit-cancel-btn-${reminder.id}`}
        >
          Đóng
        </button>
      </div>
    </form>
  );
}
